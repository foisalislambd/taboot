#!/usr/bin/env node
/**
 * Copy the built web app (apps/web/dist) into packages/cli/app so the
 * published @taboot/cli tarball contains a runnable Taboot.
 * Run by packages/cli's build script; the copy is gitignored.
 */
import { cp, rm, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(repoRoot, "apps/web/dist");
const target = path.join(repoRoot, "packages/cli/app");

try {
  await stat(path.join(dist, "index.html"));
} catch {
  console.error(`bundle-web-app: ${dist} does not exist — build @taboot/web first (npm run build).`);
  process.exit(1);
}
await rm(target, { recursive: true, force: true });
await cp(dist, target, { recursive: true });
console.log(`bundle-web-app: copied ${dist} -> ${target}`);
