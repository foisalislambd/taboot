#!/usr/bin/env node
/**
 * Download the guest distro images for self-hosting, and (optionally)
 * prepare their GitHub Release.
 *
 *   node scripts/fetch-distro.mjs [--debian] [--dir apps/web/public/distros]
 *   node scripts/fetch-distro.mjs --upload [--tag distros-v1]
 *
 * Download: uses the unkernel package's own fetcher (the root dev
 * dependency), then VERIFIES every image against the SHA-256 and size
 * published in the upstream release's distros.json index for the
 * installed SDK version. A mismatch deletes the file and fails the
 * script (exit 1) — a checksum computed from the downloaded bytes
 * themselves would prove nothing. The verified digests are recorded in
 * CHECKSUMS (standard `sha256sum -c` format) in the target dir. The
 * images are .gitignored: they are large binaries that belong in
 * release assets / your static host, not in git.
 *
 * Upload: creates (or reuses) a GitHub Release with the given tag in
 * $TABOOT_REPO (default foisalislambd/taboot). Maintainers with a plain
 * GitHub token can skip this script's release step entirely and just
 * run the printed `gh release create/upload` commands (docs/HOSTING.md).
 * The vault-helper path below ($TABOOT_GH_API, defaulting to this
 * project's maintainer helper) speaks JSON to api.github.com only;
 * release *asset* uploads go to uploads.github.com with a binary body,
 * which it does not support — so after creating the release this script
 * prints the exact upload command and EXITS NON-ZERO: the assets are
 * NOT uploaded until that command has been run.
 */
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { createReadStream } from "node:fs";
import { copyFile, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { githubRepoPath } from "./github-api-path.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  if (i < 0) return fallback;
  if (args[i + 1] === undefined) throw new Error(`${name} requires a value`);
  return args[i + 1];
};
const withDebian = args.includes("--debian");
const doUpload = args.includes("--upload");
const tag = opt("--tag", "distros-v1");
const repoSlug = process.env.TABOOT_REPO ?? "foisalislambd/taboot";
const outDir = path.resolve(repoRoot, opt("--dir", "apps/web/public/distros"));

const { fetchDistro } = await import("unkernel/node");

async function sha256(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

/** The upstream index (name -> {file, size, sha256}) for the installed SDK version. */
async function loadDistroIndex() {
  const pkg = JSON.parse(await readFile(path.join(repoRoot, "node_modules/unkernel/package.json"), "utf8"));
  const url = `https://github.com/pithings/unkernel/releases/download/v${pkg.version}/distros.json`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not fetch the upstream distro index: ${url} -> HTTP ${response.status}`);
  const index = await response.json();
  return new Map(index.distros.map((d) => [d.name, d]));
}

await mkdir(outDir, { recursive: true });
const names = withDebian ? ["alpine", "debian"] : ["alpine"];
const index = await loadDistroIndex();
const checksums = [];
for (const name of names) {
  const entry = index.get(name);
  if (!entry) throw new Error(`Upstream distro index has no entry for "${name}"`);
  const cached = await fetchDistro(name);
  const dest = path.join(outDir, `${name}.erofs`);
  const tmp = `${dest}.tmp-${process.pid}`;
  await copyFile(cached, tmp);
  const { size } = await stat(tmp);
  const digest = await sha256(tmp);
  if (size === 0 || size !== entry.size || digest !== entry.sha256) {
    await rm(tmp, { force: true });
    throw new Error(
      `${name}: verification FAILED (size ${size} vs expected ${entry.size}; sha256 ${digest} vs expected ${entry.sha256}). ` +
        "The downloaded image was discarded.",
    );
  }
  await rename(tmp, dest);
  checksums.push(`${digest}  ${name}.erofs`);
  console.log(`${name}: ${dest} — ${size} bytes, sha256 ${digest} (verified against the upstream index)`);
}
await writeFile(path.join(outDir, "CHECKSUMS"), checksums.join("\n") + "\n");
console.log(`Wrote ${path.join(outDir, "CHECKSUMS")}`);

if (doUpload) {
  const api =
    process.env.TABOOT_GH_API ??
    path.join(homedir(), "workspace/custom-connectors/custom.github-wainscot/bin/api.py");
  const run = (method, apiPath, bodyFile) => {
    const argv = [api, method, apiPath, ...(bodyFile ? [bodyFile] : [])];
    const result = spawnSync("python3", argv, { encoding: "utf8" });
    const out = result.stdout ?? "";
    const statusLine = out.slice(0, out.indexOf("\n")).trim();
    const bodyText = out.slice(out.indexOf("\n") + 1);
    return { status: result.status, httpStatus: statusLine.replace(/^HTTP /, ""), bodyText };
  };
  const parseBody = (bodyText) => {
    try {
      return JSON.parse(bodyText);
    } catch {
      throw new Error(`GitHub helper returned an unparseable body: ${bodyText.slice(0, 200)}`);
    }
  };
  // 1) Does the release already exist? Only a real 404 means "not yet";
  //    any other failure (auth, network, rate limit) aborts loudly.
  let releaseId = null;
  const probe = run("GET", githubRepoPath(repoSlug, `/releases/tags/${tag}`));
  if (probe.httpStatus === "200") {
    const json = parseBody(probe.bodyText);
    if (typeof json.id !== "number") throw new Error("GitHub helper's release response has no numeric id");
    releaseId = json.id;
    console.log(`Release ${tag} already exists (id ${releaseId}).`);
  } else if (probe.httpStatus === "404") {
    console.log(`Release ${tag} does not exist yet; creating it.`);
  } else {
    throw new Error(`Could not check for release ${tag}: HTTP ${probe.httpStatus} — ${probe.bodyText.slice(0, 200)}`);
  }
  if (releaseId === null) {
    const bodyFile = path.join(tmpdir(), `taboot-release-${tag}-${process.pid}.json`);
    try {
      await writeFile(
        bodyFile,
        JSON.stringify({
          tag_name: tag,
          name: `Taboot distro images (${tag})`,
          body: "Guest distro images for self-hosting Taboot. Load them with VITE_DISTRO_URL / VITE_DEBIAN_URL (see docs/HOSTING.md). Verify downloads with `sha256sum -c CHECKSUMS`.",
          draft: false,
          prerelease: true,
        }),
      );
      const created = run("POST", githubRepoPath(repoSlug, "/releases"), bodyFile);
      if (created.httpStatus !== "201" && created.httpStatus !== "200") {
        throw new Error(`Release creation failed: HTTP ${created.httpStatus} — ${created.bodyText.slice(0, 200)}`);
      }
      const json = parseBody(created.bodyText);
      if (typeof json.id !== "number") throw new Error("GitHub helper's release response has no numeric id");
      releaseId = json.id;
      console.log(`Created release ${tag} (id ${releaseId}, prerelease so it never counts as the 'latest' version release).`);
    } finally {
      await rm(bodyFile, { force: true });
    }
  }
  const files = [...names.map((n) => path.join(outDir, `${n}.erofs`)), path.join(outDir, "CHECKSUMS")];
  console.error(`
ERROR: the release exists, but its assets were NOT uploaded.
The vault helper cannot upload binary assets (it is JSON-only for
api.github.com). Upload the images with your own GitHub token:

  gh release upload ${tag} ${files.map((f) => `'${f}'`).join(" ")} --repo ${repoSlug} --clobber

The CLI downloads from that release. Do not point the browser build at it:
GitHub Release assets send no Access-Control-Allow-Origin. GitHub Pages
copies the images into the site (see .github/workflows/pages.yml).
`);
  process.exit(2);
}
