import {installTestLocks} from "./fixture-tests/storage-lock-fixture.mjs";
// Stage 8A regression tests: TMDB asynchronous refresh data-loss races.
// Scenarios 1–5 are the candidate's deterministic tests (Antigravity), preserved
// verbatim except for the import path (the guard now lives in js/).
// "Application integration" scenarios at the bottom run the real app entry
// points (js/tmdb-bulk.js startFill with the real store and real save) against
// mocked TMDB responses.
//
// NOTE: this file was authored for tests/ but the tests directory denies new
// file creation to this process (ACL: no modify right for new files). It runs
// from the repository root instead: node --test --test-isolation=none tests-tmdb-corrections.test.mjs
import test from "node:test";
import assert from "node:assert/strict";

import {
  applyManualTmdbPick,
  createTmdbCoordinator,
  runSafeBulkFill,
} from "./js/tmdb-refresh-guard.js";

function createTestStore(initialNodes = []) {
  const map = new Map(initialNodes.map((n) => [n.id, JSON.parse(JSON.stringify(n))]));
  const deletedIds = new Set();
  let storageOk = true;
  let blockSaveOnActiveMarker = false;

  return {
    getNode: (id) => (map.has(id) ? JSON.parse(JSON.stringify(map.get(id))) : null),
    isDeleted: (id) => deletedIds.has(id),
    setStorageOk: (ok) => { storageOk = ok; },
    setBlockMarker: (flag) => { blockSaveOnActiveMarker = flag; },
    editMeta: (id, patch) => {
      const cur = map.get(id);
      if (!cur) return null;
      const next = { ...cur, ...patch, meta: { ...(cur.meta ?? {}), ...(patch.meta ?? {}) } };
      map.set(id, next);
      return next;
    },
    deleteTitle: (id) => {
      map.delete(id);
      deletedIds.add(id);
    },
    commit: (patch) => {
      if (!storageOk || blockSaveOnActiveMarker) return null;
      const cur = map.get(patch.id);
      // Mirrors store.js: if a caller did not guard against deletion, save()
      // would recreate `patch.id`! Tests assert `commit` is never even called
      // for deleted records, AND test refused commit returns null.
      const next = cur
        ? { ...cur, ...patch, meta: patch.meta }
        : { id: patch.id, type: patch.type ?? "movie", title: "Recreated", meta: patch.meta };
      map.set(patch.id, next);
      return next;
    },
    isStorageOk: () => storageOk,
    hasLive: (id) => map.has(id),
  };
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("Scenario 1: Personal metadata edited while TMDB request is pending is preserved", async () => {
  const store = createTestStore([
    {
      id: "m1",
      type: "movie",
      title: "Dune",
      meta: { status: "Yet to Watch", rating: null, notes: "", formatId: "" },
    },
  ]);

  const gate = deferred();
  const fillPromise = runSafeBulkFill({
    queueIds: ["m1"],
    getNode: store.getNode,
    isDeleted: store.isDeleted,
    matchTitle: async () => ({ match: { id: "tmdb-438631", mediaType: "movie", title: "Dune" } }),
    detail: async () => {
      await gate.promise;
      return {
        tmdbId: 438631,
        mediaType: "movie",
        type: "movie",
        poster: "https://img/dune.jpg",
        genres: ["Sci-Fi"],
        overview: "Desert epic.",
        // Even if an upstream detail payload accidentally carried personal keys,
        // PROTECTED_META_KEYS prevents overwriting them.
        status: "Done",
        rating: 1,
      };
    },
    commit: store.commit,
    isStorageOk: store.isStorageOk,
  });

  // User edits personal metadata while TMDB detail request is pending:
  store.editMeta("m1", {
    meta: {
      status: "Watched",
      rating: 9,
      ratingLabel: "9/10",
      formatId: "fmt-imax",
      industries: ["Hollywood"],
      favorite: true,
      notes: "Loved the sound design.",
      poster: "https://custom/my-poster.jpg", // explicit user poster added while pending
    },
  });

  gate.resolve();
  const summary = await fillPromise;
  assert.equal(summary.matched, 1);

  const live = store.getNode("m1");
  assert.equal(live.meta.status, "Watched");
  assert.equal(live.meta.rating, 9);
  assert.equal(live.meta.ratingLabel, "9/10");
  assert.equal(live.meta.formatId, "fmt-imax");
  assert.deepEqual(live.meta.industries, ["Hollywood"]);
  assert.equal(live.meta.favorite, true);
  assert.equal(live.meta.notes, "Loved the sound design.");
  // User-filled poster survived (fill-only-when-blank on latest) while empty TMDB fields filled:
  assert.equal(live.meta.poster, "https://custom/my-poster.jpg");
  assert.deepEqual(live.meta.genres, ["Sci-Fi"]);
  assert.equal(live.meta.tmdbId, 438631);
});

test("Scenario 2: Title deleted while TMDB matched or unmatched request is pending is never recreated", async () => {
  const store = createTestStore([
    { id: "m-del-match", type: "movie", title: "Gone Film", meta: { status: "Yet to Watch" } },
    { id: "m-del-unmatch", type: "movie", title: "Obscure Film", meta: { status: "Yet to Watch" } },
  ]);

  const gateMatch = deferred();
  const gateUnmatch = deferred();
  let commitCalls = 0;

  const fillPromise = runSafeBulkFill({
    queueIds: ["m-del-match", "m-del-unmatch"],
    getNode: store.getNode,
    isDeleted: store.isDeleted,
    matchTitle: async (node) => {
      if (node.id === "m-del-match") {
        await gateMatch.promise;
        return { match: { id: 99, mediaType: "movie", title: "Gone Film" } };
      }
      await gateUnmatch.promise;
      return null; // delayed unmatched
    },
    detail: async () => ({ tmdbId: 99, mediaType: "movie", type: "movie", poster: "p.jpg" }),
    commit: (patch) => {
      commitCalls += 1;
      return store.commit(patch);
    },
  });

  // Delete both titles while their requests are pending:
  store.deleteTitle("m-del-match");
  gateMatch.resolve();
  store.deleteTitle("m-del-unmatch");
  gateUnmatch.resolve();

  const summary = await fillPromise;
  assert.equal(commitCalls, 0);
  assert.equal(store.hasLive("m-del-match"), false);
  assert.equal(store.hasLive("m-del-unmatch"), false);
  assert.equal(summary.matched, 0);
  assert.equal(summary.unmatched.length, 0);
  assert.deepEqual(
    summary.skipped.map((s) => s.reason),
    ["deleted", "deleted-or-ineligible"],
  );
});

test("Scenario 3: Title identity or TMDB association changed during pending request rejects stale fill", async () => {
  const store = createTestStore([
    { id: "m-ren", type: "movie", title: "Dune", meta: { year: 1984 } },
    { id: "m-tmdb", type: "movie", title: "Heat", meta: { year: 1995 } },
    { id: "m-retype", type: "movie", title: "Notebook Entry", meta: {} },
  ]);

  const entered = { "m-ren": deferred(), "m-tmdb": deferred(), "m-retype": deferred() };
  const release = { "m-ren": deferred(), "m-tmdb": deferred(), "m-retype": deferred() };

  const fillPromise = runSafeBulkFill({
    queueIds: ["m-ren", "m-tmdb", "m-retype"],
    getNode: store.getNode,
    isDeleted: store.isDeleted,
    matchTitle: async (node) => ({ match: { id: node.id, mediaType: "movie", title: node.title } }),
    detail: async (match) => {
      entered[match.id].resolve();
      await release[match.id].promise;
      if (match.id === "m-ren") return { tmdbId: 841, mediaType: "movie", type: "movie", overview: "1984 Lynch Dune" };
      if (match.id === "m-tmdb") return { tmdbId: 949, mediaType: "movie", type: "movie", overview: "Wrong stale Heat" };
      return { tmdbId: 555, mediaType: "movie", type: "movie", overview: "Should not apply to note" };
    },
    commit: store.commit,
  });

  // 1) Title renamed while request is in flight:
  await entered["m-ren"].promise;
  store.editMeta("m-ren", { title: "Arrival" });
  release["m-ren"].resolve();

  // 2) User manually picks a specific TMDB ID while bulk is pending:
  await entered["m-tmdb"].promise;
  store.editMeta("m-tmdb", { meta: { tmdbId: 123456, overview: "User chosen version" } });
  release["m-tmdb"].resolve();

  // 3) User changes node type away from Cinema to note:
  await entered["m-retype"].promise;
  store.editMeta("m-retype", { type: "note" });
  release["m-retype"].resolve();

  const summary = await fillPromise;
  assert.equal(summary.matched, 0);
  assert.deepEqual(
    summary.skipped.map((s) => s.reason),
    ["identity-changed", "tmdb-changed", "not-cinema"],
  );
  assert.equal(store.getNode("m-ren").meta.tmdbId, undefined);
  assert.equal(store.getNode("m-tmdb").meta.tmdbId, 123456);
  assert.equal(store.getNode("m-tmdb").meta.overview, "User chosen version");
  assert.equal(store.getNode("m-retype").meta.overview, undefined);
});

test("Scenario 4: Overlapping refresh requests (manual vs manual, bulk vs manual) let latest win", async () => {
  const store = createTestStore([
    { id: "m-ov", type: "movie", title: "Solaris", meta: {} },
  ]);
  const coordinator = createTmdbCoordinator();

  const slowManualA = deferred();
  const fastManualB = deferred();

  // Request A starts first (older, slower):
  const reqA = applyManualTmdbPick({
    titleId: "m-ov",
    pick: { tmdbId: 593, mediaType: "movie", title: "Solaris (1972)" },
    replace: true,
    getNode: store.getNode,
    isDeleted: store.isDeleted,
    coordinator,
    detail: async () => {
      await slowManualA.promise;
      return { tmdbId: 593, mediaType: "movie", type: "movie", year: 1972, overview: "1972 Tarkovsky" };
    },
    commit: store.commit,
  });

  // Request B starts immediately after (newer, faster):
  const reqB = applyManualTmdbPick({
    titleId: "m-ov",
    pick: { tmdbId: 2103, mediaType: "movie", title: "Solaris (2002)" },
    replace: true,
    getNode: store.getNode,
    isDeleted: store.isDeleted,
    coordinator,
    detail: async () => {
      await fastManualB.promise;
      return { tmdbId: 2103, mediaType: "movie", type: "movie", year: 2002, overview: "2002 Soderbergh" };
    },
    commit: store.commit,
  });

  fastManualB.resolve();
  const resB = await reqB;
  slowManualA.resolve();
  const resA = await reqA;

  assert.equal(resB.applied, true);
  assert.equal(resA.applied, false);
  assert.equal(resA.reason, "superseded");
  assert.equal(store.getNode("m-ov").meta.tmdbId, 2103);
  assert.equal(store.getNode("m-ov").meta.year, 2002);

  // Now test bulk fill overlapping with a manual pick using the shared coordinator:
  const store2 = createTestStore([{ id: "m-bm", type: "movie", title: "Vertigo", meta: {} }]);
  const coord2 = createTmdbCoordinator();
  const bulkGate = deferred();

  const bulkRun = runSafeBulkFill({
    queueIds: ["m-bm"],
    getNode: store2.getNode,
    isDeleted: store2.isDeleted,
    coordinator: coord2,
    matchTitle: async () => ({ match: { tmdbId: 426, mediaType: "movie", title: "Vertigo" } }),
    detail: async () => {
      await bulkGate.promise;
      return { tmdbId: 426, mediaType: "movie", type: "movie", overview: "Bulk stale" };
    },
    commit: store2.commit,
  });

  // Wait a microtask so bulk enters `detail`
  await Promise.resolve();
  await Promise.resolve();

  const manualRes = await applyManualTmdbPick({
    titleId: "m-bm",
    pick: { tmdbId: 7777, mediaType: "movie", title: "Manual Pick" },
    replace: true,
    getNode: store2.getNode,
    isDeleted: store2.isDeleted,
    coordinator: coord2,
    detail: async () => ({ tmdbId: 7777, mediaType: "movie", type: "movie", overview: "Manual winner" }),
    commit: store2.commit,
  });
  bulkGate.resolve();
  const bulkSummary = await bulkRun;

  assert.equal(manualRes.applied, true);
  assert.equal(bulkSummary.matched, 0);
  assert.equal(bulkSummary.skipped[0].reason, "superseded");
  assert.equal(store2.getNode("m-bm").meta.tmdbId, 7777);
  assert.equal(store2.getNode("m-bm").meta.overview, "Manual winner");
});

test("Scenario 5: Delayed unmatched, retry, transient failure, and refused save handling", async () => {
  const store = createTestStore([
    { id: "m-unmatch", type: "movie", title: "Unknown Title", meta: { notes: "Initial note" } },
    { id: "m-retry", type: "movie", title: "Retry Title", meta: { tmdbChecked: true, status: "Watched", rating: 8 } },
    { id: "m-fail", type: "movie", title: "Flaky Title", meta: { notes: "Keep me" } },
    { id: "m-refused", type: "movie", title: "Blocked Title", meta: {} },
  ]);

  // 1) Delayed unmatched merges tmdbChecked onto latest personal notes:
  const unmatchGate = deferred();
  const unmatchRun = runSafeBulkFill({
    queueIds: ["m-unmatch"],
    getNode: store.getNode,
    matchTitle: async () => {
      await unmatchGate.promise;
      return null;
    },
    detail: async () => null,
    commit: store.commit,
  });
  store.editMeta("m-unmatch", { meta: { notes: "Edited while searching" } });
  unmatchGate.resolve();
  const unmatchRes = await unmatchRun;
  assert.deepEqual(unmatchRes.unmatched, ["Unknown Title"]);
  assert.equal(store.getNode("m-unmatch").meta.notes, "Edited while searching");
  assert.equal(store.getNode("m-unmatch").meta.tmdbChecked, true);

  // 2) Retry clears tmdbChecked from live record, preserves status/rating, and matches:
  const retryRes = await runSafeBulkFill({
    queueIds: ["m-retry"],
    retry: true,
    getNode: store.getNode,
    matchTitle: async () => ({ match: { tmdbId: 333, mediaType: "movie", title: "Retry Title" } }),
    detail: async () => ({ tmdbId: 333, mediaType: "movie", type: "movie", poster: "retry.jpg" }),
    commit: store.commit,
  });
  assert.equal(retryRes.matched, 1);
  assert.equal(store.getNode("m-retry").meta.tmdbId, 333);
  assert.equal(store.getNode("m-retry").meta.status, "Watched");
  assert.equal(store.getNode("m-retry").meta.rating, 8);

  // 3) Transient network error leaves tmdbChecked unset and personal notes intact:
  const failRes = await runSafeBulkFill({
    queueIds: ["m-fail"],
    getNode: store.getNode,
    matchTitle: async () => {
      throw new Error("Network timeout");
    },
    detail: async () => null,
    commit: store.commit,
  });
  assert.equal(failRes.failed, 1);
  assert.equal(store.getNode("m-fail").meta.tmdbChecked, undefined);
  assert.equal(store.getNode("m-fail").meta.notes, "Keep me");

  // 4) Refused save (e.g. quota failure or active deletion marker) does not increment matched:
  store.setBlockMarker(true);
  const refusedRes = await runSafeBulkFill({
    queueIds: ["m-refused"],
    getNode: store.getNode,
    matchTitle: async () => ({ match: { tmdbId: 444, mediaType: "movie", title: "Blocked Title" } }),
    detail: async () => ({ tmdbId: 444, mediaType: "movie", type: "movie", poster: "x.jpg" }),
    commit: store.commit,
  });
  assert.equal(refusedRes.matched, 0);
  assert.equal(refusedRes.refused, 1);
});

// ---------------------------------------------------------------------------
// Application integration: the real startFill (js/tmdb-bulk.js) with the real
// store boot and real save(), mocked only at the TMDB HTTP boundary and clock.
// ---------------------------------------------------------------------------

installTestLocks();
const store = new Map();
globalThis.localStorage = {
  get length() { return store.size; },
  key(i) { return [...store.keys()][i] ?? null; },
  getItem(k) { return store.has(k) ? store.get(k) : null; },
  setItem(k, v) { store.set(k, String(v)); },
  removeItem(k) { store.delete(k); },
  clear() { store.clear(); },
};
globalThis.window = globalThis;
globalThis.document = { addEventListener() {}, dispatchEvent() {} };
globalThis.CustomEvent = class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } };

function deferred2() {
  let resolve;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
}

test("Integration: bulk fill through startFill preserves personal edits made while pending", async () => {
  const seedNode = {
    id: "i-dune", type: "movie", title: "Dune", content: "", tags: [],
    createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
    meta: { status: "Yet to Watch", year: 2021 },
  };
  const s = await import("./js/store.js");
  s.closeStore();
  await s.waitForWriterRelease();
  localStorage.clear();
  assert.equal((await s.authorizeLocalOwner({uid:"synthetic-tmdb"})).ok,true);
  localStorage.setItem("sb:v1:nodes", JSON.stringify([seedNode]));
  localStorage.setItem("sb:v1:seeded", "1");
  s.boot();
  const bulk = await import("./js/tmdb-bulk.js");

  const gate = deferred2();
  const run = bulk.startFill({
    nodes: s.all(),
    search: async () => [{ id: 438631, mediaType: "movie", title: "Dune", year: 2021 }],
    detail: async () => {
      await gate.promise;
      return { tmdbId: 438631, mediaType: "movie", type: "movie", poster: "dune.jpg", genres: ["Sci-Fi"], overview: "Desert epic." };
    },
    commit: (patch) => s.save(patch),
    pace: 0,
    sleep: async () => {},
  });

  // Personal edit lands while the TMDB detail request is in flight:
  s.save({ id: "i-dune", meta: { ...s.get("i-dune").meta, status: "Watched", rating: 9, formatId: "fmt-imax" } });
  gate.resolve();
  const summary = await run;

  assert.equal(summary.matched, 1);
  const live = s.get("i-dune");
  assert.equal(live.meta.status, "Watched");
  assert.equal(live.meta.rating, 9);
  assert.equal(live.meta.formatId, "fmt-imax");
  assert.equal(live.meta.tmdbId, 438631);
  assert.deepEqual(live.meta.genres, ["Sci-Fi"]);
});

test("Integration: deletion during startFill never recreates the record; restoration discards the obsolete response", async () => {
  const seedNode = {
    id: "i-gone", type: "movie", title: "Vanishing Point", content: "", tags: [],
    createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
    meta: { status: "Yet to Watch" },
  };
  const s = await import("./js/store.js");
  s.closeStore();
  await s.waitForWriterRelease();
  localStorage.clear();
  assert.equal((await s.authorizeLocalOwner({uid:"synthetic-tmdb"})).ok,true);
  localStorage.setItem("sb:v1:nodes", JSON.stringify([seedNode]));
  localStorage.setItem("sb:v1:seeded", "1");
  s.boot();
  const bulk = await import("./js/tmdb-bulk.js");

  // Deletion followed by an authoritative restoration recorded after request
  // start (the store records this intent durably in sb:v1:restorations).
  const restorationIntents = new Map();
  const gate = deferred2();
  const run = bulk.startFill({
    nodes: s.all(),
    search: async () => [{ id: 99, mediaType: "movie", title: "Vanishing Point" }],
    detail: async () => {
      // Deleted, then restored while the request is in flight:
      s.remove("i-gone");
      s.save({ ...seedNode, meta: { status: "Yet to Watch" } });
      restorationIntents.set("i-gone", new Date().toISOString());
      await gate.promise;
      return { tmdbId: 99, mediaType: "movie", type: "movie", overview: "Stale response" };
    },
    commit: (patch) => s.save(patch),
    pace: 0,
    sleep: async () => {},
    restorationIntent: (id) => restorationIntents.get(id) ?? null,
  });

  gate.resolve();
  const summary = await run;

  assert.equal(summary.matched, 0);
  assert.equal(summary.skipped.some((k) => k.reason === "restored"), true);
  const live = s.get("i-gone");
  assert.ok(live, "restored record still exists");
  assert.equal(live.meta.tmdbId, undefined, "obsolete response not applied after delete+restore");
  assert.equal(live.meta.overview, undefined);
});

test("Integration: manual pick through the shared coordinator wins over an in-flight bulk fill", async () => {
  const seedNode = {
    id: "i-vert", type: "movie", title: "Vertigo", content: "", tags: [],
    createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
    meta: {},
  };
  const s = await import("./js/store.js");
  s.closeStore();
  await s.waitForWriterRelease();
  localStorage.clear();
  assert.equal((await s.authorizeLocalOwner({uid:"synthetic-tmdb"})).ok,true);
  localStorage.setItem("sb:v1:nodes", JSON.stringify([seedNode]));
  localStorage.setItem("sb:v1:seeded", "1");
  s.boot();
  const bulk = await import("./js/tmdb-bulk.js");
  const panel = await import("./js/views/cinema-panel.js").catch(() => null);

  const gate = deferred2();
  const run = bulk.startFill({
    nodes: s.all(),
    search: async () => [{ id: 426, mediaType: "movie", title: "Vertigo" }],
    detail: async () => {
      await gate.promise;
      return { tmdbId: 426, mediaType: "movie", type: "movie", overview: "Bulk stale" };
    },
    commit: (patch) => s.save(patch),
    pace: 0,
    sleep: async () => {},
  });
  await Promise.resolve();
  await Promise.resolve();

  // Manual pick (same path cinema-panel.js uses) through the shared coordinator:
  const manual = await bulk.applyManualTmdbPick({
    titleId: "i-vert",
    pick: { tmdbId: 7777, mediaType: "movie", title: "Vertigo (restored)" },
    replace: true,
    getNode: (id) => s.get(id) ?? null,
    isDeleted: (id) => !s.get(id),
    isCinemaType: (t) => t === "movie" || t === "series",
    detail: async () => ({ tmdbId: 7777, mediaType: "movie", type: "movie", overview: "Manual winner" }),
    commit: (patch) => s.save(patch),
    isStorageOk: () => s.storageStatus() === "ok",
    coordinator: bulk.tmdbCoordinator,
  });

  gate.resolve();
  const summary = await run;

  assert.equal(manual.applied, true);
  assert.equal(summary.matched, 0);
  assert.equal(summary.skipped[0]?.reason, "superseded");
  const live = s.get("i-vert");
  assert.equal(live.meta.tmdbId, 7777);
  assert.equal(live.meta.overview, "Manual winner");
  assert.ok(panel, "cinema-panel module loads with the shared coordinator wiring");
});
