/**
 * Language detection and run plans — pure functions, no SDK calls.
 *
 * A {@link RunPlan} is either a direct program invocation (`exec`) or a
 * shell command line (`shell`), used for languages that need a
 * compile-then-run sequence (C, Rust).
 */

export type LanguageId =
  | "python"
  | "node"
  | "typescript"
  | "shell"
  | "c"
  | "go"
  | "rust"
  | "ruby"
  | "php"
  | "lua"
  | "awk"
  | "makefile"
  | "dockerfile"
  | "static"
  | "unknown";

export interface LanguageInfo {
  id: LanguageId;
  /** Human-readable name shown in the UI. */
  label: string;
  /** Monaco editor language id. */
  monacoLanguage: string;
}

const BY_EXTENSION: Readonly<Record<string, LanguageInfo>> = {
  py: { id: "python", label: "Python", monacoLanguage: "python" },
  js: { id: "node", label: "JavaScript", monacoLanguage: "javascript" },
  mjs: { id: "node", label: "JavaScript", monacoLanguage: "javascript" },
  cjs: { id: "node", label: "JavaScript", monacoLanguage: "javascript" },
  ts: { id: "typescript", label: "TypeScript", monacoLanguage: "typescript" },
  mts: { id: "typescript", label: "TypeScript", monacoLanguage: "typescript" },
  cts: { id: "typescript", label: "TypeScript", monacoLanguage: "typescript" },
  sh: { id: "shell", label: "Shell", monacoLanguage: "shell" },
  bash: { id: "shell", label: "Shell", monacoLanguage: "shell" },
  c: { id: "c", label: "C", monacoLanguage: "c" },
  h: { id: "c", label: "C", monacoLanguage: "c" },
  go: { id: "go", label: "Go", monacoLanguage: "go" },
  rs: { id: "rust", label: "Rust", monacoLanguage: "rust" },
  rb: { id: "ruby", label: "Ruby", monacoLanguage: "ruby" },
  php: { id: "php", label: "PHP", monacoLanguage: "php" },
  lua: { id: "lua", label: "Lua", monacoLanguage: "lua" },
  awk: { id: "awk", label: "Awk", monacoLanguage: "plaintext" },
  html: { id: "static", label: "HTML", monacoLanguage: "html" },
  htm: { id: "static", label: "HTML", monacoLanguage: "html" },
  css: { id: "static", label: "CSS", monacoLanguage: "css" },
  json: { id: "static", label: "JSON", monacoLanguage: "json" },
  md: { id: "static", label: "Markdown", monacoLanguage: "markdown" },
};

const UNKNOWN: LanguageInfo = { id: "unknown", label: "Text", monacoLanguage: "plaintext" };

/** The file extension (lower case, no dot) of a path, or "" when it has none. */
export function fileExtension(path: string): string {
  const base = path.split("/").pop() ?? path;
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return "";
  return base.slice(dot + 1).toLowerCase();
}

/** Detect the language of a project file from its name. */
export function detectLanguage(path: string): LanguageInfo {
  const base = (path.split("/").pop() ?? path).toLowerCase();
  if (base === "makefile") {
    return { id: "makefile", label: "Makefile", monacoLanguage: "makefile" };
  }
  if (base === "dockerfile" || base.startsWith("dockerfile.")) {
    return { id: "dockerfile", label: "Dockerfile", monacoLanguage: "dockerfile" };
  }
  return BY_EXTENSION[fileExtension(base)] ?? UNKNOWN;
}

export type RunPlan =
  | { kind: "exec"; file: string; args: string[]; label: string }
  | { kind: "shell"; command: string; label: string };

export function shellQuote(arg: string): string {
  return "'" + arg.replace(/'/g, "'\\''") + "'";
}

/** A shell run plan whose label is the command itself. */
export function shellPlan(command: string): RunPlan {
  return { kind: "shell", command, label: command };
}

/**
 * Run `plan` with `binDir` first on PATH. Exec plans become a shell
 * command so the extra directory is visible to the lookup. `$PATH` is
 * left for the shell to expand; `binDir` is a fixed guest path.
 */
export function withPathPrefix(plan: RunPlan, binDir: string): RunPlan {
  const prefix = `PATH="${binDir}:$PATH" `;
  if (plan.kind === "shell") {
    return { kind: "shell", command: prefix + plan.command, label: plan.label };
  }
  const args = plan.args.map(shellQuote).join(" ");
  const command = `${prefix}${plan.file}${args ? ` ${args}` : ""}`;
  return { kind: "shell", command, label: plan.label };
}

let runCounter = 0;

/**
 * A run plan from a script's shebang line (`#!/usr/bin/env python3`),
 * or null when the first line is not a shebang for a known interpreter.
 * Lets extensionless executable scripts run with the right interpreter,
 * and honours `#!/bin/bash` instead of forcing everything through `sh`.
 */
export function planForShebang(firstLine: string, guestPath: string): RunPlan | null {
  const line = firstLine.trim();
  if (!line.startsWith("#!")) return null;
  const tokens = line.slice(2).trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return null;
  let interp = (tokens[0] ?? "").split("/").pop() ?? "";
  if (interp === "env") {
    // `#!/usr/bin/env python3` (possibly `env -S python3 -u`, or
    // `env FOO=bar python3`): the interpreter is the first token that
    // is neither an env option nor a VAR=value assignment.
    const rest = tokens
      .slice(1)
      .filter((t) => !t.startsWith("-") && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(t));
    interp = (rest[0] ?? "").split("/").pop() ?? "";
  }
  switch (interp) {
    case "python":
    case "python3":
      return { kind: "exec", file: "python3", args: [guestPath], label: `python3 ${guestPath}` };
    case "node":
    case "nodejs":
      return { kind: "exec", file: "node", args: [guestPath], label: `node ${guestPath}` };
    case "bash":
      return { kind: "exec", file: "bash", args: [guestPath], label: `bash ${guestPath}` };
    case "sh":
      return { kind: "exec", file: "sh", args: [guestPath], label: `sh ${guestPath}` };
    case "ruby":
      return { kind: "exec", file: "ruby", args: [guestPath], label: `ruby ${guestPath}` };
    case "php":
      return { kind: "exec", file: "php", args: [guestPath], label: `php ${guestPath}` };
    default:
      return null;
  }
}

/**
 * How to run `guestPath` (an absolute path inside the guest, e.g.
 * `/work/main.py`). Returns null for files that are not runnable
 * (markup, styles, data, unknown types).
 *
 * Notes on runtimes: the guest images carry `node`/`npm`/`uv` shims that
 * download the real tool on first use (needs network). `python3`, `go`,
 * `rustc`, `ruby` and `php` come from the distro's package manager
 * (`apk add python3` on Alpine, `apt install` on Debian).
 */
export function runPlanFor(guestPath: string): RunPlan | null {
  const info = detectLanguage(guestPath);
  // A C header is not a program: compiling it alone yields a precompiled
  // header, and "running" that fails. Headers stay editable, not runnable.
  if (fileExtension(guestPath) === "h") return null;
  switch (info.id) {
    case "python":
      return { kind: "exec", file: "python3", args: [guestPath], label: `python3 ${guestPath}` };
    case "node":
      return { kind: "exec", file: "node", args: [guestPath], label: `node ${guestPath}` };
    case "typescript":
      // Node 22 strips types when asked. The flag is accepted by newer
      // Node releases too, so one plan covers the bundled binary.
      return {
        kind: "exec",
        file: "node",
        args: ["--experimental-strip-types", guestPath],
        label: `node ${guestPath}`,
      };
    case "shell":
      return { kind: "exec", file: "sh", args: [guestPath], label: `sh ${guestPath}` };
    case "go":
      return { kind: "exec", file: "go", args: ["run", guestPath], label: `go run ${guestPath}` };
    case "ruby":
      return { kind: "exec", file: "ruby", args: [guestPath], label: `ruby ${guestPath}` };
    case "php":
      return { kind: "exec", file: "php", args: [guestPath], label: `php ${guestPath}` };
    case "lua":
      return { kind: "exec", file: "lua", args: [guestPath], label: `lua ${guestPath}` };
    case "awk":
      return { kind: "exec", file: "awk", args: ["-f", guestPath], label: `awk -f ${guestPath}` };
    case "c": {
      // Unique output per run: two concurrent runs in one guest must not
      // overwrite each other's binary.
      const out = `/tmp/taboot-run-c-${++runCounter}`;
      const command = `cc ${shellQuote(guestPath)} -o ${out} && ${out}`;
      return { kind: "shell", command, label: command };
    }
    case "rust": {
      const out = `/tmp/taboot-run-rs-${++runCounter}`;
      const command = `rustc ${shellQuote(guestPath)} -o ${out} && ${out}`;
      return { kind: "shell", command, label: command };
    }
    default:
      return null;
  }
}

/** True when the file can be executed with the Run button. */
export function isRunnable(path: string): boolean {
  return runPlanFor(path) !== null;
}
