#!/usr/bin/env node
/**
 * Node-side smoke test for @taboot/kernel against the real guest.
 *
 * Boots Alpine in Node (no browser), runs commands, reads a project
 * file back through the /work mount, fetches a page from a guest-side
 * server via vm.fetch, and takes a snapshot. This verifies the wrapper
 * end-to-end everywhere except inside an actual browser tab (which CI
 * and this script cannot do headlessly — see docs/ARCHITECTURE.md).
 *
 *   npm run build -w @taboot/kernel   # first
 *   node scripts/smoke-node.mjs
 *
 * Every step is time-boxed: a hung guest fails with a labelled error
 * instead of burning a whole CI job, and a failed shutdown is reported
 * (exit 1), never silently swallowed.
 */
import { access } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const kernelDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../packages/kernel/dist/index.js");
try {
  await access(kernelDist);
} catch {
  console.error(`smoke-node: ${kernelDist} not found — build @taboot/kernel first (npm run build -w @taboot/kernel).`);
  process.exit(1);
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`smoke: timed out after ${ms}ms at ${label}`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

const { fetchDistro } = await import("unkernel/node");
const { ProjectFiles, TabootSession } = await import(kernelDist);

const distro = await fetchDistro("alpine");
const files = new ProjectFiles({ "hello.txt": "hello from the host\n" });
const session = await withTimeout(
  TabootSession.boot({
    distro,
    files,
    worker: false,
    persistentDisk: false,
    zram: true,
    log: (m) => console.log("[guest]", m),
  }),
  120_000,
  "boot",
);

let smokeError;
try {
  const uname = await withTimeout(session.exec("uname", ["-a"]), 30_000, "exec uname");
  console.log("uname:", uname.stdout.trim());
  if (uname.exitCode !== 0) throw new Error("uname failed");

  const cat = await withTimeout(session.exec("cat", ["/work/hello.txt"]), 30_000, "exec cat");
  console.log("cat /work/hello.txt:", JSON.stringify(cat.stdout));
  if (cat.exitCode !== 0) throw new Error("cat failed");
  if (!cat.stdout.includes("hello from the host")) throw new Error("project mount broken");

  const swaps = await withTimeout(session.exec("cat", ["/proc/swaps"]), 15_000, "zram swaps");
  console.log("swaps:", JSON.stringify(swaps.stdout));
  if (!/zram/.test(swaps.stdout)) throw new Error("zram swap was not enabled");

  let knocked = false;
  const stopKnock = session.onKnock(8123, () => {
    knocked = true;
  });
  // onKnock is the vsock host-port notification: a guest connect to that
  // host port is refused, and the callback runs. TCP listen itself is
  // still detected by connectGuest / fetchGuest below.
  await withTimeout(session.execShell("kwbox vsock connect 8123 </dev/null || true"), 15_000, "vsock knock");
  stopKnock();
  console.log("onKnock fired:", knocked);
  if (!knocked) throw new Error("onKnock did not fire for guest vsock port 8123");

  const server = await session.spawnShellPipes(
    "while true; do printf 'HTTP/1.1 200 OK\\r\\nContent-Length: 5\\r\\n\\r\\nhello' | nc -l -p 8123; done",
  );
  try {
    let body = "";
    for (let i = 0; i < 20 && body !== "hello"; i++) {
      await new Promise((r) => setTimeout(r, 400));
      try {
        body = await (await session.fetchGuest(8123, "/")).text();
      } catch {
        body = "";
      }
    }
    console.log("guest server via vm.fetch:", JSON.stringify(body));
    if (body !== "hello") throw new Error("vm.fetch preview path broken");
  } finally {
    await server.close().catch((error) => {
      console.error("smoke: guest server close failed:", error);
    });
  }

  const snapshot = await withTimeout(session.takeSnapshot({ stop: true }), 60_000, "snapshot");
  console.log(`snapshot: ${snapshot.byteLength} bytes`);
  if (snapshot.byteLength === 0) throw new Error("empty snapshot");
  console.log("SMOKE OK");
} catch (error) {
  smokeError = error;
  throw error;
} finally {
  try {
    await session.stop();
  } catch (error) {
    console.error("smoke: session.stop() failed:", error);
    if (!smokeError) process.exit(1);
  }
}
