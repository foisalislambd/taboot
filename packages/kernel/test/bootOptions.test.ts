import { describe, expect, it } from "vitest";
import { resolveDistroSource } from "../src/session.js";

const ALPINE_SHA = "562fe5903b78ff621cb06ba89c16a07a62eb951fbbad3a2873975a09541c28bc";

describe("resolveDistroSource", () => {
  it("passes a plain path or URL through when no disk options are set", () => {
    expect(resolveDistroSource({ distro: "/distros/alpine.erofs" })).toBe("/distros/alpine.erofs");
    expect(resolveDistroSource({ distro: "https://example.test/alpine.erofs" })).toBe(
      "https://example.test/alpine.erofs",
    );
    expect(resolveDistroSource({ distro: "/tmp/alpine.erofs" })).toBe("/tmp/alpine.erofs");
  });

  it("does not treat a Node filesystem path as an HTTP disk", () => {
    expect(
      resolveDistroSource({
        distro: "/tmp/alpine.erofs",
        distroSha256: ALPINE_SHA,
        ignoreValidator: true,
      }),
    ).toEqual({
      kind: "file",
      path: "/tmp/alpine.erofs",
      sha256: ALPINE_SHA,
    });
  });

  it("builds an HTTP disk spec for browser URLs with sha256, ignoreValidator and cacheTurns", () => {
    expect(
      resolveDistroSource({
        distro: "/taboot/distros/alpine.erofs",
        distroSha256: ALPINE_SHA,
        ignoreValidator: true,
        cacheTurns: true,
      }),
    ).toEqual({
      kind: "http",
      url: "/taboot/distros/alpine.erofs",
      sha256: ALPINE_SHA,
      ignoreValidator: true,
      cacheTurns: true,
    });
    expect(
      resolveDistroSource({
        distro: "blob:https://example.test/1",
        cacheTurns: false,
      }),
    ).toEqual({
      kind: "http",
      url: "blob:https://example.test/1",
      sha256: undefined,
      ignoreValidator: undefined,
      cacheTurns: false,
    });
  });

  it("builds a file disk spec for a Node path when a sha256 stamp is set", () => {
    expect(
      resolveDistroSource({
        distro: "/home/me/.cache/unkernel/alpine.erofs",
        distroSha256: ALPINE_SHA,
      }),
    ).toEqual({
      kind: "file",
      path: "/home/me/.cache/unkernel/alpine.erofs",
      sha256: ALPINE_SHA,
    });
  });

  it("rejects a distroSha256 that is not a hex SHA-256", () => {
    expect(() => resolveDistroSource({ distro: "/x", distroSha256: "abc" })).toThrow(/SHA-256/);
    expect(() => resolveDistroSource({ distro: "/x", distroSha256: "g".repeat(64) })).toThrow(/SHA-256/);
  });
});
