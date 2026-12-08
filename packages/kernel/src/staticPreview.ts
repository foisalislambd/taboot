/**
 * Render a static project (HTML/CSS/JS held in project files) as a single
 * self-contained HTML document: local stylesheets and scripts referenced
 * by the entry page are inlined, so the result can be shown from a blob
 * URL with no server and no network.
 *
 * Limits (documented in the web app): only the entry page is rendered;
 * relative links to other pages/assets are not rewritten, and external
 * (http/https) resources are left as-is for the browser to load.
 */

export interface StaticSite {
  /** The entry page's HTML with local CSS/JS inlined. */
  html: string;
  /** Files that were inlined, for display in the UI. */
  inlined: string[];
}

function resolveRef(fromPath: string, ref: string): string | null {
  if (/^(https?:)?\/\//i.test(ref) || ref.startsWith("data:") || ref.startsWith("#")) return null;
  const clean = ref.split(/[?#]/)[0] ?? ref;
  if (!clean) return null;
  const base = fromPath.includes("/") ? fromPath.slice(0, fromPath.lastIndexOf("/") + 1) : "";
  const joined = (base + clean).split("/");
  const out: string[] = [];
  for (const part of joined) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}

/** Build the self-contained page for `entryPath` from a path -> text record. */
export function inlineStaticSite(files: Readonly<Record<string, string>>, entryPath = "index.html"): StaticSite {
  const entry = files[entryPath];
  if (entry === undefined) {
    throw new Error(`Static preview needs an entry page: ${entryPath} is not in the project`);
  }
  const inlined: string[] = [];
  let html = entry;

  html = html.replace(
    /<link\b[^>]*href=["']([^"']+)["'][^>]*>/gi,
    (tag, href: string) => {
      if (!/rel=["']stylesheet["']/i.test(tag)) return tag;
      const path = resolveRef(entryPath, href);
      const css = path ? files[path] : undefined;
      if (path && css !== undefined) {
        inlined.push(path);
        return `<style>\n${css}\n</style>`;
      }
      return tag;
    },
  );

  html = html.replace(
    /<script\b[^>]*src=["']([^"']+)["'][^>]*>\s*<\/script>/gi,
    (tag, src: string) => {
      const path = resolveRef(entryPath, src);
      const js = path ? files[path] : undefined;
      if (path && js !== undefined) {
        inlined.push(path);
        return `<script>\n${js}\n</script>`;
      }
      return tag;
    },
  );

  return { html, inlined };
}
