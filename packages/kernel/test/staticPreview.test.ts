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

  it("escapes closing tags inside inlined JS and CSS", () => {
    const site = inlineStaticSite({
      "index.html": '<script src="a.js"></script><link rel="stylesheet" href="b.css" />',
      "a.js": 'const s = "</script><p>injected</p>";',
      "b.css": 'a::after { content: "</style>"; }',
    });
    expect(site.html).not.toContain('"</script><p>injected</p>"');
    expect(site.html).toContain("<\\/script>");
    expect(site.html).toContain("<\\/style>");
  });

  it("preserves script attributes such as type=module when inlining", () => {
    const site = inlineStaticSite({
      "index.html": '<script type="module" src="main.js"></script>',
      "main.js": "export const x = 1;",
    });
    expect(site.html).toContain('<script type="module">');
    expect(site.html).toContain("export const x = 1;");
  });

  it("resolves root-absolute refs against the project root", () => {
    const site = inlineStaticSite({
      "pages/index.html": '<link rel="stylesheet" href="/style.css" />',
      "style.css": "body { color: red; }",
      "pages/style.css": "body { color: blue; }",
    }, "pages/index.html");
    expect(site.html).toContain("color: red");
    expect(site.inlined).toEqual(["style.css"]);
  });

  it("accepts alternate-stylesheet rel tokens and unquoted attributes", () => {
    const site = inlineStaticSite({
      "index.html": "<link rel='alternate stylesheet' href=a.css /><script src=b.js></script>",
      "a.css": "h1 { color: green; }",
      "b.js": "console.log(1);",
    });
    expect(site.inlined).toEqual(expect.arrayContaining(["a.css", "b.js"]));
  });
});
