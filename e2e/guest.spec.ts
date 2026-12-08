import { mkdir } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const artifacts = process.env.TABOOT_ARTIFACTS ?? path.join("e2e", "artifacts");

async function shot(page: Page, name: string): Promise<void> {
  await mkdir(artifacts, { recursive: true });
  await page.screenshot({ path: path.join(artifacts, name), fullPage: false });
}

async function terminalText(page: Page): Promise<string> {
  return page.locator(".xterm-accessibility-tree").innerText();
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

  const root = await page.request.get("/");
  expect(root.headers()["cross-origin-opener-policy"]).toBe("same-origin");
  expect(root.headers()["cross-origin-embedder-policy"]).toBe("require-corp");

  await page.goto("/");
  await expect(page.getByRole("status")).toContainText(/Checking your browser|Booting Linux/);
  await shot(page, "01-booting.png");

  await expect(page.locator(".status-dot")).toBeVisible({ timeout: 150_000 });
  await expect(page.getByText("alpine guest")).toBeVisible();
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  await shot(page, "02-booted.png");

  const term = page.locator(".terminal-host");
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
  await page.getByRole("button", { name: "+ New" }).click();
  await expect(page.getByRole("button", { name: "notes.txt", exact: true })).toBeVisible();
  await editor.click();
  await page.keyboard.type("saved across reload\n");
  expect(await page.evaluate(() => localStorage.getItem("taboot.project.v1"))).toContain("notes.txt");

  await page.reload();
  await expect(page.locator(".status-dot")).toBeVisible({ timeout: 150_000 });
  const restored = await page.evaluate(() => localStorage.getItem("taboot.project.v1"));
  expect(restored).toContain("browser-edit-marker");
  expect(restored).toContain("notes.txt");
  expect(restored).toContain("saved across reload");
  await expect(page.getByRole("button", { name: "notes.txt", exact: true })).toBeVisible();
  // Monaco only mounts the visible lines, so jump to the edit before
  // reading the view.
  await page.getByRole("button", { name: "main.py", exact: true }).click();
  await page.locator(".monaco-editor").click();
  await page.keyboard.press("Control+End");
  await expect(page.locator(".view-lines")).toContainText("browser-edit-marker");
  await page.getByRole("button", { name: "notes.txt", exact: true }).click();
  await expect(page.locator(".view-lines")).toContainText("saved across reload");
  await shot(page, "05-reloaded.png");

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
  await expect(page.locator(".status-dot")).toBeVisible({ timeout: 150_000 });

  const output = page.locator(".output-body");
  const run = page.getByRole("button", { name: /Run$/ });

  await run.click();
  await expect(output).toContainText("python-ok", { timeout: 90_000 });
  await expect(output).toContainText("count 15");
  await shot(page, "06-python.png");

  const editor = page.locator(".monaco-editor");
  await editor.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("\n# reset-me\n");
  await expect(page.locator(".view-lines")).toContainText("reset-me");
  await page.getByRole("button", { name: "Reset sample" }).click();
  await expect(page.locator(".view-lines")).not.toContainText("reset-me");
  await expect(page.locator(".view-lines")).toContainText("python-ok");

  await page.getByRole("button", { name: /Lua$/ }).click();
  await expect(page.getByRole("button", { name: "main.lua", exact: true })).toBeVisible();
  await run.click();
  await expect(output).toContainText("lua-ok", { timeout: 90_000 });
  await shot(page, "07-lua.png");

  await page.getByRole("button", { name: /JavaScript$/ }).click();
  await expect(page.getByRole("button", { name: "main.js", exact: true })).toBeVisible();
  await run.click();
  await expect(output).toContainText("js-ok", { timeout: 90_000 });
  await shot(page, "08-javascript.png");

  await page.getByRole("button", { name: /Shell$/ }).click();
  await expect(page.getByRole("button", { name: "primes.sh", exact: true })).toBeVisible();
  await run.click();
  await expect(output).toContainText("shell-ok", { timeout: 30_000 });
  await expect(output).toContainText("sum-of-squares 2870");

  await page.getByRole("button", { name: /Awk$/ }).click();
  await expect(page.getByRole("button", { name: "freq.awk", exact: true })).toBeVisible();
  await run.click();
  await expect(output).toContainText("awk-ok", { timeout: 30_000 });
  await expect(output).toContainText("the 2");
  await shot(page, "09-awk.png");

  await page.getByRole("button", { name: /Static Web$/ }).click();
  await expect(page.getByRole("button", { name: "index.html", exact: true })).toBeVisible();
  await expect(run).toBeDisabled();
  const preview = page.frameLocator('iframe[title="Project preview"]');
  await expect(preview.locator("body")).toContainText(/./, { timeout: 15_000 });
  await shot(page, "10-static.png");
});
