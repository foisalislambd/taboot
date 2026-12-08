# Taboot roadmap

Where Taboot is, and what comes next. Shipped items describe what is in
this repo today; planned items are honest intentions, not promises.

## Shipped (0.1.x)

- Monorepo: `@taboot/kernel` (SDK wrapper), `@taboot/web` (the app),
  `@taboot/wisp` (proxy launcher), `@taboot/cli` (local server),
  `@taboot/distro-alpine` (image asset package), `@taboot/mcp` (MCP
  server), CI + GitHub Pages deploy, and the
  VERSION.md-driven release pipeline (tag, GitHub Release, npm Trusted
  Publishing, GitHub Packages) — fully automated since 0.1.1.
- CLI distro delivery: the tarball ships no guest image; the server
  downloads it once into a cache (or serves a local `--distro` path),
  so installs stay small and the image has one canonical source.
- Workspace: file tree + Monaco, real guest shell in xterm.js, Run with
  language auto-detect and streaming output, Stop.
- Workspace is a VS Code-style editor. Templates: Python, JavaScript, TypeScript, Node, Express, Vite (vanilla/React/Vue/Svelte), Next.js, Lua, Shell, Awk, Go, static HTML. C/C++, Rust, Java, Ruby, PHP, Perl, and Bash are not one-click: see the README.
- Preview: guest-server preview via `vm.fetch` (blob URL) and static
  preview with inlined CSS/JS.
- Persistence: project files on-device, OPFS/IndexedDB guest data disk,
  snapshot save/restore.
- Bring-your-own-AI: agent tools in `@taboot/kernel` (OpenAI/Anthropic
  adapters) and an MCP server (`@taboot/mcp`). No built-in AI, no keys
  in the web app.
- Networking: Wisp + registry allowlist; settings for memory, distro,
  network, disk reset.

## Next

- **Service-worker preview proxy**: serve the guest's dev server under
  the page's own origin so sub-resources, websockets and HMR work —
  replacing the blob-URL preview for guest servers.
- **Git in the guest**: clone/open a repo URL into `/work` from the UI;
  download the project as a zip.
- **Share links**: encode a small project (or a snapshot reference)
  into a URL so a Taboot session can be shared.
- **Debian desktop experiments**: the SDK can drive a guest display on
  a canvas (WebGL/WebGPU); a desktop mode is an experiment, not a
  commitment.
- **More languages out of the box**: first-run helpers that install
  python3/go/rustc via the guest package manager when a run needs them.

## Known limits (by design or by platform)

- Heavy compiles run slower than native; the guest CPU is emulated
  (aarch64 on the host's architecture) with a JIT.
- Browsers without WebAssembly JSPI cannot boot the guest at all —
  Chrome/Edge 137+, Firefox 153+, Safari 27+ as of this writing.
- Guest networking is TCP-over-Wisp only: no inbound connections, no
  IPv6, UDP is limited; a Wisp server must be deployed for internet.
- There is no built-in AI and no hosted model; AI is plugged in by the
  developer (agent tools or MCP), with their own keys and models.
