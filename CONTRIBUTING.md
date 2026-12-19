# Contributing to Taboot

Thanks for helping! Taboot is a small monorepo; the ground rules are simple.

## Setup

```sh
npm install
npm run fetch-distro   # downloads the Alpine guest image into apps/web/public/distros/
npm run dev            # http://localhost:5173
```

You need Node 24.20+ and a browser with WebAssembly JSPI
support (Chrome/Edge 137+, Firefox 153+, Safari 27+).

## Ground rules

- **Licence hygiene.** Never copy code from the Linux kernel or from the
  unkernel repository into this repo. `unkernel` is an external npm
  dependency; our code is original and MIT-licensed. Same for any other
  copyleft source: build from specs and documentation, not from source.
- **No fake features.** Every button in the UI must do something real
  through the SDK, or be removed. Known limits belong in the docs
  (`docs/ARCHITECTURE.md`, `docs/HOSTING.md`), stated honestly.
- **Type safety.** TypeScript strict mode everywhere; avoid `any` (use
  `unknown` and narrow). Small modules over big ones.
- **Tests for pure logic.** Language detection, run plans, templates,
  network allowlists and other pure functions in `@taboot/kernel` ship with
  Vitest tests. Run `npm test` before pushing.

## Checks

```sh
npm run typecheck
npm test
npm run build
```

CI (`.github/workflows/ci.yml`) runs these three commands (the root
`npm test` already includes the script tests) plus the bin
install-and-run smoke (`npm run test:bin`), which packs every
package, installs the tarballs into a clean prefix and runs each bin.

## Layout

See the README's monorepo map. In short: put reusable guest/SDK logic in
`packages/kernel`, UI in `apps/web`, and network services in `services/`.
