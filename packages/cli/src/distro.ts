import { createWriteStream } from "node:fs";
import { mkdir, rename, stat, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

/**
 * Where the guest distro images come from when the served app asks
 * for `/distros/<name>.erofs` and the served root does not contain the
 * file (the published CLI bundle deliberately ships no image — it was
 * ~4 MB of every install).
 *
 * Resolution order for a name (e.g. `alpine.erofs`):
 *   1. `--distro <path>` / TABOOT_DISTRO_PATH — alpine only; the
 *      offline path, validated at startup.
 *   2. The download cache (`~/.cache/taboot/distros/` by default):
 *      a previously downloaded image is served as is.
 *   3. A fresh download, streamed to a temp file, size-verified and
 *      atomically renamed into the cache. Sources, in order: the
 *      distros-v1 GitHub Release assets (or TABOOT_DISTRO_URL's base),
 *      then — Alpine only — the npm CDN copy published as
 *      `@taboot/distro-alpine`. Concurrent requests share one
 *      download; failures are not cached.
 */

/** Default base URL for image downloads (a base, without a file name). */
export const DISTRO_RELEASE_BASE =
  "https://github.com/foisalislambd/taboot/releases/download/distros-v1";

/** The real images are ~4 MB (Alpine) / ~78 MB (Debian); 1 MB is a floor. */
export const MIN_IMAGE_BYTES = 1_000_000;

/**
 * Ceiling for a downloaded image. Debian is ~78 MB; anything larger is
 * not a guest image we will cache (a hostile or broken URL must not
 * fill the disk).
 */
export const MAX_IMAGE_BYTES = 200 * 1024 * 1024;

/** Image file names the server and the cache will accept. No slashes, no `..`. */
const IMAGE_NAME = /^[a-z0-9][a-z0-9-]*\.erofs$/;

export function assertDistroName(name: string): void {
  if (!IMAGE_NAME.test(name)) {
    throw new Error(`refusing distro image name ${JSON.stringify(name)}`);
  }
}

/** The cache directory for downloaded images. */
export function defaultCacheDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.TABOOT_DISTRO_CACHE_DIR) return path.resolve(env.TABOOT_DISTRO_CACHE_DIR);
  const base = env.XDG_CACHE_HOME ? path.resolve(env.XDG_CACHE_HOME) : path.join(homedir(), ".cache");
  return path.join(base, "taboot", "distros");
}

/** Download sources for an image name, in the order they are tried. */
export function distroSources(
  name: string,
  opts: { baseUrl?: string; cliVersion: string | null },
): string[] {
  const base = (opts.baseUrl ?? DISTRO_RELEASE_BASE).replace(/\/+$/, "");
  const sources = [`${base}/${name}`];
  // The npm CDN copy exists for Alpine only (jsDelivr will not serve
  // files over ~20 MB; the Debian image stays on release assets).
  if (name === "alpine.erofs" && opts.cliVersion) {
    sources.push(`https://cdn.jsdelivr.net/npm/@taboot/distro-alpine@${opts.cliVersion}/alpine.erofs`);
  }
  return sources;
}

async function isUsableFile(file: string): Promise<boolean> {
  const info = await stat(file).catch(() => undefined);
  return !!info?.isFile() && info.size >= MIN_IMAGE_BYTES;
}

export interface DistroStoreOptions {
  /** Explicit local image for alpine.erofs (--distro / TABOOT_DISTRO_PATH). */
  explicitPath?: string;
  cacheDir: string;
  /** TABOOT_DISTRO_URL: replaces the default download base. */
  baseUrl?: string;
  /** This package's own version, for the pinned npm-CDN fallback. */
  cliVersion: string | null;
  /** Override for tests. Default {@link MAX_IMAGE_BYTES}. */
  maxBytes?: number;
  fetchImpl?: typeof fetch;
  log?: (message: string) => void;
}

export class DistroStore {
  private readonly inflight = new Map<string, Promise<string>>();

  constructor(private readonly opts: DistroStoreOptions) {}

  /** The explicit offline image, when one was configured. */
  get explicitPath(): string | undefined {
    return this.opts.explicitPath;
  }

  /** Fail fast at startup when an explicitly configured image is unusable. */
  async validateExplicit(): Promise<void> {
    if (!this.opts.explicitPath) return;
    if (!(await isUsableFile(this.opts.explicitPath))) {
      throw new Error(
        `--distro image is missing or implausibly small: ${this.opts.explicitPath} ` +
          "(expected a real .erofs guest image, ~4 MB for Alpine)",
      );
    }
  }

  /**
   * A local file to serve for `name` (`alpine.erofs`, `debian.erofs`).
   * Downloads and caches on first use. Throws with a user-actionable
   * message when no source can provide the image.
   */
  async resolve(name: string): Promise<string> {
    // Before any path join: `../` or an absolute name would write
    // outside the cache, and the same string is interpolated into URLs.
    assertDistroName(name);
    if (name === "alpine.erofs" && this.opts.explicitPath) return this.opts.explicitPath;
    const cached = path.join(this.opts.cacheDir, name);
    if (await isUsableFile(cached)) return cached;
    let pending = this.inflight.get(name);
    if (!pending) {
      pending = this.download(name, cached).finally(() => this.inflight.delete(name));
      this.inflight.set(name, pending);
    }
    return pending;
  }

  private async download(name: string, dest: string): Promise<string> {
    const fetchImpl = this.opts.fetchImpl ?? fetch;
    const sources = distroSources(name, this.opts);
    const failures: string[] = [];
    await mkdir(this.opts.cacheDir, { recursive: true });
    for (const url of sources) {
      const tmp = `${dest}.download-${process.pid}`;
      try {
        this.opts.log?.(`taboot: downloading the guest image ${name} from ${url}`);
        const response = await fetchImpl(url, { redirect: "follow" });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        if (!response.body) throw new Error("empty response body");
        const maxBytes = this.opts.maxBytes ?? MAX_IMAGE_BYTES;
        const declared = Number(response.headers.get("content-length"));
        if (Number.isFinite(declared) && declared > maxBytes) {
          throw new Error(`image is ${declared} bytes, over the ${maxBytes} byte limit`);
        }
        let received = 0;
        const limiter = new Transform({
          transform(chunk, _encoding, callback) {
            received += chunk.length;
            if (received > maxBytes) {
              callback(new Error(`download exceeded ${maxBytes} bytes`));
              return;
            }
            callback(null, chunk);
          },
        });
        await pipeline(Readable.fromWeb(response.body), limiter, createWriteStream(tmp));
        const info = await stat(tmp);
        if (Number.isFinite(declared) && declared > 0 && info.size !== declared) {
          throw new Error(`truncated download (${info.size} of ${declared} bytes)`);
        }
        if (info.size < MIN_IMAGE_BYTES) {
          throw new Error(`downloaded file is only ${info.size} bytes — not a guest image`);
        }
        await rename(tmp, dest);
        this.opts.log?.(`taboot: guest image cached at ${dest} (${info.size} bytes)`);
        return dest;
      } catch (error) {
        await unlink(tmp).catch(() => undefined);
        failures.push(`${url}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    throw new Error(
      `could not download ${name} (${failures.join("; ")}). ` +
        "Check your connection, or run offline with --distro <path> / TABOOT_DISTRO_PATH pointing at a local image.",
    );
  }
}
