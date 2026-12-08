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

const PACKS = {
  express: {
    express: "4.22.3",
    ejs: "3.1.10",
    "cookie-parser": "1.4.7",
    morgan: "1.10.1",
    debug: "4.4.3",
    "http-errors": "2.0.1",
  },
  vite: {
    vite: "8.4.2",
    "@vitejs/plugin-react": "6.3.1",
    "@vitejs/plugin-vue": "6.1.1",
    "@sveltejs/vite-plugin-svelte": "7.3.3",
    svelte: "5.60.2",
    vue: "3.5.47",
    react: "19.3.1",
    "react-dom": "19.3.1",
  },
  next: {
    next: "15.5.29",
    react: "19.1.0",
    "react-dom": "19.1.0",
    tailwindcss: "4.3.5",
    "@tailwindcss/postcss": "4.3.5",
    postcss: "8.5.34",
    // next.config.ts is loaded by the dev server. Without typescript in
    // node_modules, Next tries to npm-install it and the guest has no network.
    typescript: "5.8.3",
    "@types/react": "19.1.0",
    "@types/react-dom": "19.1.0",
    "@types/node": "22.15.21",
  },
};

const STAMP = [
  "node-v22.22.0-linux-arm64-musl",
  "go1.23.4.linux-arm64",
  "libgcc-15.2.0-r9",
  ...Object.entries(PACKS).map(([name, deps]) => `${name}@${JSON.stringify(deps)}`),
].join("\n");

const NPM_TARGET = ["--cpu=arm64", "--os=linux", "--libc=musl"];

function sh(cmd, args, opts = {}) {
  execFileSync(cmd, args, { stdio: "inherit", ...opts });
}

function download(url, dest) {
  console.log(`fetch-runtimes: GET ${url}`);
  sh("curl", ["-fsSL", "--retry", "3", "-o", dest, url]);
}

function fileReady(name, min = 1000) {
  const file = path.join(outDir, name);
  return existsSync(file) && statSync(file).size > min;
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
  mkdirSync(outDir, { recursive: true });
  const stampPath = path.join(outDir, ".fetch-stamp");
  if (existsSync(stampPath) && readFileSync(stampPath, "utf8") === STAMP && ["node", "go.tar.gz", "express.tar.gz", "vite.tar.gz", "next.tar.gz", "libgcc_s.so.1"].every((name) => fileReady(name))) {
    console.log("fetch-runtimes: already present");
    return;
  }

  const work = path.join(tmpdir(), "taboot-fetch-runtimes");
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });

  if (!fileReady("node")) {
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
  } else {
    console.log("fetch-runtimes: node already present");
  }

  if (!fileReady("libgcc_s.so.1", 100)) {
    const libgccApk = path.join(work, "libgcc.apk");
    download(LIBGCC_URL, libgccApk);
    sh("tar", ["-C", work, "-xzf", libgccApk]);
    const libgcc = path.join(work, "usr", "lib", "libgcc_s.so.1");
    if (!existsSync(libgcc)) throw new Error("libgcc apk did not contain usr/lib/libgcc_s.so.1");
    sh("cp", ["-f", libgcc, path.join(outDir, "libgcc_s.so.1")]);
    console.log(`fetch-runtimes: libgcc_s.so.1 ${(statSync(path.join(outDir, "libgcc_s.so.1")).size / 1024).toFixed(0)} KB`);
  }

  if (!fileReady("go.tar.gz")) {
    download(GO_URL, path.join(outDir, "go.tar.gz"));
    console.log(`fetch-runtimes: go.tar.gz ${(statSync(path.join(outDir, "go.tar.gz")).size / (1024 * 1024)).toFixed(1)} MB`);
  }

  for (const [name, deps] of Object.entries(PACKS)) installPack(name, deps);

  // Vite 8 transforms with rolldown, not esbuild. The musl addon must be
  // in the pack and must only need libc (plus libgcc for lightningcss).
  const checkDir = path.join(work, "vite-check");
  mkdirSync(checkDir, { recursive: true });
  const binding = "node_modules/@rolldown/binding-linux-arm64-musl/rolldown-binding.linux-arm64-musl.node";
  sh("tar", ["-C", checkDir, "-xzf", path.join(outDir, "vite.tar.gz"), binding]);
  const bin = path.join(checkDir, binding);
  if (!existsSync(bin)) throw new Error("vite pack is missing the musl rolldown binding");
  const kind = execFileSync("file", [bin], { encoding: "utf8" });
  console.log(`fetch-runtimes: rolldown ${kind.trim()}`);
  if (!/ARM aarch64/.test(kind)) throw new Error("rolldown binding is not aarch64: " + kind.trim());
  const needed = execFileSync("readelf", ["-d", bin], { encoding: "utf8" });
  if (!/Shared library: \[libc\.so\]/.test(needed) || /libstdc\+\+/.test(needed)) {
    throw new Error("rolldown binding needs libraries the guest does not have:\n" + needed);
  }

  writeFileSync(path.join(outDir, ".fetch-stamp"), STAMP);
  rmSync(work, { recursive: true, force: true });
  console.log("fetch-runtimes: done");
}

main();
