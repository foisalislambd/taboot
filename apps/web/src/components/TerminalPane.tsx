import { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import type { Pty, TabootSession } from "@taboot/kernel";

interface Props {
  session: TabootSession;
  /** Fit and focus when this tab is the one on screen. */
  active?: boolean;
}

export default function TerminalPane({ session, active = true }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let disposed = false;
    let pty: Pty | undefined;

    const term = new Terminal({
      cursorBlink: true,
      fontSize: 13,
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
      theme: { background: "#0d1226", foreground: "#dbe2f4" },
      // Exposes the scrollback as text (`.xterm-accessibility-tree`) so
      // the shell can be read without scraping the canvas, including
      // by the browser smoke test.
      screenReaderMode: true,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    fit.fit();
    term.writeln("Connecting to the guest shell…");

    // Keystrokes that arrive while spawnShell is still in flight used
    // to be dropped (onData was attached only after the pty existed).
    // Buffer them and flush once the shell is up.
    const pendingInput: string[] = [];
    term.onData((data) => {
      if (!pty) {
        pendingInput.push(data);
        return;
      }
      void pty.write(data).catch(() => undefined);
    });

    session
      .spawnShell(term.cols, term.rows)
      .then((spawned) => {
        if (disposed) {
          void spawned.close().catch(() => undefined);
          return;
        }
        pty = spawned;
        spawned.output
          .pipeTo(
            new WritableStream({
              write: (chunk) => term.write(chunk),
            }),
          )
          .catch(() => undefined);
        const queued = pendingInput.splice(0);
        for (const data of queued) void spawned.write(data).catch(() => undefined);
      })
      .catch((error: unknown) => {
        term.writeln(`\r\nFailed to open a shell: ${error instanceof Error ? error.message : String(error)}`);
      });

    const onResize = () => {
      // A momentarily hidden/zero-sized host would push degenerate
      // dimensions into the guest pty; skip those observer firings.
      if (host.clientWidth === 0 || host.clientHeight === 0) return;
      fit.fit();
      if (pty && term.cols > 0 && term.rows > 0) pty.resize(term.cols, term.rows);
    };
    const observer = new ResizeObserver(onResize);
    observer.observe(host);

    return () => {
      disposed = true;
      observer.disconnect();
      void pty?.close().catch(() => undefined);
      term.dispose();
    };
  }, [session]);

  useEffect(() => {
    if (!active) return;
    const host = hostRef.current;
    if (!host || host.clientWidth === 0) return;
    // FitAddon lives inside the spawn effect. A resize event is enough
    // for it to measure once the tab is visible again.
    window.dispatchEvent(new Event("resize"));
  }, [active]);

  return <div className="terminal-host" ref={hostRef} />;
}
