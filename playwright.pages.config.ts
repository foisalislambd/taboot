import { defineConfig, devices } from "@playwright/test";

/**
 * GitHub Pages project-site layout. Build first, with the Alpine image
 * copied into the artifact (no --distro override):
 *
 *   node scripts/fetch-distro.mjs --dir apps/web/public/distros
 *   VITE_BASE=/taboot/ VITE_COI=1 npm run build -w @taboot/web -- --outDir dist-pages
 *   npm run test:e2e:pages
 *
 * The server does not send COOP/COEP. Isolation comes from taboot-sw.js.
 */
export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/pages-boot.spec.ts",
  timeout: 180_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: "list",
  use: {
    baseURL: "http://127.0.0.1:4174",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    serviceWorkers: "allow",
  },
  webServer: {
    command: "node scripts/serve-pages-layout.mjs --port 4174 --root apps/web/dist-pages --base /taboot",
    url: "http://127.0.0.1:4174/taboot/",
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
    {
      // Phone-sized Chrome. Playwright's Chromium applies the device
      // viewport, touch, and user agent; it is not a physical Android
      // WebView, but it runs the same service-worker isolation path.
      name: "mobile-chrome",
      use: {
        ...devices["Pixel 7"],
        ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}),
      },
    },
  ],
});
