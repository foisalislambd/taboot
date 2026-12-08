import { describe, expect, it } from "vitest";
import { runPlanFor } from "../src/language.js";
import { TEMPLATES, templateById } from "../src/templates.js";

describe("templates", () => {
  it("ships the offline samples", () => {
    expect(TEMPLATES.map((t) => t.id)).toEqual(["python", "javascript", "lua", "shell", "awk", "static"]);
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
    expect(templateById("shell")!.runtime).toBeUndefined();
    expect(templateById("awk")!.runtime).toBeUndefined();
  });

  it("the static template references files that exist", () => {
    const stat = templateById("static")!;
    expect(stat.files["index.html"]).toContain("style.css");
    expect(stat.files["index.html"]).toContain("main.js");
    expect(stat.files["style.css"]).toBeDefined();
    expect(stat.files["main.js"]).toBeDefined();
  });
});
