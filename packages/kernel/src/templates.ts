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

export interface ProjectTemplate {
  id: string;
  name: string;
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
}

export const TEMPLATES: readonly ProjectTemplate[] = [
  {
    id: "python",
    name: "Python",
    description: "A Python starter that prints, loops and defines a function. Run it with the Run button (a fresh Alpine guest may first need Python installed — see its README).",
    mainFile: "main.py",
    server: null,
    files: {
      "main.py": `# Welcome to Taboot!
# This program runs on a real Linux kernel, inside your browser tab.
# Edit it, then press Run.


def greet(name: str) -> str:
    return f"Hello, {name}! You are running Python on Linux in a browser tab."


def main() -> None:
    print(greet("Taboot"))
    print()
    print("Counting with a loop:")
    for i in range(1, 6):
        print(f"  {i} -> {i * i}")
    print()
    print("Edit this program, or let your own AI change it — Taboot ships agent tools, not a built-in AI.")


if __name__ == "__main__":
    main()
`,
      "README.md": `# Python starter

Press **Run** to execute \`main.py\` with \`python3\`.

Python comes from the guest's package manager. On Alpine, the first run
may need \`sudo apk add python3\` in the terminal — Taboot's terminal is
a real shell, so you can install anything your project needs.
`,
    },
  },
  {
    id: "node",
    name: "Node.js",
    description: "A tiny zero-dependency web server. Run it, or press Preview to serve it from inside the guest.",
    mainFile: "index.js",
    server: { command: "node index.js", port: 8000 },
    files: {
      "index.js": `// A tiny web server with zero dependencies.
// Run it with the Run button, or open the Preview tab:
// Taboot serves this page straight from the guest's loopback.

const http = require("node:http");

const port = process.env.PORT || 8000;

const server = http.createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(\`<!doctype html>
<html>
  <head><title>Taboot Node server</title></head>
  <body style="font-family: system-ui; background: #0b1020; color: #e6e9f5; padding: 2rem">
    <h1>Hello from inside the guest</h1>
    <p>This page was served by Node.js running on a Linux kernel
       compiled to WebAssembly, in this very browser tab.</p>
    <p>Request path: \${req.url}</p>
  </body>
</html>\`);
});

server.listen(port, () => {
  console.log(\`Listening on http://localhost:\${port}\`);
});
`,
      "package.json": `{
  "name": "taboot-node-starter",
  "private": true,
  "version": "0.1.0",
  "type": "commonjs",
  "scripts": {
    "start": "node index.js"
  }
}
`,
      "README.md": `# Node.js starter

- **Run** executes \`index.js\` (it starts the server; press Stop to end it).
- **Preview** serves the running server from the guest and shows it in the
  preview pane.

Node is provided by the guest image's \`node\` shim, which downloads the
current LTS on first use (needs network), or by \`sudo apk add nodejs\`
on Alpine / \`sudo apt install nodejs\` on Debian.
`,
    },
  },
  {
    id: "static",
    name: "Static Web",
    description: "Plain HTML, CSS and JavaScript. The preview pane renders it instantly from your files.",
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
