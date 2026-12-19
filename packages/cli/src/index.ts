#!/usr/bin/env node
import { createReadStream, type Stats } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { DistroStore, defaultCacheDir } from "./distro.js";
import { RuntimeStore, defaultRuntimeCacheDir } from "./runtime.js";
import {
  ISOLATION_HEADERS,
  cacheControlFor,
  contentTypeFor,
  decodePath,
  isInside,
  parseRange,
  resolveInside,
} from "./httpUtil.js";

/**
 * `taboot` — serve the Taboot web app locally, correctly.
 *
 * Taboot needs a cross-origin isolated page (COOP/COEP) for the guest
 * kernel's shared-memory transports, and Range requests for the distro
 * image. A plain `npx serve` gets both wrong; this server gets them
 * right, with sensible caching, and falls back to index.html for app
 * routes.
 *
 * Usage:
 *   npx @taboot/cli [--port 4173] [--host 127.0.0.1] [--root <dir>]
 *                   [--distro <path-to-alpine.erofs>]
 *
 * The served root defaults to the web app bundled into this package
 * (the `app/` directory, filled at build/publish time from
 * apps/web/dist). In the monorepo it falls back to apps/web/dist.
 *
 * The bundle ships NO guest image (it is ~4 MB of every install) and
 * NO guest runtimes (Node, Next, Go and the framework packs were
 * ~300 MB of the 0.2.0 tarball). When the app asks for
 * /distros/<name>.erofs and the served root has no such file, the
 * image comes from --distro / TABOOT_DISTRO_PATH (offline), the
 * download cache (~/.cache/taboot/distros), or a one-time download —
 * see src/distro.ts. A missing /runtimes/<file> is fetched once from
 * the GitHub Pages site into ~/.cache/taboot/runtimes — see
 * src/runtime.ts.
 */

interface CliOptions {
  port: number;
  host: string;
  root: string | null;
  distro: string | null;
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = { port: 4173, host: "127.0.0.1", root: null, distro: null };
  const value = (i: number, flag: string): string => {
    const v = argv[i];
    if (v === undefined) throw new Error(`${flag} requires a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i] ?? "";
    let inlineValue: string | undefined;
    const eq = arg.indexOf("=");
    if (arg.startsWith("--") && eq > 2) {
      inlineValue = arg.slice(eq + 1);
      arg = arg.slice(0, eq);
    }
    if (arg === "--port") options.port = Number(inlineValue ?? value(++i, "--port"));
    else if (arg === "--host") options.host = inlineValue ?? value(++i, "--host");
    else if (arg === "--root") {
      if (options.root !== null) throw new Error("--root given more than once");
      options.root = inlineValue ?? value(++i, "--root");
    } else if (arg === "--distro") {
      if (options.distro !== null) throw new Error("--distro given more than once");
      options.distro = inlineValue ?? value(++i, "--distro");
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: taboot [--port 4173] [--host 127.0.0.1] [--root <dir>] [--distro <alpine.erofs>]\n" +
          "  --distro <path>  serve this local guest image (offline); or set TABOOT_DISTRO_PATH.\n" +
          "  Without it, the image is downloaded once into ~/.cache/taboot/distros and reused.\n" +
          "  Guest runtimes download once into ~/.cache/taboot/runtimes when the bundle does not ship them.",
      );
      process.exit(0);
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg} (try --help)`);
    } else {
      if (options.root !== null) throw new Error(`Unexpected extra argument: ${arg}`);
      options.root = arg;
    }
  }
  if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535) {
    throw new Error(`Invalid port: ${options.port}`);
  }
  return options;
}

async function defaultRoot(): Promise<string> {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, "../app"), // bundled into the published package
    path.resolve(here, "../../../apps/web/dist"), // monorepo checkout
  ];
  for (const candidate of candidates) {
    try {
      const info = await stat(path.join(candidate, "index.html"));
      if (info.isFile()) return candidate;
    } catch {
      // try the next candidate
    }
  }
  throw new Error(
    "No Taboot web app found. Build it first (npm run build) or pass --root <dir> pointing at a built app.",
  );
}

/** The root must be a directory containing the app entry, checked once at startup. */
async function validateRoot(root: string): Promise<string> {
  let info;
  try {
    info = await stat(root);
  } catch {
    throw new Error(`--root does not exist: ${root}`);
  }
  if (!info.isDirectory()) throw new Error(`--root is not a directory: ${root}`);
  const entry = await stat(path.join(root, "index.html")).catch(() => undefined);
  if (!entry?.isFile()) throw new Error(`--root contains no index.html: ${root}`);
  return realpath(root);
}

function sendText(res: ServerResponse, status: number, body: string, extra?: Record<string, string>): void {
  res.writeHead(status, {
    ...ISOLATION_HEADERS,
    "content-type": "text/plain; charset=utf-8",
    "content-length": String(Buffer.byteLength(body)),
    ...extra,
  });
  res.end(body);
}

async function serveFile(
  res: ServerResponse,
  req: IncomingMessage,
  filePath: string,
  info: Stats,
): Promise<void> {
  const size = info.size;
  // A STRONG etag (size + mtime + inode): strong comparison is what
  // If-Range requires, and a weak etag could never match it — with a
  // weak validator every If-Range would silently degrade to a 200.
  const etag = `"${size}-${Math.trunc(info.mtimeMs)}-${info.ino}"`;
  const lastModified = info.mtime.toUTCString();
  const headers: Record<string, string> = {
    ...ISOLATION_HEADERS,
    "content-type": contentTypeFor(filePath),
    "cache-control": cacheControlFor(filePath),
    "accept-ranges": "bytes",
    etag,
    "last-modified": lastModified,
  };

  // Conditional requests (RFC 9110 §13). If-None-Match uses WEAK
  // comparison and a comma-separated list, and takes precedence over
  // Range: a matching validator answers 304 even for a ranged request.
  const ifNoneMatch = req.headers["if-none-match"];
  if (ifNoneMatch) {
    const candidates = ifNoneMatch.split(",").map((value) => value.trim());
    const matched = candidates.some(
      (value) => value === "*" || value === etag || value === `W/${etag}`,
    );
    if (matched) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
  } else {
    // If-Modified-Since is only consulted when If-None-Match is absent.
    const ifModifiedSince = req.headers["if-modified-since"];
    if (ifModifiedSince) {
      const since = Date.parse(ifModifiedSince);
      if (!Number.isNaN(since) && Math.floor(info.mtimeMs / 1000) <= Math.floor(since / 1000)) {
        res.writeHead(304, headers);
        res.end();
        return;
      }
    }
  }

  // If-Range: a stale validator means the range no longer applies.
  // The comparison is STRONG: a weak (W/-prefixed) validator never
  // matches; a date value matches the Last-Modified date exactly.
  let rangeHeader = req.headers.range;
  const ifRange = req.headers["if-range"];
  if (rangeHeader && ifRange && ifRange !== etag && ifRange !== lastModified) {
    rangeHeader = undefined;
  }

  const range = parseRange(rangeHeader, size);
  if (range === "unsatisfiable") {
    res.writeHead(416, {
      ...ISOLATION_HEADERS,
      "content-range": `bytes */${size}`,
      "content-length": "0",
    });
    res.end();
    return;
  }
  if (range) {
    res.writeHead(206, {
      ...headers,
      "content-range": `bytes ${range.start}-${range.end}/${size}`,
      "content-length": String(range.end - range.start + 1),
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    await pipeline(createReadStream(filePath, { start: range.start, end: range.end }), res);
    return;
  }
  res.writeHead(200, { ...headers, "content-length": String(size) });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  // pipeline propagates stream errors and destroys the response on a
  // client disconnect; an unhandled 'error' event on a bare .pipe()
  // would take the whole server down with one bad request.
  await pipeline(createReadStream(filePath), res);
}

/** This package's own version (for the pinned npm-CDN distro fallback). */
async function ownVersion(): Promise<string | null> {
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const pkg = JSON.parse(await readFile(path.resolve(here, "../package.json"), "utf8")) as {
      version?: unknown;
    };
    return typeof pkg.version === "string" ? pkg.version : null;
  } catch {
    return null;
  }
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const root = await validateRoot(options.root ? path.resolve(options.root) : await defaultRoot());
  const distros = new DistroStore({
    explicitPath: options.distro
      ? path.resolve(options.distro)
      : process.env.TABOOT_DISTRO_PATH
        ? path.resolve(process.env.TABOOT_DISTRO_PATH)
        : undefined,
    cacheDir: defaultCacheDir(),
    baseUrl: process.env.TABOOT_DISTRO_URL || undefined,
    cliVersion: await ownVersion(),
    log: (message) => console.log(message),
  });
  await distros.validateExplicit();
  const runtimes = new RuntimeStore({
    cacheDir: defaultRuntimeCacheDir(),
    baseUrl: process.env.TABOOT_RUNTIME_URL || undefined,
    log: (message) => console.log(message),
  });

  const server = createServer((req, res) => {
    void (async () => {
      try {
        if (req.method !== "GET" && req.method !== "HEAD") {
          sendText(res, 405, "Method not allowed", { allow: "GET, HEAD" });
          return;
        }
        if (!req.url || req.url === "*") {
          sendText(res, 400, "Bad request");
          return;
        }
        const url = new URL(req.url, "http://localhost");
        const rawPath = url.pathname;
        const decodedPath = decodePath(rawPath);
        if (decodedPath === null) {
          sendText(res, 400, "Bad request");
          return;
        }
        let urlPath = rawPath;
        if (urlPath.endsWith("/")) urlPath += "index.html";
        const filePath = resolveInside(root, urlPath);
        if (filePath === null) {
          sendText(res, 403, "Forbidden");
          return;
        }
        try {
          let candidate = filePath;
          let info = await stat(candidate);
          if (info.isDirectory()) {
            if (!rawPath.endsWith("/")) {
              // Redirect so relative URLs inside the directory resolve right.
              res.writeHead(301, { ...ISOLATION_HEADERS, location: `${rawPath}/${url.search}` });
              res.end();
              return;
            }
            candidate = path.join(candidate, "index.html");
            info = await stat(candidate);
          }
          // Symlink containment: the lexical check is not enough — a
          // symlink inside the root can point outside it.
          const real = await realpath(candidate);
          if (!isInside(root, real)) {
            sendText(res, 403, "Forbidden");
            return;
          }
          // Stat the REAL path: the earlier stat described the link,
          // and its size/mtime would be served alongside the target's
          // bytes if the two ever disagree.
          await serveFile(res, req, real, await stat(real));
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
          // Guest images: the bundle ships none, so a /distros/*.erofs
          // the root does not contain comes from the distro store
          // (--distro, the cache, or a one-time download) instead of
          // a 404 that would leave the app unable to boot.
          const distroMatch = /^\/distros\/([a-z0-9][a-z0-9-]*\.erofs)$/.exec(decodedPath);
          if (distroMatch?.[1]) {
            try {
              const file = await distros.resolve(distroMatch[1]);
              await serveFile(res, req, file, await stat(file));
            } catch (distroError) {
              sendText(
                res,
                502,
                `Taboot could not obtain the guest image ${distroMatch[1]}.\n${
                  distroError instanceof Error ? distroError.message : String(distroError)
                }`,
              );
            }
            return;
          }
          // Guest runtimes: the published bundle ships none, so a
          // /runtimes/<file> the root does not contain is fetched once
          // from the Pages site (or TABOOT_RUNTIME_URL) and cached.
          const runtimeMatch = /^\/runtimes\/([a-z0-9][a-z0-9._-]*)$/.exec(decodedPath);
          if (runtimeMatch?.[1] && !runtimeMatch[1].includes("..")) {
            try {
              const file = await runtimes.resolve(runtimeMatch[1]);
              await serveFile(res, req, file, await stat(file));
            } catch (runtimeError) {
              sendText(
                res,
                502,
                `Taboot could not obtain the guest runtime ${runtimeMatch[1]}.\n${
                  runtimeError instanceof Error ? runtimeError.message : String(runtimeError)
                }`,
              );
            }
            return;
          }
          // SPA fallback only for navigation-like requests. All checks
          // run on the DECODED path: testing the raw (still-encoded)
          // path let /%61ssets/missing.js slip past the asset rule and
          // return index.html for a missing chunk. A missing path with
          // a file extension is never a navigation either.
          const accept = req.headers.accept ?? "";
          const assetPath =
            decodedPath.startsWith("/assets/") ||
            decodedPath.startsWith("/distros/") ||
            decodedPath.startsWith("/runtimes/");
          const lastSegment = decodedPath.slice(decodedPath.lastIndexOf("/") + 1);
          const looksLikeFile = lastSegment.includes(".");
          if (!assetPath && !looksLikeFile && accept.includes("text/html")) {
            const entry = await realpath(path.join(root, "index.html"));
            await serveFile(res, req, entry, await stat(entry));
          } else {
            sendText(res, 404, "Not found");
          }
        }
      } catch (error) {
        // A client that hangs up mid-download (routine for the 4 MB
        // distro image: tab closed, reload, range retry) is not a
        // server failure — log it as one line, not a stack trace.
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ERR_STREAM_PREMATURE_CLOSE" || code === "ECONNRESET" || code === "EPIPE") {
          console.log(`taboot: client disconnected during ${req.url ?? "request"}`);
        } else {
          console.error("taboot: request failed:", error);
        }
        if (!res.headersSent) sendText(res, 500, "Internal server error");
        else res.destroy();
      }
    })();
  });

  server.listen(options.port, options.host, () => {
    console.log(`Taboot is running at http://${options.host}:${options.port}/`);
    console.log(`Serving ${root} with cross-origin isolation headers.`);
    console.log(
      distros.explicitPath
        ? `Guest image: ${distros.explicitPath} (--distro)`
        : "Guest image: downloaded once into the cache on first use (or pass --distro <path> for offline use).",
    );
    console.log("Guest runtimes: served from the app when present, otherwise downloaded once into the cache.");
  });
}

try {
  await main();
} catch (error) {
  console.error(`taboot: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
