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

  const fetchGuestPage = useCallback(async (): Promise<boolean> => {
    if (!server) return false;
    const response = await session.fetchGuest(server.port, "/");
    const blob = await response.blob();
    setBlob(URL.createObjectURL(blob));
    return response.ok || response.status > 0;
  }, [server, session, setBlob]);

  const startServer = useCallback(async () => {
    if (!server) return;
    setStatus("starting");
    setMessage(`Starting: ${server.command} (guest port ${server.port})`);
    try {
      if (procRef.current) await procRef.current.close().catch(() => undefined);
      const proc = await session.spawnShellPipes(server.command);
      procRef.current = proc;
      proc.stdout.pipeTo(new WritableStream({ write: () => undefined })).catch(() => undefined);
      proc.stderr.pipeTo(new WritableStream({ write: () => undefined })).catch(() => undefined);
      let lastError: unknown = null;
      for (let attempt = 0; attempt < 30; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        try {
          await fetchGuestPage();
          setStatus("serving");
          setMessage(`Served by the guest on port ${server.port}. Sub-resources are not proxied in this version.`);
          return;
        } catch (error) {
          lastError = error;
        }
      }
      setStatus("error");
      setMessage(
        `The server did not answer on port ${server.port}. ${lastError instanceof Error ? lastError.message : ""} ` +
          "Check the program in the terminal (it may need packages installed, e.g. the Node shim downloads Node on first use).",
      );
    } catch (error) {
      setStatus("error");
      setMessage(error instanceof Error ? error.message : String(error));
    }
  }, [server, session, fetchGuestPage]);

  const stopServer = useCallback(async () => {
    await procRef.current?.close().catch(() => undefined);
    procRef.current = null;
    setStatus("idle");
    setMessage("Server stopped.");
    setBlob(null);
  }, [setBlob]);

  useEffect(
    () => () => {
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
