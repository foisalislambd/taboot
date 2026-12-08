#!/usr/bin/env node
/**
 * Regression tests for scripts/bundle-web-app.mjs.
 *
 * The round-3 audit found the published @taboot/cli 0.1.0 tarball had
 * been packed from a tree whose web build carried no distro image and
 * no baked absolute distro URL — the bundled app 404'd its own guest
 * image and could never boot, and nothing failed loudly. These tests
 * pin the bundle's bootability guarantee against fixture directories:
 *
 *   1. a web dist carrying the image keeps it;
 *   2. a web dist whose JS references an absolute distro URL passes
 *      without an image;
 *   3. a bare web dist gets the image copied in from --distro;
 *   4. a bare web dist with NO image available fails (exit != 0) and
 *      leaves no bundle behind.
 *
 * Run: node --test scripts/bundle-web-app.test.mjs
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "bundle-web-app.mjs");
const BIG = Buffer.alloc(1_500_000, 7); // above the script's 1 MB floor

async function fixture(t, { image = false, absoluteUrl = false } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "taboot-bundle-test-"));
  t.after(() => run("rm", ["-rf", dir]));
  const from = path.join(dir, "dist");
  await mkdir(path.join(from, "assets"), { recursive: true });
  await writeFile(path.join(from, "index.html"), "<!doctype html><title>taboot</title>");
  const js = absoluteUrl
    ? 'const u = "https://example.com/releases/download/distros-v1/alpine.erofs";'
    : 'const u = "distros/alpine.erofs";';
  await writeFile(path.join(from, "assets", "index-abc123.js"), js);
  if (image) {
    await mkdir(path.join(from, "distros"), { recursive: true });
    await writeFile(path.join(from, "distros", "alpine.erofs"), BIG);
    await writeFile(path.join(from, "distros", ".gitkeep"), "");
  }
  const distro = path.join(dir, "alpine.erofs");
  await writeFile(distro, BIG);
  return { from, to: path.join(dir, "app"), distro, missingDistro: path.join(dir, "nope.erofs") };
}

const bundle = (f, distro) =>
  run(process.execPath, [script, "--from", f.from, "--to", f.to, "--distro", distro]);

/** Run the bundle expecting failure; resolves with its stderr text. */
async function bundleStderr(f, distro) {
  try {
    await bundle(f, distro);
  } catch (error) {
    return String(error.stderr ?? error.message ?? error);
  }
  throw new Error("bundle unexpectedly succeeded");
}

test("web dist carrying the image keeps it (and drops .gitkeep)", async (t) => {
  const f = await fixture(t, { image: true });
  await bundle(f, f.missingDistro);
  const info = await stat(path.join(f.to, "distros", "alpine.erofs"));
  assert.equal(info.size, BIG.length);
  await assert.rejects(stat(path.join(f.to, "distros", ".gitkeep")));
});

test("absolute distro URL in the build passes without an image", async (t) => {
  const f = await fixture(t, { absoluteUrl: true });
  await bundle(f, f.missingDistro);
  await stat(path.join(f.to, "index.html"));
  await assert.rejects(stat(path.join(f.to, "distros", "alpine.erofs")));
});

test("bare web dist gets the image copied in from --distro", async (t) => {
  const f = await fixture(t);
  await bundle(f, f.distro);
  const info = await stat(path.join(f.to, "distros", "alpine.erofs"));
  assert.equal(info.size, BIG.length);
});

test("bare web dist with no image available fails loudly, no bundle left", async (t) => {
  const f = await fixture(t);
  assert.match(await bundleStderr(f, f.missingDistro), /REFUSING to bundle/);
  await assert.rejects(stat(f.to));
});

test("a truncated image in the web dist is refused, not shipped", async (t) => {
  const f = await fixture(t, { image: true });
  await writeFile(path.join(f.from, "distros", "alpine.erofs"), "tiny");
  assert.match(await bundleStderr(f, f.distro), /not a real guest image/);
  await assert.rejects(stat(f.to));
});
