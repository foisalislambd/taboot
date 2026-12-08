// Publish metadata the release workflow depends on.
//
// npm 11 rewrites a bin path of "./dist/index.js" to "dist/index.js" and
// warns that the script name "was invalid and removed". The bin is kept,
// but the warning is what a publish log looks like when the command was
// dropped. The canonical value is the one `npm pkg fix` writes: no
// leading "./".
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUBLISHED = [
  "packages/kernel/package.json",
  "packages/cli/package.json",
  "packages/mcp/package.json",
  "packages/distro-alpine/package.json",
  "services/wisp/package.json",
];

test("workspace versions match VERSION.md", async () => {
  const version = (await readFile(path.join(root, "VERSION.md"), "utf8")).match(/^\d+\.\d+\.\d+$/m)?.[0];
  assert.ok(version, "VERSION.md must contain an X.Y.Z line");
  const manifests = [
    "package.json",
    "apps/web/package.json",
    ...PUBLISHED,
  ];
  for (const rel of manifests) {
    const pkg = JSON.parse(await readFile(path.join(root, rel), "utf8"));
    assert.equal(pkg.version, version, rel);
    if (pkg.dependencies?.["@taboot/kernel"]) {
      assert.equal(pkg.dependencies["@taboot/kernel"], `^${version}`, `${rel} @taboot/kernel`);
    }
  }
});

test("published packages have the metadata npm and the release workflow need", async () => {
  for (const rel of PUBLISHED) {
    const pkg = JSON.parse(await readFile(path.join(root, rel), "utf8"));
    assert.equal(pkg.private, undefined, `${rel} must not be private`);
    assert.match(pkg.name, /^@taboot\//, rel);
    assert.match(pkg.version, /^\d+\.\d+\.\d+/, rel);
    assert.ok(pkg.license, `${rel} license`);
    assert.equal(pkg.repository?.url, "git+https://github.com/foisalislambd/taboot.git", rel);
    assert.equal(pkg.publishConfig?.access, "public", rel);
    assert.equal(pkg.publishConfig?.registry, "https://registry.npmjs.org/", rel);
    if (pkg.bin) {
      for (const [command, target] of Object.entries(pkg.bin)) {
        assert.equal(typeof target, "string", command);
        assert.doesNotMatch(target, /^\.\//, `${rel} bin ${command} must not start with ./ (${target})`);
        assert.doesNotMatch(target, /^\//, `${rel} bin ${command} must be relative`);
        assert.doesNotMatch(target, /\.\./, `${rel} bin ${command}`);
        assert.match(target, /^dist\/index\.js$/, `${rel} bin ${command}`);
      }
    }
  }
});

test("the release workflow publishes kernel before mcp and skips existing versions", async () => {
  const workflow = await readFile(path.join(root, ".github/workflows/release.yml"), "utf8");
  assert.match(workflow, /id-token:\s*write/);
  assert.match(workflow, /npm >= 11\.5\.1/);
  const kernel = workflow.indexOf("publish_npm packages/kernel");
  const mcp = workflow.indexOf("publish_npm packages/mcp");
  assert.ok(kernel > 0 && mcp > kernel, "kernel must be published before mcp");
  assert.match(workflow, /already on npm; skipping/);
  assert.match(workflow, /--provenance/);
});
