import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { coiEnabled } from "./config";
import { registerPreviewProxy } from "./lib/previewProxy";
import "monaco-editor/esm/vs/base/browser/ui/codicons/codicon/codicon.css";
import "./styles.css";

const storedTheme = (() => {
  try {
    return localStorage.getItem("taboot.theme.v1");
  } catch {
    return null;
  }
})();
document.documentElement.dataset.theme = storedTheme === "light" ? "light" : "dark";
registerPreviewProxy();

// GitHub Pages cannot set COOP/COEP headers, so that build sets
// VITE_COI=1 and we register the isolation service worker instead.
// Hosts with real headers never run this. The reload must wait until
// the worker actually CONTROLS the page (controllerchange): reloading
// when register() merely resolves can land on a still-non-isolated
// page, and the one-shot flag would then block any second attempt.
if (coiEnabled && "serviceWorker" in navigator) {
  const flag = "taboot.coi.reloaded";
  if (window.crossOriginIsolated) {
    sessionStorage.removeItem(flag);
  } else {
    const reloadOnce = () => {
      if (window.crossOriginIsolated || sessionStorage.getItem(flag)) return;
      sessionStorage.setItem(flag, "1");
      window.location.reload();
    };
    // registerPreviewProxy already registered taboot-sw.js?coi=1.
    // Attach the listener before that registration's claim lands when we
    // can; if the worker is already in control, reload immediately.
    navigator.serviceWorker.addEventListener("controllerchange", reloadOnce);
    if (navigator.serviceWorker.controller) reloadOnce();
  }
}

// Monaco rejects in-flight work with CancellationError ("Canceled")
// when the editor is disposed, including on reload. That rejection is
// expected and otherwise surfaces as an unhandled page error.
window.addEventListener("unhandledrejection", (event) => {
  const reason: unknown = event.reason;
  if (
    reason instanceof Error &&
    reason.name === "Canceled" &&
    reason.message === "Canceled"
  ) {
    event.preventDefault();
  }
});

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("Missing #root element");
createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
