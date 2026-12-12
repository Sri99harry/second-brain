import { all, findByTitle } from "../store.js";
import { TYPE_MARK } from "../parser.js";
import {
  CINEMA_STATUS,
  CINEMA_STATUS_DEFAULT,
  CINEMA_TABS,
  MEDIA_CATALOG,
  cinemaGroupFor,
  isCinemaType,
} from "../catalog.js";
import { emptyState } from "../rows.js";
import { esc } from "../util.js";

// The Notion "Pictures" setup, drawn as one dataset: tabs replace the twelve
// saved views and filter pills replace the lookup tables. Every pill lists the
// values actually saved on nodes, so an import adds its vocabulary by itself.

const FILTERS = [
  { key: "status", label: "Status", read: (meta) => [meta.status].filter(Boolean) },
  { key: "rating", label: "Rating", read: (meta) => [meta.ratingLabel].filter(Boolean) },
  { key: "genre", label: "Genre", read: (meta) => meta.genres ?? [] },
  { key: "lang", label: "Language", read: (meta) => meta.languages ?? [] },
  { key: "type", label: "Type", read: (meta) => meta.types ?? [] },
  { key: "where", label: "Where to watch", read: (meta) => meta.whereToWatch ?? [] },
];

const GROUP_TABS = new Set(["directors", "actors"]);

const statusOf = (node) => node.meta?.status || CINEMA_STATUS_DEFAULT;

function hasRewatch(node) {
  const value = node.meta?.rewatch;
  if (value === true) return true;
  const text = String(value ?? "").trim().toLowerCase();
  return Boolean(text) && text !== "no" && text !== "none" && text !== "false";
}

function adaptedTitle(node) {
  return node.meta?.adaptedFrom || node.meta?.basedOn || "";
}

// The book is a real node once it exists, so the adaptation links to it; until
// then the title stays plain text instead of a dead link.
function adaptedLink(title) {
  const book = findByTitle(title);
  return book
    ? `<a href="#/node/${esc(book.id)}">${esc(title)}</a>`
    : `<strong>${esc(title)}</strong>`;
}

function matches(node, active) {
  const meta = node.meta ?? {};
  for (const filter of FILTERS) {
    const wanted = active[filter.key];
    if (!wanted) continue;
    const values = filter.read(meta).map((value) => String(value));
    if (!values.includes(wanted)) return false;
  }
  return true;
}

function tabFilter(nodes, tab) {
  const entry = CINEMA_TABS.find((item) => item.key === tab);
  if (!entry || entry.key === "all") return nodes;
  if (entry.statuses) return nodes.filter((node) => entry.statuses.includes(statusOf(node)));
  if (entry.flag === "rewatch") return nodes.filter(hasRewatch);
  if (entry.flag === "adaptedFrom") return nodes.filter((node) => adaptedTitle(node));
  return nodes;
}

function subtitle(node) {
  const meta = node.meta ?? {};
  const bits = [meta.year, (meta.genres ?? [])[0], (meta.types ?? [])[0]].filter(Boolean);
  return bits.length ? bits.join(" · ") : MEDIA_CATALOG[node.type]?.label ?? "Title";
}

function statusChip(node) {
  const status = statusOf(node);
  const group = cinemaGroupFor(status);
  return `<span class="chip chip-cinema-status" data-group="${esc(group?.key ?? "")}" title="Status: ${esc(
    status,
  )}">${esc(status)}</span>`;
}

function card(node) {
  const meta = node.meta ?? {};
  const art = meta.poster || "";
  const rating = meta.ratingLabel || (Number(meta.rating) > 0 ? `${meta.rating}/10` : "");
  return `<a class="shelf-card" href="#/node/${esc(node.id)}">
      ${
        art
          ? `<span class="shelf-art is-poster"><img src="${esc(art)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" /></span>`
          : `<span class="shelf-art is-blank is-poster" data-type="${esc(node.type)}"><span class="shelf-mark" aria-hidden="true">${TYPE_MARK[node.type]}</span></span>`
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
    return `<div id="cinema-grid">${emptyState({
      ...empty,
      actionLabel: "+ Add a film or series",
      actionAttr: `data-open-media data-open-media-group="screen"`,
    })}</div>`;
  }
  return `<div class="shelf-grid" id="cinema-grid">${nodes.map(card).join("")}</div>`;
}

function grouped(list, key, empty) {
  const groups = new Map();
  for (const node of list) {
    for (const name of node.meta?.[key] ?? []) {
      const clean = String(name).trim();
      if (!clean) continue;
      if (!groups.has(clean)) groups.set(clean, []);
      groups.get(clean).push(node);
    }
  }
  if (!groups.size) return grid([], empty);
  const names = [...groups.keys()].sort((a, b) => a.localeCompare(b));
  return `<div class="cinema-groups">${names
    .map(
      (name) => `<section class="panel cinema-group" aria-labelledby="g-${esc(name.replace(/\W+/g, "-"))}">
        <div class="panel-head">
          <h2 id="g-${esc(name.replace(/\W+/g, "-"))}">${esc(name)}</h2>
          <span class="count">${groups.get(name).length}</span>
        </div>
        <div class="shelf-grid">${groups.get(name).map(card).join("")}</div>
      </section>`,
    )
    .join("")}</div>`;
}

function adaptedList(list, empty) {
  if (!list.length) return grid([], empty);
  return `<div class="list">${list
    .map((node) => {
      const title = adaptedTitle(node);
      // The row holds two links (the title and the book), so it cannot itself be
      // an <a>: nested anchors are invalid and the browser hoists the inner one
      // out of the row. The title link is stretched over the row instead.
      return `<div class="node-row node-row-link">
          <span class="type-mark" data-type="${esc(node.type)}" aria-hidden="true">${TYPE_MARK[node.type]}</span>
          <span class="node-main">
            <a class="node-title" href="#/node/${esc(node.id)}">${esc(node.title)}</a>
            <span class="node-adapt">Adapted from ${adaptedLink(title)}${
              node.meta?.movieSeries ? ` · ${esc(node.meta.movieSeries)}` : ""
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
  return `#/cinema${query ? `?${query}` : ""}`;
}

function filterValues(nodes, filter) {
  const seen = new Map();
  for (const node of nodes) {
    for (const value of filter.read(node.meta ?? {})) {
      const clean = String(value).trim();
      if (!clean) continue;
      seen.set(clean, (seen.get(clean) ?? 0) + 1);
    }
  }
  const values = [...seen.keys()];
  if (filter.key === "status") {
    return values.sort((a, b) => {
      const ia = CINEMA_STATUS.indexOf(a);
      const ib = CINEMA_STATUS.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
    });
  }
  return values.sort((a, b) => a.localeCompare(b));
}

export function renderCinema(view, route) {
  const tab = CINEMA_TABS.some((item) => item.key === route.query.get("tab"))
    ? route.query.get("tab")
    : "all";
  const active = Object.fromEntries(FILTERS.map((filter) => [filter.key, route.query.get(filter.key) ?? ""]));

  const films = all()
    .filter((node) => isCinemaType(node.type))
    .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));

  const inTab = (key) =>
    tabFilter(films, key).filter((node) => matches(node, active));

  const shown = inTab(tab);
  const filtered = Object.values(active).some(Boolean);

  const tabs = CINEMA_TABS.map((item) => {
    const count = inTab(item.key).length;
    const current = item.key === tab;
    return `<a class="chip${current ? " is-active" : ""}" href="${hrefFor(item.key, active)}"${
      current ? ' aria-current="true"' : ""
    }>${esc(item.label)}<span class="n">${count}</span></a>`;
  }).join("");

  // A filter is only offered once something is saved under it, so the row stays
  // short and never shows a Notion option nobody uses.
  const filters = FILTERS.map((filter) => {
    const values = filterValues(films, filter);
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
    title: filtered || tab !== "all" ? "Nothing here yet" : "No films or series yet",
    body:
      filtered || tab !== "all"
        ? "No saved title matches this tab and filter. Clear a filter, or add the film on screen with + Add a film or series."
        : "Search a film or a series once and the poster, year, genres and overview arrive with it.",
  };

  const body = GROUP_TABS.has(tab)
    ? grouped(shown, CINEMA_TABS.find((item) => item.key === tab).groupBy, empty)
    : tab === "adapted"
      ? adaptedList(shown, empty)
      : grid(shown, empty);

  view.innerHTML = `
    <div class="shelf-head">
      <div class="section-head">
        <h1 class="page-title">Cinema</h1>
        <span class="count">${films.length} ${films.length === 1 ? "title" : "titles"}</span>
      </div>
      <button class="btn btn-primary" type="button" data-open-media data-open-media-group="screen">+ Add a film or series</button>
    </div>
    <p class="lede">Films and series with the Notion Properties, watching status and live progress. Books and playlists stay one tap away.</p>

    <div class="chips" role="group" aria-label="Shelves">
      <a class="chip is-active" href="#/cinema" aria-current="true">Films &amp; series</a>
      <a class="chip" href="#/shelves?kind=book">Books</a>
      <a class="chip" href="#/shelves?kind=playlist">Playlists</a>
    </div>

    <div class="chips cinema-tabs" role="group" aria-label="Cinema views">${tabs}</div>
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
