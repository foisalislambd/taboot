import type { TabootSession } from "@taboot/kernel";
import { bindHmrBridge, setHmrPort } from "./hmrBridge";
import { reportGlobalProblem } from "./problems";

const CHANNEL = "taboot-guest-preview";

let session: TabootSession | null = null;
let listening = false;

export interface PreviewForward {
  port: number;
  /** full keeps the browser path; strip removes the /__guest__/<port> prefix. */
  forward: "full" | "strip";
}

/** The page half of the preview proxy. The service worker asks; we fetch the guest. */
export function bindPreviewSession(next: TabootSession | null): void {
  session = next;
  bindHmrBridge(next);
  if (!next) setHmrPort(null);
  if (listening || typeof window === "undefined" || typeof BroadcastChannel === "undefined") return;
  listening = true;
  const channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = (event: MessageEvent) => {
    const data = event.data as {
      type?: string;
      id?: string;
      port?: number;
      path?: string;
      method?: string;
      headers?: [string, string][];
      body?: ArrayBuffer;
    } | null;
    if (!data || data.type !== "taboot-guest-fetch" || !data.id || data.port == null || !data.path) return;
    const current = session;
    if (!current) {
      channel.postMessage({ id: data.id, error: "Guest is not running" });
      return;
    }
    const headers = new Headers();
    for (const pair of data.headers ?? []) headers.append(pair[0], pair[1]);
    const method = data.method || "GET";
    void current
      .fetchGuest(data.port, data.path, {
        method,
        headers,
        body: data.body && method !== "GET" && method !== "HEAD" ? data.body : undefined,
        redirect: "manual",
      })
      .then(async (response) => {
        const body = await response.arrayBuffer();
        const listed: [string, string][] = [];
        response.headers.forEach((value, key) => listed.push([key, value]));
        channel.postMessage({
          id: data.id,
          status: response.status,
          contentType: response.headers.get("content-type"),
          headers: listed,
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

/** Dev-server base with no trailing slash: `/taboot/__guest__/8000`. */
export function guestPreviewBase(port: number): string {
  const root = (import.meta.env.BASE_URL || "/").replace(/\/?$/, "/");
  return `${root}__guest__/${port}`.replace(/\/$/, "");
}

/**
 * Iframe URL. `strip` uses a different prefix so the worker removes it
 * before asking a server that only knows `/` (Express, Node).
 */
export function guestPreviewUrl(port: number, paths: "full" | "strip" = "full"): string {
  const root = (import.meta.env.BASE_URL || "/").replace(/\/?$/, "/");
  const kind = paths === "strip" ? "__guest_strip__" : "__guest__";
  return `${root}${kind}/${port}/`;
}

export async function previewProxyReady(): Promise<boolean> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return false;
  const controlled = () => navigator.serviceWorker.controller?.scriptURL.includes("taboot-sw.js") ?? false;
  if (controlled()) return true;
  try {
    await navigator.serviceWorker.ready;
  } catch {
    return false;
  }
  if (controlled()) return true;
  await new Promise((resolve) => {
    const timer = window.setTimeout(resolve, 4000);
    navigator.serviceWorker.addEventListener(
      "controllerchange",
      () => {
        window.clearTimeout(timer);
        resolve(null);
      },
      { once: true },
    );
  });
  return controlled();
}

export function registerPreviewProxy(): void {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  const base = (import.meta.env.BASE_URL || "/").replace(/\/?$/, "/");
  const coi = import.meta.env.VITE_COI === "1" ? "?coi=1" : "";
  void navigator.serviceWorker
    .register(`${base}taboot-sw.js${coi}`, { updateViaCache: "none" })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      console.warn("[taboot] service worker failed:", message);
      reportGlobalProblem("service-worker", message);
    });
}

/** Tell the worker how to map this preview, and allow its HMR sockets. */
export function activatePreview(spec: PreviewForward | null): void {
  setHmrPort(spec && spec.forward === "full" ? spec.port : spec?.port ?? null);
  const controller = navigator.serviceWorker?.controller;
  if (!controller || !spec) return;
  controller.postMessage({ type: "taboot-preview-port", port: spec.port, forward: spec.forward });
}
