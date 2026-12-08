#!/usr/bin/env node
/**
 * Copy the built web app (apps/web/dist) into packages/cli/app so the
 * published @taboot/cli tarball contains a runnable Taboot.
 * Run by packages/cli's build script; the copy is gitignored.
 *
 * The copy is atomic (build into a temp sibling, then rename over the
 * target) and dereferences symlinks, so the published bundle is a plain
 * file tree the CLI server can serve without symlink surprises.
 */
import { cp, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(repoRoot, "apps/web/dist");
const target = path.join(repoRoot, "packages/cli/app");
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
  // The distros placeholder must not ship: a stray 0-byte .gitkeep in
  // the published bundle is junk. (The fetched image itself, when a
  // dev tree has one, IS bundled on purpose — see packages/cli/README.md
  // for the local-vs-release tarball difference.)
  await rm(path.join(tmp, "distros", ".gitkeep"), { force: true });
  const copied = await stat(path.join(tmp, "index.html"));
  if (!copied.isFile()) throw new Error("copied index.html is not a file");
  await rm(target, { recursive: true, force: true });
  await rename(tmp, target);
} catch (error) {
  await rm(tmp, { recursive: true, force: true });
  throw error;
}
console.log(`bundle-web-app: copied ${dist} -> ${target}`);
