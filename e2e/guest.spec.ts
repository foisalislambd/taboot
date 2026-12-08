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
