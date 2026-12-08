import { describe, expect, it } from "vitest";
import { inlineStaticSite } from "../src/staticPreview.js";
import { templateById } from "../src/templates.js";

describe("inlineStaticSite", () => {
  it("inlines the static template's css and js", () => {
    const files = { ...templateById("static")!.files };
    const site = inlineStaticSite(files);
    expect(site.inlined).toEqual(expect.arrayContaining(["style.css", "main.js"]));
    expect(site.html).toContain("<style>");
    expect(site.html).toContain("place-items: center");
    expect(site.html).toContain("Clicked");
    expect(site.html).not.toContain('href="style.css"');
  });

  it("leaves external resources untouched", () => {
    const site = inlineStaticSite({
      "index.html": '<link rel="stylesheet" href="https://cdn.example.com/x.css" /><script src="https://cdn.example.com/y.js"></script>',
    });
    expect(site.inlined).toEqual([]);
    expect(site.html).toContain("https://cdn.example.com/x.css");
  });

  it("throws when the entry page is missing", () => {
    expect(() => inlineStaticSite({ "other.html": "<p>x</p>" })).toThrow();
  });
});
