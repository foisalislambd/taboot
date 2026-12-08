import { describe, expect, it } from "vitest";
import { detectProject, parseGithubUrl } from "../src/detect.js";

describe("detectProject", () => {
  it("recognizes the official starters from package.json", () => {
    expect(detectProject(["package.json", "app/page.tsx"], JSON.stringify({ dependencies: { next: "15.0.0" } })).kind).toBe("next");
    expect(detectProject(["package.json", "src/App.jsx"], JSON.stringify({ dependencies: { react: "19.0.0", vite: "8.0.0" } })).kind).toBe("vite-react");
    expect(detectProject(["package.json", "src/App.vue"], JSON.stringify({ dependencies: { vue: "3.5.0" } })).kind).toBe("vite-vue");
    expect(detectProject(["package.json", "src/App.svelte"], JSON.stringify({ dependencies: { svelte: "5.0.0" } })).kind).toBe("vite-svelte");
    expect(detectProject(["package.json", "index.html"], JSON.stringify({ devDependencies: { vite: "8.0.0" } })).kind).toBe("vite");
    expect(detectProject(["package.json", "bin/www"], JSON.stringify({ dependencies: { express: "4.22.0" } })).kind).toBe("express");
    expect(detectProject(["go.mod", "main.go"]).kind).toBe("go");
    expect(detectProject(["main.py"]).kind).toBe("python");
  });
});

describe("parseGithubUrl", () => {
  it("accepts a repo URL, a slug, and a tree path", () => {
    expect(parseGithubUrl("https://github.com/octocat/Hello-World")).toEqual({
      owner: "octocat",
      repo: "Hello-World",
      ref: null,
      dir: "",
    });
    expect(parseGithubUrl("octocat/Hello-World.git")).toEqual({ owner: "octocat", repo: "Hello-World", ref: null, dir: "" });
    expect(parseGithubUrl("https://github.com/octocat/Hello-World/tree/master/src")).toEqual({
      owner: "octocat",
      repo: "Hello-World",
      ref: "master",
      dir: "src",
    });
    expect(parseGithubUrl("not a repo")).toBeNull();
  });
});
