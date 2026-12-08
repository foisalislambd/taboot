import { describe, expect, it } from "vitest";
import { detectLanguage, fileExtension, isRunnable, planForShebang, runPlanFor, shellPlan, withPathPrefix } from "../src/language.js";

describe("detectLanguage", () => {
  it("detects common languages by extension", () => {
    expect(detectLanguage("main.py").id).toBe("python");
    expect(detectLanguage("src/index.js").id).toBe("node");
    expect(detectLanguage("app.ts").id).toBe("typescript");
    expect(detectLanguage("main.go").id).toBe("go");
    expect(detectLanguage("main.lua").id).toBe("lua");
    expect(detectLanguage("freq.awk").id).toBe("awk");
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

  it("runs lua and awk", () => {
    expect(runPlanFor("/work/main.lua")).toMatchObject({ kind: "exec", file: "lua" });
    expect(runPlanFor("/work/freq.awk")).toMatchObject({ kind: "exec", file: "awk", args: ["-f", "/work/freq.awk"] });
  });

  it("withPathPrefix keeps $PATH expandable and quotes arguments", () => {
    const prefixed = withPathPrefix(runPlanFor("/work/freq.awk")!, "/tmp/taboot-bin");
    expect(prefixed).toEqual({
      kind: "shell",
      command: `PATH="/tmp/taboot-bin:$PATH" awk '-f' '/work/freq.awk'`,
      label: "awk -f /work/freq.awk",
    });
    const custom = withPathPrefix(shellPlan("qjs '/work/main.js'"), "/tmp/taboot-bin");
    expect(custom.kind === "shell" && custom.command.startsWith('PATH="/tmp/taboot-bin:$PATH" qjs ')).toBe(true);
  });

  it("returns null for non-runnable files", () => {
    expect(runPlanFor("/work/index.html")).toBeNull();
    expect(runPlanFor("/work/style.css")).toBeNull();
    expect(runPlanFor("/work/data.json")).toBeNull();
    expect(isRunnable("/work/main.py")).toBe(true);
    expect(isRunnable("/work/index.html")).toBe(false);
  });

  it("does not treat Makefiles, Dockerfiles or C headers as runnable programs", () => {
    expect(detectLanguage("Makefile").id).toBe("makefile");
    expect(detectLanguage("Makefile").monacoLanguage).toBe("makefile");
    expect(detectLanguage("Dockerfile").id).toBe("dockerfile");
    expect(runPlanFor("/work/Makefile")).toBeNull();
    expect(runPlanFor("/work/Dockerfile")).toBeNull();
    expect(isRunnable("/work/Makefile")).toBe(false);
    expect(runPlanFor("/work/util.h")).toBeNull();
    expect(detectLanguage("util.h").id).toBe("c");
  });

  it("detects .mts/.cts as TypeScript", () => {
    expect(detectLanguage("mod.mts").id).toBe("typescript");
    expect(detectLanguage("mod.cts").id).toBe("typescript");
  });

  it("gives C and Rust runs unique output paths", () => {
    const a = runPlanFor("/work/main.c");
    const b = runPlanFor("/work/main.c");
    if (a?.kind === "shell" && b?.kind === "shell") {
      expect(a.command).not.toBe(b.command);
    } else {
      throw new Error("expected shell plans");
    }
  });
});

describe("planForShebang", () => {
  it("maps known interpreters, including via env", () => {
    expect(planForShebang("#!/usr/bin/env python3", "/work/tool")).toMatchObject({ file: "python3" });
    // env assignments precede the program: `env FOO=bar python3`.
    expect(planForShebang("#!/usr/bin/env FOO=bar python3", "/work/tool")).toMatchObject({ file: "python3" });
    expect(planForShebang("#!/usr/bin/env -S FOO=bar node", "/work/tool")).toMatchObject({ file: "node" });
    expect(planForShebang("#!/bin/bash", "/work/tool")).toMatchObject({ file: "bash" });
    expect(planForShebang("#!/usr/bin/env -S node --experimental-strip-types", "/work/tool")).toMatchObject({
      file: "node",
    });
  });

  it("returns null for non-shebangs and unknown interpreters", () => {
    expect(planForShebang("print('hi')", "/work/tool")).toBeNull();
    expect(planForShebang("#!/usr/bin/env perl", "/work/tool")).toBeNull();
    expect(planForShebang("", "/work/tool")).toBeNull();
  });
});
