import { useCallback, useEffect, useRef, useState } from "react";
import { inlineStaticSite } from "@taboot/kernel";
import type { ProjectFiles, ProjectTemplate, Subprocess, TabootSession } from "@taboot/kernel";
import { activatePreview, guestPreviewBase, guestPreviewUrl, previewProxyReady } from "../lib/previewProxy";
import { commandWithGuestEnv, prepareTemplate } from "../lib/runtimes";

interface Props {
  session: TabootSession;
  files: ProjectFiles;
  filesVersion: number;
  template: ProjectTemplate | null;
  /** Incremented by Run to start the guest server. */
  launchId: number;
  onStatus?: (line: string) => void;
}

type Status = "idle" | "starting" | "serving" | "error";

/**
 * Preview:
 * - Guest server: the iframe navigates to /__guest__/<port>/ on this
 *   origin. The service worker proxies the document and every subrequest
 *   to the guest, so a Next or Vite dev server is a real page.
 * - Static: index.html with no server is rendered from the files.
 */
export default function PreviewPane({ session, files, filesVersion, template, launchId, onStatus }: Props) {
  const server = template?.server ?? null;
  const hasIndex = files.listFiles().includes("index.html");
  const mode = server ? "guest" : hasIndex ? "static" : "none";

  const [status, setStatus] = useState<Status>("idle");
  const [message, setMessage] = useState<string>("");
  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;
  useEffect(() => {
    onStatusRef.current?.(message);
  }, [message]);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [frameSrc, setFrameSrc] = useState<string | null>(null);
  const procRef = useRef<Subprocess | null>(null);
  const blobRef = useRef<string | null>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const startGenRef = useRef(0);
  const serverLogRef = useRef<string[]>([]);

  const setBlob = useCallback((url: string | null) => {
    if (blobRef.current) URL.revokeObjectURL(blobRef.current);
    blobRef.current = url;
    setBlobUrl(url);
  }, []);

  useEffect(() => {
    if (mode !== "static") return;
    try {
      const site = inlineStaticSite(files.toTree());
      const url = URL.createObjectURL(new Blob([site.html], { type: "text/html" }));
      setBlob(url);
      setFrameSrc(null);
      setStatus("serving");
      setMessage(
        site.inlined.length > 0
          ? `Static preview (inlined: ${site.inlined.join(", ")}).`
          : "Static preview.",
      );
    } catch (error) {
      setStatus("error");
      setMessage(error instanceof Error ? error.message : String(error));
    }
  }, [mode, files, filesVersion, setBlob]);

  const reloadFrame = useCallback(() => {
    const frame = frameRef.current;
    try {
      frame?.contentWindow?.location.reload();
    } catch {
      if (server) setFrameSrc(`${guestPreviewUrl(server.port, server.paths ?? "strip")}?reload=${Date.now()}`);
    }
  }, [server]);

  const startServer = useCallback(async () => {
    if (!server) return;
    const gen = ++startGenRef.current;
    setStatus("starting");
    setMessage(`Starting: ${server.command} (guest port ${server.port})`);
    serverLogRef.current = [];
    try {
      let command = server.command.replaceAll("{base}", guestPreviewBase(server.port));
      if (template) {
        const env = await prepareTemplate(session, files, template, (line) => {
          if (gen === startGenRef.current) setMessage(line.trim());
        });
        if (gen !== startGenRef.current) return;
        command = commandWithGuestEnv(command, env);
      }
      if (procRef.current) await procRef.current.close().catch(() => undefined);
      const proc = await session.spawnShellPipes(command);
      if (gen !== startGenRef.current) {
        await proc.close().catch(() => undefined);
        return;
      }
      procRef.current = proc;
      const keep = (stream: ReadableStream<Uint8Array>) => {
        const decoder = new TextDecoder();
        stream
          .pipeTo(
            new WritableStream({
              write: (chunk) => {
                const text = decoder.decode(chunk, { stream: true });
                serverLogRef.current = [...serverLogRef.current, text].slice(-50);
              },
            }),
          )
          .catch(() => undefined);
      };
      keep(proc.stdout);
      keep(proc.stderr);
      let lastError: unknown = null;
      for (let attempt = 0; attempt < 180; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        if (gen !== startGenRef.current) return;
        try {
          const probe = (server.paths ?? "strip") === "full" ? `${guestPreviewBase(server.port)}/` : "/";
          const response = await session.fetchGuest(server.port, probe);
          if (gen !== startGenRef.current) return;
          if (response.status >= 500) throw new Error(`Guest returned ${response.status}`);
          const proxied = await previewProxyReady();
          if (!proxied) {
            setStatus("error");
            setMessage("The preview service worker is not controlling this page. Reload the tab and run again.");
            return;
          }
          const forward = server.paths ?? "strip";
          activatePreview({ port: server.port, forward });
          if (gen !== startGenRef.current) return;
          setBlob(null);
          setFrameSrc(guestPreviewUrl(server.port, server.paths ?? "strip"));
          setStatus("serving");
          setMessage(
            server.hmr
              ? `Served by the guest on port ${server.port}. Edits hot-update through the dev server.`
              : `Served by the guest on port ${server.port}. Edits reload the preview.`,
          );
          return;
        } catch (error) {
          lastError = error;
        }
      }
      if (gen !== startGenRef.current) return;
      setStatus("error");
      const logTail = serverLogRef.current.join("").trim();
      setMessage(
        `The server did not answer on port ${server.port}. ${lastError instanceof Error ? lastError.message : ""}` +
          (logTail ? `\nServer output:\n${logTail}` : ""),
      );
    } catch (error) {
      if (gen !== startGenRef.current) return;
      setStatus("error");
      setMessage(error instanceof Error ? error.message : String(error));
    }
  }, [server, session, files, template, setBlob]);

  const stopServer = useCallback(async () => {
    startGenRef.current++;
    activatePreview(null);
    await procRef.current?.close().catch(() => undefined);
    procRef.current = null;
    setStatus("idle");
    setMessage("Server stopped.");
    setBlob(null);
    setFrameSrc(null);
  }, [setBlob]);

  useEffect(
    () => () => {
      startGenRef.current++;
      activatePreview(null);
      void procRef.current?.close().catch(() => undefined);
      if (blobRef.current) URL.revokeObjectURL(blobRef.current);
    },
    [],
  );

  const startRef = useRef(startServer);
  startRef.current = startServer;
  useEffect(() => {
    if (!launchId || mode !== "guest") return;
    void startRef.current();
  }, [launchId, mode]);

  // Vite and Next push updates over the bridged socket. If nothing arrives
  // after an edit, reload the iframe. Servers without HMR always reload.
  const reloadTimer = useRef<number | undefined>(undefined);
  const servedVersion = useRef<number | null>(null);
  const hmrSeen = useRef(false);
  useEffect(() => {
    const onHmr = () => {
      hmrSeen.current = true;
    };
    window.addEventListener("taboot-hmr", onHmr);
    return () => window.removeEventListener("taboot-hmr", onHmr);
  }, []);
  useEffect(() => {
    if (mode !== "guest" || status !== "serving" || !server) return;
    if (servedVersion.current === null) {
      servedVersion.current = filesVersion;
      return;
    }
    if (servedVersion.current === filesVersion) return;
    servedVersion.current = filesVersion;
    window.clearTimeout(reloadTimer.current);
    hmrSeen.current = false;
    const wait = server.hmr ? 8000 : 600;
    reloadTimer.current = window.setTimeout(() => {
      if (server.hmr && hmrSeen.current) return;
      reloadFrame();
    }, wait);
    return () => window.clearTimeout(reloadTimer.current);
  }, [filesVersion, mode, status, server, reloadFrame]);

  useEffect(() => {
    servedVersion.current = null;
  }, [template?.id]);

  if (mode === "none") {
    return (
      <div className="preview">
        <p className="pane-note">
          This project has nothing to preview yet. Open the <strong>Static Web</strong> sample
          for an instant preview, or add an <code>index.html</code>.
        </p>
      </div>
    );
  }

  return (
    <div className="preview">
      <div className="pane-head">
        <span>Preview {mode === "guest" ? "· guest server" : "· static"}</span>
        {mode === "guest" && (
          <span className="preview-actions">
            {status !== "serving" && status !== "starting" ? (
              <button type="button" className="mini" onClick={() => void startServer()}>
                Start server
              </button>
            ) : (
              <>
                <button type="button" className="mini" onClick={() => reloadFrame()}>
                  Refresh
                </button>
                <button type="button" className="mini" onClick={() => void stopServer()}>
                  Stop
                </button>
              </>
            )}
          </span>
        )}
      </div>
      {message && <p className="pane-note">{message}</p>}
      {frameSrc || blobUrl ? (
        <iframe
          ref={frameRef}
          className="preview-frame"
          title="Project preview"
          src={frameSrc ?? blobUrl ?? undefined}
          sandbox={frameSrc ? "allow-scripts allow-same-origin" : "allow-scripts"}
        />
      ) : (
        <div className="preview-empty">
          {mode === "guest" ? "Start the server to see the page it serves." : "Preparing preview…"}
        </div>
      )}
    </div>
  );
}
