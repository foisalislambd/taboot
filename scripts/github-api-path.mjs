/**
 * GitHub REST paths for scripts/fetch-distro.mjs.
 *
 * The release-creation request used to be a double-quoted string, so
 * `${repoSlug}` was sent literally and creating a release always 404'd.
 * Building the path here keeps that from coming back, and rejects a
 * TABOOT_REPO or tag that could retarget the request.
 */

/** `/repos/<owner>/<name><suffix>`, or throw. `suffix` starts with `/`. */
export function githubRepoPath(repoSlug, suffix) {
  if (typeof repoSlug !== "string" || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repoSlug)) {
    throw new Error(`TABOOT_REPO must look like owner/name, got ${JSON.stringify(repoSlug)}`);
  }
  if (typeof suffix !== "string" || !suffix.startsWith("/")) {
    throw new Error(`GitHub API suffix must start with /, got ${JSON.stringify(suffix)}`);
  }
  const segments = suffix.split("/").slice(1);
  const safe = segments.every((part) => part.length > 0 && part !== "." && part !== ".." && /^[A-Za-z0-9_.-]+$/.test(part));
  if (!safe) throw new Error(`invalid GitHub API suffix: ${JSON.stringify(suffix)}`);
  return `/repos/${repoSlug}${suffix}`;
}
