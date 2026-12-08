# Bring your own AI

Taboot ships **no built-in AI**. The web app is a pure workspace — editor, terminal, run, preview, templates, snapshots — and the packages are built so you can plug in *your own* AI, whichever model or framework you use, and give it full control over the guest: files, shell, dev servers, snapshots.

There are two ways in.

## 1. Agent tools in `@taboot/kernel`

`createAgentTools(session)` binds a framework-neutral tool set to a live `TabootSession`:

| Tool | What it does |
|---|---|
| `list_files` | List the project files (mounted at `/work` in the guest). |
| `read_file` | Read a project file. |
| `write_file` | Create/replace a project file. |
| `delete_file` | Delete a file (or a directory, recursively). |
| `run_command` | Run a shell command in the guest (time-boxed, output-capped). |
| `run_file` | Run a project file with its language's interpreter. |
| `fetch_guest` | HTTP request to a server running inside the guest. |
| `take_snapshot` | Snapshot the whole machine; returns a snapshot id. |
| `restore_snapshot` | Reboot the guest from a snapshot (needs a host `reboot` handler — the MCP server provides one). |

Each tool has a name, a human description, and a JSON Schema for its arguments. `execute(name, args)` always resolves with a string and never throws — failures come back as `Error: …`, ready to feed back to a model. A successful result can start with that same prefix (the file you read, or the program's own output). Hosts that need a boolean should call `call(name, args)`, which returns `{ text, isError }`.

Adapters render the same definitions for the two major tool-calling styles, with **no SDK dependency**:

```ts
import { TabootSession, createAgentTools, toOpenAiTools, toAnthropicTools } from "@taboot/kernel";

const session = await TabootSession.boot({ distro: "/path/to/alpine.erofs" });
const agent = createAgentTools(session);

// OpenAI-style function calling (Chat Completions shape):
const openAiTools = toOpenAiTools(agent.tools);
// → [{ type: "function", function: { name, description, parameters } }, …]
// (For the Responses API, lift name/description/parameters out of
// `function` one level — the adapter targets Chat Completions.)

// Anthropic tool use:
const anthropicTools = toAnthropicTools(agent.tools);
// → [{ name, description, input_schema }, …]
void anthropicTools;

// Wherever a tool call comes from, execute it the same way:
const result = await agent.execute("run_command", { command: "ls /work && python3 main.py" });
```

A minimal OpenAI-style loop looks like this (the SDK import is yours — Taboot doesn't depend on it):

```ts
import OpenAI from "openai"; // your dependency, your key

const client = new OpenAI();
type Message = OpenAI.Chat.Completions.ChatCompletionMessageParam;
const messages: Message[] = [
  { role: "user", content: "Create hello.py that prints a greeting, then run it." },
];

for (let step = 0; step < 20; step++) {
  const response = await client.chat.completions.create({
    model: "gpt-4o",
    messages,
    tools: openAiTools as OpenAI.Chat.Completions.ChatCompletionTool[],
  });
  const message = response.choices[0].message;
  messages.push(message);
  if (!message.tool_calls?.length) break;
  for (const call of message.tool_calls) {
    const args = JSON.parse(call.function.arguments || "{}");
    const result = await agent.execute(call.function.name, args);
    messages.push({ role: "tool", tool_call_id: call.id, content: result });
  }
}
```

The same shape works for Anthropic (`input_schema` blocks), for local models with function calling, and for any other framework — or skip frameworks and call `execute` from your own loop. Note the step cap: always bound an agent loop.

## 2. MCP: `@taboot/mcp`

If your AI is an MCP client (Claude Code, and a growing list of others), you don't write any loop at all. `@taboot/mcp` is a stdio MCP server that boots a Taboot guest in Node and exposes the same tools over the Model Context Protocol:

```sh
claude mcp add taboot -- npx -y @taboot/mcp
```

Configuration is by environment (`TABOOT_DISTRO`, `TABOOT_MEMORY_MB`, `TABOOT_WISP_URL`, `TABOOT_PERSIST_DISK`) — see the [package README](https://github.com/foisalislambd/taboot/blob/main/packages/mcp/README.md).

## Safety notes

- The guest is a sandbox: an agent's commands run inside the VM, not on your host. Project files live in the guest's `/work` mount.
- Networking is off unless you configure Wisp; with Wisp on, the SDK's domain allowlist applies.
- `run_command` is time-boxed and output-capped, but an agent can still loop — cap steps in your loop, as in the example.
- Snapshots stop the guest (a stopped snapshot is the reliable kind); the host reboots it — the MCP server does this automatically.
