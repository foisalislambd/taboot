import {
  archiveToMemoryFs,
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

/** Copy .node/.so off the 9p mount so dlopen can mmap them, then bind them back. */
function localizeNativesCommand(dest: string): string {
  const name = dest.slice(dest.lastIndexOf("/") + 1);
  return [
    "set -e",
    `dest=${dest}`,
    `base=/tmp/taboot-native/${name}`,
    `find "$dest" -type f \\( -name '*.node' -o -name '*.so' -o -name '*.so.*' \\) > /tmp/taboot-native-list`,
    `while IFS= read -r src; do`,
    `  [ -n "$src" ] || continue`,
    `  rel=\${src#"$dest"/}`,
    `  dst="$base/$rel"`,
    `  mkdir -p "$(dirname "$dst")"`,
    `  cp "$src" "$dst"`,
    `  mount --bind "$dst" "$src"`,
    `done < /tmp/taboot-native-list`,
  ].join("\n");
}

/**
 * Extract a node_modules pack in the browser and mount it. Returns false
 * when the guest should unpack the tarball itself.
 */
async function mountPack(
  session: TabootSession,
  pack: TemplatePack,
  bytes: Uint8Array,
  revision: string,
  onStatus: (line: string) => void,
): Promise<boolean> {
  const marker = `${pack.dest}/.taboot-pack-ok`;
  onStatus(`Extracting ${pack.label} (${megabytes(bytes.byteLength)})…\n`);
  try {
    const tree = await archiveToMemoryFs(bytes);
    tree.writeFile("/.taboot-pack-ok", revision);
    await session.mountTree(pack.dest, tree);
    const seen = await session.execShell(
      `ok=0; for i in 1 2 3 4 5 6 7 8 9 10; do [ "$(cat ${marker} 2>/dev/null)" = ${shellQuote(revision)} ] && ok=1 && break; sleep 0.3; done; [ "$ok" = 1 ]`,
    );
    if (seen.exitCode !== 0) throw new Error("The mounted pack is not visible in the guest yet");
    // bind mounts need root. execShell's default user on the distro is not root.
    const localize = await session.execShell(localizeNativesCommand(pack.dest), { user: 0 });
    if (localize.exitCode !== 0) {
      throw new Error((localize.stderr || localize.stdout || "Could not place native addons on the guest disk").trim());
    }
    onStatus(`${pack.label} is ready.\n`);
    return true;
  } catch (mountError) {
    const reason = mountError instanceof Error ? mountError.message : String(mountError);
    onStatus(`Browser extract could not be used (${reason}). Unpacking inside the guest…\n`);
    const existing = session.vm.mounts.get(pack.dest);
    if (existing?.mounted) await existing.unmount({ timeout: 60_000 }).catch(() => undefined);
    return false;
  }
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
    // node_modules packs are extracted in the browser and mounted. Guest
    // tar of the Next archive is tens of thousands of files plus gzip,
    // and that does not finish before the preview stops waiting. Native
    // addons are copied onto the guest disk: the 9p cache cannot mmap them.
    const mounted = pack.link ? await mountPack(session, pack, bytes, revision, onStatus) : false;
    if (!mounted) {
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
  }
  if (pack.link) {
    // A symlink to the pack sits outside the project. Turbopack rejects
    // that and webpack then spends minutes compiling the starter over 9p.
    // A recursive bind is a real directory inside /work, and it keeps the
    // native-addon binds that were placed on the pack (a plain bind would
    // hide them, and dlopen cannot mmap 9p). Umount before removing the
    // path: rm of a live mount would delete the pack itself.
    const to = pack.link.to;
    const from = pack.link.from;
    const link = await session.execShell(
      `if grep -q ' ${to} ' /proc/mounts; then umount ${to} || umount -l ${to} || exit 1; fi; ` +
        `rm -rf ${to} && mkdir -p ${to} && mount --rbind ${from} ${to}`,
      { user: 0 },
    );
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
  if (template.server && template.runtime?.bin === "node") {
    await freeListenPort(session, template.server.port, libs, dirs);
  }
  return { path: dirs.join(":"), libs };
}

const FREE_PORT_SCRIPT = `
const fs = require("fs");
const port = Number(process.argv[2]);
const hex = port.toString(16).toUpperCase().padStart(4, "0");
function inodes(file) {
  let text = "";
  try { text = fs.readFileSync(file, "utf8"); } catch (e) { return []; }
  const found = [];
  for (const line of text.split("\\n")) {
    const parts = line.trim().split(/\\s+/);
    if (parts.length < 10 || parts[3] !== "0A") continue;
    if (!(parts[1] || "").endsWith(":" + hex)) continue;
    found.push(parts[9]);
  }
  return found;
}
const want = new Set(inodes("/proc/net/tcp").concat(inodes("/proc/net/tcp6")));
if (want.size === 0) process.exit(0);
const killed = new Set();
for (const pid of fs.readdirSync("/proc")) {
  if (!/^\\d+$/.test(pid)) continue;
  let fds = [];
  try { fds = fs.readdirSync("/proc/" + pid + "/fd"); } catch (e) { continue; }
  for (const fd of fds) {
    let link = "";
    try { link = fs.readlinkSync("/proc/" + pid + "/fd/" + fd); } catch (e) { continue; }
    const match = /^socket:\\[(\\d+)\\]$/.exec(link);
    if (match && want.has(match[1])) killed.add(pid);
  }
}
for (const pid of killed) {
  try { process.kill(Number(pid), "SIGKILL"); } catch (e) {}
}
`.trim();

/** A previous dev server can still hold the port. Next stays on 8000 or exits, so the preview would keep showing the old app. */
async function freeListenPort(session: TabootSession, port: number, libs: boolean, dirs: string[]): Promise<void> {
  const script = "/.taboot/free-port.cjs";
  const path = dirs.length > 0 ? `PATH="${dirs.join(":")}:$PATH"` : "";
  const ld = libs ? `LD_LIBRARY_PATH="${LIB_DIR}:$LD_LIBRARY_PATH"` : "";
  const env = [ld, path].filter((part) => part.length > 0).join(" ");
  await waitForGuestFile(session, session.files, script, new TextEncoder().encode(FREE_PORT_SCRIPT));
  await session.execShell(`${env} node /work/${script.slice(1)} ${port}`.trim()).catch(() => undefined);
  session.files.remove(script.slice(1));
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
