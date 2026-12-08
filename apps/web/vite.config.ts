import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

// Cross-origin isolation is required for the guest kernel's shared-memory
// transports (and the fastest worker mode). Hosts that can set real
// headers should: see docs/HOSTING.md. On GitHub Pages, where headers
// cannot be set, the build sets VITE_COI=1 and a service worker adds the
// headers instead (public/coi-serviceworker.js).
const isolationHeaders = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

export default defineConfig({
  // Set VITE_BASE=/taboot/ for a GitHub Pages project site.
  base: process.env.VITE_BASE ?? "/",
  plugins: [react()],
  resolve: {
    alias: {
      // Use the kernel package's sources in the monorepo so dev/build do
      // not depend on a prebuilt dist (the published package is unchanged).
      "@taboot/kernel": fileURLToPath(new URL("../../packages/kernel/src/index.ts", import.meta.url)),
    },
  },
  optimizeDeps: {
    // The unkernel SDK must load next to its .wasm files; pre-bundling it
    // away from them breaks the kernel load (per the SDK's own docs).
    exclude: ["unkernel"],
  },
  server: { headers: isolationHeaders },
  preview: { headers: isolationHeaders },
});
