import { describe, expect, it } from "vitest";
import {
  createAgentTools,
  toAnthropicTools,
  toOpenAiTools,
  type AgentToolDefinition,
} from "../src/agent.js";
import { ProjectFiles } from "../src/files.js";
import type { RunPlan } from "../src/language.js";
import type { StreamingRun, TabootSession } from "../src/session.js";

interface FakeCalls {
  commands: string[];
  reboots: Uint8Array[];
  stops: string[];
  kills: string[];
}

/**
 * A streaming run whose program ignores SIGTERM: only kill() ends it.
 * This is the case the round-1 run_file timeout could not handle.
 */
function hangingRun(calls: FakeCalls): StreamingRun {
  let resolveDone: (end: { type: string; signal?: number }) => void = () => undefined;
  const done = new Promise<{ type: string; signal?: number }>((resolve) => {
    resolveDone = resolve;
  });
  return {
    done,
    stop: () => {
      calls.stops.push("SIGTERM");
    },
    kill: () => {
      calls.kills.push("SIGKILL");
      resolveDone({ type: "signal", signal: 9 });
    },
  };
}

function fakeSession(files: ProjectFiles, calls: FakeCalls): TabootSession {
  const fake = {
    files,
    runPlanStreaming: async (
      plan: RunPlan,
      onChunk: (s: "stdout" | "stderr", t: string) => void,
    ): Promise<StreamingRun> => {
      const command = plan.kind === "shell" ? plan.command : plan.label;
      calls.commands.push(command);
      if (command === "hang") return hangingRun(calls);
      onChunk("stdout", `ran: ${command}\n`);
      return {
        done: Promise.resolve({ type: "exit", code: 0 }),
        stop: () => undefined,
        kill: () => undefined,
      };
    },
    runFileStreaming: async (
      path: string,
      onChunk: (s: "stdout" | "stderr", t: string) => void,
    ): Promise<StreamingRun> => {
      if (path === "hang.py") return hangingRun(calls);
      onChunk("stdout", `output of ${path}\n`);
      return {
        done: Promise.resolve({ type: "exit", code: 0 }),
        stop: () => undefined,
        kill: () => undefined,
      };
    },
    fetchGuest: async (port: number, path: string) => {
      if (path === "/hang") return new Promise<Response>(() => undefined);
      return new Response(`guest ${port}${path}`, { status: 200 });
    },
    takeSnapshot: async () => new Uint8Array([1, 2, 3, 4]),
  };
  return fake as unknown as TabootSession;
}

function setup(options?: {
  withReboot?: boolean;
  mutateRebootInput?: boolean;
  maxSnapshots?: number;
  maxOutputChars?: number;
}) {
  const files = new ProjectFiles({ "main.py": "print('hi')\n" });
  const calls: FakeCalls = { commands: [], reboots: [], stops: [], kills: [] };
  const tools = createAgentTools(fakeSession(files, calls), {
    runTimeoutMs: 50,
    ...(options?.maxSnapshots !== undefined ? { maxSnapshots: options.maxSnapshots } : {}),
    ...(options?.maxOutputChars !== undefined ? { maxOutputChars: options.maxOutputChars } : {}),
    ...(options?.withReboot
      ? {
          reboot: async (bytes: Uint8Array) => {
            if (options?.mutateRebootInput) bytes.fill(0);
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

  it("declares fetch_guest.port as a bounded integer, matching the executor", () => {
    const { tools } = setup();
    const fetchTool = tools.tools.find((t) => t.name === "fetch_guest");
    const port = fetchTool?.parameters.properties.port as Record<string, unknown>;
    expect(port.type).toBe("integer");
    expect(port.minimum).toBe(1);
    expect(port.maximum).toBe(65535);
  });
});

describe("executor", () => {
  it("does not flag file text that starts with Error: as a tool failure", async () => {
    const { tools } = setup();
    await tools.execute("write_file", { path: "err.txt", content: "Error: this is the file\n" });
    const read = await tools.call("read_file", { path: "err.txt" });
    expect(read.isError).toBe(false);
    expect(read.text.startsWith("Error: this is the file")).toBe(true);
    const missing = await tools.call("read_file", { path: "nope.txt" });
    expect(missing.isError).toBe(true);
    expect(missing.text).toMatch(/^Error: no such file/);
  });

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

  it("deletes directories under non-canonical spellings", async () => {
    const { tools, files } = setup();
    await tools.execute("write_file", { path: "dir/inner.txt", content: "x" });
    expect(await tools.execute("delete_file", { path: "./dir" })).toBe("Deleted ./dir.");
    expect(files.listFiles()).not.toContain("dir/inner.txt");
    await tools.execute("write_file", { path: "d2/f.txt", content: "y" });
    expect(await tools.execute("delete_file", { path: "/d2" })).toBe("Deleted /d2.");
    expect(files.listFiles()).not.toContain("d2/f.txt");
  });

  it("deletes an EMPTY directory (invisible to readText/listFiles)", async () => {
    const { tools, files } = setup();
    await tools.execute("write_file", { path: "empty/.keep", content: "" });
    files.remove("empty/.keep");
    expect(files.listFiles().some((f) => f.startsWith("empty/"))).toBe(false);
    expect(files.exists("empty")).toBe(true);
    expect(await tools.execute("delete_file", { path: "empty" })).toBe("Deleted empty.");
    expect(files.exists("empty")).toBe(false);
  });

  it("maps a guest-absolute /work path onto the project file", async () => {
    const { tools, files } = setup();
    expect(await tools.execute("write_file", { path: "/work/from-guest.py", content: "z" })).toBe(
      "Wrote /work/from-guest.py.",
    );
    expect(files.listFiles()).toContain("from-guest.py");
    expect(files.listFiles()).not.toContain("work/from-guest.py");
  });

  it("runs commands and files through the session", async () => {
    const { tools, calls } = setup();
    const out = await tools.execute("run_command", { command: "echo hi" });
    expect(out).toContain("ran: echo hi");
    expect(out).toContain("exit code: 0");
    expect(calls.commands).toEqual(["echo hi"]);
    expect(await tools.execute("run_file", { path: "main.py" })).toContain("output of main.py");
  });

  it("times out a SIGTERM-ignoring command via the SIGKILL escalation", async () => {
    const { tools, calls } = setup();
    const out = await tools.execute("run_command", { command: "hang" });
    expect(out).toMatch(/^Error: command timed out/);
    expect(calls.stops).toEqual(["SIGTERM"]);
    expect(calls.kills).toEqual(["SIGKILL"]);
  });

  it("times out a SIGTERM-ignoring run_file and says it was a timeout", async () => {
    const { tools, calls } = setup();
    const out = await tools.execute("run_file", { path: "hang.py" });
    expect(out).toMatch(/^Error: run_file timed out/);
    expect(calls.kills).toEqual(["SIGKILL"]);
  });

  it("fetches from a guest server", async () => {
    const { tools } = setup();
    expect(await tools.execute("fetch_guest", { port: 8000, path: "/x" })).toContain("guest 8000/x");
    expect(await tools.execute("fetch_guest", { port: 0 })).toMatch(/^Error:/);
  });

  it("times out a guest server that never answers", async () => {
    const { tools } = setup();
    const out = await tools.execute("fetch_guest", { port: 8000, path: "/hang" });
    expect(out).toMatch(/^Error: fetch_guest timed out/);
  });

  it("never throws: unknown tools and bad arguments become error strings", async () => {
    const { tools } = setup();
    expect(await tools.execute("nope", {})).toMatch(/^Error: unknown tool/);
    expect(await tools.execute("read_file", {})).toMatch(/^Error:/);
    expect(await tools.execute("read_file", null as never)).toMatch(/^Error:/);
    expect(await tools.execute("read_file", [] as never)).toMatch(/^Error:/);
    expect(await tools.execute("write_file", { path: "../evil", content: "x" })).toMatch(/^Error:/);
  });

  it("rejects wrong-typed and unexpected arguments", async () => {
    const { tools } = setup();
    expect(await tools.execute("read_file", { path: 42 })).toMatch(/^Error:/);
    expect(await tools.execute("read_file", { path: ["main.py"] })).toMatch(/^Error:/);
    expect(await tools.execute("read_file", { path: "   " })).toMatch(/^Error:/);
    expect(await tools.execute("fetch_guest", { port: "8000" })).toMatch(/^Error:/);
    expect(await tools.execute("fetch_guest", { port: 8000.5 })).toMatch(/^Error:/);
    expect(await tools.execute("fetch_guest", { port: Number.NaN })).toMatch(/^Error:/);
    expect(await tools.execute("fetch_guest", { port: 8000, path: 7 })).toMatch(/^Error:/);
    expect(await tools.execute("read_file", { path: "main.py", bogus: 1 })).toMatch(
      /^Error: unexpected argument "bogus"/,
    );
    expect(await tools.execute("run_command", { command: " " })).toMatch(/^Error:/);
  });

  it("truncates list_files output like every other tool", async () => {
    const { tools } = setup({ maxOutputChars: 40 });
    for (let i = 0; i < 30; i++) {
      await tools.execute("write_file", { path: `file-${i}.txt`, content: "x" });
    }
    const out = await tools.execute("list_files", {});
    expect(out).toContain("[truncated]");
    expect(out.length).toBeLessThan(80);
  });

  it("truncation never splits a surrogate pair", async () => {
    const { tools } = setup({ maxOutputChars: 5 });
    await tools.execute("write_file", { path: "emoji.txt", content: "abcd\u{1F600}efgh" });
    const out = await tools.execute("read_file", { path: "emoji.txt" });
    // The emoji straddles the cap: it must be dropped whole, not halved.
    expect(out.startsWith("abcd")).toBe(true);
    expect(out).not.toContain("\uD83D");
    expect(out).toContain("[truncated]");
  });

  it("serializes executions: a second call waits for the first", async () => {
    const { tools } = setup();
    const order: string[] = [];
    const slow = tools.execute("run_command", { command: "hang" }).then(() => order.push("first"));
    const fast = tools.execute("read_file", { path: "main.py" }).then(() => order.push("second"));
    await Promise.all([slow, fast]);
    expect(order).toEqual(["first", "second"]);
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

  it("hands copies to getSnapshot and reboot, never the stored array", async () => {
    const { tools } = setup({ withReboot: true, mutateRebootInput: true });
    await tools.execute("take_snapshot", {});
    const copy = tools.getSnapshot("snap-1");
    copy?.fill(9);
    expect(tools.getSnapshot("snap-1")).toEqual(new Uint8Array([1, 2, 3, 4]));
    await tools.execute("restore_snapshot", { snapshot_id: "snap-1" });
    // The reboot callback zeroed ITS copy; the stored bytes survive.
    expect(tools.getSnapshot("snap-1")).toEqual(new Uint8Array([1, 2, 3, 4]));
  });

  it("caps the snapshot store and drops the oldest beyond the cap", async () => {
    const { tools } = setup({ withReboot: true, maxSnapshots: 2 });
    await tools.execute("take_snapshot", {});
    await tools.execute("take_snapshot", {});
    const third = await tools.execute("take_snapshot", {});
    expect(third).toContain("snap-1");
    expect(third).toContain("dropped");
    expect(tools.getSnapshot("snap-1")).toBeUndefined();
    expect(await tools.execute("restore_snapshot", { snapshot_id: "snap-1" })).toMatch(/^Error: unknown snapshot/);
    expect(tools.dropSnapshot("snap-3")).toBe(true);
    expect(tools.dropSnapshot("snap-3")).toBe(false);
  });

  it("restore without a reboot handler explains itself", async () => {
    const { tools } = setup();
    await tools.execute("take_snapshot", {});
    const out = await tools.execute("restore_snapshot", { snapshot_id: "snap-1" });
    expect(out).toMatch(/^Error: this host cannot reboot/);
  });
});
