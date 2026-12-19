import { describe, expect, it } from "vitest";
import { TabootSession, bootShape, guestFetchUrl, networkNeedsPolicy } from "../src/session.js";

// The disk-backend rule is the round-1 critical fix: an allowlisted
// (policy) boot is forced inline, and an inline boot must get the
// IndexedDB disk — an OPFS spec would silently degrade to a throwaway
// in-memory disk and persistence would vanish. These tests pin the
// effective shape for every combination so the rule cannot regress.
describe("bootShape: effective worker flag and disk backend", () => {
  it("defaults to a worker boot with the OPFS disk", () => {
    expect(bootShape({})).toEqual({ worker: true, diskBackend: "opfs" });
    expect(bootShape({ network: { mode: "off" } })).toEqual({ worker: true, diskBackend: "opfs" });
  });

  it("an inline boot gets the IndexedDB disk", () => {
    expect(bootShape({ worker: false })).toEqual({ worker: false, diskBackend: "idb" });
  });

  it("an allowlisted wisp boot is forced inline with the IndexedDB disk", () => {
    // Allowlist omitted -> the default allowlist applies -> policy.
    expect(bootShape({ network: { mode: "wisp", servers: "wss://wisp.example/" } })).toEqual({
      worker: false,
      diskBackend: "idb",
    });
    expect(
      bootShape({ network: { mode: "wisp", servers: "wss://wisp.example/", allowlist: ["npmjs.org"] } }),
    ).toEqual({ worker: false, diskBackend: "idb" });
  });

  it("an explicitly empty allowlist means no policy: the worker boot survives", () => {
    expect(
      bootShape({ network: { mode: "wisp", servers: "wss://wisp.example/", allowlist: [] } }),
    ).toEqual({ worker: true, diskBackend: "opfs" });
  });

  it("guestFetchUrl stays on loopback and rejects retargeting", () => {
    expect(guestFetchUrl(8000, "/")).toBe("http://localhost:8000/");
    expect(guestFetchUrl(8000, "health")).toBe("http://localhost:8000/health");
    expect(guestFetchUrl(8000, "@evil.example/x")).toBe("http://localhost:8000/@evil.example/x");
    expect(guestFetchUrl(80, "/")).toBe("http://localhost/");
    expect(() => guestFetchUrl(0, "/")).toThrow(/1-65535/);
    expect(() => guestFetchUrl(1.5, "/")).toThrow(/1-65535/);
    expect(() => guestFetchUrl(8000, "/\n")).toThrow(/not a valid path/);
    expect(() => guestFetchUrl(8000, "/\0x")).toThrow(/not a valid path/);
  });

  it("networkNeedsPolicy matches the same rule", () => {
    expect(networkNeedsPolicy({ mode: "wisp", servers: "wss://x/" })).toBe(true);
    expect(networkNeedsPolicy({ mode: "wisp", servers: "wss://x/", allowlist: ["a"] })).toBe(true);
    expect(networkNeedsPolicy({ mode: "wisp", servers: "wss://x/", allowlist: [] })).toBe(false);
  });

  it("boot rejects zram together with zswap before starting a kernel", async () => {
    await expect(
      TabootSession.boot({ distro: "/unused", zram: true, zswap: true, persistentDisk: false }),
    ).rejects.toThrow(/zram and zswap/);
  });
});

