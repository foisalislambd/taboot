import assert from "node:assert/strict";
import test from "node:test";
import { cacheControlFor, contentTypeFor, decodePath, isInside, parseRange, resolveInside } from "../dist/httpUtil.js";

test("contentTypeFor covers the app's file kinds", () => {
  assert.equal(contentTypeFor("index.html"), "text/html; charset=utf-8");
  assert.equal(contentTypeFor("unkernel.wasm"), "application/wasm");
  assert.equal(contentTypeFor("alpine.erofs"), "application/octet-stream");
  assert.equal(contentTypeFor("app.JS"), "text/javascript; charset=utf-8");
  assert.equal(contentTypeFor("noext"), "application/octet-stream");
  assert.equal(contentTypeFor("app.webmanifest"), "application/manifest+json");
  assert.equal(contentTypeFor("font.ttf"), "font/ttf");
  assert.equal(contentTypeFor("photo.AVIF"), "image/avif");
});

test("parseRange handles the forms the distro loader uses", () => {
  assert.deepEqual(parseRange("bytes=0-99", 1000), { start: 0, end: 99 });
  assert.deepEqual(parseRange("bytes=100-", 1000), { start: 100, end: 999 });
  assert.deepEqual(parseRange("bytes=-50", 1000), { start: 950, end: 999 });
  assert.deepEqual(parseRange("bytes=900-5000", 1000), { start: 900, end: 999 });
  assert.equal(parseRange("bytes=1000-", 1000), "unsatisfiable");
  assert.equal(parseRange(undefined, 1000), null);
  assert.equal(parseRange("items=0-1", 1000), null);
});

test("parseRange follows RFC 9110 for invalid and edge-case ranges", () => {
  // Invalid ranges are ignored (null -> full body), not 416.
  assert.equal(parseRange("bytes=5-3", 1000), null);
  assert.equal(parseRange("bytes=-0", 1000), null);
  assert.equal(parseRange("bytes=0-10,20-30", 1000), null);
  // The unit is case-insensitive.
  assert.deepEqual(parseRange("Bytes=0-9", 1000), { start: 0, end: 9 });
  // Zero-byte files satisfy nothing.
  assert.equal(parseRange("bytes=-5", 0), "unsatisfiable");
  assert.equal(parseRange("bytes=0-", 0), "unsatisfiable");
});

test("cacheControlFor keys on the served file, not the URL", () => {
  assert.match(cacheControlFor("/srv/app/assets/index-AbCd1234.js"), /immutable/);
  assert.equal(cacheControlFor("/srv/app/index.html"), "no-cache");
  // A directory index served from under /assets/ is still HTML: no-cache.
  assert.equal(cacheControlFor("/srv/app/assets/foo/index.html"), "no-cache");
  // Unhashed files under /assets/ are not pinned for a year.
  assert.equal(cacheControlFor("/srv/app/assets/plain.js"), "no-cache");
  assert.match(cacheControlFor("/srv/app/distros/alpine.erofs"), /max-age/);
  assert.match(cacheControlFor("/srv/app/assets/UNKERNEL.WASM"), /max-age/);
});

test("resolveInside keeps requests inside the root", () => {
  assert.equal(resolveInside("/srv/app", "/index.html"), "/srv/app/index.html");
  assert.equal(resolveInside("/srv/app", "/../secret"), null);
  assert.equal(resolveInside("/srv/app", "/%2e%2e/secret"), null);
  // A legitimate name beginning with ".." is not an escape.
  assert.equal(resolveInside("/srv/app", "/..foo/bar.txt"), "/srv/app/..foo/bar.txt");
  assert.equal(resolveInside("/srv/app", "/%00"), null);
});

test("decodePath rejects malformed encodings and NUL bytes", () => {
  assert.equal(decodePath("/a%20b"), "/a b");
  assert.equal(decodePath("/%"), null);
  assert.equal(decodePath("/%E0%A4%A"), null);
  assert.equal(decodePath("/%00"), null);
});

test("isInside handles the root itself and sibling prefixes", () => {
  assert.equal(isInside("/srv/app", "/srv/app"), true);
  assert.equal(isInside("/srv/app", "/srv/app/x"), true);
  assert.equal(isInside("/srv/app", "/srv/app2/x"), false);
  assert.equal(isInside("/srv/app", "/srv"), false);
});
