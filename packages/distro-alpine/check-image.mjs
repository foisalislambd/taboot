#!/usr/bin/env node
/**
 * Publish guard for @taboot/distro-alpine (runs as `prepack`, i.e. on
 * every `npm pack` and `npm publish`): this package IS its image. The
 * image is not in git — it is fetched at release time
 * (scripts/fetch-distro.mjs --dir packages/distro-alpine) — so without
 * this check, any other pack/publish path would silently ship a valid
 * but EMPTY package (package.json + README only) and every consumer
 * would 404 at runtime. Fail loudly instead.
 */
import { stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const image = path.join(path.dirname(fileURLToPath(import.meta.url)), "alpine.erofs");
const MIN_BYTES = 1_000_000; // the real image is ~4 MB; 1 MB is a floor, not a target
const info = await stat(image).catch(() => undefined);
if (!info?.isFile() || info.size < MIN_BYTES) {
  console.error(
    `distro-alpine: ${image} is ${info ? `only ${info.size} bytes` : "missing"} — refusing to pack an image-less package.\n` +
      "Fetch the image first: node scripts/fetch-distro.mjs --dir packages/distro-alpine (from the repo root).",
  );
  process.exit(1);
}
console.log(`distro-alpine: alpine.erofs present (${info.size} bytes)`);
