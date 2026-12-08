#!/usr/bin/env node
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

/**
 * Taboot's Wisp service is a *launcher*, not a reimplementation.
 *
 * Why: no maintained Wisp server package is published on npm (checked
 * 2026-12-08: @mercuryworkshop/wisp-server-node, wisp-server,
 * @mercuryworkshop/wisp-server, wisp-js-server and @wisp-server/node
 * all return 404). The reference implementations live in the
 * MercuryWorkshop/epoxy-tls and MercuryWorkshop/wisp-server-python
 * projects. Hand-rolling the Wisp protocol here would be a security
 * liability, so this service:
 *
 *   1. serves /healthz and /config (the allowlist) for operators, and
 *   2. spawns the upstream Wisp server command you configure with
 *      WISP_UPSTREAM_CMD, supervising it (restart on exit).
 *
 * Example (Python reference server, from wisp-server-python):
 *   WISP_UPSTREAM_CMD="wisp-server --host 127.0.0.1 --port 6001" npm start
 * Put a TLS-terminating reverse proxy (Caddy/nginx/Cloudflare) in front
 * of the upstream port and point VITE_WISP_URL / the app's Wisp
 * endpoint setting at wss://<your host>/.
 */

const port = Number(process.env.PORT ?? 8080);
const upstreamCmd = process.env.WISP_UPSTREAM_CMD ?? "";

interface AllowlistFile {
  allow?: string[];
}

let allow: string[] = [];
try {
  const raw = await readFile(new URL("../allowlist.json", import.meta.url), "utf8");
  allow = (JSON.parse(raw) as AllowlistFile).allow ?? [];
} catch (error) {
  console.warn("Could not read allowlist.json:", error);
}

const server = createServer((req, res) => {
  if (req.url === "/healthz") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, upstreamConfigured: upstreamCmd.length > 0 }));
    return;
  }
  if (req.url === "/config") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ allowlist: allow }));
    return;
  }
  res.writeHead(404, { "content-type": "text/plain" });
  res.end(
    "This is Taboot's Wisp launcher, not the Wisp endpoint itself.\n" +
      "Configure WISP_UPSTREAM_CMD with a real Wisp server (see docs/HOSTING.md) " +
      "and terminate wss:// at your reverse proxy.\n",
  );
});
server.listen(port, () => {
  console.log(`[taboot-wisp] launcher listening on :${port}`);
});

if (upstreamCmd) {
  const startUpstream = (): void => {
    console.log(`[taboot-wisp] starting upstream: ${upstreamCmd}`);
    const child = spawn(upstreamCmd, { shell: true, stdio: "inherit" });
    child.on("exit", (code, signal) => {
      console.error(`[taboot-wisp] upstream exited (code=${code} signal=${signal}); restarting in 2s`);
      setTimeout(startUpstream, 2000).unref();
    });
  };
  startUpstream();
} else {
  console.warn(
    "[taboot-wisp] WISP_UPSTREAM_CMD is not set: no Wisp server is running. " +
      "See docs/HOSTING.md for the upstream options.",
  );
}

// Referenced so `fileURLToPath` stays part of the documented module shape
// for operators who extend this launcher with their own server build.
void fileURLToPath;
