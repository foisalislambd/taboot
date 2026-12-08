// Unit tests for the CLI's distro store (src/distro.ts): source
// order, the cache, download verification and failure behaviour —
// all with a fake fetch, no network.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { DistroStore, distroSources, MIN_IMAGE_BYTES } from "../dist/distro.js";

const BIG = Buffer.alloc(MIN_IMAGE_BYTES + 100, 3);

function okFetch(body, calls) {
  return async (url) => {
    calls.push(String(url));
    return new Response(body, { status: 200, headers: { "content-length": String(body.length) } });
  };
}

async function tempStore(t, opts = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "taboot-distro-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, store: new DistroStore({ cacheDir: dir, cliVersion: "0.1.1", ...opts }) };
}

test("sources: release base first, pinned npm CDN second (alpine only)", () => {
  const alpine = distroSources("alpine.erofs", { cliVersion: "0.1.1" });
  assert.equal(alpine.length, 2);
  assert.match(alpine[0], /releases\/download\/distros-v1\/alpine\.erofs$/);
  assert.equal(alpine[1], "https://cdn.jsdelivr.net/npm/@taboot/distro-alpine@0.1.1/alpine.erofs");
  const debian = distroSources("debian.erofs", { cliVersion: "0.1.1" });
  assert.equal(debian.length, 1);
  const custom = distroSources("alpine.erofs", { baseUrl: "http://127.0.0.1:9/imgs/", cliVersion: null });
  assert.deepEqual(custom, ["http://127.0.0.1:9/imgs/alpine.erofs"]);
});

test("an explicit --distro path wins and never fetches", async (t) => {
  const { dir } = await tempStore(t);
  const explicit = path.join(dir, "mine.erofs");
  await writeFile(explicit, BIG);
  const calls = [];
  const store = new DistroStore({
    cacheDir: path.join(dir, "cache"),
    cliVersion: "0.1.1",
    explicitPath: explicit,
    fetchImpl: async () => {
      throw new Error("must not fetch");
    },
  });
  assert.equal(await store.resolve("alpine.erofs"), explicit);
  assert.deepEqual(calls, []);
});

test("validateExplicit rejects a missing or tiny image", async (t) => {
  const { dir } = await tempStore(t);
  const missing = new DistroStore({ cacheDir: dir, cliVersion: null, explicitPath: path.join(dir, "nope.erofs") });
  await assert.rejects(missing.validateExplicit(), /missing or implausibly small/);
  const tiny = path.join(dir, "tiny.erofs");
  await writeFile(tiny, "x");
  const small = new DistroStore({ cacheDir: dir, cliVersion: null, explicitPath: tiny });
  await assert.rejects(small.validateExplicit(), /missing or implausibly small/);
});

test("a cache hit is served without fetching", async (t) => {
  const { dir, store } = await tempStore(t, {
    fetchImpl: async () => {
      throw new Error("must not fetch");
    },
  });
  await writeFile(path.join(dir, "alpine.erofs"), BIG);
  assert.equal(await store.resolve("alpine.erofs"), path.join(dir, "alpine.erofs"));
});

test("a download lands in the cache and is reused", async (t) => {
  const calls = [];
  const { dir, store } = await tempStore(t, { fetchImpl: okFetch(BIG, calls) });
  const file = await store.resolve("alpine.erofs");
  assert.equal(file, path.join(dir, "alpine.erofs"));
  assert.equal((await stat(file)).size, BIG.length);
  assert.deepEqual(await readFile(file), BIG);
  assert.equal(calls.length, 1);
  await store.resolve("alpine.erofs");
  assert.equal(calls.length, 1, "second resolve hits the cache");
});

test("concurrent resolves share one download", async (t) => {
  const calls = [];
  const slow = async (url) => {
    calls.push(String(url));
    await new Promise((r) => setTimeout(r, 50));
    return new Response(BIG, { status: 200 });
  };
  const { store } = await tempStore(t, { fetchImpl: slow });
  const [a, b] = await Promise.all([store.resolve("alpine.erofs"), store.resolve("alpine.erofs")]);
  assert.equal(a, b);
  assert.equal(calls.length, 1);
});

test("a 404 on the release base falls back to the npm CDN", async (t) => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    if (String(url).includes("jsdelivr")) return new Response(BIG, { status: 200 });
    return new Response("nope", { status: 404 });
  };
  const { store } = await tempStore(t, { fetchImpl });
  await store.resolve("alpine.erofs");
  assert.equal(calls.length, 2);
  assert.match(calls[1], /jsdelivr/);
});

test("a truncated or tiny download is rejected and NOT cached", async (t) => {
  const truncated = async () =>
    new Response(Buffer.alloc(10, 1), { status: 200, headers: { "content-length": String(BIG.length) } });
  const { dir, store } = await tempStore(t, { fetchImpl: truncated });
  await assert.rejects(store.resolve("alpine.erofs"), /could not download/);
  await assert.rejects(stat(path.join(dir, "alpine.erofs")));
});

test("a name that escapes the cache is refused before any download or write", async (t) => {
  const calls = [];
  const { dir, store } = await tempStore(t, {
    fetchImpl: async (url) => {
      calls.push(String(url));
      return new Response(BIG, { status: 200 });
    },
  });
  await assert.rejects(store.resolve("../outside.erofs"), /refusing distro image name/);
  await assert.rejects(store.resolve("/etc/passwd"), /refusing distro image name/);
  await assert.rejects(store.resolve("alpine.erofs/../../x"), /refusing distro image name/);
  assert.deepEqual(calls, []);
  await assert.rejects(stat(path.join(dir, "..", "outside.erofs")));
});

test("a declared size over the cap is rejected and not cached", async (t) => {
  const { dir, store } = await tempStore(t, {
    maxBytes: MIN_IMAGE_BYTES + 10,
    fetchImpl: async () =>
      new Response(BIG, { status: 200, headers: { "content-length": String(BIG.length) } }),
  });
  await assert.rejects(store.resolve("alpine.erofs"), /byte limit/);
  await assert.rejects(stat(path.join(dir, "alpine.erofs")));
});

test("total failure reports every source and the offline hint", async (t) => {
  const fetchImpl = async () => new Response("no", { status: 500 });
  const { store } = await tempStore(t, { fetchImpl });
  await assert.rejects(store.resolve("debian.erofs"), /--distro/);
});
