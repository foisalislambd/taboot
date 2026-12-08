import {
  shellQuote,
  withPathPrefix,
  type ProjectFiles,
  type ProjectTemplate,
  type RunPlan,
  type TabootSession,
  type TemplatePack,
  type TemplateRuntime,
} from "@taboot/kernel";

export interface GuestEnv {
  path: string;
  /** Node's musl build needs libgcc beside Alpine's loader. */
  libs: boolean;
}

/** Guest directory the page installs bundled interpreters into. */
export const RUNTIME_BIN_DIR = "/tmp/taboot-bin";

const cache = new Map<string, Uint8Array>();

function assetUrl(asset: string): string {
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(asset) || asset.includes("..")) {
    throw new Error(`Refusing runtime asset ${asset}`);
  }
  return `${import.meta.env.BASE_URL}runtimes/${asset}`;
}

async function loadAsset(asset: string, label: string, onStatus: (line: string) => void): Promise<Uint8Array> {
  const cached = cache.get(asset);
  if (cached) return cached;
  onStatus(`Fetching ${label}…\n`);
  const url = assetUrl(asset);
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Could not download ${label} (${response.status} ${url})`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  cache.set(asset, bytes);
  return bytes;
}

function megabytes(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * Install `runtime` when the guest does not already have a real copy.
 * The unkernel `node` shim sits on PATH and only downloads Node when
 * the guest has network, so it does not count as installed.
 * Returns true when Run should prefer `/tmp/taboot-bin`.
 */
export async function ensureGuestRuntime(
  session: TabootSession,
  files: ProjectFiles,
  runtime: TemplateRuntime,
  onStatus: (line: string) => void,
): Promise<boolean> {
  if (!/^[a-z0-9]+$/.test(runtime.bin)) throw new Error(`Refusing runtime name ${runtime.bin}`);
  const present = await session.execShell(
    `p=$(command -v ${runtime.bin} 2>/dev/null || true); case "$p" in ""|*/kw/*) exit 1;; *) exit 0;; esac`,
  );
  if (present.exitCode === 0) return false;
  const dest = `${RUNTIME_BIN_DIR}/${runtime.bin}`;
  const check = await session.execShell(`test -x ${dest}`);
  if (check.exitCode === 0) return true;

  const bytes = await loadAsset(runtime.asset, runtime.label, onStatus);
  onStatus(`Installing ${runtime.label} in the guest (${megabytes(bytes.byteLength)})…\n`);
  const staged = `/.taboot/${runtime.bin}`;
  await waitForGuestFile(session, files, staged, bytes);
  const copy = await session.execShell(
    `mkdir -p ${RUNTIME_BIN_DIR} && cp /work/${staged.slice(1)} ${dest} && chmod 755 ${dest}`,
  );
  files.remove(staged.slice(1));
  if (copy.exitCode !== 0) {
    throw new Error((copy.stderr || copy.stdout || `Could not install ${runtime.label}`).trim());
  }
  return true;
}

async function ensureGuestPack(
  session: TabootSession,
  files: ProjectFiles,
  pack: TemplatePack,
  onStatus: (line: string) => void,
): Promise<void> {
  if (!/^\/tmp\/[a-z0-9][a-z0-9/_-]*$/.test(pack.dest)) throw new Error(`Refusing pack directory ${pack.dest}`);
  if (pack.link && pack.link.to !== "/work/node_modules") throw new Error("Refusing pack link");
  const marker = `${pack.dest}/.taboot-pack-ok`;
  const revision = pack.revision ?? "1";
  const ready = await session.execShell(`[ "$(cat ${marker} 2>/dev/null)" = ${shellQuote(revision)} ]`);
  if (ready.exitCode !== 0) {
    const bytes = await loadAsset(pack.asset, pack.label, onStatus);
    onStatus(`Unpacking ${pack.label} in the guest (${megabytes(bytes.byteLength)})…\n`);
    const staged = `/.taboot/${pack.asset}`;
    await waitForGuestFile(session, files, staged, bytes);
    const unpack = await session.execShell(
      `rm -rf ${pack.dest} && mkdir -p ${pack.dest} && tar -xzf /work/${staged.slice(1)} -C ${pack.dest} && printf %s ${shellQuote(revision)} > ${marker}`,
    );
    files.remove(staged.slice(1));
    if (unpack.exitCode !== 0) {
      throw new Error((unpack.stderr || unpack.stdout || `Could not unpack ${pack.label}`).trim());
    }
  }
  if (pack.link) {
    // A real directory (not a symlink) makes BusyBox `ln -sfn` fail with
    // "File exists". Remove that path first; rm of a symlink does not
    // delete the pack it points at.
    const link = await session.execShell(`rm -rf ${pack.link.to} && ln -sfn ${pack.link.from} ${pack.link.to}`);
    if (link.exitCode !== 0) {
      throw new Error((link.stderr || link.stdout || "Could not link node_modules").trim());
    }
  }
}

/**
 * Host writes land in the mounted project immediately, but the guest
 * sometimes still has a negative lookup cached. Rewrite until `test -f`
 * succeeds, then the caller can read the file.
 */
async function waitForGuestFile(
  session: TabootSession,
  files: ProjectFiles,
  path: string,
  bytes: Uint8Array,
): Promise<void> {
  const guestPath = `/work/${path.replace(/^\//, "")}`;
  let detail = "";
  for (let attempt = 0; attempt < 20; attempt++) {
    files.fs.writeFile(path, bytes);
    const check = await session.execShell(
      `if test -f ${guestPath}; then echo yes; else ls -la /work/.taboot 2>&1; echo no; fi`,
    );
    detail = `${check.stdout}\n${check.stderr}`.trim();
    if (check.stdout.includes("yes")) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Guest cannot see ${guestPath}.\n${detail}`);
}

const LIB_DIR = "/tmp/taboot-lib";

/** Node and Next's SWC are linked against libgcc, which BusyBox Alpine does not ship. */
async function ensureMuslLibs(
  session: TabootSession,
  files: ProjectFiles,
  onStatus: (line: string) => void,
): Promise<void> {
  const ready = await session.execShell(`test -e ${LIB_DIR}/libgcc_s.so.1 && test -e ${LIB_DIR}/libc.so`);
  if (ready.exitCode === 0) return;
  const bytes = await loadAsset("libgcc_s.so.1", "libgcc", onStatus);
  onStatus(`Installing libgcc in the guest (${megabytes(bytes.byteLength)})…\n`);
  files.fs.writeFile("/.taboot/libgcc_s.so.1", bytes);
  const copy = await session.execShell(
    `mkdir -p ${LIB_DIR} && cp /work/.taboot/libgcc_s.so.1 ${LIB_DIR}/libgcc_s.so.1 && ` +
      `if [ -e /lib/libc.musl-aarch64.so.1 ]; then ln -sfn /lib/libc.musl-aarch64.so.1 ${LIB_DIR}/libc.so; ` +
      `else ln -sfn /lib/ld-musl-aarch64.so.1 ${LIB_DIR}/libc.so; fi`,
  );
  files.remove(".taboot/libgcc_s.so.1");
  if (copy.exitCode !== 0) {
    throw new Error((copy.stderr || copy.stdout || "Could not install libgcc").trim());
  }
}

/**
 * Install every runtime and pack a template needs.
 * `path` is a PATH prefix. `libs` means the command must set LD_LIBRARY_PATH.
 */
export async function prepareTemplate(
  session: TabootSession,
  files: ProjectFiles,
  template: ProjectTemplate,
  onStatus: (line: string) => void,
): Promise<GuestEnv> {
  const dirs: string[] = [];
  let libs = false;
  if (template.runtime) {
    const bundled = await ensureGuestRuntime(session, files, template.runtime, onStatus);
    if (bundled) dirs.push(RUNTIME_BIN_DIR);
    if (template.runtime.bin === "node") {
      await ensureMuslLibs(session, files, onStatus);
      libs = true;
    }
  }
  for (const pack of template.packs ?? []) {
    await ensureGuestPack(session, files, pack, onStatus);
    if (pack.path) dirs.push(pack.path);
  }
  return { path: dirs.join(":"), libs };
}

/** Apply the guest PATH and libgcc location to a run plan. */
export function applyGuestEnv(plan: RunPlan, env: GuestEnv): RunPlan {
  let next = env.path ? withPathPrefix(plan, env.path) : plan;
  if (!env.libs) return next;
  const ld = `LD_LIBRARY_PATH="${LIB_DIR}:$LD_LIBRARY_PATH" `;
  if (next.kind === "shell") return { kind: "shell", command: ld + next.command, label: next.label };
  const args = next.args.map(shellQuote).join(" ");
  return { kind: "shell", command: `${ld}${next.file}${args ? ` ${args}` : ""}`, label: next.label };
}

export function commandWithGuestEnv(command: string, env: GuestEnv): string {
  const parts: string[] = [];
  if (env.libs) parts.push(`LD_LIBRARY_PATH="${LIB_DIR}:$LD_LIBRARY_PATH"`);
  if (env.path) parts.push(`PATH="${env.path}:$PATH"`);
  return parts.length > 0 ? `${parts.join(" ")} ${command}` : command;
}
