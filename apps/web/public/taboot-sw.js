/* Taboot service worker.
 *
 * One worker, two jobs:
 * - Preview proxy. The iframe navigates to /__guest__/<port>/ on this
 *   origin (under the app base, so a project site at /taboot/ stays in
 *   scope). Every request — document, script, fetch, RSC — is fetched
 *   from the guest through the page. The document is a real page, so
 *   Next can hydrate and Vite can talk to its own URLs.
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

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

function guestTarget(url) {
  const stripAt = url.pathname.indexOf("/__guest_strip__/");
  const fullAt = url.pathname.indexOf("/__guest__/");
  const strip = stripAt >= 0 && (fullAt < 0 || stripAt < fullAt);
  const index = strip ? stripAt : fullAt;
  if (index < 0) return null;
  const marker = strip ? "/__guest_strip__/" : "/__guest__/";
  const rest = url.pathname.slice(index + marker.length);
  const slash = rest.indexOf("/");
  const portText = slash < 0 ? rest : rest.slice(0, slash);
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const prefix = url.pathname.slice(0, index + marker.length + portText.length);
  const stripped = (slash < 0 ? "/" : rest.slice(slash)) + url.search;
  const full = url.pathname + url.search;
  return { port, prefix, path: strip ? stripped : full, strip };
}

function shimTag() {
  const src = new URL("taboot-hmr-shim.js", self.registration.scope).pathname;
  return `<script src="${src}"></script>`;
}

function prepareHtml(text, prefix, strip) {
  let html = text;
  if (strip) {
    // Express and the Node sample use root-absolute links. Inject the
    // socket shim afterwards so its own root URL is not rewritten.
    html = html.replace(/(src|href)=(["'])\/(?!\/)/g, `$1=$2${prefix}/`);
  }
  const tag = shimTag();
  if (/<head[^>]*>/i.test(html)) html = html.replace(/<head[^>]*>/i, (head) => head + tag);
  else html = tag + html;
  return html;
}

const DROP_REQUEST_HEADERS = new Set([
  "host",
  "connection",
  "content-length",
  "accept-encoding",
  "transfer-encoding",
  "keep-alive",
  "upgrade",
]);

const DROP_RESPONSE_HEADERS = new Set([
  "content-encoding",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "cross-origin-opener-policy",
  "cross-origin-embedder-policy",
  "cross-origin-resource-policy",
]);

function guestResponse(target, request) {
  const id = crypto.randomUUID();
  return (async () => {
    try {
    const method = request.method || "GET";
    let body = null;
    if (method !== "GET" && method !== "HEAD") {
      try {
        body = await request.arrayBuffer();
      } catch {
        body = null;
      }
    }
    const headers = [];
    for (const [key, value] of request.headers) {
      if (!DROP_REQUEST_HEADERS.has(key.toLowerCase())) headers.push([key, value]);
    }
    const result = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        channel.removeEventListener("message", onMessage);
        resolve({ error: "Guest preview timed out" });
      // Next's first compile under emulation takes a few minutes. Giving
      // up at 90s returns 502 while the dev server is still working, and
      // the iframe then never shows the page.
      }, 360000);
      const onMessage = (message) => {
        const data = message.data;
        if (!data || data.id !== id) return;
        clearTimeout(timer);
        channel.removeEventListener("message", onMessage);
        resolve(data);
      };
      channel.addEventListener("message", onMessage);
      channel.postMessage({ type: "taboot-guest-fetch", id, port: target.port, path: target.path, method, headers, body });
    });
    if (result.error) {
      return new Response(String(result.error), {
        status: 502,
        headers: { "content-type": "text/plain", "cross-origin-resource-policy": "cross-origin" },
      });
    }
    const outHeaders = new Headers();
    for (const pair of result.headers || []) {
      const key = String(pair[0] || "");
      if (!key || DROP_RESPONSE_HEADERS.has(key.toLowerCase())) continue;
      try {
        outHeaders.append(key, String(pair[1] ?? ""));
      } catch {
        /* a guest header the browser forbids */
      }
    }
    if (!outHeaders.has("content-type") && result.contentType) outHeaders.set("content-type", result.contentType);
    outHeaders.set("cache-control", "no-store");
    // The parent is cross-origin isolated. Chrome will not frame this
    // document unless it opts into COEP itself, and it will not load the
    // response in a sandboxed iframe without CORP. COOP must stay off or
    // the frame is refused.
    outHeaders.set("cross-origin-resource-policy", "cross-origin");
    const type = (outHeaders.get("content-type") || "").toLowerCase();
    if (type.includes("text/html")) outHeaders.set("cross-origin-embedder-policy", "require-corp");
    let bytes = result.body ? new Uint8Array(result.body) : new Uint8Array();
    if (type.includes("text/html") && bytes.byteLength > 0) {
      const text = new TextDecoder().decode(bytes);
      bytes = new TextEncoder().encode(prepareHtml(text, target.prefix, target.strip));
    }
    const status = result.status || 200;
    if (status === 301 || status === 302 || status === 303 || status === 307 || status === 308) {
      const location = outHeaders.get("location");
      if (location) outHeaders.set("location", publicLocation(location, target.prefix));
    }
    return new Response(bytes, { status, headers: outHeaders });
    } catch (error) {
      return new Response(error instanceof Error ? error.stack || error.message : String(error), {
        status: 500,
        headers: { "content-type": "text/plain", "cache-control": "no-store", "cross-origin-resource-policy": "cross-origin" },
      });
    }
  })();
}

function publicLocation(location, prefix) {
  try {
    const url = new URL(location, self.location.origin);
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.origin === self.location.origin;
    if (!local) return location;
    const path = url.pathname + url.search;
    if (path.includes("/__guest__/")) return path;
    return prefix + (path.startsWith("/") ? path : `/${path}`);
  } catch {
    return location;
  }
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
    event.respondWith(guestResponse(direct, request));
    return;
  }
  // Only document navigations get isolation headers. Rewriting the
  // distro image's Range/206 (or any other subresource) drops the body
  // on Chrome. Guest preview URLs were handled above.
  if (request.mode === "navigate" && coi) event.respondWith(coiResponse(request));
});
