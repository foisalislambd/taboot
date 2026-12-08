# Third-party components

Taboot's own code is MIT-licensed (see `LICENSE`). Taboot is built on top of
third-party components that keep their own licences. The most important one:

## unkernel (the Linux kernel that runs in the tab)

- Project: https://github.com/pithings/unkernel — consumed **only** as the
  published npm package `unkernel`; no unkernel source code is copied into
  this repository.
- The JavaScript/TypeScript SDK (`unkernel` package code) is **MIT**-licensed.
- The kernel itself is **Linux, GPL-2.0-only**. It ships inside the npm
  package as a separate WebAssembly module (`unkernel.wasm`) and is loaded
  at runtime as an independent component. Taboot's MIT licence covers
  Taboot's own code only; it does not relicense the kernel. If you
  redistribute a bundle that includes `unkernel.wasm`, you must comply with
  GPL-2.0 for that component (the corresponding source is the Linux kernel
  plus the patches published in the unkernel repository).
- The guest GL renderer (`virgl.wasm`: virglrenderer, MIT, with GPL-2.0
  glue) and the Vulkan translator (`kwvk-naga.wasm`: MIT/Apache-2.0, with
  GPL-2.0 glue) are part of the same npm package and are not used by
  Taboot's default configuration.

## Linux distribution images

`scripts/fetch-distro.mjs` downloads Alpine Linux (and optionally Debian)
guest images published with unkernel releases. Those images contain the
distributions' own packages, each under its own licence (Alpine packages
are predominantly MIT/BSD/Apache-2.0/GPL/LGPL as marked in each package).
The images are **not** committed to this repository.

## Bundled demo interpreters

`apps/web/public/runtimes/` holds three static aarch64 Linux binaries
the web demo copies into the guest on Run. They are fetched by the
page (same origin), not linked into Taboot's JavaScript. Each is MIT
licensed; see `apps/web/public/runtimes/NOTICE` for versions and
upstream URLs.

- MicroPython (python3) — https://github.com/micropython/micropython
- QuickJS (qjs) — https://bellard.org/quickjs/
- Lua (lua) — https://www.lua.org/
- Node.js 22 musl, the Go toolchain, Alpine `libgcc`, and prebuilt npm
  packs (Express 4, Vite 8 with React, Vue, and Svelte, Next.js 15 with
  Tailwind 4) are downloaded by `scripts/fetch-runtimes.mjs` into the
  Pages build. They are not committed. Licences are listed in
  `apps/web/public/runtimes/NOTICE`.

## Starter projects and icons

The web templates ship the official starter trees (without
`node_modules`): Vite from `create-vite`, Next.js from `create-next-app`
(App Router, TypeScript, Tailwind), and Express from `express-generator`.
Those projects keep their own licences (MIT). Template-card logos are
paths from [Simple Icons](https://github.com/simple-icons/simple-icons)
(CC0-1.0). Workbench icons are the Codicon font shipped with Monaco
Editor (MIT). File-type marks in the explorer are original colored
glyphs, not the Seti font.

## Other dependencies

Runtime and build dependencies (React, Vite, Monaco Editor, xterm.js,
TypeScript, Vitest, …) are listed in each workspace's `package.json` and in
the root `package-lock.json`; each is distributed under its own permissive
licence (MIT/Apache-2.0/BSD/ISC).

## coi-serviceworker technique (GitHub Pages builds only)

GitHub Pages cannot set COOP/COEP headers, so the Pages build registers a
small service worker (`apps/web/public/coi-serviceworker.js`) that
re-serves responses with the isolation headers added. The technique —
and the name — come from **coi-serviceworker** by Guido Zuidhof
(https://github.com/gzuidhof/coi-serviceworker), MIT-licensed. Taboot's
worker is an original, minimal implementation of the same approach.
Hosts that set real headers (Cloudflare Pages, Netlify, any server you
control) do not use it.
