import { MemoryFs } from "unkernel";
import type { MemoryFsChange } from "unkernel";

/**
 * The user's project, held in a {@link MemoryFs} that is mounted into the
 * guest at `/work`. The editor, the AI tools and the guest all read and
 * write the same files: editor writes go through this class, and guest
 * writes arrive via {@link ProjectFiles.onGuestChange}.
 */
export class ProjectFiles {
  readonly fs: MemoryFs;

  constructor(tree?: Record<string, string>) {
    this.fs = new MemoryFs();
    if (tree) this.replaceAll(tree);
  }

  /** Replace the whole project with `tree` (path -> text content). */
  replaceAll(tree: Record<string, string>): void {
    for (const path of this.listFiles()) this.fs.rm(path, { force: true });
    for (const [path, content] of Object.entries(tree)) this.writeText(path, content);
  }

  /** Create or replace a text file. Paths are project-relative (`main.py`). */
  writeText(path: string, content: string): void {
    this.fs.writeFile(normalize(path), content);
  }

  /** Read a text file, or undefined when it does not exist. */
  readText(path: string): string | undefined {
    const p = normalize(path);
    if (!this.fs.exists(p)) return undefined;
    try {
      return this.fs.readText(p);
    } catch {
      return undefined;
    }
  }

  /** Delete a file (no error when missing). */
  remove(path: string): void {
    this.fs.rm(normalize(path), { force: true });
  }

  /** All file paths in the project, sorted, project-relative. */
  listFiles(): string[] {
    const out: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of this.fs.readdir(dir)) {
        const child = dir === "/" ? `/${entry.name}` : `${dir}/${entry.name}`;
        if (entry.type === "dir") walk(child);
        else if (entry.type === "file") out.push(child.slice(1));
      }
    };
    walk("/");
    return out.sort();
  }

  /** The whole project as a plain path -> text record (for persistence). */
  toTree(): Record<string, string> {
    const tree: Record<string, string> = {};
    for (const path of this.listFiles()) {
      const text = this.readText(path);
      if (text !== undefined) tree[path] = text;
    }
    return tree;
  }

  /** Subscribe to changes the *guest* makes to the project. */
  onGuestChange(listener: (change: MemoryFsChange) => void): () => void {
    return this.fs.onChange(listener);
  }
}

function normalize(path: string): string {
  const clean = path.replace(/^\/+/, "").replace(/\/\./g, "/");
  if (clean.split("/").includes("..")) {
    throw new Error(`Project paths must stay inside the project: ${path}`);
  }
  return "/" + clean;
}
