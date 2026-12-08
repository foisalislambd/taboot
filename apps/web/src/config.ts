/**
 * Runtime configuration from Vite environment variables.
 *
 * The guest image is resolved at boot by `resolveDistroUrl`: same-origin
 * `distros/<name>.erofs` first (what GitHub Pages deploys), then
 * `VITE_DISTRO_URL` / `VITE_DEBIAN_URL` when that URL is actually
 * fetchable from a browser. GitHub Release asset URLs are not — they
 * redirect without Access-Control-Allow-Origin. See `lib/distroSource.ts`.
 */

import { distroCandidates, type DistroId } from "./lib/distroSource";

export type { DistroId };

// Normalized to always end with "/", and empty-string env vars count
// as unset (a `??` fallback would happily boot from an empty URL).
const base = (import.meta.env.BASE_URL || "/").replace(/\/?$/, "/");

/** The same-origin image path. Boot uses `resolveDistroUrl`, which can fall past this. */
export function distroUrl(distro: DistroId): string {
  const configured = distro === "debian" ? import.meta.env.VITE_DEBIAN_URL : import.meta.env.VITE_DISTRO_URL;
  const [first] = distroCandidates({ distro, base, configured: configured || undefined }).candidates;
  if (!first) throw new Error(`No distro URL for ${distro}`);
  return first;
}

/** The default Wisp endpoint for guest networking ("" = none configured). */
export function defaultWispUrl(): string {
  return import.meta.env.VITE_WISP_URL ?? "";
}

/** True when the coi-serviceworker build flag is on (GitHub Pages build). */
export const coiEnabled: boolean = import.meta.env.VITE_COI === "1";
