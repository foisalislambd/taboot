#!/usr/bin/env node
/**
 * Install-and-run smoke test for the published bins (round-3 audit).
 *
 * The 0.1.0 packages were published from hand-packed tarballs and the
 * CLI tarball silently shipped a web bundle whose guest image 404'd —
 * unit tests never saw it because they never install the artifact.
 * This script closes that hole: it packs all five publishable
 * packages, installs the tarballs into a CLEAN global prefix, and
 * actually runs every bin from a different working directory:
 *
 *   taboot       starts, serves / (200 + isolation headers); the CLI
 *                tarball must NOT bundle the distro image (slimming),
 *                and the server must still serve
 *                /distros/alpine.erofs (206, >1 MB — the round-3
 *                regression) when given the image via --distro
 *   taboot-wisp  starts, /healthz answers ok
 *   taboot-mcp   answers MCP initialize + tools/list (9 tools) over
 *                stdio against a really booted guest
 *   @taboot/kernel  imports cleanly from a clean project
 *
 * Needs the workspace built (npm run build) — `npm pack` re-runs each
 * package's prepack build, which is also part of what is being tested.
 * Network: the MCP guest fetches its distro image via the SDK.
 *
 *   node scripts/bin-smoke.mjs        (or: npm run test:bin)
 */
import { execFile, spawn } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PACKAGES = ["packages/kernel", "packages/distro-alpine", "services/wisp", "packages/cli", "packages/mcp"];
const CLI_PORT = 18273;
const WISP_PORT = 18274;

function check(label, condition) {
  if (!condition) throw new Error(`bin-smoke FAILED: ${label}`);
  console.log("ok -", label);
}

async function waitFor(label, fn, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  throw new Error(`bin-smoke: timed out waiting for ${label}: ${lastError}`);
}

const work = await mkdtemp(path.join(tmpdir(), "taboot-bin-smoke-"));
console.log(`bin-smoke: workdir ${work}`);
const children = [];
try {
  // 1. Pack all five packages (prepack hooks run their builds).
  const tarballs = [];
  for (const pkg of PACKAGES) {
    const { stdout } = await run("npm", ["pack", `./${pkg}`, "--pack-destination", work, "--loglevel=error"], {
      cwd: root,
    });
    const name = stdout.trim().split("\n").pop();
    tarballs.push(path.join(work, name));
    console.log(`packed ${pkg} -> ${name}`);
  }

  // 2. Install the tarballs into a clean global prefix.
  const prefix = path.join(work, "prefix");
  await run("npm", ["install", "-g", "--prefix", prefix, "--loglevel=error", ...tarballs], { cwd: work });
  const bin = (name) => path.join(prefix, "bin", name);

  // 2b. The slimmed CLI tarball must not bundle the distro image.
  const cliTarball = tarballs.find((t) => t.includes("taboot-cli"));
  const { stdout: cliContents } = await run("tar", ["-tzf", cliTarball]);
  check("CLI tarball ships no bundled distro image", !cliContents.includes("app/distros/alpine.erofs"));
  check("CLI tarball ships no bundled guest runtimes", !cliContents.includes("app/runtimes/"));
  const { stdout: cliPackStat } = await run("stat", ["-c", "%s", cliTarball]);
  const cliPackBytes = Number(cliPackStat.trim());
  check(
    `CLI tarball is under 50 MB (got ${(cliPackBytes / (1024 * 1024)).toFixed(1)} MB)`,
    Number.isFinite(cliPackBytes) && cliPackBytes > 0 && cliPackBytes < 50 * 1024 * 1024,
  );

  // 3. taboot (CLI): run from a DIFFERENT cwd (/) — the bundled app
  //    must resolve relative to the package, never the cwd. The image
  //    comes from the just-installed @taboot/distro-alpine package
  //    via --distro (the server's download path is covered by the
  //    CLI's own server tests with a local mirror).
  const installedImage = path.join(prefix, "lib", "node_modules", "@taboot", "distro-alpine", "alpine.erofs");
  const cli = spawn(bin("taboot"), ["--port", String(CLI_PORT), "--distro", installedImage], {
    cwd: "/",
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(cli);
  let cliLog = "";
  cli.stdout.on("data", (d) => (cliLog += d));
  cli.stderr.on("data", (d) => (cliLog += d));
  const home = await waitFor("taboot to serve /", async () => {
    const res = await fetch(`http://127.0.0.1:${CLI_PORT}/`);
    if (!res.ok) throw new Error(`status ${res.status}`);
    return res;
  }).catch((error) => {
    throw new Error(`${error.message}\n--- taboot output ---\n${cliLog}`);
  });
  const homeHtml = await home.text();
  check("taboot serves / with 200", home.status === 200);
  check("served page is the built Taboot app", homeHtml.includes("Taboot"));
  check(
    "taboot sends cross-origin isolation headers",
    home.headers.get("cross-origin-opener-policy") === "same-origin" &&
      home.headers.get("cross-origin-embedder-policy") === "require-corp",
  );
  const distro = await fetch(`http://127.0.0.1:${CLI_PORT}/distros/alpine.erofs`, {
    headers: { range: "bytes=0-1023" },
  });
  check("taboot serves /distros/alpine.erofs (the round-3 regression)", distro.status === 206);
  const range = distro.headers.get("content-range") ?? "";
  const total = Number(range.split("/").pop());
  check(`served distro image is a real image (${total} bytes)`, Number.isFinite(total) && total > 1_000_000);
  await distro.arrayBuffer();
  // The published bundle has no runtimes/; the server must still
  // answer /runtimes/python3 by fetching the Pages copy once.
  const runtime = await fetch(`http://127.0.0.1:${CLI_PORT}/runtimes/python3`);
  check("taboot serves /runtimes/python3 from the on-demand cache", runtime.status === 200);
  const runtimeBytes = (await runtime.arrayBuffer()).byteLength;
  check(`served python3 runtime is a real file (${runtimeBytes} bytes)`, runtimeBytes > 1000);
  cli.kill("SIGTERM");

  // 4. taboot-wisp: /healthz answers.
  const wisp = spawn(bin("taboot-wisp"), [], {
    cwd: "/",
    env: { ...process.env, PORT: String(WISP_PORT), HOST: "127.0.0.1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(wisp);
  const health = await waitFor("taboot-wisp /healthz", async () => {
    const res = await fetch(`http://127.0.0.1:${WISP_PORT}/healthz`);
    if (!res.ok) throw new Error(`status ${res.status}`);
    return res.json();
  });
  check("taboot-wisp /healthz reports ok", health.ok === true);
  wisp.kill("SIGTERM");

  // 5. taboot-mcp: initialize + tools/list over stdio (boots a guest).
  const mcp = spawn(bin("taboot-mcp"), [], { cwd: "/", stdio: ["pipe", "pipe", "inherit"] });
  children.push(mcp);
  const tools = await new Promise((resolvePromise, rejectPromise) => {
    let buffer = "";
    const timer = setTimeout(() => rejectPromise(new Error("MCP handshake timed out")), 240_000);
    const send = (msg) => mcp.stdin.write(JSON.stringify(msg) + "\n");
    mcp.stdout.setEncoding("utf8");
    mcp.stdout.on("data", (chunk) => {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        const message = JSON.parse(line);
        if (message.id === 1) {
          send({ jsonrpc: "2.0", method: "notifications/initialized" });
          send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
        } else if (message.id === 2) {
          clearTimeout(timer);
          resolvePromise(message.result?.tools ?? []);
        }
      }
    });
    mcp.on("exit", (code) => rejectPromise(new Error(`taboot-mcp exited early (${code})`)));
    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "bin-smoke", version: "0" } },
    });
  });
  check(`taboot-mcp answers tools/list with 9 tools (got ${tools.length})`, tools.length === 9);
  mcp.kill("SIGTERM");

  // 6. @taboot/kernel imports from a clean project.
  const project = path.join(work, "project");
  await run("mkdir", ["-p", project]);
  await writeFile(path.join(project, "package.json"), JSON.stringify({ type: "module" }));
  await run("npm", ["install", "--loglevel=error", tarballs[0]], { cwd: project });
  const { stdout } = await run(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      "import * as k from '@taboot/kernel'; " +
        "if (typeof k.TabootSession !== 'function' || typeof k.ProjectFiles !== 'function' || typeof k.createAgentTools !== 'function') process.exit(1); " +
        "if (k.guestFetchUrl(8000, '/') !== 'http://localhost:8000/') process.exit(2); " +
        "const tree = k.coerceProjectTree({ '../x': 'no', 'a.txt': 'yes' }); " +
        "if (tree['a.txt'] !== 'yes' || Object.hasOwn(tree, '../x')) process.exit(3); " +
        "if (!k.isAllowedHost('registry.npmjs.org', k.DEFAULT_ALLOWLIST) || k.isAllowedHost('evil.example', k.DEFAULT_ALLOWLIST)) process.exit(4); " +
        "console.log('kernel exports ok')",
    ],
    { cwd: project },
  );
  check("@taboot/kernel imports cleanly from a clean project", stdout.includes("kernel exports ok"));

  console.log("BIN SMOKE OK");
} finally {
  for (const child of children) child.kill("SIGKILL");
}
