import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import ErrorBoundary from "./components/ErrorBoundary";
import { coiEnabled } from "./config";
import { reportGlobalProblem } from "./lib/problems";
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
function reportable(reason: unknown): string | null {
  // Monaco and the guest socket sometimes reject with a raw Event.
  // String(event) is "[object Event]", which is not something a person can act on.
  if (reason instanceof Event) return null;
  if (reason instanceof Error) {
    if (reason.name === "Canceled" && reason.message === "Canceled") return null;
    if (reason.message.includes("ResizeObserver")) return null;
    return reason.message;
  }
  if (typeof reason !== "string" || reason.length === 0) return null;
  if (reason === "Script error." || reason.includes("[object Event]") || reason.includes("ResizeObserver")) return null;
  return reason;
}

window.addEventListener("unhandledrejection", (event) => {
  const message = reportable(event.reason);
  if (!message) {
    if (event.reason instanceof Error && event.reason.name === "Canceled") event.preventDefault();
    return;
  }
  reportGlobalProblem("unhandled", message);
});

window.addEventListener("error", (event) => {
  const message = reportable(event.error instanceof Error || typeof event.error === "string" ? event.error : event.message);
  if (!message) return;
  reportGlobalProblem("window", message);
});

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("Missing #root element");
createRoot(rootElement).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
