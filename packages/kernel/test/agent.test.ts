import { describe, expect, it } from "vitest";
import {
  createAgentTools,
  toAnthropicTools,
  toOpenAiTools,
  type AgentToolDefinition,
} from "../src/agent.js";
import { ProjectFiles } from "../src/files.js";
import type { TabootSession } from "../src/session.js";

interface FakeCalls {
  commands: string[];
  reboots: Uint8Array[];
}

function fakeSession(files: ProjectFiles, calls: FakeCalls): TabootSession {
  const fake = {
    files,
    execShell: async (command: string) => {
      calls.commands.push(command);
      if (command === "hang") {
        return new Promise(() => undefined) as never;
      }
      return { stdout: `ran: ${command}\n`, stderr: "", exitCode: 0, signal: null };
    },
    runFileStreaming: async (path: string, onChunk: (s: "stdout" | "stderr", t: string) => void) => {
      onChunk("stdout", `output of ${path}\n`);
      return { done: Promise.resolve({ type: "exit", code: 0 }), stop: () => undefined };
    },
    fetchGuest: async (port: number, path: string) =>
      new Response(`guest ${port}${path}`, { status: 200 }),
    takeSnapshot: async () => new Uint8Array([1, 2, 3, 4]),
  };
  return fake as unknown as TabootSession;
}

function setup(options?: { withReboot?: boolean }) {
  const files = new ProjectFiles({ "main.py": "print('hi')\n" });
  const calls: FakeCalls = { commands: [], reboots: [] };
  const tools = createAgentTools(fakeSession(files, calls), {
    runTimeoutMs: 50,
    ...(options?.withReboot
      ? {
          reboot: async (bytes: Uint8Array) => {
            calls.reboots.push(bytes);
          },
        }
      : {}),
  });
  return { files, calls, tools };
}

describe("schema adapters", () => {
  it("renders OpenAI function-calling tools", () => {
    const { tools } = setup();
    const rendered = toOpenAiTools(tools.tools) as Array<{
      type: string;
      function: { name: string; parameters: AgentToolDefinition["parameters"] };
    }>;
    expect(rendered).toHaveLength(tools.tools.length);
    expect(rendered[0]?.type).toBe("function");
    const run = rendered.find((t) => t.function.name === "run_command");
    expect(run?.function.parameters.required).toEqual(["command"]);
    expect(run?.function.parameters.additionalProperties).toBe(false);
  });

  it("renders Anthropic tool-use definitions", () => {
    const { tools } = setup();
    const rendered = toAnthropicTools(tools.tools) as Array<{
      name: string;
      input_schema: AgentToolDefinition["parameters"];
    }>;
    const read = rendered.find((t) => t.name === "read_file");
    expect(read?.input_schema.required).toEqual(["path"]);
    expect(rendered.map((t) => t.name)).toContain("take_snapshot");
    expect(rendered.map((t) => t.name)).toContain("restore_snapshot");
  });
});

describe("executor", () => {
  it("does full file CRUD against the project", async () => {
    const { tools } = setup();
    expect(await tools.execute("list_files", {})).toContain("main.py");
    expect(await tools.execute("read_file", { path: "main.py" })).toContain("print('hi')");
    expect(await tools.execute("write_file", { path: "a/b.txt", content: "x" })).toBe("Wrote a/b.txt.");
    expect(await tools.execute("read_file", { path: "a/b.txt" })).toBe("x");
    expect(await tools.execute("delete_file", { path: "a/b.txt" })).toBe("Deleted a/b.txt.");
    expect(await tools.execute("read_file", { path: "a/b.txt" })).toMatch(/^Error: no such file/);
    expect(await tools.execute("delete_file", { path: "a/b.txt" })).toMatch(/^Error: no such file/);
  });

  it("runs commands and files through the session", async () => {
    const { tools, calls } = setup();
    const out = await tools.execute("run_command", { command: "echo hi" });
    expect(out).toContain("ran: echo hi");
    expect(out).toContain("exit code: 0");
    expect(calls.commands).toEqual(["echo hi"]);
    expect(await tools.execute("run_file", { path: "main.py" })).toContain("output of main.py");
  });

  it("times out a hung command instead of waiting forever", async () => {
    const { tools } = setup();
    const out = await tools.execute("run_command", { command: "hang" });
    expect(out).toMatch(/^Error: command timed out/);
  });

  it("fetches from a guest server", async () => {
    const { tools } = setup();
    expect(await tools.execute("fetch_guest", { port: 8000, path: "/x" })).toContain("guest 8000/x");
    expect(await tools.execute("fetch_guest", { port: 0 })).toMatch(/^Error:/);
  });

  it("never throws: unknown tools and bad arguments become error strings", async () => {
    const { tools } = setup();
    expect(await tools.execute("nope", {})).toMatch(/^Error: unknown tool/);
    expect(await tools.execute("read_file", {})).toMatch(/^Error:/);
    expect(await tools.execute("read_file", null as never)).toMatch(/^Error:/);
    expect(await tools.execute("write_file", { path: "../evil", content: "x" })).toMatch(/^Error:/);
  });

  it("snapshots round-trip through the reboot handler", async () => {
    const { tools, calls } = setup({ withReboot: true });
    const saved = await tools.execute("take_snapshot", {});
    expect(saved).toContain("snap-1");
    expect(tools.getSnapshot("snap-1")).toEqual(new Uint8Array([1, 2, 3, 4]));
    expect(await tools.execute("restore_snapshot", { snapshot_id: "snap-1" })).toContain("rebooted");
    expect(calls.reboots).toHaveLength(1);
    expect(await tools.execute("restore_snapshot", { snapshot_id: "snap-99" })).toMatch(/^Error: unknown snapshot/);
  });

  it("restore without a reboot handler explains itself", async () => {
    const { tools } = setup();
    await tools.execute("take_snapshot", {});
    const out = await tools.execute("restore_snapshot", { snapshot_id: "snap-1" });
    expect(out).toMatch(/^Error: this host cannot reboot/);
  });
});
