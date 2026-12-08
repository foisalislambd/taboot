/**
 * Runtime configuration from Vite environment variables.
 *
 * VITE_DISTRO_URL / VITE_DEBIAN_URL: where the guest images live. A
 * relative path (self-hosted under /distros/) or a full URL — e.g. a
 * GitHub Release asset:
 *   https://github.com/foisalislambd/taboot/releases/download/distros-v1/alpine.erofs
 * The host must serve the file with CORS and HTTP Range support (GitHub
 * Release assets and Cloudflare both do); the SDK reads it lazily.
 */

export type DistroId = "alpine" | "debian";

// Normalized to always end with "/", and empty-string env vars count
// as unset (a `??` fallback would happily boot from an empty URL).
const base = (import.meta.env.BASE_URL || "/").replace(/\/?$/, "/");

export function distroUrl(distro: DistroId): string {
  if (distro === "debian") {
    return import.meta.env.VITE_DEBIAN_URL || `${base}distros/debian.erofs`;
  }
  return import.meta.env.VITE_DISTRO_URL || `${base}distros/alpine.erofs`;
}

/** The default Wisp endpoint for guest networking ("" = none configured). */
export function defaultWispUrl(): string {
  return import.meta.env.VITE_WISP_URL ?? "";
}

/** True when the coi-serviceworker build flag is on (GitHub Pages build). */
export const coiEnabled: boolean = import.meta.env.VITE_COI === "1";
