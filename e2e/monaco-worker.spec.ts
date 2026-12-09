import { mkdir } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const artifacts = process.env.TABOOT_ARTIFACTS ?? path.join("e2e", "artifacts");

async function shot(page: Page, name: string): Promise<void> {
  await mkdir(artifacts, { recursive: true });
  await page.screenshot({ path: path.join(artifacts, name), fullPage: false });
}

test("opening TypeScript does not report a Monaco worker error", async ({ page }) => {
  test.setTimeout(360_000);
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
  await page.setViewportSize({ width: 412, height: 915 });
  await page.goto("/");

  const card = page.getByRole("dialog", { name: "Choose a template" }).getByRole("button", { name: /^TypeScript\b/ });
  await expect(card).toBeEnabled({ timeout: 150_000 });
  await card.click();
  await expect(page.locator(".status-task")).toContainText("Running: TypeScript", { timeout: 20_000 });
  // The language worker answers after the editor model exists. Give it
  // time to reject if getWorker still returns the wrong script.
  await page.waitForTimeout(4_000);
  await expect(page.locator("body")).not.toContainText("toUrl");
  await expect(page.locator("body")).not.toContainText("Something went wrong");

  await page.getByRole("tab", { name: "Editor" }).click();
  const run = page.locator(".toolbar").getByRole("button", { name: "Run", exact: true });
  await expect(run).toBeVisible();
  const box = await run.boundingBox();
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(40);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await shot(page, "phone-editor-run.png");

  await page.getByRole("tablist", { name: "Workbench panes" }).getByRole("tab", { name: "Terminal" }).click();
  await expect(page.locator(".output-body")).toContainText("ts-ok", { timeout: 180_000 });
  await shot(page, "phone-terminal-ts.png");
  const overflowTerminal = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflowTerminal).toBeLessThanOrEqual(1);
  await expect(page.locator("body")).not.toContainText("toUrl");
});
