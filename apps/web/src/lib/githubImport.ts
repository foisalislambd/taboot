import { parseGithubUrl } from "@taboot/kernel";

import { MAX_IMPORT_FILE_BYTES, MAX_IMPORT_FILES, MAX_IMPORT_TOTAL_BYTES } from "./limits";

const MAX_FILES = MAX_IMPORT_FILES;
const MAX_FILE_BYTES = MAX_IMPORT_FILE_BYTES;
const MAX_TOTAL_BYTES = MAX_IMPORT_TOTAL_BYTES;
const SKIP = /(^|\/)(node_modules|\.git|dist|\.next|coverage|vendor)(\/|$)/;

export interface GithubImportResult {
  files: Record<string, string>;
  label: string;
  truncated: string[];
}

interface TreeItem {
  path?: string;
  mode?: string;
  type?: string;
  sha?: string;
  size?: number;
}

function headers(token: string): HeadersInit {
  const out: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "taboot",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (token) out.Authorization = `Bearer ${token}`;
  return out;
}

async function github(url: string, token: string): Promise<Response> {
  const response = await fetch(url, { headers: headers(token) });
  if (response.status === 401 || response.status === 403) {
    const remaining = response.headers.get("x-ratelimit-remaining");
    const body = await response.text().catch(() => "");
    // The rate-limit header is not visible to script unless the response
    // exposes it. GitHub's JSON body still says "rate limit".
    if (remaining === "0" || /rate limit/i.test(body)) {
      throw new Error("GitHub rate limit reached. Add a personal access token (it stays in this tab only) or wait and try again.");
    }
    if (response.status === 401) throw new Error("GitHub rejected that token.");
    throw new Error(`GitHub refused the request (${response.status}). A private repo needs a token with contents access.`);
  }
  if (response.status === 404) throw new Error("GitHub could not find that repository or branch.");
  if (!response.ok) throw new Error(`GitHub returned ${response.status}.`);
  return response;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(binary);
}

function decodeBlob(content: string): { text?: string; binary?: string } {
  const binary = atob(content.replace(/\n/g, ""));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  if (bytes.includes(0)) return { binary: "@@b64:" + bytesToBase64(bytes) };
  return { text: new TextDecoder().decode(bytes) };
}

/**
 * Load a public (or token-authorized) GitHub tree into project files.
 * Uses api.github.com, which allows browser CORS. The token is sent only
 * on those requests and is not stored.
 */
export async function importGithub(input: string, token: string, onStatus: (line: string) => void): Promise<GithubImportResult> {
  const spec = parseGithubUrl(input);
  if (!spec) throw new Error("Use a GitHub URL like https://github.com/owner/repo or owner/repo.");
  const owner = spec.owner;
  const repoName = spec.repo;
  onStatus(`Looking up ${spec.owner}/${spec.repo}…`);
  let ref = spec.ref;
  if (!ref) {
    const repo = (await (await github(`https://api.github.com/repos/${spec.owner}/${spec.repo}`, token)).json()) as { default_branch?: string };
    ref = repo.default_branch || "HEAD";
  }
  onStatus(`Reading the file tree at ${ref}…`);
  const treeResponse = await github(
    `https://api.github.com/repos/${spec.owner}/${spec.repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`,
    token,
  );
  const tree = (await treeResponse.json()) as { tree?: TreeItem[]; truncated?: boolean };
  if (tree.truncated) throw new Error("That repository tree is too large for one GitHub response. Import a subdirectory instead.");
  const prefix = spec.dir ? spec.dir.replace(/\/$/, "") + "/" : "";
  const truncated: string[] = [];
  const blobs = (tree.tree ?? []).filter((item) => {
    if (item.type !== "blob" || !item.path || !item.sha) return false;
    if (prefix && !item.path.startsWith(prefix)) return false;
    const rel = prefix ? item.path.slice(prefix.length) : item.path;
    if (!rel || SKIP.test(rel)) return false;
    if ((item.size ?? 0) > MAX_FILE_BYTES) {
      truncated.push(rel);
      return false;
    }
    return true;
  });
  if (blobs.length > MAX_FILES) {
    throw new Error(`That tree has ${blobs.length} files. The limit is ${MAX_FILES}. Import a subdirectory.`);
  }
  if (blobs.length === 0) throw new Error("No files matched that URL.");
  const files: Record<string, string> = {};
  let total = 0;
  let index = 0;
  const queue = [...blobs];
  async function worker(): Promise<void> {
    for (;;) {
      const item = queue.shift();
      if (!item?.sha || !item.path) return;
      const rel = prefix ? item.path.slice(prefix.length) : item.path;
      onStatus(`Fetching ${rel} (${++index}/${blobs.length})…`);
      const blob = (await (await github(`https://api.github.com/repos/${owner}/${repoName}/git/blobs/${item.sha}`, token)).json()) as {
        content?: string;
        encoding?: string;
      };
      if (blob.encoding !== "base64" || !blob.content) {
        truncated.push(rel);
        continue;
      }
      const decoded = decodeBlob(blob.content);
      const value = decoded.text ?? decoded.binary;
      if (value == null) {
        truncated.push(rel);
        continue;
      }
      if (decoded.binary && !/\.(png|jpe?g|gif|webp|ico|svg|woff2?)$/i.test(rel)) {
        truncated.push(rel);
        continue;
      }
      total += value.length;
      if (total > MAX_TOTAL_BYTES) throw new Error(`Import stopped at ${MAX_TOTAL_BYTES / 1000} KB. Try a subdirectory.`);
      files[rel] = value;
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
  return { files, label: `${spec.owner}/${spec.repo}${spec.dir ? "/" + spec.dir : ""}`, truncated };
}
