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
 * Tags inside HTML comments are left untouched; tags in other raw-text
 * contexts (e.g. inside a <title>) are not specially handled.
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

/** An attribute string that tolerates `>` inside quoted values. */
const ATTRS = String.raw`((?:[^>"']|"[^"]*"|'[^']*')*)`;

/**
 * Parse a tag's attribute string into name -> raw value (unquoted).
 * Names match EXACTLY (case-insensitively): a `data-src` attribute or a
 * `src=` appearing inside another attribute's quoted value must not
 * shadow the real `src`.
 */
function parseAttrs(attrs: string): Map<string, string> {
  const out = new Map<string, string>();
  const re = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attrs)) !== null) {
    const name = (m[1] ?? "").toLowerCase();
    if (name && !out.has(name)) out.set(name, m[2] ?? m[3] ?? m[4] ?? "");
  }
  return out;
}

/**
 * Rebuild an attribute string without the named attributes, preserving
 * the others verbatim (order, quoting, bare boolean attributes).
 */
function stripAttr(attrs: string, ...drop: string[]): string {
  const kept: string[] = [];
  const re = /([^\s=/>]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attrs)) !== null) {
    if (!drop.includes((m[1] ?? "").toLowerCase())) kept.push(m[0]);
  }
  return kept.join(" ");
}

/** Ranges of HTML comments in the document: tags inside them are text, not markup. */
function commentRanges(html: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  const re = /<!--[\s\S]*?-->/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) ranges.push([m.index, m.index + m[0].length]);
  return ranges;
}

const inRanges = (ranges: Array<[number, number]>, index: number): boolean =>
  ranges.some(([start, end]) => index >= start && index < end);

/** Build the self-contained page for `entryPath` from a path -> text record. */
export function inlineStaticSite(files: Readonly<Record<string, string>>, entryPath = "index.html"): StaticSite {
  const entry = files[entryPath];
  if (entry === undefined) {
    throw new Error(`Static preview needs an entry page: ${entryPath} is not in the project`);
  }
  const inlined: string[] = [];
  let comments = commentRanges(entry);
  let html = entry;

  html = html.replace(new RegExp(`<link\\b${ATTRS}>`, "gi"), (tag, attrs: string, offset: number) => {
    if (inRanges(comments, offset)) return tag;
    const parsed = parseAttrs(attrs);
    const relTokens = (parsed.get("rel") ?? "").toLowerCase().split(/\s+/);
    if (!relTokens.includes("stylesheet")) return tag;
    const href = parsed.get("href");
    if (!href) return tag;
    const path = resolveRef(entryPath, href);
    const css = path ? files[path] : undefined;
    if (path && css !== undefined) {
      inlined.push(path);
      // Preserve the tag's other attributes: media="print" or a
      // prefers-color-scheme query changes WHEN the styles apply, and
      // title/disabled carry alternate-stylesheet semantics. Dropping
      // them (as a bare <style> does) changes the page's behaviour.
      // (href is consumed and rel is meaningless on <style>: both go.)
      const keptAttrs = stripAttr(attrs, "href", "rel").trim();
      const open = keptAttrs ? `<style ${keptAttrs}>` : "<style>";
      // Escape the one sequence that could end the style element early.
      return `${open}\n${css.replace(/<\/style/gi, "<\\/style")}\n</style>`;
    }
    return tag;
  });

  // Recompute comment ranges: the link pass changed the string, so the
  // original offsets no longer line up.
  comments = commentRanges(html);
  html = html.replace(
    new RegExp(`<script\\b${ATTRS}>([\\s\\S]*?)</script\\s*>`, "gi"),
    (tag, attrs: string, _body: string, offset: number) => {
      if (inRanges(comments, offset)) return tag;
      const parsed = parseAttrs(attrs);
      const src = parsed.get("src");
      if (!src) return tag;
      const path = resolveRef(entryPath, src);
      const js = path ? files[path] : undefined;
      if (path && js !== undefined) {
        inlined.push(path);
        // Keep the tag's other attributes (type="module" matters:
        // dropping it would turn a module into a classic script and
        // break imports), and escape sequences that could end the
        // script element early. Any inline body is discarded: with a
        // src attribute, browsers ignore the body — the file IS the body.
        const keptAttrs = stripAttr(attrs, "src").trim();
        const open = keptAttrs ? `<script ${keptAttrs}>` : "<script>";
        const safe = js.replace(/<\/script/gi, "<\\/script").replace(/<!--/g, "<\\!--");
        return `${open}\n${safe}\n</script>`;
      }
      return tag;
    },
  );

  return { html, inlined };
}
