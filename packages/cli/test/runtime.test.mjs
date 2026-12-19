// Unit tests for the CLI's runtime store (src/runtime.ts): source
// URL, the cache, download verification and failure behaviour —
// all with a fake fetch, no network.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { RuntimeStore, runtimeSource, MIN_RUNTIME_BYTES } from "../dist/runtime.js";

const BODY = Buffer.alloc(MIN_RUNTIME_BYTES + 50, 4);

function okFetch(body, calls) {
  return async (url) => {
    calls.push(String(url));
    return new Response(body, { status: 200, headers: { "content-length": String(body.length) } });
  };
}

async function tempStore(t, opts = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "taboot-runtime-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, store: new RuntimeStore({ cacheDir: dir, ...opts }) };
}

test("the default source is the GitHub Pages runtimes directory", () => {
  assert.equal(runtimeSource("node"), "https://foisalislambd.github.io/taboot/runtimes/node");
  assert.equal(runtimeSource("next.tar.gz"), "https://foisalislambd.github.io/taboot/runtimes/next.tar.gz");
  assert.equal(runtimeSource("python3", "http://127.0.0.1:9/runtimes/"), "http://127.0.0.1:9/runtimes/python3");
});

test("a cache hit is served without fetching", async (t) => {
  const { dir, store } = await tempStore(t, {
    fetchImpl: async () => {
      throw new Error("must not fetch");
    },
  });
  await writeFile(path.join(dir, "python3"), BODY);
  assert.equal(await store.resolve("python3"), path.join(dir, "python3"));
});

test("a download lands in the cache and is reused", async (t) => {
  const calls = [];
  const { dir, store } = await tempStore(t, { fetchImpl: okFetch(BODY, calls) });
  const file = await store.resolve("vite.tar.gz");
  assert.equal(file, path.join(dir, "vite.tar.gz"));
  assert.equal((await stat(file)).size, BODY.length);
  assert.deepEqual(await readFile(file), BODY);
  assert.equal(calls.length, 1);
  await store.resolve("vite.tar.gz");
  assert.equal(calls.length, 1, "second resolve hits the cache");
});

test("concurrent resolves share one download", async (t) => {
  const calls = [];
  const slow = async (url) => {
    calls.push(String(url));
    await new Promise((r) => setTimeout(r, 50));
    return new Response(BODY, { status: 200 });
  };
  const { store } = await tempStore(t, { fetchImpl: slow });
  const [a, b] = await Promise.all([store.resolve("node"), store.resolve("node")]);
  assert.equal(a, b);
  assert.equal(calls.length, 1);
});

test("a truncated or tiny download is rejected and NOT cached", async (t) => {
  const truncated = async () =>
    new Response(Buffer.alloc(10, 1), { status: 200, headers: { "content-length": String(BODY.length) } });
  const { dir, store } = await tempStore(t, { fetchImpl: truncated });
  await assert.rejects(store.resolve("node"), /could not download/);
  await assert.rejects(stat(path.join(dir, "node")));
});

test("a name that escapes the cache is refused before any download or write", async (t) => {
  const calls = [];
  const { dir, store } = await tempStore(t, {
    fetchImpl: async (url) => {
      calls.push(String(url));
      return new Response(BODY, { status: 200 });
    },
  });
  await assert.rejects(store.resolve("../outside"), /refusing runtime asset name/);
  await assert.rejects(store.resolve("/etc/passwd"), /refusing runtime asset name/);
  await assert.rejects(store.resolve("node/../../x"), /refusing runtime asset name/);
  await assert.rejects(store.resolve("Node"), /refusing runtime asset name/);
  assert.deepEqual(calls, []);
  await assert.rejects(stat(path.join(dir, "..", "outside")));
});

test("a declared size over the cap is rejected and not cached", async (t) => {
  const { dir, store } = await tempStore(t, {
    maxBytes: MIN_RUNTIME_BYTES + 10,
    fetchImpl: async () =>
      new Response(BODY, { status: 200, headers: { "content-length": String(BODY.length) } }),
  });
  await assert.rejects(store.resolve("node"), /byte limit/);
  await assert.rejects(stat(path.join(dir, "node")));
});

test("a gzip Content-Length smaller than the inflated body is accepted", async (t) => {
  const fetchImpl = async () =>
    new Response(BODY, {
      status: 200,
      headers: { "content-length": "40", "content-encoding": "gzip" },
    });
  const { dir, store } = await tempStore(t, { fetchImpl });
  const file = await store.resolve("python3");
  assert.equal((await stat(file)).size, BODY.length);
  assert.equal(path.join(dir, "python3"), file);
});

test("total failure reports the source and is not cached", async (t) => {
  const fetchImpl = async () => new Response("no", { status: 500 });
  const { dir, store } = await tempStore(t, { fetchImpl });
  await assert.rejects(store.resolve("go.tar.gz"), /could not download go\.tar\.gz/);
  await assert.rejects(stat(path.join(dir, "go.tar.gz")));
});
