# Hosting Taboot

Taboot is a static site plus two kinds of big files and one optional
service:

| Piece | What it is | Where it can live |
|---|---|---|
| The web app | `apps/web/dist` after `npm run build` | Any static host |
| The kernel | `unkernel.wasm`, bundled from the `unkernel` npm package into the app build | Ships inside the app build |
| Distro images | `alpine.erofs` (~4 MB), `debian.erofs` (~78 MB) | Same host under `/distros/`, **GitHub Release assets**, or (Alpine only) the **npm CDN** |
| Wisp proxy (optional) | The guest's internet path | A small server you run (see below) |

Two requirements shape everything below:

1. **Cross-origin isolation.** The guest's fastest transports need
   `SharedArrayBuffer`, which browsers only allow on cross-origin
   isolated pages:
   `Cross-Origin-Opener-Policy: same-origin` and
   `Cross-Origin-Embedder-Policy: require-corp` on the page response.
The kernel wasm itself needs no separate hosting decision: it ships
inside the upstream `unkernel` npm package and is bundled into the app
build by Vite.

2. **Range requests + CORS for the distro image.** The SDK reads the
   image lazily over HTTP ranges; the host must support `Range` and
   send `Access-Control-Allow-Origin` if the image is on another origin.

## Option A (primary): GitHub Pages + GitHub Releases

The repo ships `.github/workflows/pages.yml`, which builds the web app
and deploys it to GitHub Pages on every push to `main`. This is the
primary launch path: once the repo is public, Pages is free.

- **The catch:** Pages cannot set response headers, so the Pages build
  sets `VITE_COI=1` and the app registers
  `apps/web/public/coi-serviceworker.js` — an original implementation
  of the coi-serviceworker technique (MIT; credited in THIRD-PARTY.md).
  It re-serves the page with COOP/COEP headers; the browser reloads
  once, and from then on the page is cross-origin isolated.
- **Big files:** the distro images are **GitHub Release assets** (tag
  `distros-v1`), never committed to git. The workflow points
  `VITE_DISTRO_URL` / `VITE_DEBIAN_URL` at
  `https://github.com/<owner>/taboot/releases/download/distros-v1/alpine.erofs`
  (the workflow builds this URL from `github.repository`, so it follows
  the repo if it moves to an organization). Release asset downloads
  support Range requests and send CORS headers. The kernel wasm is
  bundled into the Pages artifact from the npm package.
- **Publish the images once (owner, with a plain GitHub token):**
  ```sh
  npm run fetch-distro -- --debian          # downloads + verifies the images
  gh release create distros-v1 --prerelease --title "Taboot distro images" \
    --notes "Guest distro images; verify with sha256sum -c CHECKSUMS"
  gh release upload distros-v1 apps/web/public/distros/alpine.erofs \
    apps/web/public/distros/debian.erofs apps/web/public/distros/CHECKSUMS
  ```
  The release is a **prerelease** and its tag is not a version, so it
  never interferes with the version-release flow (which also ignores
  non-version tags). `scripts/fetch-distro.mjs --upload` can create the
  release through the maintainer's vault helper instead, but the binary
  assets still need the `gh release upload` step — the script says so
  and exits non-zero until they are uploaded.
- **Visibility:** free GitHub Pages requires a **public** repo (or
  GitHub Pro/Team for private). A published Pages site is public either
  way — anyone with the URL can load it.

Project-site URL note: a project repo is served under `/<repo>/`, so
the workflow also sets `VITE_BASE=/taboot/`. If the repo is renamed or
moved to an org, Pages serves it from the org's domain with the same
`/<repo>/` path; only `VITE_BASE` would need a change if the repo name
itself changes.

## Option B (alternative): Cloudflare Pages (real headers)

Cloudflare Pages (Netlify and other modern static hosts work the same
way) can set real headers, which is simpler and avoids the service
worker entirely:

1. Build command: `npm run build`, output: `apps/web/dist`
   (build just the web app if you prefer: the workflow in this repo is
   for GitHub Pages; for Cloudflare, connect the repo in the
   Cloudflare dashboard or use `wrangler pages deploy`).
2. Add a `apps/web/public/_headers` file (Cloudflare/Netlify syntax):

   ```
   /*
     Cross-Origin-Opener-Policy: same-origin
     Cross-Origin-Embedder-Policy: require-corp
   ```

   The Vite dev/preview servers set the same headers automatically
   (see `apps/web/vite.config.ts`); do **not** set `VITE_COI` on this
   host.
3. Distro images: either commit-free hosting under `/distros/` on the
   same Pages project (`npm run fetch-distro` into
   `apps/web/public/distros/` before building — the files are
   gitignored but deployable), or keep them on GitHub Releases and set
   `VITE_DISTRO_URL` to the release asset URL in the build
   environment.

Any other host works if it can: serve static files, set the two
headers (or accept the coi-serviceworker build), and serve the distro
image with Range + CORS.

## The Wisp proxy (guest internet)

Without networking the guest is fully usable offline (editor, terminal,
runs, preview). Networking is needed for package installs
(`apk add`, `npm install`, the `node`/`uv` shims' first download).

The guest speaks the **Wisp** protocol over a WebSocket to a Wisp
server; Taboot additionally enforces a host allowlist in the page
(`@taboot/kernel`'s `policyBackend`; registries and dev hosts only by
default).

`services/wisp` is the deployment bundle: an allowlist
(`allowlist.json`) and a launcher that supervises an upstream Wisp
server. There is **no maintained Wisp server on npm** (checked
2026-12-08: `@mercuryworkshop/wisp-server-node`, `wisp-server`,
`@mercuryworkshop/wisp-server`, `wisp-js-server`, `@wisp-server/node`
all 404), and Taboot does not hand-roll the protocol. Supported
upstreams:

- **wisp-server-python** (MercuryWorkshop) — the reference server;
  run it behind the launcher:
  `WISP_UPSTREAM_CMD="wisp-server --host 127.0.0.1 --port 6001" npm run start -w @taboot/wisp`
- **epoxy / bare-mux based servers** from the MercuryWorkshop ecosystem,
  or a public Wisp endpoint you trust.

Terminate `wss://` at a reverse proxy (Caddy, nginx, Cloudflare Tunnel)
and set the endpoint in the app's Settings (or bake it in with
`VITE_WISP_URL` at build time). Enforce the same allowlist at your
proxy for defense in depth; the in-page policy is a client-side
control, not a security boundary for a hostile guest.

## Distro image sources (all three, via `VITE_DISTRO_URL`)

The app takes the image location from `VITE_DISTRO_URL` (Alpine) /
`VITE_DEBIAN_URL` (Debian) at build time; any of these works:

1. **Self-hosted** — `npm run fetch-distro` puts the image in
   `apps/web/public/distros/`; it is served as `/distros/alpine.erofs`
   by the same host as the app. Simplest, same-origin.
2. **GitHub Release assets** —
   `https://github.com/<owner>/taboot/releases/download/distros-v1/alpine.erofs`.
   Used by the GitHub Pages build. Release downloads support Range and
   send CORS headers.
3. **npm CDN (Alpine only)** — the image is also published as the npm
   asset package `@taboot/distro-alpine`:
   `https://cdn.jsdelivr.net/npm/@taboot/distro-alpine@0.1.1/alpine.erofs`
   (unpkg works too). **Size limit, honestly:** jsDelivr will not serve
   individual files over ~20 MB. Alpine (~4 MB) fits; Debian (~78 MB)
   does not — there is deliberately no `@taboot/distro-debian`, and
   Debian stays on options 1–2.

## Running locally without deploying

`npx @taboot/cli` serves the built app on your machine with the
correct COOP/COEP headers and Range support — the zero-config way to
try Taboot or to develop against it. The CLI package ships no distro
image: on first use the server downloads it once into
`~/.cache/taboot/distros/` (from the distros-v1 release assets, with
the npm CDN as fallback), or serves a local one via
`taboot --distro <path>` for offline use. See
`packages/cli/README.md`.
