import type { ProjectFiles, TabootSession, TemplateRuntime } from "@taboot/kernel";

/** Guest directory the page installs bundled interpreters into. */
export const RUNTIME_BIN_DIR = "/tmp/taboot-bin";

const cache = new Map<string, Uint8Array>();

/**
 * Make `runtime.bin` executable in the guest. The Alpine image ships
 * only BusyBox, and GitHub Pages cannot open a Wisp connection, so the
 * interpreter is fetched from this site (same origin) and copied in.
 * A binary already installed this session is left alone.
 */
/**
 * Install `runtime` when the guest does not already have it.
 * Returns true when Run should prefer the bundled binary (it was
 * missing from PATH). A distro package already on PATH is left in
 * charge, so `apk add python3` is not hidden by MicroPython.
 */
export async function ensureGuestRuntime(
  session: TabootSession,
  files: ProjectFiles,
  runtime: TemplateRuntime,
  onStatus: (line: string) => void,
): Promise<boolean> {
  if (!/^[a-z0-9]+$/.test(runtime.bin) || !/^[a-z0-9]+$/.test(runtime.asset)) {
    throw new Error(`Refusing runtime name ${runtime.bin}`);
  }
  const present = await session.execShell(`command -v ${runtime.bin} >/dev/null 2>&1`);
  if (present.exitCode === 0) return false;
  const dest = `${RUNTIME_BIN_DIR}/${runtime.bin}`;
  const check = await session.execShell(`test -x ${dest}`);
  if (check.exitCode === 0) return true;

  let bytes = cache.get(runtime.asset);
  if (!bytes) {
    onStatus(`Fetching ${runtime.label}…\n`);
    const url = `${import.meta.env.BASE_URL}runtimes/${runtime.asset}`;
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Could not download ${runtime.label} (${response.status} ${url})`);
    }
    bytes = new Uint8Array(await response.arrayBuffer());
    cache.set(runtime.asset, bytes);
  }
  onStatus(`Installing ${runtime.label} in the guest (${Math.max(1, Math.round(bytes.byteLength / 1024))} KB)…\n`);
  files.fs.writeFile(`/.taboot/${runtime.bin}`, bytes);
  const copy = await session.execShell(
    `mkdir -p ${RUNTIME_BIN_DIR} && cp /work/.taboot/${runtime.bin} ${dest} && chmod 755 ${dest}`,
  );
  files.remove(".taboot");
  if (copy.exitCode !== 0) {
    throw new Error((copy.stderr || copy.stdout || `Could not install ${runtime.label}`).trim());
  }
  return true;
}
