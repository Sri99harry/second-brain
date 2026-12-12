import { all } from "../store.js";
import { TYPE_MARK } from "../parser.js";
import { CINEMA_SORTS, CINEMA_STATUS_DEFAULT, cinemaGroupFor } from "../catalog.js";
import {
  CINEMA_HUB_SECTIONS,
  contentTypeOf,
  countLabel,
  hubCards,
  hubSearch,
  readSubState,
  subHref,
  subPage,
  subTitles,
} from "../cinema-lib.js";
import { emptyState } from "../rows.js";
import { esc } from "../util.js";

// Two screens over one shelf. `#/cinema` is the hub: one search box and a grid
// of category cards (types, languages, genres, status). `#/cinema/<axis>/<slug>`
// is one category: back link, its own search, sort and grid/list. Everything a
// card filters by lives in the URL, so every shelf can be linked and reloaded.

const titleCount = (count) => (count === 1 ? "1 title" : `${count} titles`);

function statusChip(node) {
  const status = node.meta?.status || CINEMA_STATUS_DEFAULT;
  const group = cinemaGroupFor(status);
  return `<span class="chip chip-cinema-status" data-group="${esc(group?.key ?? "")}" title="Status: ${esc(
    status,
  )}">${esc(status)}</span>`;
}

function ratingOf(node) {
  const meta = node.meta ?? {};
  return meta.ratingLabel || (Number(meta.rating) > 0 ? `${meta.rating}/10` : "");
}

function typeBadge(node) {
  return `<span class="type-badge">${esc(contentTypeOf(node))}</span>`;
}

function artOf(node, className) {
  const art = node.meta?.poster || "";
  if (art) {
    return `<span class="${className} is-poster"><img src="${esc(
      art,
    )}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" />${typeBadge(node)}</span>`;
  }
  return `<span class="${className} is-blank is-poster" data-type="${esc(node.type)}"><span class="shelf-mark" aria-hidden="true">${
    TYPE_MARK[node.type]
  }</span>${typeBadge(node)}</span>`;
}

function card(node) {
  const meta = node.meta ?? {};
  const genres = [meta.genres ?? []].flat().filter(Boolean).slice(0, 2);
  const rating = ratingOf(node);
  const sub = [meta.year, genres[0]].filter(Boolean).join(" · ");
  return `<a class="shelf-card cinema-card" href="#/node/${esc(node.id)}">
      ${artOf(node, "shelf-art")}
      <span class="shelf-body">
        <span class="shelf-title">${esc(node.title)}</span>
        <span class="shelf-sub">${esc(sub)}</span>
        <span class="shelf-meta">${statusChip(node)}${rating ? `<span class="shelf-rating">${esc(rating)}</span>` : ""}</span>
      </span>
    </a>`;
}

// The list view: the same title with the fields the grid has no room for.
function row(node) {
  const meta = node.meta ?? {};
  const genres = [meta.genres ?? []].flat().filter(Boolean);
  const languages = [meta.languages ?? []].flat().filter(Boolean);
  const directors = [meta.directors ?? []].flat().filter(Boolean);
  const rating = ratingOf(node);
  const line = (values, prefix = "") => (values.length ? `${prefix}${values.join(", ")}` : "");
  const adapted = meta.adaptedFrom || meta.basedOn || "";
  const sub = [line(directors, "Dir. "), line(languages), adapted ? `Adapted from ${adapted}` : ""]
    .filter(Boolean)
    .join(" · ");
  return `<a class="cinema-row" href="#/node/${esc(node.id)}">
      ${artOf(node, "row-art")}
      <span class="row-main">
        <span class="row-title">${esc(node.title)}</span>
        <span class="row-meta">${esc(
          [meta.year, meta.runTime, genres.join(", ")].filter(Boolean).join(" · "),
        )}</span>
        ${sub ? `<span class="row-sub">${esc(sub)}</span>` : ""}
      </span>
      <span class="row-right">${rating ? `<span class="shelf-rating">${esc(rating)}</span>` : ""}${statusChip(node)}</span>
    </a>`;
}

function resultsHtml(nodes, state) {
  if (!nodes.length) return "";
  return state.view === "list"
    ? `<div class="cinema-list">${nodes.map(row).join("")}</div>`
    : `<div class="shelf-grid cinema-grid">${nodes.map(card).join("")}</div>`;
}

function emptyHtml({ title, body }) {
  return emptyState({
    title,
    body,
    actionLabel: "+ Add a film or series",
    actionAttr: `data-open-media data-open-media-group="screen"`,
  });
}

function searchField(state, placeholder, label) {
  return `<div class="cinema-search">
      <input id="cinema-q" type="search" value="${esc(state.q)}" placeholder="${esc(
        placeholder,
      )}" aria-label="${esc(label)}" autocomplete="off" />
    </div>`;
}

function addButton() {
  return `<button class="btn btn-quiet" type="button" data-open-media data-open-media-group="screen">+ Add</button>`;
}

function hubCardsHtml(nodes) {
  const sections = CINEMA_HUB_SECTIONS.map((section) => ({
    ...section,
    cards: hubCards(nodes, section.key).filter((entry) => entry.count > 0),
  })).filter((section) => section.cards.length);

  if (!sections.length) {
    return emptyHtml({
      title: "No films or series yet",
      body: "Your shelf is empty. Add one title, or run the Notion import in Settings to bring your library across.",
    });
  }

  return sections
    .map(
      (section) => `<section class="hub-section" aria-labelledby="hub-${esc(section.key)}">
        <div class="hub-head">
          <h3 id="hub-${esc(section.key)}">${esc(section.label)}</h3>
          <span class="count">${section.cards.length}</span>
        </div>
        <div class="hub-grid">${section.cards
          .map(
            (entry) => `<a class="hub-card" href="${esc(subHref(section.key, entry.slug))}">
              <span class="hub-name">${esc(entry.name)}</span>
              <span class="hub-count">${entry.count}</span>
            </a>`,
          )
          .join("")}</div>
      </section>`,
    )
    .join("");
}

function renderHub(view, route) {
  const nodes = all().filter((node) => node.type === "movie" || node.type === "series");
  const state = readSubState(route.query);

  view.innerHTML = `
    <header class="cinema-head">
      <div class="section-head">
        <h2>Cinema</h2>
        <span class="count" id="cinema-count">${titleCount(nodes.length)}</span>
      </div>
      <div class="cinema-head-actions">${addButton()}</div>
    </header>
    ${searchField(state, "Search every film and series", "Search films and series")}
    <div id="cinema-body"></div>`;

  const body = view.querySelector("#cinema-body");
  const input = view.querySelector("#cinema-q");

  const draw = () => {
    const shown = state.q ? hubSearch(nodes, state.q) : [];
    if (!state.q) {
      body.innerHTML = hubCardsHtml(nodes);
      return;
    }
    body.innerHTML = shown.length
      ? `<div class="cinema-results-head"><p class="results-line">${titleCount(
          shown.length,
        )} matching “${esc(state.q)}”</p></div>${resultsHtml(shown, state)}`
      : emptyHtml({
          title: "Nothing matches that search",
          body: `No film or series matches “${state.q}”. Try a director, a language or a year.`,
        });
  };

  input.addEventListener("input", () => {
    state.q = input.value.trim();
    history.replaceState(null, "", state.q ? `#/cinema?q=${encodeURIComponent(state.q)}` : "#/cinema");
    draw();
  });

  draw();
}

function renderSubPage(view, route) {
  const nodes = all().filter((node) => node.type === "movie" || node.type === "series");
  const [kind, slug] = [route.segments[1], route.segments[2]];
  const state = readSubState(route.query);
  const page = subPage(nodes, kind, slug);

  if (!page) {
    view.innerHTML = `
      <header class="cinema-head">
        <div class="section-head"><h2>Category not found</h2></div>
        <div class="cinema-head-actions">${addButton()}</div>
      </header>
      <p class="cinema-note">No category lives at this address. <a href="#/cinema">Back to Cinema</a>.</p>`;
    return;
  }

  view.innerHTML = `
    <header class="cinema-head">
      <a class="cinema-back" href="#/cinema"><span aria-hidden="true">←</span> Cinema</a>
      <div class="section-head">
        <h2>${esc(page.name)}</h2>
        <span class="count" id="cinema-count"></span>
      </div>
      <div class="cinema-head-actions">${addButton()}</div>
    </header>
    <div class="cinema-subbar">
      ${searchField(state, `Search in ${page.name.toLowerCase()}`, `Search within ${page.name}`)}
      <label class="cinema-sort"><span class="sr-only">Sort by</span>
        <select id="cinema-sort">${CINEMA_SORTS.map(
          (sort) => `<option value="${esc(sort.key)}"${sort.key === state.sort ? " selected" : ""}>${esc(
            sort.label,
          )}</option>`,
        ).join("")}</select>
      </label>
      <div class="view-toggle" role="group" aria-label="Layout">
        <button class="icon-btn" type="button" data-view="grid" aria-pressed="${state.view === "grid"}">Grid</button>
        <button class="icon-btn" type="button" data-view="list" aria-pressed="${state.view === "list"}">List</button>
      </div>
    </div>
    <div id="cinema-body"></div>`;

  const body = view.querySelector("#cinema-body");
  const count = view.querySelector("#cinema-count");
  const input = view.querySelector("#cinema-q");
  const sort = view.querySelector("#cinema-sort");

  const draw = () => {
    const shown = subTitles(nodes, page, state);
    count.textContent = countLabel(page, shown.length);
    body.innerHTML = shown.length
      ? resultsHtml(shown, state)
      : state.q
        ? emptyHtml({
            title: "Nothing matches in this category",
            body: `No title in ${page.name} matches “${state.q}”. Clear the search to see the whole category.`,
          })
        : emptyHtml({
            title: `Nothing in ${page.name} yet`,
            body: "This category is empty. Add a title, or pick another category on the Cinema hub.",
          });
    view.querySelectorAll("[data-view]").forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.view === state.view));
    });
  };

  const sync = () => history.replaceState(null, "", subHref(page.kind, page.slug, state));

  input.addEventListener("input", () => {
    state.q = input.value.trim();
    sync();
    draw();
  });

  sort.addEventListener("change", () => {
    state.sort = sort.value;
    sync();
    draw();
  });

  view.querySelectorAll("[data-view]").forEach((button) => {
    button.addEventListener("click", () => {
      state.view = button.dataset.view === "list" ? "list" : "grid";
      sync();
      draw();
    });
  });

  draw();
}

export function renderCinema(view, route) {
  if (route.segments && route.segments.length > 2) renderSubPage(view, route);
  else renderHub(view, route);
}
