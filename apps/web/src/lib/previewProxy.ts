import type { TabootSession } from "@taboot/kernel";

const CHANNEL = "taboot-guest-preview";

let session: TabootSession | null = null;
let listening = false;

/** The page half of the preview proxy. The service worker asks; we fetch the guest. */
export function bindPreviewSession(next: TabootSession | null): void {
  session = next;
  if (listening || typeof window === "undefined" || typeof BroadcastChannel === "undefined") return;
  listening = true;
  const channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = (event: MessageEvent) => {
    const data = event.data as { type?: string; id?: string; port?: number; path?: string } | null;
    if (!data || data.type !== "taboot-guest-fetch" || !data.id || data.port == null || !data.path) return;
    const current = session;
    if (!current) {
      channel.postMessage({ id: data.id, error: "Guest is not running" });
      return;
    }
    void current
      .fetchGuest(data.port, data.path)
      .then(async (response) => {
        const body = await response.arrayBuffer();
        channel.postMessage({
          id: data.id,
          status: response.status,
          contentType: response.headers.get("content-type"),
          body,
        });
      })
      .catch((error: unknown) => {
        channel.postMessage({
          id: data.id,
          error: error instanceof Error ? error.message : String(error),
        });
      });
  };
}

export function guestPreviewUrl(port: number, path = "/"): string {
  const base = (import.meta.env.BASE_URL || "/").replace(/\/?$/, "/");
  return `${base}__guest__/${port}${path.startsWith("/") ? path : `/${path}`}`;
}

export async function previewProxyReady(): Promise<boolean> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return false;
  const controller = navigator.serviceWorker.controller;
  // The page itself has to be controlled. A worker whose scope is only
  // /__guest__/ never sees the iframe's requests.
  return controller != null && controller.scriptURL.includes("taboot-sw.js");
}

export function registerPreviewProxy(): void {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  const base = (import.meta.env.BASE_URL || "/").replace(/\/?$/, "/");
  const coi = import.meta.env.VITE_COI === "1" ? "?coi=1" : "";
  void navigator.serviceWorker
    .register(`${base}taboot-sw.js${coi}`, { updateViaCache: "none" })
    .catch((error: unknown) => console.warn("[taboot] service worker failed:", error));
}
