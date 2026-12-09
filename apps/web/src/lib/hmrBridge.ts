import { createFrameParser, encodeClientFrame, splitHttpHead, type GuestSocket, type TabootSession } from "@taboot/kernel";

const CHANNEL = "taboot-hmr";

let session: TabootSession | null = null;
let activePort: number | null = null;
let listening = false;

/** Which guest port the preview is allowed to open a socket to. */
export function setHmrPort(port: number | null): void {
  activePort = port;
}

interface Bridge {
  send: (data: string) => void;
  close: () => void;
}

/**
 * Carry the preview iframe's WebSockets over the guest's TCP port.
 * Vite and Next speak their normal HMR protocol; only the transport is ours.
 */
export function bindHmrBridge(next: TabootSession | null): void {
  session = next;
  if (listening || typeof window === "undefined" || typeof BroadcastChannel === "undefined") return;
  listening = true;
  const channel = new BroadcastChannel(CHANNEL);
  const bridges = new Map<string, Bridge>();
  channel.onmessage = (event: MessageEvent) => {
    const data = event.data as {
      type?: string;
      id?: string;
      guestPort?: number;
      path?: string;
      protocol?: string;
      data?: string;
    } | null;
    if (!data?.id) return;
    if (data.type === "open") {
      const current = session;
      const port = data.guestPort;
      if (!current || port == null || port !== activePort || !data.path) {
        channel.postMessage({ id: data.id, type: "error" });
        channel.postMessage({ id: data.id, type: "close", code: 1006, reason: "preview is not serving" });
        return;
      }
      const id = data.id;
      void openSocket(
        current,
        port,
        data.path,
        data.protocol || "",
        {
          onOpen: (protocol) => channel.postMessage({ id, type: "open", protocol }),
          onText: (text) => {
            channel.postMessage({ id, type: "message", data: text });
            noteHmr(text);
          },
          onClose: (reason) => {
            bridges.delete(id);
            channel.postMessage({ id, type: "close", code: 1000, reason });
          },
          onError: () => channel.postMessage({ id, type: "error" }),
        },
        (bridge) => {
          bridges.set(id, bridge);
        },
      ).catch(() => {
        bridges.delete(id);
        channel.postMessage({ id, type: "error" });
        channel.postMessage({ id, type: "close", code: 1011, reason: "guest socket failed" });
      });
      return;
    }
    const bridge = bridges.get(data.id);
    if (!bridge) return;
    if (data.type === "send" && typeof data.data === "string") bridge.send(data.data);
    if (data.type === "close") bridge.close();
  };
}

function noteHmr(text: string): void {
  if (text.includes('"type":"ping"') || text.includes('"type":"pong"')) return;
  // A full-reload request is not a hot update. The preview still reloads
  // when the user edits a file.
  if (text.includes("serverComponentChanges") || text.includes('"reloadPage"')) return;
  window.dispatchEvent(new CustomEvent("taboot-hmr"));
}

interface SocketEvents {
  onOpen: (protocol: string) => void;
  onText: (text: string) => void;
  onClose: (reason: string) => void;
  onError: () => void;
}

async function openSocket(
  current: TabootSession,
  port: number,
  path: string,
  protocol: string,
  events: SocketEvents,
  register: (bridge: Bridge) => void,
): Promise<void> {
  const socket: GuestSocket = await current.connectGuest(port);
  const writer = socket.writable.getWriter();
  const reader = socket.readable.getReader();
  const keyBytes = new Uint8Array(16);
  crypto.getRandomValues(keyBytes);
  let binary = "";
  for (const byte of keyBytes) binary += String.fromCharCode(byte);
  const key = btoa(binary);
  const lines = [
    `GET ${path.startsWith("/") ? path : `/${path}`} HTTP/1.1`,
    `Host: 127.0.0.1:${port}`,
    "Upgrade: websocket",
    "Connection: Upgrade",
    `Sec-WebSocket-Key: ${key}`,
    "Sec-WebSocket-Version: 13",
    `Origin: http://127.0.0.1:${port}`,
  ];
  if (protocol) lines.push(`Sec-WebSocket-Protocol: ${protocol}`);
  const encoder = new TextEncoder();
  await writer.write(encoder.encode(`${lines.join("\r\n")}\r\n\r\n`));

  let pending = new Uint8Array(0);
  const readMore = async (): Promise<Uint8Array> => {
    const chunk = await reader.read();
    if (chunk.done) return pending;
    const next = new Uint8Array(pending.length + chunk.value.length);
    next.set(pending, 0);
    next.set(chunk.value, pending.length);
    pending = next;
    return pending;
  };
  let head: string | null = null;
  let rest = new Uint8Array(0);
  for (let attempt = 0; attempt < 50 && head == null; attempt++) {
    await readMore();
    const split = splitHttpHead(pending);
    if (split) {
      head = split.head;
      rest = new Uint8Array(split.rest);
      pending = new Uint8Array(0);
    }
  }
  if (!head || !/^HTTP\/1\.[01] 101\b/.test(head)) {
    const reason = head ? head.split("\r\n")[0] : "no websocket upgrade";
    const log = ((window as Window & { __tabootHmrLog?: string[] }).__tabootHmrLog ??= []);
    log.push(`${path} ${reason}`);
    console.info("[taboot-hmr]", path, reason);
    events.onError();
    await socket.close().catch(() => undefined);
    throw new Error(reason);
  }
  const accepted = /sec-websocket-protocol:\s*([^\r]+)/i.exec(head)?.[1]?.trim() || protocol;
  let closed = false;
  const finish = (reason: string) => {
    if (closed) return;
    closed = true;
    events.onClose(reason);
    void socket.close().catch(() => undefined);
  };
  let chain = Promise.resolve();
  const enqueue = (bytes: Uint8Array) => {
    chain = chain.then(() => writer.write(bytes)).catch(() => finish("write failed"));
  };
  register({
    send: (data: string) => {
      enqueue(encodeClientFrame(0x1, encoder.encode(data)));
    },
    close: () => {
      enqueue(encodeClientFrame(0x8, new Uint8Array()));
      finish("closed");
    },
  });
  events.onOpen(accepted);

  const parser = createFrameParser((frame) => {
    // Dev servers sometimes send JSON as a binary frame. The iframe only
    // has a text onmessage, so deliver both as text.
    if (frame.opcode === 0x1 || frame.opcode === 0x2) events.onText(new TextDecoder().decode(frame.payload));
    else if (frame.opcode === 0x9) enqueue(encodeClientFrame(0xa, frame.payload));
    else if (frame.opcode === 0x8) finish("server closed");
  });
  if (rest.length) parser(rest);
  void (async () => {
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) {
          finish("eof");
          return;
        }
        parser(chunk.value);
      }
    } catch {
      finish("read failed");
    }
  })();
}
