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
