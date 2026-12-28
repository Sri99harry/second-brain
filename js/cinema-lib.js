import {
  CINEMA_CONTENT_TYPES,
  CINEMA_GENERIC_TYPES,
  CINEMA_SORTS,
  CINEMA_STATUS_BUCKETS,
  MEDIA_CATALOG,
  cinemaBucketKeys,
  cinemaContentType,
  cinemaSubtypeOf,
  isCinemaType,
} from "./catalog.js";

// What the Cinema hub and its category pages decide about a title, without
// touching the DOM: the categories, their counts, the sub-page route, the
// search and the sorting. `views/cinema.js` draws it; `/tmp/probe/cinema-check.mjs`
// drives it in plain Node.

const SORT_KEYS = CINEMA_SORTS.map((sort) => sort.key);
// Every stored status bucket stays reachable: an imported "On hold" or
// "Dropped" title must never be invisible on the hub. Order is what the filter
// reads left to right.
const STATUS_SHELVES = ["watching", "todo", "completed", "rewatch", "hold", "dropped"];

function listOf(value) {
  return [value ?? []]
    .flat(Infinity)
    .map((entry) => String(entry ?? "").trim())
    .filter(Boolean);
}

function savedTypes(node) {
  return listOf(node?.meta?.types)
    .map(cinemaContentType)
    .filter((type) => CINEMA_CONTENT_TYPES.includes(type));
}

function fallbackType(node) {
  if (node?.type === "movie") return "Movie";
  if (node?.type === "series") return "TV Series";
  return MEDIA_CATALOG[node?.type]?.label ?? "Title";
}

// Every bucket a title browses under. A title tagged by hand with a narrower
// type keeps exactly what was saved; one carrying only `Movie`/`TV Series` also
// gains the subtype its own metadata proves (a 22-minute comedy series is a
// Sitcom), and keeps the umbrella so "Movie" still lists every film.
export function contentTypesOf(node) {
  const saved = savedTypes(node);
  const specific = saved.filter((type) => !CINEMA_GENERIC_TYPES.includes(type));
  if (specific.length) return [...new Set(saved)];
  const base = saved.length ? saved : [fallbackType(node)];
  const derived = cinemaSubtypeOf(node);
  return derived ? [...new Set([derived, ...base])] : [...new Set(base)];
}

// What a card or badge shows: the narrowest type the title earns.
export function contentTypeOf(node) {
  return contentTypesOf(node)[0];
}

// ── the hub's categories ──────────────────────────────────────────────────
// One section per axis, each a grid of cards that links to `#/cinema/<path>/<slug>`.
// `layout` picks the card size on the hub: types are the hero row, status sits
// in the middle, languages and genres are the compact grid.
export const CINEMA_HUB_SECTIONS = [
  { key: "type", path: "type", label: "Types of Pictures", layout: "featured", cap: Infinity },
  { key: "language", path: "language", label: "Languages", layout: "compact", cap: 8 },
  { key: "genre", path: "genre", label: "Genres", layout: "compact", cap: 8 },
  { key: "status", path: "status", label: "Status", layout: "medium", cap: Infinity },
];

// The directory behind the Collections world. Stored tags first — that is where
// a Notion export keeps franchises — then any curated shelf that actually holds
// titles. The card count is the shelf's own number, not the tag's.
export function collectionGroups(nodes) {
  const shelf = nodes.filter((node) => isCinemaType(node.type));
  const groups = new Map();
  const add = (name, list) => {
    if (!name || !list.length) return;
    if (!groups.has(name)) groups.set(name, new Set());
    for (const node of list) groups.get(name).add(node.id);
  };
  for (const node of shelf) {
    for (const tag of listOf(node.tags)) add(tag, [node]);
    for (const series of listOf(node.meta?.movieSeries)) add(series, [node]);
    for (const collection of listOf(node.meta?.collections)) add(collection, [node]);
    for (const bucket of cinemaBucketKeys(node)) {
      const label = { rewatch: "Rewatch favourites", completed: "Top Rated" }[bucket];
      if (label) add(label, [node]);
    }
  }
  return [...groups.entries()]
    .map(([name, ids]) => ({ name, count: ids.size }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

// The eight worlds of the portal, in the order their filenames thread around
// the projector. `n` is the badge number and the ignition stagger, `row` the
// desktop row (0–3) and `side` the column it sits in: 01/08/07/06 down the
// left, 02/03/04/05 down the right, so each badge faces the machine.
// `world` marks the entries that get an index page of their own at
// `#/cinema/<path>`; the four data axes above keep their singular card routes.
export const CINEMA_WORLDS = [
  { key: "type", path: "types", label: "Types of Pictures", icon: "◐", blurb: "Movies, series, sitcoms, documentaries", side: "left", row: 0, n: 1 },
  { key: "genre", path: "genres", label: "Genres & Moods", icon: "◆", blurb: "Sci-fi, thriller, drama, comedy, noir", side: "right", row: 0, n: 2 },
  { key: "language", path: "languages", label: "Languages", icon: "✎", blurb: "Every language the shelf speaks", side: "right", row: 1, n: 3 },
  { key: "actors", path: "actors", label: "Actors World", icon: "★", blurb: "Cast directory, filmographies", side: "right", row: 2, n: 4 },
  { key: "directors", path: "directors", label: "Directors World", icon: "◎", blurb: "Filmmakers and auteurs", side: "right", row: 3, n: 5 },
  { key: "status", path: "status", label: "Watchlist & History", icon: "◍", blurb: "Watching, yet to watch, completed", side: "left", row: 3, n: 6 },
  { key: "collections", path: "collections", label: "Curated Collections", icon: "❑", blurb: "Franchises, box sets, marathons", side: "left", row: 2, n: 7 },
  { key: "all", path: "all", label: "All Titles", icon: "▦", blurb: "Full searchable index of the shelf", side: "left", row: 1, n: 8 },
];

export function cinemaSlug(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function isCinemaHubSection(kind) {
  return CINEMA_HUB_SECTIONS.some((section) => section.key === kind);
}

const valuesOf = {
  type: (node) => contentTypesOf(node),
  language: (node) => listOf(node.meta?.languages),
  genre: (node) => listOf(node.meta?.genres),
  actor: (node) => peopleOf(node, "actor"),
  director: (node) => listOf(node.meta?.directors),
  collection: (node) => [...new Set([...listOf(node.meta?.movieSeries), ...listOf(node.meta?.collections), ...listOf(node.tags)])],
};

// People of one craft, as stored. `meta.directors` may arrive under either
// spelling; the singular kind is what routes and matching use.
export function peopleOf(node, kind) {
  const raw = kind === "director" ? node?.meta?.directors ?? node?.meta?.director : node?.meta?.actors;
  return listOf(raw);
}

function counted(nodes, read) {
  const counts = new Map();
  for (const node of nodes) {
    for (const value of new Set(read(node))) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return counts;
}

// Every card carries the value it filters by, a slug for the URL and a count of
// the whole shelf — counts never move when a search is running on a sub-page.
// Types always come back all eight, so a type nothing is tagged with still has
// a card (count 0) to open.
export function hubCards(nodes, kind) {
  const shelf = nodes.filter((node) => isCinemaType(node.type));

  if (kind === "type") {
    const counts = counted(shelf, valuesOf.type);
    return CINEMA_CONTENT_TYPES.map((type) => ({
      name: type,
      value: type,
      slug: cinemaSlug(type),
      count: counts.get(type) ?? 0,
    }));
  }

  if (kind === "status") {
    const cards = [
      { name: "All Titles", value: "", slug: "all", count: shelf.length },
    ];
    for (const key of STATUS_SHELVES) {
      const bucket = CINEMA_STATUS_BUCKETS.find((entry) => entry.key === key);
      if (!bucket) continue;
      cards.push({
        name: bucket.label,
        value: bucket.key,
        slug: cinemaSlug(bucket.label),
        count: shelf.filter((node) => cinemaBucketKeys(node).includes(bucket.key)).length,
      });
    }
    return cards;
  }

  const read = valuesOf[kind];
  if (!read) return [];
  return [...counted(shelf, read).entries()]
    .map(([name, count]) => ({ name, value: name, slug: cinemaSlug(name), count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

// Up to three posters from the titles behind a card, newest first, for the cover
// collage. No artwork is fine: the card falls back to a gradient.
export function hubCardArt(nodes, kind, card, limit = 3) {
  const shelf = sortCinema(
    nodes.filter((node) => isCinemaType(node.type) && matchesCategory(node, kind, card?.value ?? "")),
    "added",
  );
  const seen = new Set();
  const art = [];
  for (const node of shelf) {
    const poster = String(node.meta?.poster ?? "").trim();
    if (!poster || seen.has(poster)) continue;
    seen.add(poster);
    art.push(poster);
    if (art.length >= limit) break;
  }
  return art;
}

// What the hub draws, per axis: the cards with their artwork, how many there are
// in total, and whether a "Show all" button is needed (languages and genres keep
// the eight biggest until it is pressed).
export function hubSections(nodes, { expanded = {} } = {}) {
  return CINEMA_HUB_SECTIONS.map((section) => {
    const all = hubCards(nodes, section.key).map((card) => ({
      ...card,
      art: hubCardArt(nodes, section.key, card),
    }));
    const kept = section.key === "type" ? all : all.filter((card) => card.count > 0);
    const total = kept.length;
    const showAll = Boolean(expanded[section.key]);
    const cards = Number.isFinite(section.cap) && !showAll ? kept.slice(0, section.cap) : kept;
    return { ...section, cards, total, expandable: total > cards.length, expanded: showAll };
  });
}

// A sub-page is the card the URL names, resolved back against the live shelf so
// a renamed or emptied category lands on a plain not-found page, not a crash.
// People and collections ride the same machinery: their kinds resolve against
// their own value lists instead of a hub section.
const KIND_PATHS = {
  type: "type",
  language: "language",
  genre: "genre",
  status: "status",
  actor: "actor",
  director: "director",
  collection: "collections",
};

export function isCinemaSubKind(kind) {
  return Boolean(KIND_PATHS[kind]);
}

export function subPage(nodes, kind, slug) {
  if (!isCinemaSubKind(kind) || !slug) return null;
  const card = hubCards(nodes, kind).find((entry) => entry.slug === slug);
  if (!card) return null;
  return { kind, path: KIND_PATHS[kind], slug, name: card.name, value: card.value, count: card.count };
}

export function matchesCategory(node, kind, value) {
  if (kind === "status") return !value || cinemaBucketKeys(node).includes(value);
  const read = valuesOf[kind];
  if (!read) return false;
  return read(node).includes(value);
}

export function subHref(kind, slug, state = {}) {
  const path = KIND_PATHS[kind] ?? kind;
  const params = new URLSearchParams();
  if (state.q) params.set("q", state.q);
  if (state.sort && state.sort !== "added") params.set("sort", state.sort);
  if (state.view === "list") params.set("view", "list");
  const search = params.toString();
  return `#/cinema/${path}/${slug}${search ? `?${search}` : ""}`;
}

// The hub's format strip: one tab per content type with the count it holds, so
// the shelf says what it has instead of making you open every category.
export function formatTabs(nodes) {
  const shelf = nodes.filter((node) => isCinemaType(node.type));
  return CINEMA_CONTENT_TYPES.map((type) => ({
    label: type,
    slug: cinemaSlug(type),
    count: shelf.filter((node) => contentTypeOf(node) === type).length,
  }));
}

// Two rails across the top of the hub: the titles you are part-way through and
// whatever arrived last. An empty rail is dropped rather than shown as a
// heading with nothing under it.
export function hubRails(nodes) {
  const shelf = nodes.filter((node) => isCinemaType(node.type));
  const continueWatching = sortCinema(
    shelf.filter((node) => cinemaBucketKeys(node).includes("watching")),
    "added",
  ).slice(0, 12);
  const recent = sortCinema(shelf, "added").slice(0, 12);
  return [
    { key: "continue", label: "Continue watching", href: subHref("status", "watching"), items: continueWatching },
    { key: "recent", label: "Recently added", href: subHref("status", "all"), items: recent },
  ].filter((rail) => rail.items.length > 0);
}

// ── state, search and sorting ─────────────────────────────────────────────
export function readSubState(query) {
  const get = (key) => (query?.get ? query.get(key) : "");
  const sort = get("sort");
  return {
    q: String(get("q") ?? "").trim(),
    sort: SORT_KEYS.includes(sort) ? sort : "added",
    view: get("view") === "list" ? "list" : "grid",
  };
}

// Search reads every field the pages show or filter by, so "kubrick 1971" and
// "telugu thriller" both work; every word has to appear somewhere.
export function searchTokens(query) {
  return String(query ?? "")
    .toLowerCase()
    .split(/\s+/)
    .map((token) => token.trim())
    .filter(Boolean);
}

export function cinemaHaystack(node) {
  return [
    node.title,
    node.meta?.year,
    node.meta?.runTime,
    node.meta?.status,
    node.meta?.movieSeries,
    node.meta?.awards,
    node.meta?.adaptedFrom,
    node.meta?.basedOn,
    ...contentTypesOf(node),
    ...listOf(node.meta?.genres),
    ...listOf(node.meta?.languages),
    ...listOf(node.meta?.directors),
    ...listOf(node.meta?.actors),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

export function matchesSearch(node, query) {
  const tokens = searchTokens(query);
  if (!tokens.length) return true;
  const haystack = cinemaHaystack(node);
  return tokens.every((token) => haystack.includes(token));
}

function ratingValue(node) {
  const numeric = Number(node.meta?.rating);
  if (Number.isFinite(numeric) && numeric > 0) return numeric;
  const digits = String(node.meta?.ratingLabel ?? "").match(/\d+(?:\.\d+)?/);
  return digits ? Number(digits[0]) : -1;
}

const yearValue = (node) => {
  const match = String(node.meta?.year ?? "").match(/\d{4}/);
  return match ? Number(match[0]) : 0;
};

const addedValue = (node) => new Date(node.updatedAt ?? node.createdAt ?? 0).getTime() || 0;

export function sortCinema(nodes, sort) {
  const list = [...nodes];
  if (sort === "title") return list.sort((a, b) => String(a.title).localeCompare(String(b.title)));
  if (sort === "year") {
    return list.sort((a, b) => yearValue(b) - yearValue(a) || String(a.title).localeCompare(String(b.title)));
  }
  if (sort === "rating") {
    return list.sort((a, b) => ratingValue(b) - ratingValue(a) || String(a.title).localeCompare(String(b.title)));
  }
  return list.sort((a, b) => addedValue(b) - addedValue(a) || String(a.title).localeCompare(String(b.title)));
}

// One sub-page's titles: the category, then the page's own search and sort.
export function subTitles(nodes, page, state) {
  if (!page) return [];
  return sortCinema(
    nodes.filter(
      (node) =>
        isCinemaType(node.type) && matchesCategory(node, page.kind, page.value) && matchesSearch(node, state.q),
    ),
    state.sort,
  );
}

// The hub's own live search: matching titles across every category at once.
export function hubSearch(nodes, query) {
  return sortCinema(
    nodes.filter((node) => isCinemaType(node.type) && matchesSearch(node, query)),
    "added",
  );
}

// "Telugu · 3 titles", and the shelf total when a search is running inside it.
export function countLabel(page, shown) {
  const total = page.count === 1 ? "1 title" : `${page.count} titles`;
  if (shown === page.count) return total;
  return `${shown} of ${total}`;
}

export { CINEMA_STATUS_BUCKETS };
