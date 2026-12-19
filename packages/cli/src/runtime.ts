import { createWriteStream } from "node:fs";
import { mkdir, rename, stat, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

/**
 * Where guest runtimes come from when the served app asks for
 * `/runtimes/<file>` and the served root does not contain the file
 * (the published CLI bundle deliberately ships none — Node, Next, Go
 * and the framework packs made the 0.2.0 tarball 245 MB, which npm
 * refused with 413).
 *
 * Resolution order for a name (e.g. `node`, `next.tar.gz`):
 *   1. The download cache (`~/.cache/taboot/runtimes/` by default):
 *      a previously downloaded file is served as is.
 *   2. A fresh download from the GitHub Pages site (or
 *      TABOOT_RUNTIME_URL's base), streamed to a temp file,
 *      size-verified and atomically renamed into the cache.
 *      Concurrent requests share one download; failures are not cached.
 */

/** Default base URL for runtime downloads (a base, without a file name). */
export const RUNTIME_PAGES_BASE = "https://foisalislambd.github.io/taboot/runtimes";

/**
 * Floor for a cached runtime. NOTICE is ~2 KB; anything smaller is
 * not a runtime we will serve.
 */
export const MIN_RUNTIME_BYTES = 100;

/**
 * Ceiling for a downloaded runtime. Node is ~122 MB; anything larger
 * is not a runtime we will cache (a hostile or broken URL must not
 * fill the disk).
 */
export const MAX_RUNTIME_BYTES = 250 * 1024 * 1024;

/**
 * Runtime file names the server and the cache will accept. Same
 * charset the web app uses when it fetches `${BASE_URL}runtimes/<asset>`.
 * No slashes, no `..`.
 */
const RUNTIME_NAME = /^[a-z0-9][a-z0-9._-]*$/;

export function assertRuntimeName(name: string): void {
  if (!RUNTIME_NAME.test(name) || name.includes("..")) {
    throw new Error(`refusing runtime asset name ${JSON.stringify(name)}`);
  }
}

/** The cache directory for downloaded runtimes. */
export function defaultRuntimeCacheDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.TABOOT_RUNTIME_CACHE_DIR) return path.resolve(env.TABOOT_RUNTIME_CACHE_DIR);
  const base = env.XDG_CACHE_HOME ? path.resolve(env.XDG_CACHE_HOME) : path.join(homedir(), ".cache");
  return path.join(base, "taboot", "runtimes");
}

/** Download URL for a runtime file name. */
export function runtimeSource(name: string, baseUrl?: string): string {
  const base = (baseUrl ?? RUNTIME_PAGES_BASE).replace(/\/+$/, "");
  return `${base}/${name}`;
}

async function isUsableFile(file: string): Promise<boolean> {
  const info = await stat(file).catch(() => undefined);
  return !!info?.isFile() && info.size >= MIN_RUNTIME_BYTES;
}

export interface RuntimeStoreOptions {
  cacheDir: string;
  /** TABOOT_RUNTIME_URL: replaces the default download base. */
  baseUrl?: string;
  /** Override for tests. Default {@link MAX_RUNTIME_BYTES}. */
  maxBytes?: number;
  fetchImpl?: typeof fetch;
  log?: (message: string) => void;
}

export class RuntimeStore {
  private readonly inflight = new Map<string, Promise<string>>();

  constructor(private readonly opts: RuntimeStoreOptions) {}

  /**
   * A local file to serve for `name` (`node`, `vite.tar.gz`, …).
   * Downloads and caches on first use. Throws with a user-actionable
   * message when the Pages site cannot provide the file.
   */
  async resolve(name: string): Promise<string> {
    // Before any path join: `../` or an absolute name would write
    // outside the cache, and the same string is interpolated into URLs.
    assertRuntimeName(name);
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
    const url = runtimeSource(name, this.opts.baseUrl);
    await mkdir(this.opts.cacheDir, { recursive: true });
    const tmp = `${dest}.download-${process.pid}`;
    try {
      this.opts.log?.(`taboot: downloading the guest runtime ${name} from ${url}`);
      const response = await fetchImpl(url, { redirect: "follow" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      if (!response.body) throw new Error("empty response body");
      const maxBytes = this.opts.maxBytes ?? MAX_RUNTIME_BYTES;
      const declared = Number(response.headers.get("content-length"));
      // GitHub Pages gzips static files. fetch() inflates the body, so
      // Content-Length is the compressed size and must not be compared
      // with the bytes we write, nor treated as the unpacked ceiling.
      const encoded = Boolean(response.headers.get("content-encoding"));
      if (!encoded && Number.isFinite(declared) && declared > maxBytes) {
        throw new Error(`runtime is ${declared} bytes, over the ${maxBytes} byte limit`);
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
      if (!encoded && Number.isFinite(declared) && declared > 0 && info.size !== declared) {
        throw new Error(`truncated download (${info.size} of ${declared} bytes)`);
      }
      if (info.size < MIN_RUNTIME_BYTES) {
        throw new Error(`downloaded file is only ${info.size} bytes — not a guest runtime`);
      }
      await rename(tmp, dest);
      this.opts.log?.(`taboot: guest runtime cached at ${dest} (${info.size} bytes)`);
      return dest;
    } catch (error) {
      await unlink(tmp).catch(() => undefined);
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `could not download ${name} (${url}: ${detail}). ` +
          "Check your connection, or serve a build whose runtimes/ directory already contains the file.",
      );
    }
  }
}
