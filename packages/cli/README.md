# @taboot/cli

Run Taboot locally with one command:

```sh
npx @taboot/cli
# → Taboot is running at http://127.0.0.1:4173/
```

## Why a special server?

Taboot is a static web app, but not every static server will do:

- The page must be **cross-origin isolated** — the responses need
  `Cross-Origin-Opener-Policy: same-origin` and
  `Cross-Origin-Embedder-Policy: require-corp` — or the guest kernel's
  shared-memory transports are unavailable.
- The distro image is read with **HTTP Range requests**; the server
  must answer them (this one does, including suffix ranges).

`taboot` serves the built web app (bundled into this package) with
those headers, immutable caching for fingerprinted assets, `no-cache`
for the HTML entry, correct MIME types (including
`application/wasm`), and an SPA fallback to `index.html`.

## Options

```
taboot [--port 4173] [--host 127.0.0.1] [--root <dir>]
```

`--root` serves a different build of the app (e.g. your own
`apps/web/dist`). The guest distro image is loaded by the app from its
configured source (same-origin `/distros/`, GitHub Releases, or the
npm CDN — see the repo's `docs/HOSTING.md`); if you self-host the image
under the served root's `distros/` directory it is served with Range
support by this server too.

One packaging guarantee: the bundled app is always bootable. The
bundle step (`scripts/bundle-web-app.mjs`) ships the distro image
inside the package whenever the web build would load it same-origin
(from the web build itself, or copied in from
`packages/distro-alpine/`), and omits it only when the web build was
made with an absolute distro URL baked in (`VITE_DISTRO_URL`, as the
release and Pages builds are). If neither an image nor a baked URL is
available, the bundle — and therefore any pack or publish — fails
loudly instead of shipping an app that cannot boot. (The 0.1.0
tarball, packed by hand from a clean checkout, shipped with neither
and its app 404'd the image; the guarantee and its regression tests
exist so that cannot happen again.)
