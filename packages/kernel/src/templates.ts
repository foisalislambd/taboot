/**
 * One-click starter projects. Pure data: the same templates drive the web
 * UI and the tests, so what a template promises is what it contains.
 */

export interface TemplateServer {
  /** Shell command (run with `sh -lc` in the guest, cwd = the server root). */
  command: string;
  /** TCP port the server listens on inside the guest. */
  port: number;
}

/**
 * A small static aarch64 binary the page fetches from its own origin
 * (not the guest network) and places on PATH before Run. Used for
 * languages the Alpine image does not already contain.
 */
export interface TemplateRuntime {
  /** Executable name, installed at `/tmp/taboot-bin/<bin>`. */
  bin: string;
  /** File name under the site's `runtimes/` directory. */
  asset: string;
  /** Short name shown while the binary is fetched. */
  label: string;
}

/** A tar.gz the page fetches and the guest extracts on first Run. */
export interface TemplatePack {
  /** File name under the site's `runtimes/` directory (`name.tar.gz`). */
  asset: string;
  label: string;
  /** Absolute guest directory the archive is extracted into. */
  dest: string;
  /** Prepended to PATH when the pack ships executables. */
  path?: string;
  /** `ln -sfn from to` after extract. `to` is `/work/node_modules`. */
  link?: { from: string; to: string };
}

export type TemplateGroup = "language" | "web";

export interface ProjectTemplate {
  id: string;
  name: string;
  /** Two or three letters for the sample picker. */
  mark: string;
  group: TemplateGroup;
  description: string;
  /** Project files, keyed by path relative to the project root (`/work`). */
  files: Readonly<Record<string, string>>;
  /** The file opened (and run) by default. */
  mainFile: string;
  /**
   * How to serve this project for the preview pane, or null when the
   * project has no server (the web app then offers the static preview for
   * HTML projects, generated from the files themselves).
   */
  server: TemplateServer | null;
  /**
   * Shell command for Run. `{file}` is replaced with the quoted guest
   * path of {@link mainFile}. When omitted, Run uses the language's
   * default plan.
   */
  run?: string;
  /** Installed into the guest on first Run when the image lacks it. */
  runtime?: TemplateRuntime;
  /** Archives extracted into the guest before Run (Node modules, Go SDK). */
  packs?: readonly TemplatePack[];
}

export const TEMPLATES: readonly ProjectTemplate[] = [
  {
    id: "python",
    name: "Python",
    mark: "Py",
    group: "language",
    description:
      "Sieve of Eratosthenes. Run uses the bundled MicroPython (no network). A Wisp proxy can still apk add CPython later.",
    mainFile: "main.py",
    server: null,
    runtime: { bin: "python3", asset: "python3", label: "MicroPython" },
    files: {
      "main.py": `# Sieve of Eratosthenes on the guest.
# This build of MicroPython has no floating point, so the
# square-root bound is an integer loop.


def isqrt(n):
    x = 0
    while (x + 1) * (x + 1) <= n:
        x += 1
    return x


def primes(limit):
    sieve = [True] * (limit + 1)
    sieve[0] = sieve[1] = False
    for n in range(2, isqrt(limit) + 1):
        if sieve[n]:
            step = n
            m = n * n
            while m <= limit:
                sieve[m] = False
                m += step
    return [n for n in range(limit + 1) if sieve[n]]


def main():
    found = primes(50)
    print("python-ok")
    print(" ".join(str(n) for n in found))
    print("count", len(found))


main()
`,
      "README.md": `# Python sample

Press **Run**. The first run fetches a small MicroPython binary from
this site (about 200 KB) and executes \`main.py\` inside the guest.

It is MicroPython, not CPython: no floating point in this build.
With a Wisp proxy configured, the terminal can still
\`sudo apk add python3\` for CPython.
`,
    },
  },
  {
    id: "javascript",
    name: "JavaScript",
    mark: "JS",
    group: "language",
    description: "The same sieve in JavaScript, run by QuickJS inside the guest. For Node itself, use the Node.js template.",
    mainFile: "main.js",
    server: null,
    runtime: { bin: "qjs", asset: "qjs", label: "QuickJS" },
    run: "qjs {file}",
    files: {
      "main.js": `// Sieve of Eratosthenes, run by QuickJS in the guest.

function primes(limit) {
  const sieve = [];
  for (let i = 0; i <= limit; i++) sieve.push(true);
  sieve[0] = false;
  sieve[1] = false;
  for (let n = 2; n * n <= limit; n++) {
    if (!sieve[n]) continue;
    for (let m = n * n; m <= limit; m += n) sieve[m] = false;
  }
  const found = [];
  for (let n = 2; n <= limit; n++) if (sieve[n]) found.push(n);
  return found;
}

const found = primes(50);
console.log("js-ok");
console.log(found.join(" "));
console.log("count", found.length);
`,
      "README.md": `# JavaScript sample

Press **Run**. QuickJS (a small JavaScript engine) executes
\`main.js\` inside the guest. This is not Node.js: there is no
\`require\`, npm, or HTTP server. Node's aarch64 musl build is about
60 MB and its download server does not allow the page to fetch it.
`,
    },
  },
  {
    id: "lua",
    name: "Lua",
    mark: "Lua",
    group: "language",
    description: "Sieve of Eratosthenes in Lua 5.4, bundled as a static binary.",
    mainFile: "main.lua",
    server: null,
    runtime: { bin: "lua", asset: "lua", label: "Lua" },
    files: {
      "main.lua": `-- Sieve of Eratosthenes in Lua, inside the guest.

local function primes(limit)
  local sieve = {}
  for i = 0, limit do sieve[i] = true end
  sieve[0], sieve[1] = false, false
  for n = 2, limit do
    if n * n > limit then break end
    if sieve[n] then
      for m = n * n, limit, n do sieve[m] = false end
    end
  end
  local found = {}
  for n = 2, limit do
    if sieve[n] then found[#found + 1] = tostring(n) end
  end
  return found
end

local found = primes(50)
print("lua-ok")
print(table.concat(found, " "))
print("count " .. #found)
`,
      "README.md": `# Lua sample

Press **Run**. The first run fetches Lua 5.4 (about 300 KB) from
this site and runs \`main.lua\` in the guest.
`,
    },
  },
  {
    id: "shell",
    name: "Shell",
    mark: "Sh",
    group: "language",
    description: "Trial-division primes in the guest's own shell. Nothing to install — this is BusyBox ash.",
    mainFile: "primes.sh",
    server: null,
    files: {
      "primes.sh": `#!/bin/sh
# Sum of squares, then primes by trial division.
# BusyBox ash, already in the Alpine image.

sum=0
n=1
while [ "$n" -le 20 ]; do
  sum=$((sum + n * n))
  n=$((n + 1))
done
echo shell-ok
echo "sum-of-squares $sum"

p=2
while [ "$p" -le 30 ]; do
  d=2
  prime=1
  while [ $((d * d)) -le "$p" ]; do
    if [ $((p % d)) -eq 0 ]; then
      prime=0
      break
    fi
    d=$((d + 1))
  done
  if [ "$prime" -eq 1 ]; then
    printf "%s " "$p"
  fi
  p=$((p + 1))
done
echo
`,
      "README.md": `# Shell sample

Press **Run**. \`primes.sh\` runs under the guest's BusyBox ash.
No download: the shell is part of the Alpine image.
`,
    },
  },
  {
    id: "awk",
    name: "Awk",
    mark: "Awk",
    group: "language",
    description: "A word-frequency count in BusyBox awk. Already in the image.",
    mainFile: "freq.awk",
    server: null,
    files: {
      "freq.awk": `# Word counts over a fixed sentence. BusyBox awk.

BEGIN {
  text = "the rain in spain falls mainly on the plain"
  n = split(text, words, " ")
  for (i = 1; i <= n; i++) count[words[i]]++
  print "awk-ok"
  print "words", n
  print "the", count["the"]
  print "rain", count["rain"]
}
`,
      "README.md": `# Awk sample

Press **Run**. BusyBox awk is already in the guest, so this
sample starts immediately.
`,
    },
  },
  {
    id: "typescript",
    name: "TypeScript",
    mark: "TS",
    group: "language",
    description: "A typed script run by Node's built-in type stripper. The Node binary loads from this site on first Run.",
    mainFile: "main.ts",
    server: null,
    runtime: { bin: "node", asset: "node", label: "Node.js" },
    files: {
      "main.ts": `// Node strips the types. No tsc, no npm.

function sieve(limit: number): number[] {
  const mark = new Array<boolean>(limit + 1).fill(true);
  mark[0] = mark[1] = false;
  for (let n = 2; n * n <= limit; n++) {
    if (!mark[n]) continue;
    for (let m = n * n; m <= limit; m += n) mark[m] = false;
  }
  return mark.flatMap((keep, n) => (keep ? [n] : []));
}

const found = sieve(50);
console.log("ts-ok");
console.log(found.join(" "));
console.log("count", found.length);
`,
      "README.md": `# TypeScript

Press **Run**. The first time, Taboot loads the Node.js binary
(aarch64 musl, about 95 MB) from this site and runs \`main.ts\` with
\`node --experimental-strip-types\`.
`,
    },
  },
  {
    id: "node",
    name: "Node.js",
    mark: "Node",
    group: "web",
    description: "A small HTTP server using only Node's built-in http module. Run serves it and the preview shows the page.",
    mainFile: "server.js",
    server: { command: "node server.js", port: 8000 },
    runtime: { bin: "node", asset: "node", label: "Node.js" },
    files: {
      "server.js": `const http = require("node:http");

const page = \`<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Node on Taboot</title></head>
  <body style="font-family: system-ui; background:#1e1e1e; color:#ddd; display:grid; place-items:center; min-height:100vh; margin:0">
    <main>
      <h1 id="marker">node-ok</h1>
      <p>Served by Node.js on a Linux kernel inside this browser tab.</p>
    </main>
  </body>
</html>\`;

const server = http.createServer((_req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(page);
});

server.listen(8000, "127.0.0.1", () => {
  console.log("node-ok listening on 8000");
});
`,
      "package.json": `{
  "name": "taboot-node",
  "private": true,
  "type": "commonjs"
}
`,
      "README.md": `# Node.js server

Press **Run**. Node is fetched once from this site, then the server
listens on port 8000 inside the guest and the preview loads the page.
No npm install: this file uses only \`node:http\`.
`,
    },
  },
  {
    id: "express",
    name: "Express",
    mark: "Ex",
    group: "web",
    description: "An Express server. Its node_modules are a prebuilt pack, so the guest never runs npm install.",
    mainFile: "server.js",
    server: { command: "node server.js", port: 8000 },
    runtime: { bin: "node", asset: "node", label: "Node.js" },
    packs: [
      {
        asset: "express.tar.gz",
        label: "Express modules",
        dest: "/tmp/taboot-express",
        link: { from: "/tmp/taboot-express/node_modules", to: "/work/node_modules" },
      },
    ],
    files: {
      "server.js": `import express from "express";

const app = express();

app.get("/", (_req, res) => {
  res.type("html").send(\`<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Express on Taboot</title></head>
  <body style="font-family: system-ui; background:#1e1e1e; color:#ddd; display:grid; place-items:center; min-height:100vh; margin:0">
    <main>
      <h1 id="marker">express-ok</h1>
      <p>This response was built by Express, running in the guest.</p>
    </main>
  </body>
</html>\`);
});

app.listen(8000, "127.0.0.1", () => {
  console.log("express-ok listening on 8000");
});
`,
      "package.json": `{
  "name": "taboot-express",
  "private": true,
  "type": "module",
  "dependencies": { "express": "5.3.0" }
}
`,
      "README.md": `# Express

Press **Run**. Taboot fetches Node (if needed) and a small prebuilt
\`node_modules\` for Express, links it into the project, and starts
the server. The guest has no network, so it does not run npm.
`,
    },
  },
  {
    id: "vite",
    name: "Vite",
    mark: "Vite",
    group: "web",
    description: "Vite's dev server for a vanilla page. Modules are prebuilt for the guest; HMR is off because the preview is not a websocket.",
    mainFile: "index.html",
    server: { command: "node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 8000 --strictPort", port: 8000 },
    runtime: { bin: "node", asset: "node", label: "Node.js" },
    packs: [
      {
        asset: "vite.tar.gz",
        label: "Vite",
        dest: "/tmp/taboot-vite",
        link: { from: "/tmp/taboot-vite/node_modules", to: "/work/node_modules" },
      },
    ],
    files: {
      "index.html": `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Vite on Taboot</title>
  </head>
  <body>
    <h1 id="marker">vite-ok</h1>
    <p id="app">The Vite dev server is starting this page.</p>
    <script type="module" src="/src/main.js"></script>
  </body>
</html>
`,
      "src/main.js": `const app = document.querySelector("#app");
if (app) app.textContent = "vite-ok — served by the Vite dev server in the guest.";
`,
      "vite.config.js": `import { defineConfig } from "vite";

export default defineConfig({
  server: { host: "127.0.0.1", port: 8000, strictPort: true, hmr: false },
});
`,
      "package.json": `{
  "name": "taboot-vite",
  "private": true,
  "type": "module",
  "dependencies": { "vite": "6.4.6" }
}
`,
      "README.md": `# Vite

Press **Run**. The Vite dev server starts inside the guest from a
prebuilt \`node_modules\` (including a static esbuild for musl).
Hot reload is off: the preview talks to the guest over HTTP only.
`,
    },
  },
  {
    id: "vite-react",
    name: "Vite React",
    mark: "React",
    group: "web",
    description: "React on the Vite dev server. JSX is transformed in the guest by esbuild.",
    mainFile: "src/App.jsx",
    server: { command: "node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 8000 --strictPort", port: 8000 },
    runtime: { bin: "node", asset: "node", label: "Node.js" },
    packs: [
      {
        asset: "vite.tar.gz",
        label: "Vite",
        dest: "/tmp/taboot-vite",
        link: { from: "/tmp/taboot-vite/node_modules", to: "/work/node_modules" },
      },
    ],
    files: {
      "index.html": `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Vite React</title>
  </head>
  <body>
    <p id="marker">vite-react-ok</p>
    <div id="root"></div>
    <script type="module" src="/src/main.jsx"></script>
  </body>
</html>
`,
      "src/main.jsx": `import { createRoot } from "react-dom/client";
import App from "./App.jsx";

createRoot(document.getElementById("root")).render(<App />);
`,
      "src/App.jsx": `export default function App() {
  return (
    <main style={{ fontFamily: "system-ui", color: "#ddd", background: "#1e1e1e", minHeight: "100vh", display: "grid", placeItems: "center", margin: 0 }}>
      <h1>vite-react-ok</h1>
    </main>
  );
}
`,
      "vite.config.js": `import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: { host: "127.0.0.1", port: 8000, strictPort: true, hmr: false },
});
`,
      "package.json": `{
  "name": "taboot-vite-react",
  "private": true,
  "type": "module",
  "dependencies": {
    "react": "19.1.0",
    "react-dom": "19.1.0",
    "vite": "6.4.6",
    "@vitejs/plugin-react": "4.7.0"
  }
}
`,
      "README.md": `# Vite + React

Press **Run** to start Vite in the guest. The React page is
transformed there; dependencies come from the prebuilt pack.
`,
    },
  },
  {
    id: "vite-vue",
    name: "Vite Vue",
    mark: "Vue",
    group: "web",
    description: "A Vue single-file component on the Vite dev server.",
    mainFile: "src/App.vue",
    server: { command: "node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 8000 --strictPort", port: 8000 },
    runtime: { bin: "node", asset: "node", label: "Node.js" },
    packs: [
      {
        asset: "vite.tar.gz",
        label: "Vite",
        dest: "/tmp/taboot-vite",
        link: { from: "/tmp/taboot-vite/node_modules", to: "/work/node_modules" },
      },
    ],
    files: {
      "index.html": `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Vite Vue</title>
  </head>
  <body>
    <p id="marker">vite-vue-ok</p>
    <div id="app"></div>
    <script type="module" src="/src/main.js"></script>
  </body>
</html>
`,
      "src/main.js": `import { createApp } from "vue";
import App from "./App.vue";

createApp(App).mount("#app");
`,
      "src/App.vue": `<script setup>
</script>

<template>
  <main style="font-family: system-ui; color: #ddd; background: #1e1e1e; min-height: 100vh; display: grid; place-items: center">
    <h1>vite-vue-ok</h1>
  </main>
</template>
`,
      "vite.config.js": `import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";

export default defineConfig({
  plugins: [vue()],
  server: { host: "127.0.0.1", port: 8000, strictPort: true, hmr: false },
});
`,
      "package.json": `{
  "name": "taboot-vite-vue",
  "private": true,
  "type": "module",
  "dependencies": { "vue": "3.5.25", "vite": "6.4.6", "@vitejs/plugin-vue": "5.2.4" }
}
`,
      "README.md": `# Vite + Vue

Press **Run**. Vue's single-file component is compiled by Vite
inside the guest.
`,
    },
  },
  {
    id: "vite-svelte",
    name: "Vite Svelte",
    mark: "Svelte",
    group: "web",
    description: "A Svelte component on the Vite dev server.",
    mainFile: "src/App.svelte",
    server: { command: "node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 8000 --strictPort", port: 8000 },
    runtime: { bin: "node", asset: "node", label: "Node.js" },
    packs: [
      {
        asset: "vite.tar.gz",
        label: "Vite",
        dest: "/tmp/taboot-vite",
        link: { from: "/tmp/taboot-vite/node_modules", to: "/work/node_modules" },
      },
    ],
    files: {
      "index.html": `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Vite Svelte</title>
  </head>
  <body>
    <p id="marker">vite-svelte-ok</p>
    <div id="app"></div>
    <script type="module" src="/src/main.js"></script>
  </body>
</html>
`,
      "src/main.js": `import { mount } from "svelte";
import App from "./App.svelte";

mount(App, { target: document.getElementById("app") });
`,
      "src/App.svelte": `<main style="font-family: system-ui; color: #ddd; background: #1e1e1e; min-height: 100vh; display: grid; place-items: center">
  <h1>vite-svelte-ok</h1>
</main>
`,
      "vite.config.js": `import { defineConfig } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";

export default defineConfig({
  plugins: [svelte()],
  server: { host: "127.0.0.1", port: 8000, strictPort: true, hmr: false },
});
`,
      "svelte.config.js": `import { vitePreprocess } from "@sveltejs/vite-plugin-svelte";

export default { preprocess: vitePreprocess() };
`,
      "package.json": `{
  "name": "taboot-vite-svelte",
  "private": true,
  "type": "module",
  "dependencies": { "svelte": "5.33.0", "vite": "6.4.6", "@sveltejs/vite-plugin-svelte": "5.1.0" }
}
`,
      "README.md": `# Vite + Svelte

Press **Run**. Svelte compiles inside the guest on the Vite dev server.
`,
    },
  },
  {
    id: "next",
    name: "Next.js",
    mark: "Next",
    group: "web",
    description: "Next.js dev server (App Router). The framework and its musl SWC binary are in a prebuilt pack.",
    mainFile: "app/page.js",
    server: {
      command: "NEXT_TELEMETRY_DISABLED=1 node node_modules/next/dist/bin/next dev -H 127.0.0.1 -p 8000",
      port: 8000,
    },
    runtime: { bin: "node", asset: "node", label: "Node.js" },
    packs: [
      {
        asset: "next.tar.gz",
        label: "Next.js",
        dest: "/tmp/taboot-next",
        link: { from: "/tmp/taboot-next/node_modules", to: "/work/node_modules" },
      },
    ],
    files: {
      "app/layout.js": `export const metadata = { title: "Next on Taboot" };

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: "system-ui", background: "#1e1e1e", color: "#ddd", margin: 0 }}>{children}</body>
    </html>
  );
}
`,
      "app/page.js": `export default function Page() {
  return (
    <main style={{ minHeight: "100vh", display: "grid", placeItems: "center" }}>
      <h1 id="marker">next-ok</h1>
    </main>
  );
}
`,
      "next.config.js": `/** @type {import('next').NextConfig} */
const nextConfig = { reactStrictMode: true, devIndicators: false };
module.exports = nextConfig;
`,
      "package.json": `{
  "name": "taboot-next",
  "private": true,
  "scripts": { "dev": "next dev -H 127.0.0.1 -p 8000" },
  "dependencies": { "next": "15.5.29", "react": "19.1.0", "react-dom": "19.1.0" }
}
`,
      "README.md": `# Next.js

Press **Run**. Next's dev server starts in the guest. The pack
includes \`@next/swc-linux-arm64-musl\`, so compilation does not
need network or a glibc dynamic linker.
`,
    },
  },
  {
    id: "go",
    name: "Go",
    mark: "Go",
    group: "language",
    description: "A small Go program compiled in the guest with the official arm64 toolchain. The toolchain is about 70 MB, loaded once.",
    mainFile: "main.go",
    server: null,
    run: "GOROOT=/tmp/go-sdk/go GOPROXY=off GO111MODULE=on GOTOOLCHAIN=local GOCACHE=/tmp/gocache go run {file}",
    packs: [
      {
        asset: "go.tar.gz",
        label: "Go",
        dest: "/tmp/go-sdk",
        path: "/tmp/go-sdk/go/bin",
      },
    ],
    files: {
      "go.mod": `module taboot.example/hello

go 1.23
`,
      "main.go": `package main

import "fmt"

func main() {
	sum := 0
	for n := 1; n <= 20; n++ {
		sum += n * n
	}
	fmt.Println("go-ok")
	fmt.Printf("sum-of-squares %d\\n", sum)
}
`,
      "README.md": `# Go

Press **Run**. Taboot fetches the official linux/arm64 Go toolchain
(a static build, so it runs on Alpine's musl) and \`go run\` compiles
\`main.go\` in the guest. \`GOTOOLCHAIN=local\` and \`GOPROXY=off\`
keep it from trying the network.
`,
    },
  },
  {
    id: "static",
    name: "Static Web",
    mark: "Web",
    group: "web",
    description: "Plain HTML, CSS and JavaScript. The preview pane renders it instantly from your files. Nothing to run in the guest.",
    mainFile: "index.html",
    server: null,
    files: {
      "index.html": `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>My Taboot site</title>
    <link rel="stylesheet" href="style.css" />
  </head>
  <body>
    <main>
      <h1>Hello from Taboot</h1>
      <p id="message">This page lives in a Linux guest inside your browser tab.</p>
      <button id="counter" type="button">Clicked 0 times</button>
    </main>
    <script src="main.js"></script>
  </body>
</html>
`,
      "style.css": `body {
  font-family: system-ui, sans-serif;
  background: #0b1020;
  color: #e6e9f5;
  display: grid;
  place-items: center;
  min-height: 100vh;
  margin: 0;
}

main {
  text-align: center;
  max-width: 34rem;
  padding: 2rem;
}

button {
  background: #5b8cff;
  color: white;
  border: 0;
  border-radius: 0.5rem;
  padding: 0.6rem 1.2rem;
  font-size: 1rem;
  cursor: pointer;
}
`,
      "main.js": `let count = 0;
const button = document.getElementById("counter");
button.addEventListener("click", () => {
  count += 1;
  button.textContent = "Clicked " + count + " times";
});
`,
      "README.md": `# Static web starter

Edit \`index.html\`, \`style.css\` and \`main.js\`, then open the
**Preview** tab. For static projects Taboot renders the preview directly
from your files (local CSS/JS are inlined), so it works with no server
and no network.
`,
    },
  },
];

/** Look up a template by id. */
export function templateById(id: string): ProjectTemplate | undefined {
  return TEMPLATES.find((t) => t.id === id);
}
