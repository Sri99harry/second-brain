import {
  CINEMA_CONTENT_TYPES,
  CINEMA_DIRECTORY,
  CINEMA_SORTS,
  CINEMA_STATUS_BUCKETS,
  MEDIA_CATALOG,
  cinemaBucketKeys,
  cinemaContentType,
  isCinemaType,
} from "./catalog.js";

// Everything the Cinema page decides about a title, without touching the DOM:
// the URL state, the matching, the sorting and the counts. `views/cinema.js`
// draws it; `/tmp/probe/cinema-check.mjs` drives it in plain Node.

// Multi-select groups inside the Filter drawer. Values inside one group are ORed
// (Telugu or Hindi), groups are ANDed (… and Thriller and Completed).
export const CINEMA_FILTERS = [
  { key: "genre", label: "Genres", read: (node) => listOf(node.meta?.genres) },
  { key: "director", label: "Directors", read: (node) => listOf(node.meta?.directors) },
  { key: "actor", label: "Actors", read: (node) => listOf(node.meta?.actors) },
  { key: "lang", label: "Languages", read: (node) => listOf(node.meta?.languages) },
  { key: "rating", label: "Ratings", read: (node) => listOf([node.meta?.ratingLabel]) },
  { key: "year", label: "Years", read: (node) => listOf([node.meta?.year]) },
];

export const CINEMA_FILTER_KEYS = CINEMA_FILTERS.map((filter) => filter.key);

const SORT_KEYS = CINEMA_SORTS.map((sort) => sort.key);
const STATUS_KEYS = CINEMA_STATUS_BUCKETS.map((bucket) => bucket.key);

function listOf(value) {
  return [value ?? []]
    .flat(Infinity)
    .map((entry) => String(entry ?? "").trim())
    .filter(Boolean);
}

// The Notion Type on a card: the saved values first, folded onto the eight
// content types; a title with none still reads as a Film or a TV Series.
export function contentTypeOf(node) {
  const saved = listOf(node?.meta?.types).map(cinemaContentType).filter(Boolean);
  if (saved.length) return saved[0];
  if (node?.type === "movie") return "Movie";
  if (node?.type === "series") return "TV Series";
  return MEDIA_CATALOG[node?.type]?.label ?? "Title";
}

export function contentTypesOf(node) {
  const saved = listOf(node?.meta?.types).map(cinemaContentType).filter(Boolean);
  return saved.length ? [...new Set(saved)] : [contentTypeOf(node)];
}

const one = (value) => (Array.isArray(value) ? value[0] ?? "" : String(value ?? ""));
const many = (value) =>
  new Set(
    String(value ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean),
  );

// `#/cinema?q=…&status=watching&type=TV+Series&genre=Drama,Thriller&sort=year`
// is the whole page state, so a filtered shelf can be linked and reloaded.
export function readCinemaState(query) {
  const get = (key) => (query?.get ? query.get(key) : "");
  const status = get("status");
  const type = get("type");
  const sort = get("sort");
  const view = get("view");

  const filters = {};
  for (const filter of CINEMA_FILTERS) filters[filter.key] = many(get(filter.key));

  // Old links carried one status *value* ("In progress"); the pills take a
  // bucket key now, so a saved bookmark still lands on the right shelf.
  const bucket = STATUS_KEYS.includes(status)
    ? status
    : CINEMA_STATUS_BUCKETS.find((entry) => entry.statuses?.includes(status))?.key ?? "";

  return {
    q: String(get("q") ?? "").trim(),
    status: bucket === "all" ? "" : bucket,
    type: type && type !== "all" ? type : "",
    filters,
    sort: SORT_KEYS.includes(sort) ? sort : "added",
    view: view === "list" ? "list" : "grid",
    adapted: get("adapted") === "1",
  };
}

export function cinemaFilterCount(state) {
  let count = 0;
  for (const key of CINEMA_FILTER_KEYS) count += state.filters[key]?.size ?? 0;
  if (state.adapted) count += 1;
  return count;
}

export function hasCinemaFilters(state) {
  return Boolean(state.status || state.type || state.q || cinemaFilterCount(state));
}

export function cinemaHref(state) {
  const params = new URLSearchParams();
  if (state.q) params.set("q", state.q);
  if (state.status) params.set("status", state.status);
  if (state.type) params.set("type", state.type);
  for (const key of CINEMA_FILTER_KEYS) {
    const values = [...(state.filters[key] ?? [])];
    if (values.length) params.set(key, values.join(","));
  }
  if (state.adapted) params.set("adapted", "1");
  if (state.sort && state.sort !== "added") params.set("sort", state.sort);
  if (state.view === "list") params.set("view", "list");
  const search = params.toString();
  return `#/cinema${search ? `?${search}` : ""}`;
}

export function cloneCinemaState(state) {
  const filters = {};
  for (const key of CINEMA_FILTER_KEYS) filters[key] = new Set(state.filters[key] ?? []);
  return { ...state, filters };
}

// Search reads every field the page shows or filters by, so "kubrick 1971" and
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

export function matchesStatus(node, status) {
  if (!status) return true;
  return cinemaBucketKeys(node).includes(status);
}

export function matchesState(node, state) {
  if (!isCinemaType(node.type)) return false;
  if (!matchesSearch(node, state.q)) return false;
  if (!matchesStatus(node, state.status)) return false;
  if (state.type && !contentTypesOf(node).includes(state.type)) return false;
  if (state.adapted && !(node.meta?.adaptedFrom || node.meta?.basedOn)) return false;

  for (const filter of CINEMA_FILTERS) {
    const wanted = state.filters[filter.key];
    if (!wanted || !wanted.size) continue;
    const values = filter.read(node);
    if (!values.some((value) => wanted.has(value))) return false;
  }
  return true;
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

// Pill and tile counts describe the whole shelf, never the filtered result:
// picking one genre must not shrink the other pills out of reach.
export function shelfCounts(nodes) {
  const byStatus = Object.fromEntries(CINEMA_STATUS_BUCKETS.map((bucket) => [bucket.key, 0]));
  const byType = Object.fromEntries(CINEMA_CONTENT_TYPES.map((type) => [type, 0]));

  for (const node of nodes) {
    byStatus.all += 1;
    for (const key of cinemaBucketKeys(node)) if (key in byStatus) byStatus[key] += 1;
    const type = contentTypeOf(node);
    byType[type] = (byType[type] ?? 0) + 1;
  }
  return { total: nodes.length, byStatus, byType };
}

// One row per value actually saved on a title, so an import adds its own
// vocabulary and the drawer never offers a Notion option nobody uses.
export function filterOptions(nodes, filter) {
  const counts = new Map();
  for (const node of nodes) {
    for (const value of filter.read(node)) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

// The removable chips above the results: every active filter, in one row.
export function activeChips(state) {
  const chips = [];
  if (state.q) chips.push({ key: "q", value: state.q, label: `“${state.q}”` });
  const bucket = CINEMA_STATUS_BUCKETS.find((entry) => entry.key === state.status);
  if (bucket) chips.push({ key: "status", value: bucket.key, label: bucket.label });
  if (state.type) chips.push({ key: "type", value: state.type, label: state.type });
  if (state.adapted) chips.push({ key: "adapted", value: "1", label: "Adapted from a book" });
  for (const filter of CINEMA_FILTERS) {
    for (const value of state.filters[filter.key] ?? []) {
      chips.push({ key: filter.key, value, label: value });
    }
  }
  return chips;
}

export function clearCinemaFilters(state) {
  const next = cloneCinemaState(state);
  next.status = "";
  next.type = "";
  next.adapted = false;
  for (const key of CINEMA_FILTER_KEYS) next.filters[key] = new Set();
  return next;
}

// The Types / Genres / Languages / Ratings directories from the Notion hub, kept
// as tiles in Library tools so the main row stays a single content-type bar.
export function directoryEntries(nodes, directory) {
  const counts = new Map();
  for (const node of nodes) {
    const values =
      directory.key === "types"
        ? contentTypesOf(node)
        : listOf(node.meta?.[directory.metaKey]);
    for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  const order = directory.order ?? [];
  const rank = (value) => {
    const index = order.indexOf(value);
    return index < 0 ? 999 : index;
  };
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name));
}

// A directory tile links straight to the filter that wears its name.
export function directoryHref(directory, name, state) {
  const next = cloneCinemaState(state);
  if (directory.key === "types") next.type = name;
  else next.filters[directory.filter] = new Set([name]);
  return cinemaHref(next);
}

export { CINEMA_DIRECTORY };
