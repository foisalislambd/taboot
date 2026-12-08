import { useCallback, useEffect, useRef, useState } from "react";
import {
  ProjectFiles,
  TEMPLATES,
  TabootSession,
  checkBrowserSupport,
  detectLanguage,
  isRunnable,
  resetPersistentDisk,
  supportHints,
  templateById,
  type ProjectTemplate,
  type StreamingRun,
} from "@taboot/kernel";
import BootScreen, { type BootPhase } from "./components/BootScreen";
import AiPanel from "./components/AiPanel";
import EditorPane from "./components/EditorPane";
import FileTree from "./components/FileTree";
import OutputPane from "./components/OutputPane";
import PreviewPane from "./components/PreviewPane";
import SettingsPanel from "./components/SettingsPanel";
import TerminalPane from "./components/TerminalPane";
import { defaultWispUrl, distroUrl } from "./config";
import { loadJSON, loadSettings, saveJSON, type TabootSettings } from "./lib/storage";

type Phase = BootPhase | "ready";
type RightTab = "preview" | "ai" | "settings";

export default function App() {
  const [phase, setPhase] = useState<Phase>("checking");
  const [hints, setHints] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState("");

  const [settings, setSettings] = useState<TabootSettings>(() => loadSettings());
  const [session, setSession] = useState<TabootSession | null>(null);
  const sessionRef = useRef<TabootSession | null>(null);

  const filesRef = useRef<ProjectFiles | null>(null);
  if (filesRef.current === null) {
    const stored = loadJSON<Record<string, string> | null>("project.v1", null);
    filesRef.current = new ProjectFiles(stored ?? { ...templateById("python")!.files });
  }
  const files = filesRef.current;

  const [fileList, setFileList] = useState<string[]>(() => files.listFiles());
  const [filesVersion, setFilesVersion] = useState(0);
  const [templateId, setTemplateId] = useState<string | null>(() =>
    loadJSON<string | null>("template.v1", null),
  );
  const [activeFile, setActiveFile] = useState<string | null>(() => {
    const list = files.listFiles();
    return list.includes("main.py") ? "main.py" : (list[0] ?? null);
  });

  const [output, setOutput] = useState<string[]>([]);
  const [running, setRunning] = useState(false);
  const [exitInfo, setExitInfo] = useState<string | null>(null);
  const runRef = useRef<StreamingRun | null>(null);
  const [rightTab, setRightTab] = useState<RightTab>("preview");

  const refreshFiles = useCallback(() => {
    setFileList(files.listFiles());
    saveJSON("project.v1", files.toTree());
    setFilesVersion((v) => v + 1);
  }, [files]);

  const boot = useCallback(
    async (nextSettings: TabootSettings, restore?: Uint8Array) => {
      setPhase("booting");
      setError(null);
      setProgress("");
      const old = sessionRef.current;
      sessionRef.current = null;
      setSession(null);
      if (old) await old.stop().catch(() => undefined);

      const wispUrl = nextSettings.wispUrl.trim() || defaultWispUrl();
      try {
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
          onProgress: (p) => setProgress(String(p.stage)),
          log: (message) => console.debug("[taboot]", message),
        });
        sessionRef.current = booted;
        setSession(booted);
        setPhase("ready");
      } catch (bootError) {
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
    [files],
  );
  const bootRef = useRef(boot);
  bootRef.current = boot;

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

  const applyTemplate = (template: ProjectTemplate) => {
    if (
      fileList.length > 0 &&
      !window.confirm(`Replace the current project with the ${template.name} template? Your files will be replaced.`)
    ) {
      return;
    }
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
    files.writeText(name, "");
    setActiveFile(name);
    refreshFiles();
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
    setOutput([]);
    setExitInfo(null);
    setRunning(true);
    try {
      const streaming = await current.runFileStreaming(activeFile, (_stream, text) => {
        setOutput((prev) => [...prev.slice(-400), text]);
      });
      runRef.current = streaming;
      const end = await streaming.done;
      setExitInfo(
        end.type === "exit" ? `exit code ${end.code ?? 0}` : end.type === "signal" ? `signal ${end.signal}` : end.type,
      );
    } catch (runError) {
      setOutput((prev) => [
        ...prev,
        `\n${runError instanceof Error ? runError.message : String(runError)}\n`,
      ]);
      setExitInfo("failed to start");
    } finally {
      runRef.current = null;
      setRunning(false);
    }
  };

  const stopRun = () => runRef.current?.stop();

  const saveSnapshot = async () => {
    const current = sessionRef.current;
    if (!current) return;
    const bytes = await current.takeSnapshot();
    const url = URL.createObjectURL(new Blob([bytes.buffer as ArrayBuffer], { type: "application/octet-stream" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "taboot-snapshot.bin";
    a.click();
    URL.revokeObjectURL(url);
    // The snapshot stopped the guest; reboot fresh.
    await boot(settings);
  };

  const resetDisk = async () => {
    await resetPersistentDisk("opfs").catch(() => undefined);
    await resetPersistentDisk("idb").catch(() => undefined);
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
        <div className="templates">
          <span className="templates-label">New project:</span>
          {TEMPLATES.map((t) => (
            <button key={t.id} type="button" onClick={() => applyTemplate(t)} title={t.description}>
              {t.name}
            </button>
          ))}
        </div>
      </header>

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
            {(["preview", "ai", "settings"] as RightTab[]).map((tab) => (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={rightTab === tab}
                className={rightTab === tab ? "tab active" : "tab"}
                onClick={() => setRightTab(tab)}
              >
                {tab === "preview" ? "Preview" : tab === "ai" ? "AI" : "Settings"}
              </button>
            ))}
          </div>
          {rightTab === "preview" && session && (
            <PreviewPane session={session} files={files} filesVersion={filesVersion} template={template} />
          )}
          {rightTab === "ai" && session && (
            <AiPanel session={session} files={files} onFilesChanged={refreshFiles} />
          )}
          {rightTab === "settings" && (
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
          )}
        </aside>
      </div>
    </div>
  );
}
