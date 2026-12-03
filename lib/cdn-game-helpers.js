/*
 * GameHub CDN game helpers
 * ------------------------
 * Some games are a small page on this site whose files come from a CDN
 * (set with <base href="https://cdn.jsdelivr.net/...">). Include this script
 * BEFORE the <base> element. It fixes what breaks when a game's files are on
 * another website:
 *
 *  - Images/media drawn into WebGL or a canvas are requested with CORS, so the
 *    canvas is not "tainted" (black screen).
 *  - Workers are started from a same-origin blob that loads the real script,
 *    because browsers refuse cross-origin Worker URLs.
 *  - jQuery's X-Requested-With header is dropped for CDN requests (the CDN's
 *    CORS rules refuse it).
 *  - Offline service workers are skipped (they cannot run from a CDN).
 *  - GameParts.serve({ "Build/x.wasm": ["Build/x.wasm.part1", ...] }) joins
 *    files that were split into parts (the CDN refuses files over 20 MB) and
 *    hands the joined file to the game's fetch / XMLHttpRequest.
 *  - GameLoader.unity()/expect() are accepted (no-ops) for pages that call them.
 */
(function () {
  "use strict";

  var baseOrigin = function () {
    try { return new URL(document.baseURI).origin; } catch (e) { return location.origin; }
  };
  var onCdn = function (url) {
    try {
      var origin = new URL(url, document.baseURI).origin;
      return origin !== location.origin && origin === baseOrigin();
    } catch (e) {
      return false;
    }
  };

  // Images and media: ask for CORS.
  [window.HTMLImageElement, window.HTMLMediaElement].forEach(function (El) {
    if (!El) return;
    var desc = Object.getOwnPropertyDescriptor(El.prototype, "src");
    if (!desc || !desc.set) return;
    Object.defineProperty(El.prototype, "src", {
      configurable: true,
      enumerable: desc.enumerable,
      get: function () { return desc.get.call(this); },
      set: function (value) {
        try {
          if (this.crossOrigin === null && !/^(data|blob):/i.test(String(value)) && onCdn(value)) {
            this.crossOrigin = "anonymous";
          }
        } catch (e) {}
        desc.set.call(this, value);
      }
    });
  });

  // Service workers cannot be registered from a CDN.
  try {
    if (navigator.serviceWorker) {
      navigator.serviceWorker.register = function () {
        return Promise.reject(new Error("Service worker disabled by GameHub"));
      };
    }
  } catch (e) {}

  /* ------------------------------ split files ----------------------------- */

  var served = new Map(); // absolute URL (no query) -> function returning Promise<blob URL>
  var TYPES = { wasm: "application/wasm", js: "text/javascript", json: "application/json" };
  var MIRRORS = ["fastly.jsdelivr.net", "gcore.jsdelivr.net"];

  function keyOf(input) {
    try {
      var url = new URL((input && input.url) || input, document.baseURI);
      return url.origin + url.pathname;
    } catch (e) {
      return "";
    }
  }

  function download(part) {
    var url = new URL(part, document.baseURI);
    var list = [url.href];
    if (url.hostname === "cdn.jsdelivr.net") {
      MIRRORS.forEach(function (host) { var m = new URL(url.href); m.hostname = host; list.push(m.href); });
    }
    var attempt = function (i) {
      return fetch(list[i]).then(function (res) {
        if (!res.ok) throw new Error("Failed to load " + part + ": " + res.status);
        return res.blob();
      }).then(function (blob) {
        if (blob.size > 1024) return blob;
        return blob.text().then(function (text) {
          if (/^\d{3}: /.test(text)) throw new Error("CDN error page for " + part);
          return blob;
        });
      }).catch(function (error) {
        if (i + 1 < list.length) return attempt(i + 1);
        throw error;
      });
    };
    return attempt(0);
  }

  function serve(map, lazy) {
    Object.keys(map || {}).forEach(function (file) {
      var parts = map[file];
      var ext = file.split(".").pop().toLowerCase();
      var promise = null;
      var get = function () {
        if (!promise) {
          promise = Promise.all(parts.map(download)).then(function (blobs) {
            return URL.createObjectURL(new Blob(blobs, { type: TYPES[ext] || "application/octet-stream" }));
          });
        }
        return promise;
      };
      served.set(keyOf(file), get);
      if (!lazy) get().catch(function (e) { console.warn("[GameHub] Could not load", file, e); });
    });
  }

  var nativeFetch = window.fetch && window.fetch.bind(window);
  if (nativeFetch) {
    window.fetch = function (input, init) {
      var get = served.get(keyOf(input));
      if (!get) return nativeFetch(input, init);
      return get().then(function (blobUrl) { return nativeFetch(blobUrl); });
    };
  }

  var xhr = window.XMLHttpRequest && window.XMLHttpRequest.prototype;
  if (xhr) {
    var open = xhr.open;
    var send = xhr.send;
    var setHeader = xhr.setRequestHeader;
    xhr.open = function (method, url) {
      this.__ghOnCdn = onCdn(url);
      this.__ghServed = served.get(keyOf(url)) || null;
      this.__ghOpenArgs = Array.prototype.slice.call(arguments);
      return open.apply(this, arguments);
    };
    xhr.setRequestHeader = function (name, value) {
      if (this.__ghOnCdn && /^x-requested-with$/i.test(name)) return;
      return setHeader.call(this, name, value);
    };
    xhr.send = function (body) {
      var self = this;
      var get = this.__ghServed;
      if (!get) return send.call(this, body);
      get().then(function (blobUrl) {
        var args = self.__ghOpenArgs.slice();
        args[1] = blobUrl;
        open.apply(self, args);
        send.call(self, body);
      }, function () {
        send.call(self, body);
      });
    };
  }

  /* -------------------------------- workers ------------------------------- */

  var NativeWorker = window.Worker;
  if (NativeWorker) {
    var classic = function (href) {
      return "var __base = " + JSON.stringify(href) + ";\n" +
        "var __at = function (u) { return typeof u === 'string' ? new URL(u, __base).href : u; };\n" +
        "var __imp = self.importScripts.bind(self);\n" +
        "self.importScripts = function () { return __imp.apply(self, Array.prototype.map.call(arguments, __at)); };\n" +
        "var __fetch = self.fetch && self.fetch.bind(self);\n" +
        "if (__fetch) self.fetch = function (i, o) { return __fetch(__at(i), o); };\n" +
        "if (self.XMLHttpRequest) { var __open = XMLHttpRequest.prototype.open;\n" +
        "  XMLHttpRequest.prototype.open = function (m, u) { var a = Array.prototype.slice.call(arguments); a[1] = __at(u); return __open.apply(this, a); }; }\n" +
        "importScripts(__base);";
    };
    var Wrapped = function (url, options) {
      var script;
      try { script = new URL(url, document.baseURI); } catch (e) { script = null; }
      if (script && script.origin !== location.origin && /^https?:$/.test(script.protocol)) {
        var source = options && options.type === "module"
          ? "import " + JSON.stringify(script.href) + ";"
          : classic(script.href);
        url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
      }
      return new NativeWorker(url, options);
    };
    Wrapped.prototype = NativeWorker.prototype;
    window.Worker = Wrapped;
  }

  window.GameParts = { serve: function (map) { serve(map, false); }, lazy: function (map) { serve(map, true); } };
  window.GameLoader = window.GameLoader || { unity: function () {}, expect: function () {}, download: download };
})();
