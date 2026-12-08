import { useCallback, useEffect, useRef, useState } from "react";
import { inlineStaticSite } from "@taboot/kernel";
import type { ProjectFiles, ProjectTemplate, Subprocess, TabootSession } from "@taboot/kernel";
import { rewritePreviewHtml } from "../lib/previewHtml";
import { previewProxyReady } from "../lib/previewProxy";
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
 * Preview, two ways:
 * - Guest server: projects with a server (the Node template) are served
 *   by a real process inside the guest; Taboot fetches the page through
 *   the guest's loopback (`vm.fetch`) and shows it from a blob URL.
 *   Known limit: sub-resources (images, fetch calls from the page) do
 *   not pass through the blob, so this suits simple pages and APIs.
 * - Static: projects with an index.html and no server are rendered from
 *   the files themselves (local CSS/JS inlined) — instant and offline.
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
  const [srcDoc, setSrcDoc] = useState<string | null>(null);
  const procRef = useRef<Subprocess | null>(null);
  const blobRef = useRef<string | null>(null);
  // Generation token: Stop (or unmount) supersedes an in-flight start
  // loop, which must then bail silently instead of overwriting state.
  const startGenRef = useRef(0);
  const serverLogRef = useRef<string[]>([]);

  const setBlob = useCallback((url: string | null) => {
    if (blobRef.current) URL.revokeObjectURL(blobRef.current);
    blobRef.current = url;
    setBlobUrl(url);
  }, []);

  // Static preview: rebuild whenever the files change.
  useEffect(() => {
    if (mode !== "static") return;
    try {
      const site = inlineStaticSite(files.toTree());
      const url = URL.createObjectURL(new Blob([site.html], { type: "text/html" }));
      setBlob(url);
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

  const fetchGuestPage = useCallback(async (): Promise<void> => {
    if (!server) return;
    // Any HTTP response — even a 404/500 — means the server is up; the
    // page it returned is what the user needs to see either way.
    const response = await session.fetchGuest(server.port, "/");
    setFrameSrc(null);
    setBlob(null);
    setSrcDoc(await response.text());
  }, [server, session, setBlob]);

  const startServer = useCallback(async () => {
    if (!server) return;
    const gen = ++startGenRef.current;
    setStatus("starting");
    setMessage(`Starting: ${server.command} (guest port ${server.port})`);
    serverLogRef.current = [];
    try {
      let command = server.command;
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
      // Keep the server's last output lines: on a failed start they are
      // the only useful diagnosis, and they never reach any terminal.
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
      for (let attempt = 0; attempt < 120; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        if (gen !== startGenRef.current) return; // stopped meanwhile
        try {
          // Confirm the guest is actually answering before pointing the
          // iframe at it. The proxy worker being installed is not enough.
          const response = await session.fetchGuest(server.port, "/");
          if (gen !== startGenRef.current) return;
          const html = rewritePreviewHtml(await response.text(), server.port, Date.now());
          if (gen !== startGenRef.current) return;
          // srcdoc stays on this origin, so the preview's scripts are
          // same-origin fetches the service worker can hand to the guest.
          // An iframe navigation to /__guest__/ is blocked: that URL falls
          // through to this app's document, which sends COOP and cannot
          // be framed.
          const proxied = await previewProxyReady();
          if (proxied && navigator.serviceWorker.controller) {
            navigator.serviceWorker.controller.postMessage({ type: "taboot-preview-port", port: server.port });
          }
          if (gen !== startGenRef.current) return;
          setFrameSrc(null);
          setBlob(null);
          setSrcDoc(html);
          setStatus("serving");
          setMessage(
            proxied
              ? `Served by the guest on port ${server.port}.`
              : `Served by the guest on port ${server.port}. Scripts that load other files need the preview proxy.`,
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
          (logTail ? `\nServer output:\n${logTail}` : "\n(It printed nothing — it may still be installing its runtime, e.g. the Node shim downloads Node on first use.)"),
      );
    } catch (error) {
      if (gen !== startGenRef.current) return;
      setStatus("error");
      setMessage(error instanceof Error ? error.message : String(error));
    }
  }, [server, session, files, template, fetchGuestPage]);

  const stopServer = useCallback(async () => {
    startGenRef.current++; // supersede any in-flight start loop
    await procRef.current?.close().catch(() => undefined);
    procRef.current = null;
    setStatus("idle");
    setMessage("Server stopped.");
    setBlob(null);
    setFrameSrc(null);
    setSrcDoc(null);
  }, [setBlob]);

  useEffect(
    () => () => {
      startGenRef.current++;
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

  // Websocket HMR cannot cross into the guest. After the server is up,
  // an edit refetches the page so the preview shows the saved file.
  const reloadTimer = useRef<number | undefined>(undefined);
  const servedVersion = useRef<number | null>(null);
  useEffect(() => {
    if (mode !== "guest" || status !== "serving" || !server) return;
    if (servedVersion.current === null) {
      servedVersion.current = filesVersion;
      return;
    }
    if (servedVersion.current === filesVersion) return;
    servedVersion.current = filesVersion;
    window.clearTimeout(reloadTimer.current);
    reloadTimer.current = window.setTimeout(() => {
      void session
        .fetchGuest(server.port, "/")
        .then(async (response) => setSrcDoc(rewritePreviewHtml(await response.text(), server.port, Date.now())))
        .catch(() => undefined);
    }, 1200);
    return () => window.clearTimeout(reloadTimer.current);
  }, [filesVersion, mode, status, server, session]);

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
                <button
                  type="button"
                  className="mini"
                  onClick={() => void fetchGuestPage().catch(() => undefined)}
                >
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
      {srcDoc != null || frameSrc || blobUrl ? (
        <iframe
          className="preview-frame"
          title="Project preview"
          srcDoc={srcDoc ?? undefined}
          src={srcDoc == null ? (frameSrc ?? blobUrl ?? undefined) : undefined}
          sandbox={srcDoc != null || frameSrc ? "allow-scripts allow-same-origin" : "allow-scripts"}
        />
      ) : (
        <div className="preview-empty">
          {mode === "guest" ? "Start the server to see the page it serves." : "Preparing preview…"}
        </div>
      )}
    </div>
  );
}
