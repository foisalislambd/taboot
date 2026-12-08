import { describe, expect, it } from "vitest";
import { assessDependencies, ensureDevBase } from "../src/offlinePacks.js";

describe("assessDependencies", () => {
  it("resolves a Next app against the offline pack and names what is missing", () => {
    const report = assessDependencies(
      "next",
      JSON.stringify({
        dependencies: { next: "15.5.29", react: "19.1.0", "left-pad": "1.0.0" },
        devDependencies: { eslint: "9.0.0", typescript: "5.8.3" },
      }),
    );
    expect(report.satisfied).toContain("next@15.5.29");
    expect(report.satisfied).toContain("typescript@5.8.3");
    expect(report.missing).toEqual(["left-pad@1.0.0"]);
    expect(report.skippedTools).toEqual(["eslint"]);
    expect(report.guidance).toContain("offline Next.js pack");
    expect(report.guidance).toContain("left-pad@1.0.0");
  });

  it("says Go cannot download modules", () => {
    expect(assessDependencies("go").guidance).toContain("GOPROXY=off");
  });
});

describe("ensureDevBase", () => {
  it("points a Vite config at the preview base and leaves one that already reads it", () => {
    const first = ensureDevBase({
      "vite.config.js": 'import { defineConfig } from "vite";\nexport default defineConfig({\n  plugins: [],\n});\n',
    });
    expect(first.files["vite.config.js"]).toContain('process.env.TABOOT_BASE');
    expect(first.notes[0]).toContain("vite.config.js");
    const second = ensureDevBase(first.files);
    expect(second.files["vite.config.js"]).toBe(first.files["vite.config.js"]);
    expect(second.notes).toEqual([]);
  });

  it("sets Next basePath from the environment", () => {
    const result = ensureDevBase({
      "next.config.ts": "const nextConfig = {};\nexport default nextConfig;\n",
    });
    expect(result.files["next.config.ts"]).toContain("TABOOT_BASE_PATH");
    expect(result.files["next.config.ts"]).toContain("nextConfig.basePath");
  });
});
