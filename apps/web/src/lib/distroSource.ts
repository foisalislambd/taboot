/**
 * Where the browser loads the guest image from.
 *
 * Same-origin is first: GitHub Pages (and COEP) can fetch it. GitHub
 * Release asset URLs are not usable in a browser — they 302 to
 * release-assets.githubusercontent.com with no Access-Control-Allow-Origin.
 * The npm CDN copy of Alpine does send CORS headers, but it ignores
 * Range, so the page buffers that small file and hands the kernel a
 * blob URL (blob fetches support Range). Debian is too big for that
 * and has no CDN package; it has to be served by this site.
 */

export type DistroId = "alpine" | "debian";

/** Kept in lockstep with packages/distro-alpine/package.json (see the unit test). */
export const DISTRO_ALPINE_CDN_VERSION = "0.2.1";

/**
 * SHA-256 of the guest images published with unkernel 0.3.0-261211-8c60aa6
 * (`distros.json`). Passed to the kernel so snapshot/restore matches the
 * image by content, not by URL or ETag.
 */
export const DISTRO_SHA256: Record<DistroId, string> = {
  alpine: "562fe5903b78ff621cb06ba89c16a07a62eb951fbbad3a2873975a09541c28bc",
  debian: "15c80aff5089bf6cbcd82964bcecafa1bea5086aa526170bcbd4974b947cdf78",
};

/** Below this, a 200 body is an error page, not a guest image. */
export const DISTRO_BUFFER_MIN_BYTES = 1_000_000;

/**
 * jsDelivr will not serve a file much past 20 MB, and buffering Debian
 * (~74 MB) in the tab is not a fallback. Anything larger must be a
 * real Range (206) response.
 */
export const DISTRO_BUFFER_MAX_BYTES = 20_000_000;

export interface DistroAttempt {
  url: string;
  detail: string;
}

export interface DistroCandidateInput {
  distro: DistroId;
  /** App base URL, with or without a trailing slash. */
  base: string;
  /** VITE_DISTRO_URL / VITE_DEBIAN_URL, if the build set one. */
  configured?: string;
  alpineCdnVersion?: string;
}

export function sameOriginDistroUrl(distro: DistroId, base: string): string {
  const normalized = base.endsWith("/") ? base : `${base}/`;
  const file = distro === "debian" ? "debian.erofs" : "alpine.erofs";
  return `${normalized}distros/${file}`;
}

/** True when a browser fetch of this URL cannot succeed (no CORS on the asset host). */
export function browserDistroBlocked(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  if (host === "release-assets.githubusercontent.com") return true;
  if (host === "github.com" || host === "www.github.com") {
    return /\/releases\/download\//.test(parsed.pathname);
  }
  return false;
}

export function distroCandidates(input: DistroCandidateInput): {
  candidates: string[];
  skipped: DistroAttempt[];
} {
  const same = sameOriginDistroUrl(input.distro, input.base);
  const candidates: string[] = [same];
  const skipped: DistroAttempt[] = [];
  const configured = input.configured?.trim();
  if (configured && configured !== same) {
    if (browserDistroBlocked(configured)) {
      skipped.push({
        url: configured,
        detail:
          "skipped: GitHub Release assets redirect without Access-Control-Allow-Origin, so the browser blocks them",
      });
    } else {
      candidates.push(configured);
    }
  }
  if (input.distro === "alpine") {
    const version = input.alpineCdnVersion ?? DISTRO_ALPINE_CDN_VERSION;
    const cdn = `https://cdn.jsdelivr.net/npm/@taboot/distro-alpine@${version}/alpine.erofs`;
    if (!candidates.includes(cdn)) candidates.push(cdn);
  }
  return { candidates, skipped };
}

/** What to do with a probe response. `buffer` is only safe for a small full body. */
export function distroProbePlan(status: number, contentLength: number | null): "range" | "buffer" | "reject" {
  if (status === 206) return "range";
  if (status !== 200) return "reject";
  if (contentLength == null) return "buffer";
  if (contentLength >= DISTRO_BUFFER_MIN_BYTES && contentLength <= DISTRO_BUFFER_MAX_BYTES) return "buffer";
  return "reject";
}

export function distroProbeRejectDetail(status: number, contentLength: number | null): string {
  if (status === 200 && contentLength != null && contentLength > DISTRO_BUFFER_MAX_BYTES) {
    return `HTTP 200 is ${contentLength} bytes and ignored Range; the guest needs 206 Partial Content, and this file is too large to buffer in the tab`;
  }
  if (status === 200 && contentLength != null && contentLength < DISTRO_BUFFER_MIN_BYTES) {
    return `HTTP 200 is ${contentLength} bytes, not a guest image`;
  }
  return `HTTP ${status}`;
}

export function formatDistroLoadError(distro: DistroId, attempts: readonly DistroAttempt[]): string {
  const name = distro === "debian" ? "Debian" : "Alpine";
  const tried = attempts.length
    ? `Tried:\n${attempts.map((attempt) => `- ${attempt.url} — ${attempt.detail}`).join("\n")}`
    : "No image URL was available.";
  const where =
    distro === "debian"
      ? "Debian is about 74 MB. It fits a GitHub Pages site (the published site must stay under 1 GB) when the deploy copies distros/debian.erofs next to the app. There is no npm CDN package for it. A self-hosted build needs `npm run fetch-distro -- --debian` before the web build."
      : "Alpine is about 4 MB. The page loads distros/alpine.erofs from this site. If that file is missing, it downloads the npm CDN copy and serves it to the kernel as a blob (the CDN does not honor Range requests).";
  return [
    `Could not load the ${name} guest image.`,
    where,
    "GitHub Release downloads are not used in the browser. They redirect to release-assets.githubusercontent.com, and that response does not send Access-Control-Allow-Origin, so the fetch fails before any byte arrives.",
    tried,
  ].join("\n\n");
}

/** Extra sentence when the kernel still reports a fetch/range failure after a URL was chosen. */
export function explainKernelDistroError(raw: string, imageUrl: string): string {
  if (!/failed to fetch|does not support range|access-control-allow-origin/i.test(raw)) return raw;
  const where = imageUrl ? ` (${imageUrl})` : "";
  return `${raw}\n\nThe guest image${where} could not be read with HTTP Range. Same-origin distros/*.erofs must answer 206 Partial Content. A GitHub Release asset URL cannot be fetched from this page: the redirect to release-assets.githubusercontent.com has no Access-Control-Allow-Origin.`;
}
