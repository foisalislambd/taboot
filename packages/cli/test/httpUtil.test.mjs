import assert from "node:assert/strict";
import test from "node:test";
import { cacheControlFor, contentTypeFor, parseRange, resolveInside } from "../dist/httpUtil.js";

test("contentTypeFor covers the app's file kinds", () => {
  assert.equal(contentTypeFor("index.html"), "text/html; charset=utf-8");
  assert.equal(contentTypeFor("unkernel.wasm"), "application/wasm");
  assert.equal(contentTypeFor("alpine.erofs"), "application/octet-stream");
  assert.equal(contentTypeFor("app.JS"), "text/javascript; charset=utf-8");
  assert.equal(contentTypeFor("noext"), "application/octet-stream");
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

test("cacheControlFor fingerprints assets, revalidates html", () => {
  assert.match(cacheControlFor("/assets/index-abc.js"), /immutable/);
  assert.equal(cacheControlFor("/index.html"), "no-cache");
  assert.match(cacheControlFor("/distros/alpine.erofs"), /max-age/);
});

test("resolveInside keeps requests inside the root", () => {
  assert.equal(resolveInside("/srv/app", "/index.html"), "/srv/app/index.html");
  assert.equal(resolveInside("/srv/app", "/../secret"), null);
  assert.equal(resolveInside("/srv/app", "/%2e%2e/secret"), null);
});
