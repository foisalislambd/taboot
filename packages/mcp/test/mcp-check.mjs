// End-to-end check for @taboot/mcp: spawns the built server over
// stdio, speaks raw MCP JSON-RPC (newline-delimited), and verifies
// initialize, tools/list, and tools/call — including a real command
// executed inside the booted guest. Run via `npm test -w @taboot/mcp`.
import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const serverPath = resolve(here, "..", "dist", "index.js");
const OVERALL_TIMEOUT_MS = 180_000;

const child = spawn(process.execPath, [serverPath], {
  stdio: ["pipe", "pipe", "inherit"],
  env: { ...process.env, TABOOT_DISTRO: process.env.TABOOT_DISTRO ?? "alpine" },
});

let buffer = "";
const waiters = new Map();
child.stdout.setEncoding("utf8");
child.stdout.on("data", (chunk) => {
  buffer += chunk;
  let newline;
  while ((newline = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (!line) continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      continue;
    }
    if (message.id !== undefined && waiters.has(message.id)) {
      waiters.get(message.id)(message);
      waiters.delete(message.id);
    }
  }
});

let nextId = 0;
function request(method, params) {
  const id = ++nextId;
  return new Promise((resolvePromise, rejectPromise) => {
    waiters.set(id, resolvePromise);
    setTimeout(() => rejectPromise(new Error(`timeout waiting for ${method}`)), OVERALL_TIMEOUT_MS);
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}
function notify(method, params) {
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
}

function check(label, condition) {
  if (!condition) throw new Error(`check failed: ${label}`);
  console.log("ok -", label);
}

const killTimer = setTimeout(() => {
  console.error("MCP CHECK FAILED: overall timeout");
  child.kill("SIGKILL");
  process.exit(1);
}, OVERALL_TIMEOUT_MS + 30_000);

try {
  const init = await request("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "taboot-mcp-check", version: "0.0.0" },
  });
  check("initialize answers with the taboot server", init.result?.serverInfo?.name === "taboot");
  notify("notifications/initialized", {});

  const listed = await request("tools/list", {});
  const names = (listed.result?.tools ?? []).map((t) => t.name);
  for (const expected of ["list_files", "read_file", "write_file", "run_command", "fetch_guest", "take_snapshot", "restore_snapshot"]) {
    check(`tools/list includes ${expected}`, names.includes(expected));
  }

  const ran = await request("tools/call", {
    name: "run_command",
    arguments: { command: "echo mcp-ok && uname -s" },
  });
  const ranText = ran.result?.content?.[0]?.text ?? "";
  check("run_command executed in the guest", ranText.includes("mcp-ok") && ranText.includes("Linux"));

  await request("tools/call", {
    name: "write_file",
    arguments: { path: "hello.txt", content: "from mcp\n" },
  });
  const read = await request("tools/call", { name: "read_file", arguments: { path: "hello.txt" } });
  check("write_file/read_file round-trip", (read.result?.content?.[0]?.text ?? "").includes("from mcp"));

  console.log("MCP CHECK OK");
} catch (error) {
  console.error("MCP CHECK FAILED:", error.message);
  process.exitCode = 1;
} finally {
  clearTimeout(killTimer);
  child.kill("SIGTERM");
  setTimeout(() => child.kill("SIGKILL"), 5000).unref();
}
