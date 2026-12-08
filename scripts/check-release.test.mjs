import assert from "node:assert/strict";
import test from "node:test";
import { compareVersions, decide, parseVersion, versionFromMarkdown } from "./check-release.mjs";

test("parseVersion accepts optional v prefix", () => {
  assert.deepEqual(parseVersion("1.2.3"), [1, 2, 3]);
  assert.deepEqual(parseVersion("v0.10.0"), [0, 10, 0]);
  assert.equal(parseVersion("1.2"), null);
  assert.equal(parseVersion("latest"), null);
});

test("compareVersions orders numerically, not lexically", () => {
  assert.equal(compareVersions([0, 10, 0], [0, 9, 9]), 1);
  assert.equal(compareVersions([1, 0, 0], [1, 0, 0]), 0);
  assert.equal(compareVersions([0, 1, 0], [0, 2, 0]), -1);
});

test("versionFromMarkdown finds the first version line", () => {
  assert.equal(versionFromMarkdown("# Taboot version\n\n0.1.0\n"), "0.1.0");
  assert.equal(versionFromMarkdown("no version here\n"), null);
});

test("decide: release only when strictly newer", () => {
  assert.equal(decide("0.2.0", "v0.1.0").action, "release");
  assert.equal(decide("0.1.0", "v0.1.0").action, "skip");
  assert.equal(decide("0.1.0", "v0.2.0").action, "skip");
  assert.equal(decide("0.1.0", "none").action, "release");
  assert.equal(decide("0.1.0", null).action, "release");
  assert.throws(() => decide("abc", "none"));
});
