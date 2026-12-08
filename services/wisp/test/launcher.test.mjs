// Launcher checks for @taboot/wisp: spawn the built launcher with
// controlled env and assert the operator-visible behaviour — config
// validation exits, /healthz + /config shapes, and REAL upstream
// liveness when WISP_UPSTREAM_PORT is set (round-2: process existence
// alone used to be reported as health).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const launcherPath = path.resolve(here, "..", "dist", "index.js");

async function tempAllowlist(content) {
  const dir = await mkdtemp(path.join(tmpdir(), "taboot-wisp-test-"));
  const file = path.join(dir, "allowlist.json");
  await writeFile(file, content);
  return file;
}

function runLauncher(env) {
  const child = spawn(process.execPath, [launcherPath], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ...env },
  });
  let stderr = "";
  child.stderr.on("data", (d) => (stderr += d));
  return { child, stderr: () => stderr };
}

function waitForExit(child, ms = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("launcher did not exit")), ms);
    child.once("exit", (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

async function waitForHttp(port, pathname, ms = 5000) {
  const deadline = Date.now() + ms;
  for (;;) {
    try {
      return await fetch(`http://127.0.0.1:${port}${pathname}`);
    } catch {
      if (Date.now() > deadline) throw new Error(`no answer on ${pathname}`);
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

test("invalid PORT exits 1", async () => {
  const { child } = runLauncher({ PORT: "not-a-port" });
  assert.equal(await waitForExit(child), 1);
});

test("an allowlist path containing # is loaded whole, not truncated at the hash", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "taboot-wisp-hash-"));
  const file = path.join(dir, "allow#list.json");
  await writeFile(file, JSON.stringify({ allow: ["registry.npmjs.org"] }));
  const { child } = runLauncher({ PORT: "18205", TABOOT_ALLOWLIST_PATH: file });
  try {
    const config = await waitForHttp(18205, "/config");
    assert.equal(config.status, 200);
    assert.deepEqual((await config.json()).allowlist, ["registry.npmjs.org"]);
  } finally {
    child.kill("SIGTERM");
    await waitForExit(child).catch(() => child.kill("SIGKILL"));
  }
});

test("a missing allowlist file exits 1", async () => {
  const { child } = runLauncher({ PORT: "18201", TABOOT_ALLOWLIST_PATH: "/nonexistent/allowlist.json" });
  assert.equal(await waitForExit(child), 1);
});

test("an EMPTY allowlist exits 1 (it must never read as allow-all)", async () => {
  const file = await tempAllowlist(JSON.stringify({ allow: [] }));
  const { child } = runLauncher({ PORT: "18202", TABOOT_ALLOWLIST_PATH: file });
  assert.equal(await waitForExit(child), 1);
});

test("no upstream configured: /healthz ok, /config serves the allowlist", async () => {
  const file = await tempAllowlist(JSON.stringify({ allow: ["registry.npmjs.org"] }));
  const { child } = runLauncher({ PORT: "18203", TABOOT_ALLOWLIST_PATH: file });
  try {
    const health = await waitForHttp(18203, "/healthz");
    assert.equal(health.status, 200);
    const body = await health.json();
    assert.equal(body.ok, true);
    assert.equal(body.upstreamConfigured, false);
    const config = await waitForHttp(18203, "/config");
    assert.deepEqual((await config.json()).allowlist, ["registry.npmjs.org"]);
  } finally {
    child.kill("SIGTERM");
    await waitForExit(child).catch(() => child.kill("SIGKILL"));
  }
});

test("/healthz with WISP_UPSTREAM_PORT reflects real reachability, not process existence", async () => {
  const file = await tempAllowlist(JSON.stringify({ allow: ["example.com"] }));
  // The "upstream" is a plain TCP listener the test controls: while
  // it listens, health is real; once it closes, health must drop even
  // though the launcher's child shell is still alive.
  const upstream = createServer(() => undefined);
  await new Promise((r) => upstream.listen(18214, "127.0.0.1", r));
  const { child } = runLauncher({
    PORT: "18204",
    TABOOT_ALLOWLIST_PATH: file,
    WISP_UPSTREAM_CMD: "sleep 30",
    WISP_UPSTREAM_PORT: "18214",
  });
  try {
    const up = await waitForHttp(18204, "/healthz");
    assert.equal(up.status, 200);
    assert.equal((await up.json()).probe, "tcp");
    await new Promise((r) => upstream.close(r));
    // The probe result is cached for 1s; wait past it.
    await new Promise((r) => setTimeout(r, 1200));
    const down = await waitForHttp(18204, "/healthz");
    assert.equal(down.status, 503);
    assert.equal((await down.json()).upstreamReachable, false);
  } finally {
    child.kill("SIGTERM");
    await waitForExit(child).catch(() => child.kill("SIGKILL"));
  }
});
