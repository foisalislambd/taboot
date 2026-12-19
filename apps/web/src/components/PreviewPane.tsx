import { useCallback, useEffect, useRef, useState } from "react";
import { inlineStaticSite } from "@taboot/kernel";
import type { ProjectFiles, ProjectTemplate, TabootSession } from "@taboot/kernel";
import { activatePreview, guestPreviewUrl, previewProxyReady } from "../lib/previewProxy";

interface Props {
  session: TabootSession;
  files: ProjectFiles;
  filesVersion: number;
  template: ProjectTemplate | null;
  /** Incremented by Run. The terminal owns the process; this pane waits for the port. */
  launchId: number;
  onStatus?: (line: string) => void;
  /** The guest accepted a connection. */
  onReady?: (port: number) => void;
  onStart?: () => void;
  onStop?: () => void;
  /** A hang, 502, or other preview failure the Problems panel should show. */
  onProblem?: (message: string) => void;
}

type Status = "idle" | "starting" | "serving" | "error";

/**
 * Preview:
 * - Guest server: the iframe navigates to /__guest__/<port>/ on this
 *   origin. The service worker proxies the document and every subrequest
 *   to the guest, so a Next or Vite dev server is a real page.
 * - Static: index.html with no server is rendered from the files.
 */
export default function PreviewPane({ session, files, filesVersion, template, launchId, onStatus, onReady, onStart, onStop, onProblem }: Props) {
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
  const blobRef = useRef<string | null>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const startGenRef = useRef(0);
  const onReadyRef = useRef(onReady);
  const onProblemRef = useRef(onProblem);
  onReadyRef.current = onReady;
  onProblemRef.current = onProblem;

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
      const message = error instanceof Error ? error.message : String(error);
      setStatus("error");
      setMessage(message);
      onProblemRef.current?.(message);
    }
  }, [mode, files, filesVersion, setBlob]);

  const reloadFrame = useCallback(() => {
    const frame = frameRef.current;
    try {
      // A new iframe src aborts the document Next is already compiling and
      // starts that compile over. Reload the loaded document in place.
      frame?.contentWindow?.location.reload();
    } catch {
      /* the document is not ours to reload yet */
    }
  }, []);

  const knockWaiters = useRef<Array<() => void>>([]);
  const servingRef = useRef(false);

  useEffect(() => {
    if (!server) return;
    try {
      return session.onKnock(server.port, () => {
        // A knock after the iframe is already serving must not reopen it:
        // that would abort Next's compile and look like a reload loop.
        if (servingRef.current) return;
        const waiters = knockWaiters.current;
        knockWaiters.current = [];
        for (const wake of waiters) wake();
      });
    } catch {
      return undefined;
    }
  }, [session, server]);

  const waitForServer = useCallback(async () => {
    if (!server) return;
    const gen = ++startGenRef.current;
    servingRef.current = false;
    setStatus("starting");
    setMessage(`Waiting for the terminal task on guest port ${server.port}…`);
    let lastError: unknown = null;
    const waitForPollOrKnock = () =>
      new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, 500);
        knockWaiters.current.push(() => {
          window.clearTimeout(timer);
          resolve();
        });
      });
    // A full HTTP GET waits out Next's first compile and holds that request,
    // so the preview iframe never opens. Connecting is enough: the iframe
    // loads the page itself, and the compile shows up there. onKnock wakes
    // this loop if the guest knocks on the preview port; polling remains
    // the fallback when the image does not send that knock.
    for (let attempt = 0; attempt < 480; attempt++) {
      await waitForPollOrKnock();
      if (gen !== startGenRef.current) return;
      try {
        const socket = await session.connectGuest(server.port);
        await socket.close().catch(() => undefined);
        if (gen !== startGenRef.current) return;
        const proxied = await previewProxyReady();
        if (!proxied) {
          const message = "The preview service worker is not controlling this page. Reload the tab and run again.";
          setStatus("error");
          setMessage(message);
          onProblemRef.current?.(message);
          return;
        }
        const forward = server.paths ?? "strip";
        activatePreview({ port: server.port, forward });
        if (gen !== startGenRef.current) return;
        setBlob(null);
        frameLoaded.current = false;
        proxyRetries.current = 0;
        servingRef.current = true;
        setFrameSrc(guestPreviewUrl(server.port, server.paths ?? "strip"));
        setStatus("serving");
        setMessage(
          server.hmr
            ? `Served by the guest on port ${server.port}. Edits hot-update through the dev server.`
            : `Served by the guest on port ${server.port}. Edits reload the preview.`,
        );
        onReadyRef.current?.(server.port);
        return;
      } catch (error) {
        lastError = error;
      }
    }
    if (gen !== startGenRef.current) return;
    const message = `The server did not answer on port ${server.port}. ${lastError instanceof Error ? lastError.message : "Check the terminal for the command output."}`;
    setStatus("error");
    setMessage(message);
    onProblemRef.current?.(message);
  }, [server, session, setBlob]);

  const stopServer = useCallback(() => {
    startGenRef.current++;
    servingRef.current = false;
    activatePreview(null);
    setStatus("idle");
    setMessage("Server stopped.");
    onStop?.();
  }, [onStop]);

  useEffect(
    () => () => {
      startGenRef.current++;
      servingRef.current = false;
      activatePreview(null);
      if (blobRef.current) URL.revokeObjectURL(blobRef.current);
    },
    [],
  );

  const startRef = useRef(waitForServer);
  startRef.current = waitForServer;
  useEffect(() => {
    if (!launchId || mode !== "guest") return;
    void startRef.current();
  }, [launchId, mode]);

  // Vite and Next push updates over the bridged socket. If nothing arrives
  // after an edit, reload the iframe. Servers without HMR always reload.
  const reloadTimer = useRef<number | undefined>(undefined);
  const servedVersion = useRef<number | null>(null);
  const hmrSeen = useRef(false);
  // True once the preview document has finished a load. File writes during
  // boot used to call location.reload() (and, when that threw, navigate to
  // `?reload=`), which queued extra compiles of `/` in front of client
  // navigation.
  const frameLoaded = useRef(false);
  const proxyRetries = useRef(0);
  useEffect(() => {
    const onHmr = () => {
      hmrSeen.current = true;
    };
    window.addEventListener("taboot-hmr", onHmr);
    return () => window.removeEventListener("taboot-hmr", onHmr);
  }, []);
  useEffect(() => {
    if (mode !== "guest" || status !== "serving" || !server) return;
    if (!frameLoaded.current) {
      servedVersion.current = filesVersion;
      return;
    }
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
    frameLoaded.current = false;
    proxyRetries.current = 0;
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
              <button type="button" className="mini" onClick={() => onStart?.()}>
                Start server
              </button>
            ) : (
              <>
                <button type="button" className="mini" onClick={() => reloadFrame()}>
                  Refresh
                </button>
                <button type="button" className="mini" onClick={() => stopServer()}>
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
          onLoad={() => {
            frameLoaded.current = true;
            // The proxy gives up if a compile outlasts its budget. By then
            // the dev server is usually finished, so one reload shows the page
            // without starting a second compile from scratch.
            let text = "";
            try {
              text = frameRef.current?.contentDocument?.body?.innerText ?? "";
            } catch {
              text = "";
            }
            if (!text.includes("Guest preview timed out")) return;
            if (proxyRetries.current >= 1) {
              onProblemRef.current?.("Guest preview timed out. The dev server did not finish a response in time.");
              return;
            }
            proxyRetries.current += 1;
            window.setTimeout(() => reloadFrame(), 500);
          }}
        />
      ) : (
        <div className="preview-empty">
          {mode === "guest" ? "Start the server to see the page it serves." : "Preparing preview…"}
        </div>
      )}
    </div>
  );
}
