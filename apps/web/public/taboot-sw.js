/* Taboot service worker.
 *
 * One worker, two jobs:
 * - Preview proxy. An iframe at /__guest__/<port>/ is not a real server.
 *   This worker asks the page (BroadcastChannel) to fetch that path
 *   through the guest, and serves the bytes back. Subresources requested
 *   by that iframe are proxied too, so a Vite or Next dev server can load
 *   its scripts. Scope is the whole app, because a worker registered only
 *   under /__guest__/ does not see the iframe's requests.
 * - Optional cross-origin isolation (registered as taboot-sw.js?coi=1).
 *   GitHub Pages cannot set COOP/COEP. The worker re-serves document
 *   navigations with those headers, then the page reloads once.
 *   Other responses (including the distro image's Range/206 reads, and
 *   blob: URLs) are not rewritten: rebuilding a 206 in the worker drops
 *   the body on Chrome, including Chrome on Android. Hosts that already
 *   send the headers omit ?coi=1.
 */

const channel = new BroadcastChannel("taboot-guest-preview");
const coi = new URL(self.location.href).searchParams.has("coi");
/** Port of the preview iframe (srcdoc). One preview is open at a time. */
let previewPort = null;

self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || data.type !== "taboot-preview-port") return;
  if (Number.isInteger(data.port) && data.port >= 1 && data.port <= 65535) previewPort = data.port;
});

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

function guestTarget(url) {
  const prefix = "/__guest__/";
  const index = url.pathname.indexOf(prefix);
  if (index < 0) return null;
  const rest = url.pathname.slice(index + prefix.length);
  const slash = rest.indexOf("/");
  const portText = slash < 0 ? rest : rest.slice(0, slash);
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const path = (slash < 0 ? "/" : rest.slice(slash)) + url.search;
  return { port, path };
}

function rewritePreviewBody(text, contentType, port) {
  const type = (contentType || "").toLowerCase();
  const code = type.includes("javascript") || type.includes("ecmascript") || type.includes("css") || type.includes("json");
  if (!code) return text;
  const prefix = `/__guest__/${port}`;
  // Srcdoc documents report the parent URL, so a fetch to /api or /_next
  // would hit this app instead of the guest. Prefix every quoted root path.
  return text
    .replace(/(["'`])\/(?![/"'`])/g, `$1${prefix}/`)
    .replace(/url\(\s*(["']?)\//g, `url($1${prefix}/`);
}

function guestResponse(port, path) {
  const id = crypto.randomUUID();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      channel.removeEventListener("message", onMessage);
      resolve(new Response("Guest preview timed out", { status: 504, headers: { "content-type": "text/plain" } }));
    }, 90000);
    const onMessage = (message) => {
      const data = message.data;
      if (!data || data.id !== id) return;
      clearTimeout(timer);
      channel.removeEventListener("message", onMessage);
      if (data.error) {
        resolve(new Response(String(data.error), { status: 502, headers: { "content-type": "text/plain" } }));
        return;
      }
      const headers = new Headers();
      if (data.contentType) headers.set("content-type", data.contentType);
      headers.set("cache-control", "no-store");
      headers.set("cross-origin-resource-policy", "same-origin");
      let body = data.body;
      const type = data.contentType || "";
      if (typeof body !== "string" && body && (type.includes("javascript") || type.includes("css") || type.includes("json"))) {
        const text = new TextDecoder().decode(body);
        body = new TextEncoder().encode(rewritePreviewBody(text, type, port));
      }
      resolve(new Response(body, { status: data.status || 200, headers }));
    };
    channel.addEventListener("message", onMessage);
    channel.postMessage({ type: "taboot-guest-fetch", id, port, path });
  });
}

async function previewOwner(event) {
  const ids = [event.clientId, event.resultingClientId].filter(Boolean);
  for (const id of ids) {
    const client = await self.clients.get(id);
    if (!client) continue;
    const target = guestTarget(new URL(client.url));
    if (target) return target;
  }
  if (event.request.referrer) {
    try {
      const target = guestTarget(new URL(event.request.referrer));
      if (target) return target;
    } catch {
      /* ignore a bad referrer */
    }
  }
  return null;
}

function coiResponse(request) {
  return fetch(request)
    .then((response) => {
      if (response.status === 0) return response;
      // 204/205/304 must not grow a body. 206 is the distro image's
      // range response; constructing a new Response for it fails in
      // Chrome and the kernel then reports "Failed to fetch".
      if (response.status === 204 || response.status === 205 || response.status === 206 || response.status === 304) {
        return response;
      }
      const headers = new Headers(response.headers);
      headers.set("Cross-Origin-Opener-Policy", "same-origin");
      headers.set("Cross-Origin-Embedder-Policy", "require-corp");
      headers.set("Cross-Origin-Resource-Policy", "cross-origin");
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    })
    .catch((error) => {
      console.warn("[taboot] isolation re-serve failed, retrying plainly:", error);
      return fetch(request);
    });
}

async function isSrcdocClient(event) {
  if (!event.clientId) return false;
  const client = await self.clients.get(event.clientId);
  return Boolean(client && client.url.startsWith("about:srcdoc"));
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.cache === "only-if-cached" && request.mode !== "same-origin") return;
  const url = new URL(request.url);
  // Cross-origin and blob: fetches are the browser's. Rewriting them
  // cannot add CORS that the asset host did not send, and a service
  // worker fetch of a blob URL does not answer Range.
  if (url.origin !== self.location.origin || url.protocol === "blob:") return;
  // Navigations must be answered without waiting on the resulting client,
  // or the worker deadlocks the load (including a reload of this app).
  const direct = guestTarget(url);
  if (direct) {
    event.respondWith(guestResponse(direct.port, direct.path));
    return;
  }
  if (request.mode === "navigate") {
    if (coi) event.respondWith(coiResponse(request));
    return;
  }
  event.respondWith(
    (async () => {
      const owner = await previewOwner(event);
      if (owner) return guestResponse(owner.port, url.pathname + url.search);
      if (previewPort != null && (await isSrcdocClient(event))) {
        return guestResponse(previewPort, url.pathname + url.search);
      }
      return fetch(request);
    })(),
  );
});
