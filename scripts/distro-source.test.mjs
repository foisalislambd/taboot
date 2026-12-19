import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  DISTRO_ALPINE_CDN_VERSION,
  DISTRO_SHA256,
  browserDistroBlocked,
  distroCandidates,
  distroProbePlan,
  distroProbeRejectDetail,
  explainKernelDistroError,
  formatDistroLoadError,
  sameOriginDistroUrl,
} from "../apps/web/src/lib/distroSource.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("Alpine CDN pin matches the published distro package", async () => {
  const pkg = JSON.parse(await readFile(path.join(root, "packages/distro-alpine/package.json"), "utf8"));
  assert.equal(DISTRO_ALPINE_CDN_VERSION, pkg.version);
});

test("distro sha256 stamps match unkernel 0.3.0-261211-8c60aa6", () => {
  assert.equal(DISTRO_SHA256.alpine, "562fe5903b78ff621cb06ba89c16a07a62eb951fbbad3a2873975a09541c28bc");
  assert.equal(DISTRO_SHA256.debian, "15c80aff5089bf6cbcd82964bcecafa1bea5086aa526170bcbd4974b947cdf78");
});

test("same-origin path follows the Pages base", () => {
  assert.equal(sameOriginDistroUrl("alpine", "/taboot/"), "/taboot/distros/alpine.erofs");
  assert.equal(sameOriginDistroUrl("debian", "/taboot"), "/taboot/distros/debian.erofs");
  assert.equal(sameOriginDistroUrl("alpine", "/"), "/distros/alpine.erofs");
});

test("candidates prefer same-origin, skip GitHub Release URLs, and fall back to the Alpine CDN", () => {
  const release = "https://github.com/foisalislambd/taboot/releases/download/distros-v1/alpine.erofs";
  const { candidates, skipped } = distroCandidates({
    distro: "alpine",
    base: "/taboot/",
    configured: release,
  });
  assert.deepEqual(candidates, [
    "/taboot/distros/alpine.erofs",
    `https://cdn.jsdelivr.net/npm/@taboot/distro-alpine@${DISTRO_ALPINE_CDN_VERSION}/alpine.erofs`,
  ]);
  assert.equal(skipped.length, 1);
  assert.equal(skipped[0].url, release);
  assert.match(skipped[0].detail, /Access-Control-Allow-Origin/);
});

test("a configured CORS host is kept, and Debian has no CDN candidate", () => {
  const mirror = "https://cdn.example.com/debian.erofs";
  const { candidates, skipped } = distroCandidates({
    distro: "debian",
    base: "/taboot/",
    configured: mirror,
  });
  assert.deepEqual(candidates, ["/taboot/distros/debian.erofs", mirror]);
  assert.deepEqual(skipped, []);
});

test("release-asset hosts are blocked and relative paths are not", () => {
  assert.equal(
    browserDistroBlocked("https://release-assets.githubusercontent.com/github-production-release-asset/x"),
    true,
  );
  assert.equal(browserDistroBlocked("https://www.github.com/foisalislambd/taboot/releases/download/distros-v1/alpine.erofs"), true);
  assert.equal(browserDistroBlocked("https://cdn.jsdelivr.net/npm/@taboot/distro-alpine@0.2.0/alpine.erofs"), false);
  assert.equal(browserDistroBlocked("/taboot/distros/alpine.erofs"), false);
});

test("Range 206 is used directly; a small 200 may be buffered; a large 200 is refused", () => {
  assert.equal(distroProbePlan(206, 1), "range");
  assert.equal(distroProbePlan(200, 4_046_848), "buffer");
  assert.equal(distroProbePlan(200, null), "buffer");
  assert.equal(distroProbePlan(200, 77_791_232), "reject");
  assert.equal(distroProbePlan(404, 200), "reject");
  assert.match(distroProbeRejectDetail(200, 77_791_232), /too large to buffer/);
  assert.match(distroProbeRejectDetail(404, null), /HTTP 404/);
});

test("load errors name the CORS failure and the URLs that were tried", () => {
  const message = formatDistroLoadError("alpine", [
    { url: "/taboot/distros/alpine.erofs", detail: "HTTP 404" },
  ]);
  assert.match(message, /Could not load the Alpine guest image/);
  assert.match(message, /Access-Control-Allow-Origin/);
  assert.match(message, /\/taboot\/distros\/alpine\.erofs — HTTP 404/);
  const kernel = explainKernelDistroError("distro: Failed to fetch", "/taboot/distros/alpine.erofs");
  assert.match(kernel, /Failed to fetch/);
  assert.match(kernel, /206 Partial Content/);
  assert.equal(explainKernelDistroError("out of memory", "/x"), "out of memory");
});
