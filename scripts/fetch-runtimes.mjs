#!/usr/bin/env node
/**
 * Download the guest runtimes the web demo lazy-loads.
 *
 * These files are same-origin static assets (apps/web/public/runtimes).
 * They are not committed: GitHub Pages and CI run this before the web
 * build, and the browser fetches only the pack for the template you
 * open. Nothing here needs a paid server or a secret.
 *
 *   node scripts/fetch-runtimes.mjs
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "apps/web/public/runtimes");

const NODE_URL =
  "https://unofficial-builds.nodejs.org/download/release/v22.22.0/node-v22.22.0-linux-arm64-musl.tar.xz";
const GO_URL = "https://go.dev/dl/go1.23.4.linux-arm64.tar.gz";

const LIBGCC_URL =
  "https://dl-cdn.alpinelinux.org/alpine/latest-stable/main/aarch64/libgcc-15.2.0-r9.apk";

const STAMP = [
  "node-v22.22.0-linux-arm64-musl",
  "go1.23.4.linux-arm64",
  "libgcc-15.2.0-r9",
  "express@5.3.0",
  "vite@6.4.6",
  "react@19.1.0",
  "next@15.5.29",
].join("\n");

const NPM_TARGET = ["--cpu=arm64", "--os=linux", "--libc=musl"];

function sh(cmd, args, opts = {}) {
  execFileSync(cmd, args, { stdio: "inherit", ...opts });
}

function download(url, dest) {
  console.log(`fetch-runtimes: GET ${url}`);
  sh("curl", ["-fsSL", "--retry", "3", "-o", dest, url]);
}

function stampOk(files) {
  const stampPath = path.join(outDir, ".fetch-stamp");
  if (!existsSync(stampPath)) return false;
  if (readFileSync(stampPath, "utf8") !== STAMP) return false;
  return files.every((name) => {
    const file = path.join(outDir, name);
    return existsSync(file) && statSync(file).size > 1000;
  });
}

function installPack(name, dependencies) {
  const dir = path.join(tmpdir(), `taboot-pack-${name}-${createHash("sha1").update(STAMP).digest("hex").slice(0, 8)}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: `taboot-${name}`, private: true, dependencies }, null, 2),
  );
  console.log(`fetch-runtimes: npm install ${name} for linux/arm64/musl`);
  sh("npm", ["install", "--ignore-scripts", ...NPM_TARGET, "--no-audit", "--no-fund"], { cwd: dir });
  const tar = path.join(outDir, `${name}.tar.gz`);
  sh("tar", ["-C", dir, "-czf", tar, "node_modules"]);
  const mb = (statSync(tar).size / (1024 * 1024)).toFixed(1);
  console.log(`fetch-runtimes: ${name}.tar.gz ${mb} MB`);
  rmSync(dir, { recursive: true, force: true });
}

function main() {
  const outputs = ["node", "go.tar.gz", "express.tar.gz", "vite.tar.gz", "next.tar.gz", "libgcc_s.so.1"];
  mkdirSync(outDir, { recursive: true });
  if (stampOk(outputs)) {
    console.log("fetch-runtimes: already present");
    return;
  }

  const work = path.join(tmpdir(), "taboot-fetch-runtimes");
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });

  const nodeTar = path.join(work, "node.tar.xz");
  download(NODE_URL, nodeTar);
  sh("tar", ["-C", work, "-xJf", nodeTar]);
  const nodeBin = path.join(work, "node-v22.22.0-linux-arm64-musl", "bin", "node");
  if (!existsSync(nodeBin)) throw new Error(`node binary missing in ${nodeTar}`);
  const nodeOut = path.join(outDir, "node");
  sh("cp", ["-f", nodeBin, nodeOut]);
  sh("chmod", ["755", nodeOut]);
  try {
    sh("aarch64-linux-gnu-strip", ["-s", nodeOut]);
  } catch {
    console.log("fetch-runtimes: strip skipped (binutils-aarch64 not installed)");
  }
  console.log(`fetch-runtimes: node ${(statSync(nodeOut).size / (1024 * 1024)).toFixed(1)} MB`);

  const libgccApk = path.join(work, "libgcc.apk");
  download(LIBGCC_URL, libgccApk);
  sh("tar", ["-C", work, "-xzf", libgccApk]);
  const libgcc = path.join(work, "usr", "lib", "libgcc_s.so.1");
  if (!existsSync(libgcc)) throw new Error("libgcc apk did not contain usr/lib/libgcc_s.so.1");
  sh("cp", ["-f", libgcc, path.join(outDir, "libgcc_s.so.1")]);
  console.log(`fetch-runtimes: libgcc_s.so.1 ${(statSync(path.join(outDir, "libgcc_s.so.1")).size / 1024).toFixed(0)} KB`);

  download(GO_URL, path.join(outDir, "go.tar.gz"));
  console.log(`fetch-runtimes: go.tar.gz ${(statSync(path.join(outDir, "go.tar.gz")).size / (1024 * 1024)).toFixed(1)} MB`);

  installPack("express", { express: "5.3.0" });
  installPack("vite", {
    vite: "6.4.6",
    "@vitejs/plugin-react": "4.7.0",
    "@vitejs/plugin-vue": "5.2.4",
    "@sveltejs/vite-plugin-svelte": "5.1.0",
    svelte: "5.33.0",
    vue: "3.5.25",
    react: "19.1.0",
    "react-dom": "19.1.0",
  });
  installPack("next", {
    next: "15.5.29",
    react: "19.1.0",
    "react-dom": "19.1.0",
  });

  const esbuild = path.join(outDir, "vite.tar.gz");
  // The vite pack must contain an esbuild that Alpine's musl can run.
  // Confirm after install by unpacking the binary header check below.
  const checkDir = path.join(work, "vite-check");
  mkdirSync(checkDir);
  sh("tar", ["-C", checkDir, "-xzf", esbuild, "node_modules/@esbuild/linux-arm64/bin/esbuild"]);
  const esbin = path.join(checkDir, "node_modules/@esbuild/linux-arm64/bin/esbuild");
  if (!existsSync(esbin)) {
    throw new Error("vite pack is missing @esbuild/linux-arm64; the guest cannot transform files");
  }
  const kind = execFileSync("file", [esbin], { encoding: "utf8" });
  console.log(`fetch-runtimes: esbuild ${kind.trim()}`);
  if (!/statically linked/.test(kind)) {
    throw new Error(
      "esbuild for linux-arm64 is not a static binary, so it will not run in the musl guest. " +
        kind.trim(),
    );
  }

  writeFileSync(path.join(outDir, ".fetch-stamp"), STAMP);
  rmSync(work, { recursive: true, force: true });
  console.log("fetch-runtimes: done");
}

main();
