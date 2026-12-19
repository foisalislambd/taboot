// Live server checks for @taboot/cli: starts the built server against
// a throwaway fixture root on an ephemeral port and probes the
// conditional-request and SPA-fallback behaviour over real HTTP.
// (Range/symlink/traversal basics live in httpUtil.test.mjs and were
// live-verified in the round-1 audit; these are the round-2 holes.)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const serverPath = path.resolve(here, "..", "dist", "index.js");
const PORT = 18173;

let child;
let root;

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), "taboot-cli-test-"));
  await writeFile(path.join(root, "index.html"), "<!doctype html><title>taboot</title>");
  await writeFile(path.join(root, "file.txt"), "0123456789abcdef");
  await mkdir(path.join(root, "assets"));
  child = spawn(process.execPath, [serverPath, "--port", String(PORT), "--root", root], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  // Wait until the server answers.
  for (let i = 0; i < 50; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/file.txt`);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("server did not start");
});

after(() => {
  child?.kill("SIGKILL");
});

const get = (p, headers = {}) => fetch(`http://127.0.0.1:${PORT}${p}`, { headers });

test("SPA fallback does not swallow an encoded asset path", async () => {
  const res = await get("/%61ssets/missing.js", { accept: "text/html" });
  assert.equal(res.status, 404);
});

test("SPA fallback does not swallow a missing root-level file", async () => {
  const res = await get("/missing.js", { accept: "text/html" });
  assert.equal(res.status, 404);
});

test("SPA fallback still serves index.html for an extensionless route", async () => {
  const res = await get("/some/app/route", { accept: "text/html" });
  assert.equal(res.status, 200);
  assert.match(await res.text(), /<title>taboot<\/title>/);
});

test("If-None-Match: list form and weak form both match (304)", async () => {
  const first = await get("/file.txt");
  const etag = first.headers.get("etag");
  assert.ok(etag && !etag.startsWith("W/"), "server sends a strong etag");
  const list = await get("/file.txt", { "if-none-match": `"other", ${etag}` });
  assert.equal(list.status, 304);
  const weak = await get("/file.txt", { "if-none-match": `W/${etag}` });
  assert.equal(weak.status, 304);
});

test("If-None-Match takes precedence over Range (304, not 206)", async () => {
  const first = await get("/file.txt");
  const etag = first.headers.get("etag");
  const res = await get("/file.txt", { "if-none-match": etag, range: "bytes=0-3" });
  assert.equal(res.status, 304);
});

test("If-Modified-Since at the file's mtime answers 304", async () => {
  const first = await get("/file.txt");
  const lastModified = first.headers.get("last-modified");
  const res = await get("/file.txt", { "if-modified-since": lastModified });
  assert.equal(res.status, 304);
});

test("If-Range with a weak validator is ignored (200, full body)", async () => {
  const first = await get("/file.txt");
  const etag = first.headers.get("etag");
  const res = await get("/file.txt", { "if-range": `W/${etag}`, range: "bytes=0-3" });
  assert.equal(res.status, 200);
  assert.equal((await res.text()).length, 16);
});

test("If-Range with the current strong etag honours the range (206)", async () => {
  const first = await get("/file.txt");
  const etag = first.headers.get("etag");
  const res = await get("/file.txt", { "if-range": etag, range: "bytes=0-3" });
  assert.equal(res.status, 206);
  assert.equal(await res.text(), "0123");
});

// --- Distro delivery (the slimmed CLI ships no image) ---------------
// The bundle contains no distros/ at all; the server must still answer
// /distros/alpine.erofs — from --distro, or by downloading once into
// its cache. These spawn dedicated servers on their own ports.

import { createServer } from "node:http";
import { stat } from "node:fs/promises";

const BIG_IMAGE = Buffer.alloc(1_100_000, 5);

async function spawnServer(args, env, port) {
  const proc = spawn(process.execPath, [serverPath, "--port", String(port), ...args], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ...env },
  });
  for (let i = 0; i < 50; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/file.txt`);
      if (res.ok) return proc;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  proc.kill("SIGKILL");
  throw new Error("distro test server did not start");
}

test("--distro serves the image the bundle no longer ships", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "taboot-distro-flag-"));
  const image = path.join(dir, "alpine.erofs");
  await writeFile(image, BIG_IMAGE);
  const proc = await spawnServer(["--root", root, "--distro", image], {}, 18174);
  t.after(() => proc.kill("SIGKILL"));
  const res = await fetch("http://127.0.0.1:18174/distros/alpine.erofs");
  assert.equal(res.status, 200);
  assert.equal((await res.arrayBuffer()).byteLength, BIG_IMAGE.length);
  const ranged = await fetch("http://127.0.0.1:18174/distros/alpine.erofs", {
    headers: { range: "bytes=0-99" },
  });
  assert.equal(ranged.status, 206);
  assert.equal((await ranged.arrayBuffer()).byteLength, 100);
  // unkernel cacheTurns fetches aligned blocks as ?kwb=<n>. The CLI
  // keys on the path, so the query must still serve the image.
  const turned = await fetch("http://127.0.0.1:18174/distros/alpine.erofs?kwb=1", {
    headers: { range: "bytes=0-99" },
  });
  assert.equal(turned.status, 206);
  assert.equal((await turned.arrayBuffer()).byteLength, 100);
});

test("a missing image is downloaded once into the cache, then reused", async (t) => {
  let hits = 0;
  const mirror = createServer((req, res) => {
    hits++;
    res.writeHead(200, { "content-type": "application/octet-stream", "content-length": BIG_IMAGE.length });
    res.end(BIG_IMAGE);
  });
  await new Promise((r) => mirror.listen(0, "127.0.0.1", r));
  t.after(() => mirror.close());
  const mirrorPort = mirror.address().port;

  const cacheDir = await mkdtemp(path.join(tmpdir(), "taboot-distro-cache-"));
  const proc = await spawnServer(
    ["--root", root],
    { TABOOT_DISTRO_URL: `http://127.0.0.1:${mirrorPort}`, TABOOT_DISTRO_CACHE_DIR: cacheDir },
    18175,
  );
  t.after(() => proc.kill("SIGKILL"));

  const first = await fetch("http://127.0.0.1:18175/distros/alpine.erofs");
  assert.equal(first.status, 200);
  assert.equal((await first.arrayBuffer()).byteLength, BIG_IMAGE.length);
  assert.equal(hits, 1);
  const cached = await stat(path.join(cacheDir, "alpine.erofs"));
  assert.equal(cached.size, BIG_IMAGE.length);

  const second = await fetch("http://127.0.0.1:18175/distros/alpine.erofs");
  assert.equal(second.status, 200);
  await second.arrayBuffer();
  assert.equal(hits, 1, "second request is served from the cache, not re-downloaded");
});

test("an unobtainable image answers 502 with the offline hint, not a bare 404", async (t) => {
  const cacheDir = await mkdtemp(path.join(tmpdir(), "taboot-distro-502-"));
  const proc = await spawnServer(
    ["--root", root],
    { TABOOT_DISTRO_URL: "http://127.0.0.1:1/none", TABOOT_DISTRO_CACHE_DIR: cacheDir },
    18176,
  );
  t.after(() => proc.kill("SIGKILL"));
  // debian.erofs has no npm-CDN fallback source, so the dead mirror
  // is the only source and the failure is deterministic offline.
  const res = await fetch("http://127.0.0.1:18176/distros/debian.erofs");
  assert.equal(res.status, 502);
  assert.match(await res.text(), /--distro/);
});

// --- Runtime delivery (the slimmed CLI ships no runtimes) ----------

const RUNTIME_BODY = Buffer.alloc(4_096, 9);

test("a local runtimes/ file is served from the root without fetching", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "taboot-runtime-local-"));
  await writeFile(path.join(dir, "index.html"), "<!doctype html><title>taboot</title>");
  await writeFile(path.join(dir, "file.txt"), "0123456789abcdef");
  await mkdir(path.join(dir, "runtimes"));
  await writeFile(path.join(dir, "runtimes", "python3"), RUNTIME_BODY);
  const proc = await spawnServer(
    ["--root", dir],
    { TABOOT_RUNTIME_URL: "http://127.0.0.1:1/none" },
    18177,
  );
  t.after(() => proc.kill("SIGKILL"));
  const res = await fetch("http://127.0.0.1:18177/runtimes/python3");
  assert.equal(res.status, 200);
  assert.equal((await res.arrayBuffer()).byteLength, RUNTIME_BODY.length);
});

test("a missing runtime is downloaded once into the cache, then reused", async (t) => {
  let hits = 0;
  const mirror = createServer((req, res) => {
    hits++;
    res.writeHead(200, { "content-type": "application/octet-stream", "content-length": RUNTIME_BODY.length });
    res.end(RUNTIME_BODY);
  });
  await new Promise((r) => mirror.listen(0, "127.0.0.1", r));
  t.after(() => mirror.close());
  const mirrorPort = mirror.address().port;

  const cacheDir = await mkdtemp(path.join(tmpdir(), "taboot-runtime-cache-"));
  const proc = await spawnServer(
    ["--root", root],
    { TABOOT_RUNTIME_URL: `http://127.0.0.1:${mirrorPort}`, TABOOT_RUNTIME_CACHE_DIR: cacheDir },
    18178,
  );
  t.after(() => proc.kill("SIGKILL"));

  const first = await fetch("http://127.0.0.1:18178/runtimes/node");
  assert.equal(first.status, 200);
  assert.equal((await first.arrayBuffer()).byteLength, RUNTIME_BODY.length);
  assert.equal(hits, 1);
  const cached = await stat(path.join(cacheDir, "node"));
  assert.equal(cached.size, RUNTIME_BODY.length);

  const second = await fetch("http://127.0.0.1:18178/runtimes/node");
  assert.equal(second.status, 200);
  await second.arrayBuffer();
  assert.equal(hits, 1, "second request is served from the cache, not re-downloaded");
});

test("an unobtainable runtime answers 502, not a bare 404 or the SPA shell", async (t) => {
  const cacheDir = await mkdtemp(path.join(tmpdir(), "taboot-runtime-502-"));
  const proc = await spawnServer(
    ["--root", root],
    { TABOOT_RUNTIME_URL: "http://127.0.0.1:1/none", TABOOT_RUNTIME_CACHE_DIR: cacheDir },
    18179,
  );
  t.after(() => proc.kill("SIGKILL"));
  const res = await fetch("http://127.0.0.1:18179/runtimes/next.tar.gz", {
    headers: { accept: "text/html" },
  });
  assert.equal(res.status, 502);
  assert.match(await res.text(), /guest runtime next\.tar\.gz/);
});
