import { expect, test } from "@playwright/test";

test("a missing guest image explains itself and offers retry", async ({ page }) => {
  await page.route("**/*alpine.erofs*", (route) => route.fulfill({ status: 500, body: "nope" }));
  await page.route("https://cdn.jsdelivr.net/**", (route) => route.abort());
  await page.goto("/");
  await expect(page.locator(".boot-card")).toContainText(/guest image could not be downloaded|Linux guest did not start/i, { timeout: 30_000 });
  await expect(page.locator(".boot-card")).toContainText(/Try again/i);
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
});

test("github import reports a missing repository and a rate limit", async ({ page }) => {
  await page.route("https://api.github.com/**", (route) =>
    route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({ message: "Not Found" }),
    }),
  );
  await page.goto("/");
  await page.getByLabel("GitHub URL").fill("https://github.com/octocat/this-repo-does-not-exist-taboot");
  await page.getByRole("button", { name: "Import URL" }).click();
  const alert = page.getByRole("alert");
  await expect(alert).toContainText(/could not find/i, { timeout: 20_000 });
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();

  await page.unroute("https://api.github.com/**");
  await page.route("https://api.github.com/**", (route) =>
    route.fulfill({
      status: 403,
      headers: { "x-ratelimit-remaining": "0" },
      contentType: "application/json",
      body: JSON.stringify({ message: "API rate limit exceeded" }),
    }),
  );
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(alert).toContainText(/rate limit/i, { timeout: 20_000 });
  await expect(alert).toContainText(/token/i);
});

test("a file that is not a zip explains what to drop instead", async ({ page }) => {
  await page.goto("/");
  await page.locator(".welcome input[accept='.zip,application/zip']").setInputFiles({
    name: "notes.zip",
    mimeType: "application/zip",
    buffer: Buffer.from("this is not a zip"),
  });
  const alert = page.getByRole("alert");
  await expect(alert).toContainText(/could not be read/i, { timeout: 15_000 });
  await expect(alert).toContainText(/drop the folder/i);
});
