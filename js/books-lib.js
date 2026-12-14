import {
  BOOK_HOLD_STATUSES,
  BOOK_SORTS,
  BOOK_STATUS_BUCKETS,
  BOOK_STATUS_GROUPS,
  bookGroupKeyFor,
  isBookType,
} from "./catalog.js";

// Books get the same two screens Cinema has: `#/books` is the hub (one search
// box, then a grid of category cards), `#/books/<axis>/<slug>` is one category
// with its own search, sort and grid/list. Everything a card filters by lives in
// the URL, and every function here is DOM-free so the harness can run it in Node.

const SORT_KEYS = BOOK_SORTS.map((sort) => sort.key);

function listOf(value) {
  return [value ?? []]
    .flat(Infinity)
    .map((entry) => String(entry ?? "").trim())
    .filter(Boolean);
}

// Shelves are the five cards Notion opens a library with: everything, then one
// card per status group. "Adapted to Cinema" appears only when a book carries the
// link, so the hub never shows a door to an empty room.
export const BOOK_HUB_SECTIONS = [
  { key: "status", path: "status", label: "Shelves", layout: "medium", cap: Infinity },
  { key: "genre", path: "genre", label: "Genres", layout: "compact", cap: 8 },
  { key: "author", path: "author", label: "Authors", layout: "compact", cap: 8 },
];

export function bookSlug(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function isBookAxis(axis) {
  return BOOK_HUB_SECTIONS.some((section) => section.key === axis);
}

export const booksOnShelf = (nodes) => (nodes ?? []).filter((node) => isBookType(node.type));

const adapted = (node) => Boolean(String(node.meta?.adaptedMovie ?? "").trim());

const valuesOf = {
  genre: (node) => listOf(node.meta?.genres),
  author: (node) => listOf(node.meta?.author),
};

export function matchesBookCategory(node, axis, value) {
  if (axis === "status") {
    if (!value) return true;
    if (value === "adapted") return adapted(node);
    const status = String(node?.meta?.status ?? "").trim();
    if (value === "hold") return BOOK_HOLD_STATUSES.includes(status);
    // "On Hold" is its own door, so Reading stops at the paused spellings and
    // every book is counted on exactly one status card.
    if (value === "progress" && BOOK_HOLD_STATUSES.includes(status)) return false;
    return bookGroupKeyFor(node) === value;
  }
  const read = valuesOf[axis];
  if (!read) return false;
  return read(node).includes(value);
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
// A shelf merges several Notion statuses; the note names the ones the card's own
// label does not, so a book filed "Not started" is not lost behind a shelf called
// "Want to Read". Two names show, the rest fold into a count and the full list
// rides in the title attribute.
function statusNote(bucket) {
  const statuses =
    bucket.group === "hold"
      ? BOOK_HOLD_STATUSES
      : (BOOK_STATUS_GROUPS.find((entry) => entry.key === bucket.group)?.statuses ?? []);
  const rest = statuses.filter(
    (status) => status !== bucket.label && !(bucket.group === "progress" && BOOK_HOLD_STATUSES.includes(status)),
  );
  if (!rest.length) return {};
  const shown = rest.slice(0, 2).join(" · ");
  const more = rest.length > 2 ? ` +${rest.length - 2}` : "";
  return { note: `${shown}${more}`, noteTitle: rest.join(", ") };
}

export function hubCards(nodes, axis) {
  const shelf = booksOnShelf(nodes);

  if (axis === "status") {
    const cards = BOOK_STATUS_BUCKETS.map((bucket) => ({
      name: bucket.label,
      value: bucket.group,
      slug: bookSlug(bucket.label),
      count: shelf.filter((node) => matchesBookCategory(node, "status", bucket.group)).length,
      onlyIfUsed: Boolean(bucket.onlyIfUsed),
      ...statusNote(bucket),
    })).filter((card) => !card.onlyIfUsed || card.count > 0);
    const adaptedCount = shelf.filter(adapted).length;
    if (adaptedCount) {
      cards.push({ name: "Adapted to Cinema", value: "adapted", slug: "adapted", count: adaptedCount });
    }
    return cards;
  }

  const read = valuesOf[axis];
  if (!read) return [];
  return [...counted(shelf, read).entries()]
    .map(([name, count]) => ({ name, value: name, slug: bookSlug(name), count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

// Up to three covers for a card's collage, newest first, never the same cover
// twice. Cards with no cover anywhere stay blank and get the axis gradient.
export function hubCardArt(nodes, axis, card, limit = 3) {
  const shelf = booksOnShelf(nodes)
    .filter((node) => matchesBookCategory(node, axis, card.value))
    .sort(
      (a, b) =>
        new Date(b.updatedAt ?? b.createdAt ?? 0).getTime() -
        new Date(a.updatedAt ?? a.createdAt ?? 0).getTime(),
    );
  const seen = new Set();
  const art = [];
  for (const node of shelf) {
    const cover = String(node.meta?.cover ?? "").trim();
    if (!cover || seen.has(cover)) continue;
    seen.add(cover);
    art.push(cover);
    if (art.length >= limit) break;
  }
  return art;
}

// What the hub draws, per axis: the cards with their artwork, how many there are
// in total, and whether a "Show all" button is needed (genres and authors keep
// the eight biggest until it is pressed).
export function hubSections(nodes, { expanded = {} } = {}) {
  return BOOK_HUB_SECTIONS.map((section) => {
    const all = hubCards(nodes, section.key).map((card) => ({
      ...card,
      art: hubCardArt(nodes, section.key, card),
    }));
    const kept = section.key === "status" ? all : all.filter((card) => card.count > 0);
    const total = kept.length;
    const showAll = Boolean(expanded[section.key]);
    const cards = Number.isFinite(section.cap) && !showAll ? kept.slice(0, section.cap) : kept;
    return { ...section, cards, total, expandable: total > cards.length, expanded: showAll };
  });
}

// A sub-page is the card the URL names, resolved back against the live shelf so
// a renamed or emptied category lands on a plain not-found page, not a crash.
export function subPage(nodes, axis, slug) {
  if (!isBookAxis(axis) || !slug) return null;
  const card = hubCards(nodes, axis).find((entry) => entry.slug === slug);
  if (!card) return null;
  const section = BOOK_HUB_SECTIONS.find((entry) => entry.key === axis);
  return { axis, path: section?.path ?? axis, slug, name: card.name, value: card.value, count: card.count };
}

export function subHref(axis, slug, state = {}) {
  const section = BOOK_HUB_SECTIONS.find((entry) => entry.key === axis);
  const params = new URLSearchParams();
  if (state.q) params.set("q", state.q);
  if (state.sort && state.sort !== "added") params.set("sort", state.sort);
  if (state.view === "list") params.set("view", "list");
  const search = params.toString();
  return `#/books/${section?.path ?? axis}/${slug}${search ? `?${search}` : ""}`;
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

// Search reads every field the pages show or filter by, so "le guin 1974" and
// "sci-fi french" both work; every word has to appear somewhere.
export function searchTokens(query) {
  return String(query ?? "")
    .toLowerCase()
    .split(/\s+/)
    .map((token) => token.trim())
    .filter(Boolean);
}

export function bookHaystack(node) {
  return [
    node.title,
    node.meta?.year,
    node.meta?.status,
    node.meta?.bookType,
    node.meta?.series,
    node.meta?.publisher,
    node.meta?.isbn,
    node.meta?.adaptedMovie,
    ...listOf(node.meta?.author),
    ...listOf(node.meta?.genres),
    ...listOf(node.meta?.languages),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

export function matchesSearch(node, query) {
  const tokens = searchTokens(query);
  if (!tokens.length) return true;
  const haystack = bookHaystack(node);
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
const byTitle = (a, b) => String(a.title).localeCompare(String(b.title));
const firstAuthor = (node) => listOf(node.meta?.author)[0] ?? "";

export function sortBooks(nodes, sort) {
  const list = [...nodes];
  if (sort === "title") return list.sort(byTitle);
  if (sort === "author") return list.sort((a, b) => firstAuthor(a).localeCompare(firstAuthor(b)) || byTitle(a, b));
  if (sort === "year") return list.sort((a, b) => yearValue(b) - yearValue(a) || byTitle(a, b));
  if (sort === "rating") return list.sort((a, b) => ratingValue(b) - ratingValue(a) || byTitle(a, b));
  return list.sort((a, b) => addedValue(b) - addedValue(a) || byTitle(a, b));
}

// One sub-page's books: the category, then the page's own search and sort.
export function subBooks(nodes, page, state) {
  if (!page) return [];
  return sortBooks(
    booksOnShelf(nodes).filter(
      (node) => matchesBookCategory(node, page.axis, page.value) && matchesSearch(node, state.q),
    ),
    state.sort,
  );
}

// The hub's own live search: matching books across every category at once.
export function hubSearch(nodes, query) {
  return sortBooks(
    booksOnShelf(nodes).filter((node) => matchesSearch(node, query)),
    "added",
  );
}

// "Fiction · 3 books", and the shelf total when a search is running inside it.
export function countLabel(page, shown) {
  const total = page.count === 1 ? "1 book" : `${page.count} books`;
  if (shown === page.count) return total;
  return `${shown} of ${total}`;
}

export { BOOK_STATUS_BUCKETS };
