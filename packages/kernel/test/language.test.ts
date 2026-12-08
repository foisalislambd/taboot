import { describe, expect, it } from "vitest";
import { detectLanguage, fileExtension, isRunnable, runPlanFor } from "../src/language.js";

describe("detectLanguage", () => {
  it("detects common languages by extension", () => {
    expect(detectLanguage("main.py").id).toBe("python");
    expect(detectLanguage("src/index.js").id).toBe("node");
    expect(detectLanguage("app.ts").id).toBe("typescript");
    expect(detectLanguage("main.go").id).toBe("go");
    expect(detectLanguage("lib.rs").id).toBe("rust");
    expect(detectLanguage("index.html").id).toBe("static");
  });

  it("is case-insensitive and handles unknown files", () => {
    expect(detectLanguage("MAIN.PY").id).toBe("python");
    expect(detectLanguage("notes.unknownext").id).toBe("unknown");
    expect(detectLanguage("LICENSE").id).toBe("unknown");
  });

  it("fileExtension extracts the extension", () => {
    expect(fileExtension("a/b/c.test.ts")).toBe("ts");
    expect(fileExtension("noext")).toBe("");
    expect(fileExtension(".gitignore")).toBe("");
  });
});

describe("runPlanFor", () => {
  it("maps python and node files to direct exec plans", () => {
    expect(runPlanFor("/work/main.py")).toEqual({
      kind: "exec",
      file: "python3",
      args: ["/work/main.py"],
      label: "python3 /work/main.py",
    });
    expect(runPlanFor("/work/index.js")?.kind).toBe("exec");
    expect(runPlanFor("/work/index.js")).toMatchObject({ file: "node" });
  });

  it("compiles then runs C and Rust through the shell", () => {
    const c = runPlanFor("/work/main.c");
    expect(c?.kind).toBe("shell");
    if (c?.kind === "shell") expect(c.command).toContain("cc '/work/main.c'");
    const rs = runPlanFor("/work/main.rs");
    expect(rs?.kind).toBe("shell");
    if (rs?.kind === "shell") expect(rs.command).toContain("rustc '/work/main.rs'");
  });

  it("returns null for non-runnable files", () => {
    expect(runPlanFor("/work/index.html")).toBeNull();
    expect(runPlanFor("/work/style.css")).toBeNull();
    expect(runPlanFor("/work/data.json")).toBeNull();
    expect(isRunnable("/work/main.py")).toBe(true);
    expect(isRunnable("/work/index.html")).toBe(false);
  });
});
