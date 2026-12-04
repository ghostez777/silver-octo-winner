self.__uv$config = {
  prefix: "/service/",
  bare: "BACKEND_URL",
  encodeUrl: function (url) {
    return encodeURIComponent(url);
  },
  decodeUrl: function (url) {
    return decodeURIComponent(url);
  },
  handler: "/proxy/uv/uv.handler.js",
  client: "/proxy/uv/uv-client.js",
  bundle: "/proxy/uv/uv.bundle.js",
  config: "/proxy/uv/uv.config.js",
  sw: "/proxy/uv/uv-sw.js"
};
