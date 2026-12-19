import { createKernel, decodeSnapshot, encodeSnapshot } from "unkernel";
import type {
  BootProgress,
  DistroSource,
  ExecResult,
  FetchInit,
  FsSource,
  GuestSocket,
  KernelHandle,
  KernelSnapshot,
  MountOptions,
  NetSpec,
  Pty,
  Subprocess,
} from "unkernel";
export type { ExecResult, FetchInit, GuestSocket, MountOptions, Pty, Subprocess } from "unkernel";
import { ProjectFiles, normalizeProjectPath } from "./files.js";
import { planForShebang, runPlanFor, type RunPlan } from "./language.js";
import { buildWispBackend, DEFAULT_ALLOWLIST } from "./network.js";

/** Where the project is mounted inside the guest. */
export const WORK_DIR = "/work";

export type NetworkConfig =
  | { mode: "off" }
  | {
      mode: "wisp";
      /** Wisp endpoint(s), e.g. `wss://wisp.taboot.dev/`. */
      servers: string | readonly string[];
      /**
       * Host allowlist for guest traffic. Defaults to
       * {@link DEFAULT_ALLOWLIST}; pass an empty array to disable the
       * allowlist (any host the proxy will carry).
       */
      allowlist?: readonly string[];
    };

export interface BootOptions {
  /**
   * The distro image: a URL the browser can range-request (self-hosted
   * under `/distros/`, or a full GitHub Release asset URL), or, on Node,
   * a local path as returned by `fetchDistro()`.
   */
  distro: string;
  /** Guest RAM in MiB. Default: the SDK's per-device automatic size. */
  memoryMiB?: number;
  /**
   * Guest CPUs. Next and Vite compile on one core unless this is above 1,
   * and a one-core compile of the Next starter does not finish inside the
   * preview wait on a two-core CI runner. Default: the kernel's one CPU.
   * Snapshots resume only on the same count.
   */
  cpus?: number;
  /** Run the kernel in a Web Worker (default true). */
  worker?: boolean;
  /**
   * Attach the persistent data disk (OPFS in worker mode, IndexedDB
   * otherwise): guest changes survive reloads. Default true.
   * Data disks are browser stores: on Node the SDK has none, and the
   * boot degrades — with a warning through `log` — to no data disk
   * (see {@link TabootSession.diskBackend}, which reports null then).
   */
  persistentDisk?: boolean;
  /** Guest networking. Default: off. */
  network?: NetworkConfig;
  /** The project to mount at `/work`. Default: a new empty project. */
  files?: ProjectFiles;
  /**
   * A snapshot (from {@link TabootSession.takeSnapshot}) to resume instead
   * of booting fresh. Restoring requires the SAME configuration the
   * snapshot was taken with: the same network mode, the same
   * `persistentDisk`/`worker` choices, and the same {@link ProjectFiles}
   * instance (its files are the guest's `/work`; restoring with a fresh,
   * empty project leaves the guest's open files pointing at nothing).
   * The SDK rejects a boot whose disks/devices/mounts differ from the
   * snapshot's.
   */
  restore?: Uint8Array;
  /**
   * Swap on zram (`/dev/zram0`). `true` uses half of guest memory; a
   * number is that many MiB. Cannot be combined with {@link BootOptions.zswap}.
   * Ignored when restoring a snapshot.
   */
  zram?: boolean | number;
  /**
   * Swap on a data-disk file behind zswap. `true` uses a file the size of
   * guest memory; a number is that many MiB. Needs a persistent data disk.
   * Cannot be combined with {@link BootOptions.zram}. Ignored when restoring.
   */
  zswap?: boolean | number;
  /**
   * Fetch options for the kernel wasm URL. The SDK currently honours only
   * `cache` (see unkernel `CreateKernelOptions.kernelFetch`).
   */
  kernelFetch?: FetchInit;
  /**
   * HTTP distro reads: check size only, not ETag / Last-Modified. Use this
   * on hosts whose edge nodes disagree on validators (GitHub Pages).
   */
  ignoreValidator?: boolean;
  /**
   * HTTP distro reads: take turns on the browser HTTP cache and fetch
   * aligned blocks as `?kwb=<n>`. Default: the SDK's (on in browsers).
   * Set `false` if a host mishandles the query string.
   */
  cacheTurns?: boolean;
  /**
   * SHA-256 (hex) of the distro image. A snapshot records this stamp
   * instead of the URL, size and ETag, so restore matches the same image
   * even when the URL or validators change.
   */
  distroSha256?: string;
  /**
   * Inode numbering for the `/work` mount. `"path"` keeps numbers stable
   * across remounts of the same paths (needed to restore a snapshot onto
   * another copy of the tree). Default: the SDK's `"backend"`.
   */
  inodes?: MountOptions["inodes"];
  onProgress?: (progress: BootProgress) => void;
  log?: (message: string) => void;
}

export interface StreamingRun {
  /** Resolves with how the program ended. */
  done: Promise<{ type: string; code?: number; signal?: number }>;
  /** Terminate the program (SIGTERM; it may trap or ignore it). */
  stop: () => void;
  /** Kill the program (SIGKILL; cannot be trapped or ignored). */
  kill: () => void;
}

/**
 * A booted Taboot guest: one Linux machine, its project files, and the
 * operations the web app needs. A thin, honest wrapper over the unkernel
 * SDK — every method maps to a real SDK call.
 */
export class TabootSession {
  readonly vm: KernelHandle;
  readonly files: ProjectFiles;
  /**
   * The data-disk backend this session actually booted with ("opfs" or
   * "idb"), or null when no persistent disk was attached. Pass it to
   * {@link resetPersistentDisk} — resetting the other store would leave
   * the real disk untouched.
   */
  readonly diskBackend: "opfs" | "idb" | null;

  private constructor(vm: KernelHandle, files: ProjectFiles, diskBackend: "opfs" | "idb" | null) {
    this.vm = vm;
    this.files = files;
    this.diskBackend = diskBackend;
  }

  static async boot(options: BootOptions): Promise<TabootSession> {
    const files = options.files ?? new ProjectFiles();
    const persistentDisk = options.persistentDisk ?? true;

    let restore: KernelSnapshot | undefined;
    if (options.restore) restore = decodeSnapshot(options.restore);

    if (options.zram && options.zswap) {
      throw new Error("zram and zswap cannot be enabled together");
    }

    const base = {
      distro: resolveDistroSource(options),
      memoryMiB: options.memoryMiB,
      cpus: options.cpus,
      zram: options.zram,
      zswap: options.zswap,
      kernelFetch: options.kernelFetch,
      mounts: {
        [WORK_DIR]: options.inodes ? { fs: files.fs, inodes: options.inodes } : files.fs,
      },
      onProgress: options.onProgress,
      log: options.log,
      restore,
    };

    const network = options.network ?? { mode: "off" as const };
    const needsPolicy = network.mode === "wisp" && networkNeedsPolicy(network);
    // policyBackend is a live object, so it cannot cross into a worker:
    // an allowlisted boot runs inline, with the policy enforced here.
    // The EFFECTIVE worker flag (not the requested one) must also choose
    // the data-disk backend: OPFS disks only work in worker mode, and an
    // inline boot handed an OPFS spec silently falls back to a throwaway
    // in-memory disk — persistence would vanish without any error.
    const shape = bootShape(options);
    const effectiveWorker = shape.worker;
    const effectiveDisks = persistentDisk
      ? [
          {
            kind: "data" as const,
            template: "bundled" as const,
            backend: shape.diskBackend,
          },
        ]
      : [];
    const createVm = async (disks: typeof effectiveDisks): Promise<KernelHandle> => {
      if (needsPolicy && network.mode === "wisp") {
        const backend = buildWispBackend(network.servers, network.allowlist ?? DEFAULT_ALLOWLIST);
        return createKernel({ ...base, disks, net: backend, worker: false });
      }
      if (network.mode === "wisp") {
        const servers = typeof network.servers === "string" ? network.servers : [...network.servers];
        const spec: NetSpec = { kind: "net", backend: { kind: "wisp", servers } };
        return createKernel({ ...base, disks, net: spec, worker: effectiveWorker });
      }
      return createKernel({ ...base, disks, worker: effectiveWorker });
    };
    let vm: KernelHandle;
    let diskBackend: "opfs" | "idb" | null = persistentDisk ? shape.diskBackend : null;
    try {
      vm = await createVm(effectiveDisks);
    } catch (error) {
      // Data disks are browser stores (OPFS/IndexedDB): on Node the SDK
      // refuses them outright ("disk kind \"data\" is not available on
      // this platform"). Degrading SILENTLY is not an option — but
      // neither is making persistentDisk: true unusable for every Node
      // consumer (the MCP server included). Retry without the disk and
      // say so loudly through the host's log.
      const message = error instanceof Error ? error.message : String(error);
      if (effectiveDisks.length === 0 || !/not available on this platform/i.test(message)) throw error;
      options.log?.(
        "taboot: persistent data disk is not available on this platform (browser stores only); booting without it — guest disk changes will not persist.",
      );
      vm = await createVm([]);
      diskBackend = null;
    }
    return new TabootSession(vm, files, diskBackend);
  }

  /** Run a program on pipes and collect its output. */
  async exec(
    file: string,
    args: readonly string[] = [],
    opts?: {
      cwd?: string;
      input?: string;
      env?: Record<string, string>;
      /** Guest user to run as (name or uid); default is the distro's `user`. Package installs need `"root"` (or `sudo` inside a shell). */
      user?: string | number;
      /** Abort the run: the program gets SIGKILL and the promise rejects. */
      signal?: AbortSignal;
    },
  ): Promise<ExecResult<string>> {
    return this.vm.exec(file, args, {
      cwd: opts?.cwd ?? WORK_DIR,
      input: opts?.input,
      env: opts?.env,
      user: opts?.user,
      signal: opts?.signal,
    });
  }

  /** Run a shell command line (`sh -lc`) in the project directory. */
  async execShell(
    command: string,
    opts?: { cwd?: string; user?: string | number; signal?: AbortSignal },
  ): Promise<ExecResult<string>> {
    return this.vm.exec("sh", ["-lc", command], {
      cwd: opts?.cwd ?? WORK_DIR,
      user: opts?.user,
      signal: opts?.signal,
    });
  }

  /** Open an interactive login shell on its own pty (for the terminal pane). */
  async spawnShell(cols = 80, rows = 24): Promise<Pty> {
    return this.vm.spawn(undefined, undefined, { cols, rows, cwd: WORK_DIR });
  }

  /** Run a long-lived program on pipes (a dev server, a watcher, ...). */
  async spawnPipes(
    file: string,
    args: readonly string[],
    opts?: { cwd?: string; user?: string | number },
  ): Promise<Subprocess> {
    return this.vm.spawn(file, args, { pty: false, cwd: opts?.cwd ?? WORK_DIR, user: opts?.user });
  }

  /** Run a shell command line on pipes (a dev server from a template). */
  async spawnShellPipes(command: string, opts?: { cwd?: string; user?: string | number }): Promise<Subprocess> {
    return this.vm.spawn("sh", ["-lc", command], { pty: false, cwd: opts?.cwd ?? WORK_DIR, user: opts?.user });
  }

  /**
   * Run a project file (language auto-detected) and stream its output.
   * `onChunk` receives decoded stdout/stderr chunks as they arrive.
   */
  async runFileStreaming(
    projectPath: string,
    onChunk: (stream: "stdout" | "stderr", text: string) => void,
  ): Promise<StreamingRun> {
    // normalizeProjectPath rejects ".." and empty paths, so a project
    // path can never escape /work (ProjectFiles enforces the same rule).
    const guestPath = `${WORK_DIR}${normalizeProjectPath(projectPath)}`;
    let plan = runPlanFor(guestPath);
    if (!plan) {
      // Extensionless scripts and shebang-led files: sniff the first line.
      const content = this.files.readText(projectPath);
      const firstLine = content?.split("\n", 1)[0] ?? "";
      plan = planForShebang(firstLine, guestPath);
    }
    if (!plan) throw new Error(`Don't know how to run ${projectPath}`);
    return this.runPlanStreaming(plan, onChunk);
  }

  /** Stream a run plan's output; see {@link runFileStreaming}. */
  async runPlanStreaming(
    plan: RunPlan,
    onChunk: (stream: "stdout" | "stderr", text: string) => void,
  ): Promise<StreamingRun> {
    const proc =
      plan.kind === "exec"
        ? await this.spawnPipes(plan.file, plan.args)
        : await this.spawnShellPipes(plan.command);
    let failure: unknown;
    const pump = (stream: ReadableStream<Uint8Array>, name: "stdout" | "stderr"): void => {
      // One decoder per stream: a shared decoder's partial multi-byte
      // state would corrupt interleaved stdout/stderr chunks.
      const decoder = new TextDecoder();
      stream
        .pipeTo(
          new WritableStream({
            write: (chunk) => onChunk(name, decoder.decode(chunk, { stream: true })),
            close: () => {
              const tail = decoder.decode();
              if (tail) onChunk(name, tail);
            },
          }),
        )
        .catch((err: unknown) => {
          // A dead stream is never read again, and the guest's output is
          // credit-gated on reads: without intervention the program
          // blocks forever and `done` never settles. Kill the process
          // and surface the failure through `done` instead.
          if (failure === undefined) failure = err;
          try {
            proc.kill("SIGKILL");
          } catch {
            // Already gone.
          }
        });
    };
    pump(proc.stdout, "stdout");
    pump(proc.stderr, "stderr");
    return {
      done: proc.ended.then((end) => {
        if (failure !== undefined) throw failure;
        return end.type === "exit"
          ? { type: "exit", code: end.code }
          : end.type === "signal"
            ? { type: "signal", signal: end.signal }
            : { type: end.type };
      }),
      stop: () => {
        proc.kill("SIGTERM");
      },
      kill: () => {
        proc.kill("SIGKILL");
      },
    };
  }

  /**
   * HTTP request to a server running inside the guest (its 127.0.0.1).
   * Used by the preview pane: the response is the guest server's own.
   */
  async fetchGuest(port: number, path = "/", init?: RequestInit): Promise<Response> {
    return this.vm.fetch(guestFetchUrl(port, path), init);
  }

  /**
   * TCP connection to a server on the guest's loopback. The preview uses
   * this to carry a WebSocket handshake the browser cannot open itself.
   */
  connectGuest(port: number): Promise<GuestSocket> {
    return this.vm.connect(port, { timeout: 15_000 });
  }

  /**
   * Call `callback` when a guest program knocks on host vsock `port`
   * (unkernel `vsock.onKnock`): the connection is refused, and the
   * callback runs so a waiter can retry at once. kwtty uses this when a
   * guest server starts listening, if the guest image sends that knock.
   * Returns the unsubscribe function.
   */
  onKnock(port: number, callback: () => void): () => void {
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error(`Guest port must be an integer 1-65535, got ${String(port)}`);
    }
    const vsock = this.vm.vsock;
    if (!vsock?.onKnock) {
      throw new Error("Guest port notifications are not available on this kernel");
    }
    return vsock.onKnock(port, callback);
  }

  /**
   * Mount a host file tree at a `/tmp/taboot-*` path. Used for runtime
   * packs that were extracted in the browser instead of by guest tar.
   */
  async mountTree(guestPath: string, fs: FsSource, opts?: Pick<MountOptions, "inodes">): Promise<void> {
    if (!/^\/tmp\/[a-z0-9][a-z0-9/_-]*$/.test(guestPath)) {
      throw new Error(`Refusing mount path ${guestPath}`);
    }
    const existing = this.vm.mounts.get(guestPath);
    if (existing?.mounted) await existing.unmount({ timeout: 60_000 });
    await this.execShell(`mkdir -p ${guestPath}`);
    await this.vm.mount(guestPath, fs, {
      timeout: 120_000,
      requestTimeout: 180_000,
      inodes: opts?.inodes,
    });
  }

  /**
   * Save a snapshot of the running machine as bytes (store it, pass it
   * back as `restore` on a later boot). The snapshot stops the guest
   * unless `stop: false` is passed; a stopped snapshot is the reliable
   * kind, because the guest's disks must not change afterwards.
   *
   * Note: snapshots capture the guest's memory and state, not the
   * project files (those live in {@link ProjectFiles} on the host and
   * are re-mounted on restore).
   */
  async takeSnapshot(opts?: { stop?: boolean }): Promise<Uint8Array> {
    // No `commit` callback: in the SDK, passing one IMPLIES stop (it
    // would silently override `stop: false`), and the worker host
    // already synthesizes the mount-saving commit on its own when no
    // commit is given.
    const snapshot = await this.vm.snapshot({ stop: opts?.stop ?? true });
    return encodeSnapshot(snapshot);
  }

  /** Flush the guest's disks. */
  async sync(): Promise<boolean> {
    return this.vm.sync();
  }

  /** Stop the guest now (no clean shutdown; call {@link sync} first). */
  async stop(): Promise<void> {
    await this.vm.stop();
  }
}

/**
 * URL for {@link TabootSession.fetchGuest}. The request stays on the
 * guest's loopback: a path like `@evil.example/` or a non-integer port
 * must not retarget the host the way string concatenation can.
 */
export function guestFetchUrl(port: number, path = "/"): string {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Guest port must be an integer 1-65535, got ${String(port)}`);
  }
  if (typeof path !== "string" || path.includes("\0") || path.includes("\r") || path.includes("\n")) {
    throw new Error("Guest fetch path is not a valid path");
  }
  const clean = path.startsWith("/") ? path : `/${path}`;
  let url: URL;
  try {
    url = new URL(`http://localhost:${port}${clean}`);
  } catch {
    throw new Error("Guest fetch path is not a valid path");
  }
  // Port 80 is the default for http and serializes as an empty port.
  const baseline = new URL(`http://localhost:${port}/`);
  if (url.hostname !== baseline.hostname || url.port !== baseline.port) {
    throw new Error("Guest fetch must stay on the guest loopback");
  }
  return url.href;
}

/**
 * Distro argument for `createKernel`. A plain path/URL is enough unless
 * the caller asked for HTTP-disk options or a sha256 snapshot stamp, in
 * which case the SDK needs a disk spec.
 */
export function resolveDistroSource(
  options: Pick<BootOptions, "distro" | "distroSha256" | "ignoreValidator" | "cacheTurns">,
): DistroSource {
  const sha256 = options.distroSha256;
  if (sha256 !== undefined && !/^[0-9a-fA-F]{64}$/.test(sha256)) {
    throw new Error("distroSha256 must be a 64-character hex SHA-256");
  }
  const wantsHttp =
    options.ignoreValidator !== undefined || options.cacheTurns !== undefined || sha256 !== undefined;
  if (!wantsHttp) return options.distro;
  if (isHttpDistro(options.distro)) {
    return {
      kind: "http",
      url: options.distro,
      sha256,
      ignoreValidator: options.ignoreValidator,
      cacheTurns: options.cacheTurns,
    };
  }
  return { kind: "file", path: options.distro, sha256 };
}

function isHttpDistro(distro: string): boolean {
  if (/^(https?:|blob:|data:)/i.test(distro)) return true;
  // Same-origin site paths (`/distros/alpine.erofs`, `/taboot/distros/...`).
  // Node `fetchDistro()` paths are absolute filesystem paths and must stay
  // file disks, even when they start with `/`.
  return distro.startsWith("/") && /\/distros\/[^/?#]+\.erofs(?:$|[?#])/.test(distro);
}

export function networkNeedsPolicy(network: Extract<NetworkConfig, { mode: "wisp" }>): boolean {
  // A policy is only needed when an allowlist applies: the caller's list,
  // or the default list when none was given. An explicit empty list
  // means "no allowlist", which the worker-mode spec can carry.
  return network.allowlist === undefined || network.allowlist.length > 0;
}

export interface BootShape {
  /** The worker flag the boot will actually use (after policy forcing). */
  worker: boolean;
  /** The data-disk backend that pairs with that worker flag. */
  diskBackend: "opfs" | "idb";
}

/**
 * The effective boot shape for a set of {@link BootOptions}: whether the
 * kernel will really run in a worker, and which data-disk backend that
 * implies. Pure and exported so hosts can know — without booting —
 * which store {@link resetPersistentDisk} must target (a live session
 * also reports it as {@link TabootSession.diskBackend}).
 */
export function bootShape(options: Pick<BootOptions, "worker" | "network">): BootShape {
  const requestedWorker = options.worker ?? true;
  const network = options.network ?? { mode: "off" as const };
  const needsPolicy = network.mode === "wisp" && networkNeedsPolicy(network);
  const worker = needsPolicy ? false : requestedWorker;
  return { worker, diskBackend: worker ? "opfs" : "idb" };
}

/**
 * Delete the persistent data disk, so the next boot starts from a fresh
 * guest disk. The guest must not be running with the disk attached.
 * `backend` is required: it must match the backend the session booted
 * with ("opfs" for worker-mode boots, "idb" for inline boots) — deleting
 * the other store would leave the real disk untouched.
 */
export async function resetPersistentDisk(backend: "opfs" | "idb"): Promise<void> {
  // resetDataDisk exists only in the SDK's web entry (it manages the
  // browser's OPFS/IndexedDB stores), so it is loaded dynamically: a
  // static import would break the Node entry, which has no data disks.
  const mod = (await import("unkernel")) as unknown as {
    resetDataDisk?: (opts: { backend: "opfs" | "idb" }) => Promise<void>;
  };
  if (!mod.resetDataDisk) {
    throw new Error("Resetting the data disk is only available in the browser build of the SDK");
  }
  await mod.resetDataDisk({ backend });
}
