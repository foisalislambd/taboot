#!/usr/bin/env node
/**
 * Download the guest distro images for self-hosting, and (optionally)
 * publish them as GitHub Release assets.
 *
 *   node scripts/fetch-distro.mjs [--debian] [--dir apps/web/public/distros]
 *   node scripts/fetch-distro.mjs --upload [--tag distros-v1]
 *
 * Download: uses the unkernel package's own fetcher (the root dev
 * dependency), which verifies nothing itself, so this script records
 * the size and SHA-256 of every image in CHECKSUMS in the target dir.
 * The images are .gitignored: they are large binaries that belong in
 * release assets / your static host, not in git.
 *
 * Upload: creates (or reuses) a GitHub Release with the given tag in
 * foisalislambd/taboot through the vault helper
 * (~/workspace/custom-connectors/custom.github-wainscot/bin/api.py),
 * which is the only credentialed path allowed in this project. The
 * helper speaks JSON to api.github.com only; release *asset* uploads go
 * to uploads.github.com with a binary body, which the helper does not
 * support — so after creating the release this script prints the exact
 * upload command to run with your own GitHub token. The web app then
 * loads the image from
 *   https://github.com/<owner>/taboot/releases/download/<tag>/alpine.erofs
 * via VITE_DISTRO_URL (see docs/HOSTING.md).
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createReadStream } from "node:fs";
import { copyFile, mkdir, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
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

await mkdir(outDir, { recursive: true });
const names = withDebian ? ["alpine", "debian"] : ["alpine"];
const checksums = [];
for (const name of names) {
  const cached = await fetchDistro(name);
  const dest = path.join(outDir, `${name}.erofs`);
  await copyFile(cached, dest);
  const { size } = await stat(dest);
  const digest = await sha256(dest);
  checksums.push(`${digest}  ${name}.erofs  (${size} bytes)`);
  console.log(`${name}: ${dest} — ${size} bytes, sha256 ${digest}`);
}
await writeFile(path.join(outDir, "CHECKSUMS"), checksums.join("\n") + "\n");
console.log(`Wrote ${path.join(outDir, "CHECKSUMS")}`);

if (doUpload) {
  const api = path.join(homedir(), "workspace/custom-connectors/custom.github-wainscot/bin/api.py");
  const run = (method, apiPath) =>
    execFileSync("python3", [api, method, apiPath], { encoding: "utf8" });
  // 1) Does the release already exist?
  let releaseId = null;
  try {
    const out = run("GET", `/repos/${repoSlug}/releases/tags/${tag}`);
    const json = JSON.parse(out.slice(out.indexOf("\n") + 1));
    releaseId = json.id;
    console.log(`Release ${tag} already exists (id ${releaseId}).`);
  } catch {
    console.log(`Release ${tag} does not exist yet; creating it.`);
  }
  if (releaseId === null) {
    const bodyFile = path.join(outDir, ".release-body.json");
    await writeFile(
      bodyFile,
      JSON.stringify({
        tag_name: tag,
        name: `Taboot distro images (${tag})`,
        body: "Guest distro images for self-hosting Taboot. Load them with VITE_DISTRO_URL / VITE_DEBIAN_URL (see docs/HOSTING.md). Checksums are in the CHECKSUMS asset.",
        draft: false,
        prerelease: false,
      }),
    );
    const out = execFileSync("python3", [api, "POST", "/repos/${repoSlug}/releases", bodyFile], {
      encoding: "utf8",
    });
    const json = JSON.parse(out.slice(out.indexOf("\n") + 1));
    releaseId = json.id;
    console.log(`Created release ${tag} (id ${releaseId}).`);
  }
  console.log(`
The vault helper cannot upload binary assets (it is JSON-only for
api.github.com). Upload the images with your own GitHub token:

  GH_TOKEN=<your token> gh release upload ${tag} \\
    ${names.map((n) => path.join(outDir, `${n}.erofs`)).join(" ")} \\
    ${path.join(outDir, "CHECKSUMS")} --repo ${repoSlug} --clobber

or with curl against the release's upload_url:
  https://uploads.github.com/repos/${repoSlug}/releases/${releaseId}/assets?name=alpine.erofs

Then set VITE_DISTRO_URL=https://github.com/${repoSlug}/releases/download/${tag}/alpine.erofs
in the web build (the GitHub Pages workflow already does this).
`);
}
