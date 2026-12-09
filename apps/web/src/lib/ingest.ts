import { stripSingleRoot, unzip } from "./zip";
import { MAX_IMPORT_FILE_BYTES, MAX_IMPORT_FILES, MAX_IMPORT_TOTAL_BYTES, MAX_ZIP_BYTES } from "./limits";

const MAX_FILES = MAX_IMPORT_FILES;
const MAX_FILE_BYTES = MAX_IMPORT_FILE_BYTES;
const MAX_TOTAL_BYTES = MAX_IMPORT_TOTAL_BYTES;
const SKIP = /(^|\/)(node_modules|\.git|dist|\.next|coverage)(\/|$)/;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(binary);
}

function encode(rel: string, bytes: Uint8Array): string | null {
  const binary = bytes.includes(0);
  if (binary && !/\.(png|jpe?g|gif|webp|ico|woff2?)$/i.test(rel)) return null;
  if (binary) return "@@b64:" + bytesToBase64(bytes);
  return new TextDecoder().decode(bytes);
}

function accept(rel: string, size: number, count: number, total: number): void {
  if (count > MAX_FILES) throw new Error(`That import has more than ${MAX_FILES} files. Use a subdirectory.`);
  if (size > MAX_FILE_BYTES) throw new Error(`${rel} is larger than ${MAX_FILE_BYTES / 1000} KB.`);
  if (total > MAX_TOTAL_BYTES) throw new Error(`Import stopped at ${MAX_TOTAL_BYTES / 1000} KB.`);
}

/** Turn a file or folder picker (or a drop) into project files. */
export async function ingestFileList(list: FileList | File[]): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  let total = 0;
  let count = 0;
  for (const file of list) {
    const rel = (("webkitRelativePath" in file && file.webkitRelativePath) || file.name).replace(/^\/+/, "");
    if (!rel || rel.includes("..") || SKIP.test(rel)) continue;
    count += 1;
    total += file.size;
    accept(rel, file.size, count, total);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const value = encode(rel, bytes);
    if (value == null) continue;
    files[rel] = value;
  }
  if (Object.keys(files).length === 0) throw new Error("No files were imported.");
  return files;
}

/** Read one zip archive into project files, stripping a single root folder. */
export async function ingestZip(file: File): Promise<Record<string, string>> {
  if (file.size > MAX_ZIP_BYTES) throw new Error(`Zip files are limited to ${MAX_ZIP_BYTES / 1_000_000} MB.`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new Error("That file is not a zip archive.");
  }
  const entries = stripSingleRoot(await unzip(bytes));
  const files: Record<string, string> = {};
  let total = 0;
  let count = 0;
  for (const entry of entries) {
    if (!entry.path || SKIP.test(entry.path)) continue;
    count += 1;
    total += entry.data.length;
    accept(entry.path, entry.data.length, count, total);
    const value = encode(entry.path, entry.data);
    if (value == null) continue;
    files[entry.path] = value;
  }
  if (Object.keys(files).length === 0) throw new Error("The zip had no project files.");
  return files;
}
