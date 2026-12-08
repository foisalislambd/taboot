import { createKernel, decodeSnapshot, encodeSnapshot } from "unkernel";
import type {
  BootProgress,
  ExecResult,
  KernelHandle,
  KernelSnapshot,
  NetSpec,
  Pty,
  Subprocess,
} from "unkernel";
export type { ExecResult, Pty, Subprocess } from "unkernel";
import { ProjectFiles } from "./files.js";
import { runPlanFor, type RunPlan } from "./language.js";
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
  /** Run the kernel in a Web Worker (default true). */
  worker?: boolean;
  /**
   * Attach the persistent data disk (OPFS in worker mode, IndexedDB
   * otherwise): guest changes survive reloads. Default true.
   */
  persistentDisk?: boolean;
  /** Guest networking. Default: off. */
  network?: NetworkConfig;
  /** The project to mount at `/work`. Default: a new empty project. */
  files?: ProjectFiles;
  /** A snapshot (from {@link TabootSession.takeSnapshot}) to resume instead of booting fresh. */
  restore?: Uint8Array;
  onProgress?: (progress: BootProgress) => void;
  log?: (message: string) => void;
}

export interface StreamingRun {
  /** Resolves with how the program ended. */
  done: Promise<{ type: string; code?: number; signal?: number }>;
  /** Terminate the program. */
  stop: () => void;
}

/**
 * A booted Taboot guest: one Linux machine, its project files, and the
 * operations the web app needs. A thin, honest wrapper over the unkernel
 * SDK — every method maps to a real SDK call.
 */
export class TabootSession {
  readonly vm: KernelHandle;
  readonly files: ProjectFiles;

  private constructor(vm: KernelHandle, files: ProjectFiles) {
    this.vm = vm;
    this.files = files;
  }

  static async boot(options: BootOptions): Promise<TabootSession> {
    const files = options.files ?? new ProjectFiles();
    const worker = options.worker ?? true;
    const persistentDisk = options.persistentDisk ?? true;

    let restore: KernelSnapshot | undefined;
    if (options.restore) restore = decodeSnapshot(options.restore);

    const base = {
      distro: options.distro,
      memoryMiB: options.memoryMiB,
      mounts: { [WORK_DIR]: files.fs },
      onProgress: options.onProgress,
      log: options.log,
      restore,
    };

    const disks = persistentDisk
      ? [
          {
            kind: "data" as const,
            template: "bundled" as const,
            // OPFS disks run in a dedicated worker; inline boots use IndexedDB.
            backend: worker ? ("opfs" as const) : ("idb" as const),
          },
        ]
      : [];

    const network = options.network ?? { mode: "off" as const };
    let vm: KernelHandle;
    if (network.mode === "wisp" && networkNeedsPolicy(network)) {
      // policyBackend is a live object, so it cannot cross into a worker:
      // an allowlisted boot runs inline, with the policy enforced here.
      const backend = buildWispBackend(network.servers, network.allowlist ?? DEFAULT_ALLOWLIST);
      vm = await createKernel({ ...base, disks, net: backend, worker: false });
    } else if (network.mode === "wisp") {
      const servers = typeof network.servers === "string" ? network.servers : [...network.servers];
      const spec: NetSpec = { kind: "net", backend: { kind: "wisp", servers } };
      vm = await createKernel({ ...base, disks, net: spec, worker });
    } else {
      vm = await createKernel({ ...base, disks, worker });
    }
    return new TabootSession(vm, files);
  }

  /** Run a program on pipes and collect its output. */
  async exec(file: string, args: readonly string[] = [], opts?: { cwd?: string; input?: string; env?: Record<string, string> }): Promise<ExecResult<string>> {
    return this.vm.exec(file, args, { cwd: opts?.cwd ?? WORK_DIR, input: opts?.input, env: opts?.env });
  }

  /** Run a shell command line (`sh -lc`) in the project directory. */
  async execShell(command: string, opts?: { cwd?: string }): Promise<ExecResult<string>> {
    return this.vm.exec("sh", ["-lc", command], { cwd: opts?.cwd ?? WORK_DIR });
  }

  /** Open an interactive login shell on its own pty (for the terminal pane). */
  async spawnShell(cols = 80, rows = 24): Promise<Pty> {
    return this.vm.spawn(undefined, undefined, { cols, rows, cwd: WORK_DIR });
  }

  /** Run a long-lived program on pipes (a dev server, a watcher, ...). */
  async spawnPipes(file: string, args: readonly string[], opts?: { cwd?: string }): Promise<Subprocess> {
    return this.vm.spawn(file, args, { pty: false, cwd: opts?.cwd ?? WORK_DIR });
  }

  /** Run a shell command line on pipes (a dev server from a template). */
  async spawnShellPipes(command: string, opts?: { cwd?: string }): Promise<Subprocess> {
    return this.vm.spawn("sh", ["-lc", command], { pty: false, cwd: opts?.cwd ?? WORK_DIR });
  }

  /**
   * Run a project file (language auto-detected) and stream its output.
   * `onChunk` receives decoded stdout/stderr chunks as they arrive.
   */
  async runFileStreaming(
    projectPath: string,
    onChunk: (stream: "stdout" | "stderr", text: string) => void,
  ): Promise<StreamingRun> {
    const guestPath = `${WORK_DIR}/${projectPath.replace(/^\/+/, "")}`;
    const plan = runPlanFor(guestPath);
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
    const decoder = new TextDecoder();
    const pump = (stream: ReadableStream<Uint8Array>, name: "stdout" | "stderr"): void => {
      stream
        .pipeTo(
          new WritableStream({
            write: (chunk) => onChunk(name, decoder.decode(chunk, { stream: true })),
          }),
        )
        .catch(() => undefined);
    };
    pump(proc.stdout, "stdout");
    pump(proc.stderr, "stderr");
    return {
      done: proc.ended.then((end) =>
        end.type === "exit" ? { type: "exit", code: end.code } : end.type === "signal" ? { type: "signal", signal: end.signal } : { type: end.type },
      ),
      stop: () => {
        proc.kill("SIGTERM");
      },
    };
  }

  /**
   * HTTP request to a server running inside the guest (its 127.0.0.1).
   * Used by the preview pane: the response is the guest server's own.
   */
  async fetchGuest(port: number, path = "/", init?: RequestInit): Promise<Response> {
    const clean = path.startsWith("/") ? path : `/${path}`;
    return this.vm.fetch(`http://localhost:${port}${clean}`, init);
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
    const snapshot = await this.vm.snapshot({
      stop: opts?.stop ?? true,
      // A worker-mode snapshot with host mounts requires a commit step.
      commit: async () => undefined,
    });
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

function networkNeedsPolicy(network: Extract<NetworkConfig, { mode: "wisp" }>): boolean {
  // A policy is only needed when an allowlist applies: the caller's list,
  // or the default list when none was given. An explicit empty list
  // means "no allowlist", which the worker-mode spec can carry.
  return network.allowlist === undefined || network.allowlist.length > 0;
}

/**
 * Delete the persistent data disk, so the next boot starts from a fresh
 * guest disk. The guest must not be running with the disk attached.
 */
export async function resetPersistentDisk(backend: "opfs" | "idb" = "opfs"): Promise<void> {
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
