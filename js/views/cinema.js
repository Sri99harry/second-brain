import { cinemaRecords as all } from "../cinema/metadata.js";
import { TYPE_MARK } from "../parser.js";
import { CINEMA_SORTS, CINEMA_STATUS_DEFAULT, cinemaGroupFor } from "../catalog.js";
import { renderCinemaTitlePage } from "./cinema-title-page.js";
import { renderCinemaPeoplePage } from "./cinema-people-page.js";
import { renderCinemaRatingPage } from "./cinema-rating-page.js";
import { renderCinemaBestOfPage } from "./cinema-best-of-page.js";
import { renderCinemaArtPage } from "./cinema-art-page.js";
import { renderCinemaAnalyticsPage } from "./cinema-analytics-page.js";
import { renderCinemaJournalPage } from "./cinema-journal-page.js";
import { renderCinemaUpcomingPage } from "./cinema-upcoming-page.js";
import { renderCinemaRecordPage } from "./cinema-relationships-page.js";
import { renderCinemaAchievementsPage } from "./cinema-achievements-page.js";
import { mountPersonalCharacters } from "./cinema-characters-page.js";
import {
  collectionGroups,
  contentTypeOf,
  countLabel,
  formatTabs,
  hubCardArt,
  hubCards,
  hubRails,
  hubSearch,
  hubSections,
  readSubState,
  subHref,
  subPage,
  subTitles,
} from "../cinema-lib.js";
import { emptyState } from "../rows.js";
import { mountCinemaEntrance } from "../cinema-entrance.js";
import { markCinemaTitleVisit, renderFormatLibrary, renderFormatsPage, renderScopedLibrary } from "./cinema-library.js";
import { mountCinemaCollection, themeCinemaLanding } from "../cinema/landing.js";
import { cinemaFormatScope, wrapFormatPage } from "../cinema/format-scope.js";
import {
  CATEGORY_PALETTES,
  categoryHref,
  categorySections,
  findCategoryCard,
  libraryDescriptor,
} from "../cinema-categories.js";

// The three directory categories that open filtered title libraries. Segments:
// /genres/<slug> or /languages|world-cinema/<scope>/<slug>.
const CATEGORY_KINDS = {
  genres: "genres",
  languages: "languages",
  "world-cinema": "world-cinema",
  "characters-world": "characters-world",
  adaptations: "adaptations",
};
const CATEGORY_TITLES = {
  genres: "Genres",
  languages: "Languages",
  "world-cinema": "World Cinema",
  "characters-world": "Characters' World",
  adaptations: "Adaptations",
};

function renderCategoryPage(view, route, formatScope = null) {
  const kind = CATEGORY_KINDS[route.segments[1]];
  const palette = CATEGORY_PALETTES[kind];
  const sections = categorySections(formatScope?.titles ?? all(), kind);
  const profileId = (formatScope && route.segments[2] === "profile" ? route.segments[3] : null) || route.query?.get?.("profile");
  const back = formatScope ? formatScope.href(profileId ? kind : "") : "#/cinema";
  const variant = kind === "adaptations" ? "index" : kind === "characters-world" ? "library" : "posters";
  const icons = { genres: "Comedy", languages: "Book", "world-cinema": "Globe", "characters-world": "Star", adaptations: "Layers" };
  view.innerHTML = `<div class="cinema-category-page" data-category="${esc(kind)}" style="--cat-accent:${esc(
    formatScope ? "var(--format-accent)" : palette.color,
  )}">
    <header class="cinema-head">
      <a class="cinema-back" href="${back}"><span aria-hidden="true">&larr;</span> ${esc(formatScope ? profileId ? CATEGORY_TITLES[kind] : formatScope.name : "Cinema")}</a>
      <div class="section-head"><h2>${esc(CATEGORY_TITLES[kind])}</h2></div>
      ${kind === "characters-world" && !profileId
        ? '<button type="button" class="btn" data-personal-characters>Personal characters</button>' : ""}
    </header>
    ${(formatScope && profileId ? [] : sections)
      .map(
        (section) => `<section class="cat-section" data-category-section="${esc(section.key)}">
          <div class="section-head"><h3>${esc(section.label)}</h3><span class="count">${section.cards.length}</span></div>
          <p class="cat-note">${esc(section.note)}</p>
          ${
            section.cards.length
              ? `<div id="cinema-${kind}-${esc(section.key)}"></div>`
              : `<p class="cat-empty">No stored titles carry this metadata yet — nothing is inferred.</p>`
          }
        </section>`,
      )
      .join("")}
    ${
      kind === "characters-world"
        ? `<section class="cat-section" id="personal-characters" data-category-section="personal">
            <div class="section-head"><h3>Personal characters</h3><span class="count">Account-local</span></div>
            <p class="cat-note">Group portrayals across titles into one character profile. Favorites, notes, arcs and links sync when Cinema cloud sync is enabled.</p>
            <div id="personal-characters-host"></div>
          </section>`
        : ""
    }
  </div>`;
  if (!profileId) themeCinemaLanding(view, kind, formatScope ? { palette: formatScope.landingPalette } : undefined);
  for (const section of sections) {
    const host = view.querySelector(`#cinema-${kind}-${section.key}`);
    if (!host) continue;
    mountCinemaCollection(host, {
      label: section.label, icon: icons[kind], items: section.cards, variant,
      searchable: variant === "library" || section.cards.length > 12,
      defaultSort: "Most titles",
      describe: card => ({
        name: card.name, count: titleCount(card.count), missing: card.missing, artwork: card.artwork,
        href: formatScope?.categoryHref(categoryHref(kind, section.key, card.slug)) ?? categoryHref(kind, section.key, card.slug),
        key: `${section.key}:${card.slug}`,
      }),
    });
  }
  if (kind === "characters-world") {
    const host = view.querySelector("#personal-characters-host");
    const world = mountPersonalCharacters(host, { directory: !profileId, formatScope });
    if (profileId) world.openProfile?.(profileId);
    view.querySelector("[data-personal-characters]")?.addEventListener("click", () => {
      const control = host.querySelector("button");
      control.focus({ preventScroll: true });
      control.scrollIntoView({ block: "center" });
    });
  }
}

function renderCategoryLibrary(view, route, formatScope = null) {
  const kind = CATEGORY_KINDS[route.segments[1]];
  const segments = route.segments;
  const scoped = kind === "world-cinema" || kind === "adaptations";
  const scope = scoped ? segments[2] : null;
  const slug = scoped ? segments[3] : segments[segments.length - 1];
  const found = findCategoryCard(formatScope?.titles ?? all(), kind, scope, slug);
  if (!found) {
    renderCategoryPage(view, route, formatScope);
    if (formatScope) wrapFormatPage(view, formatScope, kind);
    return;
  }
  renderScopedLibrary(view, {
    format: libraryDescriptor(kind, scope, found.card),
    backHref: formatScope?.href(kind) ?? `#/cinema/${kind}`,
    backLabel: CATEGORY_TITLES[kind],
    palette: CATEGORY_PALETTES[kind],
    formatScope,
  });
}
import { esc, go, hueOf, posterPair, watchPosters } from "../util.js";

watchPosters();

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

// Every cover is a poster with a blurred preview underneath it, or — when the
// title has no artwork — a genre-tinted plate carrying its initial. The type
// badge sits on top of both.
function artOf(node, className) {
  const meta = node.meta ?? {};
  const art = meta.poster || "";
  const genre = [meta.genres ?? []].flat().filter(Boolean)[0] || node.type;
  const tint = hueOf(genre);
  const badge = typeBadge(node);
  if (art) {
    const { full, small } = posterPair(art);
    const veil =
      small && small !== full
        ? `<span class="blur-veil" style="background-image:url('${esc(small)}')" aria-hidden="true"></span>`
        : "";
    return `<span class="${className} is-poster blur-up" style="--tint:${tint}">${veil}<img src="${esc(
      full,
    )}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" />${badge}</span>`;
  }
  const letter = String(node.title ?? "?").trim().charAt(0).toUpperCase() || "?";
  return `<span class="${className} is-blank is-poster" style="--tint:${tint}" data-type="${esc(
    node.type,
  )}"><span class="cover-monogram" aria-hidden="true">${esc(letter)}</span>${badge}</span>`;
}

function card(node) {
  const meta = node.meta ?? {};
  const genres = [meta.genres ?? []].flat().filter(Boolean).slice(0, 2);
  const directors = [meta.directors ?? []].flat().filter(Boolean);
  const rating = ratingOf(node);
  const sub = [meta.year, genres[0]].filter(Boolean).join(" · ");
  const credit = directors.length ? `Dir. ${directors[0]}` : "";
  return `<a class="shelf-card cinema-card" href="#/cinema/title/${encodeURIComponent(node.id)}">
      ${artOf(node, "shelf-art")}
      <span class="shelf-body">
        <span class="shelf-title">${esc(node.title)}</span>
        <span class="shelf-sub">${esc(sub)}</span>
        ${credit ? `<span class="shelf-credit">${esc(credit)}</span>` : ""}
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
  return `<a class="cinema-row" href="#/cinema/title/${encodeURIComponent(node.id)}">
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
function upcomingLink() {
  return `<a class="btn btn-quiet" href="#/cinema/upcoming">Upcoming</a>`;
}

function hubCardHtml(section, entry) {
  const art = entry.art ?? [];
  const artHtml = art.length
    ? `<span class="hub-art${art.length > 1 ? " is-collage" : " is-single"}" aria-hidden="true">${art
        .map(
          (src) =>
            `<img src="${esc(src)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" />`,
        )
        .join("")}</span>`
    : `<span class="hub-art is-blank" aria-hidden="true"></span>`;
  return `<a class="hub-card" href="${esc(subHref(section.key, entry.slug))}" data-axis="${esc(
    section.key,
  )}" data-layout="${esc(section.layout ?? "compact")}">
      ${artHtml}
      <span class="hub-shade" aria-hidden="true"></span>
      <span class="hub-body">
        <span class="hub-name">${esc(entry.name)}</span>
        <span class="hub-count">${titleCount(entry.count)}</span>
      </span>
    </a>`;
}

function hubSectionHtml(section) {
  const more = section.expandable || section.expanded
    ? `<button class="hub-more" type="button" data-hub-more="${esc(section.key)}" aria-expanded="${section.expanded}">${
        section.expanded ? "Show less" : `Show all (${section.total})`
      }</button>`
    : "";
  return `<section class="hub-section" aria-labelledby="hub-${esc(section.key)}" data-axis="${esc(section.key)}">
      <div class="hub-head">
        <h3 id="hub-${esc(section.key)}">${esc(section.label)}</h3>
        <span class="count">${section.total}</span>
        ${more}
      </div>
      <div class="hub-grid" data-layout="${esc(section.layout ?? "compact")}">${section.cards
        .map((entry) => hubCardHtml(section, entry))
        .join("")}</div>
    </section>`;
}

function hubCardsHtml(nodes, expanded) {
  if (!nodes.length) {
    return emptyHtml({
      title: "No films or series yet",
      body: "Your shelf is empty. Add one title, or run the Notion import in Settings to bring your library across.",
    });
  }

  return hubSections(nodes, { expanded })
    .filter((section) => section.cards.length)
    .map(hubSectionHtml)
    .join("");
}

// The hub's own controls: a format strip that says how much of each thing the
// shelf holds, and two dropdowns for the axes with too many values to tab.
function hubFilterHtml(nodes) {
  const tabs = formatTabs(nodes).filter((tab) => tab.count > 0);
  const options = (kind, cards) =>
    cards
      .map(
        (card) =>
          `<option value="${esc(subHref(kind, card.slug))}">${esc(card.name)} (${card.count})</option>`,
      )
      .join("");
  const genres = hubCards(nodes, "genre").filter((card) => card.count > 0);
  const statuses = hubCards(nodes, "status").filter((card) => card.slug !== "all");
  if (!tabs.length) return "";
  return `<div class="hub-filters">
      <nav class="hub-tabs" aria-label="Formats">
        ${tabs
          .map(
            (tab) => `<a class="format-tab" href="${esc(subHref("type", tab.slug))}">${esc(
              tab.label,
            )}<span class="format-n">${tab.count}</span></a>`,
          )
          .join("")}
      </nav>
      <div class="hub-selects">
        <label class="hub-select"><span>Genre</span>
          <select data-hub-jump="genre"><option value="">All genres</option>${options(
            "genre",
            genres,
          )}</select>
        </label>
        <label class="hub-select"><span>Status</span>
          <select data-hub-jump="status"><option value="">Any status</option>${options(
            "status",
            statuses,
          )}</select>
        </label>
      </div>
    </div>`;
}

function railHtml(rail) {
  return `<section class="media-rail" aria-labelledby="rail-${rail.key}">
      <div class="media-rail-head">
        <h3 id="rail-${rail.key}">${esc(rail.label)}</h3>
        <a class="rail-more" href="${esc(rail.href)}">See all <span aria-hidden="true">→</span></a>
      </div>
      <ul class="media-rail-track">
        ${rail.items
          .map(
            (node) => `<li class="media-rail-item">
          <a class="media-rail-card" href="#/cinema/title/${encodeURIComponent(node.id)}">
            ${artOf(node, "rail-poster")}
            <span class="rail-title">${esc(node.title)}</span>
            <span class="rail-sub">${esc(
              [(node.meta?.year ?? ""), contentTypeOf(node)].filter(Boolean).join(" · "),
            )}</span>
          </a>
        </li>`,
          )
          .join("")}
      </ul>
    </section>`;
}

function renderHub(view, route) {
  const nodes = all().filter((node) => node.type === "movie" || node.type === "series");
  const state = readSubState(route.query);
  const expanded = {};

  view.innerHTML = `
    <header class="cinema-head">
      <div class="section-head">
        <h2>Cinema</h2>
        <span class="count" id="cinema-count">${titleCount(nodes.length)}</span>
      </div>
      <div class="cinema-head-actions">${upcomingLink()}${addButton()}</div>
    </header>
    ${hubFilterHtml(nodes)}
    ${hubRails(nodes).map(railHtml).join("")}
    ${searchField(state, "Search every film and series", "Search films and series")}
    <div id="cinema-body"></div>`;

  const body = view.querySelector("#cinema-body");
  const input = view.querySelector("#cinema-q");

  view.querySelectorAll("[data-hub-jump]").forEach((select) => {
    select.addEventListener("change", () => {
      if (select.value) go(select.value);
    });
  });

  const draw = () => {
    const shown = state.q ? hubSearch(nodes, state.q) : [];
    if (!state.q) {
      body.innerHTML = hubCardsHtml(nodes, expanded);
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

  body.addEventListener("click", (event) => {
    const button = event.target.closest?.("[data-hub-more]");
    if (!button) return;
    const key = button.dataset.hubMore;
    expanded[key] = !expanded[key];
    body.innerHTML = hubCardsHtml(nodes, expanded);
    body.querySelector(`[data-hub-more="${key}"]`)?.focus();
  });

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

// The live entrance controller, or null when another route is showing.
let portal = null;

export function cinemaIsLive() {
  return Boolean(portal);
}

export function leaveCinema() {
  portal?.stop();
  portal = null;
}

export function resetCinemaEntrance() {
  lastLibrary = null;
}

function renderPortal(view) {
  portal = mountCinemaEntrance(view);
}

// Actors'/Directors'/Writers' World render over the supplied people component;
// everything else keeps its existing directory page.
const PEOPLE_HEADS = new Set(["people", "actors", "directors", "writers"]);

// ── directory pages: one world's index of cards ───────────────────────────
const DIRECTORY_KINDS = {
  actors: { kind: "actor", label: "Actors" },
  directors: { kind: "director", label: "Directors" },
  collections: { kind: "collection", label: "Collections" },
  types: { kind: "type", label: "Types" },
  genres: { kind: "genre", label: "Genres" },
  languages: { kind: "language", label: "Languages" },
  status: { kind: "status", label: "Status" },
};

function directoryCardHtml(world, entry) {
  const nodes = all().filter((node) => node.type === "movie" || node.type === "series");
  const art = hubCardArt(nodes, world.kind, entry);
  const artHtml = art.length
    ? `<span class="hub-art is-collage" aria-hidden="true">${art
        .map((src) => `<img src="${esc(src)}" alt="" loading="lazy" decoding="async">`)
        .join("")}</span>`
    : `<span class="hub-art is-blank" aria-hidden="true"></span>`;
  return `<a class="hub-card" href="${esc(subHref(world.kind, entry.slug))}">
      ${artHtml}
      <span class="hub-shade" aria-hidden="true"></span>
      <span class="hub-body">
        <span class="hub-name">${esc(entry.name)}</span>
        <span class="hub-count">${titleCount(entry.count)}</span>
      </span>
    </a>`;
}

function renderDirectory(view, route) {
  const nodes = all().filter((node) => node.type === "movie" || node.type === "series");
  const world = DIRECTORY_KINDS[route.segments[1]];
  const state = readSubState(route.query);
  if (!world) {
    renderHub(view, route);
    return;
  }
  let cards = hubCards(nodes, world.kind).filter((card) => card.count > 0 || world.kind === "status");
  if (state.q) {
    const q = state.q.toLowerCase();
    cards = cards.filter((entry) => entry.name.toLowerCase().includes(q));
  }
  view.innerHTML = `
    <header class="cinema-head">
      <a class="cinema-back" href="#/cinema"><span aria-hidden="true">←</span> Cinema</a>
      <div class="section-head"><h2>${esc(world.label)}</h2><span class="count">${cards.length}</span></div>
      <div class="cinema-head-actions">${addButton()}</div>
    </header>
    ${searchField(state, `Search ${world.label.toLowerCase()}`, `Search ${world.label}`)}
    <div class="hub-grid" data-layout="compact" id="directory-grid">
      ${cards.map((entry) => directoryCardHtml(world, entry)).join("")}
    </div>`;
  const input = view.querySelector("#cinema-q");
  input.addEventListener("input", () => {
    state.q = input.value.trim();
    const url = state.q ? `#/cinema/${route.segments[1]}?q=${encodeURIComponent(state.q)}` : `#/cinema/${route.segments[1]}`;
    history.replaceState(null, "", url);
    const q = state.q.toLowerCase();
    const grid = view.querySelector("#directory-grid");
    const shown = cards.filter((entry) => entry.name.toLowerCase().includes(q));
    grid.innerHTML = shown.map((entry) => directoryCardHtml(world, entry)).join("");
  });
}

function renderAllTitles(view, route) {
  const nodes = all().filter((node) => node.type === "movie" || node.type === "series");
  const state = readSubState(route.query);
  view.innerHTML = `
    <header class="cinema-head">
      <a class="cinema-back" href="#/cinema"><span aria-hidden="true">←</span> Cinema</a>
      <div class="section-head"><h2>All Titles</h2><span class="count" id="cinema-count">${titleCount(nodes.length)}</span></div>
      <div class="cinema-head-actions">${addButton()}</div>
    </header>
    ${hubFilterHtml(nodes)}
    ${searchField(state, "Search every film and series", "Search films and series")}
    <div id="cinema-body"></div>`;
  const body = view.querySelector("#cinema-body");
  const input = view.querySelector("#cinema-q");
  const draw = () => {
    const shown = state.q ? hubSearch(nodes, state.q) : nodes;
    body.innerHTML = shown.length
      ? resultsHtml(shown, state)
      : emptyHtml({
          title: "Nothing matches that search",
          body: `No film or series matches “${state.q}”. Try a director, a language or a year.`,
        });
  };
  input.addEventListener("input", () => {
    state.q = input.value.trim();
    history.replaceState(null, "", state.q ? `#/cinema/all?q=${encodeURIComponent(state.q)}` : "#/cinema/all");
    lastLibrary = location.hash;
    draw();
  });
  draw();
}

// Keep the library context through rating edits, related titles and browser
// history. A direct title link always has a safe destination in All Titles.
let lastLibrary = null;
export function renderCinema(view, route) {
  const activeNav = () => view.querySelector(".format-library-nav > [aria-current='page'], .format-library-nav > details > [data-active]");
  const previousChoice = activeNav();
  const previousNav = previousChoice?.closest("[data-cinema-format-nav]").dataset.cinemaFormatNav;
  const previousBounds = previousChoice?.getBoundingClientRect();
  const [, section, id, action] = route.segments ?? [];
  if (!section) lastLibrary = null;
  if (section === "title" && id && !action) {
    if (portal) leaveCinema();
    markCinemaTitleVisit();
    const previous = history.state?.cinemaLibrary;
    const target = previous?.startsWith?.("#/cinema/") ? previous : lastLibrary || "#/cinema/all";
    if (previous !== target) history.replaceState({ ...history.state, cinemaLibrary: target }, "");
    lastLibrary = target;
    const fromFormat = target.match(/^#\/cinema\/formats\/([^/?]+)/);
    const scope = fromFormat ? cinemaFormatScope(fromFormat[1]) : null;
    renderCinemaTitlePage(view, id, scope?.hasTitle(id) ? scope : null, { metadata: route.query?.get("metadata") === "1" });
    view.querySelector(".cd-hero")?.classList.add("cinema-detail-enter");
    const nav = document.createElement("nav");
    nav.className = "cinema-head";
    nav.setAttribute("aria-label", "Title navigation");
    const back = document.createElement("a");
    back.className = "cinema-back";
    back.href = target;
    back.textContent = target === "#/cinema/all" ? "← All titles" : "← Back to library";
    const cinema = document.createElement("a");
    cinema.className = "cinema-back";
    cinema.href = "#/cinema";
    cinema.textContent = "Cinema";
    nav.append(back, cinema);
    view.prepend(nav);
    return;
  }
  if (section && !["title", "journal", "art", "record"].includes(section)) {
    lastLibrary = location.hash;
  }
  renderCinemaRoute(view, route);
  const choice = activeNav();
  if (choice && previousBounds && previousNav === choice.closest("[data-cinema-format-nav]").dataset.cinemaFormatNav &&
      previousChoice.textContent.trim() !== choice.textContent.trim()) {
    const bounds = choice.getBoundingClientRect();
    const shift = previousBounds.left + previousBounds.width / 2 - bounds.left - bounds.width / 2;
    choice.style.setProperty("--cinema-nav-shift", `${Math.max(-28, Math.min(28, shift))}px`);
    choice.dataset.navEnter = "";
  }
  if (section === "journal" || section === "art") {
    const title = route.query?.get("title");
    if (title || section === "journal") {
      const back = document.createElement("a");
      back.className = "cinema-back";
      back.href = title ? "#/cinema/title/" + encodeURIComponent(title) : "#/cinema";
      back.textContent = title ? "← Back to title" : "← Cinema";
      view.prepend(back);
    }
  }
}

function renderFormatCategory(view, route, scope) {
  const [, head, child] = route.segments;
  if (CATEGORY_KINDS[head]) {
    if (child && !(head === "characters-world" && child === "profile")) {
      return renderCategoryLibrary(view, route, scope);
    }
    renderCategoryPage(view, route, scope);
  } else if (PEOPLE_HEADS.has(head)) {
    renderCinemaPeoplePage(view, route, scope);
  } else if (head === "best-of-cinema") {
    renderCinemaBestOfPage(view, scope);
    themeCinemaLanding(view, head, { tools: true, palette: scope.landingPalette });
  } else if (head === "art") {
    renderCinemaArtPage(view, route.query, scope);
    if (!route.query.get("reference") && !route.query.get("title"))
      themeCinemaLanding(view, "the-art-of-cinema", { tools: true, palette: scope.landingPalette });
  } else if (head === "analytics") {
    renderCinemaAnalyticsPage(view, scope);
    themeCinemaLanding(view, head, { tools: true, palette: scope.landingPalette });
  } else if (head === "achievements") {
    renderCinemaAchievementsPage(view, route, scope);
  } else if (head === "journal") {
    renderCinemaJournalPage(view, route.query, scope);
  } else {
    return renderFormatLibrary(view, { segments: ["cinema", "formats", scope.id] }, scope);
  }
  wrapFormatPage(view, scope, head);
}

function renderCinemaRoute(view, route) {
  const segments = route.segments ?? [];
  if (segments.length <= 1) {
    renderPortal(view);
    return;
  }
  const head = segments[1];
  if (head === "formats") {
    if (portal) leaveCinema();
    const scope = cinemaFormatScope(segments[2]);
    if (scope && segments[3] && segments[3] !== "my-library") {
      renderFormatCategory(view, { ...route, segments: ["cinema", ...segments.slice(3)] }, scope);
    } else if (segments[2]) renderFormatLibrary(view, route, scope);
    else renderFormatsPage(view);
    return;
  }
  if (CATEGORY_KINDS[head]) {
    if (portal) leaveCinema();
    if (segments.length > 2) renderCategoryLibrary(view, route);
    else renderCategoryPage(view, route);
    return;
  }
  if (portal) leaveCinema();
  if (head === "all") {
    renderAllTitles(view, route);
    return;
  }
  // Luna's title detail page (read-only over the node store).
  if (head === "title" && segments[2]) {
    if (segments[3] === "rate") {
      const options = { viewingId: route.query?.get("viewing") };
      if (segments[4] === "season" && segments[5] != null) {
        options.scope = "season";
        options.seasonNumber = Number(segments[5]);
      } else if (segments[4] === "episode" && segments[5] != null && segments[6] != null) {
        options.scope = "episode";
        options.seasonNumber = Number(segments[5]);
        options.episodeNumber = Number(segments[6]);
      }
      renderCinemaRatingPage(view, segments[2], options);
      return;
    }
    renderCinemaTitlePage(view, segments[2], null, { metadata: route.query?.get("metadata") === "1" });
    return;
  }
  // Antigravity's Best of Cinema category view.
  if (head === "best-of-cinema" && segments.length === 2) {
    renderCinemaBestOfPage(view);
    themeCinemaLanding(view, head, { tools: true });
    return;
  }
  // The Art of Cinema reference library.
  if (head === "art" && segments.length === 2) {
    renderCinemaArtPage(view, route.query);
    if (!route.query?.get?.("reference") && !route.query?.get?.("title"))
      themeCinemaLanding(view, "the-art-of-cinema", { tools: true });
    return;
  }
  // Cinema Analytics dashboard.
  if (head === "analytics" && segments.length === 2) {
    renderCinemaAnalyticsPage(view);
    themeCinemaLanding(view, head, { tools: true });
    return;
  }
  // Personal Cinema Journal.
  if (head === "journal" && segments.length === 2) {
    renderCinemaJournalPage(view, route.query);
    return;
  }
  // Upcoming Releases tracker (mounted inside Cinema, no new entrance category).
  if (head === "upcoming" && segments.length === 2) {
    renderCinemaUpcomingPage(view);
    return;
  }
  // Cross-module record anchor for relationship navigation (Literature, Music,
  // Notes, Projects). Existing node pages keep their own routes and backlinks.
  if (head === "record" && segments.length === 3) {
    renderCinemaRecordPage(view, decodeURIComponent(segments[2]));
    return;
  }
  // Artist contributions and personal artist info (Stage 7).
  if (head === "achievements" && segments.length === 2) {
    renderCinemaAchievementsPage(view, route);
    return;
  }
  // Actors'/Directors'/Writers' World over the supplied people component.
  if (PEOPLE_HEADS.has(head)) {
    renderCinemaPeoplePage(view, route);
    return;
  }
  if (DIRECTORY_KINDS[head] && segments.length === 2) {
    renderDirectory(view, route);
    return;
  }
  if (segments.length > 2) renderSubPage(view, route);
  else renderHub(view, route);
}
