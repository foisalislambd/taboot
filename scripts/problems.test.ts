import assert from "node:assert/strict";
import test from "node:test";
import { describeProblem } from "../apps/web/src/lib/problems.ts";

test("boot image failures say what to do", () => {
  const problem = describeProblem("boot", new Error("Could not load the Alpine guest image.\n\nTried:\n- /distros/alpine.erofs"));
  assert.equal(problem.title, "The guest image could not be downloaded");
  assert.match(problem.hint, /Try again/);
  assert.equal(problem.retry, true);
  assert.match(problem.detail, /Alpine/);
});

test("cross-origin isolation is explained without a stack", () => {
  const problem = describeProblem("boot", "SharedArrayBuffer is not defined");
  assert.match(problem.title, /cannot start/);
  assert.match(problem.hint, /service worker/);
});

test("out of memory points at guest memory", () => {
  const problem = describeProblem("boot", "cannot allocate memory");
  assert.match(problem.title, /out of memory/);
  assert.match(problem.hint, /512 MB/);
});

test("github rate limit, 404, and private repo stay specific", () => {
  const limit = describeProblem("github", "GitHub rate limit reached. Add a personal access token.");
  assert.match(limit.title, /rate limit/);
  assert.match(limit.hint, /60/);
  const missing = describeProblem("github", "GitHub could not find that repository or branch.");
  assert.match(missing.title, /could not find/);
  const priv = describeProblem("github", "GitHub refused the request (403). A private repo needs a token with contents access.");
  assert.match(priv.hint, /token/);
});

test("zip and size errors are distinct", () => {
  const zip = describeProblem("zip", "That file is not a zip archive.");
  assert.match(zip.title, /could not be read/);
  const big = describeProblem("zip", "notes.bin is larger than 512 KB.");
  assert.equal(big.retry, false);
  assert.match(big.title, /too large/);
});

test("preview timeout and non-zero exit offer another run", () => {
  const preview = describeProblem("preview", "The server did not answer on port 8000.");
  assert.match(preview.title, /preview never came up/);
  const exit = describeProblem("task", "The command exited with status 1.");
  assert.match(exit.hint, /Run again/);
});

test("service worker registration is not a raw stack", () => {
  const problem = describeProblem("service-worker", "Failed to register a ServiceWorker");
  assert.match(problem.title, /service worker/);
  assert.match(problem.hint, /Reload/);
});
