import { useCallback, useEffect, useRef, useState } from "react";
import { inlineStaticSite } from "@taboot/kernel";
import type { ProjectFiles, ProjectTemplate, Subprocess, TabootSession } from "@taboot/kernel";

interface Props {
  session: TabootSession;
  files: ProjectFiles;
  filesVersion: number;
  template: ProjectTemplate | null;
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
export default function PreviewPane({ session, files, filesVersion, template }: Props) {
  const server = template?.server ?? null;
  const hasIndex = files.listFiles().includes("index.html");
  const mode = server ? "guest" : hasIndex ? "static" : "none";

  const [status, setStatus] = useState<Status>("idle");
  const [message, setMessage] = useState<string>("");
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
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
    const blob = await response.blob();
    setBlob(URL.createObjectURL(blob));
  }, [server, session, setBlob]);

  const startServer = useCallback(async () => {
    if (!server) return;
    const gen = ++startGenRef.current;
    setStatus("starting");
    setMessage(`Starting: ${server.command} (guest port ${server.port})`);
    serverLogRef.current = [];
    try {
      if (procRef.current) await procRef.current.close().catch(() => undefined);
      const proc = await session.spawnShellPipes(server.command);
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
      for (let attempt = 0; attempt < 30; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        if (gen !== startGenRef.current) return; // stopped meanwhile
        try {
          await fetchGuestPage();
          if (gen !== startGenRef.current) return;
          setStatus("serving");
          setMessage(`Served by the guest on port ${server.port}. Sub-resources are not proxied in this version.`);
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
  }, [server, session, fetchGuestPage]);

  const stopServer = useCallback(async () => {
    startGenRef.current++; // supersede any in-flight start loop
    await procRef.current?.close().catch(() => undefined);
    procRef.current = null;
    setStatus("idle");
    setMessage("Server stopped.");
    setBlob(null);
  }, [setBlob]);

  useEffect(
    () => () => {
      startGenRef.current++;
      void procRef.current?.close().catch(() => undefined);
      if (blobRef.current) URL.revokeObjectURL(blobRef.current);
    },
    [],
  );

  if (mode === "none") {
    return (
      <div className="preview">
        <p className="pane-note">
          This project has nothing to preview yet. Apply the <strong>Node.js</strong> template to serve a
          page from inside the guest, or the <strong>Static Web</strong> template for an instant preview.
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
      {blobUrl ? (
        <iframe className="preview-frame" title="Project preview" src={blobUrl} sandbox="allow-scripts" />
      ) : (
        <div className="preview-empty">
          {mode === "guest" ? "Start the server to see the page it serves." : "Preparing preview…"}
        </div>
      )}
    </div>
  );
}
