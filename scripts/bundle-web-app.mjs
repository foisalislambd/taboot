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
 * The bundle MUST be bootable, deterministically, no matter who packs
 * it: the app loads its guest image from `${base}distros/alpine.erofs`
 * unless the web build baked an absolute distro URL (VITE_DISTRO_URL —
 * the release and Pages builds do). The round-3 audit found the
 * published 0.1.0 CLI tarball had been packed from a tree whose web
 * dist carried no image and no baked URL, so the served app 404'd its
 * own distro and could never boot. This script now guarantees one of:
 *
 *   1. the web dist itself carries distros/alpine.erofs (dev tree
 *      after `npm run fetch-distro`) — kept as is;
 *   2. a bundled JS asset references an absolute https distro URL —
 *      the image is deliberately not bundled;
 *   3. the image is copied in from --distro (default:
 *      packages/distro-alpine/alpine.erofs, the release-fetched copy);
 *   4. otherwise the bundle FAILS LOUDLY instead of shipping an app
 *      that cannot boot.
 *
 * Usage: node scripts/bundle-web-app.mjs [--from <webDistDir>]
 *        [--to <outDir>] [--distro <alpine.erofs path>]
 *        (the flags exist so the logic is testable against fixtures;
 *        scripts/bundle-web-app.test.mjs covers all four cases)
 */
import { cp, mkdir, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function argValue(flag) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

const dist = path.resolve(argValue("--from") ?? path.join(repoRoot, "apps", "web", "dist"));
const target = path.resolve(argValue("--to") ?? path.join(repoRoot, "packages", "cli", "app"));
const distroSource = path.resolve(
  argValue("--distro") ?? path.join(repoRoot, "packages", "distro-alpine", "alpine.erofs"),
);
const MIN_IMAGE_BYTES = 1_000_000; // the real image is ~4 MB; a floor, not a target
const tmp = `${target}.tmp-${process.pid}`;

async function fileSize(file) {
  const info = await stat(file).catch(() => undefined);
  return info?.isFile() ? info.size : null;
}

/** True when any bundled JS asset references an absolute distro URL. */
async function referencesAbsoluteDistroUrl(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (await referencesAbsoluteDistroUrl(full)) return true;
    } else if (entry.name.endsWith(".js")) {
      const text = await readFile(full, "utf8");
      if (/https?:\/\/[^\s"')\\]+alpine\.erofs/.test(text)) return true;
    }
  }
  return false;
}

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
  // The distros placeholder must not ship: a stray 0-byte .gitkeep in
  // the published bundle is junk.
  await rm(path.join(tmp, "distros", ".gitkeep"), { force: true });

  const bundledImage = path.join(tmp, "distros", "alpine.erofs");
  const bundledSize = await fileSize(bundledImage);
  if (bundledSize !== null) {
    if (bundledSize < MIN_IMAGE_BYTES) {
      throw new Error(
        `the web build's distros/alpine.erofs is only ${bundledSize} bytes — that is not a real guest image. Re-fetch it: npm run fetch-distro`,
      );
    }
    console.log(`bundle-web-app: distro image bundled from the web build (${bundledSize} bytes)`);
  } else if (await referencesAbsoluteDistroUrl(tmp)) {
    console.log("bundle-web-app: the web build loads its distro image from an absolute URL; no image bundled");
  } else {
    const sourceSize = await fileSize(distroSource);
    if (sourceSize === null || sourceSize < MIN_IMAGE_BYTES) {
      throw new Error(
        "REFUSING to bundle an app that cannot boot: the web build carries no distros/alpine.erofs and references " +
          `no absolute distro URL, and no usable image was found at ${distroSource}. Fix one of: run ` +
          "`npm run fetch-distro` before building the web app, build the web app with VITE_DISTRO_URL set, or fetch " +
          "the release image first (`node scripts/fetch-distro.mjs --dir packages/distro-alpine`).",
      );
    }
    await mkdir(path.join(tmp, "distros"), { recursive: true });
    await cp(distroSource, bundledImage);
    // Carry the checksum manifest along when the source has one, so
    // the bundled image stays verifiable.
    const checksums = path.join(path.dirname(distroSource), "CHECKSUMS");
    if ((await fileSize(checksums)) !== null) {
      await cp(checksums, path.join(tmp, "distros", "CHECKSUMS"));
    }
    console.log(`bundle-web-app: distro image bundled from ${distroSource} (${sourceSize} bytes)`);
  }

  const copied = await stat(path.join(tmp, "index.html"));
  if (!copied.isFile()) throw new Error("copied index.html is not a file");
  await rm(target, { recursive: true, force: true });
  await rename(tmp, target);
} catch (error) {
  await rm(tmp, { recursive: true, force: true });
  throw error;
}
console.log(`bundle-web-app: copied ${dist} -> ${target}`);
