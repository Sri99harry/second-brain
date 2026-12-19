import { cinemaRecords } from "../cinema/metadata.js";
import { all, flush, getSettings, openCinemaLibrarySettings, openCinemaDetails, save, setSettings } from "../store.js";
import { summarizeViewingHistory } from "../cinema/ratings/viewing-engine.js";
import { esc } from "../util.js";
import { FILM_INDUSTRIES, matchesCategoryTitle } from "../cinema-categories.js";
import {
  DEFAULT_FORMATS,
  FORMAT_ICONS,
  UNSUPPORTED_FIELDS,
  addFormat,
  buildFormats,
  deleteFormat,
  formatIconSvg,
  moveFormat,
  normalizeFormatState,
  setTitleFormat,
  setTitleIndustries,
  updateFormat,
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

function card(t) {
  const art = t.poster
    ? `<span class="lib-poster lib-poster-grid is-photo"><img src="${esc(t.poster)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" />${
        t.favorite ? '<span class="lib-fav" title="Favorite">★</span>' : ""
      }</span>`
    : demoPoster(t, "grid");
  const rating = t.score75 != null
    ? esc(`${Number(t.score75.toFixed(2))}/75`)
    : esc(t.ratingLabel || (t.rating != null ? `${t.rating}/10` : ""));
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

function demoPoster(t, size) {
  const initials = t.name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0] || "")
    .join("")
    .toUpperCase();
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
  });
  const transient = freshTransient();
  let format = null;
  let state = null;

  function matchesActiveFormat(t) {
    if (!format) return true;
    if (format.category) return matchesCategoryTitle(t, format.category);
    return t.formats.includes(format.id);
  }

  function titles() {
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
    }
    format = f;
    state = store().getState(f.id);
  }

  function persist() {
    store().setState(format.id, state);
  }

  function mutate(next, focusSel) {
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

  function html(f, catalog, repaint) {
    openFormat(f);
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
    const liveCount = `Showing ${shown.length} of ${allTitles.length} ${esc(format.name)}`;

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
    const presetsBlock = `<details class="lib-presets" data-lib-presets ${transient.presetsOpen ? "open" : ""}><summary class="lib-btn">Saved combinations (${presets.length})</summary>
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

    const toolbar = `<div class="lib-toolbar">
      <label class="lib-search" for="libSearch"><span class="lib-visually-hidden">Search</span>
        <input id="libSearch" data-lib-search type="search" placeholder="Search titles, people, genres…" value="${esc(state.q)}" autocomplete="off"></label>
      <button type="button" class="lib-btn lib-filters-btn" data-lib-action="open-drawer" data-lib-filters-btn aria-haspopup="dialog" aria-expanded="${transient.drawerOpen}">Filters${
        chips.length ? ` <span class="lib-filter-count">${chips.length}</span>` : ""
      }</button>
      <label class="lib-sort" for="libSort"><span class="lib-visually-hidden">Sort</span>
        <select id="libSort" data-lib-field="sort" aria-label="Sort">${L.SORTS.map(
          (s) => `<option value="${s.id}" ${state.sort === s.id ? "selected" : ""}>${esc(s.label)}</option>`,
        ).join("")}</select></label>
      <span class="lib-views" role="group" aria-label="View">
        <button type="button" data-lib-view="grid" aria-pressed="${state.view === "grid"}">Poster grid</button>
        <button type="button" data-lib-view="list" aria-pressed="${state.view === "list"}">List</button></span>
      ${presetsBlock}
      <button type="button" class="lib-random" data-lib-action="random" ${pool.length ? "" : "disabled"}>Random To Watch pick (${pool.length})</button>
      <label class="lib-check lib-check-toolbar"><input type="checkbox" data-lib-field="includeAllStatuses" ${
        state.includeAllStatuses ? "checked" : ""
      }> Pick from any status</label>
    </div>`;

    const basicBlock = `<div class="lib-drawer-section">
      <h3>Basic filters</h3>
      <div class="lib-ms-grid">${basic.map((k) => multiSelect(k, L.availableOptions(allTitles, k), state, transient)).join("")}</div>
      <label class="lib-check"><input type="checkbox" data-lib-field="favorite" ${state.favorite ? "checked" : ""}> Favorites only</label>
      <label class="lib-check"><input type="checkbox" data-lib-field="wantToRewatch" ${state.wantToRewatch ? "checked" : ""}> Want to rewatch</label>
    </div>`;

    const advGroups = advanced.map((k) => multiSelect(k, L.availableOptions(allTitles, k), state, transient)).join("");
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
      <span class="lib-live" role="status">${liveCount}</span>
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
    if (!allTitles.length) resultsHtml = '<div class="lib-empty"><h3>No titles yet</h3><p>This library is empty.</p></div>';
    else if (!shown.length)
      resultsHtml = `<div class="lib-empty"><h3>No titles match these filters</h3><p><button type="button" data-lib-clear>Clear all filters</button></p></div>`;
    else if (state.view === "grid") resultsHtml = `<ul class="lib-grid">${shown.map(card).join("")}</ul>`;
    else resultsHtml = `<ul class="lib-list">${shown.map(row).join("")}</ul>`;

    return `<section class="lib" data-library>
      ${tabbar}
      ${toolbar}
      ${transient.notice ? `<p class="lib-note" role="status">${esc(transient.notice)}</p>` : ""}
      ${chipbar}
      ${pickbar}
      ${resultsHtml}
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
      if (hit) hit.focus({ preventScroll: true });
    }
    if (transient.focusSel) {
      const el = page.querySelector(transient.focusSel);
      transient.focusSel = null;
      if (el) {
        el.focus({ preventScroll: true });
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

  function onClick(e) {
    if (!format || !page?.querySelector("[data-library]")) return;
    const el = e.target;
    const indBtn = el.closest("[data-industry-edit]");
    if (indBtn) {
      e.preventDefault();
      openIndustryDialog(indBtn.dataset.industryEdit, () => {
        refreshCatalog();
        repaint();
      });
      return;
    }
    const tab = el.closest("[data-lib-tab]");
    if (tab) return mutate({ tab: tab.dataset.libTab });
    const view = el.closest("[data-lib-view]");
    if (view) return mutate({ view: view.dataset.libView });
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
        return repaint();
      }
      if (a === "dismiss-pick") {
        transient.pickId = null;
        return repaint();
      }
      if (a === "apply-preset") {
        try {
          state = L.normalizeFilters(store().applyPreset(action.dataset.id));
          persist();
          transient.pickId = null;
          transient.notice = "";
        } catch (err) {
          transient.notice = err.message;
        }
        return repaint();
      }
      if (a === "delete-preset") {
        try { store().deletePreset(action.dataset.id); transient.notice = ""; }
        catch (error) { transient.notice = error.message; }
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

  function assignTitle(select) {
    const node = all().find((item) => item.id === select.dataset.titleFormat);
    if (!node) return;
    try {
      const formats = readFormatState();
      const patch = setTitleFormat(node, select.value || null, formats);
      const changed = (patch.meta.formatId ?? "") !== (node.meta?.formatId ?? "");
      if (changed && (!save(patch, { silent: true }) || !flush())) {
        select.value = node.meta?.formatId ?? formats.assignments[node.id] ?? "";
        return;
      }
      if (formats.assignments[node.id]) {
        delete formats.assignments[node.id];
        writeFormatState(formats);
      }
      refreshCatalog();
      repaint();
      const count = page?.querySelector("#cinema-count");
      if (count) count.textContent = titleCount(catalog.titles.filter(matchesActiveFormat).length);
    } catch {
      select.value = node.meta?.formatId ?? "";
    }
  }

  function onChange(e) {
    if (!format || !page?.querySelector("[data-library]")) return;
    const el = e.target;
    if (el.matches("[data-title-format]")) return assignTitle(el);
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
    if (e.target.matches && e.target.matches("[data-lib-presets]")) transient.presetsOpen = e.target.open;
  }

  function onKeyDown(e) {
    if (!format || e.key !== "Escape" || !page?.querySelector("[data-library]")) return;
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
  }

  function bind(target) {
    target.addEventListener("click", onClick);
    target.addEventListener("submit", onSubmit);
    target.addEventListener("input", onInput);
    target.addEventListener("change", onChange);
    target.addEventListener("toggle", onToggle, true);
    target.addEventListener("keydown", onKeyDown);
  }

  return {
    bind,
    reset() { format = null; state = null; Object.assign(transient, freshTransient()); },
    results,
    openFormat,
    attach(next) {
      shell = next;
    },
    render(f) {
      return html(f, catalog, repaint);
    },
    focus: restoreFocus,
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
  closeFormatDialog();
  refreshCatalog();
  const formats = catalog.formats;
  view.innerHTML = `
    <header class="cinema-head">
      <a class="cinema-back" href="#/cinema"><span aria-hidden="true">←</span> Cinema</a>
      <div class="section-head"><h2>Formats</h2><span class="count" id="cinema-count">${titleCount(
        catalog.titles.length,
      )}</span></div>
      <div class="cinema-head-actions">
        <a class="btn btn-quiet" href="#/cinema/all">All titles</a>
        <button class="btn btn-quiet" type="button" data-open-media data-open-media-group="screen">+ Add</button>
        <button class="btn" type="button" data-format-add>Add Format</button>
      </div>
    </header>
    <p class="lib-formats-note">Counts come from your title records. Rename, reorder, or add your own formats such as Short Films.</p>
    <ul class="lib-formats-grid">
      ${formats
        .map(
          (f, i) => `<li class="lib-format-item">
        <a class="lib-format-card" href="#/cinema/formats/${esc(f.id)}">
          <span class="lib-format-icon" aria-hidden="true">${formatIconSvg(f.icon)}</span>
          <span class="lib-format-name">${esc(f.name)}</span>
          <span class="lib-format-count">${f.count} ${f.count === 1 ? "title" : "titles"} · ${f.episodic ? "Episodic" : "Standalone"}</span>
        </a>
        <div class="lib-format-actions">
          <button type="button" class="lib-format-btn" data-format-move="-1" data-format-id="${esc(f.id)}" aria-label="Move ${esc(f.name)} up" title="Move up" ${i === 0 ? "disabled" : ""}>↑</button>
          <button type="button" class="lib-format-btn" data-format-move="1" data-format-id="${esc(f.id)}" aria-label="Move ${esc(f.name)} down" title="Move down" ${i === formats.length - 1 ? "disabled" : ""}>↓</button>
          <button type="button" class="lib-format-btn lib-format-edit" data-format-edit="${esc(f.id)}" aria-label="Edit ${esc(f.name)}">Edit</button>
        </div>
      </li>`,
        )
        .join("")}
    </ul>`;
  bindFormatsPage(view);
}

let formatDialog = null;

function closeFormatDialog() {
  if (!formatDialog) return;
  const dialog = formatDialog;
  formatDialog = null;
  try {
    dialog.close();
  } catch {}
  dialog.remove();
}

let industryDialog = null;

function closeIndustryDialog() {
  if (!industryDialog) return;
  const dialog = industryDialog;
  industryDialog = null;
  try {
    dialog.close();
  } catch {}
  dialog.remove();
}

function openIndustryDialog(nodeId, onSaved) {
  closeIndustryDialog();
  const node = all().find((n) => n.id === nodeId);
  if (!node) return;
  const current = Array.isArray(node.meta?.industries)
    ? node.meta.industries
    : node.meta?.industry
      ? [node.meta.industry]
      : [];
  const selected = new Set(current.map((value) => String(value).toLowerCase()));
  const known = new Set(FILM_INDUSTRIES.map((value) => value.toLowerCase()));
  const extras = current.filter((value) => !known.has(String(value).toLowerCase()));
  const dialog = document.createElement("dialog");
  dialog.className = "format-dialog industry-dialog";
  dialog.setAttribute("aria-label", "Film industries");
  dialog.innerHTML = `<form class="format-form" data-industry-form novalidate>
    <h2>Film industries · ${esc(node.title ?? "Title")}</h2>
    <p class="cat-note">Assign one or more industries by hand. Nothing is inferred from country or language.</p>
    <fieldset class="industry-list"><legend class="lib-visually-hidden">Film industries</legend>${FILM_INDUSTRIES.map(
      (name) =>
        `<label class="industry-option"><input type="checkbox" data-industry-option value="${esc(name)}" ${
          selected.has(name.toLowerCase()) ? "checked" : ""
        } /> <span>${esc(name)}</span></label>`,
    ).join("")}</fieldset>
    <label class="format-field" for="industry-other">Other industries <span class="cat-note">(comma-separated)</span>
      <input id="industry-other" data-industry-other type="text" maxlength="240" value="${esc(extras.join(", "))}" />
    </label>
    <p class="format-error" role="alert"></p>
    <div class="format-actions">
      <button type="button" class="btn btn-quiet" data-industry-cancel>Cancel</button>
      <button type="submit" class="btn">Save industries</button>
    </div>
  </form>`;
  dialog.addEventListener("submit", (event) => {
    event.preventDefault();
    const values = [
      ...[...dialog.querySelectorAll("[data-industry-option]")].filter((el) => el.checked).map((el) => el.value),
      ...String(dialog.querySelector("[data-industry-other]")?.value ?? "").split(","),
    ];
    try {
      const patch = setTitleIndustries(node, values);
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
  });
  dialog.addEventListener("close", () => {
    if (industryDialog === dialog) closeIndustryDialog();
  });
  document.body.appendChild(dialog);
  industryDialog = dialog;
  dialog.showModal();
  dialog.querySelector("[data-industry-option]")?.focus();
}

function pruneLibraryForFormat(id) {
  const backend = openCinemaLibrarySettings();
  const data = JSON.parse(backend.getItem());
  if (!data) return;
  const prefs = {...data.prefs};
  delete prefs[id];
  backend.setItem(null, JSON.stringify({prefs, saved:(data.saved || []).filter(item => item.formatId !== id)}));
}

function focusFormatAction(view, selector, formatId) {
  const target = [...view.querySelectorAll(selector)].find((el) => el.dataset.formatId === formatId);
  target?.focus();
}

function bindFormatsPage(view) {
  if (view.dataset.formatsBound) return;
  view.dataset.formatsBound = "1";
  view.addEventListener("click", (event) => {
    if (!page || !page.querySelector(".lib-formats-grid")) return;
    const move = event.target.closest("[data-format-move]");
    if (move) {
      const id = move.dataset.formatId;
      writeFormatState(moveFormat(readFormatState(), id, Number(move.dataset.formatMove)));
      renderFormatsPage(view);
      focusFormatAction(view, "[data-format-id]", id);
      return;
    }
    const edit = event.target.closest("[data-format-edit]");
    if (edit) {
      openFormatDialog(view, edit.dataset.formatEdit);
      return;
    }
    if (event.target.closest("[data-format-add]")) openFormatDialog(view, null);
  });
}

function openFormatDialog(view, formatId) {
  closeFormatDialog();
  refreshCatalog();
  const state = readFormatState();
  const existing = formatId ? state.formats.find((format) => format.id === formatId) : null;
  if (formatId && !existing) return;
  const count = existing ? catalog.formats.find((format) => format.id === formatId)?.count ?? 0 : 0;
  const locked = count > 0;
  let icon = existing?.icon ?? "Clapper";

  const dialog = document.createElement("dialog");
  dialog.className = "format-dialog";
  formatDialog = dialog;
  document.body.append(dialog);

  const iconButtons = () =>
    Object.entries(FORMAT_ICONS)
      .map(
        ([name, def]) =>
          `<button type="button" class="format-icon-btn" data-format-icon="${esc(name)}" aria-pressed="${name === icon}" aria-label="${esc(def.label)}" title="${esc(def.label)}">${formatIconSvg(name)}</button>`,
      )
      .join("");

  function paintForm() {
    dialog.innerHTML = `
      <form class="format-form" novalidate>
        <h2 id="format-dialog-title">${existing ? "Edit format" : "Add format"}</h2>
        <label class="format-field" for="format-name">Format name
          <input id="format-name" name="name" maxlength="48" autocomplete="off" value="${esc(existing?.name ?? "")}" placeholder="Short Films" />
        </label>
        <fieldset class="format-group">
          <legend>Icon</legend>
          <div class="format-icons">${iconButtons()}</div>
        </fieldset>
        <fieldset class="format-group">
          <legend>Content</legend>
          <div class="format-kinds">
            <label><input type="radio" name="kind" value="standalone" ${existing?.episodic ? "" : "checked"} ${locked ? "disabled" : ""} /> Standalone</label>
            <label><input type="radio" name="kind" value="episodic" ${existing?.episodic ? "checked" : ""} ${locked ? "disabled" : ""} /> Episodic</label>
          </div>
          ${locked ? '<p class="lib-note">Content type is locked while this format contains titles.</p>' : ""}
        </fieldset>
        <p class="format-error" role="alert"></p>
        <div class="format-actions">
          ${existing ? '<button type="button" class="btn btn-quiet format-delete" data-format-delete>Delete format</button>' : ""}
          <button type="button" class="btn btn-quiet" data-format-cancel>Cancel</button>
          <button type="submit" class="btn">Save</button>
        </div>
      </form>`;
  }

  function paintDelete() {
    refreshCatalog();
    const current = readFormatState();
    const format = catalog.formats.find((item) => item.id === formatId);
    const others = current.formats.filter((item) => item.id !== formatId);
    const held = format?.count ?? 0;
    const error = '<p class="format-error" role="alert"></p>';
    if (!others.length) {
      dialog.innerHTML = `
        <div class="format-form">
          <h2 id="format-dialog-title">Delete ${esc(existing.name)}?</h2>
          <p class="lib-note">This is the only format. Add another format before deleting this one.</p>
          <div class="format-actions"><button type="button" class="btn" data-format-cancel>Close</button></div>
        </div>`;
      return;
    }
    if (!held) {
      dialog.innerHTML = `
        <div class="format-form">
          <h2 id="format-dialog-title">Delete ${esc(existing.name)}?</h2>
          <p class="lib-note">This format is empty. Deleting it does not touch any title records.</p>
          ${error}
          <div class="format-actions">
            <button type="button" class="btn btn-quiet" data-format-cancel>Cancel</button>
            <button type="button" class="btn format-delete" data-format-confirm-delete>Delete format</button>
          </div>
        </div>`;
      return;
    }
    dialog.innerHTML = `
      <div class="format-form">
        <h2 id="format-dialog-title">Delete ${esc(existing.name)}?</h2>
        <p class="lib-note">This format holds ${held} ${held === 1 ? "title" : "titles"}. Choose where to move ${held === 1 ? "it" : "them"}; content types and title records stay unchanged.</p>
        <label class="format-field" for="format-target">Reassign titles to
          <select id="format-target">
            <option value="">Choose a format…</option>
            ${others.map((item) => `<option value="${esc(item.id)}">${esc(item.name)} (${item.count})</option>`).join("")}
          </select>
        </label>
        ${error}
        <div class="format-actions">
          <button type="button" class="btn btn-quiet" data-format-cancel>Cancel</button>
          <button type="button" class="btn format-delete" data-format-confirm-delete>Reassign and delete</button>
        </div>
      </div>`;
  }

  dialog.addEventListener("click", (event) => {
    const iconBtn = event.target.closest("[data-format-icon]");
    if (iconBtn) {
      icon = iconBtn.dataset.formatIcon;
      for (const btn of dialog.querySelectorAll("[data-format-icon]")) {
        btn.setAttribute("aria-pressed", String(btn === iconBtn));
      }
      return;
    }
    if (event.target.closest("[data-format-cancel]") || event.target === dialog) {
      closeFormatDialog();
      return;
    }
    if (event.target.closest("[data-format-delete]")) {
      paintDelete();
      dialog.querySelector("[data-format-cancel]")?.focus();
      return;
    }
    if (event.target.closest("[data-format-confirm-delete]")) {
      const targetField = dialog.querySelector("#format-target");
      try {
        const result = deleteFormat(readFormatState(), formatId, {
          targetId: targetField ? targetField.value : null,
          nodes: all(),
        });
        if (result.updates.length) {
          const saved = result.updates.map((patch) => save(patch, { silent: true }));
          if (!saved.every(Boolean) || !flush()) throw new Error("Could not save the reassigned titles.");
        }
        writeFormatState(result.state);
        pruneLibraryForFormat(formatId);
        closeFormatDialog();
        renderFormatsPage(view);
        view.querySelector("[data-format-add]")?.focus();
      } catch (error) {
        const slot = dialog.querySelector(".format-error");
        if (slot) slot.textContent = error.message;
      }
    }
  });

  dialog.addEventListener("submit", (event) => {
    event.preventDefault();
    const nameInput = dialog.querySelector("#format-name");
    const kind = dialog.querySelector('input[name="kind"]:checked');
    const episodic = locked ? existing.episodic : kind?.value === "episodic";
    const input = { name: nameInput?.value ?? "", icon, episodic };
    try {
      let savedId = formatId;
      if (existing) {
        writeFormatState(updateFormat(readFormatState(), formatId, input, { populated: locked }));
      } else {
        const result = addFormat(readFormatState(), input);
        writeFormatState(result.state);
        savedId = result.format.id;
      }
      closeFormatDialog();
      renderFormatsPage(view);
      focusFormatAction(view, "[data-format-edit]", savedId);
    } catch (error) {
      const slot = dialog.querySelector(".format-error");
      if (slot) slot.textContent = error.message;
      nameInput?.focus();
    }
  });

  dialog.addEventListener("close", () => {
    if (formatDialog === dialog) closeFormatDialog();
  });

  paintForm();
  dialog.showModal();
  dialog.querySelector("#format-name")?.focus();
}

export function renderFormatLibrary(view, route) {
  page = view;
  refreshCatalog();
  const id = route.segments[2];
  const format = catalog.formats.find((f) => f.id === id);
  if (!format) {
    renderFormatsPage(view);
    return;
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
          <div class="cinema-head-actions"><button class="btn btn-quiet" type="button" data-open-media data-open-media-group="screen">+ Add</button></div>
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

// A filtered library for a Genres / Languages / World Cinema category: same
// library engine, scoped to titles matching `format.category`, with the
// category palette as `--cat-accent`.
export function renderScopedLibrary(view, { format, backHref, backLabel, palette }) {
  page = view;
  refreshCatalog();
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
