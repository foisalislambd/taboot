# @taboot/mcp

An MCP (Model Context Protocol) stdio server that boots a real Linux guest — Taboot, powered by the `unkernel` kernel — in Node, and exposes the `@taboot/kernel` agent tools over MCP. Point Claude Code or any MCP client at it and the model gets a full Linux sandbox: project files, shell commands, dev servers, snapshots.

Taboot ships no built-in AI; this package is how you plug yours in. See [docs/AI.md](https://github.com/foisalislambd/taboot/blob/main/docs/AI.md) for the whole bring-your-own-AI story.

## Tools exposed

`list_files`, `read_file`, `write_file`, `delete_file`, `run_command` (time-boxed, output-capped), `run_file`, `fetch_guest` (HTTP to a server inside the guest), `take_snapshot`, `restore_snapshot`. These are exactly the tools from `createAgentTools` in `@taboot/kernel`.

## Client configuration

Claude Code:

```sh
claude mcp add taboot -- npx -y @taboot/mcp
```

Any MCP client (JSON config):

```json
{
  "mcpServers": {
    "taboot": {
      "command": "npx",
      "args": ["-y", "@taboot/mcp"],
      "env": { "TABOOT_DISTRO": "alpine" }
    }
  }
}
```

## Configuration (environment)

| Variable | Meaning |
|---|---|
| `TABOOT_DISTRO` | `alpine` (default) or `debian` to fetch the named image (case-insensitive), or a local path / https URL to an `.erofs` image used directly. |
| `TABOOT_MEMORY_MB` | Guest RAM in MiB, an integer between 128 and 16384. |
| `TABOOT_WISP_URL` | `ws://` or `wss://` URL of a Wisp server (see `@taboot/wisp`) for real guest networking. Unset = no network. Invalid values fail startup with a clear error. |
| `TABOOT_PERSIST_DISK` | `1` (also `true`/`yes`) asks for a persistent data disk across boots. Default off in Node. Note: data disks are browser stores (OPFS/IndexedDB) in the SDK, so in Node the request currently degrades — loudly, via a stderr warning — to no data disk. |
| `TABOOT_BOOT_TIMEOUT_MS` | Deadline for a guest boot/reboot in ms (integer ≥ 1000, default 180000). A stalled boot fails instead of hanging the server. |

## Notes

- The guest boots when the server starts (a few seconds); all logging goes to stderr — stdout is the MCP protocol channel.
- Taking a snapshot stops the guest (a stopped snapshot is the reliable kind); the server reboots it fresh right away, and `restore_snapshot` reboots it from the snapshot bytes.
- The project files start empty; the model creates them with `write_file`, or a wrapping application pre-seeds them through `@taboot/kernel` instead.

## Development

```sh
npm test -w @taboot/mcp   # builds, boots a guest, and runs a real MCP handshake + tools/call check
```

## License

MIT.
