import { describe, expect, it } from "vitest";
import { DEFAULT_ALLOWLIST, isAllowedHost } from "../src/network.js";

describe("isAllowedHost", () => {
  it("matches exact hosts case-insensitively", () => {
    expect(isAllowedHost("pypi.org", DEFAULT_ALLOWLIST)).toBe(true);
    expect(isAllowedHost("PyPI.org", DEFAULT_ALLOWLIST)).toBe(true);
    expect(isAllowedHost("registry.npmjs.org", DEFAULT_ALLOWLIST)).toBe(true);
  });

  it("matches wildcard suffixes including the bare domain", () => {
    expect(isAllowedHost("deb.debian.org", DEFAULT_ALLOWLIST)).toBe(true);
    expect(isAllowedHost("ftp.us.debian.org", DEFAULT_ALLOWLIST)).toBe(true);
    expect(isAllowedHost("debian.org", DEFAULT_ALLOWLIST)).toBe(true);
  });

  it("refuses unlisted and lookalike hosts", () => {
    expect(isAllowedHost("example.com", DEFAULT_ALLOWLIST)).toBe(false);
    expect(isAllowedHost("evil-debian.org", DEFAULT_ALLOWLIST)).toBe(false);
    expect(isAllowedHost("debian.org.evil.com", DEFAULT_ALLOWLIST)).toBe(false);
    expect(isAllowedHost("", DEFAULT_ALLOWLIST)).toBe(false);
  });

  it("an empty allowlist allows nothing", () => {
    expect(isAllowedHost("pypi.org", [])).toBe(false);
  });
});
