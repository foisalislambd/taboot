import { useCallback, useEffect, useRef, useState } from "react";
import {
  ProjectFiles,
  TEMPLATES,
  WORK_DIR,
  coerceProjectTree,
  TabootSession,
  checkBrowserSupport,
  detectLanguage,
  isRunnable,
  normalizeProjectPath,
  planForShebang,
  resetPersistentDisk,
  runPlanFor,
  shellPlan,
  shellQuote,
  supportHints,
  assessDependencies,
  detectProject,
  ensureDevBase,
  isGeneratedProjectPath,
  templateById,
  type ProjectTemplate,
  type RunPlan,
  type StreamingRun,
} from "@taboot/kernel";
import BootScreen, { type BootPhase } from "./components/BootScreen";
import CommandPalette, { type Command } from "./components/CommandPalette";
import EditorPane from "./components/EditorPane";
import FileTree from "./components/FileTree";
import ImportDialog from "./components/ImportDialog";
import OutputPane from "./components/OutputPane";
import PreviewPane from "./components/PreviewPane";
import QuickOpen from "./components/QuickOpen";
import SettingsPanel from "./components/SettingsPanel";
import TaskTerminal, { type TaskRunner } from "./components/TaskTerminal";
import TerminalPane from "./components/TerminalPane";
import WelcomeScreen from "./components/WelcomeScreen";
import ProblemsPane, { type ProblemItem } from "./components/ProblemsPane";
import { coiEnabled, defaultWispUrl } from "./config";
import { filesFromDrop } from "./lib/dropFiles";
import { explainKernelDistroError } from "./lib/distroSource";
import { importGithub } from "./lib/githubImport";
import { ingestFileList, ingestZip } from "./lib/ingest";
import { DISTRO_SHA256 } from "./lib/distroSource";
import { resolveDistroUrl } from "./lib/loadDistro";
import { bindPreviewSession, guestPreviewBase } from "./lib/previewProxy";
import { describeProblem, drainGlobalProblems } from "./lib/problems";
import { commandWithGuestEnv, prepareTemplate } from "./lib/runtimes";
import { loadJSON, loadSettings, loadWorkspace, saveJSON, type TabootSettings } from "./lib/storage";
import { zipStore } from "./lib/zip";

function useNarrow(): boolean {
  const query = "(max-width: 1100px)";
  const [narrow, setNarrow] = useState(() => typeof window !== "undefined" && window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const onChange = () => setNarrow(media.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);
  return narrow;
}

function commandOf(plan: RunPlan): string {
  if (plan.kind === "shell") return plan.command;
  return [plan.file, ...plan.args.map(shellQuote)].filter((part) => part.length > 0).join(" ");
}

function describeBoot(progress: { stage: string; what?: string; loaded?: number; total?: number }): string {
  if (progress.stage === "download") {
    const total = progress.total ?? 0;
    const loaded = progress.loaded ?? 0;
    const pct = total > 0 ? ` ${Math.min(100, Math.round((loaded / total) * 100))}%` : "";
    return `Downloading ${progress.what ?? "files"}${pct}`;
  }
  if (progress.stage === "compile" || progress.stage === "compiled") return "Compiling the kernel…";
  if (progress.stage === "memory") return "Reserving guest memory…";
  if (progress.stage === "instantiate") return "Starting the kernel…";
  if (progress.stage === "start") return "Booting Linux…";
  if (progress.stage === "worker") return "Starting the kernel worker…";
  return progress.stage;
}

function planForRun(template: ProjectTemplate | null, projectPath: string, files: ProjectFiles): RunPlan {
  const guestPath = `${WORK_DIR}${normalizeProjectPath(projectPath)}`;
  let plan: RunPlan | null = null;
  if (template?.run && template.mainFile === projectPath) {
    plan = shellPlan(template.run.replaceAll("{file}", shellQuote(guestPath)));
  }
  if (!plan) plan = runPlanFor(guestPath);
  if (!plan) {
    const content = files.readText(projectPath);
    const firstLine = content?.split("\n", 1)[0] ?? "";
    plan = planForShebang(firstLine, guestPath);
  }
  if (!plan) throw new Error(`Don't know how to run ${projectPath}`);
  return plan;
}

type Phase = BootPhase | "ready";
type Side = "explorer" | "settings";
type PanelTab = "terminal" | "output" | "problems";

function shouldAutoRun(template: ProjectTemplate | null, file: string | null): boolean {
  if (template?.server) return true;
  if (template?.run && file != null && template.mainFile === file) return true;
  return file != null && isRunnable(file);
}

function looksLikeGithub(text: string): boolean {
  if (text.length > 300) return false;
  if (/^https?:\/\/(www\.)?github\.com\/[^/\s]+\/[^/\s]+/i.test(text)) return true;
  return /^[\w.-]+\/[\w.-]+$/.test(text);
}

interface RunHandle {
  streaming: StreamingRun | null;
  cancelled: boolean;
}

function loadEntered(): boolean {
  if (loadJSON<boolean>("entered.v1", false) === true) return true;
  return loadJSON<unknown>("project.v1", null) != null;
}

/** CPUs for the guest. One core leaves Next's dev compile single-threaded. */
function guestCpus(memoryMiB: number): number {
  // The 512 MiB boot is the small smoke. Extra CPUs share the guest's
  // memory, so that size stays on one core.
  if (memoryMiB > 0 && memoryMiB < 1024) return 1;
  const cores = typeof navigator === "undefined" ? 1 : navigator.hardwareConcurrency || 1;
  return Math.max(1, Math.min(cores, 4));
}

export default function App() {
  const [phase, setPhase] = useState<Phase>("checking");
  const [hints, setHints] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [noticeTone, setNoticeTone] = useState<"info" | "warn">("warn");
  const [problems, setProblems] = useState<ProblemItem[]>([]);
  const [banner, setBanner] = useState<ProblemItem | null>(null);
  const [dropActive, setDropActive] = useState(false);
  const [savedLabel, setSavedLabel] = useState("Saved");
  const [theme, setTheme] = useState<"dark" | "light">(() =>
    loadJSON<string>("theme.v1", "dark") === "light" ? "light" : "dark",
  );
  const [entered, setEntered] = useState(loadEntered);
  const [picker, setPicker] = useState(() => !loadEntered());
  const [palette, setPalette] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [importer, setImporter] = useState(false);
  const [side, setSide] = useState<Side | null>(() => {
    const saved = loadWorkspace();
    if (saved) return saved.side;
    // A phone-width window uses the sidebar as a drawer. Starting it
    // open covers the editor and the terminal, so the first view is the code.
    if (window.matchMedia("(max-width: 1100px)").matches) return null;
    return "explorer";
  });
  const [showPreview, setShowPreview] = useState(() => {
    const saved = loadWorkspace();
    if (saved) return saved.showPreview;
    return false;
  });
  const [panelTab, setPanelTab] = useState<PanelTab>(() => loadWorkspace()?.panelTab ?? "terminal");
  const [panelOpen, setPanelOpen] = useState(() => loadWorkspace()?.panelOpen ?? true);
  const [launchId, setLaunchId] = useState(0);
  const [dirty, setDirty] = useState<ReadonlySet<string>>(() => new Set());
  const [sidebarWidth, setSidebarWidth] = useState(() => loadWorkspace()?.sidebarWidth ?? 264);
  const [panelHeight, setPanelHeight] = useState(() => loadWorkspace()?.panelHeight ?? 220);
  const [previewTick, setPreviewTick] = useState(0);
  const [bootLine, setBootLine] = useState("");

  const [settings, setSettings] = useState<TabootSettings>(() => loadSettings());
  const [session, setSession] = useState<TabootSession | null>(null);
  const sessionRef = useRef<TabootSession | null>(null);
  const bootGenRef = useRef(0);

  const [files] = useState<ProjectFiles>(() => {
    const template = { ...templateById("python")!.files };
    const stored = loadJSON<unknown>("project.v1", null);
    if (stored == null) return new ProjectFiles(template);
    if (typeof stored !== "object" || Array.isArray(stored)) return new ProjectFiles(template);
    return new ProjectFiles(coerceProjectTree(stored));
  });

  const [fileList, setFileList] = useState<string[]>(() => files.listFiles());
  const [filesVersion, setFilesVersion] = useState(0);
  const [templateId, setTemplateId] = useState<string | null>(() => {
    const saved = loadJSON<string | null>("template.v1", null);
    if (saved) return saved;
    return loadJSON<unknown>("project.v1", null) == null ? "python" : null;
  });
  const [activeFile, setActiveFile] = useState<string | null>(() => {
    const list = files.listFiles();
    const saved = loadWorkspace()?.activeFile;
    if (saved && list.includes(saved)) return saved;
    return list.includes("main.py") ? "main.py" : (list[0] ?? null);
  });
  const [tabs, setTabs] = useState<string[]>(() => {
    const list = files.listFiles();
    const restored = (loadWorkspace()?.tabs ?? []).filter((path) => list.includes(path));
    if (restored.length > 0) return restored;
    const first = list.includes("main.py") ? "main.py" : list[0];
    return first ? [first] : [];
  });

  const [output, setOutput] = useState<string[]>([]);
  const [running, setRunning] = useState(false);
  const [exitInfo, setExitInfo] = useState<string | null>(null);
  const runRef = useRef<RunHandle | null>(null);
  const taskRunnerRef = useRef<TaskRunner | null>(null);
  const [taskRunId, setTaskRunId] = useState(0);
  const [stopId, setStopId] = useState(0);
  const [termTab, setTermTab] = useState<"shell" | "task">("shell");
  const [portToast, setPortToast] = useState<number | null>(null);
  const [mobilePane, setMobilePane] = useState<"editor" | "preview" | "panel">("editor");
  const [activityOpen, setActivityOpen] = useState(() => loadWorkspace()?.activityOpen ?? true);
  const narrow = useNarrow();
  const runRefFn = useRef<(override?: { template: ProjectTemplate | null; file: string | null }) => void>(() => undefined);
  const importDropRef = useRef<(transfer: DataTransfer) => void>(() => undefined);
  const importGithubRef = useRef<(url: string, token?: string) => void>(() => undefined);
  const importZipRef = useRef<(file: File) => void>(() => undefined);
  const retriesRef = useRef(new Map<string, () => void>());
  const saveTimer = useRef<number | undefined>(undefined);

  const refreshFiles = useCallback(() => {
    const list = files.listFiles();
    setFileList(list);
    saveJSON("project.v1", files.toTree());
    setFilesVersion((v) => v + 1);
    setTabs((prev) => prev.filter((path) => list.includes(path)));
    setActiveFile((current) => (current && list.includes(current) ? current : (list[0] ?? null)));
  }, [files]);

  const stopRun = useCallback(() => {
    const handle = runRef.current;
    if (handle) {
      handle.cancelled = true;
      handle.streaming?.stop();
    }
    setStopId((value) => value + 1);
    setRunning(false);
  }, []);

  const boot = useCallback(
    async (nextSettings: TabootSettings, restore?: Uint8Array) => {
      const gen = ++bootGenRef.current;
      let imageUrl = "";
      try {
        setPhase("booting");
        setError(null);
        setProgress("");
        stopRun();
        runRef.current = null;
        setRunning(false);
        setOutput([]);
        setExitInfo(null);
        const old = sessionRef.current;
        sessionRef.current = null;
        setSession(null);
        if (old) await old.stop().catch(() => undefined);
        if (gen !== bootGenRef.current) return;

        const wispUrl = nextSettings.wispUrl.trim() || defaultWispUrl();
        imageUrl = await resolveDistroUrl(nextSettings.distro);
        const booted = await TabootSession.boot({
          distro: imageUrl,
          distroSha256: imageUrl.startsWith("blob:") ? undefined : DISTRO_SHA256[nextSettings.distro],
          memoryMiB: nextSettings.memoryMiB > 0 ? nextSettings.memoryMiB : undefined,
          cpus: guestCpus(nextSettings.memoryMiB),
          persistentDisk: nextSettings.persistentDisk,
          // Compressed RAM swap: Next and Vite compile more than a small
          // guest comfortably holds. Half of memoryMiB, the SDK default.
          zram: true,
          // GitHub Pages edge nodes can disagree on ETag; size is enough
          // because the image URL is content we fetched and verified.
          ignoreValidator: true,
          network:
            nextSettings.networkOn && wispUrl
              ? { mode: "wisp", servers: wispUrl }
              : { mode: "off" },
          files,
          restore,
          onProgress: (p) => {
            if (gen === bootGenRef.current) setProgress(describeBoot(p));
          },
          log: (message) => console.debug("[taboot]", message),
        });
        if (gen !== bootGenRef.current) {
          await booted.stop().catch(() => undefined);
          return;
        }
        sessionRef.current = booted;
        setSession(booted);
        setPhase("ready");
      } catch (bootError) {
        if (gen !== bootGenRef.current) return;
        const raw = bootError instanceof Error ? bootError.message : String(bootError);
        const described = describeProblem("boot", explainKernelDistroError(raw, imageUrl));
        setError(`${described.title}\n\n${described.detail}\n\n${described.hint}`);
        setPhase(restore ? "ready" : "error");
        if (restore) {
          console.warn("Snapshot restore failed, booting fresh:", bootError);
          void boot(nextSettings);
        }
      }
    },
    [files, stopRun],
  );
  const bootRef = useRef(boot);
  useEffect(() => {
    bootRef.current = boot;
  }, [boot]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const report = await checkBrowserSupport();
      if (cancelled) return;
      if (coiEnabled && !window.crossOriginIsolated && sessionStorage.getItem("taboot.coi.reloaded")) {
        setHints([
          "This page is not cross-origin isolated, so the Linux guest cannot start.",
          "Reload the tab and allow the service worker. Use a current Chrome, Edge, or Firefox. In-app browsers and some private modes block SharedArrayBuffer.",
        ]);
        setPhase("unsupported");
        return;
      }
      if (!report.ok) {
        setHints(supportHints(report));
        setPhase("unsupported");
        return;
      }
      await bootRef.current(loadSettings());
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!session) return;
    let timer: number | undefined;
    const unsubscribe = session.files.onGuestChange((change) => {
      // Next and Vite write their own caches into the project while a
      // route compiles. That is not an edit: refreshing the file tree
      // reloads the preview and throws away client state.
      const paths = [change.path, change.to].filter((value): value is string => typeof value === "string");
      if (paths.length > 0 && paths.every((path) => isGeneratedProjectPath(path))) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(refreshFiles, 400);
    });
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
    };
  }, [session, refreshFiles]);

  useEffect(() => {
    bindPreviewSession(session);
  }, [session]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    saveJSON("theme.v1", theme);
  }, [theme]);

  useEffect(() => {
    if (!entered) return;
    saveJSON("workspace.v1", {
      tabs,
      activeFile,
      side,
      showPreview,
      panelOpen,
      panelTab,
      sidebarWidth,
      panelHeight,
      activityOpen,
    });
  }, [entered, tabs, activeFile, side, showPreview, panelOpen, panelTab, sidebarWidth, panelHeight, activityOpen]);

  useEffect(() => {
    const over = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      setDropActive(true);
    };
    const leave = (event: DragEvent) => {
      if (event.relatedTarget) return;
      setDropActive(false);
    };
    const drop = (event: DragEvent) => {
      if (!event.dataTransfer) return;
      event.preventDefault();
      setDropActive(false);
      importDropRef.current(event.dataTransfer);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, []);

  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const target = event.target;
      if (target instanceof HTMLElement && target.closest("input, textarea, .monaco-editor, [contenteditable='true']")) return;
      const text = event.clipboardData?.getData("text/plain")?.trim() ?? "";
      if (!looksLikeGithub(text)) return;
      event.preventDefault();
      importGithubRef.current(text);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, []);

  useEffect(() => {
    if (narrow) {
      setSide(null);
      setActivityOpen(true);
    }
  }, [narrow]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const meta = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();
      if ((meta && event.shiftKey && key === "p") || event.key === "F1") {
        event.preventDefault();
        setQuickOpen(false);
        setPalette(true);
      } else if (meta && !event.shiftKey && key === "p") {
        event.preventDefault();
        setPalette(false);
        setQuickOpen(true);
      } else if (meta && !event.shiftKey && key === "b") {
        event.preventDefault();
        setSide((value) => (value ? null : "explorer"));
      } else if (meta && !event.shiftKey && key === "s") {
        event.preventDefault();
        window.clearTimeout(saveTimer.current);
        setDirty(new Set());
        setSavedLabel("Saved");
        setNoticeTone("info");
        setNotice("Saved in this browser.");
      } else if (meta && event.key === "`") {
        event.preventDefault();
        setPanelOpen((value) => !value);
        setPanelTab("terminal");
        setTermTab("shell");
      } else if (event.key === "F5") {
        event.preventDefault();
        if (event.shiftKey) stopRun();
        else runRefFn.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const openFile = (path: string) => {
    setActiveFile(path);
    setTabs((prev) => (prev.includes(path) ? prev : [...prev, path]));
  };

  const applyTemplate = (template: ProjectTemplate, opts?: { skipConfirm?: boolean }) => {
    if (
      !opts?.skipConfirm &&
      entered &&
      fileList.length > 0 &&
      !window.confirm(`Replace the current project with the ${template.name} template? Your files will be replaced.`)
    ) {
      return;
    }
    stopRun();
    runRef.current = null;
    setRunning(false);
    files.replaceAll({ ...template.files });
    setTemplateId(template.id);
    saveJSON("template.v1", template.id);
    setEntered(true);
    saveJSON("entered.v1", true);
    setPicker(false);
    setActiveFile(template.mainFile);
    setTabs([template.mainFile]);
    setOutput([]);
    setExitInfo(null);
    setShowPreview(template.server !== null || template.files["index.html"] !== undefined);
    setLaunchId(0);
    setSide(window.matchMedia("(max-width: 1100px)").matches ? null : "explorer");
    setDirty(new Set());
    refreshFiles();
    if (shouldAutoRun(template, template.mainFile)) {
      queueMicrotask(() => runRefFn.current({ template, file: template.mainFile }));
    }
  };

  const openImported = (tree: Record<string, string>, label: string, skipped = 0) => {
    const adapted = ensureDevBase(tree);
    const detected = detectProject(Object.keys(adapted.files), adapted.files["package.json"]);
    const matched = detected.kind === "unknown" ? null : (templateById(detected.kind) ?? null);
    const report = assessDependencies(detected.kind, adapted.files["package.json"]);
    stopRun();
    runRef.current = null;
    setRunning(false);
    files.replaceAll(adapted.files);
    setTemplateId(matched?.id ?? null);
    saveJSON("template.v1", matched?.id ?? null);
    setEntered(true);
    saveJSON("entered.v1", true);
    setPicker(false);
    setImporter(false);
    const open = detected.mainFile && tree[detected.mainFile] !== undefined ? detected.mainFile : (Object.keys(tree).sort()[0] ?? null);
    setActiveFile(open);
    setTabs(open ? [open] : []);
    setOutput([]);
    setExitInfo(null);
    setShowPreview(matched?.server != null || Object.keys(tree).some((path) => path.endsWith(".html")));
    setLaunchId(0);
    setSide(window.matchMedia("(max-width: 1100px)").matches ? null : "explorer");
    setDirty(new Set());
    refreshFiles();
    const skippedNote = skipped > 0 ? `Skipped ${skipped} files (too large, binary, or unreadable).` : "";
    setNoticeTone(report.missing.length > 0 ? "warn" : "info");
    setNotice(
      [`Imported ${label} as ${detected.label}.`, report.guidance, ...adapted.notes, skippedNote]
        .filter((part) => part.length > 0)
        .join(" "),
    );
    if (shouldAutoRun(matched, open)) {
      queueMicrotask(() => runRefFn.current({ template: matched, file: open }));
    }
  };

  const newFile = (dir?: string) => {
    const name = window.prompt("New file name (e.g. notes.txt, src/app.py):", dir ? `${dir}/` : "");
    if (!name) return;
    try {
      if (files.readText(name) !== undefined) {
        setNoticeTone("info");
        setNotice(`${name} already exists — opened it instead of overwriting.`);
        openFile(name);
        return;
      }
      files.writeText(name, "");
      openFile(name);
      refreshFiles();
    } catch (writeError) {
      reportProblem("file", writeError);
    }
  };

  const renameFile = (path: string) => {
    const next = window.prompt("New path", path);
    if (!next || next === path) return;
    const text = files.readText(path);
    if (text === undefined) return;
    try {
      if (files.readText(next) !== undefined) {
        setNoticeTone("warn");
        setNotice(`${next} already exists.`);
        return;
      }
      files.writeText(next, text);
      files.remove(path);
      setTabs((prev) => prev.map((tab) => (tab === path ? next : tab)));
      if (activeFile === path) setActiveFile(next);
      refreshFiles();
    } catch (renameError) {
      reportProblem("file", renameError);
    }
  };

  const newFolder = (dir?: string) => {
    const name = window.prompt("New folder name:", dir ? `${dir}/` : "");
    if (!name) return;
    const keep = name.replace(/\/$/, "") + "/.gitkeep";
    try {
      files.writeText(keep, "");
      refreshFiles();
    } catch (writeError) {
      reportProblem("file", writeError);
    }
  };

  const moveFile = (path: string, next: string) => {
    if (path === next) return;
    const text = files.readText(path);
    if (text === undefined) return;
    try {
      files.writeText(next, text);
      files.remove(path);
      setTabs((prev) => prev.map((tab) => (tab === path ? next : tab)));
      if (activeFile === path) setActiveFile(next);
      refreshFiles();
    } catch (moveError) {
      reportProblem("file", moveError);
    }
  };

  const copyPath = async (path: string) => {
    try {
      await navigator.clipboard.writeText(path);
      setNoticeTone("info");
      setNotice(`Copied ${path}`);
    } catch {
      setNotice(path);
    }
  };

  const exportZip = () => {
    const entries = Object.entries(files.toTree()).map(([filePath, content]) => {
      if (content.startsWith("@@b64:")) {
        const binary = atob(content.slice(6));
        const data = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) data[i] = binary.charCodeAt(i);
        return { path: filePath, data };
      }
      return { path: filePath, data: new TextEncoder().encode(content) };
    });
    const zipped = zipStore(entries);
    const url = URL.createObjectURL(new Blob([zipped.buffer.slice(zipped.byteOffset, zipped.byteOffset + zipped.byteLength) as ArrayBuffer], { type: "application/zip" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "taboot-project.zip";
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const deleteFile = (path: string) => {
    if (!window.confirm(`Delete ${path}?`)) return;
    files.remove(path);
    setTabs((prev) => prev.filter((tab) => tab !== path));
    if (activeFile === path) {
      const rest = files.listFiles();
      setActiveFile(rest[0] ?? null);
    }
    refreshFiles();
  };

  const closeTab = (path: string) => {
    setTabs((prev) => {
      const next = prev.filter((tab) => tab !== path);
      if (activeFile === path) setActiveFile(next[next.length - 1] ?? null);
      return next;
    });
  };

  const appendOutput = useCallback((text: string) => {
    setOutput((prev) => [...prev.slice(-400), text]);
  }, []);

  const reportProblem = useCallback((source: string, error: unknown, retry?: () => void) => {
    const described = describeProblem(source, error);
    const id = `${source}:${described.title}`;
    const item: ProblemItem = { id, title: described.title, detail: described.detail, hint: described.hint, retry: described.retry && !!retry };
    if (item.retry && retry) retriesRef.current.set(id, retry);
    else retriesRef.current.delete(id);
    setProblems((prev) => [...prev.filter((problem) => problem.id !== id), item]);
    setBanner(item);
    setNotice(null);
    setPanelOpen(true);
    setPanelTab("problems");
    appendOutput(`\n[${source}] ${described.title}\n${described.detail}\n${described.hint}\n`);
  }, [appendOutput]);

  useEffect(() => {
    const flush = () => {
      for (const queued of drainGlobalProblems()) reportProblem(queued.source, queued.message);
    };
    flush();
    const onProblem = () => flush();
    window.addEventListener("taboot-problem", onProblem);
    return () => window.removeEventListener("taboot-problem", onProblem);
  }, [reportProblem]);

  const run = (override?: { template: ProjectTemplate | null; file: string | null }) => {
    const current = sessionRef.current;
    const templateNow = override ? override.template : templateId ? (templateById(templateId) ?? null) : null;
    const file = override ? override.file : activeFile;
    if (!current) return;
    if (!templateNow?.server && !file) return;
    const launch = () => {
      taskRunnerRef.current = async (write) => {
        if (templateNow) {
          write("Preparing the guest. Toolchains come from this site. The guest has no network, so this is not npm install.\n");
          const env = await prepareTemplate(current, files, templateNow, write);
          if (templateNow.server) {
            const command = templateNow.server.command.replaceAll("{base}", guestPreviewBase(templateNow.server.port));
            return commandWithGuestEnv(command, env);
          }
          if (!file) throw new Error("Open a file to run.");
          return commandWithGuestEnv(commandOf(planForRun(templateNow, file, files)), env);
        }
        if (!file) throw new Error("Open a file to run.");
        return commandOf(planForRun(null, file, files));
      };
      setOutput([]);
      setExitInfo(null);
      setRunning(true);
      setPanelOpen(true);
      setPanelTab("terminal");
      setTermTab("task");
      setPanelHeight((height) => Math.max(height, 260));
      if (narrow) setMobilePane("panel");
      if (templateNow?.server) {
        setShowPreview(true);
        setPortToast(null);
      }
      setTaskRunId((value) => value + 1);
    };
    if (running) {
      setStopId((value) => value + 1);
      window.setTimeout(launch, 450);
      return;
    }
    launch();
  };
  runRefFn.current = run;

  const startGithub = (url: string, token = "") => {
    setNoticeTone("info");
    setNotice("Importing from GitHub…");
    void importGithub(url, token, (line) => {
      setNoticeTone("info");
      setNotice(line);
    })
      .then((result) => {
        openImported(result.files, result.label, result.truncated.length);
      })
      .catch((importError: unknown) => reportProblem("github", importError, () => startGithub(url, token)));
  };
  importGithubRef.current = startGithub;

  const startZip = (file: File) => {
    void ingestZip(file)
      .then((tree) => openImported(tree, file.name))
      .catch((importError: unknown) => reportProblem("zip", importError));
  };
  importZipRef.current = startZip;

  const startDrop = (transfer: DataTransfer) => {
    void filesFromDrop(transfer)
      .then((dropped) => {
        if (dropped.length === 0) throw new Error("No files were imported.");
        const only = dropped.length === 1 ? dropped[0] : undefined;
        if (only && /\.zip$/i.test(only.name) && !only.name.includes("/")) return ingestZip(only).then((tree) => openImported(tree, only.name.split("/").pop() || only.name));
        return ingestFileList(dropped).then((tree) => openImported(tree, "dropped files"));
      })
      .catch((dropError: unknown) => reportProblem("import", dropError));
  };
  importDropRef.current = startDrop;

  const saveSnapshot = async () => {
    const current = sessionRef.current;
    if (!current) return;
    try {
      const bytes = await current.takeSnapshot();
      const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: "application/octet-stream" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = "taboot-snapshot.bin";
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (snapshotError) {
      reportProblem("snapshot", snapshotError, () => void saveSnapshot());
      return;
    }
    await boot(settings);
  };

  const resetDisk = async () => {
    const old = sessionRef.current;
    sessionRef.current = null;
    setSession(null);
    if (old) await old.stop().catch(() => undefined);
    const failures: string[] = [];
    for (const backend of ["opfs", "idb"] as const) {
      try {
        await resetPersistentDisk(backend);
      } catch (resetError) {
        failures.push(resetError instanceof Error ? resetError.message : String(resetError));
      }
    }
    if (failures.length > 0) reportProblem("disk", failures.join("; "), () => void resetDisk());
    await boot(settings);
  };

  const template = templateId ? (templateById(templateId) ?? null) : null;
  const activeLanguage = activeFile ? detectLanguage(activeFile) : null;
  const canRun = !!template?.server || (!!activeFile && isRunnable(activeFile));
  const monacoTheme = theme === "light" ? "vs" : "vs-dark";

  const commands: Command[] = (() => {
    const list: Command[] = [
      { id: "templates", title: "Change template", hint: "Welcome", run: () => setPicker(true) },
      { id: "run", title: "Run", run: () => void run() },
      { id: "stop", title: "Stop", run: stopRun },
      { id: "new", title: "New file", run: newFile },
      { id: "preview", title: "Toggle preview", run: () => setShowPreview((value) => !value) },
      { id: "terminal", title: "Show terminal", run: () => setPanelTab("terminal") },
      { id: "output", title: "Show output", run: () => setPanelTab("output") },
      { id: "problems", title: "Show problems", run: () => { setPanelOpen(true); setPanelTab("problems"); } },
      { id: "theme", title: theme === "dark" ? "Use light theme" : "Use dark theme", run: () => setTheme((value) => (value === "dark" ? "light" : "dark")) },
      { id: "settings", title: "Guest settings", run: () => setSide("settings") },
      { id: "explorer", title: "Explorer", run: () => setSide("explorer") },
      { id: "import", title: "Import project", run: () => setImporter(true) },
      { id: "export", title: "Download project as zip", run: exportZip },
      { id: "quick", title: "Quick open", run: () => setQuickOpen(true) },
    ];
    if (template) {
      list.push({
        id: "reset",
        title: `Reset ${template.name} template`,
        run: () => applyTemplate(template, { skipConfirm: true }),
      });
    }
    for (const item of TEMPLATES) {
      list.push({ id: `template-${item.id}`, title: `Template: ${item.name}`, run: () => applyTemplate(item) });
    }
    return list;
  })();

  const alertBar = (
    <>
      {notice && (
        <div className={noticeTone === "info" ? "notice notice-info" : "notice"} role="status">
          <span>{notice}</span>
          <button type="button" className="mini" onClick={() => setNotice(null)}>
            Dismiss
          </button>
        </div>
      )}
      {banner && (
        <div className="notice" role="alert">
          <span>
            <strong>{banner.title}. </strong>
            {banner.hint}
          </span>
          {banner.retry && (
            <button
              type="button"
              className="primary mini"
              onClick={() => {
                const retry = retriesRef.current.get(banner.id);
                setBanner(null);
                retry?.();
              }}
            >
              Retry
            </button>
          )}
          <button type="button" className="mini" onClick={() => setBanner(null)}>
            Dismiss
          </button>
        </div>
      )}
    </>
  );

  if (phase === "unsupported" || phase === "error" || (entered && phase !== "ready")) {
    return (
      <BootScreen
        phase={phase}
        progress={progress}
        hints={hints}
        error={error}
        onRetry={() => void boot(settings)}
      />
    );
  }

  if (!entered || picker) {
    const overlay = entered && phase === "ready";
    const screen = (
      <WelcomeScreen
        booting={phase !== "ready"}
        progress={progress}
        onPick={(item) => applyTemplate(item, { skipConfirm: !entered })}
        onClose={overlay ? () => setPicker(false) : undefined}
        onImportGithub={(url) => startGithub(url)}
        onImportZip={startZip}
      />
    );
    if (!overlay) {
      return (
        <>
          {alertBar}
          {screen}
          {dropActive && <div className="drop-overlay" role="status">Drop a folder, files, or a zip to import</div>}
        </>
      );
    }
  }

  const narrowClass = narrow ? `is-narrow pane-${mobilePane}` : "";
  const activityClass = activityOpen ? "" : "activity-collapsed";

  return (
    <div className={`workbench ${narrowClass} ${activityClass}`.trim()}>
      {picker && (
        <WelcomeScreen
          booting={false}
          progress=""
          onPick={(item) => applyTemplate(item)}
          onClose={() => setPicker(false)}
          onImportGithub={(url) => startGithub(url)}
          onImportZip={startZip}
        />
      )}
      <CommandPalette open={palette} commands={commands} onClose={() => setPalette(false)} />
      <QuickOpen
        open={quickOpen}
        files={fileList}
        onClose={() => setQuickOpen(false)}
        onOpen={(path) => {
          openFile(path);
          setQuickOpen(false);
        }}
      />
      <ImportDialog
        open={importer}
        onClose={() => setImporter(false)}
        onGithub={(url, token) => {
          setImporter(false);
          startGithub(url, token);
        }}
        onFiles={(list, zip) => {
          setImporter(false);
          const file = list[0];
          const job = zip && file ? ingestZip(file) : ingestFileList(list);
          void job
            .then((tree) => openImported(tree, zip ? file?.name || "zip" : "local files"))
            .catch((importError: unknown) => reportProblem(zip ? "zip" : "import", importError));
        }}
      />
      <header className="titlebar">
        <span className="title-menus">
          <strong>Taboot</strong>
          <button type="button" onClick={() => setImporter(true)}>Import</button>
          <button type="button" onClick={exportZip}>Export</button>
        </span>
        <button type="button" className="command-trigger" onClick={() => setPalette(true)}>
          Search commands
        </button>
        <span />
      </header>
      {alertBar}
      {dropActive && <div className="drop-overlay" role="status">Drop a folder, files, or a zip to import</div>}
      {portToast != null && (
        <div className="port-toast" role="status">
          <strong>Port {portToast}</strong>
          <span>is listening in the guest.</span>
          <button
            type="button"
            className="primary"
            onClick={() => {
              setShowPreview(true);
              if (narrow) setMobilePane("preview");
              setPortToast(null);
            }}
          >
            Open in preview
          </button>
          <button type="button" className="mini" onClick={() => setPortToast(null)}>
            Dismiss
          </button>
        </div>
      )}
      <div className="workbench-body">
        <nav className="activity-bar" aria-label="Activity">
          <button type="button" className={side === "explorer" ? "active" : ""} aria-label="Explorer" title="Explorer" onClick={() => setSide((value) => (value === "explorer" ? null : "explorer"))}>
            <span className="codicon codicon-files" aria-hidden="true" />
          </button>
          <button type="button" className={picker ? "active" : ""} aria-label="Templates" title="Templates" onClick={() => setPicker(true)}>
            <span className="codicon codicon-library" aria-hidden="true" />
          </button>
          <button type="button" className={showPreview ? "active" : ""} aria-label="Preview" title="Preview" onClick={() => setShowPreview((value) => !value)}>
            <span className="codicon codicon-open-preview" aria-hidden="true" />
          </button>
          <span className="activity-spacer" />
          <button type="button" className={side === "settings" ? "active" : ""} aria-label="Settings" title="Settings" onClick={() => setSide((value) => (value === "settings" ? null : "settings"))}>
            <span className="codicon codicon-settings-gear" aria-hidden="true" />
          </button>
          <button type="button" className="activity-collapse" aria-label={activityOpen ? "Hide activity bar" : "Show activity bar"} title="Activity bar" onClick={() => setActivityOpen((value) => !value)}>
            {activityOpen ? "«" : "»"}
          </button>
        </nav>
        {side === "explorer" && (
          <aside className="sidebar" aria-label="Explorer" style={{ width: sidebarWidth }}>
            <FileTree
              files={fileList}
              active={activeFile}
              onSelect={openFile}
              onNew={newFile}
              onNewFolder={newFolder}
              onRename={renameFile}
              onDelete={deleteFile}
              onMove={moveFile}
              onCopyPath={(path) => void copyPath(path)}
              onDropExternal={(transfer) => importDropRef.current(transfer)}
            />
            <div
              className="resizer vertical"
              onMouseDown={(event) => {
                const startX = event.clientX;
                const start = sidebarWidth;
                const move = (ev: MouseEvent) => setSidebarWidth(Math.min(480, Math.max(180, start + ev.clientX - startX)));
                const up = () => {
                  window.removeEventListener("mousemove", move);
                  window.removeEventListener("mouseup", up);
                };
                window.addEventListener("mousemove", move);
                window.addEventListener("mouseup", up);
              }}
            />
          </aside>
        )}
        {side === "settings" && session && (
          <aside className="sidebar">
            <SettingsPanel
              settings={settings}
              onReboot={(next, restore) => {
                setSettings(next);
                saveJSON("settings.v1", next);
                void boot(next, restore);
              }}
              onSaveSnapshot={() => void saveSnapshot()}
              onResetDisk={() => void resetDisk()}
            />
          </aside>
        )}
        <div className="editor-column">
          <div className="narrow-switch" role="tablist" aria-label="Workbench panes">
            <button type="button" role="tab" aria-selected={mobilePane === "editor"} onClick={() => setMobilePane("editor")}>
              Editor
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mobilePane === "preview"}
              onClick={() => {
                setShowPreview(true);
                setMobilePane("preview");
              }}
            >
              Preview
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mobilePane === "panel"}
              onClick={() => {
                setPanelOpen(true);
                setMobilePane("panel");
              }}
            >
              Terminal
            </button>
          </div>
          <div className="editor-row">
            <div className="editor-stack">
              <div className="editor-tabs" role="tablist" aria-label="Open files">
                {tabs.map((path) => (
                  <span key={path} className={path === activeFile ? "editor-tab active" : "editor-tab"} role="tab" aria-selected={path === activeFile}>
                    <button type="button" className="editor-tab-label" onClick={() => setActiveFile(path)}>
                      {dirty.has(path) && <span className="dirty-dot" aria-label="Unsaved" />}
                      {path.split("/").pop()}
                    </button>
                    <button type="button" className="close-tab" aria-label={`Close ${path}`} onClick={() => closeTab(path)}>
                      <span className="codicon codicon-close" aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
              {activeFile && (
                <div className="breadcrumbs" aria-label="Breadcrumbs">
                  {activeFile.split("/").map((part, index, all) => (
                    <span key={`${part}-${index}`}>
                      {index > 0 && <span className="crumb-sep">/</span>}
                      <button
                        type="button"
                        onClick={() => {
                          if (index === all.length - 1) openFile(activeFile);
                        }}
                      >
                        {part}
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <div className="toolbar">
                {activeLanguage && <span className="lang-label">{activeLanguage.label}</span>}
                <span className="toolbar-spacer" />
                <button
                  type="button"
                  disabled={!template}
                  title={template ? `Restore the ${template.name} template` : "Open a template first"}
                  onClick={() => {
                    if (!template) return;
                    if (!window.confirm(`Reset the ${template.name} template? Your edits will be replaced.`)) return;
                    applyTemplate(template, { skipConfirm: true });
                  }}
                >
                  Reset template
                </button>
                <button type="button" className="primary" disabled={!canRun} title="Run (F5)" onClick={() => run()}>
                  Run
                </button>
                <button type="button" className="danger" disabled={!running} title="Stop the task (Ctrl+C)" onClick={stopRun}>
                  Stop
                </button>
              </div>
              <EditorPane
                path={activeFile}
                theme={monacoTheme}
                content={activeFile ? (files.readText(activeFile) ?? "") : ""}
                filesVersion={filesVersion}
                paths={fileList}
                onChange={(path, content) => {
                  files.writeText(path, content);
                  saveJSON("project.v1", files.toTree());
                  setDirty((prev) => new Set(prev).add(path));
                  setSavedLabel("Saving…");
                  setPreviewTick((value) => value + 1);
                  window.clearTimeout(saveTimer.current);
                  saveTimer.current = window.setTimeout(() => {
                    setDirty(new Set());
                    setSavedLabel("Saved");
                  }, 400);
                }}
              />
            </div>
            {showPreview && session && (
              <aside className="preview-split">
                <PreviewPane
                  key={template?.id ?? "none"}
                  session={session}
                  files={files}
                  filesVersion={filesVersion + previewTick}
                  template={template}
                  launchId={launchId}
                  onStatus={setBootLine}
                  onStart={() => run()}
                  onStop={stopRun}
                  onReady={(port) => setPortToast(port)}
                  onProblem={(message) => reportProblem("preview", message, () => runRefFn.current())}
                />
              </aside>
            )}
          </div>
          <section className={panelOpen ? "panel" : "panel panel-closed"} aria-label="Panel" style={panelOpen ? { height: panelHeight } : undefined}>
            <div
              className="resizer horizontal"
              onMouseDown={(event) => {
                const startY = event.clientY;
                const start = panelHeight;
                const move = (ev: MouseEvent) => setPanelHeight(Math.min(480, Math.max(96, start - (ev.clientY - startY))));
                const up = () => {
                  window.removeEventListener("mousemove", move);
                  window.removeEventListener("mouseup", up);
                };
                window.addEventListener("mousemove", move);
                window.addEventListener("mouseup", up);
              }}
            />
            <div className="panel-tabs" role="tablist" aria-label="Panel">
              <button type="button" role="tab" aria-selected={panelTab === "terminal"} className={panelTab === "terminal" ? "active" : ""} onClick={() => setPanelTab("terminal")}>
                <span className="codicon codicon-terminal" aria-hidden="true" /> Terminal
              </button>
              <button type="button" role="tab" aria-selected={panelTab === "output"} className={panelTab === "output" ? "active" : ""} onClick={() => setPanelTab("output")}>
                <span className="codicon codicon-output" aria-hidden="true" /> Output
              </button>
              <button type="button" role="tab" aria-selected={panelTab === "problems"} className={panelTab === "problems" ? "active" : ""} onClick={() => setPanelTab("problems")}>
                <span className="codicon codicon-warning" aria-hidden="true" /> Problems{problems.length > 0 ? ` (${problems.length})` : ""}
              </button>
              {panelTab === "terminal" && (
                <span className="term-tabs" role="tablist" aria-label="Terminals">
                  <button type="button" role="tab" aria-selected={termTab === "shell"} className={termTab === "shell" ? "active" : ""} onClick={() => setTermTab("shell")}>
                    shell
                  </button>
                  <button type="button" role="tab" aria-selected={termTab === "task"} className={termTab === "task" ? "active" : ""} onClick={() => setTermTab("task")}>
                    {running ? "dev server" : "task"}
                  </button>
                </span>
              )}
              <span className="toolbar-spacer" />
              {running && (
                <button type="button" className="danger mini" onClick={stopRun} title="Ctrl+C">
                  Stop
                </button>
              )}
            </div>
            <div className="panel-body">
              <div hidden={panelTab !== "terminal" || termTab !== "shell"}>
                {session && <TerminalPane session={session} active={panelOpen && panelTab === "terminal" && termTab === "shell"} />}
              </div>
              <div hidden={panelTab !== "terminal" || termTab !== "task"}>
                {session && taskRunId > 0 && (
                  <TaskTerminal
                    session={session}
                    runId={taskRunId}
                    stopId={stopId}
                    active={panelOpen && panelTab === "terminal" && termTab === "task"}
                    runnerRef={taskRunnerRef}
                    onRunning={setRunning}
                    onText={appendOutput}
                    onCommand={() => {
                      const current = templateId ? (templateById(templateId) ?? null) : null;
                      if (current?.server) setLaunchId((value) => value + 1);
                    }}
                    onProblem={(message) => {
                      setExitInfo(message);
                      reportProblem("task", message, () => runRefFn.current());
                    }}
                  />
                )}
              </div>
              <div hidden={panelTab !== "output"}>
                <OutputPane lines={output} running={running} exitInfo={exitInfo} onClear={() => setOutput([])} />
              </div>
              <div hidden={panelTab !== "problems"}>
                <ProblemsPane
                  problems={problems}
                  onRetry={(id) => retriesRef.current.get(id)?.()}
                  onDismiss={(id) => {
                    setProblems((prev) => prev.filter((problem) => problem.id !== id));
                    setBanner((current) => (current?.id === id ? null : current));
                  }}
                  onClear={() => {
                    setProblems([]);
                    setBanner(null);
                  }}
                />
              </div>
            </div>
          </section>
        </div>
      </div>
      <footer className="statusbar">
        <span className={running ? "status-dot status-busy" : "status-dot"} title={running ? "Task running" : "Guest running"} />
        <span>{settings.distro} guest</span>
        <span>{template?.name ?? "No template"}</span>
        <span className="status-task" role="status">
          {running ? `Running: ${template?.name ?? "task"}` : "No task"}
        </span>
        {bootLine && <span className="status-progress">{bootLine}</span>}
        <span>{savedLabel}</span>
        <span className="toolbar-spacer" />
        <button type="button" onClick={() => setTheme((value) => (value === "dark" ? "light" : "dark"))}>
          {theme === "dark" ? "Dark" : "Light"}
        </button>
      </footer>
    </div>
  );
}
