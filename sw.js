const CACHE = "second-brain-v71";

const PRECACHE = [
  "./",
  "./index.html",
  "./css/tokens.css",
  "./css/app.css",
  "./css/media.css",
  "./css/lock.css",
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
  "./js/cinema-lib.js",
  "./js/books-lib.js",
  "./js/playlists-lib.js",
  "./js/books-bulk.js",
  "./js/para.js",
  "./js/link-lib.js",
  "./js/notion-import.js",
  "./js/tmdb-bulk.js",
  "./js/firebase-config.js",
  "./js/firebase.js",
  "./js/sync-core.js",
  "./js/sync.js",
  "./js/auth-gate.js",
  "./js/brain-renderer.js",
  "./js/holo-lib.js",
  "./js/projector-renderer.js",
  "./js/book-renderer.js",
  "./js/portal-stage.js",
  "./js/vendor/three.module.min.js",
  "./js/vendor/GLTFLoader.js",
  "./js/vendor/BufferGeometryUtils.js",
  "./js/vendor/SkeletonUtils.js",
  "./assets/models/brain.glb",
  "./js/audio.js",
  "./js/views/brain.js",
  "./js/views/home.js",
  "./js/views/search.js",
  "./js/views/projects.js",
  "./js/views/shelves.js",
  "./js/views/cinema.js",
  "./js/views/media-detail.js",
  "./js/views/cinema-panel.js",
  "./js/views/books.js",
  "./js/views/books-panel.js",
  "./js/views/books-fill.js",
  "./js/views/playlists.js",
  "./js/views/tags.js",
  "./js/views/node.js",
  "./js/views/triage.js",
  "./js/views/settings.js",
  "./js/views/notion-card.js",
  "./js/views/tmdb-fill.js",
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

// The Firebase modules are pinned by version, so they are safe to keep forever:
// caching them is what lets a signed-in device open the app with no connection.
const FIREBASE_CDN = /^https:\/\/www\.gstatic\.com\/firebasejs\/13\.4\.0\//;

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);

  if (FIREBASE_CDN.test(url.href)) {
    event.respondWith(
      caches.open(CACHE).then((cache) =>
        cache.match(request).then(
          (hit) =>
            hit ||
            fetch(request).then((response) => {
              if (response.ok) cache.put(request, response.clone()).catch(() => {});
              return response;
            }),
        ),
      ),
    );
    return;
  }

  if (url.origin !== self.location.origin) return;

  // Navigations stay network-first (with the cache as offline fallback) so a
  // deploy is picked up on the next visit. Everything static — the vendored
  // Three build, the brain model, CSS/JS, icons — is served cache-first and
  // revalidated in the background: repeat loads never wait on the network.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) revalidate(event, request, response);
          return response;
        })
        .catch(() =>
          caches
            .match(request)
            .then((hit) => hit || caches.match("./index.html"))
            .then((hit) => hit || Response.error()),
        ),
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((hit) => {
      const network = fetch(request)
        .then((response) => {
          if (response.ok) revalidate(event, request, response);
          return response;
        })
        .catch(() => hit || Response.error());
      return hit || network;
    }),
  );
});

function revalidate(event, request, response) {
  const put = caches
    .open(CACHE)
    .then((cache) => cache.put(request, response.clone()))
    .catch(() => {});
  if (event && typeof event.waitUntil === "function") event.waitUntil(put);
}
