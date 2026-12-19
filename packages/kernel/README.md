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
import { ProjectFiles, TabootSession } from "@taboot/kernel";

// A project, mounted into the guest at /work.
const files = new ProjectFiles({
  "hello.sh": "echo \"hello from $(uname -s) $(uname -m)\"\n",
});

// Boot a real Linux guest (in a browser tab, or in Node like here).
// `distro` is a URL (range-requestable) or a local image path.
const session = await TabootSession.boot({
  distro: "https://github.com/foisalislambd/taboot/releases/download/distros-v1/alpine.erofs",
  files,
});

// Run a file with its language's run plan, streaming the output.
// (Python, Node, C, Go, … work the same way once the interpreter is
// installed in the guest — e.g. `apk add python3` with networking on.
// In a browser, call checkBrowserSupport() first: JSPI is required.)
const run = await session.runFileStreaming("hello.sh", (_stream, text) => {
  process.stdout.write(text);
});
const end = await run.done;
console.log("exit:", end.type === "exit" ? end.code : end.type);

// Or run any shell command.
const uname = await session.exec("uname", ["-a"]);
console.log(uname.stdout.trim());

await session.stop();
```

This example is verified: it typechecks against this package and
runs end-to-end in Node against the real guest.

## What's inside

- `TabootSession` — boot/exec/spawn (pty + pipes), streaming runs,
  `fetchGuest` preview requests, `onKnock` port-open notifications,
  snapshots, persistent OPFS/IndexedDB data disk, optional `zram` /
  `zswap`, HTTP distro options (`ignoreValidator`, `cacheTurns`,
  `distroSha256`), Wisp networking with a host allowlist (`policyBackend`).
- `ProjectFiles` — the `MemoryFs`-backed project mounted at `/work`.
- Pure helpers: `detectLanguage`, `runPlanFor` (python/node/shell/lua/awk/C/Go/
  Rust/Ruby/PHP), `TEMPLATES` (Python, JavaScript, Lua, Shell, Awk, Static Web),
  `isAllowedHost`, `inlineStaticSite` (serverless static previews).
- Agent tools: `createAgentTools(session)` — framework-neutral tools
  (file CRUD, `run_command`, `run_file`, `fetch_guest`, snapshots)
  with `toOpenAiTools` / `toAnthropicTools` adapters. Taboot ships no
  built-in AI; bring your own — see the repo's `docs/AI.md`, or use
  `@taboot/mcp` to serve the same tools over MCP.

Full documentation: https://github.com/foisalislambd/taboot/blob/main/docs/ARCHITECTURE.md

## License

MIT (this wrapper). The `unkernel` SDK is MIT; the Linux kernel it
loads is GPL-2.0-only and ships as a separate component inside the
`unkernel` package — see the licence note at the top.
