#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { createRequire } from "node:module";
import { fetchDistro } from "unkernel/node";

const { version: SERVER_VERSION } = createRequire(import.meta.url)("../package.json") as {
  version: string;
};
import {
  ProjectFiles,
  TabootSession,
  createAgentTools,
  type NetworkConfig,
} from "@taboot/kernel";

/**
 * taboot-mcp: an MCP stdio server that boots a real Linux guest
 * (Taboot / unkernel, Node mode) and exposes the @taboot/kernel agent
 * tools over the Model Context Protocol, so Claude Code or any other
 * MCP client can drive the guest: files, commands, dev servers,
 * snapshots.
 *
 * stdout is the MCP protocol channel — ALL logging goes to stderr.
 *
 * Configuration (environment):
 * - TABOOT_DISTRO        "alpine" (default) or "debian" to fetch the
 *                        named image (case-insensitive), or a local
 *                        path / https URL to an .erofs image used
 *                        directly.
 * - TABOOT_MEMORY_MB     Guest RAM in MiB, an integer 128-16384
 *                        (default: SDK default).
 * - TABOOT_WISP_URL      ws:// or wss:// URL of a Wisp server for real
 *                        guest networking (see @taboot/wisp). Unset =
 *                        no network (the SDK's "off" mode).
 * - TABOOT_PERSIST_DISK  "1" (also "true"/"yes") to ask for a
 *                        persistent data disk across boots. Default off
 *                        in Node; note the SDK's data disks are browser
 *                        stores, so in Node this degrades (with a
 *                        warning) to no data disk.
 * - TABOOT_BOOT_TIMEOUT_MS  Deadline for a guest boot/reboot, in ms
 *                        (default 180000). A boot that overruns is
 *                        fatal at startup; a failed REboot is reported
 *                        to the caller and retried on the next call.
 */

const log = (...args: unknown[]): void => {
  console.error("[taboot-mcp]", ...args);
};

function parseMemoryMiB(): number | undefined {
  const raw = process.env.TABOOT_MEMORY_MB;
  if (!raw) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 128 || value > 16384) {
    throw new Error(`TABOOT_MEMORY_MB must be an integer between 128 and 16384, got "${raw}"`);
  }
  return value;
}

function parseWispUrl(): string | undefined {
  const raw = process.env.TABOOT_WISP_URL;
  if (!raw) return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`TABOOT_WISP_URL is not a valid URL: "${raw}"`);
  }
  if (url.protocol !== "wss:" && url.protocol !== "ws:") {
    throw new Error(`TABOOT_WISP_URL must be a ws:// or wss:// URL, got "${raw}"`);
  }
  return raw;
}

function parseBootTimeoutMs(): number {
  const raw = process.env.TABOOT_BOOT_TIMEOUT_MS;
  if (!raw) return 180_000;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1000) {
    throw new Error(`TABOOT_BOOT_TIMEOUT_MS must be an integer >= 1000, got "${raw}"`);
  }
  return value;
}

async function resolveDistro(): Promise<string> {
  const spec = (process.env.TABOOT_DISTRO ?? "").trim();
  const name = spec.toLowerCase();
  if (spec === "" || name === "alpine") return fetchDistro("alpine");
  if (name === "debian") return fetchDistro("debian");
  return spec; // a local path or https URL, used as-is
}

/** Race a boot against the boot deadline: a stalled fetch/boot must not hang the server forever. */
async function withBootTimeout<T>(work: Promise<T>, timeoutMs: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${what} did not finish within ${timeoutMs}ms (TABOOT_BOOT_TIMEOUT_MS)`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function main(): Promise<void> {
  const bootTimeoutMs = parseBootTimeoutMs();
  const memoryMiB = parseMemoryMiB();
  const wispUrl = parseWispUrl();
  const distro = await withBootTimeout(resolveDistro(), bootTimeoutMs, "distro fetch");
  const network: NetworkConfig = wispUrl ? { mode: "wisp", servers: [wispUrl] } : { mode: "off" };
  const persistRaw = (process.env.TABOOT_PERSIST_DISK ?? "").trim().toLowerCase();
  const persistentDisk = persistRaw === "1" || persistRaw === "true" || persistRaw === "yes";
  // One ProjectFiles instance for the server's lifetime: reboots
  // (restore_snapshot) re-mount the same project.
  const files = new ProjectFiles();

  // Session state machine: `session` is set only while a guest is
  // actually up. A reboot clears it BEFORE stopping the old guest, so
  // no caller can ever be handed a stopped session, and a failed
  // reboot leaves the state honestly "not booted" — the next tool call
  // retries a fresh boot instead of hitting a dead VM forever.
  let session: TabootSession | undefined;
  let bootError: Error | undefined;
  const boot = async (restore?: Uint8Array): Promise<void> => {
    const old = session;
    session = undefined;
    if (old) await old.stop().catch(() => undefined);
    try {
      session = await withBootTimeout(
        TabootSession.boot({
          distro,
          files,
          worker: false,
          persistentDisk,
          network,
          ...(memoryMiB !== undefined ? { memoryMiB } : {}),
          ...(restore ? { restore } : {}),
          log: (line) => log(line),
        }),
        bootTimeoutMs,
        restore ? "guest reboot from snapshot" : "guest boot",
      );
      bootError = undefined;
    } catch (error) {
      bootError = error instanceof Error ? error : new Error(String(error));
      throw bootError;
    }
  };

  log("booting guest…");
  await boot();
  log("guest is up");

  const tools = createAgentTools(
    () => {
      if (!session) {
        throw new Error(
          bootError ? `guest is not booted (last boot failed: ${bootError.message})` : "guest is not booted",
        );
      }
      return session;
    },
    {
      reboot: async (bytes) => {
        await boot(bytes);
      },
    },
  );

  const server = new Server(
    { name: "taboot", version: SERVER_VERSION },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.tools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.parameters,
    })),
  }));

  // Serialize tool calls at the handler level too: the snapshot
  // post-step (reboot fresh) lives here, outside the tool set's own
  // serialization, and two overlapping calls must not interleave
  // stop/boot sequences.
  let handlerChain: Promise<unknown> = Promise.resolve();
  const serialize = <T>(work: () => Promise<T>): Promise<T> => {
    const task = handlerChain.then(work, work);
    handlerChain = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  };

  server.setRequestHandler(CallToolRequestSchema, (request) =>
    serialize(async () => {
      const { name, arguments: args } = request.params;
      // After a failed reboot the guest is down; give the next call a
      // fresh boot rather than a permanent "not booted" error. (For
      // restore_snapshot the tool itself re-runs the reboot with the
      // snapshot bytes, so only a plain boot is retried here — and
      // only when the session is down for a NON-restore reason is a
      // plain boot the right recovery; a failed restore leaves the
      // snapshot unapplied, which the error text states.)
      if (!session && name !== "restore_snapshot") {
        log("guest is down; attempting a fresh boot before", name);
        try {
          await boot();
        } catch {
          // bootError is set; the tool call below reports it.
        }
      }
      // `call` reports failure separately: a file or a program can
      // legitimately print text that starts with "Error: ".
      let { text, isError } = await tools.call(name, args ?? {});
      if (name === "take_snapshot" && !isError) {
        // A snapshot stops the guest. Reboot fresh so the server stays
        // usable; the snapshot bytes stay held by the tool set. A
        // failure here is a TOOL result, not a protocol error.
        try {
          await boot();
          text += "\n(the MCP server rebooted the guest fresh; restore_snapshot reboots it from the snapshot)";
        } catch (error) {
          text += `\nError: snapshot saved, but the guest failed to reboot: ${error instanceof Error ? error.message : String(error)}`;
          isError = true;
        }
      }
      return {
        content: [{ type: "text" as const, text }],
        isError,
      };
    }),
  );

  let shuttingDown = false;
  const shutdown = (code: number): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    const current = session;
    session = undefined;
    void (async () => {
      if (current) {
        // Actually dispose the guest (flush, then stop) — bounded, so
        // a wedged guest cannot hang the exit.
        await Promise.race([
          (async () => {
            await current.sync().catch(() => undefined);
            await current.stop().catch(() => undefined);
          })(),
          new Promise((resolve) => setTimeout(resolve, 2000)),
        ]);
      }
      process.exit(code);
    })();
  };
  process.on("SIGINT", () => shutdown(0));
  process.on("SIGTERM", () => shutdown(0));
  // An MCP client that goes away closes the pipe: exit with it instead
  // of lingering as an orphaned server holding a guest.
  process.stdin.on("end", () => shutdown(0));
  process.stdin.on("close", () => shutdown(0));

  await server.connect(new StdioServerTransport());
  log("MCP stdio server ready");
}

main().catch((error: unknown) => {
  log("fatal:", error instanceof Error ? error.message : String(error));
  process.exit(1);
});
