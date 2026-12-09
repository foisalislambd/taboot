import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { archiveToMemoryFs, parseTar } from "../src/tar.js";

function archive(dir: string): Uint8Array {
  const file = path.join(dir, "pack.tar.gz");
  execFileSync("tar", ["-C", dir, "-czf", file, "node_modules"]);
  return new Uint8Array(readFileSync(file));
}

describe("parseTar", () => {
  it("keeps files, symlinks, hardlinks and long paths from a real tar.gz", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "taboot-tar-"));
    try {
      const longDir = path.join(
        dir,
        "node_modules",
        "@scope",
        "a-very-long-package-name-that-exceeds-the-ustar-one-hundred-byte-name-field-by-a-lot",
      );
      mkdirSync(path.join(longDir, "bin"), { recursive: true });
      writeFileSync(path.join(longDir, "readme.txt"), "pack-ok");
      writeFileSync(path.join(dir, "node_modules", "same.txt"), "shared");
      execFileSync("ln", [path.join(dir, "node_modules", "same.txt"), path.join(dir, "node_modules", "same-link.txt")]);
      symlinkSync("../readme.txt", path.join(longDir, "bin", "tool"));
      const fs = await archiveToMemoryFs(archive(dir));
      const longFile =
        "/node_modules/@scope/a-very-long-package-name-that-exceeds-the-ustar-one-hundred-byte-name-field-by-a-lot/readme.txt";
      expect(new TextDecoder().decode(fs.readFile(longFile))).toBe("pack-ok");
      expect(
        fs.readlink(
          "/node_modules/@scope/a-very-long-package-name-that-exceeds-the-ustar-one-hundred-byte-name-field-by-a-lot/bin/tool",
        ),
      ).toBe("../readme.txt");
      expect(new TextDecoder().decode(fs.readFile("/node_modules/same-link.txt"))).toBe("shared");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects an entry that climbs out of the archive", () => {
    const header = new Uint8Array(512);
    const name = "../outside.txt";
    header.set(new TextEncoder().encode(name), 0);
    header.set(new TextEncoder().encode("0000644\0"), 100);
    header.set(new TextEncoder().encode("0000000\0"), 108);
    header.set(new TextEncoder().encode("0000000\0"), 116);
    header.set(new TextEncoder().encode("00000000000\0"), 124);
    header[156] = "0".charCodeAt(0);
    expect(() => parseTar(header)).toThrow(/escapes/);
  });
});
