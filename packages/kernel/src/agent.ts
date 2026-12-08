import type { ProjectFiles } from "./files.js";
import type { StreamingRun, TabootSession } from "./session.js";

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
 * so an agent loop can feed every outcome back to the model. A
 * successful result can also start with that prefix (a file's text,
 * a program's stdout); {@link AgentToolSet.call} reports `isError`
 * separately so hosts do not have to guess.
 *
 * Executions are SERIALIZED: one tool runs at a time per tool set.
 * Snapshot/restore reboot the guest, so letting a restore overlap an
 * in-flight command would kill the command's machine mid-run; a queue
 * makes the semantics simple and predictable for agent loops (which
 * are sequential anyway).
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

export interface AgentToolResult {
  text: string;
  /** False when `text` is a successful result, even if that text starts with `Error:`. */
  isError: boolean;
}

/** A tool failure whose message is already the user-facing `Error: …` string. */
class ToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolError";
  }
}

export interface AgentToolSet {
  /** The tool definitions, in a stable order. */
  readonly tools: readonly AgentToolDefinition[];
  /**
   * Execute one tool by name with already-parsed arguments.
   * Always resolves with a result string; failures are `Error: …`.
   * Calls are serialized per tool set (see the module docstring).
   */
  execute(name: string, args: Record<string, unknown>): Promise<string>;
  /**
   * {@link execute} plus whether the outcome is a tool failure.
   * Prefer this over checking that the text starts with `Error:`.
   */
  call(name: string, args: Record<string, unknown>): Promise<AgentToolResult>;
  /**
   * Bytes of a snapshot taken through the tools, by its id.
   * Returns a COPY: mutating it cannot corrupt the stored snapshot.
   */
  getSnapshot(id: string): Uint8Array | undefined;
  /** Drop a stored snapshot, freeing its (large) bytes. */
  dropSnapshot(id: string): boolean;
}

export interface AgentToolOptions {
  /** Project files to operate on. Default: the session's project. */
  files?: ProjectFiles;
  /** Timeout for run_command / run_file / fetch_guest, in ms. Default 60_000. */
  runTimeoutMs?: number;
  /** Tool results are truncated to this many characters. Default 6000. */
  maxOutputChars?: number;
  /**
   * How many snapshots the tool set retains. A guest snapshot is tens
   * of megabytes held in host memory, so the store is capped: taking a
   * snapshot beyond the cap drops the OLDEST one. Default 3.
   */
  maxSnapshots?: number;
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

/** Grace between SIGTERM and the SIGKILL escalation on a timed-out run. */
const KILL_GRACE_MS = 2_000;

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
      "Run a project file with its language's interpreter (Python, Node.js/TypeScript, shell, Go, Ruby, PHP; C and Rust are compiled first) " +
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
        port: { type: "integer", minimum: 1, maximum: 65535, description: "The guest port, e.g. 8000" },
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

/**
 * Render the tools for OpenAI-style function calling — the Chat
 * Completions shape (`{type: "function", function: {…}}`). Pure data,
 * no SDK. (The Responses API wants the flattened shape: lift `name`,
 * `description` and `parameters` out of `function` one level.)
 */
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
  const maxSnapshots = Math.max(1, Math.floor(options.maxSnapshots ?? 3));
  const snapshots = new Map<string, Uint8Array>();
  let snapshotCounter = 0;

  // Truncate to at most maxChars characters of output, never splitting
  // a surrogate pair (a lone surrogate is not valid text and breaks
  // downstream UTF-8/JSON encoding in strict agent loops).
  const truncate = (text: string): string => {
    if (text.length <= maxChars) return text;
    let cut = maxChars;
    const code = text.charCodeAt(cut - 1);
    if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
    return text.slice(0, cut) + "\n... [truncated]";
  };
  const files = (): ProjectFiles => options.files ?? getSession().files;
  const stringArg = (args: Record<string, unknown>, key: string): string => {
    const value = args[key];
    if (typeof value !== "string" || value.trim().length === 0) {
      throw new Error(`argument "${key}" must be a non-empty string`);
    }
    return value;
  };

  interface StreamOutcome {
    end: { type: string; code?: number; signal?: number } | null;
    timedOut: boolean;
  }

  /**
   * Run a streaming program under the tool timeout. The timeout covers
   * the spawn itself, then escalates: at the deadline the program gets
   * SIGTERM (via the run's stop), and after a grace period SIGKILL
   * (via kill) — a program that traps SIGTERM cannot hang the tool
   * forever. If the hard deadline (timeout + grace) still passes, the
   * outcome is reported as a timeout with whatever output arrived.
   */
  async function runStreaming(
    start: (onChunk: (stream: "stdout" | "stderr", text: string) => void) => Promise<StreamingRun>,
    onChunk: (stream: "stdout" | "stderr", text: string) => void,
  ): Promise<StreamOutcome> {
    let handle: StreamingRun | undefined;
    let timedOut = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const stopTimer = setTimeout(() => {
      timedOut = true;
      try {
        handle?.stop();
      } catch {
        // The run is ending anyway; the kill escalation follows.
      }
      killTimer = setTimeout(() => {
        try {
          handle?.kill();
        } catch {
          // Already gone.
        }
      }, KILL_GRACE_MS);
    }, timeoutMs);
    try {
      const started = start(onChunk).then((h) => {
        handle = h;
        if (timedOut) {
          // Spawned after the deadline passed: stop it immediately.
          try {
            h.stop();
          } catch {
            // Ignored: the kill timer finishes the job.
          }
        }
        return h;
      });
      let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<null>((resolve) => {
        deadlineTimer = setTimeout(() => resolve(null), timeoutMs + KILL_GRACE_MS + 500);
        // In Node, do not let a leftover deadline hold the process open.
        (deadlineTimer as unknown as { unref?: () => void }).unref?.();
      });
      const end = await Promise.race([
        started.then((h) => h.done),
        deadline,
      ]);
      if (deadlineTimer) clearTimeout(deadlineTimer);
      return { end, timedOut: timedOut || end === null };
    } finally {
      clearTimeout(stopTimer);
      if (killTimer) clearTimeout(killTimer);
    }
  }

  /** Capped collector: keeps at most maxChars per stream, keeps draining. */
  function collector() {
    const parts: Record<"stdout" | "stderr", string[]> = { stdout: [], stderr: [] };
    const lengths: Record<"stdout" | "stderr", number> = { stdout: 0, stderr: 0 };
    return {
      onChunk: (stream: "stdout" | "stderr", text: string) => {
        if (lengths[stream] < maxChars) {
          parts[stream].push(text);
          lengths[stream] += text.length;
        }
      },
      text: (stream: "stdout" | "stderr") => parts[stream].join(""),
    };
  }

  async function runChecked(name: string, args: Record<string, unknown>): Promise<string> {
    // The schemas declare additionalProperties: false — enforce it, so
    // a misspelled argument is an error, not a silent no-op.
    const definition = AGENT_TOOL_DEFINITIONS.find((t) => t.name === name);
    if (definition) {
      const allowed = new Set(Object.keys(definition.parameters.properties));
      for (const key of Object.keys(args)) {
        if (!allowed.has(key)) throw new Error(`unexpected argument "${key}" for ${name}`);
      }
    }
    switch (name) {
      case "list_files": {
        const list = files().listFiles();
        return list.length === 0 ? "(project is empty)" : truncate(list.join("\n"));
      }
      case "read_file": {
        const path = stringArg(args, "path");
        const text = files().readText(path);
        if (text === undefined) throw new ToolError(`Error: no such file: ${path}`);
        return truncate(text);
      }
      case "write_file": {
        const path = stringArg(args, "path");
        if (typeof args.content !== "string") throw new Error('argument "content" must be a string');
        files().writeText(path, args.content);
        return `Wrote ${path}.`;
      }
      case "delete_file": {
        const path = stringArg(args, "path");
        // Existence is checked against the NORMALIZED path: spellings
        // like "./dir", "/dir" or "dir//" name the same directory, and
        // the raw-string prefix check used to miss all of them. The fs
        // check also sees EMPTY directories, which neither readText
        // nor listFiles can (both only see files) — an earlier version
        // built isDir from listFiles prefixes and reported an existing
        // empty directory as "no such file".
        if (!files().exists(path)) throw new ToolError(`Error: no such file: ${path}`);
        files().remove(path);
        return `Deleted ${path}.`;
      }
      case "run_command": {
        const command = stringArg(args, "command");
        const collected = collector();
        const { end, timedOut } = await runStreaming(
          (onChunk) => getSession().runPlanStreaming({ kind: "shell", command, label: command }, onChunk),
          collected.onChunk,
        );
        if (timedOut) {
          throw new ToolError(
            truncate(
              `Error: command timed out after ${timeoutMs}ms and was killed: ${command}\nstdout:\n${collected.text("stdout")}\nstderr:\n${collected.text("stderr")}`,
            ),
          );
        }
        const tail = !end
          ? "unknown"
          : end.type === "exit"
            ? `exit code: ${end.code ?? 0}`
            : end.type === "signal"
              ? `signal ${end.signal}`
              : end.type;
        return truncate(
          `$ ${command}\n${tail}\nstdout:\n${collected.text("stdout")}\nstderr:\n${collected.text("stderr")}`,
        );
      }
      case "run_file": {
        const path = stringArg(args, "path");
        const collected = collector();
        const { end, timedOut } = await runStreaming(
          (onChunk) => getSession().runFileStreaming(path, onChunk),
          (stream, text) => collected.onChunk(stream, text),
        );
        const output = `${collected.text("stdout")}${collected.text("stderr")}`;
        if (timedOut) {
          throw new ToolError(
            truncate(`Error: run_file timed out after ${timeoutMs}ms and was killed: ${path}\n${output}`),
          );
        }
        const tail =
          !end || end.type === "exit"
            ? `exit code ${end?.code ?? 0}`
            : end.type === "signal"
              ? `signal ${end.signal}`
              : end.type;
        return truncate(`${output}\n[${tail}]`);
      }
      case "fetch_guest": {
        const port = args.port;
        if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) {
          throw new Error('argument "port" must be an integer 1-65535');
        }
        if (args.path !== undefined && typeof args.path !== "string") {
          throw new Error('argument "path" must be a string');
        }
        const path = typeof args.path === "string" && args.path ? args.path : "/";
        // One deadline for the whole exchange: a guest server that
        // accepts the connection but never answers must not hang the
        // tool, and the body is read with a cap, not buffered whole.
        // The deadline is a race (not just the abort signal) so the
        // timeout holds even if a session ignores the signal.
        const abort = new AbortController();
        let timedOut = false;
        let rejectDeadline: (error: Error) => void = () => undefined;
        const deadline = new Promise<never>((_resolve, reject) => {
          rejectDeadline = reject;
        });
        const timer = setTimeout(() => {
          timedOut = true;
          abort.abort();
          rejectDeadline(new Error("timed out"));
        }, timeoutMs);
        const exchange = (async (): Promise<string> => {
          const response = await getSession().fetchGuest(port, path, { signal: abort.signal });
          let body = "";
          const reader = response.body?.getReader();
          if (reader) {
            const decoder = new TextDecoder();
            while (body.length <= maxChars) {
              const { done, value } = await reader.read();
              if (done) break;
              body += decoder.decode(value, { stream: true });
            }
            body += decoder.decode();
            await reader.cancel().catch(() => undefined);
          }
          return truncate(`HTTP ${response.status}\n${body}`);
        })();
        try {
          return await Promise.race([exchange, deadline]);
        } catch (error) {
          if (timedOut) {
            throw new ToolError(`Error: fetch_guest timed out after ${timeoutMs}ms (guest port ${port})`);
          }
          throw error;
        } finally {
          clearTimeout(timer);
        }
      }
      case "take_snapshot": {
        const bytes = await getSession().takeSnapshot();
        const id = `snap-${++snapshotCounter}`;
        let evicted: string | undefined;
        if (snapshots.size >= maxSnapshots) {
          evicted = snapshots.keys().next().value as string;
          snapshots.delete(evicted);
        }
        snapshots.set(id, bytes);
        return (
          `Snapshot saved as ${id} (${bytes.byteLength} bytes). Taking a snapshot stops the guest ` +
          "(a stopped snapshot is the reliable kind), so the host must reboot it before other tools can run." +
          (evicted
            ? ` The tool set keeps at most ${maxSnapshots} snapshots in memory, so the oldest (${evicted}) was dropped.`
            : "")
        );
      }
      case "restore_snapshot": {
        const id = stringArg(args, "snapshot_id");
        const bytes = snapshots.get(id);
        if (!bytes) throw new ToolError(`Error: unknown snapshot id: ${id}`);
        if (!options.reboot) {
          throw new ToolError(
            `Error: this host cannot reboot the guest from a snapshot. The snapshot bytes (${bytes.byteLength}) ` +
              "are held by the tool set (getSnapshot) — the host application must reboot the session with them.",
          );
        }
        // The callback gets a copy: a host that consumes or mutates
        // its input must not corrupt the stored snapshot.
        await options.reboot(bytes.slice());
        return `Guest rebooted from snapshot ${id}.`;
      }
      default:
        throw new ToolError(`Error: unknown tool ${name}`);
    }
  }

  async function executeInner(name: string, args: Record<string, unknown>): Promise<AgentToolResult> {
    try {
      if (typeof args !== "object" || args === null || Array.isArray(args)) {
        return { text: "Error: tool arguments must be an object.", isError: true };
      }
      return { text: await runChecked(name, args), isError: false };
    } catch (error) {
      if (error instanceof ToolError) return { text: error.message, isError: true };
      return {
        text: `Error: ${error instanceof Error ? error.message : String(error)}`,
        isError: true,
      };
    }
  }

  // Serialize executions: snapshot/restore reboot the guest, and two
  // tools racing on one guest corrupt each other's assumptions.
  let tail: Promise<unknown> = Promise.resolve();

  const toolSet: AgentToolSet = {
    tools: AGENT_TOOL_DEFINITIONS,
    call(name, args) {
      const task = tail.then(() => executeInner(name, args));
      tail = task.then(
        () => undefined,
        () => undefined,
      );
      return task;
    },
    execute(name, args) {
      return toolSet.call(name, args).then((result) => result.text);
    },
    getSnapshot: (id) => snapshots.get(id)?.slice(),
    dropSnapshot: (id) => snapshots.delete(id),
  };
  return toolSet;
}
