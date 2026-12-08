#!/usr/bin/env node
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ISOLATION_HEADERS, cacheControlFor, contentTypeFor, parseRange, resolveInside } from "./httpUtil.js";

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
 *
 * The served root defaults to the web app bundled into this package
 * (the `app/` directory, filled at build/publish time from
 * apps/web/dist). In the monorepo it falls back to apps/web/dist.
 */

interface CliOptions {
  port: number;
  host: string;
  root: string | null;
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = { port: 4173, host: "127.0.0.1", root: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--port") options.port = Number(argv[++i]);
    else if (arg === "--host") options.host = argv[++i] ?? options.host;
    else if (arg === "--root") options.root = argv[++i] ?? null;
    else if (arg === "--help" || arg === "-h") {
      console.log("Usage: taboot [--port 4173] [--host 127.0.0.1] [--root <dir>]");
      process.exit(0);
    } else if (arg !== undefined && !arg.startsWith("-")) {
      options.root = arg;
    }
  }
  if (!Number.isInteger(options.port) || options.port < 0 || options.port > 65535) {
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

async function serveFile(res: ServerResponse, req: IncomingMessage, filePath: string, urlPath: string): Promise<void> {
  const info = await stat(filePath);
  const size = info.size;
  const headers: Record<string, string> = {
    ...ISOLATION_HEADERS,
    "content-type": contentTypeFor(filePath),
    "cache-control": cacheControlFor(urlPath),
    "accept-ranges": "bytes",
  };
  const range = parseRange(req.headers.range, size);
  if (range === "unsatisfiable") {
    res.writeHead(416, { ...headers, "content-range": `bytes */${size}` });
    res.end();
    return;
  }
  if (range) {
    res.writeHead(206, {
      ...headers,
      "content-range": `bytes ${range.start}-${range.end}/${size}`,
      "content-length": String(range.end - range.start + 1),
    });
    if (req.method === "HEAD") { res.end(); return; }
    createReadStream(filePath, { start: range.start, end: range.end }).pipe(res);
    return;
  }
  res.writeHead(200, { ...headers, "content-length": String(size) });
  if (req.method === "HEAD") { res.end(); return; }
  createReadStream(filePath).pipe(res);
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const root = options.root ? path.resolve(options.root) : await defaultRoot();

  const server = createServer((req, res) => {
    void (async () => {
      try {
        const url = new URL(req.url ?? "/", "http://localhost");
        let urlPath = url.pathname;
        if (urlPath.endsWith("/")) urlPath += "index.html";
        let filePath = resolveInside(root, urlPath);
        if (filePath === null) {
          res.writeHead(403, ISOLATION_HEADERS);
          res.end("Forbidden");
          return;
        }
        try {
          const info = await stat(filePath);
          if (info.isDirectory()) filePath = path.join(filePath, "index.html");
          await serveFile(res, req, filePath, urlPath);
        } catch {
          // SPA fallback: unknown non-file routes get the app entry.
          if (!path.extname(urlPath)) {
            await serveFile(res, req, path.join(root, "index.html"), "/index.html");
          } else {
            res.writeHead(404, ISOLATION_HEADERS);
            res.end("Not found");
          }
        }
      } catch (error) {
        res.writeHead(500, ISOLATION_HEADERS);
        res.end(error instanceof Error ? error.message : String(error));
      }
    })();
  });

  server.listen(options.port, options.host, () => {
    console.log(`Taboot is running at http://${options.host}:${options.port}/`);
    console.log(`Serving ${root} with cross-origin isolation headers.`);
  });
}

await main();
