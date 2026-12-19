// node --test cinema-library-demo/library.test.mjs. Focused title-library checks, no Firebase, no DOM.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { webcrypto } from "node:crypto";

const root = new URL("../", import.meta.url);
const ctx = vm.createContext({ crypto: webcrypto, console, structuredClone });
for (const file of ["cinema-formats-demo/catalog.js", "cinema-library-demo/library-lib.js", "cinema-library-demo/library.js"]) {
  vm.runInContext(readFileSync(new URL(file, root), "utf8"), ctx, { filename: file });
}
const { CinemaLibrary: L, createTitleLibrary } = ctx;
// Top-level class bindings stay off globalThis, so read the binding in-context.
const FormatCatalog = vm.runInContext("FormatCatalog", ctx);

function catalogFromSample() {
  const catalog = new FormatCatalog(L.sampleData());
  catalog.data = L.normalizeData(catalog.data);
  return catalog;
}
function memoryStore() {
  const map = new Map();
  return { map, backend: { getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, v) } };
}
// vm-produced arrays carry another realm's Array prototype; copy before deepStrictEqual.
const fromVm = a => Array.from(a);
const names = r => Array.from(r, t => t.name);
const escape = s => String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

test("central records: one record per title ID, legacy sparse records normalize", () => {
  const data = L.normalizeData({
    formats: [{ id: "movies", name: "Movies" }],
    titles: [{ id: "a", formatId: "movies", name: "Alpha" }, { id: "a", formatId: "movies", name: "Alpha copy" }, { id: "b", formatId: "movies", name: "Beta", genres: "Drama", status: "bogus", watchCount: -1 }]
  });
  assert.equal(data.titles.length, 2);
  assert.equal(data.titles[0].name, "Alpha");
  assert.deepEqual([...data.titles[1].genres], ["Drama"]);
  assert.equal(data.titles[1].status, "to-watch");
  assert.equal(data.titles[1].watchCount, 0);
  const catalog = catalogFromSample();
  catalog.library("movies");
  assert.equal(catalog.data.titles.filter(t => t.id === "movies-0").length, 1);
});

test("tabs: All Movies, Watched, To Watch, Favorites, Shouldn't Watch combine with filters", () => {
  const catalog = catalogFromSample();
  const movies = catalog.library("movies");
  assert.deepEqual(fromVm(L.tabsFor(catalog.find("movies")).map(t => t.label)), ["All Movies", "Watched", "To Watch", "Favorites", "Shouldn't Watch"]);
  assert.equal(L.filterTitles(movies, L.normalizeFilters({ tab: "all" })).length, movies.length);
  assert.equal(L.filterTitles(movies, L.normalizeFilters({ tab: "watched" })).length, 4);
  assert.equal(L.filterTitles(movies, L.normalizeFilters({ tab: "to-watch" })).length, 7);
  assert.equal(L.filterTitles(movies, L.normalizeFilters({ tab: "favorites" })).length, 2);
  assert.equal(L.filterTitles(movies, L.normalizeFilters({ tab: "shouldnt-watch" })).length, 1);
  // Unfinished is a filter state, reachable via the viewing status group, not a tab.
  const unfinished = L.filterTitles(movies, L.normalizeFilters({ groups: { status: { values: ["unfinished"] } } }));
  assert.deepEqual(names(unfinished), ["Tunnel of Ash"]);
  // Favorites are independent of viewing status.
  assert.equal(movies.filter(t => t.favorite && t.status === "shouldnt-watch").length, 0);
  assert.equal(L.tabsFor(catalog.find("miniseries"))[0].label, "All Miniseries");
});

test("acceptance scenario: To Watch, Korean, Crime AND Thriller, year >= 2010, runtime <= 120", () => {
  const catalog = catalogFromSample();
  const movies = catalog.library("movies");
  const f = L.normalizeFilters({
    tab: "to-watch",
    groups: { language: { values: ["Korean"] }, genre: { values: ["Crime", "Thriller"], mode: "all" } },
    yearFrom: 2010, runtimeMax: 120
  });
  const res = L.filterTitles(movies, f);
  assert.deepEqual(names(res), ["Memory Wire", "Tide Ledger"]);
  // AND vs OR on the same genre multiselect
  const any = L.normalizeFilters(JSON.parse(JSON.stringify(f)));
  any.groups.genre.mode = "any";
  any.groups.language.values = [];
  assert.equal(L.filterTitles(movies, any).map(t => t.name).includes("Cold Harbour"), true);
  // Removing language expands the AND result without changing other filters, and the chip removes only its filter.
  const chips = L.activeChips(f);
  assert.deepEqual(fromVm(chips.map(c => c.id)), ["group:genre:crime", "group:genre:thriller", "group:language:korean", "year", "runtime"]);
  const removed = L.removeChip(f, { key: "group", group: "language", value: "Korean" });
  assert.deepEqual(names(L.filterTitles(movies, removed)), ["Fault Lines", "Memory Wire", "Tide Ledger"]);
  // Unknown/missing values never confirm a match
  const noYear = L.normalizeFilters({ yearFrom: 2010 });
  const legacy = L.normalizeTitle({ id: "legacy", formatId: "movies", name: "Untracked Legacy" });
  assert.equal(L.matchesFilters(legacy, noYear), false);
});

test("instant search is scoped to the passed format titles and matches every token", () => {
  const catalog = catalogFromSample();
  const movies = catalog.library("movies");
  const res = L.filterTitles(movies, L.normalizeFilters({ q: "park detective" }));
  assert.deepEqual(Array.from(res.map(t => t.name)).sort(), ["Cold Harbour", "Memory Wire"]);
  assert.equal(L.filterTitles(catalog.library("web-series"), L.normalizeFilters({ q: "park" })).length, 0);
});

test("multi-select any/all across groups and range/date filters", () => {
  const titles = catalogFromSample().data.titles;
  const f = L.normalizeFilters({
    groups: { genre: { values: ["Crime", "Comedy"], mode: "all" }, language: { values: ["Korean", "English"], mode: "any" } },
    favorite: true
  });
  assert.equal(L.filterTitles(titles, f).length, 0);
  const months = L.normalizeFilters({ addedFrom: "2026-11-01", addedTo: "2026-11-30" });
  assert.equal(L.filterTitles(titles, months).every(t => t.addedAt >= "2026-11-01" && t.addedAt <= "2026-11-30"), true);
  const last = L.normalizeFilters({ lastWatchedFrom: "2026-10-01" });
  assert.equal(L.filterTitles(titles, last).some(t => t.lastWatched == null), false);
  const hist = L.normalizeFilters({ watchHistory: "rewatched" });
  assert.deepEqual(Array.from(L.filterTitles(titles, hist).map(t => t.name)).sort(), ["Night Train South", "Upstairs at Seven"]);
  const rating = L.normalizeFilters({ ratingMin: 60, ratingMax: 70 });
  assert.equal(L.filterTitles(titles, rating).length, 5);
  const decade = L.normalizeFilters({ decade: 2010, runtimeMax: 110 });
  assert.deepEqual(Array.from(L.filterTitles(titles, decade).map(t => t.name)).sort(), ["Brass Orchard", "Cold Harbour", "Paper Lanterns", "The Last Ferry", "The Salt Harvest", "Upstairs at Seven"]);
});

test("chips remove individual filters; clear keeps tab, sort and view", () => {
  const f = L.normalizeFilters({ tab: "to-watch", sort: "runtime-asc", view: "list", q: "wire", runtimeMax: 120, groups: { mood: { values: ["Tense"] } } });
  assert.equal(L.hasActiveFilters(f), true);
  let n = L.removeChip(f, { key: "q" });
  n = L.removeChip(n, { key: "runtime" });
  n = L.removeChip(n, { key: "group", group: "mood", value: "Tense" });
  assert.equal(L.hasActiveFilters(n), false);
  const cleared = L.clearFilters(f);
  assert.equal(cleared.tab, "to-watch");
  assert.equal(cleared.sort, "runtime-asc");
  assert.equal(cleared.view, "list");
  assert.equal(L.hasActiveFilters(cleared), false);
});

test("sorting: stable ties and unrated titles last in both directions", () => {
  const titles = [
    { id: "b", name: "Beta", rating: null, runtime: 100 },
    { id: "a", name: "Alpha", rating: 60, runtime: 100 },
    { id: "c", name: "Gamma", rating: 70, runtime: 90 }
  ];
  assert.deepEqual(L.sortTitles(titles, "rating-desc").map(t => t.id), ["c", "a", "b"]);
  assert.deepEqual(L.sortTitles(titles, "rating-asc").map(t => t.id), ["a", "c", "b"]);
  assert.deepEqual(L.sortTitles(titles, "runtime-asc").map(t => t.id), ["c", "a", "b"]);
  assert.deepEqual(L.sortTitles(titles, "runtime-desc").map(t => t.id), ["a", "b", "c"]);
  assert.equal(L.sortTitles(titles, "title-desc")[0].name, "Gamma");
  const ids = L.SORTS.map(s => s.id);
  for (const need of ["title-asc", "title-desc", "year-desc", "year-asc", "added-desc", "added-asc", "rating-desc", "rating-asc", "runtime-asc", "runtime-desc", "watchcount-desc", "watchcount-asc", "lastwatched-desc", "lastwatched-asc", "external-desc", "external-asc"]) assert.equal(ids.includes(need), true, need);
});

test("random pick draws only from matching To Watch results unless explicitly widened", () => {
  const titles = catalogFromSample().data.titles;
  const movies = L.filterTitles(titles, L.normalizeFilters({ groups: { language: { values: ["Korean"] } } }));
  for (const r of [0, 0.5, 0.999999]) {
    const pick = L.pickRandom(movies, { rng: () => r });
    assert.equal(pick.status, "to-watch");
  }
  assert.equal(L.pickRandom(L.filterTitles(titles, L.normalizeFilters({ tab: "watched" })), {}), null);
  const watched = L.filterTitles(titles, L.normalizeFilters({ tab: "watched" }));
  assert.equal(L.pickRandom(watched, { includeAllStatuses: true, rng: () => 0 }).id, watched[0].id);
});

test("saved combinations and remembered preferences persist per format", () => {
  const { backend } = memoryStore();
  const store = L.createLibraryStore(backend);
  const f = L.normalizeFilters({ tab: "to-watch", sort: "runtime-asc", view: "list", groups: { language: { values: ["Korean"] }, genre: { values: ["Crime", "Thriller"], mode: "all" } }, yearFrom: 2010, runtimeMax: 120 });
  store.setState("movies", f);
  const preset = store.savePreset("movies", "Korean crime short", f);
  assert.throws(() => store.savePreset("movies", "korean crime short", f), /already exists/);
  assert.throws(() => store.savePreset("movies", "", f), /1 to 48/);
  // remembered state survives a reload of the store
  const reopened = L.createLibraryStore(backend);
  assert.equal(reopened.getState("movies").sort, "runtime-asc");
  assert.equal(reopened.getState("movies").view, "list");
  assert.equal(reopened.getState("movies").groups.language.values[0], "Korean");
  assert.equal(reopened.getState("web-series").tab, "all");
  // reapply later, after filters have changed
  reopened.setState("movies", { tab: "favorites", view: "grid" });
  const applied = L.normalizeFilters(reopened.applyPreset(preset.id));
  assert.equal(applied.tab, "to-watch");
  assert.deepEqual(names(L.filterTitles(catalogFromSample().library("movies"), applied)), ["Memory Wire", "Tide Ledger"]);
  assert.equal(reopened.presets("movies").length, 1);
  assert.equal(reopened.presets("web-series").length, 0);
  reopened.deletePreset(preset.id);
  assert.equal(reopened.presets("movies").length, 0);
  assert.throws(() => reopened.applyPreset(preset.id), /unavailable/);
});

test("custom formats behave like default formats and cannot share duplicate names", () => {
  const catalog = catalogFromSample();
  const id = catalog.save(null, { name: "Short Films", icon: "Clapper", episodic: false });
  assert.equal(catalog.library(id).length, 0);
  catalog.data.titles.push(L.normalizeTitle({ id: "short-0", formatId: id, name: "The Kettle", year: 2024, runtime: 18, genres: ["Drama"], status: "to-watch" }));
  catalog.data = L.normalizeData(catalog.data);
  assert.deepEqual(names(L.filterTitles(catalog.library(id), L.normalizeFilters({ runtimeMax: 30 }))), ["The Kettle"]);
  assert.equal(L.tabsFor(catalog.find(id))[0].label, "All Short Films");
  assert.equal(L.normalizeData(catalog.data).titles.filter(t => t.id === "short-0").length, 1);
  assert.throws(() => catalog.save(null, { name: "movies", icon: "Film", episodic: false }), /already exists/);
});

test("view renders tabs, chips, live count, saved combinations and both views", () => {
  const catalog = catalogFromSample();
  const { backend } = memoryStore();
  const store = L.createLibraryStore(backend);
  let repaint = 0;
  const lib = createTitleLibrary({ catalog, escape, store, repaint: () => repaint++ });
  const fmt = catalog.find("movies");
  const f = L.normalizeFilters({ tab: "to-watch", groups: { language: { values: ["Korean"] }, genre: { values: ["Crime", "Thriller"], mode: "all" } }, yearFrom: 2010, runtimeMax: 120 });
  store.setState("movies", f);
  const grid = lib.html(fmt);
  for (const label of ["All Movies", "Watched", "To Watch", "Favorites", "Shouldn't Watch", "Poster grid", "List", "Advanced filters", "Saved combinations", "Random To Watch pick (2)"]) assert.equal(grid.includes(label), true, label);
  assert.equal(grid.includes("Showing 2 of 13 Movies"), true);
  assert.equal(grid.includes("Korean"), true);
  assert.equal(grid.includes("Clear all"), true);
  assert.equal(grid.includes('class="lib-grid"'), true);
  store.setState("movies", Object.assign({}, f, { view: "list" }));
  const list = lib.html(fmt);
  assert.equal(list.includes('<ul class="lib-list">'), true);
  assert.equal(list.includes('<ul class="lib-grid">'), false);
  assert.equal(list.includes("Memory Wire"), true);
  assert.equal(list.includes("Tide Ledger"), true);
  assert.equal(list.includes("Iron Monsoon"), false);
  assert.equal(list.includes("Not yet available — needs the rating module."), true);
  store.setState("movies", L.clearFilters(f));
  const empty = lib.html(fmt);
  // Clear all drops filter chips but stays on the active status tab.
  assert.equal(empty.includes("Showing 7 of 13 Movies"), true);
  assert.equal(empty.includes("lib-empty"), false);
  // format with no titles gets the empty state
  const custom = catalog.save(null, { name: "Short Films", icon: "Clapper", episodic: false });
  assert.equal(lib.html(catalog.find(custom)).includes("No titles yet"), true);
});
