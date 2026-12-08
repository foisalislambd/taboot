/**
 * WebSocket framing for the preview bridge. The browser cannot open a
 * socket into the guest, so the page speaks this codec on the guest's
 * TCP connection and the iframe only sees a WebSocket-shaped object.
 */

export interface ParsedFrame {
  opcode: number;
  payload: Uint8Array;
}

function concat(left: Uint8Array, right: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(left.length + right.length);
  out.set(left, 0);
  out.set(right, left.length);
  return out;
}

/** A masked client frame (opcode 1 text, 2 binary, 8 close, 9 ping, 10 pong). */
export function encodeClientFrame(opcode: number, payload: Uint8Array): Uint8Array {
  const mask = new Uint8Array(4);
  crypto.getRandomValues(mask);
  const len = payload.length;
  const headerLen = len < 126 ? 2 : len < 65536 ? 4 : 10;
  const out = new Uint8Array(headerLen + 4 + len);
  out[0] = 0x80 | (opcode & 0x0f);
  if (len < 126) {
    out[1] = 0x80 | len;
  } else if (len < 65536) {
    out[1] = 0x80 | 126;
    out[2] = (len >> 8) & 0xff;
    out[3] = len & 0xff;
  } else {
    out[1] = 0x80 | 127;
    new DataView(out.buffer).setUint32(6, len);
  }
  out.set(mask, headerLen);
  for (let i = 0; i < len; i++) out[headerLen + 4 + i] = payload[i]! ^ mask[i & 3]!;
  return out;
}

/**
 * Parse server frames (unmasked, or masked). Continuation frames are
 * joined. The returned function consumes each TCP chunk.
 */
export function createFrameParser(onFrame: (frame: ParsedFrame) => void): (chunk: Uint8Array) => void {
  let buf = new Uint8Array(0);
  let fragments: Uint8Array[] = [];
  let fragmentOpcode = 0;
  return (chunk) => {
    buf = concat(buf, chunk);
    for (;;) {
      if (buf.length < 2) return;
      const opcode = buf[0]! & 0x0f;
      const fin = (buf[0]! & 0x80) !== 0;
      let len = buf[1]! & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = (buf[2]! << 8) | buf[3]!;
        offset = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        const hi = new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getUint32(2);
        const lo = new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getUint32(6);
        if (hi !== 0 || lo > 8_000_000) throw new Error("WebSocket frame is too large");
        len = lo;
        offset = 10;
      }
      const masked = (buf[1]! & 0x80) !== 0;
      if (buf.length < offset + (masked ? 4 : 0) + len) return;
      const mask = masked ? buf.subarray(offset, offset + 4) : null;
      if (masked) offset += 4;
      const payload = buf.slice(offset, offset + len);
      if (mask) {
        for (let i = 0; i < payload.length; i++) payload[i] = payload[i]! ^ mask[i & 3]!;
      }
      buf = buf.subarray(offset + len);
      if (opcode === 0) {
        fragments.push(payload);
        if (fin) {
          onFrame({ opcode: fragmentOpcode, payload: fragments.reduce(concat, new Uint8Array()) });
          fragments = [];
        }
        continue;
      }
      if (!fin) {
        fragmentOpcode = opcode;
        fragments = [payload];
        continue;
      }
      onFrame({ opcode, payload });
    }
  };
}

/** Split an HTTP upgrade response into its header and the following bytes. */
export function splitHttpHead(bytes: Uint8Array): { head: string; rest: Uint8Array } | null {
  for (let i = 0; i + 3 < bytes.length; i++) {
    if (bytes[i] === 13 && bytes[i + 1] === 10 && bytes[i + 2] === 13 && bytes[i + 3] === 10) {
      return {
        head: new TextDecoder().decode(bytes.subarray(0, i)),
        rest: bytes.slice(i + 4),
      };
    }
  }
  return null;
}
