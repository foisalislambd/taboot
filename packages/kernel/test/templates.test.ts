import { describe, expect, it } from "vitest";
import { runPlanFor } from "../src/language.js";
import { TEMPLATES, templateById } from "../src/templates.js";

describe("templates", () => {
  it("ships the offline samples", () => {
    expect(TEMPLATES.map((t) => t.id)).toEqual([
      "python",
      "javascript",
      "lua",
      "shell",
      "awk",
      "typescript",
      "node",
      "express",
      "vite",
      "vite-react",
      "vite-vue",
      "vite-svelte",
      "next",
      "go",
      "static",
    ]);
  });

  it("every template contains its main file", () => {
    for (const t of TEMPLATES) {
      expect(t.files[t.mainFile], `${t.id} main file`).toBeDefined();
    }
  });

  it("runnable templates have a run plan or an explicit command", () => {
    for (const t of TEMPLATES) {
      if (t.id === "static") {
        expect(runPlanFor(`/work/${t.mainFile}`)).toBeNull();
        expect(t.server).toBeNull();
        continue;
      }
      if (t.server) {
        expect(t.server.port, t.id).toBeGreaterThan(0);
        expect(t.server.command.length, t.id).toBeGreaterThan(0);
        continue;
      }
      const planned = t.run ?? runPlanFor(`/work/${t.mainFile}`);
      expect(planned, t.id).toBeTruthy();
    }
  });

  it("bundled runtimes name a same-origin asset", () => {
    for (const t of TEMPLATES) {
      if (!t.runtime) continue;
      expect(t.runtime.bin).toMatch(/^[a-z0-9]+$/);
      expect(t.runtime.asset).toMatch(/^[a-z0-9]+$/);
    }
    expect(templateById("python")!.runtime?.bin).toBe("python3");
    expect(templateById("javascript")!.run).toContain("qjs");
    expect(templateById("node")!.runtime?.bin).toBe("node");
    expect(templateById("node")!.server?.port).toBe(8000);
    expect(templateById("go")!.packs?.[0]?.path).toContain("/go/bin");
    expect(templateById("shell")!.runtime).toBeUndefined();
    expect(templateById("awk")!.runtime).toBeUndefined();
    for (const t of TEMPLATES) {
      for (const pack of t.packs ?? []) {
        expect(pack.asset, t.id).toMatch(/^[a-z0-9][a-z0-9.-]+$/);
        expect(pack.asset, t.id).not.toContain("..");
        expect(pack.dest.startsWith("/tmp/"), t.id).toBe(true);
      }
    }
  });

  it("the static template references files that exist", () => {
    const stat = templateById("static")!;
    expect(stat.files["index.html"]).toContain("style.css");
    expect(stat.files["index.html"]).toContain("main.js");
    expect(stat.files["style.css"]).toBeDefined();
    expect(stat.files["main.js"]).toBeDefined();
  });
});
