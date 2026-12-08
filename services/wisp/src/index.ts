#!/usr/bin/env node
import { spawn, type ChildProcess } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { connect } from "node:net";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * Taboot's Wisp service is a *launcher*, not a reimplementation — and
 * NOT an enforcing proxy.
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
 *      WISP_UPSTREAM_CMD, supervising it (backoff restart, signal
 *      forwarding, honest health reporting).
 *
 * IMPORTANT — the allowlist: this launcher does NOT enforce
 * allowlist.json on guest traffic (it proxies nothing). It exports the
 * list to the upstream process as $TABOOT_ALLOWLIST (JSON) and
 * $TABOOT_ALLOWLIST_PATH, and serves it at /config, so an upstream that
 * supports host filtering can apply it. An upstream that ignores it is
 * an OPEN proxy: only deploy one that enforces your policy, and note
 * the guest-side policyBackend allowlist in @taboot/kernel also guards
 * browser guests regardless of the proxy.
 *
 * Example (Python reference server, from wisp-server-python):
 *   WISP_UPSTREAM_CMD="wisp-server --host 127.0.0.1 --port 6001" npm start
 * Put a TLS-terminating reverse proxy (Caddy/nginx/Cloudflare) in front
 * of the upstream port and point VITE_WISP_URL / the app's Wisp
 * endpoint setting at wss://<your host>/.
 *
 * Set WISP_UPSTREAM_PORT (6001 in the example) so /healthz can probe
 * the upstream's listener; without it /healthz reports process
 * existence only. TABOOT_ALLOWLIST_PATH overrides the allowlist file.
 */

function parsePort(raw: string | undefined): number {
  const port = Number(raw ?? 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error(`[taboot-wisp] invalid PORT: ${raw ?? ""} (want an integer 1-65535)`);
    process.exit(1);
  }
  return port;
}

const port = parsePort(process.env.PORT);
const host = process.env.HOST ?? "127.0.0.1";
const upstreamCmd = process.env.WISP_UPSTREAM_CMD ?? "";
// Optional: the TCP port the upstream listens on (on 127.0.0.1). When
// set, /healthz probes it — process existence alone is not liveness:
// a hung or not-yet-listening upstream is a running process too.
const upstreamPort = ((): number | null => {
  const raw = process.env.WISP_UPSTREAM_PORT;
  if (!raw) return null;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    console.error(`[taboot-wisp] invalid WISP_UPSTREAM_PORT: ${raw} (want an integer 1-65535)`);
    process.exit(1);
  }
  return value;
})();

let probeCache: { at: number; reachable: boolean } | null = null;
function probeUpstream(): Promise<boolean> {
  if (upstreamPort === null) return Promise.resolve(upstreamAlive);
  if (probeCache && Date.now() - probeCache.at < 1000) return Promise.resolve(probeCache.reachable);
  return new Promise((resolve) => {
    const socket = connect(upstreamPort, "127.0.0.1");
    const finish = (reachable: boolean): void => {
      probeCache = { at: Date.now(), reachable };
      socket.destroy();
      resolve(reachable);
    };
    socket.setTimeout(500);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

interface AllowlistFile {
  allow?: unknown;
}

// The allowlist is part of the package's contract: if it cannot be
// read or is malformed, fail loudly at startup instead of serving an
// empty (possibly allow-all, depending on the consumer) policy. An
// EMPTY list is malformed for the same reason: consumers disagree on
// what it means (deny-all vs allow-all), so it must never load
// silently. TABOOT_ALLOWLIST_PATH overrides the file location (the
// upstream receives the same path as $TABOOT_ALLOWLIST_PATH).
// pathToFileURL, not `new URL("file://" + path)`: a `#` or `?` in the
// filename would be parsed as a fragment or query and the file would
// be truncated, and a relative path would be read as a URL host.
const allowlistUrl = process.env.TABOOT_ALLOWLIST_PATH
  ? pathToFileURL(process.env.TABOOT_ALLOWLIST_PATH)
  : new URL("../allowlist.json", import.meta.url);
let allow: string[];
try {
  const raw = await readFile(allowlistUrl, "utf8");
  const parsed = JSON.parse(raw) as AllowlistFile;
  if (!Array.isArray(parsed.allow) || !parsed.allow.every((h) => typeof h === "string")) {
    throw new Error("allowlist: 'allow' must be an array of host strings");
  }
  if (parsed.allow.length === 0 || parsed.allow.some((h) => h.trim() === "")) {
    throw new Error("allowlist: 'allow' must not be empty or contain blank entries");
  }
  allow = parsed.allow;
} catch (error) {
  console.error("[taboot-wisp] cannot load the allowlist:", error);
  process.exit(1);
}

// --- Upstream supervision -------------------------------------------------

let child: ChildProcess | null = null;
let upstreamAlive = false;
let restartTimes: number[] = [];
let stopping = false;
let restartTimer: NodeJS.Timeout | null = null;

function killChild(signal: NodeJS.Signals): void {
  if (!child?.pid) return;
  try {
    // The child runs detached (its own process group, shell included):
    // signal the whole group so no grandchildren are orphaned.
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // Already gone.
    }
  }
}

function scheduleRestart(code: number | null): void {
  if (stopping) return;
  const now = Date.now();
  restartTimes = restartTimes.filter((t) => now - t < 10 * 60_000);
  if (restartTimes.length >= 10) {
    console.error("[taboot-wisp] upstream failed 10 times in 10 minutes; giving up");
    process.exit(1);
  }
  restartTimes.push(now);
  const delay = Math.min(1000 * 2 ** (restartTimes.length - 1), 30_000);
  console.error(`[taboot-wisp] upstream exited (code=${code}); restarting in ${delay}ms`);
  restartTimer = setTimeout(startUpstream, delay);
  restartTimer.unref();
}

function startUpstream(): void {
  if (stopping) return;
  console.log(`[taboot-wisp] starting upstream: ${upstreamCmd}`);
  const allowlistPath = fileURLToPath(allowlistUrl);
  const proc = spawn(upstreamCmd, {
    shell: true,
    detached: true,
    stdio: "inherit",
    env: {
      ...process.env,
      TABOOT_ALLOWLIST: JSON.stringify(allow),
      TABOOT_ALLOWLIST_PATH: allowlistPath,
    },
  });
  child = proc;
  upstreamAlive = true;
  let settled = false;
  proc.on("error", (error) => {
    console.error("[taboot-wisp] upstream spawn failed:", error);
    upstreamAlive = false;
    if (!settled) {
      settled = true;
      scheduleRestart(null);
    }
  });
  proc.on("exit", (code, signal) => {
    upstreamAlive = false;
    if (child === proc) child = null;
    if (stopping || settled) return;
    settled = true;
    if (code === 0 && !signal) {
      // A clean exit is an operator-intended stop, not a crash: follow it.
      console.log("[taboot-wisp] upstream exited cleanly; shutting down");
      process.exit(0);
    }
    scheduleRestart(code);
  });
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => {
    stopping = true;
    if (restartTimer) clearTimeout(restartTimer);
    killChild(signal);
    server.close(() => process.exit(0));
    // Do not hang forever on a stuck server/child.
    setTimeout(() => process.exit(0), 3000).unref();
  });
}

// --- Operator endpoints ----------------------------------------------------

const server = createServer((req, res) => {
  void (async () => {
    let pathname: string;
    try {
      pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    } catch {
      res.writeHead(400, { "content-type": "text/plain" });
      res.end("Bad request");
      return;
    }
    try {
      if (pathname !== "/healthz" && pathname !== "/config") {
        res.writeHead(404, { "content-type": "text/plain" });
        res.end(
          "This is Taboot's Wisp launcher, not the Wisp endpoint itself.\n" +
            "Configure WISP_UPSTREAM_CMD with a real Wisp server (see docs/HOSTING.md) " +
            "and terminate wss:// at your reverse proxy.\n",
        );
        return;
      }
      if (req.method !== "GET") {
        res.writeHead(405, { "content-type": "text/plain", allow: "GET" });
        res.end("Method not allowed");
        return;
      }
      if (pathname === "/healthz") {
        const configured = upstreamCmd.length > 0;
        // Liveness, honestly: the process must be up AND — when the
        // operator told us where the upstream listens
        // (WISP_UPSTREAM_PORT) — actually accepting TCP connections.
        // Without a probe port, "alive" is process existence only, and
        // the response says so via probe: "process".
        const reachable = configured ? await probeUpstream() : null;
        const ok = !configured || (upstreamAlive && reachable === true);
        res.writeHead(ok ? 200 : 503, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            ok,
            upstreamConfigured: configured,
            upstreamAlive,
            upstreamReachable: reachable,
            probe: upstreamPort === null ? "process" : "tcp",
          }),
        );
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ allowlist: allow }));
    } catch (error) {
      console.error("[taboot-wisp] request failed:", error);
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "text/plain" });
        res.end("Internal server error");
      } else {
        res.destroy();
      }
    }
  })();
});
server.listen(port, host, () => {
  console.log(`[taboot-wisp] launcher listening on ${host}:${port}`);
});

if (upstreamCmd) {
  console.warn(
    "[taboot-wisp] NOTE: this launcher does not enforce allowlist.json on traffic. " +
      "It is exported to the upstream as $TABOOT_ALLOWLIST — make sure your upstream applies it, " +
      "or your proxy is open.",
  );
  startUpstream();
} else {
  console.warn(
    "[taboot-wisp] WISP_UPSTREAM_CMD is not set: no Wisp server is running. " +
      "See docs/HOSTING.md for the upstream options.",
  );
}
