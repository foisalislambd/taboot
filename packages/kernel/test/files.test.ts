import { describe, expect, it } from "vitest";
import { ProjectFiles } from "../src/files.js";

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

  it("round-trips through toTree/replaceAll", () => {
    const files = new ProjectFiles({ "a.txt": "1", "dir/b.txt": "2" });
    const tree = files.toTree();
    const copy = new ProjectFiles(tree);
    expect(copy.listFiles()).toEqual(files.listFiles());
    expect(copy.readText("dir/b.txt")).toBe("2");
  });

  it("rejects paths that escape the project", () => {
    const files = new ProjectFiles();
    expect(() => files.writeText("../evil.txt", "x")).toThrow();
  });
});
