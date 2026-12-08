import { defineConfig, devices } from "@playwright/test";

// TABOOT_PAGES=1 serves a VITE_BASE=/taboot/ build from /tmp/taboot-pages-root/taboot,
// the same shape as GitHub Pages. The default serves the CLI bundle at /.
const pages = process.env.TABOOT_PAGES === "1";
const origin = pages ? "http://127.0.0.1:4173/taboot" : "http://127.0.0.1:4173";

/**
 * Boots the built Taboot app through the `taboot` CLI (COOP/COEP and
 * Range) and checks the guest in Chromium. Not part of `npm test`: it
 * needs the production build, the Alpine image, and a browser.
 *
 *   npm run build
 *   node scripts/fetch-distro.mjs --dir packages/distro-alpine
 *   npm run test:e2e
 */
export default defineConfig({
  testDir: "./e2e",
  // pages-boot.spec.ts targets the /taboot/ Pages layout and its own server.
  testIgnore: "**/pages-boot.spec.ts",
  timeout: 180_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: "list",
  use: {
    baseURL: `${origin}/`,
    viewport: { width: 1440, height: 900 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: pages
      ? "node packages/cli/dist/index.js --port 4173 --host 127.0.0.1 --root /tmp/taboot-pages-root --distro packages/distro-alpine/alpine.erofs"
      : "node packages/cli/dist/index.js --port 4173 --host 127.0.0.1 --root apps/web/dist --distro packages/distro-alpine/alpine.erofs",
    url: `${origin}/`,
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}),
      },
    },
  ],
});
