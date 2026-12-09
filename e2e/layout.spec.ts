import { mkdir } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const artifacts = process.env.TABOOT_ARTIFACTS
  ? path.resolve(process.env.TABOOT_ARTIFACTS)
  : path.join("e2e", "artifacts");

async function shot(page: Page, name: string): Promise<void> {
  await mkdir(artifacts, { recursive: true });
  await page.screenshot({ path: path.join(artifacts, name), fullPage: false });
}

async function overflow(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

/**
 * The workbench at desktop, Pixel 7, and iPad sizes. One boot, then
 * the viewport changes. This does not start a guest dev server.
 */
test("the workbench fits a phone, a tablet, and a desktop", async ({ page }) => {
  test.setTimeout(240_000);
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
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  const python = page.getByRole("button", { name: /MicroPython/ });
  await expect(python).toBeEnabled({ timeout: 150_000 });
  await python.click();
  await expect(page.locator(".status-dot")).toBeVisible();
  await expect(page.locator(".status-task")).toContainText(/Running: Python/, { timeout: 20_000 });
  await expect(page.locator(".monaco-editor")).toBeVisible();
  await expect(page.locator(".activity-bar")).toBeVisible();
  expect(await overflow(page)).toBeLessThanOrEqual(1);
  await shot(page, "20-layout-desktop.png");

  await page.setViewportSize({ width: 412, height: 915 });
  await expect(page.getByRole("tab", { name: "Editor" })).toBeVisible();
  const runBox = await page.getByRole("button", { name: "Run", exact: true }).boundingBox();
  expect(runBox?.height ?? 0).toBeGreaterThanOrEqual(40);
  const tree = page.locator(".filetree");
  if (!(await tree.isVisible())) await page.getByRole("button", { name: "Explorer" }).click();
  await expect(tree).toBeVisible();
  await page.getByRole("button", { name: "Explorer" }).click();
  await expect(tree).toBeHidden();
  await page.getByRole("tablist", { name: "Workbench panes" }).getByRole("tab", { name: "Terminal" }).click();
  await expect(page.locator(".terminal-host:visible")).toBeVisible();
  expect(await overflow(page)).toBeLessThanOrEqual(1);
  await shot(page, "21-layout-pixel7.png");

  await page.setViewportSize({ width: 810, height: 1080 });
  await page.getByRole("tablist", { name: "Workbench panes" }).getByRole("tab", { name: "Editor" }).click();
  await expect(page.locator(".monaco-editor")).toBeVisible();
  await page.getByRole("button", { name: "Hide activity bar" }).click();
  expect(await overflow(page)).toBeLessThanOrEqual(1);
  await shot(page, "22-layout-ipad.png");
  await page.getByRole("button", { name: "Show activity bar" }).click();
});
