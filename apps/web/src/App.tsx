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
  templateById,
  withPathPrefix,
  type ProjectTemplate,
  type RunPlan,
  type StreamingRun,
} from "@taboot/kernel";
import BootScreen, { type BootPhase } from "./components/BootScreen";
import EditorPane from "./components/EditorPane";
import FileTree from "./components/FileTree";
import OutputPane from "./components/OutputPane";
import PreviewPane from "./components/PreviewPane";
import SettingsPanel from "./components/SettingsPanel";
import SampleBar from "./components/SampleBar";
import TerminalPane from "./components/TerminalPane";
import { defaultWispUrl, distroUrl } from "./config";
import { RUNTIME_BIN_DIR, ensureGuestRuntime } from "./lib/runtimes";
import { loadJSON, loadSettings, saveJSON, type TabootSettings } from "./lib/storage";

function planForRun(template: ProjectTemplate | null, projectPath: string, files: ProjectFiles): RunPlan {
  const guestPath = `${WORK_DIR}${normalizeProjectPath(projectPath)}`;
  let plan: RunPlan | null = null;
  // A sample's custom command applies to its main file. Other files
  // in the project (a second script the user added) use the language plan.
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
type RightTab = "preview" | "settings";

interface RunHandle {
  streaming: StreamingRun | null;
  cancelled: boolean;
}

export default function App() {
  const [phase, setPhase] = useState<Phase>("checking");
  const [hints, setHints] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  const [settings, setSettings] = useState<TabootSettings>(() => loadSettings());
  const [session, setSession] = useState<TabootSession | null>(null);
  const sessionRef = useRef<TabootSession | null>(null);
  const bootGenRef = useRef(0);

  const [files] = useState<ProjectFiles>(() => {
    const template = { ...templateById("python")!.files };
    const stored = loadJSON<unknown>("project.v1", null);
    // No saved project yet: start from the Python template. A saved
    // value that is not an object, or that contains a path the project
    // rejects, must not throw out of render — drop the bad entries.
    if (stored == null) return new ProjectFiles(template);
    if (typeof stored !== "object" || Array.isArray(stored)) return new ProjectFiles(template);
    return new ProjectFiles(coerceProjectTree(stored));
  });

  const [fileList, setFileList] = useState<string[]>(() => files.listFiles());
  const [filesVersion, setFilesVersion] = useState(0);
  const [templateId, setTemplateId] = useState<string | null>(() => {
    const saved = loadJSON<string | null>("template.v1", null);
    if (saved) return saved;
    // First visit: the files above are the Python sample, so Reset
    // knows which sample to restore. A project saved by an older
    // build has no template id and must not be labelled as Python.
    return loadJSON<unknown>("project.v1", null) == null ? "python" : null;
  });
  const [activeFile, setActiveFile] = useState<string | null>(() => {
    const list = files.listFiles();
    return list.includes("main.py") ? "main.py" : (list[0] ?? null);
  });

  const [output, setOutput] = useState<string[]>([]);
  const [running, setRunning] = useState(false);
  const [exitInfo, setExitInfo] = useState<string | null>(null);
  const runRef = useRef<RunHandle | null>(null);
  const [rightTab, setRightTab] = useState<RightTab>("preview");

  const refreshFiles = useCallback(() => {
    const list = files.listFiles();
    setFileList(list);
    saveJSON("project.v1", files.toTree());
    setFilesVersion((v) => v + 1);
    // If the open file vanished (guest-side delete), do not leave the
    // editor sitting on a ghost path that typing would resurrect.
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
      try {
        setPhase("booting");
        setError(null);
        setProgress("");
        // A run belongs to the old session: stop it and clear its UI
        // state so it cannot stream into the new session's panes.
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
        const booted = await TabootSession.boot({
          distro: distroUrl(nextSettings.distro),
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
          // Superseded while booting: this guest is ours to dispose of,
          // never publish it — an orphaned VM would leak.
          await booted.stop().catch(() => undefined);
          return;
        }
        sessionRef.current = booted;
        setSession(booted);
        setPhase("ready");
      } catch (bootError) {
        if (gen !== bootGenRef.current) return;
        setError(bootError instanceof Error ? bootError.message : String(bootError));
        setPhase(restore ? "ready" : "error");
        if (restore) {
          // A refused restore (disk changed, different settings) falls
          // back to a fresh boot rather than stranding the user.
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

  // First load: support check, then boot.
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

  // Keep the file list and the saved copy in step with guest-side writes.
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

  const applyTemplate = (template: ProjectTemplate, opts?: { skipConfirm?: boolean }) => {
    if (
      !opts?.skipConfirm &&
      fileList.length > 0 &&
      !window.confirm(`Replace the current project with the ${template.name} sample? Your files will be replaced.`)
    ) {
      return;
    }
    stopRun();
    runRef.current = null;
    setRunning(false);
    files.replaceAll({ ...template.files });
    setTemplateId(template.id);
    saveJSON("template.v1", template.id);
    setActiveFile(template.mainFile);
    setOutput([]);
    setExitInfo(null);
    refreshFiles();
  };

  const newFile = () => {
    const name = window.prompt("New file name (e.g. notes.txt, src/app.py):");
    if (!name) return;
    try {
      if (files.readText(name) !== undefined) {
        setNotice(`${name} already exists — opened it instead of overwriting.`);
        setActiveFile(name);
        return;
      }
      files.writeText(name, "");
      setActiveFile(name);
      refreshFiles();
    } catch (writeError) {
      setNotice(writeError instanceof Error ? writeError.message : String(writeError));
    }
  };

  const deleteFile = (path: string) => {
    if (!window.confirm(`Delete ${path}?`)) return;
    files.remove(path);
    if (activeFile === path) setActiveFile(files.listFiles()[0] ?? null);
    refreshFiles();
  };

  const run = async () => {
    const current = sessionRef.current;
    if (!current || !activeFile || running) return;
    // The handle exists BEFORE the async spawn, so Stop works during
    // startup too (it marks the handle; the spawn checks the mark).
    const handle: RunHandle = { streaming: null, cancelled: false };
    runRef.current = handle;
    setOutput([]);
    setExitInfo(null);
    setRunning(true);
    try {
      const template = templateId ? (templateById(templateId) ?? null) : null;
      let bundled = false;
      if (template?.runtime) {
        bundled = await ensureGuestRuntime(current, files, template.runtime, (line) => {
          if (runRef.current === handle) setOutput((prev) => [...prev.slice(-400), line]);
        });
      }
      if (handle.cancelled) return;
      const plan = planForRun(template, activeFile, files);
      const streaming = await current.runPlanStreaming(bundled ? withPathPrefix(plan, RUNTIME_BIN_DIR) : plan, (_stream, text) => {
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
      setOutput((prev) => [
        ...prev,
        `\n${runError instanceof Error ? runError.message : String(runError)}\n`,
      ]);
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
      const url = URL.createObjectURL(
        new Blob([new Uint8Array(bytes)], { type: "application/octet-stream" }),
      );
      const a = document.createElement("a");
      a.href = url;
      a.download = "taboot-snapshot.bin";
      a.click();
      // Revoking synchronously can cancel the download in some browsers.
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (snapshotError) {
      setNotice(
        `Snapshot failed: ${snapshotError instanceof Error ? snapshotError.message : String(snapshotError)}`,
      );
      return;
    }
    // The snapshot stopped the guest; reboot fresh.
    await boot(settings);
  };

  const resetDisk = async () => {
    // Stop the guest FIRST: resetting a disk that is still attached to
    // a running guest is refused by the SDK and would silently no-op.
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
    if (failures.length > 0) {
      setNotice(`Guest disk reset reported problems: ${failures.join("; ")}`);
    }
    await boot(settings);
  };

  if (phase !== "ready") {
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

  const template = templateId ? (templateById(templateId) ?? null) : null;
  const activeLanguage = activeFile ? detectLanguage(activeFile) : null;
  const canRun = !!activeFile && isRunnable(activeFile);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <svg width="26" height="26" viewBox="0 0 48 48" fill="none" aria-hidden="true">
            <rect x="3" y="5" width="42" height="38" rx="7" stroke="#5b8cff" strokeWidth="3" />
            <path d="M3 14h42" stroke="#5b8cff" strokeWidth="3" />
            <path d="M13 24l8 6-8 6" stroke="#7ee0a3" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M24 37h11" stroke="#7ee0a3" strokeWidth="3.5" strokeLinecap="round" />
          </svg>
          <strong>Taboot</strong>
          <span className="status-dot" title="Guest running" />
          <span className="distro-label">{settings.distro} guest</span>
        </div>
        <SampleBar templates={TEMPLATES} activeId={templateId} onPick={applyTemplate} />
      </header>

      {notice && (
        <div className="notice" role="status">
          <span>{notice}</span>
          <button type="button" className="mini" onClick={() => setNotice(null)}>
            Dismiss
          </button>
        </div>
      )}

      <div className="layout">
        <aside className="col-files">
          <FileTree
            files={fileList}
            active={activeFile}
            onSelect={setActiveFile}
            onNew={newFile}
            onDelete={deleteFile}
          />
        </aside>

        <main className="col-main">
          <div className="toolbar">
            <span className="current-file">{activeFile ?? "No file selected"}</span>
            {activeLanguage && <span className="lang-label">{activeLanguage.label}</span>}
            <span className="toolbar-spacer" />
            <button
              type="button"
              disabled={!template}
              title={template ? `Restore the ${template.name} sample` : "Open a sample first"}
              onClick={() => {
                if (!template) return;
                if (!window.confirm(`Reset the ${template.name} sample? Your edits will be replaced.`)) return;
                applyTemplate(template, { skipConfirm: true });
              }}
            >
              Reset sample
            </button>
            {running ? (
              <button type="button" className="danger" onClick={stopRun}>
                ■ Stop
              </button>
            ) : (
              <button type="button" className="primary" disabled={!canRun} onClick={() => void run()}>
                ▶ Run
              </button>
            )}
          </div>
          <EditorPane
            path={activeFile}
            content={activeFile ? (files.readText(activeFile) ?? "") : ""}
            filesVersion={filesVersion}
            paths={fileList}
            onChange={(path, content) => {
              files.writeText(path, content);
              saveJSON("project.v1", files.toTree());
            }}
          />
          <OutputPane lines={output} running={running} exitInfo={exitInfo} onClear={() => setOutput([])} />
          <div className="pane-head terminal-head">
            <span>Terminal — a real guest shell (your project is at /work)</span>
          </div>
          {session && <TerminalPane session={session} />}
        </main>

        <aside className="col-right">
          <div className="tabs" role="tablist">
            {(["preview", "settings"] as RightTab[]).map((tab) => (
              <button
                key={tab}
                type="button"
                role="tab"
                id={`tab-${tab}`}
                aria-selected={rightTab === tab}
                aria-controls={`panel-${tab}`}
                className={rightTab === tab ? "tab active" : "tab"}
                onClick={() => setRightTab(tab)}
              >
                {tab === "preview" ? "Preview" : "Settings"}
              </button>
            ))}
          </div>
          {/* The preview stays mounted (hidden) across tab switches:
              unmounting it would kill its guest server. */}
          {session && (
            <div role="tabpanel" id="panel-preview" aria-labelledby="tab-preview" hidden={rightTab !== "preview"}>
              <PreviewPane session={session} files={files} filesVersion={filesVersion} template={template} />
            </div>
          )}
          {/* The settings panel also stays mounted (hidden): the
              tab's aria-controls must always name a real element. */}
          {session && (
            <div role="tabpanel" id="panel-settings" aria-labelledby="tab-settings" hidden={rightTab !== "settings"}>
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
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
