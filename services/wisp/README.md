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
  `allowlist.json`),
- spawns and supervises an upstream Wisp server command from
  `WISP_UPSTREAM_CMD` (e.g. the reference Python server from
  MercuryWorkshop/wisp-server-python).

See `docs/HOSTING.md` in the repo root for the full deployment picture,
including the guest-side allowlist enforced by `@taboot/kernel`.

```sh
npm run build -w @taboot/wisp
WISP_UPSTREAM_CMD="wisp-server --host 127.0.0.1 --port 6001" npm run start -w @taboot/wisp
```
