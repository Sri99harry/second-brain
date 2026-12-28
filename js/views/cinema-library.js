import { cinemaRecords } from "../cinema/metadata.js";
import { bindCinemaGallery } from "../cinema/landing.js";
import { formatPoster, openManageFormats } from "../cinema/manage-formats.js";
import { FORMAT_LIBRARY_PRESENTATION, cinemaFormatScope, cinemaFormatTheme, formatNavigation, syncFormatExplore } from "../cinema/format-scope.js";
import { all, flush, getSettings, openCinemaLibrarySettings, openCinemaDetails, save, setSettings } from "../store.js";
import { summarizeViewingHistory } from "../cinema/ratings/viewing-engine.js";
import { esc } from "../util.js";
import { FILM_INDUSTRIES, matchesCategoryTitle } from "../cinema-categories.js";
import {
  DEFAULT_FORMATS,
  UNSUPPORTED_FIELDS,
  buildFormats,
  deleteFormat,
  formatIconSvg,
  normalizeFormatState,
  setTitleFormat,
  setTitleIndustries,
} from "../cinema-library-adapter.js";
// The pure library engine from cinema-library-demo, reused unchanged. It is a
// self-contained IIFE that publishes the global `CinemaLibrary` on import.
import "../../cinema-library-demo/library-lib.js";

const L = globalThis.CinemaLibrary;

L.UNSUPPORTED.splice(0, L.UNSUPPORTED.length, ...UNSUPPORTED_FIELDS);
// The stored record keeps a list of directors; the demo engine expects one.
L.GROUPS.director.get = (t) => (t.directors?.length ? t.directors : t.director ? [t.director] : []);
const SUPPORTED = new Set([
  "genre", "subgenre", "mood", "sourceType", "availability", "verdict", "excellence", "watchedYear",
  "language",
  "audioLanguage",
  "country",
  "industry",
  "writer",
  "character",
  "director",
  "actor",
  "platform",
  "status",
]);
const basicGroups = () => Object.keys(L.GROUPS).filter((k) => L.GROUPS[k].basic && SUPPORTED.has(k));
const advancedGroups = () =>
  Object.keys(L.GROUPS).filter((k) => !L.GROUPS[k].basic && SUPPORTED.has(k));

// Persisted in the store's existing device-local settings (`sb:v1:settings`):
// `cinemaFormats` = { formats, assignments } — `assignments` is only the legacy
// fallback for explicit title assignments — and `cinemaLibrary` =
// { prefs, saved }. A title's format assignment lives on its synced node as
// `meta.formatId`; an empty value means the inferred format.
const FORMAT_SETTING = "cinemaFormats";

function readFormatState() {
  return normalizeFormatState(getSettings()[FORMAT_SETTING]);
}

function writeFormatState(state) {
  setSettings({ [FORMAT_SETTING]: state }, { silent: true });
}

let libStore = null;
let librarySession = null;
function store() {
  if (!librarySession?.current()) throw Error("Reopen the library for this account.");
  return libStore;
}

let page = null;
let libraryReturn = null;

export function markCinemaTitleVisit() {
  if (libraryReturn?.titleHref === location.hash) libraryReturn.visited = true;
}

const FORMAT_LIBRARY_PAGE_SIZE = 36;

function isThemedFormatLibrary(format) {
  return Boolean(format?.formatScope);
}

function matchesLibrary(t, format) {
  const id = format.formatScope?.id;
  if (id && !t.formats.includes(id)) return false;
  if (format.category) return matchesCategoryTitle(t, format.category);
  return Boolean(id) || t.formats.includes(format.id);
}

function statusLabel(status) {
  if (status === "unknown") return "Unknown";
  const found = L.STATUSES.find((s) => s.id === status);
  return found ? found.label : status;
}

function formatPick(t) {
  const current = t.assignedFormatId || "";
  const inferred = catalog.formats.find((f) => f.id === t.defaultFormatId);
  const defaultLabel = inferred ? `Default (${inferred.name})` : "Default";
  return `<label class="lib-format-pick"><span class="lib-visually-hidden">Format for ${esc(t.name)}</span>
    <select data-title-format="${esc(t.id)}">
      <option value="" ${current ? "" : "selected"}>${esc(defaultLabel)}</option>
      ${catalog.formats
        .map((f) => `<option value="${esc(f.id)}" ${current === f.id ? "selected" : ""}>${esc(f.name)}</option>`)
        .join("")}
    </select></label>`;
}

function industryPick(t) {
  const list = Array.isArray(t.industries) && t.industries.length ? t.industries : t.industry ? [t.industry] : [];
  const label = list.length ? `Industries (${list.length})` : "Industries";
  return `<button type="button" class="lib-industry-btn" data-industry-edit="${esc(t.id)}" title="${esc(
    list.length ? list.join(", ") : "Assign film industries",
  )}">${esc(label)}</button>`;
}

function personalRating(t) {
  return t.score75 != null
    ? `${Number(t.score75.toFixed(2))}/75`
    : t.ratingLabel || (t.rating != null ? `${t.rating}/10` : "");
}

function card(t) {
  const art = t.poster
    ? `<span class="lib-poster lib-poster-grid is-photo"><img src="${esc(t.poster)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" />${
        t.favorite ? '<span class="lib-fav" title="Favorite">★</span>' : ""
      }</span>`
    : demoPoster(t, "grid");
  const rating = esc(personalRating(t));
  const status = statusLabel(t.status);
  return `<li class="lib-card"><a class="lib-card-inner" href="#/cinema/title/${encodeURIComponent(t.id)}">
    ${art}
    <div class="lib-card-body">
      <h3>${esc(t.name)}</h3>
      <p class="lib-meta">${metaLine(t)}</p>
      <p class="lib-tags">${esc(t.genres.join(", "))}</p>
      <p class="lib-people">${t.director ? "Dir. " + esc(t.director) : ""}${
        rating ? " · " + rating : ""
      }</p>
    </div>
    <span class="lib-badge" data-status="${esc(t.status)}" title="Stored status: ${esc(t.storedStatus || "—")}">${esc(status)}</span>
  </a>${formatPick(t)}${industryPick(t)}</li>`;
}

const LIBRARY_ICONS = {
  search: '<circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 4.5 4.5"/>',
  filters: '<path d="M4 7h16M4 12h16M4 17h16"/><path d="M8 5v4m7 1v4m-5 1v4" stroke-width="3"/>',
  add: '<path d="M12 5v14M5 12h14"/>',
  next: '<path d="m10 6 6 6-6 6"/>',
  tag: '<path d="M4 4h8l8 8-8 8-8-8V4Z"/><path d="M8 8h.01"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  grid: '<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/>',
  list: '<rect x="3" y="4" width="18" height="7" rx="1.5"/><rect x="3" y="14" width="18" height="7" rx="1.5"/><path d="M8 4v7m0 3v7m4-13h5m-5 10h5"/>',
  sort: '<path d="M4 7h13m-13 5h9m-9 5h5m8-3 3 3 3-3"/>',
  shuffle: '<path d="M4 7h2c4 0 5 10 10 10h4m-3-3 3 3-3 3M4 17h2c1.3 0 2.2-1 3-2.5m4-5c.8-1.5 1.7-2.5 3-2.5h4m-3-3 3 3-3 3"/>',
  all: '<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M8 9h8m-8 6h8"/>',
  watched: '<circle cx="12" cy="12" r="8.5"/><path d="m8.5 12 2.3 2.3 4.7-4.8"/>',
  "to-watch": '<path d="M17 20l-5-3-5 3V6a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2z"/>',
  favorites: '<path d="M20.5 8.6c0-4-5-5.6-8.5-1.6-3.5-4-8.5-2.4-8.5 1.6 0 4.6 8.5 9.8 8.5 9.8s8.5-5.2 8.5-9.8z"/>',
  unfinished: '<circle cx="12" cy="12" r="8.5"/><path d="M10 9v6m4-6v6"/>',
  rewatch: '<path d="M5 12a7 7 0 1 1 2 5m-2-9v4h4"/>',
  "shouldnt-watch": '<circle cx="12" cy="12" r="8.5"/><path d="m6 6 12 12"/>',
};

function libraryIcon(name) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${LIBRARY_ICONS[name]}</svg>`;
}

function formatEntry(t, compact) {
  const rating = personalRating(t);
  const personal = `<span class="format-library-personal">
    <span>${esc(statusLabel(t.status))}</span>
    ${rating ? `<span class="format-library-rating" aria-label="Personal rating ${esc(rating)}">&#9733; ${esc(rating)}</span>` : ""}
    ${!compact && t.wantToRewatch ? "<span>Want to rewatch</span>" : ""}
    ${!compact ? '<span class="format-library-touch-hint">Tap again to open</span>' : ""}
  </span>`;
  const metadata = [t.year, t.genres.slice(0, 2).join(", ")].filter(Boolean);
  const title = `<h3>${esc(t.name)}</h3>`;
  return `<li class="format-library-entry">
    <a class="format-library-entry-link" data-format-library-id="${esc(t.id)}" href="#/cinema/title/${encodeURIComponent(t.id)}">
      <span class="format-library-poster">
        <span class="format-library-poster-initials" aria-hidden="true">${esc(posterInitials(t.name))}</span>
        ${t.poster ? `<img src="${esc(t.poster)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" data-format-library-poster>` : ""}
        ${compact ? "" : personal}
      </span>
      ${compact ? `<div class="format-library-compact-body">
        ${title}
        ${metadata.length ? `<p class="format-library-compact-meta">${metadata.map(item => esc(item)).join(" &middot; ")}</p>` : ""}
        ${personal}
        <span class="format-library-touch-hint">Tap again to open</span>
      </div>` : title}
    </a>
    <div class="format-library-management">
      <button type="button" class="format-library-icon" data-manage-title="${esc(t.id)}" aria-expanded="false" aria-controls="cinema-title-management" aria-label="Manage ${esc(t.name)}" title="Manage title">${libraryIcon("more")}</button>
    </div>
  </li>`;
}

function row(t) {
  const art = t.poster
    ? `<span class="lib-poster lib-poster-list is-photo"><img src="${esc(t.poster)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" /></span>`
    : demoPoster(t, "list");
  const status = statusLabel(t.status);
  return `<li class="lib-row"><a class="lib-row-inner" href="#/cinema/title/${encodeURIComponent(t.id)}">
    ${art}
    <div class="lib-row-body"><h3>${esc(t.name)}</h3>
      <p class="lib-meta">${metaLine(t)}</p></div>
    <div class="lib-row-side"><span class="lib-badge" data-status="${esc(t.status)}" title="Stored status: ${esc(t.storedStatus || "—")}">${esc(status)}</span>
      <span class="lib-tags">${esc(t.genres.join(", "))}</span></div>
  </a>${formatPick(t)}${industryPick(t)}</li>`;
}

function posterInitials(name) {
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word[0] || "")
    .join("")
    .toUpperCase();
}

function demoPoster(t, size) {
  const initials = posterInitials(t.name);
  let h = 0;
  for (const c of String(t.id)) h = (h * 31 + c.charCodeAt(0)) % 360;
  return `<span class="lib-poster lib-poster-${size}" style="--h:${h}" aria-hidden="true"><span class="lib-poster-letters">${esc(initials)}</span>${
    t.favorite ? '<span class="lib-fav" title="Favorite">★</span>' : ""
  }</span>`;
}

function metaLine(t) {
  const bits = [];
  if (t.year != null) bits.push(esc(t.year));
  if (t.runtime != null) bits.push(esc(t.runtime) + " min");
  if (t.language) bits.push(esc(t.language));
  return bits.join(" · ");
}

function groupSummary(key, picked) {
  if (!picked.length) return "Any";
  if (picked.length === 1) return L.displayValue(key, picked[0]);
  return picked.length + " selected";
}

function multiSelect(key, options, state, transient) {
  const sel = state.groups[key];
  const label = L.GROUPS[key].label;
  const open = transient.openGroup === key;
  const rawQuery = transient.groupQuery[key] || "";
  const q = rawQuery.trim().toLowerCase();
  const picked = sel.values;
  const summary = groupSummary(key, picked);
  let panel = "";
  if (open) {
    const visible = options.filter(
      (o) => !q || String(L.displayValue(key, o)).toLowerCase().includes(q) || String(o).toLowerCase().includes(q),
    );
    const list = visible.length
      ? visible
          .map(
            (o) =>
              `<label class="lib-ms-opt"><input type="checkbox" data-lib-group="${key}" value="${esc(o)}" ${
                picked.includes(o) ? "checked" : ""
              }><span>${esc(L.displayValue(key, o))}</span></label>`,
          )
          .join("")
      : `<p class="lib-ms-empty">No options match "${esc(rawQuery)}".</p>`;
    panel = `<div class="lib-ms-panel">
      <div class="lib-ms-top">
        <input type="search" data-lib-group-search="${key}" value="${esc(rawQuery)}" placeholder="Search ${esc(label.toLowerCase())}…" aria-label="Search ${esc(label)}" autocomplete="off">
        <label class="lib-mode">Match <select data-lib-mode="${key}" aria-label="${esc(label)} match mode"><option value="any" ${
          sel.mode === "any" ? "selected" : ""
        }>Any</option><option value="all" ${sel.mode === "all" ? "selected" : ""}>All</option></select></label>
      </div>
      <div class="lib-ms-list" role="group" aria-label="${esc(label)} options">${list}</div>
      ${
        picked.length
          ? `<button type="button" class="lib-ms-clear" data-lib-action="clear-group" data-group="${key}">Clear ${esc(
              label.toLowerCase(),
            )} (${picked.length})</button>`
          : ""
      }
    </div>`;
  }
  return `<div class="lib-ms${open ? " is-open" : ""}" data-lib-dropdown="${key}">
    <button type="button" class="lib-ms-trigger" data-lib-action="toggle-dropdown" data-group="${key}" aria-expanded="${open}" aria-haspopup="true">
      <span class="lib-ms-label">${esc(label)}</span>
      <span class="lib-ms-value${picked.length ? " has-value" : ""}">${esc(summary)}</span>
      <span class="lib-ms-caret" aria-hidden="true">▾</span>
    </button>
    ${panel}
  </div>`;
}

function scalar(id, label, type, value, extra) {
  return `<label class="lib-field" for="lib-${id}"><span>${label}</span><input id="lib-${id}" data-lib-field="${id}" type="${type}" value="${
    value == null ? "" : esc(value)
  }"${extra || ""}></label>`;
}

const SORT_SECTIONS = [
  ["General", [
    ["addedAt", "Date Added", "Newest", "Oldest"],
    ["name", "Title", "Z–A", "A–Z"],
    ["year", "Release Date", "Newest", "Oldest"],
  ]],
  ["Ratings", [
    ["score75", "Advanced Rating /75", "Highest", "Lowest"],
    ["rating", "Personal Rating", "Highest", "Lowest"],
    ["externalRating", "External Rating", "Highest", "Lowest"],
  ]],
  ["Viewing Activity", [
    ["runtime", "Runtime", "Longest", "Shortest"],
    ["watchCount", "Watch Count", "Most", "Least"],
    ["lastWatched", "Last Watched", "Most Recent", "Oldest"],
  ]],
];

const sortIcons = {
  addedAt: "M5 3v4m14-4v4M3 9h18M4 5h16a1 1 0 0 1 1 1v14H3V6a1 1 0 0 1 1-1Zm8 7v5m-2.5-2.5h5",
  name: "M4 18 9 6l5 12m-8-4h6m4 1 3 3 3-3m-3-9v12",
  year: "M5 3v4m14-4v4M3 9h18M4 5h16a1 1 0 0 1 1 1v14H3V6a1 1 0 0 1 1-1Zm3 9h3m4 0h3",
  score75: "m4 19 5-8 4 4 7-10m-5 0h5v5",
  rating: "m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-2.9-5.6 2.9 1.1-6.2L3 9.6l6.2-.9Z",
  externalRating: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm0 0c-5-5-5-13 0-18 5 5 5 13 0 18ZM4 12h16",
  runtime: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm0-14v5l3 2",
  watchCount: "M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Zm10 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z",
  lastWatched: "M4 10a8 8 0 1 1 1 7M4 5v5h5m3-3v5l3 2",
};

function sortIcon(field) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="${sortIcons[field]}"/></svg>`;
}

function formatSortPanel(sortId, open) {
  const selected = L.SORTS.find(sort => sort.id === sortId) || L.SORTS[0];
  const [, , descending, ascending] = SORT_SECTIONS.flatMap(([, fields]) => fields).find(([field]) => field === selected.field);
  const radio = (group, value, label, checked) => `<label class="format-library-sort-choice">
    <input type="radio" name="format-sort-${group}" value="${value}" data-format-sort-${group} ${checked ? "checked" : ""}>
    <span>${group === "field" ? sortIcon(value) : ""}<span>${label}</span>${group === "field" ? libraryIcon("watched") : ""}</span>
  </label>`;
  return `<div class="format-library-sort">
    <button type="button" class="format-library-control format-library-sort-trigger" data-format-sort-trigger
      aria-expanded="${open}" aria-controls="format-library-sort-panel" aria-label="Sort titles: ${esc(selected.label)}">
      ${libraryIcon("sort")}<span data-format-sort-summary>${esc(selected.label)}</span>
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>
    </button>
    <div class="format-library-sort-panel format-library-glass" id="format-library-sort-panel" ${open ? "" : "hidden inert"}>
      <fieldset class="format-library-sort-criteria">
        <legend class="lib-visually-hidden">Sort by</legend>
        <div class="format-library-sort-groups">${SORT_SECTIONS.map(([heading, fields]) => `<div class="format-library-sort-group">
          <h3>${heading}</h3>
          ${fields.map(([field, label]) => radio("field", field, label, field === selected.field)).join("")}
        </div>`).join("")}</div>
      </fieldset>
      <fieldset class="format-library-sort-direction">
        <legend>Direction</legend>
        <div>${radio("direction", -1, descending, selected.dir === -1)}${radio("direction", 1, ascending, selected.dir === 1)}</div>
      </fieldset>
    </div>
  </div>`;
}

export function createLibraryView() {
  const freshTransient = () => ({
    drawerOpen: false,
    openGroup: "",
    groupQuery: {},
    presetsOpen: false,
    presetName: "",
    notice: "",
    pickId: null,
    focusSel: null,
    focusCheck: null,
    resultPage: 0,
    searchOpen: null,
    optionsOpen: false,
    sortOpen: false,
    activeTitleId: "",
  });
  const transient = freshTransient();
  let format = null;
  let state = null;
  let titleSource;
  let titleSourceScope;
  let scopedTitles;
  let pageTitles = [];
  const posterCache = new Map();

  function matchesActiveFormat(t) {
    if (!format) return true;
    return matchesLibrary(t, format);
  }

  function titles() {
    if (isThemedFormatLibrary(format)) {
      if (titleSource !== catalog.titles || titleSourceScope !== format.id) {
        titleSource = catalog.titles;
        titleSourceScope = format.id;
        scopedTitles = titleSource.filter(matchesActiveFormat).map(L.normalizeTitle);
      }
      return scopedTitles;
    }
    return catalog.titles.filter(matchesActiveFormat).map(L.normalizeTitle);
  }

  function openFormat(f) {
    if (!format || format.id !== f.id) {
      transient.pickId = null;
      transient.notice = "";
      transient.presetName = "";
      transient.drawerOpen = false;
      transient.openGroup = "";
      transient.groupQuery = {};
      transient.resultPage = 0;
      transient.searchOpen = null;
      transient.optionsOpen = false;
      transient.sortOpen = false;
      transient.activeTitleId = "";
    }
    format = f;
    state = store().getState(f.id);
  }

  function persist() {
    store().setState(format.id, state);
  }

  function mutate(next, focusSel) {
    if (isThemedFormatLibrary(format) && Object.keys(next).some(key => key !== "view" && key !== "includeAllStatuses")) {
      transient.resultPage = 0;
    }
    state = L.normalizeFilters(Object.assign({}, state, next));
    try { persist(); transient.notice = ""; } catch (error) { transient.notice = error.message; }
    transient.pickId = null;
    if (focusSel) transient.focusSel = focusSel;
    repaint();
  }

  function tabCounts(allTitles) {
    const counts = {};
    for (const tab of L.tabsFor(format)) counts[tab.id] = allTitles.filter((t) => L.matchesTab(t, tab.id)).length;
    return counts;
  }

  function results(state1) {
    return L.sortTitles(L.filterTitles(titles(), state1), state1.sort);
  }

  function libraryNavigation(chips) {
    const searchOpen = transient.searchOpen ?? Boolean(state.q);
    const label = esc(format.formatScope.name.toLowerCase());
    const tools = `<div class="format-library-tools">
      <button type="button" class="format-library-icon" data-format-library-search aria-controls="format-library-search" aria-expanded="${searchOpen}" aria-label="Search ${label}" title="Search ${label}">${libraryIcon("search")}</button>
      <button type="button" class="format-library-icon" data-lib-action="open-drawer" data-lib-filters-btn aria-haspopup="dialog" aria-expanded="${transient.drawerOpen}" aria-label="Advanced filters${chips.length ? `, ${chips.length} active` : ""}" title="Advanced filters">${libraryIcon("filters")}${chips.length ? '<span class="format-library-filter-dot"></span>' : ""}</button>
      <button type="button" class="format-library-icon" data-open-media data-open-media-group="screen" data-cinema-format="${esc(format.formatScope.id)}" aria-haspopup="dialog" aria-label="Add title" title="Add title">${libraryIcon("add")}</button>
    </div>
    <div id="format-library-search" class="format-library-search format-library-glass" ${searchOpen ? "" : "hidden"}>
      <input id="libSearch" data-lib-search type="search" placeholder="Search ${label}, people, genres" value="${esc(state.q)}" aria-label="Search ${label}, people, genres" autocomplete="off">
    </div>`;
    const active = format.category?.kind || (format.personal ? "my-library" : "");
    const home = active ? "" : `<button type="button" data-format-library-all aria-current="page">All ${esc(format.formatScope.name)}</button>`;
    return formatNavigation(format.formatScope, active, tools, home);
  }

  function libraryStatusTabs(allTitles, tabs, counts) {
    if (!format.personal) return "";
    const unfinished = state.groups.status.values.includes("unfinished");
    const controls = tabs.map(tab => ({
      id: tab.id, label: tab.id === "all" ? "All Statuses" : tab.label, count: counts[tab.id],
      action: `data-lib-tab="${tab.id}"`, selected: state.tab === tab.id && !state.wantToRewatch && !unfinished,
    }));
    controls.splice(4, 0,
      { id: "unfinished", label: "Unfinished", count: allTitles.filter(t => t.status === "unfinished").length,
        action: "data-format-library-unfinished", selected: unfinished },
      { id: "rewatch", label: "Want to Rewatch", count: allTitles.filter(t => t.wantToRewatch).length,
        action: "data-format-library-rewatch", selected: state.wantToRewatch },
    );
    return `<div class="format-library-status-tabs" role="group" aria-label="My Library categories">
      ${controls.map(({ id, label, count, action, selected }) => `<button type="button" class="format-library-status-control" ${action}
        aria-pressed="${selected}"><span class="format-library-status-count">${count}</span>${libraryIcon(id)}<span class="format-library-status-label">${esc(label)}</span></button>`).join("")}
    </div>`;
  }

  function html(f, catalog, repaint) {
    openFormat(f);
    const themed = isThemedFormatLibrary(f);
    const allTitles = titles();
    const tabs = L.tabsFor(f);
    const counts = tabCounts(allTitles);
    const shown = L.sortTitles(L.filterTitles(allTitles, state), state.sort);
    const chips = L.activeChips(state, "/ 10");
    const pool = L.randomPool(shown, state.includeAllStatuses);
    const presets = store().presets(f.id);
    const decades = [...new Set(allTitles.filter((t) => t.year != null).map((t) => Math.floor(t.year / 10) * 10))].sort(
      (a, b) => a - b,
    );
    const basic = basicGroups();
    const advanced = advancedGroups();
    const liveCount = `Showing ${shown.length} of ${allTitles.length} ${esc(themed ? format.formatScope.name.toLowerCase() : format.name)}`;

    const tabbar = `<div class="lib-tabs" role="tablist" aria-label="Status tabs">${tabs
      .map(
        (t) =>
          `<button type="button" role="tab" aria-selected="${state.tab === t.id}" data-lib-tab="${t.id}" ${
            state.tab === t.id ? 'data-active' : ""
          }>${esc(t.label)} <span class="lib-count-pill">${counts[t.id]}</span></button>`,
      )
      .join("")}</div>`;

    const presetList = presets.length
      ? `<ul class="lib-preset-list">${presets
          .map(
            (p) =>
              `<li><button type="button" data-lib-action="apply-preset" data-id="${esc(p.id)}">${esc(p.name)}</button>
        <button type="button" class="lib-preset-del" data-lib-action="delete-preset" data-id="${esc(p.id)}" aria-label="Delete ${esc(
          p.name,
        )}">Delete</button></li>`,
          )
          .join("")}</ul>`
      : '<p class="lib-note">No saved combinations yet.</p>';
    const presetsBlock = `<details class="lib-presets" data-lib-presets ${transient.presetsOpen ? "open" : ""}><summary class="lib-btn">${themed ? "Saved filters" : "Saved combinations"} (${presets.length})</summary>
      <div class="lib-presets-panel">
        <form class="lib-preset-form" data-lib-preset-form>
          <label for="libPresetName">Save current filters</label>
          <div class="lib-preset-row">
            <input id="libPresetName" data-lib-preset-name maxlength="48" value="${esc(transient.presetName)}" placeholder="Korean crime, short" autocomplete="off">
            <button type="submit">Save</button>
          </div>
        </form>
        ${presetList}
      </div></details>`;

    const sort = themed ? formatSortPanel(state.sort, transient.sortOpen) : `<label class="lib-sort" for="libSort"><span class="lib-visually-hidden">Sort</span>
        <select id="libSort" data-lib-field="sort" aria-label="Sort">${L.SORTS.map(
          (s) => `<option value="${s.id}" ${state.sort === s.id ? "selected" : ""}>${esc(s.label)}</option>`,
        ).join("")}</select></label>`;
    const random = `<button type="button" class="lib-random" data-lib-action="random" ${pool.length ? "" : "disabled"}>${themed ? "Random pick" : "Random To Watch pick"} (${pool.length})</button>
      <label class="lib-check lib-check-toolbar"><input type="checkbox" data-lib-field="includeAllStatuses" ${
        state.includeAllStatuses ? "checked" : ""
      }> ${themed ? "Any status" : "Pick from any status"}</label>`;
    const toolbar = themed ? "" : `<div class="lib-toolbar">
      <label class="lib-search" for="libSearch"><span class="lib-visually-hidden">Search</span>
        <input id="libSearch" data-lib-search type="search" placeholder="Search titles, people, genres…" value="${esc(state.q)}" autocomplete="off"></label>
      <button type="button" class="lib-btn lib-filters-btn" data-lib-action="open-drawer" data-lib-filters-btn aria-haspopup="dialog" aria-expanded="${transient.drawerOpen}">Filters${
        chips.length ? ` <span class="lib-filter-count">${chips.length}</span>` : ""
      }</button>
      ${sort}
      <span class="lib-views" role="group" aria-label="View">
        <button type="button" data-lib-view="grid" aria-pressed="${state.view === "grid"}">Poster grid</button>
        <button type="button" data-lib-view="list" aria-pressed="${state.view === "list"}">List</button></span>
      ${presetsBlock}
      ${random}
    </div>`;

    const filterOptions = key => !themed || transient.openGroup === key ? L.availableOptions(allTitles, key) : [];
    const basicBlock = `<div class="lib-drawer-section">
      <h3>Basic filters</h3>
      <div class="lib-ms-grid">${basic.map((k) => multiSelect(k, filterOptions(k), state, transient)).join("")}</div>
      <label class="lib-check"><input type="checkbox" data-lib-field="favorite" ${state.favorite ? "checked" : ""}> Favorites only</label>
      <label class="lib-check"><input type="checkbox" data-lib-field="wantToRewatch" ${state.wantToRewatch ? "checked" : ""}> Want to rewatch</label>
    </div>`;

    const advGroups = advanced.map((k) => multiSelect(k, filterOptions(k), state, transient)).join("");
    const advScalars = `<div class="lib-scalars">
      ${scalar("yearFrom", "Year from", "number", state.yearFrom, ' min="1900" max="2100"')}
      ${scalar("yearTo", "Year to", "number", state.yearTo, ' min="1900" max="2100"')}
      <label class="lib-field" for="lib-decade"><span>Decade</span><select id="lib-decade" data-lib-field="decade"><option value=""></option>${decades
        .map((d) => `<option value="${d}" ${state.decade === d ? "selected" : ""}>${d}s</option>`)
        .join("")}</select></label>
      ${scalar("runtimeMin", "Runtime min", "number", state.runtimeMin, ' min="0"')}
      ${scalar("runtimeMax", "Runtime max", "number", state.runtimeMax, ' min="0"')}
      ${scalar("score75Min", "Advanced rating min (/75)", "number", state.score75Min, ' min="0" max="75" step="any"')}
      ${scalar("score75Max", "Advanced rating max (/75)", "number", state.score75Max, ' min="0" max="75" step="any"')}
      ${scalar("ratingMin", "Personal rating min (0–10)", "number", state.ratingMin, ' min="0" max="10" step="0.5"')}
      ${scalar("ratingMax", "Personal rating max (0–10)", "number", state.ratingMax, ' min="0" max="10" step="0.5"')}
      <label class="lib-field" for="lib-watchHistory"><span>Watch history</span><select id="lib-watchHistory" data-lib-field="watchHistory"><option value=""></option>${L.WATCH_HISTORY.map(
        (w) => `<option value="${w.id}" ${state.watchHistory === w.id ? "selected" : ""}>${w.label}</option>`,
      ).join("")}</select></label>
      ${scalar("watchCountMin", "Watch count min", "number", state.watchCountMin, ' min="0"')}
      ${scalar("watchCountMax", "Watch count max", "number", state.watchCountMax, ' min="0"')}
      ${scalar("lastWatchedFrom", "Last watched from", "date", state.lastWatchedFrom, "")}
      ${scalar("lastWatchedTo", "Last watched to", "date", state.lastWatchedTo, "")}
      ${scalar("addedFrom", "Date added from", "date", state.addedFrom, "")}
      ${scalar("addedTo", "Date added to", "date", state.addedTo, "")}
    </div>`;
    const advUnsupported = L.UNSUPPORTED.map(
      (u) =>
        `<p class="lib-unsupported"><input type="checkbox" disabled aria-label="${esc(u.label)} unavailable"> <span><strong>${esc(
          u.label,
        )}</strong> — ${esc(u.reason)}</span></p>`,
    ).join("");
    const advancedBlock = `<div class="lib-drawer-section">
      <h3>Advanced filters</h3>
      <div class="lib-ms-grid">${advGroups}</div>
      ${advScalars}${advUnsupported}
      <p class="lib-note">Unrated or unknown values are treated as no match while their filter is active, and unrated titles sort last.</p>
    </div>`;

    const drawer = `<div class="lib-drawer-layer" ${transient.drawerOpen ? "" : "hidden"}>
      <div class="lib-drawer-backdrop" data-lib-action="close-drawer"></div>
      <aside class="lib-drawer" data-lib-drawer role="dialog" aria-modal="true" aria-labelledby="libDrawerTitle" tabindex="-1">
        <header class="lib-drawer-head">
          <h2 id="libDrawerTitle">Filters</h2>
          <button type="button" class="lib-drawer-close" data-lib-action="close-drawer" aria-label="Close filters">✕</button>
        </header>
        <div class="lib-drawer-body">
          ${themed ? presetsBlock : ""}
          ${themed && transient.notice ? `<p class="lib-note" role="status">${esc(transient.notice)}</p>` : ""}
          ${basicBlock}
          ${advancedBlock}
        </div>
        <footer class="lib-drawer-foot">
          <span class="lib-live" role="status">${liveCount}</span>
          <div class="lib-drawer-actions">
            <button type="button" class="lib-btn lib-clear" data-lib-clear>Clear All</button>
            <button type="button" class="lib-btn lib-btn-primary" data-lib-action="apply-drawer">Apply Filters</button>
          </div>
        </footer>
      </aside>
    </div>`;

    const resultPages = themed ? Math.ceil(shown.length / FORMAT_LIBRARY_PAGE_SIZE) : 0;
    if (themed) transient.resultPage = Math.min(transient.resultPage, Math.max(0, resultPages - 1));
    const pageStart = transient.resultPage * FORMAT_LIBRARY_PAGE_SIZE;
    const pageEnd = Math.min(pageStart + FORMAT_LIBRARY_PAGE_SIZE, shown.length);
    if (themed) pageTitles = shown.slice(pageStart, pageEnd);
    const compactCards = state.view === "list";
    const resultCount = resultPages > 1
      ? `Showing ${pageStart + 1}–${pageEnd} of ${shown.length} matches`
      : liveCount;
    const chipbar = `<div class="lib-chipbar">
      ${chips.length ? `<button type="button" class="lib-clear" data-lib-clear>Clear all</button>` : ""}
      ${chips
        .map((c) => {
          const attrs =
            c.patch.key === "group"
              ? ` data-lib-chip="group" data-group="${esc(c.patch.group)}" data-value="${esc(c.patch.value)}"`
              : ` data-lib-chip="${esc(c.patch.key)}"`;
          return `<button type="button" class="lib-chip-x" data-lib-chip-remove${attrs} title="Remove filter">${esc(
            c.label,
          )} ✕</button>`;
        })
        .join("")}
      <span class="lib-live" role="status">${resultCount}</span>
    </div>`;

    const pick =
      transient.pickId && shown.some((t) => t.id === transient.pickId)
        ? shown.find((t) => t.id === transient.pickId)
        : null;
    const pickbar = pick
      ? `<div class="lib-pick" role="status"><strong>Random pick:</strong> ${esc(pick.name)} <span class="lib-meta">${metaLine(
          pick,
        )}</span>
      <button type="button" data-lib-action="random">Pick again</button>
      <button type="button" data-lib-action="dismiss-pick">Dismiss</button></div>`
      : "";

    let resultsHtml;
    if (!allTitles.length) resultsHtml = themed
      ? `<div class="lib-empty"><h3>No titles yet</h3><p>Add a title to start this collection.</p><button class="lib-btn" type="button" data-open-media data-open-media-group="screen" data-cinema-format="${esc(format.formatScope.id)}" aria-haspopup="dialog">Add title</button></div>`
      : '<div class="lib-empty"><h3>No titles yet</h3><p>This library is empty.</p></div>';
    else if (!shown.length)
      resultsHtml = `<div class="lib-empty"><h3>No titles match this selection</h3><p><button class="lib-btn" type="button" ${themed && format.personal ? 'data-lib-tab="all"' : "data-lib-clear"}>${themed && format.personal ? "Show all statuses" : "Clear all filters"}</button></p>${themed && format.personal && chips.length ? '<button class="lib-btn" type="button" data-lib-clear>Clear filters</button>' : ""}</div>`;
    else if (themed) resultsHtml = `<ul class="format-library-results format-library-${compactCards ? "compact" : "grid"}" id="format-library-results" role="list" aria-label="${esc(format.formatScope.name)} results">
      ${pageTitles.map(title => formatEntry(title, compactCards)).join("")}</ul>`;
    else if (state.view === "grid") resultsHtml = `<ul class="lib-grid">${shown.map(card).join("")}</ul>`;
    else resultsHtml = `<ul class="lib-list">${shown.map(row).join("")}</ul>`;

    const pagination = resultPages > 1 ? `<nav class="format-library-pagination" aria-label="${esc(format.formatScope.name)} result pages">
      <button type="button" class="lib-btn" data-format-library-page="-1" ${transient.resultPage === 0 ? "disabled" : ""}>Previous page</button>
      <span aria-live="polite">Page ${transient.resultPage + 1} of ${resultPages}</span>
      <button type="button" class="lib-btn" data-format-library-page="1" ${transient.resultPage === resultPages - 1 ? "disabled" : ""}>Next page</button>
    </nav>` : "";

    if (themed) {
      return `<section class="lib" data-library>
        <div class="format-library-content" ${transient.drawerOpen ? "inert" : ""}>
          ${FORMAT_LIBRARY_PRESENTATION.posterBackgrounds ? '<div class="format-library-art" aria-hidden="true"></div>' : ""}
          ${libraryNavigation(chips)}
          <section class="format-library-collection" aria-labelledby="format-library-collection-heading">
            <div class="format-library-collection-header">
              <div class="format-library-collection-label">
                <h1 id="format-library-collection-heading">${esc(format.category ? format.name : format.formatScope.name)}</h1>
                <div class="format-library-collection-meta">${format.personal ? "<span>My Library</span>" : ""}<span class="lib-live" id="cinema-count">${titleCount(allTitles.length)}</span></div>
                ${format.backHref ? `<a class="cinema-back" href="${esc(format.backHref)}">&lsaquo; ${esc(format.backLabel)}</a>` : ""}
              </div>
              <div class="format-library-collection-tools">
                ${sort}
                <div class="format-library-views" role="group" aria-label="Collection layout">
                  ${Object.entries({ grid: "Poster Grid", list: "Compact Cards" }).map(([mode, label]) =>
                    `<button type="button" class="format-library-icon format-library-tooltip" data-format-library-layout="${mode}" aria-label="${label}" data-tooltip="${label}" aria-pressed="${state.view === mode}">${libraryIcon(mode)}<span>${label}</span></button>`,
                  ).join("")}
                </div>
                <details class="format-library-options" data-format-library-options ${transient.optionsOpen ? "open" : ""}>
                  <summary class="format-library-icon" aria-label="Random pick options" title="Random pick options">${libraryIcon("shuffle")}</summary>
                  <div class="format-library-options-panel format-library-glass">${random}</div>
                </details>
              </div>
            </div>
            ${libraryStatusTabs(allTitles, tabs, counts)}
            <p class="lib-visually-hidden" aria-live="polite" data-format-library-announcement></p>
            ${chips.length ? chipbar : ""}
            ${pickbar}
            ${resultsHtml}
            ${pagination}
            <div class="format-library-collection-footer">
              ${chips.length ? "" : resultPages > 1 ? chipbar : `<div class="lib-visually-hidden">${chipbar}</div>`}
              ${!transient.drawerOpen && transient.notice ? `<p class="lib-note" role="status">${esc(transient.notice)}</p>` : ""}
            </div>
          </section>
          <div class="cinema-management-popover" id="cinema-title-management" popover="auto" role="group" aria-label="Title management"></div>
        </div>
        ${drawer}
      </section>`;
    }

    return `<section class="lib" data-library>
      ${tabbar}
      ${toolbar}
      ${transient.notice ? `<p class="lib-note" role="status">${esc(transient.notice)}</p>` : ""}
      ${chipbar}
      ${pickbar}
      ${resultsHtml}
      ${pagination}
      ${drawer}
    </section>`;
  }

  let shell = null;

  function repaint() {
    if (!page || !format) return;
    if (shell) return shell();
    page.innerHTML = html(format, catalog, repaint);
    restoreFocus();
  }

  function restoreFocus() {
    if (transient.focusCheck) {
      const { group, value } = transient.focusCheck;
      transient.focusCheck = null;
      const items = page.querySelectorAll('[data-lib-dropdown="' + group + '"] input[data-lib-group]');
      const hit = [...items].find((i) => i.value === value);
      if (hit) {
        if (isThemedFormatLibrary(format)) hit.dataset.toggleUpdated = "";
        hit.focus({ preventScroll: true });
      }
    }
    if (transient.focusSel) {
      const el = page.querySelector(transient.focusSel);
      transient.focusSel = null;
      if (el) {
        if (isThemedFormatLibrary(format) && el.type === "checkbox") el.dataset.toggleUpdated = "";
        el.focus({ preventScroll: !el.closest(".lib-drawer-body, .format-library-sort-panel") });
        if (["text","search"].includes(el.type) && el.value) el.setSelectionRange(el.value.length, el.value.length);
      }
    }
  }

  function closeDrawer() {
    transient.drawerOpen = false;
    transient.openGroup = "";
    transient.focusSel = "[data-lib-filters-btn]";
    repaint();
  }

  function loadLibraryPoster(url) {
    if (!url) return null;
    const cached = posterCache.get(url);
    if (cached) {
      posterCache.delete(url);
      posterCache.set(url, cached);
      return cached;
    }
    const entry = { image: undefined, ready: null };
    entry.ready = new Promise(resolve => {
      const image = new Image();
      image.alt = "";
      image.decoding = "async";
      image.referrerPolicy = "no-referrer";
      image.onload = () => image.decode().then(() => resolve(image), () => resolve(null));
      image.onerror = () => resolve(null);
      image.src = url;
    }).then(image => {
      entry.image = image;
      return image;
    });
    posterCache.set(url, entry);
    if (posterCache.size > 16) posterCache.delete(posterCache.keys().next().value);
    return entry;
  }

  function bindPosterShowcase() {
    const section = page.querySelector(".cinema-format-library [data-library]");
    const rail = section?.querySelector(".format-library-results");
    if (!rail) return;
    const links = Array.from(rail.querySelectorAll(".format-library-entry-link"));
    const records = new Map(pageTitles.map(title => [title.id, title]));
    const art = section.querySelector(".format-library-art");
    const reducedMotion = art && matchMedia("(prefers-reduced-motion: reduce)");
    let active = links.find(link => link.dataset.formatLibraryId === transient.activeTitleId) || links[0];
    let artLayer, pruneArt, hoverTimer, hoverEntry, touchActive;
    let pointerX, pointerY;
    let generation = 0;

    function showArt(image, immediate) {
      if ((artLayer?.firstElementChild || null) === image) return;
      let next = image?.parentElement;
      if (next?.parentElement !== art) {
        next = document.createElement("div");
        if (image) next.append(image);
        art.append(next);
      }
      // Leave outgoing artwork under the incoming layer until the dissolve ends.
      let above = false;
      for (const layer of art.children) {
        layer.classList.toggle("is-current", layer === next);
        if (above) layer.classList.remove("is-revealed");
        if (layer === next) above = true;
      }
      next.classList.toggle("is-instant", immediate);
      next.classList.add("is-revealed");
      artLayer = next;
      clearTimeout(pruneArt);
      const prune = () => {
        for (const layer of Array.from(art.children)) if (layer !== next) layer.remove();
        next.classList.remove("is-instant");
      };
      if (immediate || reducedMotion.matches) prune();
      else pruneArt = setTimeout(prune, 440);
    }

    function spotlight(link) {
      const entry = link?.closest(".format-library-entry");
      rail.querySelector(".is-spotlight")?.classList.remove("is-spotlight");
      entry?.classList.add("is-spotlight");
      rail.classList.toggle("has-spotlight", Boolean(entry));
    }

    function select(link, { initial = false, announce = false } = {}) {
      clearTimeout(hoverTimer);
      if (!section.isConnected || !link || (!initial && link === active)) return;
      active = link;
      transient.activeTitleId = link.dataset.formatLibraryId;
      const title = records.get(transient.activeTitleId);
      if (announce) section.querySelector("[data-format-library-announcement]").textContent = title.name;
      if (!art) return;
      const request = ++generation;
      const poster = loadLibraryPoster(title.poster);
      const commit = image => {
        if (request === generation && section.isConnected) showArt(image, initial && poster?.image !== undefined);
      };
      if (!poster || poster.image !== undefined) commit(poster?.image ?? null);
      else poster.ready.then(commit);
    }

    select(active, { initial: true });
    rail.addEventListener("pointermove", event => {
      if (event.pointerType === "touch" || (pointerX === event.clientX && pointerY === event.clientY)) return;
      pointerX = event.clientX;
      pointerY = event.clientY;
      const entry = event.target.closest(".format-library-entry");
      if (!entry || entry === hoverEntry) return;
      const open = rail.querySelector("[data-manage-title][aria-expanded='true']");
      if (open && !entry.contains(open)) return;
      hoverEntry = entry;
      const link = entry.querySelector(".format-library-entry-link");
      spotlight(link);
      clearTimeout(hoverTimer);
      hoverTimer = setTimeout(() => select(link), 65);
    });
    rail.addEventListener("pointerout", event => {
      const entry = event.target.closest(".format-library-entry");
      if (!entry || entry.contains(event.relatedTarget)) return;
      hoverEntry = null;
      clearTimeout(hoverTimer);
      const focused = document.activeElement?.matches(":focus-visible") ? document.activeElement.closest(".format-library-entry") : null;
      spotlight(focused?.contains(active) || touchActive === active ? active : null);
    });
    rail.addEventListener("focusin", event => {
      const link = event.target.closest(".format-library-entry")?.querySelector(".format-library-entry-link");
      if (link) {
        hoverEntry = null;
        spotlight(link);
        select(link);
      }
    });
    rail.addEventListener("focusout", event => {
      if (!rail.contains(event.relatedTarget)) spotlight(touchActive === active ? active : null);
    });
    rail.addEventListener("keydown", event => {
      const index = links.indexOf(event.target);
      if (index < 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const columns = links.findIndex(link => link.offsetTop !== links[0].offsetTop);
      const vertical = event.key === "ArrowUp" || event.key === "ArrowDown";
      const offsets = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns };
      if (!(event.key in offsets) || (vertical && columns < 1)) return;
      const next = links[index + offsets[event.key]];
      if (next) {
        event.preventDefault();
        next.focus();
      }
    });

    let touchLink = null;
    rail.addEventListener("pointerdown", event => {
      touchLink = event.pointerType === "touch" ? event.target.closest(".format-library-entry-link") : null;
    });
    rail.addEventListener("pointercancel", () => { touchLink = null; });
    rail.addEventListener("click", event => {
      const link = event.target.closest(".format-library-entry-link");
      if (!link || !event.detail || link !== touchLink) return;
      touchLink = null;
      if (link === touchActive) return;
      event.preventDefault();
      touchActive?.closest(".format-library-entry").classList.remove("is-touch-selected");
      touchActive = link;
      link.closest(".format-library-entry").classList.add("is-touch-selected");
      spotlight(link);
      select(link, { announce: true });
    });

  }

  function setSortOpen(open, restore = false) {
    const trigger = page?.querySelector("[data-format-sort-trigger]");
    const panel = page?.querySelector("#format-library-sort-panel");
    if (!trigger || !panel) return;
    transient.sortOpen = open;
    trigger.setAttribute("aria-expanded", String(open));
    panel.hidden = !open;
    panel.inert = !open;
    if (open) panel.querySelector("[data-format-sort-field]:checked")?.focus();
    else if (restore) trigger.focus();
  }

  function openManagement(trigger) {
    const panel = page.querySelector("#cinema-title-management");
    if (panel.matches(":popover-open")) {
      const wasOpen = trigger.getAttribute("aria-expanded") === "true";
      panel.hidePopover();
      if (wasOpen) return;
    }
    const title = pageTitles.find(item => item.id === trigger.dataset.manageTitle);
    if (!title) return;
    const selected = title.assignedFormatId || "";
    const inferred = catalog.formats.find(item => item.id === title.defaultFormatId);
    const options = [{ id: "", name: inferred ? `Default (${inferred.name})` : "Default" }, ...catalog.formats];
    panel.innerHTML = `<h2>${esc(title.name)}</h2>
      <details data-format-options><summary>${libraryIcon("list")}<span>Change format</span>${libraryIcon("next")}</summary>
        <div class="cinema-format-options" role="group" aria-label="Assign format" inert>${options.map(({ id, name }) => `
          <button type="button" data-assign-format="${esc(id)}" data-assign-title="${esc(title.id)}" aria-pressed="${selected === id}">
            <span aria-hidden="true" class="cinema-format-dot" data-format-theme="${cinemaFormatTheme(id || inferred?.id)}"></span>
            <span>${esc(name)}</span>${selected === id ? libraryIcon("watched") : ""}
          </button>`).join("")}
        </div>
      </details>
      <button type="button" data-industry-edit="${esc(title.id)}">${libraryIcon("tag")}<span>Film industries</span></button>`;
    const anchor = trigger.getBoundingClientRect();
    const place = () => {
      const roomBelow = innerHeight - anchor.bottom - 16;
      const roomAbove = anchor.top - 16;
      const below = roomBelow >= panel.offsetHeight || roomBelow >= roomAbove;
      panel.style.maxHeight = `${Math.min(410, Math.max(96, below ? roomBelow : roomAbove))}px`;
      panel.style.left = `${Math.max(10, Math.min(anchor.right - panel.offsetWidth, innerWidth - panel.offsetWidth - 10))}px`;
      panel.style.top = `${Math.max(10, below ? anchor.bottom + 6 : anchor.top - panel.offsetHeight - 6)}px`;
    };
    panel.showPopover({ source: trigger });
    trigger.setAttribute("aria-expanded", "true");
    place();
    panel.querySelector("summary").focus({ preventScroll: true });
    panel.querySelector("details").addEventListener("toggle", event => {
      event.target.querySelector(".cinema-format-options").inert = !event.target.open;
      place();
    });
    panel.onbeforetoggle = event => {
      if (event.newState === "closed") trigger.setAttribute("aria-expanded", "false");
    };
  }

  function onClick(e) {
    if (!format || !page?.querySelector("[data-library]")) return;
    const el = e.target;
    if (isThemedFormatLibrary(format)) {
      const titleLink = el.closest(".format-library-entry-link");
      if (titleLink && !e.defaultPrevented && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        libraryReturn = { route: location.hash, titleHref: titleLink.hash, id: titleLink.dataset.formatLibraryId,
          windowTop: window.scrollY, viewTop: page.scrollTop };
      }
      const manage = el.closest("[data-manage-title]");
      if (manage) return openManagement(manage);
      const assign = el.closest("[data-assign-format]");
      if (assign) {
        if (assign.getAttribute("aria-pressed") === "true") return;
        const menu = assign.closest(".cinema-management-popover");
        if (assignTitle(assign.dataset.assignTitle, assign.dataset.assignFormat)) {
          menu.hidePopover();
          const replacement = page.querySelector(`[data-manage-title="${CSS.escape(assign.dataset.assignTitle)}"]`);
          (replacement || page.querySelector("[data-format-sort-trigger]"))?.focus({ preventScroll: true });
        } else {
          menu.querySelector("h2").textContent = "Could not change format";
        }
        return;
      }
      if (el.closest("[data-format-sort-trigger]")) {
        return setSortOpen(!transient.sortOpen, true);
      }
      if (transient.sortOpen && !el.closest(".format-library-sort")) setSortOpen(false);
      const options = page.querySelector("[data-format-library-options][open]");
      if (options && !options.contains(el)) {
        options.open = false;
        transient.optionsOpen = false;
      }
      const layout = el.closest("[data-format-library-layout]");
      const tab = el.closest("[data-lib-tab]");
      const rewatch = el.closest("[data-format-library-rewatch]");
      const unfinished = el.closest("[data-format-library-unfinished]");
      if (el.closest("[data-format-library-search]")) {
        transient.searchOpen = !(transient.searchOpen ?? Boolean(state.q));
        transient.focusSel = transient.searchOpen ? "[data-lib-search]" : "[data-format-library-search]";
        return repaint();
      }
      if (el.closest("[data-format-library-all]")) {
        return mutate({ ...L.clearFilters(state), tab: "all" }, "[data-format-library-all]");
      }
      if (tab || rewatch || unfinished) {
        const focus = tab ? `[data-lib-tab="${tab.dataset.libTab}"]` : rewatch ? "[data-format-library-rewatch]" : "[data-format-library-unfinished]";
        return mutate({
          tab: tab?.dataset.libTab || "all", wantToRewatch: Boolean(rewatch), favorite: false,
          groups: { ...state.groups, status: { mode: "any", values: unfinished ? ["unfinished"] : [] } },
        }, focus);
      }
      if (layout) {
        const mode = layout.dataset.formatLibraryLayout;
        return mutate({ view: mode === "list" ? "list" : "grid" }, `[data-format-library-layout="${mode}"]`);
      }
      const explore = page.querySelector(".format-library-explore[open]");
      if (explore && !explore.contains(el)) explore.open = false;
    }
    const resultPage = el.closest("[data-format-library-page]");
    if (resultPage && !resultPage.disabled && isThemedFormatLibrary(format)) {
      transient.resultPage += Number(resultPage.dataset.formatLibraryPage);
      repaint();
      const first = page.querySelector(".format-library-results a");
      first?.focus({ preventScroll: true });
      first?.scrollIntoView({ block: "center" });
      return;
    }
    const indBtn = el.closest("[data-industry-edit]");
    if (indBtn) {
      e.preventDefault();
      const menu = indBtn.closest(".cinema-management-popover");
      const trigger = menu
        ? page.querySelector(`[data-manage-title="${CSS.escape(indBtn.dataset.industryEdit)}"]`) : indBtn;
      menu?.hidePopover();
      openIndustryDialog(indBtn.dataset.industryEdit, () => {
        refreshCatalog();
        repaint();
      }, () => {
        const current = page.querySelector(`[data-manage-title="${CSS.escape(indBtn.dataset.industryEdit)}"]`);
        (current || trigger)?.focus({ preventScroll: true });
      }, format.formatScope?.theme);
      return;
    }
    const tab = el.closest("[data-lib-tab]");
    if (tab) return mutate({ tab: tab.dataset.libTab }, isThemedFormatLibrary(format) ? `[data-lib-tab="${tab.dataset.libTab}"]` : null);
    const view = el.closest("[data-lib-view]");
    if (view) return mutate({ view: view.dataset.libView }, isThemedFormatLibrary(format) ? `[data-lib-view="${view.dataset.libView}"]` : null);
    if (el.closest("[data-lib-clear]")) return mutate(L.clearFilters(state));
    const chip = el.closest("[data-lib-chip-remove]");
    if (chip) {
      const key = chip.dataset.libChip;
      const patch = { key };
      if (key === "group") {
        patch.group = chip.dataset.group;
        patch.value = chip.dataset.value;
      }
      return mutate(L.removeChip(state, patch));
    }
    const action = el.closest("[data-lib-action]");
    if (action) {
      const a = action.dataset.libAction;
      if (a === "open-drawer") {
        transient.drawerOpen = true;
        transient.openGroup = "";
        transient.focusSel = "[data-lib-drawer]";
        return repaint();
      }
      if (a === "close-drawer" || a === "apply-drawer") return closeDrawer();
      if (a === "toggle-dropdown") {
        const key = action.dataset.group;
        const opening = transient.openGroup !== key;
        transient.openGroup = opening ? key : "";
        if (opening) transient.groupQuery[key] = "";
        transient.focusSel = opening
          ? '[data-lib-group-search="' + key + '"]'
          : '[data-lib-dropdown="' + key + '"] .lib-ms-trigger';
        return repaint();
      }
      if (a === "clear-group") {
        const g = action.dataset.group;
        return mutate(
          { groups: Object.assign({}, state.groups, { [g]: { values: [], mode: state.groups[g].mode } }) },
          '[data-lib-group-search="' + g + '"]',
        );
      }
      if (a === "random") {
        const pick = L.pickRandom(results(state), { includeAllStatuses: state.includeAllStatuses });
        if (pick) {
          transient.pickId = pick.id;
          transient.notice = "";
        } else transient.notice = "No matching titles to pick from.";
        if (isThemedFormatLibrary(format)) {
          transient.optionsOpen = false;
          transient.focusSel = pick ? '.lib-pick [data-lib-action="random"]' : "[data-format-library-options] summary";
        }
        return repaint();
      }
      if (a === "dismiss-pick") {
        transient.pickId = null;
        if (isThemedFormatLibrary(format)) transient.focusSel = "[data-format-library-options] summary";
        return repaint();
      }
      if (a === "apply-preset") {
        try {
          state = L.normalizeFilters(store().applyPreset(action.dataset.id));
          persist();
          transient.pickId = null;
          transient.resultPage = 0;
          transient.notice = "";
        } catch (err) {
          transient.notice = err.message;
        }
        if (isThemedFormatLibrary(format)) transient.focusSel = "[data-lib-presets] summary";
        return repaint();
      }
      if (a === "delete-preset") {
        try { store().deletePreset(action.dataset.id); transient.notice = ""; }
        catch (error) { transient.notice = error.message; }
        if (isThemedFormatLibrary(format)) transient.focusSel = "[data-lib-presets] summary";
        return repaint();
      }
    }
  }

  function onSubmit(e) {
    if (!format || !e.target.closest("[data-lib-preset-form]")) return;
    e.preventDefault();
    try {
      const p = store().savePreset(format.id, transient.presetName, state);
      transient.presetName = "";
      transient.presetsOpen = true;
      transient.notice = 'Saved "' + p.name + '".';
    } catch (err) {
      transient.notice = err.message;
    }
    if (isThemedFormatLibrary(format)) transient.focusSel = "[data-lib-preset-name]";
    repaint();
  }

  function onInput(e) {
    if (!format || !page?.querySelector("[data-library]")) return;
    if (e.target.matches("[data-lib-search]")) return mutate({ q: e.target.value }, "[data-lib-search]");
    if (e.target.matches("[data-lib-preset-name]")) {
      transient.presetName = e.target.value;
      return;
    }
    if (e.target.matches("[data-lib-group-search]")) {
      const key = e.target.dataset.libGroupSearch;
      transient.groupQuery[key] = e.target.value;
      transient.focusSel = '[data-lib-group-search="' + key + '"]';
      return repaint();
    }
  }

  function assignTitle(id, value) {
    const node = all().find((item) => item.id === id);
    if (!node) return false;
    try {
      const formats = readFormatState();
      const patch = setTitleFormat(node, value || null, formats);
      const changed = (patch.meta.formatId ?? "") !== (node.meta?.formatId ?? "");
      if (changed && (!save(patch, { silent: true }) || !flush())) {
        return false;
      }
      if (formats.assignments[node.id]) {
        delete formats.assignments[node.id];
        writeFormatState(formats);
      }
      refreshCatalog();
      repaint();
      const count = page?.querySelector("#cinema-count");
      if (count) count.textContent = titleCount(catalog.titles.filter(matchesActiveFormat).length);
      return true;
    } catch {
      return false;
    }
  }

  function onChange(e) {
    if (!format || !page?.querySelector("[data-library]")) return;
    const el = e.target;
    if (el.checked && el.matches("[data-format-sort-field], [data-format-sort-direction]")) {
      const byField = el.hasAttribute("data-format-sort-field");
      const current = L.SORTS.find(sort => sort.id === state.sort);
      const next = byField ? L.SORTS.find(sort => sort.field === el.value)
        : L.SORTS.find(sort => sort.field === current.field && sort.dir === Number(el.value));
      if (next) {
        const selector = byField ? "[data-format-sort-field]:checked" : "[data-format-sort-direction]:checked";
        return mutate({ sort: next.id }, selector);
      }
    }
    if (el.matches("[data-title-format]")) {
      if (!assignTitle(el.dataset.titleFormat, el.value)) {
        el.value = all().find(node => node.id === el.dataset.titleFormat)?.meta?.formatId ?? readFormatState().assignments[el.dataset.titleFormat] ?? "";
      }
      return;
    }
    const group = el.dataset.libGroup;
    if (group) {
      const values = new Set(state.groups[group].values);
      if (el.checked) values.add(el.value);
      else values.delete(el.value);
      transient.focusCheck = { group, value: el.value };
      return mutate({
        groups: Object.assign({}, state.groups, { [group]: { values: [...values], mode: state.groups[group].mode } }),
      });
    }
    if (el.matches("[data-lib-mode]")) {
      const g = el.dataset.libMode;
      return mutate(
        { groups: Object.assign({}, state.groups, { [g]: { values: [...state.groups[g].values], mode: el.value } }) },
        '[data-lib-mode="' + g + '"]',
      );
    }
    if (el.matches("[data-lib-field]")) {
      const key = el.dataset.libField;
      if (key === "includeAllStatuses" && el.closest("[data-format-library-options]")) transient.optionsOpen = true;
      const focus = '[data-lib-field="' + key + '"]';
      if (key === "sort" || key === "watchHistory" || key === "decade")
        return mutate({ [key]: el.value === "" ? null : el.value }, focus);
      if (key === "favorite" || key === "includeAllStatuses" || key === "wantToRewatch") return mutate({ [key]: el.checked }, focus);
      if (el.type === "date") return mutate({ [key]: el.value || null }, focus);
      return mutate({ [key]: el.value === "" ? null : Number(el.value) }, focus);
    }
  }

  function onToggle(e) {
    if (!format || !page?.querySelector("[data-library]")) return;
    if (!e.target.isConnected) return;
    syncFormatExplore(e);
    if (e.target.matches?.("[data-lib-presets]")) transient.presetsOpen = e.target.open;
    if (e.target.matches?.("[data-format-library-options]")) transient.optionsOpen = e.target.open;
  }

  function onKeyDown(e) {
    if (!format || !page?.querySelector("[data-library]")) return;
    if (isThemedFormatLibrary(format) && transient.drawerOpen && e.key === "Tab") {
      const drawer = page.querySelector("[data-lib-drawer]");
      const items = [...drawer.querySelectorAll("button, input, select, summary")].filter(el => !el.disabled && el.getClientRects().length);
      const edge = e.shiftKey ? items[0] : items.at(-1);
      if (document.activeElement === edge || (e.shiftKey && document.activeElement === drawer)) {
        e.preventDefault();
        (e.shiftKey ? items.at(-1) : items[0])?.focus();
      }
    }
    if (e.key !== "Escape") return;
    if (transient.sortOpen) {
      e.preventDefault();
      return setSortOpen(false, true);
    }
    if (transient.openGroup) {
      const key = transient.openGroup;
      transient.openGroup = "";
      transient.focusSel = '[data-lib-dropdown="' + key + '"] .lib-ms-trigger';
      e.preventDefault();
      return repaint();
    }
    if (transient.drawerOpen) {
      e.preventDefault();
      return closeDrawer();
    }
    if (isThemedFormatLibrary(format) && e.target.matches("[data-lib-search]")) {
      transient.searchOpen = false;
      transient.focusSel = "[data-format-library-search]";
      e.preventDefault();
      return repaint();
    }
    const disclosure = e.target.closest("[data-format-options][open], .format-library-options[open], .format-library-explore[open]");
    if (disclosure) {
      disclosure.open = false;
      if (disclosure.matches("[data-format-library-options]")) transient.optionsOpen = false;
      disclosure.querySelector("summary").focus();
      e.preventDefault();
    }
  }

  function bind(target) {
    document.addEventListener("pointerdown", event => {
      if (transient.sortOpen && !event.target.closest(".format-library-sort")) setSortOpen(false);
    });
    document.addEventListener("scroll", event => {
      const menu = page?.querySelector(".cinema-management-popover:popover-open");
      if (menu && !menu.contains(event.target)) menu.hidePopover();
    }, true);
    target.addEventListener("click", onClick);
    target.addEventListener("submit", onSubmit);
    target.addEventListener("input", onInput);
    target.addEventListener("change", onChange);
    target.addEventListener("toggle", onToggle, true);
    target.addEventListener("keydown", onKeyDown);
    target.addEventListener("error", event => {
      if (event.target.matches?.("[data-format-library-poster]")) event.target.remove();
    }, true);
  }

  return {
    bind,
    reset() {
      format = null;
      state = null;
      titleSource = scopedTitles = undefined;
      posterCache.clear();
      Object.assign(transient, freshTransient());
    },
    results,
    openFormat,
    attach(next) {
      shell = next;
    },
    render(f) {
      return html(f, catalog, repaint);
    },
    focus: restoreFocus,
    bindPosterShowcase,
  };
}

export const catalog = { formats: DEFAULT_FORMATS, titles: [] };

// Browsing uses the adapter's legacy assignment fallback without writing titles.
function refreshCatalog() {
  const formatState = readFormatState();
  const nodes = cinemaRecords();
  const built = buildFormats(nodes, formatState);
  const byId = new Map(nodes.map(node => [String(node.id), node]));
  catalog.formats = built.formats;
  catalog.titles = built.titles.map(title => {
    const node = byId.get(String(title.id));
    if (!node || !["movie", "series"].includes(node.type)) return title;
    const local = openCinemaDetails(node.id);
    const summary = summarizeViewingHistory({...node, ratingData:local.ratingData, viewingData:local.viewingData});
    const rating = summary.ratingSummary;
    const advanced = rating.scoreScale?.scale === "75-point";
    const lastWatched = summary.latestKnownDate ?? title.lastWatched;
    return {...title,
      score75:advanced ? rating.score : null,
      verdict:rating.verdict || "",
      excellence:(rating.criterionExcellence || []).map(c => c.label),
      favorite:title.favorite || rating.isFavorite,
      watchCount:summary.totalSessions ? summary.completedWatchCount :
        title.status === "to-watch" && !lastWatched ? 0 : null,
      lastWatched, lastWatchedYear:summary.latestKnownYear ?? lastWatched?.slice(0,4),
      wantToRewatch:local.wantToRewatch};

  });
}

export function renderFormatsPage(view) {
  page = view;
  const managing = Boolean(document.querySelector("#format-management[open]"));
  const scrollLeft = view.querySelector("#format-gallery")?.scrollLeft ?? 0;
  refreshCatalog();
  const formats = catalog.formats;
  view.innerHTML = `
    <section class="lib-formats-page cinema-premium" aria-labelledby="formats-heading">
      <div class="lib-formats-inner">
        <header class="lib-formats-header">
          <div class="lib-formats-heading">
            <a class="btn cinema-back" href="#/cinema"><span aria-hidden="true">←</span> Cinema</a>
            <h1 id="formats-heading">Formats</h1>
          </div>
          <div class="lib-formats-tools">
            <a class="btn" href="#/cinema/all">All Titles</a>
            <button class="btn" type="button" data-open-media data-open-media-group="screen" aria-haspopup="dialog">Add Title</button>
            <button class="btn" type="button" data-format-manage aria-haspopup="dialog" aria-expanded="${managing}">Manage Formats</button>
          </div>
        </header>
        <div class="lib-formats-gallery">
          <div class="lib-formats-viewport" id="format-gallery" role="region" aria-label="Format gallery">
            <ul class="lib-formats-posters">
              ${formats.map(f => `<li class="lib-format-item" data-format-theme="${cinemaFormatTheme(f.id)}">
                <a class="lib-format-card" href="#/cinema/formats/${esc(f.id)}">
                  <span class="lib-format-face">
                    <span class="lib-format-art" aria-hidden="true">${formatIconSvg(f.icon)}
                      ${formatPoster(f)}
                    </span>
                    <span class="lib-format-caption">
                      <span class="lib-format-name">${esc(f.name)}</span>
                      <span class="lib-format-count">${titleCount(f.count)}</span>
                    </span>
                  </span>
                </a>
              </li>`).join("")}
            </ul>
          </div>
          <div class="lib-formats-navigation" hidden>
            <button type="button" class="btn" data-format-scroll="-1" aria-label="Previous formats" aria-controls="format-gallery">←</button>
            <button type="button" class="btn" data-format-scroll="1" aria-label="Next formats" aria-controls="format-gallery">→</button>
          </div>
        </div>
      </div>
    </section>`;
  view.querySelector("#format-gallery").scrollLeft = scrollLeft;
  view.querySelector("[data-format-manage]").addEventListener("click", event => {
    event.currentTarget.setAttribute("aria-expanded", "true");
    openManageFormats({
      read: readFormatState,
      write: writeFormatState,
      list: () => { refreshCatalog(); return catalog.formats; },
      remove: removeManagedFormat,
      restoreFocus: () => {
        const button = view.querySelector("[data-format-manage]");
        button?.setAttribute("aria-expanded", "false");
        return button;
      },
    });
  });
  bindCinemaGallery(view.querySelector(".lib-formats-gallery"));
}

let industryDialog = null;

function closeIndustryDialog() {
  if (!industryDialog) return;
  const dialog = industryDialog;
  industryDialog = null;
  try {
    dialog.close();
  } catch {}
  Promise.allSettled(dialog.getAnimations().map(animation => animation.finished)).then(() => dialog.remove());
}

function openIndustryDialog(nodeId, onSaved, onClosed, theme) {
  closeIndustryDialog();
  const node = all().find((n) => n.id === nodeId);
  if (!node) return;
  const current = Array.isArray(node.meta?.industries)
    ? node.meta.industries
    : node.meta?.industry
      ? [node.meta.industry]
      : [];
  const key = value => String(value).trim().toLowerCase();
  const canonical = new Map(FILM_INDUSTRIES.map(value => [key(value), value]));
  const selected = new Map(current.map(value => [key(value), canonical.get(key(value)) || String(value)]));
  const dialog = document.createElement("dialog");
  dialog.className = "format-dialog industry-dialog cinema-premium";
  if (theme) dialog.dataset.formatTheme = theme;
  dialog.setAttribute("aria-labelledby", "industry-heading");
  dialog.setAttribute("aria-describedby", "industry-title");
  dialog.innerHTML = `<form class="format-form" data-industry-form novalidate>
    <header><h2 id="industry-heading">Film industries</h2><p class="industry-context" id="industry-title">${esc(node.title ?? "Title")}</p></header>
    <label class="format-field">Find an industry<input type="search" data-industry-search placeholder="Search industries" autocomplete="off"></label>
    <div class="industry-selected"><p data-industry-count aria-live="polite"></p><div class="industry-chips" data-industry-chips></div></div>
    <fieldset class="industry-list"><legend class="lib-visually-hidden">Film industries</legend>${FILM_INDUSTRIES.map(
      name => `<label class="industry-option"><input type="checkbox" data-industry-option value="${esc(name)}"> <span>${esc(name)}</span></label>`,
    ).join("")}<p data-industry-none hidden>No industries match your search.</p></fieldset>
    <div class="industry-custom"><label class="format-field" for="industry-other">Custom industries
      <input id="industry-other" data-industry-other type="text" maxlength="240" placeholder="Separate multiple names with commas" />
    </label><button type="button" class="btn" data-industry-add>Add</button></div>
    <p class="format-error" role="alert"></p>
    <div class="format-actions">
      <button type="button" class="btn btn-quiet" data-industry-cancel>Cancel</button>
      <button type="submit" class="btn">Save industries</button>
    </div>
  </form>`;
  const options = [...dialog.querySelectorAll("[data-industry-option]")];
  const search = dialog.querySelector("[data-industry-search]");
  const custom = dialog.querySelector("[data-industry-other]");
  const chips = dialog.querySelector("[data-industry-chips]");
  const chipButtons = new Map();
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  function updateSelection(animate = true) {
    for (const option of options) option.checked = selected.has(key(option.value));
    dialog.querySelector("[data-industry-count]").textContent = `${selected.size} selected`;
    for (const [id, button] of chipButtons) {
      if (selected.has(id)) continue;
      chipButtons.delete(id);
      if (reducedMotion.matches || !animate) {
        button.remove();
        continue;
      }
      Object.assign(button.style, {
        position: "absolute", insetInlineStart: `${button.offsetLeft}px`, top: `${button.offsetTop}px`,
        width: `${button.offsetWidth}px`, pointerEvents: "none",
      });
      button.inert = true;
      button.removeAttribute("data-remove-industry");
      const exit = button.animate([{ opacity: 1, transform: "none" },
        { opacity: 0, transform: "translateY(-7px) scale(.9)" }], {
        duration: Number.parseFloat(getComputedStyle(chips).getPropertyValue("--cinema-fast")),
        easing: getComputedStyle(chips).getPropertyValue("--cinema-motion-ease").trim(),
        fill: "forwards",
      });
      exit.finished.then(() => button.remove(), () => button.remove());
    }
    for (const [id, label] of selected) {
      if (chipButtons.has(id)) continue;
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.removeIndustry = id;
      button.setAttribute("aria-label", `Remove ${label}`);
      button.innerHTML = `${esc(label)} <span aria-hidden="true">&times;</span>`;
      if (animate) button.dataset.chipEnter = "";
      chipButtons.set(id, button);
      chips.append(button);
    }
  }
  function addCustom() {
    for (const name of custom.value.split(",").map(value => value.trim()).filter(Boolean)) {
      const id = key(name);
      if (!selected.has(id)) selected.set(id, canonical.get(id) || name);
    }
    custom.value = "";
    updateSelection();
  }
  search.addEventListener("input", () => {
    const query = key(search.value);
    let matched = false;
    for (const option of options) {
      const visible = key(option.value).includes(query);
      option.closest("label").hidden = !visible;
      matched ||= visible;
    }
    dialog.querySelector("[data-industry-none]").hidden = matched;
  });
  dialog.addEventListener("change", event => {
    const option = event.target;
    if (!option.matches("[data-industry-option]")) return;
    if (option.checked) selected.set(key(option.value), option.value);
    else selected.delete(key(option.value));
    updateSelection();
  });
  dialog.addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.isComposing || ![search, custom].includes(event.target)) return;
    event.preventDefault();
    if (event.target === custom) addCustom();
  });
  dialog.addEventListener("submit", (event) => {
    event.preventDefault();
    try {
      addCustom();
      const latest = all().find(item => item.id === nodeId);
      if (!latest) throw new Error("This title is no longer available.");
      const values = [...FILM_INDUSTRIES.filter(name => selected.has(key(name))),
        ...[...selected].filter(([id]) => !canonical.has(id)).map(([, label]) => label)];
      const patch = setTitleIndustries(latest, values);
      if (!save(patch, { silent: true }) || !flush()) throw new Error("Could not save — browser storage is full or blocked.");
      closeIndustryDialog();
      onSaved?.();
    } catch (error) {
      const slot = dialog.querySelector(".format-error");
      if (slot) slot.textContent = error.message;
    }
  });
  dialog.addEventListener("click", (event) => {
    if (event.target.closest("[data-industry-cancel]")) closeIndustryDialog();
    if (event.target.closest("[data-industry-add]")) {
      addCustom();
      custom.focus();
    }
    const remove = event.target.closest("[data-remove-industry]");
    if (remove) {
      const index = [...chipButtons.values()].indexOf(remove);
      selected.delete(remove.dataset.removeIndustry);
      updateSelection();
      ([...chipButtons.values()][Math.min(index, chipButtons.size - 1)] || search).focus();
    }
  });
  dialog.addEventListener("cancel", event => { event.preventDefault(); closeIndustryDialog(); });
  dialog.addEventListener("close", () => onClosed?.(), { once: true });
  document.body.appendChild(dialog);
  industryDialog = dialog;
  dialog.showModal();
  updateSelection(false);
  search.focus();
}

function pruneLibraryForFormat(id) {
  const backend = openCinemaLibrarySettings();
  const data = JSON.parse(backend.getItem());
  if (!data) return;
  const prefs = {...data.prefs};
  delete prefs[id];
  backend.setItem(null, JSON.stringify({prefs, saved:(data.saved || []).filter(item => item.formatId !== id)}));
}

function removeManagedFormat(id, targetId) {
  const result = deleteFormat(readFormatState(), id, { targetId, nodes: all() });
  if (result.updates.length) {
    const saved = result.updates.map(patch => save(patch, { silent: true }));
    if (!saved.every(Boolean) || !flush()) throw Error("Could not save the reassigned titles.");
  }
  writeFormatState(result.state);
  pruneLibraryForFormat(id);
}

export function renderFormatLibrary(view, route, formatScope = null) {
  page = view;
  refreshCatalog();
  const id = route.segments[2];
  let format = catalog.formats.find((f) => f.id === id);
  if (!format) {
    renderFormatsPage(view);
    return;
  }
  formatScope ??= cinemaFormatScope(id);
  if (formatScope) {
    const personal = route.segments[3] === "my-library";
    format = { ...format, formatScope, personal, ...(personal ? { id: `${id}:my-library`, name: "My Library" } : {}) };
    return renderThemedLibrary(view, format);
  }
  prepareLibrary(view, format);
  const draw = () => {
    let slot = view.querySelector("[data-lib-slot]");
    if (!slot) {
      view.innerHTML = `<div class="cinema-library-page">
        <header class="cinema-head">
          <a class="cinema-back" href="#/cinema/formats"><span aria-hidden="true">←</span> Formats</a>
          <div class="section-head"><h2>${esc(format.name)}</h2><span class="count" id="cinema-count">${titleCount(
            catalog.titles.filter((t) => t.formats.includes(format.id)).length,
          )}</span></div>
          <div class="cinema-head-actions"><button class="btn btn-quiet" type="button" data-open-media data-open-media-group="screen" data-cinema-format="${esc(format.id)}" aria-haspopup="dialog">+ Add</button></div>
        </header>
        <div data-lib-slot></div>
      </div>`;
      slot = view.querySelector("[data-lib-slot]");
    }
    slot.innerHTML = libraryView.render(format);
    libraryView.focus();
  };
  libraryView.attach(draw);
  draw();
}

function renderThemedLibrary(view, format) {
  prepareLibrary(view, format);
  const draw = () => {
    let slot = view.querySelector(".cinema-format-library");
    if (!slot) {
      slot = document.createElement("div");
      slot.className = "cinema-library-page cinema-format-library cinema-premium";
      slot.dataset.formatTheme = format.formatScope.theme;
      view.replaceChildren(slot);
    }
    slot.toggleAttribute("data-poster-background", FORMAT_LIBRARY_PRESENTATION.posterBackgrounds);
    slot.dataset.canvas = FORMAT_LIBRARY_PRESENTATION.canvas;
    const filterScroll = slot.querySelector(".lib-drawer-body")?.scrollTop;
    const sortScroll = slot.querySelector(".format-library-sort-criteria")?.scrollTop;
    const oldResults = slot.querySelector(".format-library-results");
    const oldStatus = slot.querySelector(".format-library-status-control[aria-pressed='true']");
    const oldSummary = slot.querySelector("[data-format-sort-summary]")?.textContent;
    const images = new Map([...slot.querySelectorAll("[data-format-library-id] img")].map(img =>
      [img.closest("[data-format-library-id]").dataset.formatLibraryId, img]));
    const template = document.createElement("template");
    template.innerHTML = libraryView.render(format);
    const nextResults = template.content.querySelector(".format-library-results");
    if (oldResults && nextResults && oldResults.classList.contains("format-library-compact") !==
        nextResults.classList.contains("format-library-compact")) {
      nextResults.dataset.layoutEnter = "";
      template.content.querySelector("[data-format-library-layout][aria-pressed='true']").dataset.selectionEnter = "";
    }
    const nextStatus = template.content.querySelector(".format-library-status-control[aria-pressed='true']");
    if (oldStatus && nextStatus && oldStatus.querySelector(".format-library-status-label").textContent !==
        nextStatus.querySelector(".format-library-status-label").textContent) nextStatus.dataset.selectionEnter = "";
    const nextTrigger = template.content.querySelector("[data-format-sort-trigger]");
    if (oldSummary && oldSummary !== nextTrigger.querySelector("span").textContent) {
      nextTrigger.classList.add("is-sort-updated");
      for (const group of ["field", "direction"]) {
        const selector = `[data-format-sort-${group}]:checked`;
        const next = template.content.querySelector(selector);
        if (slot.querySelector(selector)?.value !== next.value) next.parentElement.dataset.sortUpdated = "";
      }
    }
    for (const img of template.content.querySelectorAll("[data-format-library-id] img")) {
      const previous = images.get(img.closest("[data-format-library-id]").dataset.formatLibraryId);
      if (previous && previous.getAttribute("src") === img.getAttribute("src")) img.replaceWith(previous);
    }
    const nextMenu = template.content.querySelector(".cinema-management-popover");
    nextMenu.remove();
    const section = slot.querySelector(":scope > [data-library]");
    if (section) section.replaceWith(template.content);
    else slot.append(template.content, nextMenu);
    libraryView.bindPosterShowcase();
    if (filterScroll) slot.querySelector(".lib-drawer-body").scrollTop = filterScroll;
    if (sortScroll) slot.querySelector(".format-library-sort-criteria").scrollTop = sortScroll;
    libraryView.focus();
  };
  libraryView.attach(draw);
  draw();
  if (libraryReturn?.visited && libraryReturn.route === location.hash) {
    const previous = libraryReturn;
    libraryReturn = null;
    requestAnimationFrame(() => {
      if (location.hash !== previous.route) return;
      view.querySelector(`[data-format-library-id="${CSS.escape(previous.id)}"]`)?.focus({ preventScroll: true });
      view.scrollTo({ top: previous.viewTop, behavior: "instant" });
      window.scrollTo({ top: previous.windowTop, behavior: "instant" });
    });
  }
}

// A filtered library for a Genres / Languages / World Cinema category: same
// library engine, scoped to titles matching `format.category`, with the
// category palette as `--cat-accent`.
export function renderScopedLibrary(view, { format, backHref, backLabel, palette, formatScope }) {
  page = view;
  refreshCatalog();
  if (formatScope) return renderThemedLibrary(view, {
    ...format, id: `${formatScope.id}:${format.id}`, formatScope, backHref, backLabel,
  });
  prepareLibrary(view, format);
  const draw = () => {
    let slot = view.querySelector("[data-lib-slot]");
    if (!slot) {
      view.innerHTML = `<div class="cinema-library-page cinema-category-library" data-category="${esc(
        format.category?.kind ?? "",
      )}" style="--cat-accent:${esc(palette?.color ?? "#9E343D")}">
        <header class="cinema-head">
          <a class="cinema-back" href="${esc(backHref)}"><span aria-hidden="true">←</span> ${esc(backLabel)}</a>
          <div class="section-head"><h2>${esc(format.name)}</h2><span class="count" id="cinema-count">${titleCount(
            catalog.titles.filter((t) => matchesCategoryTitle(t, format.category)).length,
          )}</span></div>
          <div class="cinema-head-actions"><button class="btn btn-quiet" type="button" data-open-media data-open-media-group="screen">+ Add</button></div>
        </header>
        <div data-lib-slot></div>
      </div>`;
      slot = view.querySelector("[data-lib-slot]");
    }
    slot.innerHTML = libraryView.render(format);
    const countEl = view.querySelector("#cinema-count");
    if (countEl) {
      countEl.textContent = titleCount(catalog.titles.filter((t) => matchesCategoryTitle(t, format.category)).length);
    }
    libraryView.focus();
  };
  libraryView.attach(draw);
  draw();
}

const libraryView = createLibraryView();

function prepareLibrary(view, format) {
  if (!librarySession?.current()) libraryView.reset();
  librarySession = openCinemaLibrarySettings();
  libStore = L.createLibraryStore(librarySession);
  if (!view.dataset.libBound) {
    libraryView.bind(view);
    view.dataset.libBound = "1";
  }
  // The router reuses #view. Keep a drawer repaint in its shell, but rebuild
  // the heading and parent link when moving between two scoped libraries.
  if (view.dataset.libraryScope !== format.id) {
    view.replaceChildren();
    view.dataset.libraryScope = format.id;
  }
}

function titleCount(count) {
  return count === 1 ? "1 title" : `${count} titles`;
}
