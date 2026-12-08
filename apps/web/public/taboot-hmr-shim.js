/* Installed in the preview document before the app's scripts.
   The browser WebSocket cannot reach the guest. This object posts frames
   to the parent, which carries them on the guest's TCP port. */
(function () {
  var match = location.pathname.match(/\/__guest(?:_strip)?__\/(\d+)/);
  var guestPort = match ? Number(match[1]) : 0;
  if (!guestPort || typeof BroadcastChannel === "undefined") return;
  var channel = new BroadcastChannel("taboot-hmr");

  function TabootSocket(url, protocols) {
    EventTarget.call(this);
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
        var message = new MessageEvent("message", { data: data.data });
        self.dispatchEvent(message);
        if (self.onmessage) self.onmessage(message);
      } else if (data.type === "close") {
        self.readyState = 3;
        var close = new CloseEvent("close", { code: data.code || 1000, reason: data.reason || "", wasClean: true });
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
  TabootSocket.prototype = Object.create(EventTarget.prototype);
  TabootSocket.prototype.constructor = TabootSocket;
  TabootSocket.CONNECTING = 0;
  TabootSocket.OPEN = 1;
  TabootSocket.CLOSING = 2;
  TabootSocket.CLOSED = 3;
  TabootSocket.prototype.CONNECTING = 0;
  TabootSocket.prototype.OPEN = 1;
  TabootSocket.prototype.CLOSING = 2;
  TabootSocket.prototype.CLOSED = 3;
  TabootSocket.prototype.send = function (data) {
    var payload = data;
    if (typeof data !== "string") {
      try {
        payload = String(data);
      } catch (error) {
        payload = "";
      }
    }
    channel.postMessage({ type: "send", id: this._id, data: payload });
  };
  TabootSocket.prototype.close = function () {
    this.readyState = 2;
    channel.postMessage({ type: "close", id: this._id });
  };
  window.WebSocket = TabootSocket;
})();
