import { mkdir } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const artifacts = path.join("e2e", "artifacts-pages");

async function shot(page: Page, name: string): Promise<void> {
  await mkdir(artifacts, { recursive: true });
  await page.screenshot({ path: path.join(artifacts, name), fullPage: false });
}

async function terminalText(page: Page): Promise<string> {
  return page.locator(".xterm-accessibility-tree").innerText();
}

/**
 * The Pages deploy: base /taboot/, no COOP/COEP on the server, no
 * --distro override. The guest image has to come from
 * /taboot/distros/alpine.erofs, and isolation has to come from the
 * service worker (including a phone-sized Chrome).
 */
test("Pages layout boots Alpine from the same-origin image", async ({ page }, testInfo) => {
  const distroUrls: string[] = [];
  const distroStatuses: number[] = [];
  page.on("response", (response) => {
    if (!response.url().includes(".erofs") && !response.url().startsWith("blob:")) return;
    distroUrls.push(response.url());
    distroStatuses.push(response.status());
  });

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

  const raw = await page.request.get("/taboot/");
  expect(raw.status()).toBe(200);
  expect(raw.headers()["cross-origin-opener-policy"]).toBeUndefined();
  expect(raw.headers()["cross-origin-embedder-policy"]).toBeUndefined();

  await page.goto("/taboot/", { waitUntil: "domcontentloaded" });
  await expect
    .poll(async () => page.evaluate(() => window.crossOriginIsolated).catch(() => false), { timeout: 30_000 })
    .toBe(true);
  const worker = await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL ?? "");
  expect(worker).toContain("/taboot/taboot-sw.js");
  expect(worker).toContain("coi=1");

  // The worker must not swallow the image's 206. This is the request
  // shape the kernel uses, issued from the isolated page.
  const ranged = await page.evaluate(async () => {
    const response = await fetch("distros/alpine.erofs", { headers: { Range: "bytes=0-15" } });
    const body = await response.arrayBuffer();
    return {
      status: response.status,
      len: body.byteLength,
      range: response.headers.get("content-range"),
      url: response.url,
    };
  });
  expect(ranged.status).toBe(206);
  expect(ranged.len).toBe(16);
  expect(ranged.range).toMatch(/^bytes 0-15\/\d+$/);
  expect(new URL(ranged.url).pathname).toBe("/taboot/distros/alpine.erofs");

  await expect(page.getByRole("heading", { name: "Start something" })).toBeVisible();
  await shot(page, `${testInfo.project.name}-01-booting.png`);
  const pythonCard = page.getByRole("button", { name: /MicroPython/ });
  await expect(pythonCard).toBeEnabled({ timeout: 150_000 });
  await pythonCard.click();
  await expect(page.locator(".status-dot")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("alpine guest")).toBeVisible();
  await expect(page.getByText("The guest failed to boot.")).toHaveCount(0);
  await shot(page, `${testInfo.project.name}-02-booted.png`);

  const sameOrigin = distroUrls.filter((url) => {
    const parsed = new URL(url);
    return parsed.origin === "http://127.0.0.1:4174" && parsed.pathname === "/taboot/distros/alpine.erofs";
  });
  expect(sameOrigin.length).toBeGreaterThan(0);
  const foreign = distroUrls.filter((url) => /github\.com|release-assets\.githubusercontent\.com|cdn\.jsdelivr\.net/.test(url));
  expect(foreign, `distro requests:\n${distroUrls.join("\n")}`).toEqual([]);
  expect(distroStatuses.some((status) => status === 206)).toBe(true);

  await expect.poll(async () => terminalText(page), { timeout: 30_000 }).toMatch(/\/work/);
  // On a phone-width layout the explorer drawer covers the terminal.
  // The xterm textarea still takes keyboard input.
  if (testInfo.project.name === "mobile-chrome") {
    await page.locator(".xterm-helper-textarea").focus();
  } else {
    await page.locator(".terminal-host").click();
  }
  await page.keyboard.type("echo $((40+2))");
  await page.keyboard.press("Enter");
  await expect.poll(async () => terminalText(page), { timeout: 30_000 }).toMatch(/\b42\b/);
  await shot(page, `${testInfo.project.name}-03-shell.png`);
});
