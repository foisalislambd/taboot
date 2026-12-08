// End-to-end check for @taboot/mcp: spawns the built server over
// stdio, speaks raw MCP JSON-RPC (newline-delimited), and verifies
// initialize, tools/list (all nine tools), tools/call — including a
// real command executed inside the booted guest, a snapshot/restore
// round-trip — stdio purity (any non-JSON stdout line fails), error
// mapping for unknown tools, and a clean exit on SIGTERM.
// Run via `npm test -w @taboot/mcp`.
import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const serverPath = resolve(here, "..", "dist", "index.js");
const REQUEST_TIMEOUT_MS = 120_000;
const OVERALL_TIMEOUT_MS = 300_000;

const child = spawn(process.execPath, [serverPath], {
  stdio: ["pipe", "pipe", "inherit"],
  env: {
    ...process.env,
    TABOOT_DISTRO: process.env.TABOOT_DISTRO ?? "alpine",
    // Exercise the Node persistent-disk path on every run: the SDK has
    // no data disks in Node, so this also covers the kernel's loud
    // fallback (a warning on stderr, a working guest regardless).
    TABOOT_PERSIST_DISK: process.env.TABOOT_PERSIST_DISK ?? "1",
  },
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
      // Stdout is the protocol channel: a non-JSON line is pollution
      // (a stray console.log in the server or the kernel path) and
      // must FAIL the check, not be silently skipped.
      console.error(`MCP CHECK FAILED: non-JSON line on stdout: ${line.slice(0, 120)}`);
      process.exit(1);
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
    const timer = setTimeout(() => {
      waiters.delete(id);
      rejectPromise(new Error(`timeout waiting for ${method}`));
    }, REQUEST_TIMEOUT_MS);
    waiters.set(id, (message) => {
      clearTimeout(timer);
      resolvePromise(message);
    });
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
}, OVERALL_TIMEOUT_MS);

let exitAsserted = false;
try {
  const init = await request("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "taboot-mcp-check", version: "0.0.0" },
  });
  check("initialize answers with the taboot server", init.result?.serverInfo?.name === "taboot");
  check(
    "initialize negotiates a protocol version",
    typeof init.result?.protocolVersion === "string" && init.result.protocolVersion.length > 0,
  );
  notify("notifications/initialized", {});

  const listed = await request("tools/list", {});
  const names = (listed.result?.tools ?? []).map((t) => t.name);
  for (const expected of [
    "list_files",
    "read_file",
    "write_file",
    "delete_file",
    "run_command",
    "run_file",
    "fetch_guest",
    "take_snapshot",
    "restore_snapshot",
  ]) {
    check(`tools/list includes ${expected}`, names.includes(expected));
  }

  const ran = await request("tools/call", {
    name: "run_command",
    arguments: { command: "echo mcp-ok && uname -s" },
  });
  const ranText = ran.result?.content?.[0]?.text ?? "";
  check("run_command executed in the guest", ranText.includes("mcp-ok") && ranText.includes("Linux"));
  check("run_command is not flagged as an error", ran.result?.isError === false);

  await request("tools/call", {
    name: "write_file",
    arguments: { path: "hello.txt", content: "from mcp\n" },
  });
  const read = await request("tools/call", { name: "read_file", arguments: { path: "hello.txt" } });
  check("write_file/read_file round-trip", (read.result?.content?.[0]?.text ?? "").includes("from mcp"));

  const unknown = await request("tools/call", { name: "no_such_tool", arguments: {} });
  check(
    "unknown tool maps to an isError result, not a protocol error",
    unknown.result?.isError === true && (unknown.result?.content?.[0]?.text ?? "").includes("unknown tool"),
  );

  // Snapshot round-trip: take (server reboots fresh afterwards),
  // restore (server reboots from the snapshot), then prove the guest
  // still executes commands.
  const snap = await request("tools/call", { name: "take_snapshot", arguments: {} });
  const snapText = snap.result?.content?.[0]?.text ?? "";
  const snapId = /Snapshot saved as (snap-\d+)/.exec(snapText)?.[1];
  check("take_snapshot returns an id and is not an error", Boolean(snapId) && snap.result?.isError === false);
  const restored = await request("tools/call", {
    name: "restore_snapshot",
    arguments: { snapshot_id: snapId },
  });
  check(
    "restore_snapshot reboots from the snapshot",
    restored.result?.isError === false &&
      (restored.result?.content?.[0]?.text ?? "").includes("rebooted from snapshot"),
  );
  const after = await request("tools/call", {
    name: "run_command",
    arguments: { command: "echo after-restore" },
  });
  check(
    "guest still runs commands after restore",
    (after.result?.content?.[0]?.text ?? "").includes("after-restore"),
  );

  console.log("MCP CHECK OK");
} catch (error) {
  console.error("MCP CHECK FAILED:", error.message);
  process.exitCode = 1;
} finally {
  clearTimeout(killTimer);
  // SIGTERM must actually stop the server (guest disposal included),
  // within a bounded time — a server that ignores it fails here.
  const exited = new Promise((resolvePromise) => {
    child.once("exit", () => resolvePromise(true));
    setTimeout(() => resolvePromise(false), 10_000);
  });
  child.kill("SIGTERM");
  exitAsserted = await exited;
  if (!exitAsserted) {
    child.kill("SIGKILL");
    console.error("MCP CHECK FAILED: server did not exit within 10s of SIGTERM");
    process.exitCode = 1;
  } else if (!process.exitCode) {
    console.log("ok - server exits on SIGTERM");
  }
}
