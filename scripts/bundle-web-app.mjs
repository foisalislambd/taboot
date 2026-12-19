#!/usr/bin/env node
/**
 * Copy the built web app (apps/web/dist) into packages/cli/app so the
 * published @taboot/cli tarball contains a runnable Taboot.
 * Run by packages/cli's build script; the copy is gitignored.
 *
 * The copy is atomic (build into a temp sibling, then rename over the
 * target) and dereferences symlinks, so the published bundle is a plain
 * file tree the CLI server can serve without symlink surprises.
 *
 * The bundle deliberately contains NO distro image: at ~4 MB it was a
 * third of the CLI tarball, and it is identical for every install.
 * The `distros/` directory is stripped from the copy; the `taboot`
 * server provides /distros/<name>.erofs itself at runtime — from
 * --distro / TABOOT_DISTRO_PATH, from its download cache, or from a
 * one-time download (see packages/cli/src/distro.ts). Serving the
 * bundle with a DIFFERENT static server therefore needs the image
 * hosted under distros/ by hand (docs/HOSTING.md, option 1).
 *
 * The same applies to `runtimes/`: Node, Next, Go and the framework
 * packs are ~300 MB together and made the 0.2.0 CLI tarball 245 MB,
 * which npm refused with 413. They are stripped from the copy; the
 * `taboot` server provides /runtimes/<file> from the served root when
 * present, otherwise from its download cache or a one-time fetch of
 * the GitHub Pages site (see packages/cli/src/runtime.ts). GitHub
 * Pages itself still serves /runtimes/* from the web build.
 *
 * History: 0.1.0 shipped a bundle whose image depended on who packed
 * it (present from a dev tree, absent from a clean one) and whose app
 * then 404'd its own image; 0.1.1 made the bundle deterministically
 * include it; the slimming in this version makes it deterministically
 * ABSENT instead, with the server owning image delivery.
 *
 * Usage: node scripts/bundle-web-app.mjs [--from <webDistDir>]
 *        [--to <outDir>]   (flags exist for fixture tests)
 */
import { cp, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function argValue(flag) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

const dist = path.resolve(argValue("--from") ?? path.join(repoRoot, "apps", "web", "dist"));
const target = path.resolve(argValue("--to") ?? path.join(repoRoot, "packages", "cli", "app"));
const tmp = `${target}.tmp-${process.pid}`;

const sourceEntry = await stat(path.join(dist, "index.html")).catch((error) => {
  console.error(`bundle-web-app: cannot read ${path.join(dist, "index.html")} (${error.code ?? error.message}) — build @taboot/web first (npm run build).`);
  process.exit(1);
});
if (!sourceEntry.isFile()) {
  console.error(`bundle-web-app: ${path.join(dist, "index.html")} is not a file.`);
  process.exit(1);
}

await rm(tmp, { recursive: true, force: true });
try {
  await cp(dist, tmp, { recursive: true, dereference: true });
  // No image ships in the bundle (see header): drop the whole distros
  // directory, including the .gitkeep placeholder and any image a dev
  // tree's web build carried.
  await rm(path.join(tmp, "distros"), { recursive: true, force: true });
  // No runtimes ship in the bundle either (see header): the published
  // CLI fetches them on demand. The Pages artifact is a separate web
  // build and still contains apps/web/dist/runtimes.
  await rm(path.join(tmp, "runtimes"), { recursive: true, force: true });
  const copied = await stat(path.join(tmp, "index.html"));
  if (!copied.isFile()) throw new Error("copied index.html is not a file");
  await rm(target, { recursive: true, force: true });
  await rename(tmp, target);
} catch (error) {
  await rm(tmp, { recursive: true, force: true });
  throw error;
}
console.log(
  `bundle-web-app: copied ${dist} -> ${target} (no distro image or runtimes; the taboot server provides them at runtime)`,
);
