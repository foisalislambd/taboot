import { describe, expect, it } from "vitest";
import { runPlanFor } from "../src/language.js";
import { TEMPLATES, templateById } from "../src/templates.js";

describe("templates", () => {
  it("ships python, node and static templates", () => {
    expect(TEMPLATES.map((t) => t.id)).toEqual(["python", "node", "static"]);
  });

  it("every template contains its main file", () => {
    for (const t of TEMPLATES) {
      expect(t.files[t.mainFile], `${t.id} main file`).toBeDefined();
    }
  });

  it("runnable templates have a run plan for their main file", () => {
    expect(runPlanFor(`/work/${templateById("python")!.mainFile}`)).not.toBeNull();
    expect(runPlanFor(`/work/${templateById("node")!.mainFile}`)).not.toBeNull();
  });

  it("the node template's server matches its package.json and port", () => {
    const node = templateById("node")!;
    expect(node.server?.port).toBe(8000);
    expect(node.files["index.js"]).toContain("8000");
    expect(node.files["package.json"]).toContain('"start"');
  });

  it("the static template references files that exist", () => {
    const stat = templateById("static")!;
    expect(stat.files["index.html"]).toContain("style.css");
    expect(stat.files["index.html"]).toContain("main.js");
    expect(stat.files["style.css"]).toBeDefined();
    expect(stat.files["main.js"]).toBeDefined();
  });
});
