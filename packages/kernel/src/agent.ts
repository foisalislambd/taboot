import type { ProjectFiles } from "./files.js";
import type { TabootSession } from "./session.js";

/**
 * Bring-your-own-AI: framework-neutral agent tools for a live guest.
 *
 * Taboot ships no built-in AI. Instead, {@link createAgentTools} binds a
 * set of tools — full control over the project files and the guest —
 * to a live {@link TabootSession}, so a developer can plug in ANY model
 * or agent framework:
 *
 * - {@link toOpenAiTools} renders the tools for OpenAI-style
 *   function calling,
 * - {@link toAnthropicTools} renders them for Anthropic tool use,
 * - `@taboot/mcp` exposes the same tools over MCP (no adapter code at
 *   all for MCP clients like Claude Code),
 * - or call `execute(name, args)` directly from any other loop.
 *
 * No AI SDK is a dependency of this package; the adapters are pure
 * data transformations. Tool results are always strings, and tool
 * failures come back as `Error: …` strings — `execute` never throws,
 * so an agent loop can feed every outcome back to the model.
 */

/** A JSON Schema object (the subset tool definitions need). */
export interface JsonSchema {
  type: "object";
  properties: Record<string, unknown>;
  required?: string[];
  additionalProperties: boolean;
}

export interface AgentToolDefinition {
  name: string;
  /** Human/model-readable description of what the tool does. */
  description: string;
  /** JSON Schema for the tool's arguments. */
  parameters: JsonSchema;
}

export interface AgentToolSet {
  /** The tool definitions, in a stable order. */
  readonly tools: readonly AgentToolDefinition[];
  /**
   * Execute one tool by name with already-parsed arguments.
   * Always resolves with a result string; failures are `Error: …`.
   */
  execute(name: string, args: Record<string, unknown>): Promise<string>;
  /** Bytes of a snapshot taken through the tools, by its id. */
  getSnapshot(id: string): Uint8Array | undefined;
}

export interface AgentToolOptions {
  /** Project files to operate on. Default: the session's project. */
  files?: ProjectFiles;
  /** Timeout for run_command / run_file, in ms. Default 60_000. */
  runTimeoutMs?: number;
  /** Tool results are truncated to this many characters. Default 6000. */
  maxOutputChars?: number;
  /**
   * Host-provided reboot: restore_snapshot loads the snapshot bytes and
   * hands them to this callback, which must reboot the session with
   * them (the live session cannot restore into itself). Without it,
   * restore_snapshot returns an explanatory error and the bytes stay
   * available through {@link AgentToolSet.getSnapshot}.
   */
  reboot?: (restore: Uint8Array) => Promise<void>;
}

const PATH_PARAM = { type: "string", description: "Project-relative path, e.g. main.py" } as const;

function objectSchema(properties: Record<string, unknown>, required: string[] = []): JsonSchema {
  return { type: "object", properties, required, additionalProperties: false };
}

export const AGENT_TOOL_DEFINITIONS: readonly AgentToolDefinition[] = [
  {
    name: "list_files",
    description: "List all files in the project (mounted at /work inside the guest).",
    parameters: objectSchema({}),
  },
  {
    name: "read_file",
    description: "Read a project file's text content.",
    parameters: objectSchema({ path: PATH_PARAM }, ["path"]),
  },
  {
    name: "write_file",
    description: "Create or replace a project file with the given full content.",
    parameters: objectSchema(
      { path: PATH_PARAM, content: { type: "string", description: "The file's full new content" } },
      ["path", "content"],
    ),
  },
  {
    name: "delete_file",
    description: "Delete a project file (or a directory, recursively).",
    parameters: objectSchema({ path: PATH_PARAM }, ["path"]),
  },
  {
    name: "run_command",
    description:
      "Run a shell command inside the guest Linux (working directory /work) and return its stdout, stderr and exit code. " +
      "Commands are time-boxed; a command that overruns is killed.",
    parameters: objectSchema(
      { command: { type: "string", description: "The shell command line" } },
      ["command"],
    ),
  },
  {
    name: "run_file",
    description:
      "Run a project file with its language's interpreter (Python, Node.js, shell, Go, Ruby, PHP; C and Rust are compiled first) " +
      "and return its output and exit code.",
    parameters: objectSchema({ path: PATH_PARAM }, ["path"]),
  },
  {
    name: "fetch_guest",
    description:
      "Make an HTTP request to a server running inside the guest (its 127.0.0.1) — e.g. to check that a dev server you started answers. " +
      "Returns the status and the response body.",
    parameters: objectSchema(
      {
        port: { type: "number", description: "The guest port, e.g. 8000" },
        path: { type: "string", description: "Request path, default /" },
      },
      ["port"],
    ),
  },
  {
    name: "take_snapshot",
    description:
      "Snapshot the whole guest machine (memory + state). Returns a snapshot id; the bytes are held by the tool set " +
      "and can be restored with restore_snapshot.",
    parameters: objectSchema({}),
  },
  {
    name: "restore_snapshot",
    description:
      "Reboot the guest from a snapshot taken earlier with take_snapshot. Requires the host to support rebooting " +
      "(the MCP server does; a bare tool set without a reboot handler returns an error explaining this).",
    parameters: objectSchema(
      { snapshot_id: { type: "string", description: "The id returned by take_snapshot" } },
      ["snapshot_id"],
    ),
  },
];

/** Render the tools for OpenAI-style function calling. Pure data, no SDK. */
export function toOpenAiTools(tools: readonly AgentToolDefinition[]): unknown[] {
  return tools.map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }));
}

/** Render the tools for Anthropic tool use. Pure data, no SDK. */
export function toAnthropicTools(tools: readonly AgentToolDefinition[]): unknown[] {
  return tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
}

/**
 * Bind the agent tools to a live session. `session` may be the session
 * itself or a getter returning the current one (hosts that reboot —
 * e.g. for restore_snapshot — swap sessions behind a getter).
 */
export function createAgentTools(
  session: TabootSession | (() => TabootSession),
  options: AgentToolOptions = {},
): AgentToolSet {
  const getSession = typeof session === "function" ? (session as () => TabootSession) : () => session;
  const maxChars = options.maxOutputChars ?? 6000;
  const timeoutMs = options.runTimeoutMs ?? 60_000;
  const snapshots = new Map<string, Uint8Array>();
  let snapshotCounter = 0;

  const truncate = (text: string): string =>
    text.length > maxChars ? text.slice(0, maxChars) + "\n... [truncated]" : text;
  const files = (): ProjectFiles => options.files ?? getSession().files;
  const stringArg = (args: Record<string, unknown>, key: string): string => {
    const value = args[key];
    if (typeof value !== "string" || value.length === 0) {
      throw new Error(`argument "${key}" must be a non-empty string`);
    }
    return value;
  };

  async function runChecked(name: string, args: Record<string, unknown>): Promise<string> {
    switch (name) {
      case "list_files":
        return files().listFiles().join("\n") || "(project is empty)";
      case "read_file": {
        const path = stringArg(args, "path");
        const text = files().readText(path);
        return text === undefined ? `Error: no such file: ${path}` : truncate(text);
      }
      case "write_file": {
        const path = stringArg(args, "path");
        if (typeof args.content !== "string") throw new Error('argument "content" must be a string');
        files().writeText(path, args.content);
        return `Wrote ${path}.`;
      }
      case "delete_file": {
        const path = stringArg(args, "path");
        if (files().readText(path) === undefined && !files().listFiles().some((f) => f.startsWith(path.replace(/\/$/, "") + "/"))) {
          return `Error: no such file: ${path}`;
        }
        files().remove(path);
        return `Deleted ${path}.`;
      }
      case "run_command": {
        const command = stringArg(args, "command");
        const abort = new AbortController();
        const timer = setTimeout(() => abort.abort(), timeoutMs);
        try {
          // The signal makes the SDK kill the program; the race makes
          // the timeout hold even if a session implementation ignores it.
          const result = await Promise.race([
            getSession().execShell(command, { signal: abort.signal }),
            new Promise<never>((_resolve, reject) => {
              abort.signal.addEventListener("abort", () => reject(new Error("timed out")), { once: true });
            }),
          ]);
          return truncate(
            `$ ${command}\nexit code: ${result.exitCode ?? `signal ${result.signal}`}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
          );
        } catch (error) {
          if (abort.signal.aborted) {
            return `Error: command timed out after ${timeoutMs}ms and was killed: ${command}`;
          }
          throw error;
        } finally {
          clearTimeout(timer);
        }
      }
      case "run_file": {
        const path = stringArg(args, "path");
        const chunks: string[] = [];
        let collected = 0;
        const streaming = await getSession().runFileStreaming(path, (_stream, text) => {
          if (collected < maxChars) {
            chunks.push(text);
            collected += text.length;
          }
        });
        const timer = setTimeout(() => streaming.stop(), timeoutMs);
        try {
          const end = await streaming.done;
          const tail =
            end.type === "exit"
              ? `exit code ${end.code ?? 0}`
              : end.type === "signal"
                ? `signal ${end.signal}`
                : end.type;
          return truncate(`${chunks.join("")}\n[${tail}]`);
        } finally {
          clearTimeout(timer);
        }
      }
      case "fetch_guest": {
        const port = args.port;
        if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
          throw new Error('argument "port" must be an integer 1-65535');
        }
        const path = typeof args.path === "string" && args.path ? args.path : "/";
        const response = await getSession().fetchGuest(port, path);
        const body = await response.text();
        return truncate(`HTTP ${response.status}\n${body}`);
      }
      case "take_snapshot": {
        const bytes = await getSession().takeSnapshot();
        const id = `snap-${++snapshotCounter}`;
        snapshots.set(id, bytes);
        return (
          `Snapshot saved as ${id} (${bytes.byteLength} bytes). Taking a snapshot stops the guest ` +
          "(a stopped snapshot is the reliable kind), so the host must reboot it before other tools can run."
        );
      }
      case "restore_snapshot": {
        const id = stringArg(args, "snapshot_id");
        const bytes = snapshots.get(id);
        if (!bytes) return `Error: unknown snapshot id: ${id}`;
        if (!options.reboot) {
          return (
            `Error: this host cannot reboot the guest from a snapshot. The snapshot bytes (${bytes.byteLength}) ` +
            "are held by the tool set (getSnapshot) — the host application must reboot the session with them."
          );
        }
        await options.reboot(bytes);
        return `Guest rebooted from snapshot ${id}.`;
      }
      default:
        return `Error: unknown tool ${name}`;
    }
  }

  return {
    tools: AGENT_TOOL_DEFINITIONS,
    async execute(name, args) {
      if (typeof args !== "object" || args === null || Array.isArray(args)) {
        return "Error: tool arguments must be an object.";
      }
      try {
        return await runChecked(name, args);
      } catch (error) {
        return `Error: ${error instanceof Error ? error.message : String(error)}`;
      }
    },
    getSnapshot: (id) => snapshots.get(id),
  };
}
