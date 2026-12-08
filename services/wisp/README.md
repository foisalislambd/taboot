# @taboot/wisp

Published to npm as `@taboot/wisp` (and to GitHub Packages under the
repository owner's scope). Install the launcher with
`npm install -g @taboot/wisp` and run it as `taboot-wisp`, or run it
from this repo as shown below.

Taboot's Wisp proxy service — a **launcher and configuration bundle**, not
a Wisp protocol implementation.

No maintained Wisp server is published on npm (verified 2026-12-08), and
hand-rolling the protocol would be a security liability. This service:

- serves `/healthz` and `/config` (Taboot's host allowlist from
  `allowlist.json`) on `HOST`:`PORT` (default `127.0.0.1:8080`),
- spawns and supervises an upstream Wisp server command from
  `WISP_UPSTREAM_CMD` (e.g. the reference Python server from
  MercuryWorkshop/wisp-server-python), with backoff restarts and
  signal forwarding.

`/healthz` reports real liveness when you tell the launcher where the
upstream listens: set `WISP_UPSTREAM_PORT` (e.g. `6001` for the
example above) and the health check TCP-probes that port. Without it,
`/healthz` can only report that the upstream PROCESS exists, and the
response says so (`"probe": "process"`). The allowlist file can be
overridden with `TABOOT_ALLOWLIST_PATH`; an empty or blank allowlist
is a startup error, never a silent allow-all.

**The launcher does not enforce the allowlist on traffic** — it
proxies nothing. It exports the list to the upstream process as
`$TABOOT_ALLOWLIST` / `$TABOOT_ALLOWLIST_PATH` (and serves it at
`/config`) for an upstream that supports host filtering. An upstream
that ignores it is an open proxy; the guest-side allowlist in
`@taboot/kernel` still guards browser guests.

See https://github.com/foisalislambd/taboot/blob/main/docs/HOSTING.md for
the full deployment picture, including the guest-side allowlist
enforced by `@taboot/kernel`.

```sh
npm run build -w @taboot/wisp
WISP_UPSTREAM_CMD="wisp-server --host 127.0.0.1 --port 6001" npm run start -w @taboot/wisp
```

## Configuration (environment)

| Variable | Default | Meaning |
|---|---|---|
| `PORT` / `HOST` | `8080` / `127.0.0.1` | Where `/healthz` and `/config` are served |
| `WISP_UPSTREAM_CMD` | — | The upstream Wisp server command to spawn and supervise (backoff restarts, signal forwarding) |
| `WISP_UPSTREAM_PORT` | — | Upstream's listen port; `/healthz` TCP-probes it for real liveness |
| `TABOOT_ALLOWLIST_PATH` | bundled `allowlist.json` | Override the allowlist file (an empty/blank allowlist is a startup error, never a silent allow-all) |

## License

MIT.
