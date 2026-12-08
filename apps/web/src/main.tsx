import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { coiEnabled } from "./config";
import "./styles.css";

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
    navigator.serviceWorker.addEventListener("controllerchange", reloadOnce);
    void navigator.serviceWorker
      .register(`${import.meta.env.BASE_URL}coi-serviceworker.js`)
      .then(() => {
        // Already controlling (e.g. a returning visitor): reload now.
        if (navigator.serviceWorker.controller) reloadOnce();
      })
      .catch((error: unknown) => console.warn("[taboot] COI service worker failed:", error));
  }
}

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("Missing #root element");
createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
