import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { zipStore } from "../apps/web/src/lib/zip";

const artifacts = process.env.TABOOT_ARTIFACTS ?? path.join("e2e", "artifacts");

async function shot(page: Page, name: string): Promise<void> {
  await mkdir(artifacts, { recursive: true });
  await page.screenshot({ path: path.join(artifacts, name), fullPage: false });
}

async function terminalText(page: Page): Promise<string> {
  return page.locator(".terminal-host:not(.terminal-task) .xterm-accessibility-tree").innerText();
}

function explorerFile(page: Page, name: string) {
  return page.getByRole("complementary", { name: "Explorer" }).getByRole("button", { name, exact: true });
}

test("guest boots, the shell runs, and project edits survive a reload", async ({ page }) => {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const missing: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.stack || String(error)));
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(`${msg.text()} @ ${msg.location().url}`);
  });
  page.on("response", (response) => {
    if (response.status() === 404) missing.push(response.url());
  });

  // 512 MiB is one of the sizes the settings UI offers. Automatic is
  // the SDK default (2048, with fallback); pinning keeps the smoke
  // inside a CI runner. Persistent disk stays on — that is the default.
  await page.addInitScript(() => {
    localStorage.setItem(
      "taboot.settings.v1",
      JSON.stringify({
        memoryMiB: 512,
        distro: "alpine",
        networkOn: false,
        wispUrl: "",
        persistentDisk: true,
      }),
    );
  });

  const distroTurns: { url: string; status: number }[] = [];
  page.on("response", (response) => {
    if (response.url().includes(".erofs")) distroTurns.push({ url: response.url(), status: response.status() });
  });

  const root = await page.request.get("/");
  expect(root.headers()["cross-origin-opener-policy"]).toBe("same-origin");
  expect(root.headers()["cross-origin-embedder-policy"]).toBe("require-corp");

  const turned = await page.request.get("/distros/alpine.erofs?kwb=1", {
    headers: { Range: "bytes=0-0" },
  });
  expect(turned.status(), "CLI must serve cacheTurns ?kwb= URLs as the distro image").toBe(206);

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Start something" })).toBeVisible();
  await expect(page.getByRole("status")).toContainText(/Booting Linux/);
  await shot(page, "01-booting.png");

  const pythonCard = page.getByRole("button", { name: /MicroPython/ });
  await expect(pythonCard).toBeEnabled({ timeout: 150_000 });
  await pythonCard.click();
  await expect(page.locator(".status-dot")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("alpine guest")).toBeVisible();
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  await shot(page, "02-booted.png");

  await page.getByRole("tab", { name: "shell" }).click();
  const term = page.locator(".terminal-host:not(.terminal-task)");
  await expect.poll(async () => terminalText(page), { timeout: 30_000 }).toMatch(/\/work/);
  await term.click();
  await page.keyboard.type("echo $((40+2))");
  await page.keyboard.press("Enter");
  await expect.poll(async () => terminalText(page), { timeout: 30_000 }).toMatch(/\b42\b/);

  await page.keyboard.type("uname -s");
  await page.keyboard.press("Enter");
  await expect.poll(async () => terminalText(page), { timeout: 20_000 }).toContain("Linux");

  await page.keyboard.type('echo "cwd=$(pwd)"');
  await page.keyboard.press("Enter");
  await expect.poll(async () => terminalText(page), { timeout: 20_000 }).toContain("cwd=/work");
  await shot(page, "03-terminal.png");

  const editor = page.locator(".monaco-editor");
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("\n# browser-edit-marker\n");
  await expect(page.locator(".view-lines")).toContainText("browser-edit-marker");

  const stored = await page.evaluate(() => localStorage.getItem("taboot.project.v1"));
  expect(stored).toContain("browser-edit-marker");
  await shot(page, "04-edited.png");

  // The live mount should see the edit, not only localStorage.
  await term.click();
  await page.keyboard.type("grep browser-edit-marker /work/main.py");
  await page.keyboard.press("Enter");
  await expect.poll(async () => terminalText(page), { timeout: 20_000 }).toContain("# browser-edit-marker");

  page.once("dialog", (dialog) => dialog.accept("notes.txt"));
  await page.getByRole("button", { name: "New file" }).click();
  await expect(explorerFile(page, "notes.txt")).toBeVisible();
  await editor.click();
  await page.keyboard.type("saved across reload\n");
  expect(await page.evaluate(() => localStorage.getItem("taboot.project.v1"))).toContain("notes.txt");

  await page.reload();
  await expect(page.locator(".status-dot")).toBeVisible({ timeout: 150_000 });
  const restored = await page.evaluate(() => localStorage.getItem("taboot.project.v1"));
  expect(restored).toContain("browser-edit-marker");
  expect(restored).toContain("notes.txt");
  expect(restored).toContain("saved across reload");
  await expect(explorerFile(page, "notes.txt")).toBeVisible();
  await expect(page.getByRole("tab", { name: /notes\.txt/ })).toBeVisible();
  // Monaco only mounts the visible lines, so jump to the edit before
  // reading the view.
  await explorerFile(page, "main.py").click();
  await page.locator(".monaco-editor").click();
  await page.keyboard.press("Control+End");
  await expect(page.locator(".view-lines")).toContainText("browser-edit-marker");
  await explorerFile(page, "notes.txt").click();
  await expect(page.locator(".view-lines")).toContainText("saved across reload");
  await shot(page, "05-reloaded.png");

  const failedTurns = distroTurns.filter((hit) => hit.url.includes("kwb=") && hit.status >= 400);
  expect(failedTurns, `cacheTurns distro reads failed:\n${JSON.stringify(failedTurns)}`).toEqual([]);

  expect(pageErrors, `page errors:\n${pageErrors.join("\n")}`).toEqual([]);
  const unexpected = consoleErrors.filter(
    (line) => !/favicon\.ico|Download the React DevTools/.test(line),
  );
  expect(unexpected, `console errors:\n${unexpected.join("\n")}\n404s:\n${missing.join("\n")}`).toEqual([]);
  expect(missing, `404s:\n${missing.join("\n")}`).toEqual([]);
});

test("each sample loads and the runnable ones print their marker", async ({ page }) => {
  test.setTimeout(300_000);
  await page.addInitScript(() => {
    localStorage.setItem(
      "taboot.settings.v1",
      JSON.stringify({
        memoryMiB: 512,
        distro: "alpine",
        networkOn: false,
        wispUrl: "",
        persistentDisk: true,
      }),
    );
  });
  page.on("dialog", (dialog) => dialog.accept());

  await page.goto("/");
  const pythonCard = page.getByRole("button", { name: /MicroPython/ });
  await expect(pythonCard).toBeEnabled({ timeout: 150_000 });
  await pythonCard.click();
  await expect(page.locator(".status-dot")).toBeVisible();

  const output = page.locator(".output-body");
  const run = page.getByRole("button", { name: /Run$/ });

  await expect(output).toContainText("python-ok", { timeout: 90_000 });
  await expect(output).toContainText("count 15");
  await shot(page, "06-python.png");

  const editor = page.locator(".monaco-editor");
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("\n# reset-me\n");
  await expect(page.locator(".view-lines")).toContainText("reset-me");
  await page.getByRole("button", { name: "Reset template" }).click();
  await expect(page.locator(".view-lines")).not.toContainText("reset-me");
  await expect(page.locator(".view-lines")).toContainText("python-ok");

  await page.getByRole("button", { name: "Templates", exact: true }).click();
  await page.getByRole("button", { name: /Lua 5\.4/ }).click();
  await expect(explorerFile(page, "main.lua")).toBeVisible();
  await expect(output).toContainText("lua-ok", { timeout: 90_000 });
  await shot(page, "07-lua.png");

  await page.getByRole("button", { name: "Templates", exact: true }).click();
  await page.getByRole("button", { name: /QuickJS/ }).click();
  await expect(explorerFile(page, "main.js")).toBeVisible();
  await expect(output).toContainText("js-ok", { timeout: 90_000 });
  await shot(page, "08-javascript.png");

  await page.getByRole("button", { name: "Templates", exact: true }).click();
  await page.getByRole("button", { name: /BusyBox ash/ }).click();
  await expect(explorerFile(page, "primes.sh")).toBeVisible();
  await expect(output).toContainText("shell-ok", { timeout: 30_000 });
  await expect(output).toContainText("sum-of-squares 2870");

  await page.getByRole("button", { name: "Templates", exact: true }).click();
  await page.getByRole("button", { name: /BusyBox awk/ }).click();
  await expect(explorerFile(page, "freq.awk")).toBeVisible();
  await expect(output).toContainText("awk-ok", { timeout: 30_000 });
  await expect(output).toContainText("the 2");
  await shot(page, "09-awk.png");

  await page.getByRole("button", { name: "Templates", exact: true }).click();
  await page.getByRole("button", { name: /Plain HTML/ }).click();
  await expect(explorerFile(page, "index.html")).toBeVisible();
  await expect(run).toBeDisabled();
  const preview = page.frameLocator('iframe[title="Project preview"]');
  await expect(preview.locator("body")).toContainText(/./, { timeout: 15_000 });
  await shot(page, "10-static.png");

  await page.getByRole("button", { name: "Import", exact: true }).click();
  await page.getByLabel("GitHub URL or owner/repo").fill("https://github.com/octocat/Hello-World");
  await page.getByRole("button", { name: "Import from GitHub" }).click();
  await expect(explorerFile(page, "README")).toBeVisible({ timeout: 60_000 });
  await shot(page, "15-github-import.png");

  const zipPath = path.join(artifacts, "sample-upload.zip");
  await mkdir(artifacts, { recursive: true });
  await writeFile(
    zipPath,
    zipStore([{ path: "hello.txt", data: new TextEncoder().encode("zip-import-ok\n") }]),
  );
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await page.locator("input[accept='.zip,application/zip']").setInputFiles(zipPath);
  await expect(explorerFile(page, "hello.txt")).toBeVisible({ timeout: 30_000 });
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export", exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.zip$/);
  await shot(page, "16-zip-import.png");
});

test("node, vite, and next run in the guest", async ({ page }) => {
  // Next's pack is ~300 MB uncompressed. BusyBox tar inside the guest
  // takes a few minutes, and the first page compile is a few minutes
  // more. Go is a separate test: it also unpacks a toolchain and
  // compiles, and doing that after Next used up this test's 12 minutes
  // while `go run` was still quiet.
  test.setTimeout(720_000);
  await page.addInitScript(() => {
    localStorage.setItem(
      "taboot.settings.v1",
      JSON.stringify({
        memoryMiB: 2048,
        distro: "alpine",
        networkOn: false,
        wispUrl: "",
        persistentDisk: true,
      }),
    );
  });
  page.on("dialog", (dialog) => dialog.accept());

  await page.goto("/");
  const nodeCard = page.getByRole("button", { name: /built-in http/ });
  await expect(nodeCard).toBeEnabled({ timeout: 150_000 });
  await nodeCard.click();
  await expect(page.locator(".status-dot")).toBeVisible();
  const preview = page.frameLocator('iframe[title="Project preview"]');
  await expect
    .poll(
      async () => {
        const marker = await preview.locator("#marker").textContent().catch(() => "");
        const note = await page.locator(".preview .pane-note").innerText().catch(() => "");
        return `${marker ?? ""}\n${note}`;
      },
      { timeout: 180_000 },
    )
    .toContain("node-ok");
  await shot(page, "11-node.png");

  async function runStarter(card: RegExp): Promise<void> {
    await page.getByRole("button", { name: "Templates", exact: true }).click();
    await page.getByRole("button", { name: card }).click();
  }

  await runStarter(/official Vite vanilla/);
  const taskTerm = page.locator(".terminal-task .xterm-accessibility-tree");
  await expect(taskTerm).toContainText("node node_modules/vite/bin/vite.js", { timeout: 180_000 });
  await expect(taskTerm).toContainText(/VITE v\d/);
  await expect(page.locator(".status-task")).toContainText(/Running: Vite/);
  await expect(page.locator(".port-toast")).toContainText("Port 8000");
  const counter = preview.getByRole("button", { name: /Count is/ });
  await expect(counter).toContainText("Count is 0", { timeout: 180_000 });
  await shot(page, "12-vite.png");
  await shot(page, "12-terminal-desktop.png");
  await page.setViewportSize({ width: 412, height: 915 });
  await page.getByRole("tablist", { name: "Workbench panes" }).getByRole("tab", { name: "Terminal" }).click();
  await shot(page, "12-terminal-phone.png");
  await page.setViewportSize({ width: 810, height: 1080 });
  await shot(page, "12-terminal-ipad.png");
  await page.setViewportSize({ width: 1440, height: 900 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await counter.click();
  await expect(counter).toContainText("Count is 1");
  await page.locator(".editor-host").click();
  await page.keyboard.press("Control+a");
  await page.keyboard.insertText("document.querySelector('#app').textContent = 'edited-ok';\n");
  await expect(preview.locator("#app")).toContainText("edited-ok", { timeout: 30_000 });
  await shot(page, "12-vite-edited.png");

  await runStarter(/official Vite React/);
  await expect(page.locator('iframe[title="Project preview"]')).toHaveAttribute("src", /__guest__\/8000/, { timeout: 180_000 });
  await expect(preview.getByRole("button", { name: /count is 0/i })).toBeVisible({ timeout: 180_000 });
  await shot(page, "12b-vite-react.png");
  await preview.getByRole("button", { name: /count is 0/i }).click();
  await expect(preview.getByRole("button", { name: /count is 1/i })).toBeVisible();
  await shot(page, "12b-vite-react-clicked.png");
  await page.evaluate(() => {
    const hook = window as Window & { __tabootGetEditor?: () => string; __tabootSetEditor?: (value: string) => void };
    const current = hook.__tabootGetEditor?.() ?? "";
    if (!current.includes(">Get started<")) throw new Error(`editor is not the React starter: ${current.slice(0, 120)}`);
    hook.__tabootSetEditor?.(current.replace(">Get started<", ">Get started live<"));
  });
  await expect(preview.getByRole("heading", { name: "Get started live" })).toBeVisible({ timeout: 30_000 });
  await expect(preview.getByRole("button", { name: /count is 1/i })).toBeVisible();
  await shot(page, "12b-vite-react-hmr.png");

  await runStarter(/official Vite Vue/);
  await expect(preview.getByRole("button", { name: /Count is 0/ })).toBeVisible({ timeout: 180_000 });
  await shot(page, "12c-vite-vue.png");
  await preview.getByRole("button", { name: /Count is 0/ }).click();
  await expect(preview.getByRole("button", { name: /Count is 1/ })).toBeVisible();

  await runStarter(/official Vite Svelte/);
  await expect(preview.getByRole("button", { name: /Count is 0/ })).toBeVisible({ timeout: 180_000 });
  await shot(page, "12d-vite-svelte.png");
  await preview.getByRole("button", { name: /Count is 0/ }).click();
  await expect(preview.getByRole("button", { name: /Count is 1/ })).toBeVisible();

  await runStarter(/express-generator/);
  await expect(preview.locator("body")).toContainText("Welcome to Express", { timeout: 180_000 });
  await shot(page, "12e-express.png");
  await page.getByRole("button", { name: "Dismiss" }).click().catch(() => undefined);
  await preview.locator("#ask").evaluate((node) => (node as HTMLButtonElement).click());
  await expect(preview.getByRole("button", { name: "express-ok" })).toBeVisible();

  await runStarter(/create-next-app/);
  await expect(async () => {
    const text = await preview.locator("body").innerText().catch(() => "");
    if (text.includes("Get started by editing")) return;
    const term = await page.locator(".terminal-task .xterm-accessibility-tree").innerText().catch(() => "");
    const note = await page.locator(".preview .pane-note").innerText().catch(() => "");
    throw new Error(`next preview is not the starter yet\nnote: ${note}\npreview: ${text.slice(0, 500)}\nterminal:\n${term.slice(-1800)}`);
  }).toPass({ timeout: 360_000 });
  await expect(preview.getByRole("img", { name: "Next.js logo" })).toBeVisible();
  await shot(page, "13-next.png");
  await page.getByRole("button", { name: "Dismiss" }).click().catch(() => undefined);
  const stay = preview.locator("#stay");
  await expect(async () => {
    const label = (await stay.textContent()) ?? "";
    if (label.includes("Stay 1")) return;
    await stay.evaluate((node) => (node as HTMLButtonElement).click());
    await expect(stay).toHaveText("Stay 1", { timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
  // CI compiles /about (the prefetch) and still leaves the iframe on `/`.
  // A refresh of the home document lands while that response is in flight
  // and drops the navigation. Click again once the server has answered
  // /about, which applies the route that is already built.
  let clicks = 0;
  await expect(async () => {
    const heading = await preview.getByRole("heading", { name: "About this starter" }).count();
    if (heading > 0) return;
    const url = await preview.locator("body").evaluate(() => location.href).catch(() => "");
    const term = await page.locator(".terminal-task .xterm-accessibility-tree").innerText().catch(() => "");
    console.log(`about route not showing yet\nurl: ${url}\nterminal:\n${term.slice(-700)}`);
    if (!url.includes("/about") && clicks < 6) {
      clicks += 1;
      await preview.getByRole("link", { name: "About this starter" }).evaluate((node) => (node as HTMLAnchorElement).click());
    }
    throw new Error(`about route not showing yet\nurl: ${url}\nterminal:\n${term.slice(-700)}`);
  }).toPass({ timeout: 120_000, intervals: [20_000, 10_000, 10_000, 10_000] });
  await expect(preview.getByRole("button", { name: "Stay 1" })).toBeVisible();
  await shot(page, "13-next-nav.png");
  await preview.getByRole("button", { name: "Ask the API" }).evaluate((node) => (node as HTMLButtonElement).click());
  await expect(preview.getByRole("button", { name: "next-ok" })).toBeVisible({ timeout: 60_000 });
  await shot(page, "13-next-api.png");
});

test("go runs in the guest", async ({ page }) => {
  // Boot, plus fetching and unpacking the ~70 MB toolchain, plus the
  // first `go run` compiling the standard library. That compile prints
  // nothing until the program itself runs.
  test.setTimeout(480_000);
  await page.addInitScript(() => {
    localStorage.setItem(
      "taboot.settings.v1",
      JSON.stringify({
        memoryMiB: 2048,
        distro: "alpine",
        networkOn: false,
        wispUrl: "",
        persistentDisk: true,
      }),
    );
  });

  await page.goto("/");
  const card = page.getByRole("dialog", { name: "Choose a template" }).getByRole("button", { name: /official arm64/ });
  await expect(card).toBeEnabled({ timeout: 150_000 });
  await card.click();
  await expect(page.locator(".output-body")).toContainText("go-ok", { timeout: 240_000 });
  await expect(page.locator(".output-body")).toContainText("sum-of-squares 2870");
  await shot(page, "14-go.png");
});
