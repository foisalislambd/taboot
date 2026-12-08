/**
 * Render a static project (HTML/CSS/JS held in project files) as a single
 * self-contained HTML document: local stylesheets and scripts referenced
 * by the entry page are inlined, so the result can be shown from a blob
 * URL with no server and no network.
 *
 * Limits (documented in the web app): only the entry page is rendered;
 * relative links to other pages/assets are not rewritten, `@import` and
 * `url(...)` references inside inlined CSS are not rewritten either, and
 * external (http/https) resources are left as-is for the browser to load.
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
  // A leading "/" is the project root, not the entry page's directory.
  const base = clean.startsWith("/")
    ? ""
    : fromPath.includes("/")
      ? fromPath.slice(0, fromPath.lastIndexOf("/") + 1)
      : "";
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

  const attr = (attrs: string, name: string): string | undefined => {
    const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(attrs);
    return m?.[1] ?? m?.[2] ?? m?.[3];
  };

  html = html.replace(/<link\b([^>]*)>/gi, (tag, attrs: string) => {
    const relTokens = (attr(attrs, "rel") ?? "").toLowerCase().split(/\s+/);
    if (!relTokens.includes("stylesheet")) return tag;
    const href = attr(attrs, "href");
    if (!href) return tag;
    const path = resolveRef(entryPath, href);
    const css = path ? files[path] : undefined;
    if (path && css !== undefined) {
      inlined.push(path);
      // Escape the one sequence that could end the style element early.
      return `<style>\n${css.replace(/<\/style/gi, "<\\/style")}\n</style>`;
    }
    return tag;
  });

  html = html.replace(/<script\b([^>]*)>\s*<\/script>/gi, (tag, attrs: string) => {
    const src = attr(attrs, "src");
    if (!src) return tag;
    const path = resolveRef(entryPath, src);
    const js = path ? files[path] : undefined;
    if (path && js !== undefined) {
      inlined.push(path);
      // Keep the tag's other attributes (type="module" matters: dropping
      // it would turn a module into a classic script and break imports),
      // and escape sequences that could end the script element early.
      const keptAttrs = attrs
        .replace(/\bsrc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i, "")
        .trim();
      const open = keptAttrs ? `<script ${keptAttrs}>` : "<script>";
      const safe = js.replace(/<\/script/gi, "<\\/script").replace(/<!--/g, "<\\!--");
      return `${open}\n${safe}\n</script>`;
    }
    return tag;
  });

  return { html, inlined };
}
