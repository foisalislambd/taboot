import assert from "node:assert/strict";
import test from "node:test";
import { githubRepoPath } from "./github-api-path.mjs";

test("release paths interpolate the owner/name", () => {
  assert.equal(
    githubRepoPath("foisalislambd/taboot", "/releases/tags/distros-v1"),
    "/repos/foisalislambd/taboot/releases/tags/distros-v1",
  );
  assert.equal(githubRepoPath("foisalislambd/taboot", "/releases"), "/repos/foisalislambd/taboot/releases");
});

test("rejects slugs and suffixes that would retarget the request", () => {
  assert.throws(() => githubRepoPath("not a slug", "/releases"), /owner\/name/);
  assert.throws(() => githubRepoPath("owner/name/extra", "/releases"), /owner\/name/);
  assert.throws(() => githubRepoPath("foisalislambd/taboot", "/releases/../other"), /invalid GitHub API suffix/);
  assert.throws(() => githubRepoPath("foisalislambd/taboot", "releases"), /must start with/);
});
