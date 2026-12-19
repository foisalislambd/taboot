# Taboot

### A whole Linux, booted in a browser tab.

[![CI](https://github.com/foisalislambd/taboot/actions/workflows/ci.yml/badge.svg)](https://github.com/foisalislambd/taboot/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/foisalislambd/taboot)](https://github.com/foisalislambd/taboot/releases)
[![npm: @taboot/kernel](https://img.shields.io/npm/v/@taboot/kernel)](https://www.npmjs.com/package/@taboot/kernel)
[![License: MIT](https://img.shields.io/github/license/foisalislambd/taboot)](LICENSE)

Taboot runs a **real Linux kernel** — compiled to WebAssembly by the
[`unkernel`](https://github.com/pithings/unkernel) project — inside a
browser tab, and wraps it in a complete coding workspace: a Monaco
editor, a real terminal, one-click runs, live preview, snapshots, and
agent tools for your own AI. There is **no server-side compute**: the
machine that runs your code is the one in front of you. The Alpine
guest image is ~4 MB, the kernel boots in seconds, the guest is a
genuine aarch64 Linux (not a simulation), and everything — editor,
terminal, your files, the guest disk — lives on your device.

**Try it:** [foisalislambd.github.io/taboot](https://foisalislambd.github.io/taboot/)
· **Run it locally:** `npx @taboot/cli`
· **Embed it:** `npm install @taboot/kernel`
· **Give your AI a Linux:** `claude mcp add taboot -- npx -y @taboot/mcp`

## Table of contents

- [Features](#features)
- [Templates](#templates)
- [Architecture](#architecture)
- [Packages](#packages)
- [Quick start](#quick-start)
- [Configuration reference](#configuration-reference)
- [Hosting & deployment](#hosting--deployment)
- [Releases & publishing](#releases--publishing)
- [Browser support & honest limits](#browser-support--honest-limits)
- [Development](#development)
- [Roadmap](#roadmap)
- [Contributing](#contributing)
- [License & third-party](#license--third-party)

## Features

**The guest**

- **Real Linux in a tab** — a genuine Linux 7.x kernel (WebAssembly)
  booting an Alpine or Debian 13 userland of unmodified aarch64
  binaries. `apk add python3`, `pip install`, `npm install` — it is a
  computer, not a demo. (Package installs need guest networking, below.)
- **Every language** the distro package manager carries — Python,
  Node.js, shell, C, Go, Rust, Ruby, PHP and more. Run plans are built
  in for Python/Node/shell/C/Go/Rust/Ruby/PHP, including
  compile-and-run for C and Rust; the images also carry `node`/`npm`/
  `bun`/`uv` shims that fetch the real tool on first use.

**The workspace**

- **Monaco editor + file tree** — your project is mounted in the guest
  at `/work`; guest-side writes show up in the editor, editor writes
  are instantly in the guest.
- **Real terminal** — an xterm.js pane attached to a guest login shell
  (a real pty, not a command box).
- **Run / Stop** — language auto-detection (extension, then shebang),
  output streamed live, a Stop button that actually stops (SIGTERM,
  then SIGKILL for programs that trap it).
- **Live preview, two ways** — run a dev server *inside the guest* and
  see its page (fetched through the guest's loopback), or preview a
  static `index.html` project instantly from the files themselves.
- **Templates** — welcome screen for Python, JavaScript, TypeScript, Node, Express, Vite (vanilla, React, Vue, Svelte), Next.js, Lua, Shell, Awk, Go, and static HTML. See [Templates](#templates).
- **Persistence** — the guest disk (installed packages, home dir)
  survives reloads in OPFS/IndexedDB; project files are kept
  on-device; whole-machine **snapshots** can be saved to a file and
  restored later.
- **Settings** — distro (Alpine/Debian), guest memory (automatic,
  512 MiB, 1 GiB, 2 GiB), networking on/off + Wisp endpoint,
  persistent-disk toggle, disk reset.
- **Boot screen with a real support check** — WebAssembly JSPI is
  detected up front, with a plain-language explanation when a browser
  is too old.

**Bring your own AI** — Taboot ships **no built-in AI** and holds no
API keys. Instead:

- `@taboot/kernel` exposes **nine agent tools** bound to a live
  session — `list_files`, `read_file`, `write_file`, `delete_file`,
  `run_command`, `run_file`, `fetch_guest`, `take_snapshot`,
  `restore_snapshot` — with dependency-free adapters for OpenAI
  function calling and Anthropic tool use. See [docs/AI.md](docs/AI.md).
- `@taboot/mcp` serves the same tools over the Model Context
  Protocol, so Claude Code (or any MCP client) gets a full Linux
  sandbox.

**Networking (optional)**

- Guest internet runs over the **Wisp** protocol through
  `@taboot/wisp`, a launcher + allowlist bundle for an upstream Wisp
  server. Taboot's allowlist limits guests to package registries and
  common dev hosts, enforced in the page by the kernel wrapper's
  `policyBackend`.
- With networking off, everything else works fully offline.

**Privacy & offline**

- Your code runs **on your device**; there is no Taboot server to send
  it to. Project files and the guest disk live in your browser's
  storage (or, for the CLI, on your disk).
- After the first load, the app and the guest image are cached (by
  the browser, or on disk by the CLI), so repeat visits work offline;
  the guest itself never needs the network except for package
  installs.

## Templates

The [live demo](https://foisalislambd.github.io/taboot/) opens on a
welcome screen: search or filter, then pick a card. The editor is a
VS Code-style workspace (activity bar, file explorer with create /
rename / delete, editor tabs, bottom terminal and output, status bar,
command palette with Ctrl+Shift+P or F1, quick open with Ctrl+P,
Ctrl+B for the sidebar, Ctrl+` for the terminal, Ctrl+S to mark the
file saved). **Reset template** restores
the open template. The activity-bar templates button opens the picker
again.

Runtimes are not in the JavaScript bundle. The first Run of a template
fetches only what that template needs from the same site
(`scripts/fetch-runtimes.mjs` puts the large files into the Pages
build; they are not committed). The guest still has no network.

| Template | What it does | How Run works |
| --- | --- | --- |
| Python | Sieve of Eratosthenes | MicroPython (~200 KB) as `python3`. No floats. A real `python3` already on `PATH` wins. |
| JavaScript | The same sieve | QuickJS (~750 KB). The Node.js template is separate. |
| TypeScript | The same sieve, typed | Node `--experimental-strip-types`. |
| Node.js | HTTP page | Node's `node:http`, preview shows `node-ok`. |
| Express | Official express-generator app | Node plus a prebuilt Express 4 pack. The preview is the Express welcome page, and **Ask the API** returns `express-ok`. |
| Vite | Official Vite vanilla starter | Prebuilt Vite 8 pack (rolldown musl build). The counter runs in the preview. Edits hot-update. |
| Vite React / Vue / Svelte | Official `create-vite` starters | Same Vite pack (React, Vue, and Svelte). Each counter increments, and React state survives an edit. |
| Next.js | Official `create-next-app` (App Router, TypeScript, Tailwind) | Prebuilt Next pack including `@next/swc-linux-arm64-musl` and Tailwind. The Next client hydrates, client navigation keeps state, and `/api/hello` returns `next-ok`. |
| Lua | Sieve | Lua 5.4 (~300 KB). |
| Shell | Sum of squares, then primes | BusyBox ash, already in the image. |
| Awk | Word counts | BusyBox awk. |
| Go | Sum of squares | Official linux/arm64 Go toolchain (~67 MB), `GOTOOLCHAIN=local`, no proxy. |
| Static Web | HTML page | Preview renders the files. Nothing to run. |

Node's musl build needs `libgcc`, which the BusyBox image does not
include, so the page also fetches Alpine's `libgcc_s.so.1` and points
`LD_LIBRARY_PATH` at it. The framework templates are the official
starter projects (`create-vite@latest`, `create-next-app` with the App
Router, TypeScript, and Tailwind, and `express-generator` with EJS),
with `node_modules` supplied by the prebuilt packs. The preview iframe
is a real page at `/__guest__/8000/` (under the site base, so
`/taboot/__guest__/8000/` on GitHub Pages). A service worker proxies
every request on that path to the guest. Vite and Next are started
with that path as `base` / `basePath`, so their client, navigation,
and API routes stay inside the worker's scope. The browser cannot open
a WebSocket into the guest; the preview document uses a small socket
shim and the page carries the HMR protocol over the guest's TCP port.
If no hot update arrives, the preview reloads. **Run** opens the
terminal, types the real command (`node …/vite.js`, `next dev`, `go run`,
and the rest), and streams the guest's output. The status bar shows the
running task. **Stop** sends Ctrl+C. A second terminal tab is a free
shell. When the port accepts a connection, a toast offers **Open in
preview**. On a phone or tablet the activity bar collapses, and Editor,
Preview, and Terminal are tabs. `next/font/google` is
omitted because the guest has no network; image optimization is off so
the logo does not need `sharp`.

**Import.** The title bar imports a public GitHub repo (or
`owner/repo`, or a `/tree/branch/folder` URL) through `api.github.com`,
which allows browser CORS. A token for a private repo stays in that
form's memory and is sent only to `api.github.com`. Limits: 400 files,
512 KB per file, about 4 MB total. `node_modules`, `.git`, `dist`,
and `.next` are skipped. The same limits apply to dropped files, a
folder, or a zip (zip archives up to 12 MB). **Export** downloads the
project as a zip. The runtime is guessed from `package.json` and the
file names. Run links the matching prebuilt pack and does not run
`npm install` — the guest has no network. Dependencies that are
already in that pack are reported as resolved; anything else is named
in the notice, because the preview cannot fetch it. A copied Vite or
Next config is pointed at the preview path when that edit is obvious.

Markers you can look for: `python-ok`, `js-ok`, `ts-ok`, `node-ok`,
`express-ok`, `next-ok`, `lua-ok`, `shell-ok`, `awk-ok`, `go-ok`. The
Vite starters show their own **Count is** button instead of a marker.

**Not in the picker.** Each of these needs a toolchain that does not
run on this musl image at a size worth shipping, or is not a separate
program from one we already run:

- **C and C++** — no compiler in the image. A musl C++ toolchain is
  hundreds of megabytes; TinyCC still needs a libc archive and
  headers we do not ship.
- **Rust** — the rustup toolchain is on the order of 200 MB.
- **Java** — public JREs are glibc builds and do not start on musl.
- **Ruby, PHP, Perl** — no static musl build small enough to fetch
  on demand was available without a from-scratch cross compile.
- **Bash** — the image's shell is BusyBox ash. That is the Shell template.

With a Wisp proxy that allows this origin, the terminal can still
`apk add` those packages and the existing run plans (`cc`, `rustc`,
`ruby`, `php`, …) will use them.

## Architecture

```mermaid
flowchart TB
    subgraph Browser["Browser tab"]
        Web["@taboot/web — React UI<br/>Monaco editor · xterm terminal · preview"]
        Kernel["@taboot/kernel — typed wrapper<br/>sessions · project files · run plans<br/>network allowlist · agent tools"]
        Guest["unkernel guest<br/>real Linux kernel (Wasm)<br/>Alpine / Debian aarch64 userland"]
        Web --> Kernel
        Kernel --> Guest
    end
    subgraph Host["Optional host-side pieces"]
        Wisp["@taboot/wisp<br/>Wisp proxy launcher + allowlist"]
        Assets["GitHub Releases (distros-v1) / npm CDN<br/>guest distro images"]
    end
    Guest <-.->|"Wisp WebSocket — guest internet, allowlisted"| Wisp
    Browser <-.->|"distro image, HTTP Range download"| Assets
```

The web app, the kernel wrapper and the guest all run in the tab.
`@taboot/mcp` reuses the same wrapper in Node (no browser) to serve
the agent tools over MCP, and `@taboot/cli` serves the built web app
locally with the cross-origin-isolation headers and Range support the
guest needs. Details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Packages

Five packages are published to npm (and mirrored to GitHub Packages
under the repo owner's scope); the web app is the deployed site and
stays private. Sizes are the measured npm tarballs.

| Package | What it is | Size | Install |
|---|---|---|---|
| [`@taboot/kernel`](packages/kernel) | Typed TypeScript wrapper over the `unkernel` SDK: sessions, project files, run plans, allowlists, snapshots, agent tools | ~27 KB | `npm install @taboot/kernel` |
| [`@taboot/mcp`](packages/mcp) | MCP stdio server (`taboot-mcp`): boots a guest in Node and serves the agent tools to any MCP client | ~5 KB | `npx -y @taboot/mcp` |
| [`@taboot/cli`](packages/cli) | Local server (`taboot`): serves Taboot with COOP/COEP headers + Range support; downloads the guest image and runtimes once and caches them | ~7.4 MB | `npx @taboot/cli` |
| [`@taboot/wisp`](services/wisp) | Wisp proxy launcher (`taboot-wisp`) + host allowlist for guest networking | ~5 KB | `npm install -g @taboot/wisp` |
| [`@taboot/distro-alpine`](packages/distro-alpine) | The Alpine guest image (`alpine.erofs`) as an npm asset package, for CDN loading | ~3.98 MB | `npm install @taboot/distro-alpine` |
| `@taboot/web` (private) | The Vite + React app — the deployed site | — | — |

## Quick start

### 1. Just use the website

Open **[foisalislambd.github.io/taboot](https://foisalislambd.github.io/taboot/)**
in a JSPI-capable browser (Chrome/Edge 137+, Firefox 153+, Safari
27+). The guest boots in the tab; nothing to install, no account.

### 2. Run it locally

```sh
npx @taboot/cli
# → Taboot is running at http://127.0.0.1:4173/
```

The first run downloads the ~4 MB Alpine image once into
`~/.cache/taboot/distros/` and reuses it after that. Guest runtimes
(Node, Next, Go, the framework packs) download on first use into
`~/.cache/taboot/runtimes/`. Fully offline instead:
`npx @taboot/cli --distro /path/to/alpine.erofs` (or set
`TABOOT_DISTRO_PATH`). Options: `--port`, `--host`, `--root <dir>`
to serve your own build of the app.

### 3. Embed @taboot/kernel in your own project

```sh
npm install @taboot/kernel
```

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
// installed in the guest — e.g. `apk add python3` with networking on.)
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

This example is verified: it typechecks against the published
package and runs end-to-end in Node. Full API tour:
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) ·
agent tools: [docs/AI.md](docs/AI.md).

### 4. Give your AI a Linux (MCP)

Claude Code:

```sh
claude mcp add taboot -- npx -y @taboot/mcp
```

Any MCP client (JSON config):

```json
{
  "mcpServers": {
    "taboot": {
      "command": "npx",
      "args": ["-y", "@taboot/mcp"],
      "env": { "TABOOT_DISTRO": "alpine" }
    }
  }
}
```

The model gets the nine agent tools (files, shell, dev-server
checks, snapshots) inside a real guest. Configuration is by
environment — see the reference below and
[packages/mcp](packages/mcp).

## Configuration reference

Only what actually exists in the code:

**`taboot` (CLI)** — flags and environment

| Setting | Default | Meaning |
|---|---|---|
| `--port <n>` | `4173` | Listen port |
| `--host <addr>` | `127.0.0.1` | Listen address |
| `--root <dir>` | bundled app | Serve a different build of the web app |
| `--distro <path>` / `TABOOT_DISTRO_PATH` | — | Local guest image to serve (offline use); validated at startup |
| `TABOOT_DISTRO_URL` | distros-v1 release base | Base URL the images are downloaded from |
| `TABOOT_DISTRO_CACHE_DIR` | `~/.cache/taboot/distros` | Where downloaded images are cached |

**`taboot-mcp` (MCP server)** — environment

| Variable | Default | Meaning |
|---|---|---|
| `TABOOT_DISTRO` | `alpine` | `alpine`/`debian` to fetch that image, or a local path / https URL to an `.erofs` |
| `TABOOT_MEMORY_MB` | SDK default | Guest RAM in MiB, integer 128–16384 |
| `TABOOT_WISP_URL` | — | `ws://`/`wss://` Wisp endpoint for guest networking (unset = no network) |
| `TABOOT_PERSIST_DISK` | off | `1`/`true`/`yes` asks for a persistent data disk (degrades loudly in Node — the SDK's data disks are browser stores) |
| `TABOOT_BOOT_TIMEOUT_MS` | `180000` | Boot/reboot deadline in ms (integer ≥ 1000) |

**`taboot-wisp` (Wisp launcher)** — environment

| Variable | Default | Meaning |
|---|---|---|
| `PORT` / `HOST` | `8080` / `127.0.0.1` | Where `/healthz` and `/config` are served |
| `WISP_UPSTREAM_CMD` | — | The upstream Wisp server command to spawn and supervise |
| `WISP_UPSTREAM_PORT` | — | Upstream's listen port; `/healthz` TCP-probes it for real liveness |
| `TABOOT_ALLOWLIST_PATH` | bundled `allowlist.json` | Override the host allowlist file |

**Web app build** — `VITE_*` variables baked in at build time:
`VITE_DISTRO_URL`, `VITE_DEBIAN_URL` (guest image locations),
`VITE_WISP_URL` (default Wisp endpoint), `VITE_BASE` (URL base path),
`VITE_COI=1` (service-worker isolation build, for hosts without
header control — the GitHub Pages build).

## Hosting & deployment

**Primary: GitHub Pages.**
`.github/workflows/pages.yml` deploys the site on every push to
`main`. The distro images are copied into that artifact (same origin
as the page). Release assets (tag `distros-v1`) are what the CLI
downloads; a browser cannot fetch them, because the redirect sends no
`Access-Control-Allow-Origin`. Pages cannot set COOP/COEP headers, so
the Pages build registers a service worker that adds them on the
document (coi-serviceworker technique).
**Alternative: Cloudflare Pages** (or any static host that can set
real headers — no service worker needed). The `taboot` CLI is the
zero-config local option. Full guide: [docs/HOSTING.md](docs/HOSTING.md).

## Releases & publishing

`VERSION.md` is the only place the version lives. Push a higher
version to `main` and `.github/workflows/release.yml`:

1. syncs the version into every `package.json` + the lockfile and
   commits that,
2. verifies (typecheck, all tests, build),
3. publishes the five packages to **npm via Trusted Publishing
   (OIDC — there is no `NPM_TOKEN` anywhere)** and to GitHub Packages
   under the repo owner's scope,
4. creates the `vX.Y.Z` tag and a GitHub Release with the web zip +
   npm tarballs.

Same/lower version → the run finishes green and does nothing.
Re-runs converge: per-registry existence checks publish only what is
missing, and the Release is created last.

**Trusted Publisher values** (npmjs.com → package → Settings →
Trusted Publisher → GitHub Actions), one entry per package:
organization/user = the GitHub repo owner (`foisalislambd`),
repository = `taboot`, workflow filename = `release.yml`,
environment = *(empty)*. A package must exist before a trusted
publisher can be attached, so a brand-new package's first publish is
manual; every release after that is fully automated. Full story:
[docs/PUBLISHING.md](docs/PUBLISHING.md).

## Browser support & honest limits

- **Browsers**: WebAssembly **JSPI** is a hard requirement —
  Chrome/Edge 137+, Firefox 153+, Safari 27+. The boot screen checks
  and explains this instead of failing mysteriously.
- The **in-browser boot path** is checked by `npm run test:e2e`
  (Playwright, Chromium, the built `taboot` CLI with COOP/COEP): the
  guest boots, a shell runs, and project edits survive a reload.
  That smoke pins guest RAM to 512 MiB; the UI default is still
  automatic. The same SDK calls are also verified against the real
  guest in Node (`npm run smoke`).
- Guest CPUs are **emulated** (aarch64): interactive programs and dev
  servers feel fine; heavy compiles are slower than native.
- **Guest-server preview** is a real page on this origin: a service
  worker proxies `/__guest__/<port>/` to the guest, including
  sub-resources and HMR. Static preview inlines CSS/JS when there is
  no server.
- **Guest internet needs a Wisp server you deploy**; offline work
  needs none.
- The base Alpine image is minimal: extra languages/tools are one
  `apk add` away (with networking on).

## Development

```sh
npm install
npm run fetch-distro   # downloads the Alpine image into apps/web/public/distros/
npm run dev            # http://localhost:5173

npm run typecheck      # builds @taboot/kernel, then typechecks every workspace
                          # (mcp typechecks against kernel's built declarations)
npm test               # kernel + CLI + wisp + MCP + script tests
npm run build          # kernel → web → wisp → cli → mcp
npm run test:e2e       # Playwright: boot the guest in Chromium (needs the build and the Alpine image)
npm run smoke          # boot the real guest in Node and exercise the wrapper
npm run test:bin       # pack all packages, install into a clean prefix, run every bin
```

| Path | What |
|---|---|
| `apps/web` | `@taboot/web` — the Vite + React app (private; the deployed site) |
| `packages/kernel` | `@taboot/kernel` — the published SDK wrapper |
| `packages/mcp` | `@taboot/mcp` — `taboot-mcp`, the agent tools over MCP |
| `packages/cli` | `@taboot/cli` — `taboot`, the local server |
| `packages/distro-alpine` | `@taboot/distro-alpine` — the Alpine image as an npm asset |
| `services/wisp` | `@taboot/wisp` — the Wisp proxy launcher + allowlist |
| `scripts/` | `fetch-distro.mjs`, `check-release.mjs`, `bundle-web-app.mjs`, `smoke-node.mjs`, `bin-smoke.mjs` |
| `docs/` | Architecture, hosting, publishing, AI, roadmap |
| `VERSION.md` | The single source of truth for the release version |

## Roadmap

[docs/ROADMAP.md](docs/ROADMAP.md) — shipped state and what's next
(git-in-guest, share links, more first-run language helpers), with
the known limits stated plainly.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). The short version: Node 24.20+,
licence hygiene (never copy kernel/unkernel code — the SDK is an
external dependency), no fake features, TypeScript strict, tests for
pure logic, `npm run typecheck && npm test && npm run build` before
pushing.

## License & third-party

Taboot's own code is **MIT** — see [LICENSE](LICENSE). The
`unkernel` SDK is MIT; the **Linux kernel it loads is GPL-2.0-only**
and ships as a separate component inside the `unkernel` package —
Taboot contains no kernel code and does not relicense it. The distro
images keep their own licences. The demo's bundled interpreters
(MicroPython, QuickJS, Lua, all MIT) are credited in
`apps/web/public/runtimes/NOTICE`. Full breakdown:
[THIRD-PARTY.md](THIRD-PARTY.md).
