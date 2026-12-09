import { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import type { Pty, TabootSession } from "@taboot/kernel";

const PROMPT = "ready> ";

export type TaskRunner = (write: (line: string) => void) => Promise<string>;

interface Props {
  session: TabootSession;
  /** Increments to start a new task in this terminal. */
  runId: number;
  /** Increments to send Ctrl+C to the foreground process. */
  stopId: number;
  active: boolean;
  runnerRef: { current: TaskRunner | null };
  onRunning: (running: boolean) => void;
  onText: (text: string) => void;
  /** The command has been entered. The preview can start waiting for the port. */
  onCommand?: () => void;
  /** The shell returned to the prompt with a non-zero status, or setup threw. */
  onProblem?: (message: string) => void;
}

/**
 * One VS Code-style task terminal. It types the real guest command at a
 * shell prompt and streams that process's output. Stop sends Ctrl+C.
 */
export default function TaskTerminal({ session, runId, stopId, active, runnerRef, onRunning, onText, onCommand, onProblem }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const ptyRef = useRef<Pty | null>(null);
  const onRunningRef = useRef(onRunning);
  const onTextRef = useRef(onText);
  const onCommandRef = useRef(onCommand);
  const onProblemRef = useRef(onProblem);
  const generation = useRef(0);
  onRunningRef.current = onRunning;
  onTextRef.current = onText;
  onCommandRef.current = onCommand;
  onProblemRef.current = onProblem;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const term = new Terminal({
      cursorBlink: true,
      fontSize: 13,
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
      theme: { background: "#1e1e1e", foreground: "#cccccc", cursor: "#cccccc" },
      screenReaderMode: true,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    fit.fit();
    termRef.current = term;
    fitRef.current = fit;
    term.writeln("Task terminal. Run starts the dev server here.");
    const observer = new ResizeObserver(() => {
      if (host.clientWidth === 0 || host.clientHeight === 0) return;
      fit.fit();
      const pty = ptyRef.current;
      if (pty && term.cols > 0 && term.rows > 0) pty.resize(term.cols, term.rows);
    });
    observer.observe(host);
    return () => {
      observer.disconnect();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!active) return;
    const host = hostRef.current;
    if (!host || host.clientWidth === 0) return;
    fitRef.current?.fit();
    termRef.current?.focus();
  }, [active, runId]);

  useEffect(() => {
    if (!runId) return;
    const term = termRef.current;
    const runner = runnerRef.current;
    if (!term || !runner) return;
    let cancelled = false;
    let pty: Pty | undefined;
    let sentCommand = false;
    let lengthAtEnter = 0;
    let exitReported = false;
    let buffer = "";
    const gen = ++generation.current;

    const writeNote = (line: string) => {
      const text = line.endsWith("\n") ? line : `${line}\n`;
      term.write(text.replace(/\n/g, "\r\n"));
      onTextRef.current(text);
    };

    const pump = (spawned: Pty) => {
      const decoder = new TextDecoder();
      spawned.output
        .pipeTo(
          new WritableStream({
            write: (chunk) => {
              const text = decoder.decode(chunk, { stream: true });
              term.write(chunk);
              onTextRef.current(text);
              buffer += text;
              if (buffer.length > 16000) buffer = buffer.slice(-8000);
              // The command finished only when the shell draws a new prompt
              // after the enter. Matching the prompt string anywhere also
              // matches the PS1 assignment and the preview URL.
              if (generation.current !== gen || !sentCommand || buffer.length <= lengthAtEnter) return;
              if (!buffer.endsWith(PROMPT)) return;
              onRunningRef.current(false);
              if (exitReported) return;
              const status = buffer.match(/\[taboot\] exited (\d+)/);
              if (!status) return;
              exitReported = true;
              const code = Number(status[1]);
              if (code === 0 || code === 130 || code === 143) return;
              onProblemRef.current?.(`The command exited with status ${code}.`);
            },
          }),
        )
        .catch(() => undefined);
    };

    void (async () => {
      onRunningRef.current(true);
      term.writeln("");
      term.writeln("\x1b[90m— new task —\x1b[0m");
      let command = "";
      try {
        command = await runner(writeNote);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        writeNote(message);
        onProblemRef.current?.(message);
        onRunningRef.current(false);
        return;
      }
      if (cancelled) return;
      try {
        pty = await session.spawnShell(Math.max(term.cols, 40), Math.max(term.rows, 10));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        writeNote(message);
        onProblemRef.current?.(message);
        onRunningRef.current(false);
        return;
      }
      if (cancelled) {
        await pty.close().catch(() => undefined);
        return;
      }
      ptyRef.current = pty;
      pump(pty);
      const started = Date.now();
      while (!cancelled && Date.now() - started < 8000 && !/[#$⇒>]\s?$/.test(buffer.slice(-8))) {
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      if (cancelled || !pty) return;
      await pty.write(`PS1='${PROMPT}'\r`);
      const marked = Date.now();
      while (!cancelled && Date.now() - marked < 4000 && !buffer.endsWith(PROMPT)) {
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      if (cancelled || !pty) return;
      const typed = `${command}; __t=$?; [ "$__t" -eq 0 ] || printf '\\n[taboot] exited %s\\n' "$__t"`;
      const step = typed.length > 160 ? 12 : 4;
      const delay = typed.length > 160 ? 8 : 16;
      for (let i = 0; i < typed.length; i += step) {
        if (cancelled) return;
        await pty.write(typed.slice(i, i + step));
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
      lengthAtEnter = buffer.length;
      sentCommand = true;
      await pty.write("\r");
      onCommandRef.current?.();
    })().catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      writeNote(message);
      onProblemRef.current?.(message);
      onRunningRef.current(false);
    });

    return () => {
      cancelled = true;
      const current = ptyRef.current;
      ptyRef.current = null;
      void current?.close().catch(() => undefined);
    };
  }, [runId, runnerRef, session]);

  const seenStop = useRef(0);
  useEffect(() => {
    if (!stopId || stopId === seenStop.current) return;
    const previous = seenStop.current;
    seenStop.current = stopId;
    const pty = ptyRef.current;
    // Applying a template stops the previous task before this terminal
    // exists. That stop id is already set on mount and is not a Ctrl+C
    // for the command we are about to type.
    if (previous === 0 && !pty) return;
    const gen = generation.current;
    if (!pty) {
      onRunningRef.current(false);
      return;
    }
    void pty.write("\x03").catch(() => undefined);
    const timer = window.setTimeout(() => {
      if (generation.current === gen) onRunningRef.current(false);
    }, 600);
    return () => window.clearTimeout(timer);
  }, [stopId]);

  return <div className="terminal-host terminal-task" ref={hostRef} />;
}
