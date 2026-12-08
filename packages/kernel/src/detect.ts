/**
 * Guess how an imported project should run, from its file names and
 * package.json. The web app maps the kind onto a template's runtime pack.
 */

export type ProjectKind =
  | "next"
  | "vite-svelte"
  | "vite-vue"
  | "vite-react"
  | "vite"
  | "express"
  | "node"
  | "typescript"
  | "go"
  | "python"
  | "javascript"
  | "lua"
  | "shell"
  | "awk"
  | "static"
  | "unknown";

export interface DetectedProject {
  kind: ProjectKind;
  /** File to open first, when one is obvious. */
  mainFile: string | null;
  label: string;
}

function has(paths: readonly string[], suffix: string): boolean {
  return paths.some((path) => path === suffix || path.endsWith("/" + suffix));
}

function first(paths: readonly string[], pred: (path: string) => boolean): string | null {
  return paths.find(pred) ?? null;
}

function deps(packageJson: string | undefined): Record<string, string> {
  if (!packageJson) return {};
  try {
    const parsed = JSON.parse(packageJson) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    return { ...parsed.devDependencies, ...parsed.dependencies };
  } catch {
    return {};
  }
}

/**
 * Parse a GitHub URL or `owner/repo` slug.
 * `tree/<ref>/<dir>` uses the first path segment as the ref.
 * A branch that itself contains slashes is not distinguished from a subdirectory.
 */
export function parseGithubUrl(input: string): { owner: string; repo: string; ref: string | null; dir: string } | null {
  const trimmed = input.trim().replace(/\.git$/, "");
  const slug = trimmed.match(/^(?:https?:\/\/)?(?:www\.)?github\.com\/([^/\s]+)\/([^/\s]+)(?:\/(.*))?$/i) ?? trimmed.match(/^([^/\s]+)\/([^/\s]+)$/);
  if (!slug) return null;
  const owner = slug[1] ?? "";
  const repo = slug[2] ?? "";
  if (!/^[\w.-]+$/.test(owner) || !/^[\w.-]+$/.test(repo)) return null;
  const rest = (slug[3] ?? "").replace(/\/$/, "");
  if (!rest) return { owner, repo, ref: null, dir: "" };
  const parts = rest.split("/");
  if ((parts[0] === "tree" || parts[0] === "blob") && parts.length >= 2) {
    const ref = parts[1] ?? "";
    const dir = parts[0] === "blob" ? parts.slice(2, -1).join("/") : parts.slice(2).join("/");
    return { owner, repo, ref, dir };
  }
  return { owner, repo, ref: null, dir: "" };
}

/** Pick a runtime from the files that were imported. */
export function detectProject(paths: readonly string[], packageJson?: string): DetectedProject {
  const all = deps(packageJson);
  if (all.next || has(paths, "next.config.js") || has(paths, "next.config.ts") || has(paths, "next.config.mjs")) {
    return {
      kind: "next",
      label: "Next.js",
      mainFile: first(paths, (path) => /app\/page\.[jt]sx?$/.test(path) || /pages\/index\.[jt]sx?$/.test(path)),
    };
  }
  if (all.svelte || all["@sveltejs/vite-plugin-svelte"]) {
    return { kind: "vite-svelte", label: "Vite Svelte", mainFile: first(paths, (path) => path.endsWith("src/App.svelte")) };
  }
  if (all.vue || all["@vitejs/plugin-vue"]) {
    return { kind: "vite-vue", label: "Vite Vue", mainFile: first(paths, (path) => path.endsWith("src/App.vue")) };
  }
  if (all.react || all["@vitejs/plugin-react"]) {
    return { kind: "vite-react", label: "Vite React", mainFile: first(paths, (path) => /src\/App\.[jt]sx$/.test(path)) };
  }
  if (all.vite || has(paths, "vite.config.js") || has(paths, "vite.config.ts")) {
    return { kind: "vite", label: "Vite", mainFile: first(paths, (path) => path === "index.html" || path.endsWith("/index.html")) };
  }
  if (all.express || has(paths, "bin/www")) {
    return {
      kind: "express",
      label: "Express",
      mainFile: first(paths, (path) => path === "app.js" || path.endsWith("/app.js") || path === "views/index.ejs"),
    };
  }
  if (has(paths, "go.mod")) {
    return { kind: "go", label: "Go", mainFile: first(paths, (path) => path.endsWith("main.go")) ?? first(paths, (path) => path.endsWith(".go")) };
  }
  if (packageJson && (all.typescript || paths.some((path) => path.endsWith(".ts") || path.endsWith(".tsx")))) {
    return { kind: "node", label: "Node.js", mainFile: first(paths, (path) => path === "server.js" || path.endsWith(".ts")) };
  }
  if (packageJson) {
    return { kind: "node", label: "Node.js", mainFile: first(paths, (path) => path === "server.js" || path === "index.js") };
  }
  const py = first(paths, (path) => path.endsWith(".py"));
  if (py) return { kind: "python", label: "Python", mainFile: py };
  const lua = first(paths, (path) => path.endsWith(".lua"));
  if (lua) return { kind: "lua", label: "Lua", mainFile: lua };
  const sh = first(paths, (path) => path.endsWith(".sh"));
  if (sh) return { kind: "shell", label: "Shell", mainFile: sh };
  const awk = first(paths, (path) => path.endsWith(".awk"));
  if (awk) return { kind: "awk", label: "Awk", mainFile: awk };
  const ts = first(paths, (path) => path.endsWith(".ts") || path.endsWith(".tsx"));
  if (ts) return { kind: "typescript", label: "TypeScript", mainFile: ts };
  const js = first(paths, (path) => path.endsWith(".js") || path.endsWith(".mjs"));
  if (js) return { kind: "javascript", label: "JavaScript", mainFile: js };
  if (paths.some((path) => path.endsWith(".html"))) return { kind: "static", label: "Static Web", mainFile: first(paths, (path) => path.endsWith("index.html")) };
  return { kind: "unknown", label: "Imported project", mainFile: paths[0] ?? null };
}
