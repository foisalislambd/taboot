/* Taboot cross-origin isolation service worker.
 *
 * GitHub Pages (and other static hosts) cannot set the COOP/COEP response
 * headers that cross-origin isolation requires. This worker implements
 * the well-known "coi-serviceworker" technique (originally by Guido
 * Zuidhof, MIT-licensed — see THIRD-PARTY.md): it intercepts the page's
 * fetches and re-serves the responses with
 *   Cross-Origin-Opener-Policy: same-origin
 *   Cross-Origin-Embedder-Policy: require-corp
 * added, so after one reload the page runs cross-origin isolated and
 * SharedArrayBuffer / the guest kernel's shared transports work.
 *
 * It is only registered when the build sets VITE_COI=1 (the GitHub Pages
 * build). Hosts that set real headers must not use it.
 */

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.cache === "only-if-cached" && request.mode !== "same-origin") {
    return;
  }
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.status === 0) return response;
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
        // A transient network failure must not become a failed page
        // load: fall back to a plain fetch without the added headers.
        console.warn("[taboot-coi] re-serve failed, retrying plainly:", error);
        return fetch(request);
      }),
  );
});
