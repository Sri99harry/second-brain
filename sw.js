const CACHE = "second-brain-v6";

const PRECACHE = [
  "./",
  "./index.html",
  "./css/tokens.css",
  "./css/app.css",
  "./css/media.css",
  "./js/app.js",
  "./js/store.js",
  "./js/parser.js",
  "./js/router.js",
  "./js/rows.js",
  "./js/seed.js",
  "./js/util.js",
  "./js/agent.js",
  "./js/media.js",
  "./js/media-sheet.js",
  "./js/catalog.js",
  "./js/views/home.js",
  "./js/views/search.js",
  "./js/views/shelves.js",
  "./js/views/tags.js",
  "./js/views/node.js",
  "./js/views/settings.js",
  "./manifest.webmanifest",
  "./icons/app.svg",
  "./icons/app-192.png",
  "./icons/app-512.png",
  "./icons/apple-touch-icon.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .catch(() => {})
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  const fresh = new Request(request.url, {
    cache: "no-cache",
    credentials: "same-origin",
    mode: request.mode === "navigate" ? "same-origin" : request.mode,
    headers: request.headers,
  });

  event.respondWith(
    fetch(fresh)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
        }
        return response;
      })
      .catch(() =>
        caches
          .match(request)
          .then((hit) => hit || (request.mode === "navigate" ? caches.match("./index.html") : undefined))
          .then((hit) => hit || Response.error()),
      ),
  );
});
