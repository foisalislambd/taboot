import { describe, expect, it } from "vitest";
import { ProjectFiles, coerceProjectTree, isGeneratedProjectPath } from "../src/files.js";

describe("ProjectFiles", () => {
  it("writes, reads and lists files", () => {
    const files = new ProjectFiles({ "main.py": "print('hi')\n", "src/util.py": "x = 1\n" });
    expect(files.readText("main.py")).toBe("print('hi')\n");
    expect(files.listFiles()).toEqual(["main.py", "src/util.py"]);
    files.writeText("new.txt", "hello");
    expect(files.listFiles()).toContain("new.txt");
    files.remove("new.txt");
    expect(files.readText("new.txt")).toBeUndefined();
  });

  it("round-trips binary files marked with @@b64", () => {
    const png = new Uint8Array([137, 80, 78, 71, 0, 1, 2]);
    const files = new ProjectFiles({ "assets/hero.png": "@@b64:" + Buffer.from(png).toString("base64"), "src/main.js": "ok" });
    const raw = files.fs.readFile("/assets/hero.png");
    expect(Array.from(raw)).toEqual(Array.from(png));
    const copy = new ProjectFiles(files.toTree());
    expect(Array.from(copy.fs.readFile("/assets/hero.png"))).toEqual(Array.from(png));
    expect(copy.readText("src/main.js")).toBe("ok");
  });

  it("round-trips through toTree/replaceAll", () => {
    const files = new ProjectFiles({ "a.txt": "1", "dir/b.txt": "2" });
    const tree = files.toTree();
    const copy = new ProjectFiles(tree);
    expect(copy.listFiles()).toEqual(files.listFiles());
    expect(copy.readText("dir/b.txt")).toBe("2");
  });

  it("coerceProjectTree drops escapes, non-strings and non-objects", () => {
    expect(coerceProjectTree(null)).toEqual({});
    expect(coerceProjectTree(["nope"])).toEqual({});
    expect(
      coerceProjectTree({
        "main.py": "print(1)\n",
        "../etc/passwd": "no",
        "ok.txt": 1,
        "dir/a.txt": "yes",
      }),
    ).toEqual({ "main.py": "print(1)\n", "dir/a.txt": "yes" });
  });

  it("hides staged runtime files from the project listing", () => {
    const files = new ProjectFiles({ "main.py": "print(1)\n" });
    files.fs.writeFile("/.taboot/python3", new Uint8Array([1, 2, 3]));
    expect(files.listFiles()).toEqual(["main.py"]);
    expect(files.toTree()).toEqual({ "main.py": "print(1)\n" });
  });

  it("hides dev-server output from the project listing", () => {
    const files = new ProjectFiles({ "app/page.tsx": "export default function Page() { return null }\n" });
    files.fs.mkdirp("/.next/cache");
    files.fs.writeFile("/.next/cache/webpack.js", "compiled");
    files.fs.writeFile("/next-env.d.ts", "/// <reference types=\"next\" />\n");
    files.fs.writeFile("/vite.config.ts.timestamp-1.js", "export {}\n");
    expect(files.listFiles()).toEqual(["app/page.tsx"]);
    expect(isGeneratedProjectPath("/.next/cache/webpack.js")).toBe(true);
    expect(isGeneratedProjectPath("/next-env.d.ts")).toBe(true);
    expect(isGeneratedProjectPath("app/page.tsx")).toBe(false);
  });

  it("rejects paths that escape the project", () => {
    const files = new ProjectFiles();
    expect(() => files.writeText("../evil.txt", "x")).toThrow();
  });

  it("rejects empty paths and normalizes dot segments", () => {
    const files = new ProjectFiles();
    expect(() => files.writeText("", "x")).toThrow(/empty/);
    expect(() => files.remove("")).toThrow(/empty/);
    files.writeText("./a/./b.txt", "x");
    expect(files.readText("a/b.txt")).toBe("x");
  });

  it("replaceAll removes stale directories and allows dir-to-file transitions", () => {
    const files = new ProjectFiles({ "a/b.txt": "1", "keep.txt": "k" });
    files.replaceAll({ a: "now a file" });
    expect(files.listFiles()).toEqual(["a"]);
    expect(files.readText("a")).toBe("now a file");
  });

  it("remove deletes directories recursively", () => {
    const files = new ProjectFiles({ "d/e/f.txt": "1" });
    files.remove("d");
    expect(files.listFiles()).toEqual([]);
  });
});
