import type { ProjectFiles, TabootSession } from "@taboot/kernel";

/**
 * The vibe-coding agent loop. Talks to any OpenAI-compatible
 * /chat/completions endpoint with the user's own API key (BYO key — the
 * key is kept in localStorage on this device only and is sent only to
 * the endpoint the user configured).
 *
 * The model gets four real tools, executed against the live guest and
 * project: list_files, read_file, write_file, run_command. Nothing is
 * simulated: if no key is configured the panel never calls this module.
 */

export interface AiSettings {
  endpoint: string;
  model: string;
  apiKey: string;
}

export interface AiMessage {
  role: "user" | "assistant" | "tool" | "error";
  text: string;
}

interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

const TOOLS = [
  {
    type: "function",
    function: {
      name: "list_files",
      description: "List all files in the user's project (mounted at /work in the guest).",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  },
  {
    type: "function",
    function: {
      name: "read_file",
      description: "Read a project file's text content.",
      parameters: {
        type: "object",
        properties: { path: { type: "string", description: "Project-relative path, e.g. main.py" } },
        required: ["path"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "write_file",
      description: "Create or replace a project file with the given full content.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Project-relative path, e.g. main.py" },
          content: { type: "string", description: "The file's full new content" },
        },
        required: ["path", "content"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "run_command",
      description:
        "Run a shell command in the guest Linux (working directory /work) and return its stdout, stderr and exit code. Use it to run and test the code you write.",
      parameters: {
        type: "object",
        properties: { command: { type: "string", description: "The shell command line" } },
        required: ["command"],
        additionalProperties: false,
      },
    },
  },
] as const;

const MAX_STEPS = 14;
const MAX_TOOL_OUTPUT = 6000;
const RUN_COMMAND_TIMEOUT_MS = 60_000;
/** History is resent with every send: keep only the recent tail. */
const MAX_HISTORY_MESSAGES = 20;
const MAX_HISTORY_CHARS = 24_000;

function truncate(text: string): string {
  return text.length > MAX_TOOL_OUTPUT ? text.slice(0, MAX_TOOL_OUTPUT) + "\n... [truncated]" : text;
}

async function runTool(
  name: string,
  argsJSON: string,
  session: TabootSession,
  files: ProjectFiles,
): Promise<string> {
  let args: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(argsJSON);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return "Error: tool arguments must be a JSON object.";
    }
    args = parsed as Record<string, unknown>;
  } catch {
    return "Error: tool arguments were not valid JSON.";
  }
  // Every tool failure becomes a tool result the model can react to —
  // never an exception that aborts the whole run mid-conversation.
  try {
    return await runToolChecked(name, args, session, files);
  } catch (error) {
    return `Error: ${error instanceof Error ? error.message : String(error)}`;
  }
}

async function runToolChecked(
  name: string,
  args: Record<string, unknown>,
  session: TabootSession,
  files: ProjectFiles,
): Promise<string> {
  switch (name) {
    case "list_files":
      return files.listFiles().join("\n") || "(project is empty)";
    case "read_file": {
      const path = String(args.path ?? "");
      const text = files.readText(path);
      return text === undefined ? `Error: no such file: ${path}` : truncate(text);
    }
    case "write_file": {
      const path = String(args.path ?? "");
      files.writeText(path, String(args.content ?? ""));
      return `Wrote ${path}.`;
    }
    case "run_command": {
      const command = String(args.command ?? "");
      // Time-boxed: a model-issued `sleep infinity` or `yes` must not
      // lock the panel forever. On timeout the SDK kills the program
      // and exec rejects, which runTool turns into a tool result.
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), RUN_COMMAND_TIMEOUT_MS);
      try {
        const result = await session.execShell(command, { signal: abort.signal });
        return truncate(
          `$ ${command}\nexit code: ${result.exitCode ?? `signal ${result.signal}`}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
        );
      } finally {
        clearTimeout(timer);
      }
    }
    default:
      return `Error: unknown tool ${name}`;
  }
}

interface CompletionResponse {
  choices?: Array<{
    message?: { content?: string | null; tool_calls?: ToolCall[] };
  }>;
  error?: { message?: string };
}

/**
 * Run the agent on `prompt`. Events are reported through `onMessage` as
 * they happen (assistant text and tool activity). Throws on transport or
 * API errors; the caller shows the error — nothing is faked.
 */
export async function runAgent(args: {
  settings: AiSettings;
  session: TabootSession;
  files: ProjectFiles;
  prompt: string;
  history: AiMessage[];
  onMessage: (message: AiMessage) => void;
}): Promise<void> {
  const { settings, session, files, prompt, onMessage } = args;
  // Accept both a base URL and a full /chat/completions URL.
  const endpoint = settings.endpoint.replace(/\/+$/, "").replace(/\/chat\/completions$/, "");
  const history: ChatMessage[] = [];
  let historyChars = 0;
  const usable = args.history.filter((m) => m.role === "user" || m.role === "assistant");
  for (const m of usable.slice(-MAX_HISTORY_MESSAGES).reverse()) {
    if (historyChars + m.text.length > MAX_HISTORY_CHARS) break;
    historyChars += m.text.length;
    history.unshift({ role: m.role as "user" | "assistant", content: m.text });
  }
  const messages: ChatMessage[] = [
    {
      role: "system",
      content:
        "You are Taboot's coding agent. The user is working in a real Linux guest that runs inside their browser tab. " +
        "Their project files are mounted at /work. Use the tools to inspect, write and run code. " +
        "Prefer small, complete, working changes. After writing code, run it with run_command to check it works, and fix errors you see. " +
        "When you are done, briefly say what you built and how to run or preview it.",
    },
    ...history,
    { role: "user", content: prompt },
  ];

  for (let step = 0; step < MAX_STEPS; step++) {
    const response = await fetch(`${endpoint}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${settings.apiKey}`,
      },
      body: JSON.stringify({ model: settings.model, messages, tools: TOOLS }),
    });
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(`AI endpoint returned ${response.status}: ${body.slice(0, 400)}`);
    }
    const data = (await response.json()) as CompletionResponse;
    if (data.error) throw new Error(data.error.message ?? "AI endpoint returned an error");
    const message = data.choices?.[0]?.message;
    if (!message) throw new Error("AI endpoint returned no message");

    const toolCalls = message.tool_calls ?? [];
    messages.push({ role: "assistant", content: message.content ?? null, tool_calls: toolCalls });
    if (message.content) onMessage({ role: "assistant", text: message.content });
    if (toolCalls.length === 0) return;

    for (const call of toolCalls) {
      // A non-conforming endpoint can return malformed tool calls;
      // answer those we can and report the rest instead of crashing.
      if (!call || typeof call.id !== "string" || !call.function || typeof call.function.name !== "string") {
        onMessage({ role: "error", text: "The AI endpoint returned a malformed tool call; it was skipped." });
        continue;
      }
      onMessage({ role: "tool", text: `${call.function.name}(${call.function.arguments})` });
      const result = await runTool(call.function.name, call.function.arguments, session, files);
      messages.push({ role: "tool", tool_call_id: call.id, content: result });
    }
  }
  onMessage({
    role: "assistant",
    text: "I stopped after the maximum number of steps. Ask me to continue if the work is not finished.",
  });
}
