import { MemoryFs } from "unkernel";
import type { MemoryFsChange } from "unkernel";

/**
 * The user's project, held in a {@link MemoryFs} that is mounted into the
 * guest at `/work`. The editor, the AI tools and the guest all read and
 * write the same files: editor writes go through this class, and guest
 * writes arrive via {@link ProjectFiles.onGuestChange}.
 */
const BINARY_PREFIX = "@@b64:";

/** Directories the guest creates for itself. They are not project source. */
const GENERATED_DIRS = new Set([".taboot", "node_modules", ".next", ".turbo"]);

/**
 * True for files a dev server writes while it compiles (Next's `.next`
 * cache and `next-env.d.ts`, Vite's timestamp sidecars, `node_modules`).
 * Those writes are not edits. Treating them as edits reloads the preview
 * and drops client state that a navigation had just kept.
 */
export function isGeneratedProjectPath(path: string): boolean {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  const parts = normalized.split("/").filter((part) => part.length > 0);
  if (parts.some((part) => GENERATED_DIRS.has(part))) return true;
  const base = parts[parts.length - 1] ?? "";
  if (base === "next-env.d.ts" || base.endsWith(".tsbuildinfo")) return true;
  if (base.includes(".timestamp-")) return true;
  return false;
}

export class ProjectFiles {
  readonly fs: MemoryFs;
  /** Paths stored as bytes (images). Persisted with an @@b64: prefix. */
  private binary = new Set<string>();

  constructor(tree?: Record<string, string>) {
    this.fs = new MemoryFs();
    if (tree) this.replaceAll(tree);
  }

  /** Replace the whole project with `tree` (path -> text content). */
  replaceAll(tree: Record<string, string>): void {
    // Remove every top-level entry recursively: removing only the files
    // would leave stale (empty) directories behind, and a directory that
    // the new tree wants as a file would make writeFile throw EISDIR.
    for (const entry of this.fs.readdir("/")) {
      // The guest links node_modules at the project root. Removing it here
      // can follow the link and delete the unpacked runtime pack.
      if (entry.name === "node_modules" || entry.name === ".taboot") continue;
      this.fs.rm(`/${entry.name}`, { force: true, recursive: true });
    }
    this.binary.clear();
    for (const [path, content] of Object.entries(tree)) {
      if (content.startsWith(BINARY_PREFIX)) this.writeBytes(path, base64ToBytes(content.slice(BINARY_PREFIX.length)));
      else this.writeText(path, content);
    }
  }

  /** Create or replace a binary file. Paths are project-relative. */
  writeBytes(path: string, bytes: Uint8Array): void {
    const guest = normalizeProjectPath(path);
    this.fs.writeFile(guest, bytes);
    this.binary.add(guest.slice(1));
  }

  /** Create or replace a text file. Paths are project-relative (`main.py`). */
  writeText(path: string, content: string): void {
    const guest = normalizeProjectPath(path);
    this.fs.writeFile(guest, content);
    this.binary.delete(guest.slice(1));
  }

  /** Read a text file, or undefined when it does not exist. */
  readText(path: string): string | undefined {
    const p = normalizeProjectPath(path);
    if (!this.fs.exists(p)) return undefined;
    try {
      return this.fs.readText(p);
    } catch {
      return undefined;
    }
  }

  /** True when a file OR directory exists at the path (directories —
   * including empty ones — are invisible to {@link readText} and
   * {@link listFiles}, which only see files). */
  exists(path: string): boolean {
    try {
      return this.fs.exists(normalizeProjectPath(path));
    } catch {
      return false;
    }
  }

  /** Delete a file or directory (recursively; no error when missing). */
  remove(path: string): void {
    const guest = normalizeProjectPath(path);
    this.fs.rm(guest, { force: true, recursive: true });
    const rel = guest.slice(1);
    for (const item of this.binary) {
      if (item === rel || item.startsWith(rel + "/")) this.binary.delete(item);
    }
  }

  /**
   * All file paths in the project, sorted, project-relative.
   * Text-oriented: symlinks are not followed or listed, and binary files
   * surface through {@link toTree} as lossy UTF-8 text.
   */
  listFiles(): string[] {
    const out: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of this.fs.readdir(dir)) {
        const child = dir === "/" ? `/${entry.name}` : `${dir}/${entry.name}`;
        if (entry.type === "dir") {
          // Staged runtimes, installed packages, and dev-server output are
          // not project files. Listing them would write that tree into
          // localStorage and reload the preview on every compile.
          if (!GENERATED_DIRS.has(entry.name)) walk(child);
        } else if (entry.type === "file" && !isGeneratedProjectPath(child)) out.push(child.slice(1));
      }
    };
    walk("/");
    return out.sort();
  }

  /** The whole project as a plain path -> text record (for persistence). */
  toTree(): Record<string, string> {
    const tree: Record<string, string> = {};
    for (const path of this.listFiles()) {
      if (this.binary.has(path)) {
        const bytes = this.fs.readFile(normalizeProjectPath(path));
        tree[path] = BINARY_PREFIX + bytesToBase64(bytes);
      } else {
        const text = this.readText(path);
        if (text !== undefined) tree[path] = text;
      }
    }
    return tree;
  }

  /** Subscribe to changes the *guest* makes to the project. */
  onGuestChange(listener: (change: MemoryFsChange) => void): () => void {
    return this.fs.onChange(listener);
  }
}

/**
 * Keep only string entries whose paths stay inside the project.
 * Stored project JSON is user-editable (devtools, older versions);
 * a non-object, a non-string value, or a `..` path must not throw
 * out of the app's startup or write outside the project.
 */
export function coerceProjectTree(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const tree: Record<string, string> = {};
  for (const [key, content] of Object.entries(value)) {
    if (typeof content !== "string") continue;
    try {
      normalizeProjectPath(key);
    } catch {
      continue;
    }
    tree[key] = content;
  }
  return tree;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/** Validate and normalize a project-relative path to its guest form (`/main.py`). Throws on empty paths and `..` escapes. */
export function normalizeProjectPath(path: string): string {
  // A guest-absolute path under the mount point names the same file:
  // "/work/main.py" IS the project file "main.py" (callers — models
  // especially — produce this spelling constantly). Strip that prefix,
  // but only when the path really was absolute: a relative "work/x" is
  // a file inside a "work" directory. "~/x" is the same shorthand.
  // (Backslashes are ordinary POSIX filename characters, not
  // separators, and are left alone on purpose.)
  const unprefixed = path.replace(/^\/+work(?=\/|$)/, "").replace(/^~\//, "");
  const segments = unprefixed
    .replace(/^\/+/, "")
    .split("/")
    .filter((s) => s !== "" && s !== ".");
  if (segments.length === 0) {
    throw new Error("Project path must not be empty");
  }
  if (segments.includes("..")) {
    throw new Error(`Project paths must stay inside the project: ${path}`);
  }
  return "/" + segments.join("/");
}
