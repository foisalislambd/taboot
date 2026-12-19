# Taboot architecture

Taboot boots a **real Linux kernel** in a browser tab and builds a small
cloud-IDE around it: editor, terminal and live preview. There is no
server-side compute — the user's machine does everything. There is no
built-in AI either: AI plugs in from outside, through the agent tools
in `@taboot/kernel` or the `@taboot/mcp` server (see AI.md).

```
┌──────────────────────────── browser tab ────────────────────────────┐
│  React app (@taboot/web)                                            │
│  ┌──────────┐ ┌──────────┐ ┌────────────┐                           │
│  │ File tree│ │  Monaco  │ │  Preview   │                           │
│  │          │ │  editor  │ │ guest page │                           │
│  └────┬─────┘ └────┬─────┘ └─────┬──────┘                           │
│       └────────────┴── @taboot/kernel ────────┘                     │
│            ProjectFiles (MemoryFs)        TabootSession             │
│                     │ mount /work              │ SDK calls          │
│  ┌──────────────────┴────────────────────────┴───────────────────┐  │
│  │ unkernel SDK  →  Linux kernel (WebAssembly)  +  aarch64 guest  │  │
│  │ disks: distro image (HTTP range) + OPFS/IndexedDB data disk   │  │
│  │ network: Wisp proxy + host allowlist        preview: vm.fetch │  │
│  └───────────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────────┘
```

## Components

### `unkernel` (external npm dependency)

A Linux 7.x kernel compiled to WebAssembly with a TypeScript SDK
(MIT). The kernel binary is GPL-2.0 and ships inside that package as a
separate module; Taboot never copies kernel code (see THIRD-PARTY.md).
User programs are aarch64 binaries, run by the SDK's emulator/JIT;
kernel syscalls themselves execute as native-speed Wasm. Guest devices
are paravirtual: disk = files/OPFS in the page, network = the SDK's
network backends, display = canvas (not used by Taboot's default UI).

The distro images (Alpine by default, Debian optional) already contain
shims for `node`, `npm`, `bun`, `uv`, `claude`, `opencode`: the first
real call downloads the tool into the guest (needs networking).

### `@taboot/kernel` (packages/kernel)

The typed wrapper every Taboot surface uses:

- `TabootSession.boot()` — boots via `createKernel` (worker mode by
  default), mounts the project at `/work`, optionally attaches the
  persistent data disk and networking, and can restore a snapshot.
- `exec` / `execShell` / `spawnShell` (pty) / `spawnPipes` — run
  programs; `runFileStreaming` maps a file to its language's run plan
  and streams output.
- `fetchGuest(port, path)` — HTTP to the guest's loopback: the preview
  pane's data path. `onKnock(port)` fires when the guest starts
  listening, so the preview does not have to wait out a poll interval.
- `takeSnapshot()` — serializes the machine (memory + state) to bytes.
- `ProjectFiles` — a `MemoryFs` the editor, the AI tools and the guest
  all share. Guest writes are pushed to the host via change events.
- Pure, unit-tested logic: language detection + run plans, templates,
  the network allowlist matcher, and the static-preview inliner.

**Networking nuance:** the SDK's `policyBackend` (allowlist enforcement)
is a live callback object and cannot cross into a Web Worker. So:

- networking **off** or **on without an allowlist** → worker mode, Wisp
  described by a serializable spec;
- networking **on with Taboot's allowlist** (the default when on) →
  inline boot with `wispBackend` wrapped in `policyBackend`, enforcing
  the allowlist in the page. Taboot's UI states this trade-off.

### `@taboot/web` (apps/web)

Vite + React + TypeScript. Boot screen (support check via
`checkBrowserSupport()` — JSPI is a hard requirement), then the workspace:
file tree + Monaco, xterm.js terminal bound to a real guest pty, Run
with streaming output, preview pane, settings.

Persistence:
- **Project files** are mirrored to `localStorage` on every change and
  re-mounted on the next visit (the guest-side copy is the same
  `MemoryFs`).
- **Guest disk** (installed packages, home directory) persists in an
  OPFS data disk (worker mode) or IndexedDB (inline), toggled in
  Settings; "Reset guest disk" deletes it.

Preview, honestly:
- *Guest-server preview* starts the project's server inside the guest
  and fetches `/` through `vm.fetch`, showing the response from a blob
  URL. Sub-resources the page references do **not** pass through the
  blob, so multi-asset sites render incompletely. A service-worker
  proxy that rewrites the guest server into the page's origin is the
  planned upgrade (see ROADMAP.md).
- *Static preview* renders `index.html` projects from the files
  themselves, inlining local CSS/JS (`inlineStaticSite`). It works
  offline and is exact for self-contained pages.

Bring-your-own-AI: `@taboot/kernel`'s `createAgentTools` binds nine
tools (file CRUD, `run_command`, `run_file`, `fetch_guest`, snapshots)
to a live session, with pure-data adapters for OpenAI function calling
and Anthropic tool use. `@taboot/mcp` exposes the same tools over MCP
from Node. The web app itself has no AI features and holds no API
keys — see AI.md.

### `@taboot/wisp` (services/wisp)

A launcher + allowlist config for an upstream Wisp server (the guest's
internet path). No maintained Wisp server exists on npm (verified
2026-12-08), and the protocol is not reimplemented here — see
HOSTING.md for the supported upstreams.

## What is verified, and what is not

Verified during development (Node, against the real guest):
boot, `uname`, project mount read/write, guest server + `vm.fetch`
preview round-trip, snapshot save — via `scripts/smoke-node.mjs`.

Not verifiable headlessly on the build machine, and therefore **not
claimed**: the in-browser boot path (worker mode, OPFS disk), Monaco /
xterm rendering, and the AI loop against a live endpoint. These run the
same SDK calls the Node smoke test exercises, but a real browser check
is still owed; the support screen exists precisely because browser
support (JSPI) varies.
