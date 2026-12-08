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
import TerminalPane from "./components/TerminalPane";
import WelcomeScreen from "./components/WelcomeScreen";
import { defaultWispUrl } from "./config";
import { explainKernelDistroError } from "./lib/distroSource";
import { importGithub } from "./lib/githubImport";
import { ingestFileList, ingestZip } from "./lib/ingest";
import { resolveDistroUrl } from "./lib/loadDistro";
import { bindPreviewSession } from "./lib/previewProxy";
import { applyGuestEnv, prepareTemplate } from "./lib/runtimes";
import { loadJSON, loadSettings, saveJSON, type TabootSettings } from "./lib/storage";
import { zipStore } from "./lib/zip";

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
type PanelTab = "terminal" | "output";

interface RunHandle {
  streaming: StreamingRun | null;
  cancelled: boolean;
}

function loadEntered(): boolean {
  if (loadJSON<boolean>("entered.v1", false) === true) return true;
  return loadJSON<unknown>("project.v1", null) != null;
}

export default function App() {
  const [phase, setPhase] = useState<Phase>("checking");
  const [hints, setHints] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [theme, setTheme] = useState<"dark" | "light">(() =>
    loadJSON<string>("theme.v1", "dark") === "light" ? "light" : "dark",
  );
  const [entered, setEntered] = useState(loadEntered);
  const [picker, setPicker] = useState(() => !loadEntered());
  const [palette, setPalette] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [importer, setImporter] = useState(false);
  const [side, setSide] = useState<Side | null>("explorer");
  const [showPreview, setShowPreview] = useState(false);
  const [panelTab, setPanelTab] = useState<PanelTab>("terminal");
  const [panelOpen, setPanelOpen] = useState(true);
  const [launchId, setLaunchId] = useState(0);
  const [dirty, setDirty] = useState<ReadonlySet<string>>(() => new Set());
  const [sidebarWidth, setSidebarWidth] = useState(264);
  const [panelHeight, setPanelHeight] = useState(220);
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
    return list.includes("main.py") ? "main.py" : (list[0] ?? null);
  });
  const [tabs, setTabs] = useState<string[]>(() => {
    const list = files.listFiles();
    const first = list.includes("main.py") ? "main.py" : list[0];
    return first ? [first] : [];
  });

  const [output, setOutput] = useState<string[]>([]);
  const [running, setRunning] = useState(false);
  const [exitInfo, setExitInfo] = useState<string | null>(null);
  const runRef = useRef<RunHandle | null>(null);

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
    if (!handle) return;
    handle.cancelled = true;
    handle.streaming?.stop();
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
          memoryMiB: nextSettings.memoryMiB > 0 ? nextSettings.memoryMiB : undefined,
          persistentDisk: nextSettings.persistentDisk,
          network:
            nextSettings.networkOn && wispUrl
              ? { mode: "wisp", servers: wispUrl }
              : { mode: "off" },
          files,
          restore,
          onProgress: (p) => {
            if (gen === bootGenRef.current) setProgress(String(p.stage));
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
        setError(explainKernelDistroError(raw, imageUrl));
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
    const unsubscribe = session.files.onGuestChange(() => {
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
        setDirty(new Set());
        setNotice("Saved in this browser.");
      } else if (meta && event.key === "`") {
        event.preventDefault();
        setPanelOpen((value) => !value);
        setPanelTab("terminal");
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
    setSide("explorer");
    setDirty(new Set());
    refreshFiles();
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
    setSide("explorer");
    setDirty(new Set());
    refreshFiles();
    const skippedNote = skipped > 0 ? `Skipped ${skipped} files (too large, binary, or unreadable).` : "";
    setNotice(
      [`Imported ${label} as ${detected.label}.`, report.guidance, ...adapted.notes, skippedNote]
        .filter((part) => part.length > 0)
        .join(" "),
    );
  };

  const newFile = (dir?: string) => {
    const name = window.prompt("New file name (e.g. notes.txt, src/app.py):", dir ? `${dir}/` : "");
    if (!name) return;
    try {
      if (files.readText(name) !== undefined) {
        setNotice(`${name} already exists — opened it instead of overwriting.`);
        openFile(name);
        return;
      }
      files.writeText(name, "");
      openFile(name);
      refreshFiles();
    } catch (writeError) {
      setNotice(writeError instanceof Error ? writeError.message : String(writeError));
    }
  };

  const renameFile = (path: string) => {
    const next = window.prompt("New path", path);
    if (!next || next === path) return;
    const text = files.readText(path);
    if (text === undefined) return;
    try {
      if (files.readText(next) !== undefined) {
        setNotice(`${next} already exists.`);
        return;
      }
      files.writeText(next, text);
      files.remove(path);
      setTabs((prev) => prev.map((tab) => (tab === path ? next : tab)));
      if (activeFile === path) setActiveFile(next);
      refreshFiles();
    } catch (renameError) {
      setNotice(renameError instanceof Error ? renameError.message : String(renameError));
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
      setNotice(writeError instanceof Error ? writeError.message : String(writeError));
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
      setNotice(moveError instanceof Error ? moveError.message : String(moveError));
    }
  };

  const copyPath = async (path: string) => {
    try {
      await navigator.clipboard.writeText(path);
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

  const run = async () => {
    const current = sessionRef.current;
    const template = templateId ? (templateById(templateId) ?? null) : null;
    if (!current || running) return;
    if (template?.server) {
      setShowPreview(true);
      setLaunchId((value) => value + 1);
      return;
    }
    if (!activeFile) return;
    const handle: RunHandle = { streaming: null, cancelled: false };
    runRef.current = handle;
    setOutput([]);
    setExitInfo(null);
    setRunning(true);
    setPanelTab("output");
    try {
      const env = template
        ? await prepareTemplate(current, files, template, (line) => {
            if (runRef.current === handle) setOutput((prev) => [...prev.slice(-400), line]);
          })
        : { path: "", libs: false };
      if (handle.cancelled) return;
      const plan = applyGuestEnv(planForRun(template, activeFile, files), env);
      const streaming = await current.runPlanStreaming(plan, (_stream, text) => {
        if (runRef.current === handle) setOutput((prev) => [...prev.slice(-400), text]);
      });
      handle.streaming = streaming;
      if (handle.cancelled) streaming.stop();
      const end = await streaming.done;
      if (runRef.current !== handle) return;
      setExitInfo(
        end.type === "exit" ? `exit code ${end.code ?? 0}` : end.type === "signal" ? `signal ${end.signal}` : end.type,
      );
    } catch (runError) {
      if (runRef.current !== handle) return;
      setOutput((prev) => [...prev, `\n${runError instanceof Error ? runError.message : String(runError)}\n`]);
      setExitInfo("failed to start");
    } finally {
      if (runRef.current === handle) {
        runRef.current = null;
        setRunning(false);
      }
    }
  };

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
      setNotice(`Snapshot failed: ${snapshotError instanceof Error ? snapshotError.message : String(snapshotError)}`);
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
    if (failures.length > 0) setNotice(`Guest disk reset reported problems: ${failures.join("; ")}`);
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
      />
    );
    if (!overlay) return screen;
  }

  return (
    <div className="workbench">
      {picker && (
        <WelcomeScreen
          booting={false}
          progress=""
          onPick={(item) => applyTemplate(item)}
          onClose={() => setPicker(false)}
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
          setNotice("Importing from GitHub…");
          void importGithub(url, token, setNotice)
            .then((result) => {
              openImported(result.files, result.label, result.truncated.length);
            })
            .catch((importError) => setNotice(importError instanceof Error ? importError.message : String(importError)));
        }}
        onFiles={(list, zip) => {
          setImporter(false);
          const job = zip && list[0] ? ingestZip(list[0]) : ingestFileList(list);
          void job
            .then((tree) => openImported(tree, zip ? list[0]?.name || "zip" : "local files"))
            .catch((importError) => setNotice(importError instanceof Error ? importError.message : String(importError)));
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
      {notice && (
        <div className="notice" role="status">
          <span>{notice}</span>
          <button type="button" className="mini" onClick={() => setNotice(null)}>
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
              onDropExternal={(list) => {
                const first = list instanceof FileList ? list[0] : undefined;
                const zip = first && list.length === 1 && first.name.endsWith(".zip");
                const job = zip ? ingestZip(first) : ingestFileList(list instanceof FileList ? list : []);
                void job
                  .then((tree) => openImported(tree, zip ? first.name : "dropped files"))
                  .catch((dropError) => setNotice(dropError instanceof Error ? dropError.message : String(dropError)));
              }}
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
                {running ? (
                  <button type="button" className="danger" onClick={stopRun}>
                    Stop
                  </button>
                ) : (
                  <button type="button" className="primary" disabled={!canRun} onClick={() => void run()}>
                    Run
                  </button>
                )}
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
                  setPreviewTick((value) => value + 1);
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
                />
              </aside>
            )}
          </div>
          {panelOpen && (
          <section className="panel" aria-label="Panel" style={{ height: panelHeight }}>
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
            <div className="panel-tabs" role="tablist">
              <button type="button" className={panelTab === "terminal" ? "active" : ""} onClick={() => setPanelTab("terminal")}>
                <span className="codicon codicon-terminal" aria-hidden="true" /> Terminal
              </button>
              <button type="button" className={panelTab === "output" ? "active" : ""} onClick={() => setPanelTab("output")}>
                <span className="codicon codicon-output" aria-hidden="true" /> Output
              </button>
            </div>
            <div className="panel-body">
              <div hidden={panelTab !== "terminal"}>{session && <TerminalPane session={session} />}</div>
              <div hidden={panelTab !== "output"}>
                <OutputPane lines={output} running={running} exitInfo={exitInfo} onClear={() => setOutput([])} />
              </div>
            </div>
          </section>
          )}
        </div>
      </div>
      <footer className="statusbar">
        <span className="status-dot" title="Guest running" />
        <span>{settings.distro} guest</span>
        <span>{template?.name ?? "No template"}</span>
        {bootLine && <span className="status-progress">{bootLine}</span>}
        <span className="toolbar-spacer" />
        <button type="button" onClick={() => setTheme((value) => (value === "dark" ? "light" : "dark"))}>
          {theme === "dark" ? "Dark" : "Light"}
        </button>
      </footer>
    </div>
  );
}
