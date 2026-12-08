import path from "node:path";

/** MIME types the Taboot app needs, by file extension. */
const MIME: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".erofs": "application/octet-stream",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".webmanifest": "application/manifest+json",
};

export function contentTypeFor(filePath: string): string {
  return MIME[path.extname(filePath).toLowerCase()] ?? "application/octet-stream";
}

export interface ByteRange {
  start: number;
  end: number; // inclusive
}

/**
 * Parse a single-range `Range: bytes=…` header against a file size.
 * Returns the range, "unsatisfiable" for a well-formed range that no
 * byte can satisfy, or null when the header is absent or INVALID —
 * per RFC 9110 an invalid range (start after end, a zero suffix, an
 * unknown unit) must be ignored, not answered with 416. Multi-range
 * requests are treated as invalid (full response) — the distro loader
 * issues single ranges. The unit is case-insensitive.
 */
export function parseRange(header: string | undefined, size: number): ByteRange | "unsatisfiable" | null {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match) return null;
  const [, first, last] = match;
  if (first === "" && last === "") return null;
  if (first === "") {
    const suffix = Number(last);
    if (suffix <= 0) return null; // invalid (e.g. bytes=-0): ignore
    if (size === 0) return "unsatisfiable";
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(first);
  if (start >= size) return "unsatisfiable";
  if (last === "") return { start, end: size - 1 };
  const end = Math.min(Number(last), size - 1);
  if (end < start) return null; // invalid range: ignore, serve the whole file
  return { start, end };
}

/** The headers that make the page cross-origin isolated. */
export const ISOLATION_HEADERS: Readonly<Record<string, string>> = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "same-origin",
};

/**
 * Cache policy, keyed on the file ACTUALLY SERVED (never the URL, which
 * can point at a directory whose index.html gets served in its place):
 * the HTML entry always revalidates; files whose names carry a build
 * fingerprint (`-<hash>.`) are immutable; the kernel/distro binaries
 * cache for a week; everything else revalidates.
 */
export function cacheControlFor(filePath: string): string {
  const base = path.basename(filePath);
  if (base === "index.html") return "no-cache";
  if (/-[A-Za-z0-9_-]{8,}\./.test(base)) return "public, max-age=31536000, immutable";
  const ext = path.extname(base).toLowerCase();
  if (ext === ".wasm" || ext === ".erofs") return "public, max-age=604800";
  return "no-cache";
}

/**
 * Decode a request path exactly once. Returns null for malformed
 * percent-encoding or embedded NUL bytes (the caller answers 400).
 */
export function decodePath(urlPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes("\0")) return null;
  return decoded;
}

/** True when `candidate` is `root` itself or lives underneath it. */
export function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative));
}

/** Resolve a request path inside the served root, or null if it escapes. */
export function resolveInside(root: string, urlPath: string): string | null {
  const decoded = decodePath(urlPath);
  if (decoded === null) return null;
  const joined = path.join(root, decoded);
  return isInside(root, joined) ? joined : null;
}
