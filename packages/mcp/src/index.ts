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
 *                        named image, or a local path / https URL to an
 *                        .erofs image used directly.
 * - TABOOT_MEMORY_MB     Guest RAM in MiB (default: SDK default).
 * - TABOOT_WISP_URL      wss:// URL of a Wisp server for real guest
 *                        networking (see @taboot/wisp). Unset = no
 *                        network (the SDK's "off" mode).
 * - TABOOT_PERSIST_DISK  "1" to keep a persistent data disk across
 *                        boots. Default off in Node.
 */

const log = (...args: unknown[]): void => {
  console.error("[taboot-mcp]", ...args);
};

function memoryMb(): number | undefined {
  const raw = process.env.TABOOT_MEMORY_MB;
  if (!raw) return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`TABOOT_MEMORY_MB must be a positive number, got "${raw}"`);
  }
  return value;
}

async function resolveDistro(): Promise<string> {
  const spec = process.env.TABOOT_DISTRO ?? "alpine";
  if (spec === "alpine" || spec === "debian") {
    return fetchDistro(spec);
  }
  return spec; // a local path or https URL, used as-is
}

async function main(): Promise<void> {
  const distro = await resolveDistro();
  const memory = memoryMb();
  const wispUrl = process.env.TABOOT_WISP_URL;
  const network: NetworkConfig = wispUrl ? { mode: "wisp", servers: [wispUrl] } : { mode: "off" };
  const persistentDisk = process.env.TABOOT_PERSIST_DISK === "1";
  // One ProjectFiles instance for the server's lifetime: reboots
  // (restore_snapshot) re-mount the same project.
  const files = new ProjectFiles();

  let session: TabootSession | undefined;
  const boot = async (restore?: Uint8Array): Promise<void> => {
    session = await TabootSession.boot({
      distro,
      files,
      worker: false,
      persistentDisk,
      network,
      ...(memory ? { memoryMb: memory } : {}),
      ...(restore ? { restore } : {}),
      log: (line) => log(line),
    });
  };

  log("booting guest…");
  await boot();
  log("guest is up");

  const tools = createAgentTools(() => {
    if (!session) throw new Error("guest is not booted");
    return session;
  }, {
    reboot: async (bytes) => {
      await session?.stop().catch(() => undefined);
      await boot(bytes);
    },
  });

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

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    const text = await tools.execute(name, args ?? {});
    let out = text;
    if (name === "take_snapshot" && !text.startsWith("Error")) {
      // A snapshot stops the guest. Reboot fresh so the server stays
      // usable; the snapshot bytes stay held by the tool set.
      await session?.stop().catch(() => undefined);
      await boot();
      out += "\n(the MCP server rebooted the guest fresh; restore_snapshot reboots it from the snapshot)";
    }
    return {
      content: [{ type: "text" as const, text: out }],
      isError: text.startsWith("Error"),
    };
  });

  const shutdown = (code: number): void => {
    void session?.stop().catch(() => undefined);
    process.exit(code);
  };
  process.on("SIGINT", () => shutdown(0));
  process.on("SIGTERM", () => shutdown(0));

  await server.connect(new StdioServerTransport());
  log("MCP stdio server ready");
}

main().catch((error: unknown) => {
  log("fatal:", error instanceof Error ? error.message : String(error));
  process.exit(1);
});
