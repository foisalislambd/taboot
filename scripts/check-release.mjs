#!/usr/bin/env node
/**
 * Release decision logic for .github/workflows/release.yml.
 *
 * VERSION.md (repo root) is the single source of truth: its first
 * version-looking line is the current version. The release workflow
 * compares it against the latest published GitHub Release:
 *
 *   VERSION.md <= latest release  -> no release (exit 0, action "skip")
 *   VERSION.md >  latest release  -> release it (action "release")
 *   no releases yet               -> release it
 *
 * Usage:
 *   node scripts/check-release.mjs --latest v0.1.0   # or "none"
 * Prints JSON: {"version":"0.2.0","latest":"0.1.0","action":"release"}
 * and, under GitHub Actions, appends version/action to $GITHUB_OUTPUT.
 *
 * The semver logic is exported and unit-tested in
 * scripts/check-release.test.mjs (node --test scripts/).
 */
import { readFileSync, appendFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Parse "v1.2.3" / "1.2.3" into [major, minor, patch], or null. */
export function parseVersion(text) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(text).trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** -1 / 0 / 1 comparing two parsed versions. */
export function compareVersions(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

/** Extract the version from VERSION.md content (first X.Y.Z line). */
export function versionFromMarkdown(markdown) {
  for (const line of markdown.split("\n")) {
    const parsed = parseVersion(line);
    if (parsed) return parsed.join(".");
  }
  return null;
}

/**
 * Decide what the release workflow should do.
 * `latest` is the latest release tag ("v0.1.0"), "none", or null.
 */
export function decide(current, latest) {
  const cur = parseVersion(current);
  if (!cur) throw new Error(`VERSION.md does not contain a valid X.Y.Z version (got: ${current})`);
  if (latest === null || latest === undefined || latest === "" || latest === "none") {
    return { version: cur.join("."), latest: null, action: "release" };
  }
  const lat = parseVersion(latest);
  if (!lat) throw new Error(`Latest release tag is not a version: ${latest}`);
  const action = compareVersions(cur, lat) > 0 ? "release" : "skip";
  return { version: cur.join("."), latest: lat.join("."), action };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const latestIdx = args.indexOf("--latest");
  const latest = latestIdx >= 0 ? args[latestIdx + 1] : "none";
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
