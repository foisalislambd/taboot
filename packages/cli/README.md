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
`application/wasm`), ETag/conditional-request support, and an SPA
fallback to `index.html`.

## Where the guest image comes from

The package deliberately ships **no distro image** (it was ~4 MB of
every install, identical for everyone). When the app asks for
`/distros/alpine.erofs`, the server provides it, in this order:

1. **`--distro <path>`** (or `TABOOT_DISTRO_PATH`) — a local image,
   for fully offline use. Validated at startup.
2. **The download cache** — `~/.cache/taboot/distros/` by default
   (`TABOOT_DISTRO_CACHE_DIR` overrides; `XDG_CACHE_HOME` is
   honoured). A previously downloaded image is served as is.
3. **A one-time download** — from the `distros-v1` GitHub Release
   assets (or `TABOOT_DISTRO_URL`'s base, for mirrors), falling back
   to the npm CDN copy (`@taboot/distro-alpine`). Downloads are
   size-verified, cached atomically, and shared between concurrent
   requests; failures answer 502 with the reason and the offline
   hint, and are never cached.

The same applies to `debian.erofs` (release assets only — at ~78 MB
it has no npm CDN copy), except `--distro` always names the Alpine
image. If the served root itself contains `distros/*.erofs` files
(e.g. your own `--root` build), those are served directly and the
machinery above never engages.

## Where the guest runtimes come from

The package also ships **no guest runtimes**. Node, Next, Go and the
framework packs are ~300 MB together; bundling them made the 0.2.0
tarball 245 MB, which npm refused. When the app asks for
`/runtimes/<file>`:

1. **The served root**, if that file is already there (your own
   `--root` build, or the GitHub Pages artifact).
2. **The download cache** — `~/.cache/taboot/runtimes/` by default
   (`TABOOT_RUNTIME_CACHE_DIR` overrides; `XDG_CACHE_HOME` is
   honoured).
3. **A one-time download** from
   `https://foisalislambd.github.io/taboot/runtimes/<file>` (or
   `TABOOT_RUNTIME_URL`'s base). Downloads are size-verified, cached
   atomically, and shared between concurrent requests; failures
   answer 502 and are never cached.

GitHub Pages still serves `/runtimes/*` from the web build itself.

## Options

```
taboot [--port 4173] [--host 127.0.0.1] [--root <dir>] [--distro <path>]
```

| Setting | Default | Meaning |
|---|---|---|
| `--port <n>` | `4173` | Listen port |
| `--host <addr>` | `127.0.0.1` | Listen address |
| `--root <dir>` | bundled app | Serve a different build of the app (e.g. your own `apps/web/dist`) |
| `--distro <path>` / `TABOOT_DISTRO_PATH` | — | Local guest image (offline) |
| `TABOOT_DISTRO_URL` | distros-v1 release base | Base URL images download from |
| `TABOOT_DISTRO_CACHE_DIR` | `~/.cache/taboot/distros` | Download cache location |
| `TABOOT_RUNTIME_URL` | GitHub Pages `…/taboot/runtimes` | Base URL runtimes download from |
| `TABOOT_RUNTIME_CACHE_DIR` | `~/.cache/taboot/runtimes` | Runtime download cache location |

## Packaging note

The bundle is deterministic: `scripts/bundle-web-app.mjs` copies the
built web app and strips `distros/` and `runtimes/` entirely, so the
tarball is the same no matter who packs it. (0.1.0's hand-packed
tarball silently shipped a bundle whose image depended on the
packer's tree and whose app could not boot; 0.1.1 bundled the image
to fix that; later versions remove the image and the runtimes from
the tarball and let the server fetch them instead — smaller
installs, one canonical source for each file.)

## License

MIT.
