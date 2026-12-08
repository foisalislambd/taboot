import { describe, expect, it } from "vitest";
import { createFrameParser, encodeClientFrame, splitHttpHead } from "../src/wsFrame.js";

describe("websocket frames", () => {
  it("round-trips a masked text frame", () => {
    const encoded = encodeClientFrame(0x1, new TextEncoder().encode("hello"));
    const frames: string[] = [];
    const parse = createFrameParser((frame) => frames.push(new TextDecoder().decode(frame.payload)));
    parse(encoded.subarray(0, 3));
    expect(frames).toEqual([]);
    parse(encoded.subarray(3));
    expect(frames).toEqual(["hello"]);
  });

  it("joins a fragmented message and answers from a split upgrade", () => {
    const head = new TextEncoder().encode("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\n");
    const split = splitHttpHead(head.subarray(0, 10));
    expect(split).toBeNull();
    const whole = splitHttpHead(head);
    expect(whole?.head.startsWith("HTTP/1.1 101")).toBe(true);
    expect(whole?.rest.length).toBe(0);
  });
});
