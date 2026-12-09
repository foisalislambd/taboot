/** Human copy for a failure: what happened, and what to do next. */

export interface DescribedProblem {
  title: string;
  detail: string;
  hint: string;
  /** A Retry / Run again action is useful. Import-too-large is not one of those. */
  retry: boolean;
}

export interface ProblemEvent {
  source: string;
  message: string;
}

interface ProblemWindow {
  __tabootProblemQueue?: ProblemEvent[];
}

export function describeProblem(source: string, error: unknown): DescribedProblem {
  const raw = (error instanceof Error ? error.message : String(error ?? "")).trim() || "Something failed.";
  const text = raw.toLowerCase();
  const problem = (title: string, hint: string, retry = true, detail = raw): DescribedProblem => ({
    title,
    detail,
    hint,
    retry,
  });

  if (/sharedarraybuffer|cross-origin isolated|not isolated/.test(text)) {
    return problem(
      "This browser cannot start the Linux guest",
      "Reload the page so the service worker can turn on cross-origin isolation. If it still fails, use a current Chrome, Edge, or Firefox and allow service workers. In-app browsers and some private modes block this.",
    );
  }
  if (/out of memory|allocation failed|cannot allocate/.test(text)) {
    return problem(
      "The guest ran out of memory",
      "Close other tabs, or open Settings and choose a larger guest memory, then try again. Next.js and Vite need the automatic size, not 512 MB.",
    );
  }
  if (source === "service-worker" || /service worker/.test(text)) {
    return problem(
      "The page service worker did not start",
      "Reload the tab. Previews and cross-origin isolation need that worker. Allow service workers for this site if the browser blocked them.",
    );
  }
  if (/could not load the alpine|could not load the debian|access-control-allow-origin|does not support range/.test(text)) {
    return problem(
      "The guest image could not be downloaded",
      "Check the network connection and press Try again. The Alpine image is loaded from this site. A missing distros/alpine.erofs file or a blocked CDN causes this.",
    );
  }
  if (text === "failed to fetch" || text.startsWith("failed to fetch")) {
    return problem(
      "A network request was blocked",
      "Check the connection and try again. Browsers also show this when a response has no Access-Control-Allow-Origin header.",
    );
  }
  if (/could not download|could not install|could not unpack|could not link node_modules|mounted pack is not visible/.test(text)) {
    return problem(
      "A language runtime could not be installed",
      "Check the network connection and press Run again. Interpreters and framework packs are downloaded from this site. The guest has no npm and no network of its own.",
    );
  }
  if (/rate limit/.test(text)) {
    return problem(
      "GitHub rate limit reached",
      "Wait about an hour, or import again with a personal access token. The token stays in this tab and is sent only to api.github.com. Unauthenticated requests are about 60 an hour.",
    );
  }
  if (source === "github" && /could not find|no files matched/.test(text)) {
    return problem(
      "GitHub could not find that repository",
      "Check the owner, repository, and branch. Private repositories need a token that can read contents.",
    );
  }
  if (source === "github" && /rejected that token|refused the request|private repo/.test(text)) {
    return problem(
      "GitHub refused the import",
      "For a private repository, paste a token that can read contents. For a public one, check the URL and try again.",
    );
  }
  if (source === "github" && /use a github url/.test(text)) {
    return problem(
      "That is not a GitHub URL",
      "Paste a link like https://github.com/owner/repo, or owner/repo.",
      true,
    );
  }
  if (/not a zip|unsupported zip|cannot unzip|no project files|no files were imported/.test(text)) {
    return problem(
      "That import could not be read",
      "Use a .zip of the project (stored or deflated), or drop the folder itself onto the window. Empty archives and most binary files are skipped.",
    );
  }
  if (/larger than|more than \d+ files|stopped at|limited to|too large/.test(text)) {
    return problem(
      "That import is too large",
      "Import a subdirectory instead. The limit is 400 files, 512 KB each, about 4 MB total. node_modules is never imported.",
      false,
    );
  }
  if (/did not answer on port|preview timed out|guest preview/.test(text) || (source === "preview" && /\b502\b/.test(text))) {
    return problem(
      "The preview never came up",
      "Read the terminal for the server's own error, then press Run again. A 502 means the guest closed the connection before a page was ready.",
    );
  }
  if (/exited with status/.test(text)) {
    return problem(
      "The command failed",
      "Read the terminal output above the exit line, fix the program, and press Run again.",
    );
  }
  if (/don't know how to run/.test(text)) {
    return problem(
      "There is nothing to run",
      "Open a source file Taboot knows (Python, JavaScript, Go, and the other templates), or pick a template from the welcome screen.",
      false,
    );
  }
  if (source === "boot") {
    return problem(
      "The Linux guest did not start",
      "Press Try again. If it keeps failing, reload the tab. The detail below is the original error.",
    );
  }
  if (source === "preview") {
    return problem("The preview failed", "Press Run again. If the terminal shows a crash, fix that first.");
  }
  return problem(
    "Something went wrong",
    "Try the action again. If it keeps happening, reload the tab. The detail below is the original error.",
  );
}

/** Queue a problem that may happen before React is listening (service worker, early rejection). */
export function reportGlobalProblem(source: string, message: string): void {
  if (typeof window === "undefined") return;
  const detail: ProblemEvent = { source, message };
  const host = window as Window & ProblemWindow;
  (host.__tabootProblemQueue ??= []).push(detail);
  window.dispatchEvent(new CustomEvent("taboot-problem", { detail }));
}

export function drainGlobalProblems(): ProblemEvent[] {
  if (typeof window === "undefined") return [];
  const host = window as Window & ProblemWindow;
  const queued = host.__tabootProblemQueue ?? [];
  host.__tabootProblemQueue = [];
  return queued;
}
