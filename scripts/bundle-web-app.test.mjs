#!/usr/bin/env node
/**
 * Tests for scripts/bundle-web-app.mjs.
 *
 * The bundle contract (post-slimming): the copied app NEVER contains
 * a distro image — the `taboot` server provides /distros/*.erofs at
 * runtime (--distro, cache, or download). 0.1.0's hand-packed tarball
 * taught us why determinism matters: its bundle silently lacked the
 * image its app needed. These tests pin the current contract against
 * fixture directories:
 *
 *   1. a web dist carrying an image has it stripped from the bundle;
 *   2. a web dist without an image bundles fine;
 *   3. a missing web build (no index.html) fails loudly;
 *   4. a web dist carrying runtimes has them stripped from the bundle.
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

async function fixture(t, { image = false, runtimes = false, index = true } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "taboot-bundle-test-"));
  t.after(() => run("rm", ["-rf", dir]));
  const from = path.join(dir, "dist");
  await mkdir(path.join(from, "assets"), { recursive: true });
  if (index) await writeFile(path.join(from, "index.html"), "<!doctype html><title>taboot</title>");
  await writeFile(path.join(from, "assets", "index-abc123.js"), "console.log('taboot')");
  if (image) {
    await mkdir(path.join(from, "distros"), { recursive: true });
    await writeFile(path.join(from, "distros", "alpine.erofs"), Buffer.alloc(1_500_000, 7));
    await writeFile(path.join(from, "distros", ".gitkeep"), "");
  }
  if (runtimes) {
    await mkdir(path.join(from, "runtimes"), { recursive: true });
    await writeFile(path.join(from, "runtimes", "node"), Buffer.alloc(2_000, 9));
    await writeFile(path.join(from, "runtimes", "next.tar.gz"), Buffer.alloc(2_000, 8));
  }
  return { from, to: path.join(dir, "app") };
}

const bundle = (f) => run(process.execPath, [script, "--from", f.from, "--to", f.to]);

test("a web dist carrying an image has it stripped from the bundle", async (t) => {
  const f = await fixture(t, { image: true });
  await bundle(f);
  await stat(path.join(f.to, "index.html"));
  await stat(path.join(f.to, "assets", "index-abc123.js"));
  await assert.rejects(stat(path.join(f.to, "distros")));
});

test("a web dist without an image bundles fine", async (t) => {
  const f = await fixture(t);
  await bundle(f);
  await stat(path.join(f.to, "index.html"));
  await assert.rejects(stat(path.join(f.to, "distros")));
});

test("a missing web build fails loudly and leaves no bundle", async (t) => {
  const f = await fixture(t, { index: false });
  await assert.rejects(bundle(f));
  await assert.rejects(stat(f.to));
});

test("a web dist carrying runtimes has them stripped from the bundle", async (t) => {
  const f = await fixture(t, { runtimes: true });
  await bundle(f);
  await stat(path.join(f.to, "index.html"));
  await assert.rejects(stat(path.join(f.to, "runtimes")));
});
