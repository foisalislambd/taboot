import assert from "node:assert/strict";
import test from "node:test";
import {
  compareSemver,
  compareVersions,
  decide,
  latestVersionTag,
  parseSemver,
  parseVersion,
  versionFromMarkdown,
} from "./check-release.mjs";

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

test("parseVersion rejects malformed versions", () => {
  assert.equal(parseVersion("1.2.3.4"), null);
  assert.equal(parseVersion("1.2.x"), null);
  assert.equal(parseVersion(""), null);
  assert.equal(parseVersion(null), null);
  assert.equal(parseVersion("v1.2.3-rc.1"), null); // prerelease: parseSemver's job
});

test("prerelease versions compare with semver precedence", () => {
  assert.equal(parseSemver("v1.2.3-rc.1")?.pre.join("."), "rc.1");
  assert.equal(compareSemver(parseSemver("1.2.3-rc.1"), parseSemver("1.2.3")), -1);
  assert.equal(compareSemver(parseSemver("1.2.3"), parseSemver("1.2.3-rc.1")), 1);
  assert.equal(compareSemver(parseSemver("1.2.3-alpha"), parseSemver("1.2.3-alpha.1")), -1);
  assert.equal(compareSemver(parseSemver("1.2.3-alpha.1"), parseSemver("1.2.3-alpha.beta")), -1);
  assert.equal(compareSemver(parseSemver("1.2.3-alpha.beta"), parseSemver("1.2.3-beta")), -1);
  assert.equal(compareSemver(parseSemver("1.2.3-beta.2"), parseSemver("1.2.3-beta.11")), -1);
  assert.equal(decide("1.2.3", "v1.2.3-rc.1").action, "release");
  assert.equal(decide("1.2.3-rc.2", "v1.2.3-rc.1").action, "release");
  assert.equal(decide("1.2.3-rc.1", "v1.2.3").action, "skip");
});

test("latestVersionTag ignores non-version tags like distros-v1", () => {
  assert.equal(latestVersionTag(["distros-v1", "v0.1.0", "v0.2.0"]), "0.2.0");
  assert.equal(latestVersionTag(["distros-v1"]), null);
  assert.equal(latestVersionTag([]), null);
  assert.equal(latestVersionTag(["v0.2.0", "v0.10.0", "v0.9.9"]), "0.10.0");
  assert.equal(latestVersionTag(["v1.0.0-rc.1", "v0.9.0"]), "1.0.0-rc.1");
});

test("decide throws loudly for invalid latest and missing current", () => {
  assert.throws(() => decide("0.1.0", "distros-v1"), /not a version/);
  assert.throws(() => decide(null, "none"), /does not contain a version line/);
  assert.throws(() => decide("", "none"), /does not contain a version line/);
});

test("versionFromMarkdown: exact-line rule, first wins, CRLF tolerated", () => {
  assert.equal(versionFromMarkdown("# Taboot version\r\n\r\n0.3.0\r\n"), "0.3.0");
  assert.equal(versionFromMarkdown("Version: 1.2.3\n"), null);
  assert.equal(versionFromMarkdown("0.1.0\n0.2.0\n"), "0.1.0");
  assert.equal(versionFromMarkdown("# v1.2.3\n"), null);
  assert.equal(versionFromMarkdown("v1.2.3\n"), "1.2.3");
});
