import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { coiEnabled } from "./config";
import "./styles.css";

// GitHub Pages cannot set COOP/COEP headers, so that build sets
// VITE_COI=1 and we register the isolation service worker instead; it
// reloads the page once, after which the page is cross-origin isolated.
// Hosts with real headers never run this.
if (coiEnabled && "serviceWorker" in navigator && !window.crossOriginIsolated) {
  const flag = "taboot.coi.reloaded";
  void navigator.serviceWorker
    .register(`${import.meta.env.BASE_URL}coi-serviceworker.js`)
    .then(() => {
      if (!window.crossOriginIsolated && !sessionStorage.getItem(flag)) {
        sessionStorage.setItem(flag, "1");
        window.location.reload();
      }
    })
    .catch((error: unknown) => console.warn("[taboot] COI service worker failed:", error));
}

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("Missing #root element");
createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
