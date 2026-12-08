# @taboot/kernel

Taboot's typed TypeScript wrapper over the [`unkernel`](https://www.npmjs.com/package/unkernel)
SDK: boot a **real Linux kernel** (compiled to WebAssembly) in a browser
tab or in Node, run programs in it, mount project files, preview guest
servers, snapshot and restore the machine.

> Licence split: this wrapper is MIT. The `unkernel` SDK is MIT; the
> Linux kernel it loads is GPL-2.0-only and ships as a separate component
> inside the `unkernel` package — this package contains no kernel code.

## Install

```sh
npm install @taboot/kernel
```

Also published to GitHub Packages as `@<owner>/kernel` — `<owner>` is
the repository owner (GitHub Packages requires the scope to match it).

## Quick start

```ts
import { ProjectFiles, TabootSession, checkBrowserSupport } from "@taboot/kernel";

const support = await checkBrowserSupport();
if (!support.ok) throw new Error(support.problems.join("; "));

const files = new ProjectFiles({ "main.py": "print('hello from Linux')\n" });
const session = await TabootSession.boot({
  distro: "/distros/alpine.erofs", // URL (range-requestable) or Node path
  files,                            // mounted into the guest at /work
});

const run = await session.runFileStreaming("main.py", (stream, text) => {
  console.log(stream, text);
});
await run.done;
await session.stop();
```

## What's inside

- `TabootSession` — boot/exec/spawn (pty + pipes), streaming runs,
  `fetchGuest` preview requests, snapshots, persistent OPFS/IndexedDB
  data disk, Wisp networking with a host allowlist (`policyBackend`).
- `ProjectFiles` — the `MemoryFs`-backed project mounted at `/work`.
- Pure helpers: `detectLanguage`, `runPlanFor` (python/node/shell/C/Go/
  Rust/Ruby/PHP), `TEMPLATES` (starter projects), `isAllowedHost`,
  `inlineStaticSite` (serverless static previews).
- Agent tools: `createAgentTools(session)` — framework-neutral tools
  (file CRUD, `run_command`, `run_file`, `fetch_guest`, snapshots)
  with `toOpenAiTools` / `toAnthropicTools` adapters. Taboot ships no
  built-in AI; bring your own — see the repo's `docs/AI.md`, or use
  `@taboot/mcp` to serve the same tools over MCP.

Full documentation: https://github.com/foisalislambd/taboot/blob/main/docs/ARCHITECTURE.md
