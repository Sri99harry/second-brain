const SW_CLIENT_VERSION = 82;
const SW_BUILD_ID = "cinema-offline-artwork-6dc2be2-v82";
const CACHE = "second-brain-cinema-offline-artwork-6dc2be2-v82";
const FIREBASE_CACHE = "second-brain-firebase-13.4.0";
const FIREBASE_CDN = /^https:\/\/www\.gstatic\.com\/firebasejs\/13\.4\.0\//;
const SDK_MODULES = ["app", "auth", "firestore"].map(name =>
  "https://www.gstatic.com/firebasejs/13.4.0/firebase-" + name + ".js");
const PRECACHE = [
  // Bundled artwork must be available on the first offline Cinema visit.
  "./assets/cinema-categories/actors-world.webp",
  "./assets/cinema-categories/adaptations.webp",
  "./assets/cinema-categories/analytics.webp",
  "./assets/cinema-categories/best-of-cinema.webp",
  "./assets/cinema-categories/characters-world.webp",
  "./assets/cinema-categories/directors-world.webp",
  "./assets/cinema-categories/formats.webp",
  "./assets/cinema-categories/genres.webp",
  "./assets/cinema-categories/languages.webp",
  "./assets/cinema-categories/the-art-of-cinema.webp",
  "./assets/cinema-categories/world-cinema.webp",
  "./assets/cinema-categories/writers-world.webp",
  "./assets/cinema-entrance-hall.webp",
  "./assets/cinema-formats/documentaries.webp",
  "./assets/cinema-formats/documentary-series.webp",
  "./assets/cinema-formats/miniseries.webp",
  "./assets/cinema-formats/movies.webp",
  "./assets/cinema-formats/sitcoms.webp",
  "./assets/cinema-formats/web-series.webp",
  "./assets/cinema-fonts/manrope.woff2",
  "./assets/cinema-fonts/spacegrotesk.woff2",
  "./assets/models/brain.glb",
  "./cinema-library-demo/library-lib.js",
  "./cinema-library-demo/library.css",
  "./css/app.css",
  "./css/cinema/achievements.css",
  "./css/cinema/analytics.css",
  "./css/cinema/art.css",
  "./css/cinema/best-of-cinema.css",
  "./css/cinema/characters.css",
  "./css/cinema/cinema-detail.css",
  "./css/cinema/integration.css",
  "./css/cinema/journal.css",
  "./css/cinema/people.css",
  "./css/cinema/premium.css",
  "./css/cinema/rating-editor.css",
  "./css/cinema/relationships.css",
  "./css/cinema/stage2.css",
  "./css/cinema/upcoming.css",
  "./css/cinema/viewing-history.css",
  "./css/lock.css",
  "./css/media.css",
  "./css/tokens.css",
  "./icons/app-192.png",
  "./icons/app-512.png",
  "./icons/app.svg",
  "./icons/apple-touch-icon.png",
  "./index.html",
  "./js/agent.js",
  "./js/app.js",
  "./js/audio.js",
  "./js/auth-gate.js",
  "./js/book-renderer.js",
  "./js/books-bulk.js",
  "./js/books-lib.js",
  "./js/brain-renderer.js",
  "./js/catalog.js",
  "./js/cinema-categories.js",
  "./js/cinema-entrance.js",
  "./js/cinema-lib.js",
  "./js/cinema-library-adapter.js",
  "./js/cinema/format-scope.js",
  "./js/cinema/achievements/model.js",
  "./js/cinema/achievements/view.js",
  "./js/cinema/analytics-adapter.js",
  "./js/cinema/analytics/analytics.js",
  "./js/cinema/analytics/view.js",
  "./js/cinema/art/art.js",
  "./js/cinema/art/model.js",
  "./js/cinema/characters/characters.js",
  "./js/cinema/characters/model.js",
  "./js/cinema/cinema-detail.js",
  "./js/cinema/journal/journal.js",
  "./js/cinema/journal/model.js",
  "./js/cinema/people.js",
  "./js/cinema/landing.js",
  "./js/cinema/add-title.js",
  "./js/cinema/dialog.js",
  "./js/cinema/manage-formats.js",
  "./js/cinema/title-creation.js",
  "./js/cinema/ratings/best-of-cinema-view.js",
  "./js/cinema/ratings/best-of-cinema.js",
  "./js/cinema/ratings/preview-store.js",
  "./js/cinema/ratings/rating-editor.js",
  "./js/cinema/ratings/rating-engine.js",
  "./js/cinema/ratings/rating-rubric.js",
  "./js/cinema/ratings/viewing-engine.js",
  "./js/cinema/ratings/viewing-history-view.js",
  "./js/cinema/relationships/model.js",
  "./js/cinema/relationships/view.js",
  "./js/cinema/sync-records.js",
  "./js/cinema/cloud-contract.js",
  "./js/cinema/merge-candidate.js",
  "./js/cinema/sync-transport.js",
  "./js/cinema/upcoming/model.js",
  "./js/cinema/upcoming/view.js",
  "./js/firebase-config.js",
  "./js/firebase.js",
  "./js/holo-lib.js",
  "./js/link-lib.js",
  "./js/media-sheet.js",
  "./js/media.js",
  "./js/notion-import.js",
  "./js/para.js",
  "./js/parser.js",
  "./js/playlists-lib.js",
  "./js/portal-stage.js",
  "./js/router.js",
  "./js/rows.js",
  "./js/seed.js",
  "./js/storage-coordination.js",
  "./recovery-corrections/recovery-authority.mjs",
  "./recovery-corrections/recovery-document.mjs",
  "./recovery-corrections/recovery-handoff.mjs",
  "./recovery-corrections/recovery-journal.mjs",
  "./recovery-corrections/recovery-manifest.mjs",
  "./recovery-corrections/recovery-publication.mjs",
  "./backup-corrections/backup-format.mjs",
  "./backup-corrections/backup-plan.mjs",
  "./backup-corrections/destination-capture.mjs",
  "./backup-corrections/restore-preview.mjs",
  "./js/backup-preview.js",
  "./js/backup-export.js",
  "./backup-corrections/backup-export.mjs",
  "./js/store.js",
  "./js/sync-core.js",
  "./js/sync-settlement.js",
  "./js/sync.js",
  "./js/cinema/metadata.js",
  "./js/views/cinema-metadata.js",
  "./js/tmdb-bulk.js",
  "./js/tmdb-enrichment.js",
  "./js/tmdb-refresh-guard.js",
  "./js/upgrade-coordinator.js",
  "./js/util.js",
  "./js/vendor/BufferGeometryUtils.js",
  "./js/vendor/GLTFLoader.js",
  "./js/vendor/SkeletonUtils.js",
  "./js/vendor/three.module.min.js",
  "./js/version-check.js",
  "./js/views/books-fill.js",
  "./js/views/books-panel.js",
  "./js/views/books.js",
  "./js/views/brain.js",
  "./js/views/cinema-achievements-page.js",
  "./js/views/cinema-analytics-page.js",
  "./js/views/cinema-art-page.js",
  "./js/views/cinema-best-of-page.js",
  "./js/views/cinema-characters-page.js",
  "./js/views/cinema-journal-page.js",
  "./js/views/cinema-library.js",
  "./js/views/cinema-panel.js",
  "./js/views/cinema-people-page.js",
  "./js/views/cinema-rating-page.js",
  "./js/views/cinema-relationships-page.js",
  "./js/views/cinema-title-page.js",
  "./js/views/cinema-upcoming-page.js",
  "./js/views/cinema.js",
  "./js/views/home.js",
  "./js/views/media-detail.js",
  "./js/views/node.js",
  "./js/views/notion-card.js",
  "./js/views/playlists.js",
  "./js/views/projects.js",
  "./js/views/search.js",
  "./js/views/settings.js",
  "./js/views/shelves.js",
  "./js/views/tags.js",
  "./js/views/tmdb-fill.js",
  "./js/views/triage.js",
  "./manifest.webmanifest",
];
const shell = new Set(PRECACHE.map(path => new URL(path, self.registration.scope).href));

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // One atomic batch, no HTTP-cache fallback to files from a previous build.
    await cache.addAll(PRECACHE.map(path => new Request(new URL(path, self.registration.scope), { cache: "reload" })));
    const html = await (await cache.match("./index.html")).text();
    if (!html.includes('name="sb-build" content="' + SW_BUILD_ID + '"')) throw Error("Shell version mismatch");
    // The first visit can load the SDK before a worker controls the page.
    // Finish its pinned offline cache before allowing this build to activate.
    const sdk = await caches.open(FIREBASE_CACHE);
    const old = (await caches.keys()).includes("second-brain-v74") && await caches.open("second-brain-v74");
    const missing = [];
    for (const url of SDK_MODULES) {
      if (await sdk.match(url)) continue;
      const cached = old && await old.match(url);
      if (cached?.ok) await sdk.put(url, cached);
      else missing.push(url);
    }
    if (missing.length) await sdk.addAll(missing);
  })());
});

self.addEventListener("message", event => {
  if (event.data?.type === "GET_VERSION") {
    event.ports[0]?.postMessage({ buildId: SW_BUILD_ID, clientVersion: SW_CLIENT_VERSION, cacheName: CACHE });
  }
  if (event.data?.type === "SKIP_WAITING" && event.source?.id) {
    event.waitUntil((async () => {
      const clients = (await self.clients.matchAll({ type: "window", includeUncontrolled: true }))
        .filter(client => client.url.startsWith(self.registration.scope));
      if (!clients.some(client => client.id === event.source.id)) return;
      if (clients.some(client => client.id !== event.source.id)) {
        event.source.postMessage({ type: "OTHER_CLIENTS" });
        return;
      }
      await self.skipWaiting();
    })());
  }
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    // Do not remove unrelated caches or another worker's installing bucket.
    await caches.delete("second-brain-v74");
    await caches.delete("second-brain-v75-m01");
    await caches.delete("second-brain-v76-m03");
    await caches.delete("second-brain-v77-m03");
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  if (FIREBASE_CDN.test(request.url)) {
    event.respondWith((async () => {
      const sdk = await caches.open(FIREBASE_CACHE);
      const hit = await sdk.match(request);
      if (hit) return hit;
      const response = await fetch(request);
      if (response.ok) await sdk.put(request, response.clone()).catch(() => {});
      return response;
    })());
    return;
  }
  const url = new URL(request.url);
  if (!url.href.startsWith(self.registration.scope)) return;
  const navigation = request.mode === "navigate" &&
    [self.registration.scope, new URL("./index.html", self.registration.scope).href].includes(url.origin + url.pathname);
  if (!navigation && !shell.has(url.href)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(navigation ? "./index.html" : request);
    return hit || Response.error();
  })());
});
