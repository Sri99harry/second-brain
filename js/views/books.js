import { all, findByTitle } from "../store.js";
import { TYPE_MARK } from "../parser.js";
import { BOOK_STATUS_DEFAULT, BOOK_TABS, MEDIA_CATALOG, bookGroupFor } from "../catalog.js";
import { emptyState } from "../rows.js";
import { esc } from "../util.js";

// The Books section: the Notion "Book World" database as one page. Tabs stand in
// for the saved views, and filters are built from what is actually saved.

const ADD_LABEL = "+ Add a book";
const ADD_ATTR = `data-open-capture data-capture-type="book"`;
const GROUP_TABS = new Set(BOOK_TABS.filter((item) => item.groupBy).map((item) => item.key));

const FILTERS = [
  { key: "rating", label: "Rating", read: (meta) => [meta.ratingLabel] },
  { key: "genre", label: "Genre", read: (meta) => (Array.isArray(meta.genres) ? meta.genres : []) },
  { key: "language", label: "Language", read: (meta) => (Array.isArray(meta.languages) ? meta.languages : []) },
  { key: "type", label: "Type", read: (meta) => [meta.bookType] },
];

const statusOf = (node) => node.meta?.status || BOOK_STATUS_DEFAULT;

function matches(node, active) {
  const meta = node.meta ?? {};
  for (const filter of FILTERS) {
    const wanted = active[filter.key];
    if (!wanted) continue;
    const values = filter.read(meta).map((value) => String(value ?? ""));
    if (!values.includes(wanted)) return false;
  }
  return true;
}

function tabFilter(nodes, tab) {
  const entry = BOOK_TABS.find((item) => item.key === tab);
  if (!entry || entry.key === "all") return nodes;
  if (entry.statuses) return nodes.filter((node) => entry.statuses.includes(statusOf(node)));
  if (entry.flag === "adaptedMovie") return nodes.filter((node) => String(node.meta?.adaptedMovie ?? "").trim());
  return nodes;
}

function subtitle(node) {
  const meta = node.meta ?? {};
  const bits = [meta.author, meta.year, meta.bookType, meta.series].filter(Boolean);
  return bits.length ? bits.join(" · ") : MEDIA_CATALOG.book.label;
}

function statusChip(node) {
  const status = statusOf(node);
  const group = bookGroupFor(status);
  return `<span class="chip chip-cinema-status" data-group="${esc(group?.key ?? "")}" title="Status: ${esc(
    status,
  )}">${esc(status)}</span>`;
}

function card(node) {
  const meta = node.meta ?? {};
  const art = meta.cover || "";
  const rating = meta.ratingLabel || "";
  return `<a class="shelf-card" href="#/node/${esc(node.id)}">
      ${
        art
          ? `<span class="shelf-art is-cover"><img src="${esc(art)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" /></span>`
          : `<span class="shelf-art is-blank is-cover"><span class="shelf-mark" aria-hidden="true">${TYPE_MARK.book}</span></span>`
      }
      <span class="shelf-body">
        <span class="shelf-title">${esc(node.title)}</span>
        <span class="shelf-sub">${esc(subtitle(node))}</span>
        <span class="shelf-meta">${statusChip(node)}${
          rating ? `<span class="shelf-rating">${esc(rating)}</span>` : ""
        }</span>
      </span>
    </a>`;
}

function grid(nodes, empty) {
  if (!nodes.length) {
    return `<div id="books-grid">${emptyState({ ...empty, actionLabel: ADD_LABEL, actionAttr: ADD_ATTR })}</div>`;
  }
  return `<div class="shelf-grid" id="books-grid">${nodes.map(card).join("")}</div>`;
}

// Authors and series are single values, so they group as one entry each; genres
// and languages are lists and would put the same book under several headings.
function grouped(list, key, empty) {
  const groups = new Map();
  for (const node of list) {
    const raw = node.meta?.[key];
    const names = Array.isArray(raw) ? raw : [raw];
    for (const name of names) {
      const clean = String(name ?? "").trim();
      if (!clean) continue;
      if (!groups.has(clean)) groups.set(clean, []);
      groups.get(clean).push(node);
    }
  }
  if (!groups.size) return grid([], empty);
  const names = [...groups.keys()].sort((a, b) => a.localeCompare(b));
  return `<div class="cinema-groups">${names
    .map(
      (name) => `<section class="panel cinema-group" aria-labelledby="gb-${esc(name.replace(/\W+/g, "-"))}">
        <div class="panel-head">
          <h2 id="gb-${esc(name.replace(/\W+/g, "-"))}">${esc(name)}</h2>
          <span class="count">${groups.get(name).length}</span>
        </div>
        <div class="shelf-grid">${groups.get(name).map(card).join("")}</div>
      </section>`,
    )
    .join("")}</div>`;
}

function adaptedList(list, empty) {
  if (!list.length) return grid([], empty);
  // The row holds two links (the book and the film), so it cannot itself be an
  // <a>: nested anchors are invalid and the browser hoists the inner one.
  return `<div class="list">${list
    .map((node) => {
      const title = String(node.meta?.adaptedMovie ?? "").trim();
      const film = findByTitle(title);
      const filmLink = film
        ? `<a href="#/node/${esc(film.id)}">${esc(title)}</a>`
        : `<strong>${esc(title)}</strong> <span class="meta-text">· film not created</span>`;
      return `<div class="node-row node-row-link">
          <span class="type-mark" data-type="${esc(node.type)}" aria-hidden="true">${TYPE_MARK[node.type]}</span>
          <span class="node-main">
            <a class="node-title" href="#/node/${esc(node.id)}">${esc(node.title)}</a>
            <span class="node-adapt">Adapted to cinema: ${filmLink}${
              node.meta?.year ? ` · ${esc(node.meta.year)}` : ""
            }</span>
          </span>
          <span class="node-right">${statusChip(node)}</span>
        </div>`;
    })
    .join("")}</div>`;
}

function hrefFor(tab, active) {
  const params = new URLSearchParams();
  if (tab !== "all") params.set("tab", tab);
  for (const filter of FILTERS) if (active[filter.key]) params.set(filter.key, active[filter.key]);
  const query = params.toString();
  return `#/books${query ? `?${query}` : ""}`;
}

function filterValues(nodes, filter) {
  const seen = new Map();
  for (const node of nodes) {
    for (const value of filter.read(node.meta ?? {})) {
      const clean = String(value ?? "").trim();
      if (!clean) continue;
      seen.set(clean, (seen.get(clean) ?? 0) + 1);
    }
  }
  return [...seen.keys()].sort((a, b) => a.localeCompare(b));
}

export function renderBooks(view, route) {
  const tab = BOOK_TABS.some((item) => item.key === route.query.get("tab")) ? route.query.get("tab") : "all";
  const active = Object.fromEntries(FILTERS.map((filter) => [filter.key, route.query.get(filter.key) ?? ""]));

  const books = all()
    .filter((node) => node.type === "book")
    .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));

  const inTab = (key) => tabFilter(books, key).filter((node) => matches(node, active));

  const shown = inTab(tab);
  const filtered = Object.values(active).some(Boolean);

  const tabs = BOOK_TABS.map((item) => {
    const count = inTab(item.key).length;
    const current = item.key === tab;
    return `<a class="chip${current ? " is-active" : ""}" href="${hrefFor(item.key, active)}"${
      current ? ' aria-current="true"' : ""
    }>${esc(item.label)}<span class="n">${count}</span></a>`;
  }).join("");

  // A filter is only offered once something is saved under it, so the row stays
  // short and never shows an option nobody uses.
  const filters = FILTERS.map((filter) => {
    const values = filterValues(books, filter);
    if (values.length < 2) return "";
    const pills = values
      .map((value) => {
        const current = active[filter.key] === value;
        const next = { ...active, [filter.key]: current ? "" : value };
        return `<a class="pill${current ? " is-active" : ""}" href="${hrefFor(tab, next)}"${
          current ? ' aria-current="true"' : ""
        }>${esc(value)}</a>`;
      })
      .join("");
    return `<div class="filter-group"><span class="filter-label">${esc(filter.label)}</span><div class="pills">${pills}</div></div>`;
  })
    .filter(Boolean)
    .join("");

  const empty = {
    title: filtered || tab !== "all" ? "Nothing here yet" : "No books yet",
    body:
      filtered || tab !== "all"
        ? "No saved book matches this tab and filter. Clear a filter, or add the book on screen with + Add a book."
        : "Search a title or an author and the cover, author and year arrive from Open Library.",
  };

  const body = GROUP_TABS.has(tab)
    ? grouped(shown, BOOK_TABS.find((item) => item.key === tab).groupBy, empty)
    : tab === "adapted"
      ? adaptedList(shown, empty)
      : grid(shown, empty);

  view.innerHTML = `
    <div class="shelf-head">
      <div class="section-head">
        <h1 class="page-title">Books</h1>
        <span class="count">${books.length} ${books.length === 1 ? "book" : "books"}</span>
      </div>
      <button class="btn btn-primary" type="button" data-open-capture data-capture-type="book">${ADD_LABEL}</button>
    </div>
    <p class="lede">The Book World shelf: what you are reading, what is waiting, and which books became films. Covers and authors fill themselves in from Open Library.</p>

    <div class="chips cinema-tabs" role="group" aria-label="Book views">${tabs}</div>
    ${filters ? `<div class="cinema-filters">${filters}</div>` : ""}

    ${body}
  `;

  view.querySelectorAll(".shelf-art img").forEach((img) => {
    img.addEventListener("error", () => {
      const art = img.closest(".shelf-art");
      img.remove();
      art?.classList.add("is-blank");
    });
  });
}
