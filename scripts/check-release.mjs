#!/usr/bin/env node
/**
 * Release decision logic for .github/workflows/release.yml.
 *
 * VERSION.md (repo root) is the single source of truth: its first line
 * that is exactly a version (X.Y.Z, optionally v-prefixed, optionally
 * with a prerelease suffix) is the current version. The release
 * workflow compares it against the highest version tag among the
 * published GitHub Releases:
 *
 *   VERSION.md <= latest release  -> no release (exit 0, action "skip")
 *   VERSION.md >  latest release  -> release it (action "release")
 *   no version releases yet       -> release it
 *
 * Usage:
 *   node scripts/check-release.mjs --latest v0.1.0   # or "none"
 *   gh release list --json tagName --jq '.[].tagName' \
 *     | node scripts/check-release.mjs --latest-from-stdin
 *
 * The first form prints JSON {"version":"0.2.0","latest":"0.1.0",
 * "action":"release"} and, under GitHub Actions, appends version/action
 * to $GITHUB_OUTPUT. The second prints {"latest":"0.1.0"} (or null):
 * non-version tags (e.g. the distros-v1 asset release) are ignored, so
 * they can never poison the comparison.
 *
 * The semver logic is exported and unit-tested in
 * scripts/check-release.test.mjs (node --test scripts/check-release.test.mjs).
 */
import { readFileSync, appendFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/**
 * Parse a full semver ("v1.2.3-rc.1") into
 * { nums: [major, minor, patch], pre: [identifiers] }, or null.
 * Build metadata is accepted and ignored, per semver.
 */
export function parseSemver(text) {
  const match = SEMVER_RE.exec(String(text).trim());
  if (!match) return null;
  return {
    nums: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] ? match[4].split(".") : [],
  };
}

/** Parse "v1.2.3" / "1.2.3" into [major, minor, patch], or null (no prerelease forms). */
export function parseVersion(text) {
  const parsed = parseSemver(text);
  if (!parsed || parsed.pre.length > 0) return null;
  return parsed.nums;
}

/** -1 / 0 / 1 comparing two parsed [major, minor, patch] versions. */
export function compareVersions(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

/** -1 / 0 / 1 comparing two parseSemver results, with semver prerelease precedence. */
export function compareSemver(a, b) {
  const core = compareVersions(a.nums, b.nums);
  if (core !== 0) return core;
  if (a.pre.length === 0 && b.pre.length === 0) return 0;
  if (a.pre.length === 0) return 1; // a release outranks its prereleases
  if (b.pre.length === 0) return -1;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i];
    const y = b.pre[i];
    if (x === undefined) return -1; // fewer identifiers sorts first
    if (y === undefined) return 1;
    if (x === y) continue;
    const xNum = /^\d+$/.test(x);
    const yNum = /^\d+$/.test(y);
    if (xNum && yNum) return Number(x) < Number(y) ? -1 : 1;
    if (xNum) return -1; // numeric identifiers sort before alphanumeric
    if (yNum) return 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

/** Canonical string form of a parseSemver result. */
export function formatSemver(parsed) {
  return parsed.nums.join(".") + (parsed.pre.length ? `-${parsed.pre.join(".")}` : "");
}

/** Extract the version from VERSION.md content (first line that is exactly a version). */
export function versionFromMarkdown(markdown) {
  for (const line of markdown.split("\n")) {
    const parsed = parseSemver(line);
    if (parsed) return formatSemver(parsed);
  }
  return null;
}

/**
 * The highest version among release tags, ignoring non-version tags
 * (e.g. "distros-v1"). Returns the canonical version string or null.
 */
export function latestVersionTag(tags) {
  let best = null;
  for (const tag of tags) {
    const parsed = parseSemver(tag);
    if (!parsed) continue;
    if (!best || compareSemver(parsed, best) > 0) best = parsed;
  }
  return best ? formatSemver(best) : null;
}

/**
 * Decide what the release workflow should do.
 * `latest` is the latest version release tag ("v0.1.0"), "none", or null.
 */
export function decide(current, latest) {
  if (current === null || current === undefined || current === "") {
    throw new Error("VERSION.md does not contain a version line (a line that is exactly X.Y.Z)");
  }
  const cur = parseSemver(current);
  if (!cur) throw new Error(`VERSION.md does not contain a valid version (got: ${current})`);
  if (latest === null || latest === undefined || latest === "" || latest === "none") {
    return { version: formatSemver(cur), latest: null, action: "release" };
  }
  const lat = parseSemver(latest);
  if (!lat) throw new Error(`Latest release tag is not a version: ${latest}`);
  const action = compareSemver(cur, lat) > 0 ? "release" : "skip";
  return { version: formatSemver(cur), latest: formatSemver(lat), action };
}

const isMain =
  process.argv[1] && realpathSync(path.resolve(process.argv[1])) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  if (args.includes("--latest-from-stdin")) {
    const tags = readFileSync(0, "utf8").split("\n").map((s) => s.trim()).filter(Boolean);
    console.log(JSON.stringify({ latest: latestVersionTag(tags) }));
  } else {
    const latestIdx = args.indexOf("--latest");
    if (latestIdx < 0 || args[latestIdx + 1] === undefined || args[latestIdx + 1] === "") {
      console.error("check-release: --latest <tag|none> is required (a missing value must never silently become a release)");
      process.exit(1);
    }
    const latest = args[latestIdx + 1];
    const versionMd = readFileSync(new URL("../VERSION.md", import.meta.url), "utf8");
    const current = versionFromMarkdown(versionMd);
    const result = decide(current, latest);
    console.log(JSON.stringify(result));
    if (process.env.GITHUB_OUTPUT) {
      appendFileSync(process.env.GITHUB_OUTPUT, `version=${result.version}\naction=${result.action}\n`);
    }
    if (result.action === "skip") {
      console.log(
        `::notice::VERSION.md (${result.version}) is not newer than the latest release (${result.latest}); skipping release.`,
      );
    }
  }
}
