/**
 * What an imported project can run offline. The guest has no network, so
 * npm install cannot fetch anything that is not already in a prebuilt pack.
 */
import type { ProjectKind } from "./detect.js";

/** Direct dependencies shipped in each prebuilt pack (name → version). */
export const OFFLINE_PACKS: Record<"express" | "vite" | "next", Record<string, string>> = {
  express: {
    express: "4.22.3",
    ejs: "3.1.10",
    "cookie-parser": "1.4.7",
    morgan: "1.10.1",
    debug: "4.4.3",
    "http-errors": "2.0.1",
  },
  vite: {
    vite: "8.4.2",
    "@vitejs/plugin-react": "6.3.1",
    "@vitejs/plugin-vue": "6.1.1",
    "@sveltejs/vite-plugin-svelte": "7.3.3",
    svelte: "5.60.2",
    vue: "3.5.47",
    react: "19.3.1",
    "react-dom": "19.3.1",
  },
  next: {
    next: "15.5.29",
    react: "19.1.0",
    "react-dom": "19.1.0",
    tailwindcss: "4.3.5",
    "@tailwindcss/postcss": "4.3.5",
    postcss: "8.5.34",
    typescript: "5.8.3",
    "@types/react": "19.1.0",
    "@types/react-dom": "19.1.0",
    "@types/node": "22.15.21",
  },
};

const LINT_TOOLS = /^(eslint|eslint-config-next|prettier|husky|lint-staged|typescript-eslint|@eslint\/|@typescript-eslint\/)/;

export type PackName = keyof typeof OFFLINE_PACKS;

export function packForKind(kind: ProjectKind): PackName | null {
  if (kind === "next") return "next";
  if (kind === "express") return "express";
  if (kind === "vite" || kind === "vite-react" || kind === "vite-vue" || kind === "vite-svelte") return "vite";
  return null;
}

export interface DependencyAssessment {
  pack: PackName | null;
  /** Packages the prebuilt pack already contains. */
  satisfied: string[];
  /** Packages the app imports that the pack does not have. */
  missing: string[];
  /** Linters and similar tools that are not required to boot the dev server. */
  skippedTools: string[];
  guidance: string;
}

function declared(packageJson: string | undefined): Record<string, string> {
  if (!packageJson) return {};
  try {
    const parsed = JSON.parse(packageJson) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    return { ...parsed.devDependencies, ...parsed.dependencies };
  } catch {
    return {};
  }
}

function sentence(parts: string[]): string {
  return parts.filter((part) => part.length > 0).join(" ");
}

/** Explain which dependencies Run can satisfy and which it cannot. */
export function assessDependencies(kind: ProjectKind, packageJson?: string): DependencyAssessment {
  const pack = packForKind(kind);
  const wanted = declared(packageJson);
  const names = Object.keys(wanted).sort();
  if (!pack) {
    const missing = names.filter((name) => !LINT_TOOLS.test(name));
    const skippedTools = names.filter((name) => LINT_TOOLS.test(name));
    const base =
      kind === "go"
        ? "Go runs with GOPROXY=off. Modules outside the standard library are not downloaded."
        : kind === "python"
          ? "Python runs from the guest image. pip packages are not installed; the guest has no network."
          : kind === "node" || kind === "typescript"
            ? "Node runs from the fetched binary. npm install does not run, so packages in package.json are not fetched."
            : kind === "static"
              ? "This is a static preview. There is no dev server and no package install."
              : kind === "unknown"
                ? "Taboot could not tell how to run this project. Add a package.json or a source file it recognizes, or pick a template."
                : "This runs with the interpreter in the guest. Extra packages are not installed.";
    const guidance = missing.length > 0 && kind !== "go" && kind !== "python" ? `${base} Not installed: ${missing.join(", ")}.` : base;
    return { pack: null, satisfied: [], missing, skippedTools, guidance };
  }
  const available = OFFLINE_PACKS[pack];
  const satisfied: string[] = [];
  const missing: string[] = [];
  const skippedTools: string[] = [];
  for (const name of names) {
    if (available[name]) satisfied.push(`${name}@${available[name]}`);
    else if (LINT_TOOLS.test(name)) skippedTools.push(name);
    else missing.push(`${name}@${wanted[name]}`);
  }
  const packLabel = pack === "next" ? "Next.js" : pack === "vite" ? "Vite" : "Express";
  const guidance = sentence([
    satisfied.length > 0
      ? `Resolved from the offline ${packLabel} pack (no download): ${satisfied.join(", ")}.`
      : `The offline ${packLabel} pack is linked as node_modules.`,
    missing.length > 0
      ? `Not installed, because the guest has no network and these are not in that pack: ${missing.join(", ")}. The app fails when it imports them.`
      : "Every runtime dependency is in that pack.",
    skippedTools.length > 0 ? `Lint tools are not installed: ${skippedTools.join(", ")}.` : "",
  ]);
  return { pack, satisfied, missing, skippedTools, guidance };
}

/**
 * Point a copied Vite or Next config at the preview path. The dev server
 * has to emit URLs under the service worker's scope or the browser asks
 * the host for `/src` and `/_next`. Returns notes for the user.
 */
export function ensureDevBase(files: Record<string, string>): { files: Record<string, string>; notes: string[] } {
  const next: Record<string, string> = { ...files };
  const notes: string[] = [];
  for (const path of Object.keys(files)) {
    const source = files[path];
    if (source === undefined || source.startsWith("@@b64:")) continue;
    if (/(^|\/)vite\.config\.[cm]?[jt]s$/.test(path)) {
      const updated = injectViteBase(source);
      if (updated === null) {
        notes.push(`${path} was left unchanged. Set base to the preview path or the scripts will 404 on a project site.`);
      } else if (updated !== source) {
        next[path] = updated;
        notes.push(`${path} now reads TABOOT_BASE so assets load through the preview.`);
      }
    }
    if (/(^|\/)next\.config\.(mjs|js|ts)$/.test(path)) {
      const updated = injectNextBase(source);
      if (updated === null) {
        notes.push(`${path} was left unchanged. Set basePath from TABOOT_BASE_PATH or client scripts and /api routes will miss the preview.`);
      } else if (updated !== source) {
        next[path] = updated;
        notes.push(`${path} now sets basePath from TABOOT_BASE_PATH so the Next client and API routes stay on the preview path.`);
      }
    }
  }
  return { files: next, notes };
}

export function injectViteBase(source: string): string | null {
  if (source.includes("TABOOT_BASE")) return source;
  const line = 'base: process.env.TABOOT_BASE || "/",';
  if (source.includes("defineConfig({")) return source.replace("defineConfig({", `defineConfig({\n  ${line}`);
  if (source.includes("export default {")) return source.replace("export default {", `export default {\n  ${line}`);
  return null;
}

export function injectNextBase(source: string): string | null {
  if (source.includes("TABOOT_BASE_PATH")) return source;
  if (!source.includes("export default nextConfig")) return null;
  return (
    'const tabootBasePath = process.env.TABOOT_BASE_PATH || "";\n' +
    source.replace(
      "export default nextConfig",
      "if (tabootBasePath) nextConfig.basePath = tabootBasePath;\nexport default nextConfig",
    )
  );
}
