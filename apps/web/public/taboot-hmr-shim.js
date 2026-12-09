/* Installed in the preview document before the app's scripts.
   The browser WebSocket cannot reach the guest. This object posts frames
   to the parent, which carries them on the guest's TCP port. */
(function () {
  var match = location.pathname.match(/\/__guest(?:_strip)?__\/(\d+)/);
  var guestPort = match ? Number(match[1]) : 0;
  if (!guestPort || typeof BroadcastChannel === "undefined") return;
  var channel = new BroadcastChannel("taboot-hmr");
  window.__tabootHmrShim = guestPort;

  class TabootSocket extends EventTarget {
    constructor(url, protocols) {
      super();
      this.url = String(url);
      this.protocol = Array.isArray(protocols) ? protocols[0] || "" : protocols || "";
      this.readyState = 0;
      this.bufferedAmount = 0;
      this.extensions = "";
      this.binaryType = "blob";
      this.onopen = null;
      this.onmessage = null;
      this.onerror = null;
      this.onclose = null;
      var id = Math.random().toString(36).slice(2);
      this._id = id;
      var self = this;
      function onChannel(event) {
        var data = event.data;
        if (!data || data.id !== id) return;
        if (data.type === "open") {
          self.readyState = 1;
          if (data.protocol) self.protocol = data.protocol;
          var open = new Event("open");
          self.dispatchEvent(open);
          if (self.onopen) self.onopen(open);
        } else if (data.type === "message") {
          // Turbopack asks for a full reload when it writes its own files
          // (next-env, the route types). That reload throws away client
          // state after a real navigation. File edits still reload through
          // the preview pane, which only does so when the project changed.
          var payload = typeof data.data === "string" ? data.data : "";
          if (payload.indexOf("serverComponentChanges") !== -1 || payload.indexOf('"reloadPage"') !== -1) return;
          var message = new MessageEvent("message", { data: data.data });
          self.dispatchEvent(message);
          if (self.onmessage) self.onmessage(message);
        } else if (data.type === "close") {
          self.readyState = 3;
          var close = new CloseEvent("close", {
            code: data.code || 1000,
            reason: data.reason || "",
            wasClean: true,
          });
          self.dispatchEvent(close);
          if (self.onclose) self.onclose(close);
          channel.removeEventListener("message", onChannel);
        } else if (data.type === "error") {
          var error = new Event("error");
          self.dispatchEvent(error);
          if (self.onerror) self.onerror(error);
        }
      }
      channel.addEventListener("message", onChannel);
      var parsed = new URL(String(url), location.href);
      channel.postMessage({
        type: "open",
        id: id,
        guestPort: guestPort,
        path: parsed.pathname + parsed.search,
        protocol: this.protocol,
      });
    }

    send(data) {
      var payload = data;
      if (typeof data !== "string") {
        if (data instanceof ArrayBuffer) payload = new TextDecoder().decode(data);
        else if (ArrayBuffer.isView(data)) payload = new TextDecoder().decode(data);
        else payload = String(data);
      }
      channel.postMessage({ type: "send", id: this._id, data: payload });
    }

    close() {
      this.readyState = 2;
      channel.postMessage({ type: "close", id: this._id });
    }
  }
  // Next checks `socket.readyState !== socket.OPEN`. Those constants live
  // on the prototype for a real WebSocket; a constructor-only copy makes
  // every send look closed, so HMR pings and client navigation never finish.
  TabootSocket.CONNECTING = TabootSocket.prototype.CONNECTING = 0;
  TabootSocket.OPEN = TabootSocket.prototype.OPEN = 1;
  TabootSocket.CLOSING = TabootSocket.prototype.CLOSING = 2;
  TabootSocket.CLOSED = TabootSocket.prototype.CLOSED = 3;
  window.WebSocket = TabootSocket;
})();
