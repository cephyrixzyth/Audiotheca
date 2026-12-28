/* Audiotheca service worker: lets the web app be installed and open without a network.
 *
 * Only the app itself is cached: the page shell and the hashed files under
 * /assets/. API calls, songs, covers, share links and anything signed in are
 * never cached, so nothing private is kept on the device.
 */
const SHELL = "audiotheca-shell-v1";
const ASSETS = "audiotheca-assets-v1";
const PRECACHE = ["/", "/manifest.webmanifest", "/favicon.png", "/logo.png", "/boot-theme.js", "/icons/pwa-192.png"];
const NEVER = /^\/(api|rest|share|cast|dlna)\//;

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(SHELL).then((cache) => cache.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL && k !== ASSETS).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || NEVER.test(url.pathname) || request.headers.has("range")) return;

  // Pages: network first, the cached shell when offline.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            void caches.open(SHELL).then((cache) => cache.put("/", copy));
          }
          return response;
        })
        .catch(() => caches.match("/").then((hit) => hit || Response.error())),
    );
    return;
  }

  // Hashed build files never change: cache first.
  if (url.pathname.startsWith("/assets/") || url.pathname.startsWith("/icons/") || url.pathname.startsWith("/audio-worklets/")) {
    event.respondWith(
      caches.open(ASSETS).then((cache) =>
        cache.match(request).then((hit) =>
          hit || fetch(request).then((response) => {
            if (response.ok && response.type === "basic") void cache.put(request, response.clone());
            return response;
          })),
      ),
    );
  }
});
