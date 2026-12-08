#!/usr/bin/env node
/**
 * Static server that mimics a GitHub Pages project site.
 *
 * The built app (vite `base` `/taboot/`) is served at
 * `http://127.0.0.1:<port>/taboot/`. Responses deliberately omit
 * COOP/COEP — Pages cannot set them; the app's service worker must.
 * Byte ranges are honored, because the guest image is read with
 * Range and Pages answers those with 206.
 *
 *   node scripts/serve-pages-layout.mjs --root apps/web/dist-pages --port 4174 --base /taboot
 */
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { pipeline } from "node:stream/promises";

const args = process.argv.slice(2);
function opt(name, fallback) {
  const index = args.indexOf(name);
  if (index < 0) return fallback;
  const value = args[index + 1];
  if (value === undefined) throw new Error(`${name} requires a value`);
  return value;
}

const port = Number(opt("--port", "4174"));
const root = path.resolve(opt("--root", "apps/web/dist-pages"));
let base = opt("--base", "/taboot");
if (!base.startsWith("/")) base = `/${base}`;
base = base.replace(/\/$/, "");
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error(`Invalid port: ${port}`);
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".erofs": "application/octet-stream",
  ".map": "application/json",
};

function contentType(file) {
  return MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream";
}

/** Single `bytes=` range. Invalid ranges are ignored (full 200), matching the CLI. */
function parseRange(header, size) {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match) return null;
  const first = match[1];
  const last = match[2];
  if (first === "" && last === "") return null;
  if (first === "") {
    const suffix = Number(last);
    if (suffix <= 0) return null;
    if (size === 0) return "unsatisfiable";
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(first);
  if (start >= size) return "unsatisfiable";
  if (last === "") return { start, end: size - 1 };
  const end = Math.min(Number(last), size - 1);
  if (end < start) return null;
  return { start, end };
}

function insideRoot(filePath) {
  const relative = path.relative(root, filePath);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

const server = createServer((req, res) => {
  void (async () => {
    try {
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { allow: "GET, HEAD", "content-type": "text/plain; charset=utf-8" });
        res.end("Method not allowed");
        return;
      }
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      let pathname;
      try {
        pathname = decodeURIComponent(url.pathname);
      } catch {
        res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
        res.end("Bad request");
        return;
      }
      if (pathname !== base && !pathname.startsWith(`${base}/`)) {
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        res.end("Not found");
        return;
      }
      let rel = pathname.slice(base.length);
      if (rel === "" || rel.endsWith("/")) rel += "index.html";
      const filePath = path.resolve(root, `.${rel}`);
      if (!insideRoot(filePath)) {
        res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
        res.end("Forbidden");
        return;
      }
      let info;
      try {
        info = await stat(filePath);
      } catch {
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        res.end("Not found");
        return;
      }
      if (!info.isFile()) {
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        res.end("Not found");
        return;
      }
      const size = info.size;
      const headers = {
        "content-type": contentType(filePath),
        "accept-ranges": "bytes",
        "cache-control": "no-cache",
      };
      const range = parseRange(req.headers.range, size);
      if (range === "unsatisfiable") {
        res.writeHead(416, { "content-range": `bytes */${size}`, "content-length": "0" });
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
      await pipeline(createReadStream(filePath), res);
    } catch (error) {
      const code = error && typeof error === "object" ? error.code : undefined;
      if (code === "ERR_STREAM_PREMATURE_CLOSE" || code === "ECONNRESET" || code === "EPIPE") return;
      console.error("serve-pages-layout:", error);
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
        res.end("Internal server error");
      } else {
        res.destroy();
      }
    }
  })();
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Pages-layout preview at http://127.0.0.1:${port}${base}/ (no COOP/COEP, Range enabled)`);
  console.log(`Serving ${root}`);
});
