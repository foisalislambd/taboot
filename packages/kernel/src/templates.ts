/**
 * One-click starter projects. Pure data: the same templates drive the web
 * UI and the tests, so what a template promises is what it contains.
 */

export interface TemplateServer {
  /** Shell command (run with `sh -lc` in the guest, cwd = the server root). */
  command: string;
  /** TCP port the server listens on inside the guest. */
  port: number;
}

/**
 * A small static aarch64 binary the page fetches from its own origin
 * (not the guest network) and places on PATH before Run. Used for
 * languages the Alpine image does not already contain.
 */
export interface TemplateRuntime {
  /** Executable name, installed at `/tmp/taboot-bin/<bin>`. */
  bin: string;
  /** File name under the site's `runtimes/` directory. */
  asset: string;
  /** Short name shown while the binary is fetched. */
  label: string;
}

export interface ProjectTemplate {
  id: string;
  name: string;
  /** Two or three letters for the sample picker. */
  mark: string;
  description: string;
  /** Project files, keyed by path relative to the project root (`/work`). */
  files: Readonly<Record<string, string>>;
  /** The file opened (and run) by default. */
  mainFile: string;
  /**
   * How to serve this project for the preview pane, or null when the
   * project has no server (the web app then offers the static preview for
   * HTML projects, generated from the files themselves).
   */
  server: TemplateServer | null;
  /**
   * Shell command for Run. `{file}` is replaced with the quoted guest
   * path of {@link mainFile}. When omitted, Run uses the language's
   * default plan.
   */
  run?: string;
  /** Installed into the guest on first Run when the image lacks it. */
  runtime?: TemplateRuntime;
}

export const TEMPLATES: readonly ProjectTemplate[] = [
  {
    id: "python",
    name: "Python",
    mark: "Py",
    description:
      "Sieve of Eratosthenes. Run uses the bundled MicroPython (no network). A Wisp proxy can still apk add CPython later.",
    mainFile: "main.py",
    server: null,
    runtime: { bin: "python3", asset: "python3", label: "MicroPython" },
    files: {
      "main.py": `# Sieve of Eratosthenes on the guest.
# This build of MicroPython has no floating point, so the
# square-root bound is an integer loop.


def isqrt(n):
    x = 0
    while (x + 1) * (x + 1) <= n:
        x += 1
    return x


def primes(limit):
    sieve = [True] * (limit + 1)
    sieve[0] = sieve[1] = False
    for n in range(2, isqrt(limit) + 1):
        if sieve[n]:
            step = n
            m = n * n
            while m <= limit:
                sieve[m] = False
                m += step
    return [n for n in range(limit + 1) if sieve[n]]


def main():
    found = primes(50)
    print("python-ok")
    print(" ".join(str(n) for n in found))
    print("count", len(found))


main()
`,
      "README.md": `# Python sample

Press **Run**. The first run fetches a small MicroPython binary from
this site (about 200 KB) and executes \`main.py\` inside the guest.

It is MicroPython, not CPython: no floating point in this build.
With a Wisp proxy configured, the terminal can still
\`sudo apk add python3\` for CPython.
`,
    },
  },
  {
    id: "javascript",
    name: "JavaScript",
    mark: "JS",
    description: "The same sieve in JavaScript, run by QuickJS inside the guest. Not Node — Node's musl build is too large to ship here.",
    mainFile: "main.js",
    server: null,
    runtime: { bin: "qjs", asset: "qjs", label: "QuickJS" },
    run: "qjs {file}",
    files: {
      "main.js": `// Sieve of Eratosthenes, run by QuickJS in the guest.

function primes(limit) {
  const sieve = [];
  for (let i = 0; i <= limit; i++) sieve.push(true);
  sieve[0] = false;
  sieve[1] = false;
  for (let n = 2; n * n <= limit; n++) {
    if (!sieve[n]) continue;
    for (let m = n * n; m <= limit; m += n) sieve[m] = false;
  }
  const found = [];
  for (let n = 2; n <= limit; n++) if (sieve[n]) found.push(n);
  return found;
}

const found = primes(50);
console.log("js-ok");
console.log(found.join(" "));
console.log("count", found.length);
`,
      "README.md": `# JavaScript sample

Press **Run**. QuickJS (a small JavaScript engine) executes
\`main.js\` inside the guest. This is not Node.js: there is no
\`require\`, npm, or HTTP server. Node's aarch64 musl build is about
60 MB and its download server does not allow the page to fetch it.
`,
    },
  },
  {
    id: "lua",
    name: "Lua",
    mark: "Lua",
    description: "Sieve of Eratosthenes in Lua 5.4, bundled as a static binary.",
    mainFile: "main.lua",
    server: null,
    runtime: { bin: "lua", asset: "lua", label: "Lua" },
    files: {
      "main.lua": `-- Sieve of Eratosthenes in Lua, inside the guest.

local function primes(limit)
  local sieve = {}
  for i = 0, limit do sieve[i] = true end
  sieve[0], sieve[1] = false, false
  for n = 2, limit do
    if n * n > limit then break end
    if sieve[n] then
      for m = n * n, limit, n do sieve[m] = false end
    end
  end
  local found = {}
  for n = 2, limit do
    if sieve[n] then found[#found + 1] = tostring(n) end
  end
  return found
end

local found = primes(50)
print("lua-ok")
print(table.concat(found, " "))
print("count " .. #found)
`,
      "README.md": `# Lua sample

Press **Run**. The first run fetches Lua 5.4 (about 300 KB) from
this site and runs \`main.lua\` in the guest.
`,
    },
  },
  {
    id: "shell",
    name: "Shell",
    mark: "Sh",
    description: "Trial-division primes in the guest's own shell. Nothing to install — this is BusyBox ash.",
    mainFile: "primes.sh",
    server: null,
    files: {
      "primes.sh": `#!/bin/sh
# Sum of squares, then primes by trial division.
# BusyBox ash, already in the Alpine image.

sum=0
n=1
while [ "$n" -le 20 ]; do
  sum=$((sum + n * n))
  n=$((n + 1))
done
echo shell-ok
echo "sum-of-squares $sum"

p=2
while [ "$p" -le 30 ]; do
  d=2
  prime=1
  while [ $((d * d)) -le "$p" ]; do
    if [ $((p % d)) -eq 0 ]; then
      prime=0
      break
    fi
    d=$((d + 1))
  done
  if [ "$prime" -eq 1 ]; then
    printf "%s " "$p"
  fi
  p=$((p + 1))
done
echo
`,
      "README.md": `# Shell sample

Press **Run**. \`primes.sh\` runs under the guest's BusyBox ash.
No download: the shell is part of the Alpine image.
`,
    },
  },
  {
    id: "awk",
    name: "Awk",
    mark: "Awk",
    description: "A word-frequency count in BusyBox awk. Already in the image.",
    mainFile: "freq.awk",
    server: null,
    files: {
      "freq.awk": `# Word counts over a fixed sentence. BusyBox awk.

BEGIN {
  text = "the rain in spain falls mainly on the plain"
  n = split(text, words, " ")
  for (i = 1; i <= n; i++) count[words[i]]++
  print "awk-ok"
  print "words", n
  print "the", count["the"]
  print "rain", count["rain"]
}
`,
      "README.md": `# Awk sample

Press **Run**. BusyBox awk is already in the guest, so this
sample starts immediately.
`,
    },
  },
  {
    id: "static",
    name: "Static Web",
    mark: "Web",
    description: "Plain HTML, CSS and JavaScript. The preview pane renders it instantly from your files. Nothing to run in the guest.",
    mainFile: "index.html",
    server: null,
    files: {
      "index.html": `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>My Taboot site</title>
    <link rel="stylesheet" href="style.css" />
  </head>
  <body>
    <main>
      <h1>Hello from Taboot</h1>
      <p id="message">This page lives in a Linux guest inside your browser tab.</p>
      <button id="counter" type="button">Clicked 0 times</button>
    </main>
    <script src="main.js"></script>
  </body>
</html>
`,
      "style.css": `body {
  font-family: system-ui, sans-serif;
  background: #0b1020;
  color: #e6e9f5;
  display: grid;
  place-items: center;
  min-height: 100vh;
  margin: 0;
}

main {
  text-align: center;
  max-width: 34rem;
  padding: 2rem;
}

button {
  background: #5b8cff;
  color: white;
  border: 0;
  border-radius: 0.5rem;
  padding: 0.6rem 1.2rem;
  font-size: 1rem;
  cursor: pointer;
}
`,
      "main.js": `let count = 0;
const button = document.getElementById("counter");
button.addEventListener("click", () => {
  count += 1;
  button.textContent = "Clicked " + count + " times";
});
`,
      "README.md": `# Static web starter

Edit \`index.html\`, \`style.css\` and \`main.js\`, then open the
**Preview** tab. For static projects Taboot renders the preview directly
from your files (local CSS/JS are inlined), so it works with no server
and no network.
`,
    },
  },
];

/** Look up a template by id. */
export function templateById(id: string): ProjectTemplate | undefined {
  return TEMPLATES.find((t) => t.id === id);
}
