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
 */
import { fetchDistro } from "unkernel/node";
import { ProjectFiles, TabootSession } from "../packages/kernel/dist/index.js";

const distro = await fetchDistro("alpine");
const files = new ProjectFiles({ "hello.txt": "hello from the host\n" });
const session = await TabootSession.boot({
  distro,
  files,
  worker: false,
  persistentDisk: false,
  log: (m) => console.log("[guest]", m),
});

try {
  const uname = await session.exec("uname", ["-a"]);
  console.log("uname:", uname.stdout.trim());
  if (uname.exitCode !== 0) throw new Error("uname failed");

  const cat = await session.exec("cat", ["/work/hello.txt"]);
  console.log("cat /work/hello.txt:", JSON.stringify(cat.stdout));
  if (!cat.stdout.includes("hello from the host")) throw new Error("project mount broken");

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
    await server.close().catch(() => undefined);
  }

  const snapshot = await session.takeSnapshot({ stop: true });
  console.log(`snapshot: ${snapshot.byteLength} bytes`);
  if (snapshot.byteLength === 0) throw new Error("empty snapshot");
  console.log("SMOKE OK");
} finally {
  await session.stop().catch(() => undefined);
}
