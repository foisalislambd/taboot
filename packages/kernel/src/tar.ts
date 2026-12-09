import { MemoryFs } from "unkernel";

export interface TarEntry {
  path: string;
  type: "file" | "dir" | "symlink" | "hardlink";
  data?: Uint8Array;
  /** Symlink or hardlink target, as stored in the archive. */
  target?: string;
}

const BLOCK = 512;

function field(bytes: Uint8Array, offset: number, length: number): string {
  let end = offset;
  const max = offset + length;
  while (end < max && bytes[end] !== 0) end++;
  return new TextDecoder().decode(bytes.subarray(offset, end));
}

function cstr(bytes: Uint8Array): string {
  const zero = bytes.indexOf(0);
  const slice = zero < 0 ? bytes : bytes.subarray(0, zero);
  return new TextDecoder().decode(slice);
}

/** ustar size is octal. GNU tar uses a base-256 field when the high bit is set. */
function tarNumber(bytes: Uint8Array, offset: number, length: number): number {
  if ((bytes[offset] ?? 0) & 0x80) {
    let value = 0;
    for (let i = 1; i < length; i++) value = value * 256 + (bytes[offset + i] ?? 0);
    return value;
  }
  const text = field(bytes, offset, length).trim();
  if (!text) return 0;
  const value = Number.parseInt(text, 8);
  if (!Number.isFinite(value)) throw new Error("Tar header has a bad size");
  return value;
}

function ustarName(header: Uint8Array): string {
  const name = field(header, 0, 100);
  const magic = field(header, 257, 5);
  const prefix = magic === "ustar" ? field(header, 345, 155) : "";
  return prefix ? `${prefix}/${name}` : name;
}

function paxValue(data: Uint8Array, key: string): string | null {
  const text = new TextDecoder().decode(data);
  for (const line of text.split("\n")) {
    const space = line.indexOf(" ");
    if (space < 0) continue;
    const rest = line.slice(space + 1);
    if (rest.startsWith(`${key}=`)) return rest.slice(key.length + 1);
  }
  return null;
}

function cleanPath(path: string): string {
  const trimmed = path.replace(/^\.\/+/, "").replace(/\/+$/, "");
  if (!trimmed || trimmed.split("/").includes("..")) {
    throw new Error(`Tar entry escapes the archive: ${path}`);
  }
  return trimmed;
}

/**
 * Read a ustar/GNU/pax archive. Directory entries, files, symlinks and
 * hardlinks are kept; other records (long names, pax headers) only
 * correct the following entry.
 */
export function parseTar(bytes: Uint8Array): TarEntry[] {
  const entries: TarEntry[] = [];
  let offset = 0;
  let longName: string | null = null;
  let longLink: string | null = null;
  let zeroBlocks = 0;
  while (offset + BLOCK <= bytes.length) {
    const header = bytes.subarray(offset, offset + BLOCK);
    offset += BLOCK;
    let empty = true;
    for (let i = 0; i < BLOCK; i++) {
      if (header[i] !== 0) {
        empty = false;
        break;
      }
    }
    if (empty) {
      zeroBlocks += 1;
      if (zeroBlocks >= 2) break;
      continue;
    }
    zeroBlocks = 0;
    const size = tarNumber(header, 124, 12);
    if (offset + size > bytes.length) throw new Error("Tar entry extends past the archive");
    const data = bytes.subarray(offset, offset + size);
    offset += Math.ceil(size / BLOCK) * BLOCK;
    const type = header[156] === 0 ? "0" : String.fromCharCode(header[156] ?? 0);
    if (type === "L") {
      longName = cstr(data);
      continue;
    }
    if (type === "K") {
      longLink = cstr(data);
      continue;
    }
    if (type === "x" || type === "g") {
      longName = paxValue(data, "path") ?? longName;
      longLink = paxValue(data, "linkpath") ?? longLink;
      continue;
    }
    const name = cleanPath(longName ?? ustarName(header));
    const link = longLink ?? field(header, 157, 100);
    longName = null;
    longLink = null;
    if (type === "5") {
      entries.push({ path: name, type: "dir" });
    } else if (type === "2") {
      entries.push({ path: name, type: "symlink", target: link });
    } else if (type === "1") {
      entries.push({ path: name, type: "hardlink", target: cleanPath(link) });
    } else if (type === "0") {
      entries.push({ path: name, type: "file", data });
    }
  }
  return entries;
}

export async function ungzip(bytes: Uint8Array): Promise<Uint8Array> {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Inflate a .tar.gz and build a MemoryFs the guest can mount.
 * Extraction runs in the browser: BusyBox tar of the Next pack is a few
 * hundred megabytes of gzip inside the emulated guest, which does not
 * finish before the preview gives up.
 */
export async function archiveToMemoryFs(bytes: Uint8Array): Promise<MemoryFs> {
  const tar = await ungzip(bytes);
  const entries = parseTar(tar);
  const fs = new MemoryFs();
  const files = new Map<string, Uint8Array>();
  const links: { path: string; target: string }[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry) continue;
    const path = `/${entry.path}`;
    if (entry.type === "dir") fs.mkdirp(path);
    else if (entry.type === "symlink") fs.writeLink(path, entry.target ?? "");
    else if (entry.type === "file") {
      const data = entry.data ?? new Uint8Array();
      fs.writeFile(path, data);
      files.set(entry.path, data);
    } else if (entry.type === "hardlink") links.push({ path: entry.path, target: entry.target ?? "" });
    if (i > 0 && i % 2000 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
  }
  for (const link of links) {
    const data = files.get(link.target);
    if (!data) throw new Error(`Tar hardlink ${link.path} points at a missing ${link.target}`);
    fs.writeFile(`/${link.path}`, data);
  }
  return fs;
}
