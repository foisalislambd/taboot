# Taboot

### A whole Linux, booted in a browser tab.

Taboot is a web platform that runs a **real Linux kernel** — compiled to
WebAssembly by the [`unkernel`](https://github.com/pithings/unkernel)
project — inside a browser tab, and wraps it in a friendly coding
workspace: a file editor, a real terminal, one-click runs in any
language, and a live preview. **No server-side
compute**: the machine that runs your code is the one in front of you.

> **Status:** 0.1.0 — a working prototype. See
> [Known limits](#known-limits-honest-version) before you rely on it.

## Why

- **Zero setup.** Open the page, get a Linux shell in about a second.
  No accounts, no containers to provision, nothing to install.
- **Real Linux, not a simulation.** A genuine kernel boots; guest
  programs are unmodified aarch64 binaries. `apk add python3`, `pip`,
  `npm install` — it is a computer, not a demo. (Installing packages
  needs guest networking via a Wisp proxy — see below.)
- **Private by architecture.** Your code runs on your device. Project
  files and the guest disk live in your browser's storage.
- **Every language.** Python, Node.js, shell, C, Go, Rust, Ruby, PHP —
  anything the guest's package manager carries.

## Features

- **Boot screen** with a real browser-support check (WebAssembly JSPI)
  and a friendly explanation when a browser is too old.
- **Workspace**: file tree + Monaco editor; your project is mounted in
  the guest at `/work`, and guest-side writes show up in the editor.
- **Terminal**: an xterm.js pane attached to a real guest login shell.
- **Run button**: auto-detects the file's language, streams output live,
  with a Stop button. Compile-and-run for C and Rust.
- **Templates**: Python, Node.js and Static Web starters, one click.
- **Preview**: serve a dev server *inside the guest* and see it in the
  page; static sites preview instantly from the files (no server).
- **Persistence**: the guest disk (installed packages, home dir)
  survives reloads via OPFS/IndexedDB; project files are kept on-device;
  whole-machine **snapshots** can be saved to a file and restored.
- **Bring your own AI**: Taboot ships no built-in AI. Instead,
  `@taboot/kernel` exposes agent tools (files, shell, dev-server
  checks, snapshots) with OpenAI and Anthropic adapters, and
  `@taboot/mcp` serves the same tools over MCP — plug in any model or
  agent you like. See [docs/AI.md](docs/AI.md).
- **Networking (optional)**: guest internet through a Wisp proxy,
  limited by default to package registries and common dev hosts.
- **Settings**: distro (Alpine/Debian), guest memory, networking,
  persistent disk toggle, disk reset.

## Architecture

```
browser tab
├─ @taboot/web        React + Vite UI (editor, terminal, preview)
├─ @taboot/kernel     typed wrapper: sessions, project files, run plans,
│                     allowlists, snapshots, preview helpers, agent tools
├─ @taboot/mcp        MCP stdio server: the agent tools over MCP (Node)
└─ unkernel (npm)     Linux kernel → WebAssembly + TS SDK
        guest: Alpine/Debian • disk: distro image + OPFS data disk
               network: Wisp proxy • preview: vm.fetch to guest loopback
```

Details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Quick start

Requirements: Node 24+ and a browser with WebAssembly
JSPI — Chrome/Edge 137+, Firefox 153+, or Safari 27+.

```sh
npm install
npm run fetch-distro   # downloads the Alpine image into apps/web/public/distros/
npm run dev            # http://localhost:5173
```

The distro image can also come from a URL — GitHub Release assets, or
the npm CDN (the Alpine image is published as `@taboot/distro-alpine`):

```sh
VITE_DISTRO_URL=https://github.com/foisalislambd/taboot/releases/download/distros-v1/alpine.erofs npm run dev
VITE_DISTRO_URL=https://cdn.jsdelivr.net/npm/@taboot/distro-alpine@0.1.0/alpine.erofs npm run dev
```

Once the packages are published, the fastest local run is simply:

```sh
npx @taboot/cli   # serves Taboot at http://127.0.0.1:4173 with the right headers
```

## Monorepo layout

| Path | What |
|---|---|
| `apps/web` | `@taboot/web` — the Vite + React app (private; it is the deployed site) |
| `packages/kernel` | `@taboot/kernel` — the published SDK wrapper |
| `packages/mcp` | `@taboot/mcp` — `taboot-mcp`: the agent tools over MCP for bring-your-own-AI clients |
| `packages/cli` | `@taboot/cli` — `npx @taboot/cli`: serve Taboot locally with the right headers |
| `packages/distro-alpine` | `@taboot/distro-alpine` — the Alpine image as an npm asset package |
| `services/wisp` | `@taboot/wisp` — the Wisp proxy launcher + allowlist |
| `scripts/` | `fetch-distro.mjs` (images / release assets), `check-release.mjs` (release decision), `smoke-node.mjs` (Node smoke test) |
| `docs/` | Architecture, hosting, publishing, roadmap |
| `VERSION.md` | The single source of truth for the release version |

## Development

```sh
npm run typecheck   # all workspaces
npm test            # kernel (vitest) + CLI + wisp + MCP + release-logic tests
npm run build       # kernel → web → wisp → cli → mcp
npm run smoke       # boot the real guest in Node and exercise the wrapper
```

## Hosting

**Primary: GitHub Pages + GitHub Releases** — `.github/workflows/pages.yml`
deploys the site on every push to `main`; the distro images live as
Release assets (`distros-v1`), and because Pages cannot set COOP/COEP
headers, the Pages build registers a small service worker
(coi-serviceworker technique) that adds the isolation headers.
**Alternative: Cloudflare Pages** with real headers and no service
worker. Full guide: [docs/HOSTING.md](docs/HOSTING.md).

## Releases & publishing

`VERSION.md` is the only place the version lives. Push a higher version
to `main` and the release workflow tags `vX.Y.Z`, creates a GitHub
Release with the web zip + npm tarballs, publishes the five public
packages (`@taboot/kernel`, `@taboot/wisp`, `@taboot/cli`,
`@taboot/distro-alpine`, `@taboot/mcp`) to npm via **Trusted Publishing (OIDC, no
token)** and to
GitHub Packages under the repo owner's scope. Same/lower version → no
release. The one-time npm setup is in
[docs/PUBLISHING.md](docs/PUBLISHING.md).

## Known limits (honest version)

- The in-browser boot path is **not yet verified end-to-end**: the same
  SDK calls are verified against the real guest in Node (boot, exec,
  mounts, preview fetch, snapshot — `npm run smoke`), but the first
  manual check in a real browser (worker boot, OPFS disk, Monaco/xterm
  rendering, the AI loop against a live endpoint) is still pending.
  See docs/ARCHITECTURE.md.
- Browsers without JSPI cannot boot the guest at all (see Quick start).
- Guest CPUs are emulated (aarch64): heavy compiles are slower than
  native; interactive programs and dev servers feel fine.
- Guest-server preview currently shows the fetched page through a blob
  URL — sub-resources are not proxied yet (static preview is exact).
  A service-worker preview proxy is on the roadmap.
- Guest internet needs a Wisp server you deploy; offline work needs
  none.
- The kernel is GPL-2.0 (Linux) and ships as a separate component
  inside the `unkernel` package; Taboot's own code is MIT. See
  [THIRD-PARTY.md](THIRD-PARTY.md).

## Licence

Taboot's own code is MIT — see [LICENSE](LICENSE). Third-party
components (the unkernel SDK and kernel, distro images, the
coi-serviceworker technique) keep their own licences — see
[THIRD-PARTY.md](THIRD-PARTY.md).
