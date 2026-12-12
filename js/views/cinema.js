import { all } from "../store.js";
import { TYPE_MARK } from "../parser.js";
import {
  CINEMA_DIRECTORY,
  CINEMA_SORTS,
  CINEMA_STATUS_BUCKETS,
  CINEMA_STATUS_DEFAULT,
  cinemaGroupFor,
  isCinemaType,
} from "../catalog.js";
import {
  CINEMA_FILTERS,
  activeChips,
  cinemaFilterCount,
  cinemaHref,
  clearCinemaFilters,
  contentTypeOf,
  directoryEntries,
  directoryHref,
  filterOptions,
  matchesState,
  readCinemaState,
  shelfCounts,
  sortCinema,
} from "../cinema-lib.js";
import { emptyState } from "../rows.js";
import { esc } from "../util.js";
import { fillCardHtml, wireFillCard } from "./tmdb-fill.js";

// One page over the whole shelf: search on top, a row of status pills, one
// content-type bar, and the advanced filters in a drawer. Nothing here is a
// separate saved view any more — the state lives in the URL, so a filtered
// shelf can be linked, reloaded and shared.

const statusOf = (node) => node.meta?.status || CINEMA_STATUS_DEFAULT;

function statusChip(node) {
  const status = statusOf(node);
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

function listHtml(nodes) {
  return `<div class="cinema-list">${nodes.map(row).join("")}</div>`;
}

function gridHtml(nodes) {
  return `<div class="shelf-grid cinema-grid">${nodes.map(card).join("")}</div>`;
}

function emptyHtml() {
  return emptyState({
    title: "Nothing matches yet",
    body: "No saved title matches this search and these filters. Clear a filter, or add the film or series on screen.",
    actionLabel: "+ Add a film or series",
    actionAttr: `data-open-media data-open-media-group="screen"`,
  });
}

function filterGroupHtml(filter, nodes, state) {
  const options = filterOptions(nodes, filter);
  if (!options.length) return "";
  const wanted = state.filters[filter.key] ?? new Set();
  const rows = options
    .map(
      (option) => `<label class="opt">
        <input type="checkbox" value="${esc(option.value)}" data-filter="${esc(filter.key)}"${
          wanted.has(option.value) ? " checked" : ""
        } />
        <span class="opt-name">${esc(option.value)}</span>
        <span class="opt-count">${option.count}</span>
      </label>`,
    )
    .join("");
  return `<section class="filter-group" aria-labelledby="f-${esc(filter.key)}">
      <div class="filter-head">
        <h3 id="f-${esc(filter.key)}">${esc(filter.label)}</h3>
        <span class="count">${options.length}</span>
      </div>
      <div class="opt-list">${rows}</div>
    </section>`;
}

function directoryHtml(nodes, state) {
  return CINEMA_DIRECTORY.map((directory) => {
    const entries = directoryEntries(nodes, directory);
    if (!entries.length) return "";
    return `<div class="dir-block">
        <h3 class="dir-head">${esc(directory.label)}</h3>
        <div class="dir-grid">${entries
          .map(
            (entry) => `<a class="dir-tile" href="${directoryHref(directory, entry.name, state)}">
              <span class="dir-name">${esc(entry.name)}</span>
              <span class="dir-count">${entry.count}<span class="sr-only"> ${
                entry.count === 1 ? "title" : "titles"
              }</span></span>
            </a>`,
          )
          .join("")}</div>
      </div>`;
  })
    .filter(Boolean)
    .join("");
}

export function renderCinema(view, route) {
  const films = all().filter((node) => isCinemaType(node.type));
  const counts = shelfCounts(films);
  const state = readCinemaState(route.query);

  const statusPills = CINEMA_STATUS_BUCKETS.map(
    (bucket) => `<button class="chip" type="button" data-status="${esc(bucket.key)}" aria-pressed="${
      (bucket.key === "all" ? "" : bucket.key) === state.status
    }">${esc(bucket.label)}<span class="n" data-status-count="${esc(bucket.key)}">${counts.byStatus[bucket.key] ?? 0}</span></button>`,
  ).join("");

  const typeButtons = [{ key: "", label: "All types", count: counts.total }]
    .concat(Object.entries(counts.byType).map(([label, count]) => ({ key: label, label, count })))
    .filter((entry) => entry.key === "" || entry.count > 0)
    .map(
      (entry) => `<button class="chip" type="button" data-type-key="${esc(entry.key)}" aria-pressed="${
        entry.key === state.type
      }">${esc(entry.label)}<span class="n">${entry.count}</span></button>`,
    )
    .join("");

  const sortOptions = CINEMA_SORTS.map(
    (sort) => `<option value="${esc(sort.key)}"${sort.key === state.sort ? " selected" : ""}>${esc(sort.label)}</option>`,
  ).join("");

  view.innerHTML = `
    <div class="shelf-head cinema-head">
      <div class="section-head">
        <h1 class="page-title">Cinema</h1>
        <span class="count" id="cinema-count"></span>
      </div>
      <div class="cinema-head-actions">
        <button class="btn btn-quiet" type="button" data-open-tools>Library tools</button>
        <button class="btn btn-primary" type="button" data-open-media data-open-media-group="screen">+ Add</button>
      </div>
    </div>

    <form class="cinema-search" id="cinema-search" role="search">
      <div class="search-bar">
        <svg viewBox="0 0 24 24" aria-hidden="true" width="18" height="18"><circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" stroke-width="2"/><path d="M16.5 16.5 21 21" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
        <input id="cinema-q" type="search" name="q" autocomplete="off" spellcheck="false" value="${esc(
          state.q,
        )}" placeholder="Search titles, people, genres, languages, years" aria-label="Search films and series" />
        <button class="clear" type="button" data-clear-q aria-label="Clear search"${state.q ? "" : " hidden"}>×</button>
      </div>
      <button class="btn cinema-filters-btn" type="button" data-open-filters aria-expanded="false" aria-controls="cinema-drawer">
        Filters<span class="n" id="cinema-filter-count"${cinemaFilterCount(state) ? "" : " hidden"}>${cinemaFilterCount(
          state,
        )}</span>
      </button>
    </form>

    <div class="chips cinema-pills" role="group" aria-label="Watching status">${statusPills}</div>
    <div class="chips cinema-typebar" role="group" aria-label="Content type">${typeButtons}</div>

    <div class="cinema-bar">
      <p class="result-count" id="cinema-result-count" role="status"></p>
      <div class="cinema-active" id="cinema-active"></div>
      <div class="cinema-bar-actions">
        <label class="cinema-sort">
          <span class="sr-only">Sort by</span>
          <select id="cinema-sort" class="select">${sortOptions}</select>
        </label>
        <div class="view-toggle" role="group" aria-label="Layout">
          <button type="button" data-view="grid" aria-pressed="${state.view === "grid"}">Grid</button>
          <button type="button" data-view="list" aria-pressed="${state.view === "list"}">List</button>
        </div>
      </div>
    </div>

    <div id="cinema-results"></div>

    <div class="cinema-layer" id="cinema-drawer" hidden aria-hidden="true">
      <div class="cinema-backdrop" data-close-layer></div>
      <div class="cinema-drawer" role="dialog" aria-modal="true" aria-labelledby="cinema-drawer-title">
        <div class="drawer-head">
          <h2 id="cinema-drawer-title">Filters</h2>
          <button class="icon-btn" type="button" data-close-layer aria-label="Close filters">×</button>
        </div>
        <div class="drawer-body" id="cinema-filter-body">${CINEMA_FILTERS.map((filter) =>
          filterGroupHtml(filter, films, state),
        ).join("")}</div>
        <div class="drawer-foot">
          <button class="btn btn-quiet" type="button" data-clear-filters>Clear all</button>
          <button class="btn btn-primary" type="button" data-close-layer>
            Show <span id="cinema-drawer-count">0</span> titles
          </button>
        </div>
      </div>
    </div>

    <div class="cinema-layer" id="cinema-tools" hidden aria-hidden="true">
      <div class="cinema-backdrop" data-close-layer></div>
      <div class="cinema-drawer" role="dialog" aria-modal="true" aria-labelledby="cinema-tools-title">
        <div class="drawer-head">
          <h2 id="cinema-tools-title">Library tools</h2>
          <button class="icon-btn" type="button" data-close-layer aria-label="Close library tools">×</button>
        </div>
        <div class="drawer-body">
          <div id="cinema-fill">${fillCardHtml()}</div>
          <section class="tools-browse">
            <h3 class="dir-head">Browse by</h3>
            ${directoryHtml(films, state)}
          </section>
        </div>
      </div>
    </div>
  `;

  const $ = (selector) => view.querySelector(selector);
  const input = $("#cinema-q");
  const results = $("#cinema-results");
  const countEl = $("#cinema-count");
  const resultCount = $("#cinema-result-count");
  const activeEl = $("#cinema-active");
  const filtersBtn = $("[data-open-filters]");
  const filterBadge = $("#cinema-filter-count");
  const drawer = $("#cinema-drawer");
  const tools = $("#cinema-tools");
  const filterBody = $("#cinema-filter-body");
  const drawerCount = $("#cinema-drawer-count");
  const clearQ = $("[data-clear-q]");

  let lastLayerTrigger = null;
  const openLayer = (layer, trigger) => {
    if (!layer) return;
    lastLayerTrigger = trigger ?? null;
    layer.hidden = false;
    layer.removeAttribute("aria-hidden");
    document.body.style.overflow = "hidden";
    filtersBtn.setAttribute("aria-expanded", String(layer === drawer));
    const focusable = layer.querySelector("input, select, button");
    focusable?.focus({ preventScroll: true });
  };

  const closeLayer = (layer) => {
    if (!layer || layer.hidden) return;
    layer.hidden = true;
    layer.setAttribute("aria-hidden", "true");
    if (!tools.hidden || !drawer.hidden) return;
    document.body.style.overflow = "";
    filtersBtn.setAttribute("aria-expanded", "false");
    lastLayerTrigger?.focus?.({ preventScroll: true });
    lastLayerTrigger = null;
  };

  const drawerTitle = (n) => `${n} ${n === 1 ? "title" : "titles"}`;

  function paint({ url = true } = {}) {
    const ordered = sortCinema(films.filter((node) => matchesState(node, state)), state.sort);

    results.innerHTML = ordered.length
      ? state.view === "list"
        ? listHtml(ordered)
        : gridHtml(ordered)
      : emptyHtml();

    countEl.textContent =
      ordered.length === films.length
        ? drawerTitle(films.length)
        : `${ordered.length} of ${films.length} titles`;
    resultCount.textContent = drawerTitle(ordered.length);
    if (drawerCount) drawerCount.textContent = String(ordered.length);

    for (const button of view.querySelectorAll("[data-status]")) {
      const key = button.dataset.status;
      button.setAttribute("aria-pressed", String((key === "all" ? "" : key) === state.status));
    }
    for (const button of view.querySelectorAll("[data-type-key]")) {
      button.setAttribute("aria-pressed", String(button.dataset.typeKey === state.type));
    }
    for (const button of view.querySelectorAll("[data-view]")) {
      button.setAttribute("aria-pressed", String(button.dataset.view === state.view));
    }

    const chips = activeChips(state);
    activeEl.innerHTML = chips.length
      ? `${chips
          .map(
            (chip) => `<button class="chip chip-remove" type="button" data-chip-key="${esc(
              chip.key,
            )}" data-chip-value="${esc(chip.value)}" aria-label="Remove filter ${esc(chip.label)}">${esc(
              chip.label,
            )}<span aria-hidden="true"> ×</span></button>`,
          )
          .join("")}<button class="chip chip-clear" type="button" data-clear-filters>Clear all</button>`
      : "";

    const active = cinemaFilterCount(state);
    filterBadge.textContent = String(active);
    filterBadge.hidden = !active;

    if (clearQ) clearQ.hidden = !state.q;

    if (url) history.replaceState(null, "", cinemaHref(state));
  }

  function rerenderDrawer() {
    filterBody.innerHTML = CINEMA_FILTERS.map((filter) => filterGroupHtml(filter, films, state)).join("");
  }

  function toggleValue(key, value) {
    const set = state.filters[key] ?? new Set();
    if (set.has(value)) set.delete(value);
    else set.add(value);
    state.filters[key] = set;
    paint();
  }

  input.addEventListener("input", () => {
    state.q = input.value.trim();
    paint();
  });

  $("#cinema-search").addEventListener("submit", (event) => event.preventDefault());

  clearQ.addEventListener("click", () => {
    input.value = "";
    state.q = "";
    paint();
    input.focus();
  });

  filtersBtn.addEventListener("click", () => openLayer(drawer, filtersBtn));
  $("[data-open-tools]").addEventListener("click", (event) => openLayer(tools, event.currentTarget));

  view.addEventListener("click", (event) => {
    const close = event.target.closest("[data-close-layer]");
    if (close) {
      closeLayer(close.closest(".cinema-layer"));
      return;
    }

    const status = event.target.closest("[data-status]");
    if (status) {
      const key = status.dataset.status;
      state.status = key === "all" || key === state.status ? "" : key;
      paint();
      return;
    }

    const type = event.target.closest("[data-type-key]");
    if (type) {
      state.type = type.dataset.typeKey === state.type ? "" : type.dataset.typeKey;
      paint();
      return;
    }

    const layout = event.target.closest("[data-view]");
    if (layout) {
      state.view = layout.dataset.view === "list" ? "list" : "grid";
      paint();
      return;
    }

    const chip = event.target.closest("[data-chip-key]");
    if (chip) {
      const key = chip.dataset.chipKey;
      const value = chip.dataset.chipValue;
      if (key === "q") {
        state.q = "";
        input.value = "";
      } else if (key === "status") {
        state.status = "";
      } else if (key === "type") {
        state.type = "";
      } else if (key === "adapted") {
        state.adapted = false;
      } else if (state.filters[key]) {
        state.filters[key].delete(value);
      }
      paint();
      rerenderDrawer();
      return;
    }

    if (event.target.closest("[data-clear-filters]")) {
      const cleared = clearCinemaFilters(state);
      state.status = cleared.status;
      state.type = cleared.type;
      state.adapted = cleared.adapted;
      state.filters = cleared.filters;
      paint();
      rerenderDrawer();
    }
  });

  filterBody.addEventListener("change", (event) => {
    const box = event.target.closest("[data-filter]");
    if (!box) return;
    toggleValue(box.dataset.filter, box.value);
  });

  $("#cinema-sort").addEventListener("change", (event) => {
    state.sort = event.target.value;
    paint();
  });

  // A poster that fails to load leaves the drawn placeholder instead of a hole.
  results.addEventListener(
    "error",
    (event) => {
      const img = event.target;
      if (!(img instanceof HTMLImageElement)) return;
      const art = img.closest(".shelf-art, .row-art");
      img.remove();
      art?.classList.add("is-blank");
    },
    true,
  );

  view.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (!drawer.hidden) {
      event.stopPropagation();
      closeLayer(drawer);
    } else if (!tools.hidden) {
      event.stopPropagation();
      closeLayer(tools);
    }
  });

  // "/" jumps to the search field — Cinema owns it while this page is open, so
  // app.js leaves the shortcut to the page.
  const onSlash = (event) => {
    if (!view.isConnected) {
      document.removeEventListener("keydown", onSlash);
      return;
    }
    if (event.metaKey || event.ctrlKey || event.key !== "/") return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? "")) return;
    event.preventDefault();
    input.focus();
  };
  document.addEventListener("keydown", onSlash);

  wireFillCard(view);
  paint({ url: false });
}
