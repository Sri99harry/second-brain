import { all } from "../store.js";
import { TYPE_MARK } from "../parser.js";
import { CINEMA_SORTS, CINEMA_STATUS_DEFAULT, cinemaGroupFor } from "../catalog.js";
import {
  CINEMA_WORLDS,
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
import { projectorPalette, buildProjectorCloud, createProjectorRenderer } from "../projector-renderer.js";
import { projectorSound } from "../audio.js";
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
  return `<a class="shelf-card cinema-card" href="#/node/${esc(node.id)}" data-media-open="${esc(node.id)}">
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
  return `<a class="cinema-row" href="#/node/${esc(node.id)}" data-media-open="${esc(node.id)}">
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
          <a class="media-rail-card" href="#/node/${esc(node.id)}" data-media-open="${esc(node.id)}">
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
      <div class="cinema-head-actions">${addButton()}</div>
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

// ── the projector portal (State A: the dark machine, waiting) ─────────────
// `#/cinema` is no longer a card hub: a canvas projector in an obsidian void
// and eight orbital worlds around it. Clicking the projector ignites it
// (State B): the beam blooms, the reels spin up and the worlds bloom outward
// along filament lines. Escape or a second click folds everything back.

let portal = {
  live: false,
  lit: false,
  onKey: null,
  observer: null,
  renderer: null,
  onMove: null,
  onResize: null,
  anchorRaf: 0,
  onDragMove: null,
  onDragEnd: null,
};

export function cinemaIsLive() {
  return portal.live;
}

export function leaveCinema() {
  if (!portal.live) return;
  if (portal.onKey) window.removeEventListener("keydown", portal.onKey);
  if (portal.onMove) window.removeEventListener("pointermove", portal.onMove);
  if (portal.onResize) window.removeEventListener("resize", portal.onResize);
  if (portal.onDragMove) window.removeEventListener("pointermove", portal.onDragMove);
  if (portal.onDragEnd) {
    window.removeEventListener("pointerup", portal.onDragEnd);
    window.removeEventListener("pointercancel", portal.onDragEnd);
  }
  if (portal.observer) portal.observer.disconnect();
  if (portal.anchorRaf) cancelAnimationFrame(portal.anchorRaf);
  portal.renderer?.destroy();
  portal = {
    live: false,
    lit: false,
    onKey: null,
    observer: null,
    renderer: null,
    onMove: null,
    onResize: null,
    anchorRaf: 0,
    onDragMove: null,
    onDragEnd: null,
  };
}

// One world's counts, measured from the shelf — never typed in.
function portalCount(world, nodes) {
  const live = (kind) => hubCards(nodes, kind).filter((card) => card.count > 0).length;
  if (world.key === "all") return `${nodes.length.toLocaleString("en-US")} ${nodes.length === 1 ? "title" : "titles"}`;
  if (world.key === "actors") return `${live("actor").toLocaleString("en-US")} actors`;
  if (world.key === "directors") return `${live("director").toLocaleString("en-US")} directors`;
  if (world.key === "collections") return `${collectionGroups(nodes).length} collections`;
  if (world.key === "language") return `${live("language")} languages`;
  if (world.key === "genre") return `${live("genre")} genres`;
  if (world.key === "type") return `${live("type")} types`;
  return `${live("status")} shelves`;
}

function portalCardHtml(world, nodes) {
  const side = world.side ?? "left";
  const n = String(world.n ?? 1).padStart(2, "0");
  return `<a class="portal-node" href="${esc(`#/cinema/${world.path}`)}" data-world="${esc(world.key)}" data-side="${esc(side)}" data-n="${n}" style="--i:${(world.n ?? 1) - 1};--row:${world.row ?? 0}">
      <span class="portal-node-badge" aria-hidden="true">${world.icon}</span>
      <span class="portal-node-body">
        <span class="portal-node-name"><span class="portal-node-n">${n} /</span> ${esc(world.label)}</span>
        <span class="portal-node-blurb">${esc(world.blurb)}</span>
        <span class="portal-node-count">${esc(portalCount(world, nodes))}</span>
      </span>
    </a>`;
}

// Filaments are measured, not designed: each badge's projector-facing edge is
// joined to its own point on the machine's silhouette. The points come from the
// renderer's 3D projection, so the lines stay glued to the machine while it
// sways and tilts.
function stagePointFor(stage, renderer, canvasEl, point) {
  const stageBox = stage.getBoundingClientRect();
  const canvasBox = (renderer.canvas ?? canvasEl).getBoundingClientRect();
  return { x: canvasBox.left - stageBox.left + point.x, y: canvasBox.top - stageBox.top + point.y, stageBox };
}

function drawFilaments(stage, svg, renderer, canvasEl) {
  const { stageBox } = stagePointFor(stage, renderer, canvasEl, { x: 0, y: 0 });
  if (!stageBox.width) return;
  const parts = [];
  let i = 0;
  for (const card of stage.querySelectorAll(".portal-node")) {
    const badge = card.querySelector(".portal-node-badge") ?? card;
    const b = badge.getBoundingClientRect();
    const sx = (card.dataset.side === "right" ? b.left : b.right) - stageBox.left;
    const sy = b.top - stageBox.top + b.height / 2;
    const far = stagePointFor(stage, renderer, canvasEl, renderer.anchorPoint(i));
    const cx = sx + (far.x - sx) * 0.58;
    const cy = sy + (far.y - sy) * 0.14;
    parts.push(
      `<path class="portal-filament" style="--i:${i}" data-anchor="${i}" data-sx="${sx.toFixed(1)}" data-sy="${sy.toFixed(1)}" data-cx="${cx.toFixed(1)}" data-cy="${cy.toFixed(1)}" d="M${sx.toFixed(1)} ${sy.toFixed(1)} Q${cx.toFixed(1)} ${cy.toFixed(1)} ${far.x.toFixed(1)} ${far.y.toFixed(1)}" />`,
    );
    i += 1;
  }
  svg.setAttribute("viewBox", `0 0 ${Math.round(stageBox.width)} ${Math.round(stageBox.height)}`);
  svg.innerHTML = parts.join("");
  for (const path of svg.querySelectorAll("path")) {
    path.style.setProperty("--len", `${path.getTotalLength()}`);
    path.classList.add("is-drawn");
  }
}

// Cheap per-frame pass: keeps each filament's far end on its own anchor as the
// machine breathes, sways and answers the pointer, without rebuilding the paths.
function followAnchors(stage, svg, renderer, canvasEl) {
  if (!portal.live || !portal.lit) {
    portal.anchorRaf = 0;
    return;
  }
  const stageBox = stage.getBoundingClientRect();
  const canvasBox = (renderer.canvas ?? canvasEl).getBoundingClientRect();
  const ox = canvasBox.left - stageBox.left;
  const oy = canvasBox.top - stageBox.top;
  for (const path of svg.querySelectorAll("path")) {
    const anchor = renderer.anchorPoint(Number(path.dataset.anchor) || 0);
    path.setAttribute("d", `M${path.dataset.sx} ${path.dataset.sy} Q${path.dataset.cx} ${path.dataset.cy} ${(ox + anchor.x).toFixed(1)} ${(oy + anchor.y).toFixed(1)}`);
  }
  portal.anchorRaf = requestAnimationFrame(() => followAnchors(stage, svg, renderer, canvasEl));
}

// The canvas spans the whole stage so the beam can reach past the cards; the
// machine itself is framed inside the hero's box, which stays the hit target.
function fitRenderer(renderer, canvasEl, heroEl) {
  const box = canvasEl.getBoundingClientRect();
  const w = Math.max(1, box.width);
  const h = Math.max(1, box.height);
  let frame = null;
  const hero = heroEl?.getBoundingClientRect();
  if (hero && hero.width > 1 && hero.height > 1) {
    frame = { x: hero.left - box.left, y: hero.top - box.top, w: hero.width, h: hero.height };
  }
  renderer.resize(w, h, frame);
}

function renderPortal(view) {
  const nodes = all().filter((node) => node.type === "movie" || node.type === "series");
  // One machine, one markup copy: the stage holds the only canvas, `.portal-hero`
  // is the transparent drag/click target over it, and the ring holds the only
  // eight cards. On desktop the ring's cards are placed into the stage grid by
  // `data-side`/`--row`, so the machine sits between them; on mobile they stack
  // beneath it.
  view.innerHTML = `
    <div class="portal-stage">
      <canvas class="projector-canvas" aria-hidden="true"></canvas>
      <div class="portal-center">
        <div class="portal-hero" role="button" tabindex="0" aria-pressed="false" aria-label="A 35mm film projector with ${esc(titleCount(nodes.length))} on its reels. Activate to enter the Cinema World. Drag to turn the machine.">
          <span class="portal-grip" aria-hidden="true">Drag to turn</span>
        </div>
        <p class="portal-hint" id="portal-hint">
          <span id="portal-hint-text">Click the projector to enter the Cinema World <span class="portal-bullet" aria-hidden="true">•</span> ${esc(titleCount(nodes.length))}</span>
          <span class="portal-caret" aria-hidden="true"></span>
        </p>
      </div>
      <svg class="portal-filaments" aria-hidden="true" focusable="false"></svg>
      <nav class="portal-ring" id="portal-ring" aria-label="Cinema worlds" aria-hidden="true" hidden>
        ${CINEMA_WORLDS.map((world) => portalCardHtml(world, nodes)).join("")}
      </nav>
    </div>`;

  const stage = view.querySelector(".portal-stage");
  const heroEl = view.querySelector(".portal-hero");
  const ring = view.querySelector("#portal-ring");
  const hintText = view.querySelector("#portal-hint-text");
  const filaments = view.querySelector(".portal-filaments");
  const canvasEl = view.querySelector(".projector-canvas");
  const idleHint = `Click the projector to enter the Cinema World <span class="portal-bullet" aria-hidden="true">•</span> ${esc(titleCount(nodes.length))}`;
  const litHint = `Second click returns to State A <span class="portal-bullet" aria-hidden="true">•</span> Press Escape to return`;
  portal = {
    live: true,
    lit: false,
    onKey: null,
    observer: null,
    renderer: null,
    onMove: null,
    onResize: null,
    anchorRaf: 0,
    onDragMove: null,
    onDragEnd: null,
  };

  const renderer = createProjectorRenderer(canvasEl, {
    palette: projectorPalette(),
    cloud: buildProjectorCloud(),
  });
  portal.renderer = renderer;
  canvasEl.__cinemaRenderer = renderer;
  fitRenderer(renderer, canvasEl, heroEl);
  renderer.start();

  // The stage changes height in both directions — the eight cards arrive on
  // ignite and leave on Escape — and the canvas spans it, so every change has
  // to re-fit the machine or the picture is stretched.
  portal.observer = new ResizeObserver(() => {
    fitRenderer(renderer, canvasEl, heroEl);
    if (portal.lit) requestAnimationFrame(redraw);
  });
  portal.observer.observe(stage);


  const redraw = () => {
    if (!portal.lit) return;
    drawFilaments(stage, filaments, renderer, canvasEl);
  };

  const setLit = (lit) => {
    portal.lit = lit;
    renderer.setLit(lit);
    if (!lit) renderer.burst();
    heroEl.classList.toggle("is-lit", lit);
    heroEl.setAttribute("aria-pressed", lit ? "true" : "false");
    hintText.innerHTML = lit ? litHint : idleHint;
    ring.setAttribute("aria-hidden", lit ? "false" : "true");
    if (lit) {
      // Reveal first, then flood the state in on the next frame: the cards'
      // opacity/translate transitions only run from a painted starting style.
      ring.hidden = false;
      requestAnimationFrame(() => {
        stage.classList.add("is-lit");
        requestAnimationFrame(redraw);
        if (!portal.anchorRaf) portal.anchorRaf = requestAnimationFrame(() => followAnchors(stage, filaments, renderer, canvasEl));
      });
    } else {
      // Filaments belong to State B only: leaving the paths behind drew stray
      // lines across the whole stage after Escape.
      if (portal.anchorRaf) cancelAnimationFrame(portal.anchorRaf);
      portal.anchorRaf = 0;
      filaments.innerHTML = "";
      stage.classList.remove("is-lit");
      ring.hidden = true;
    }
  };

  // Pointer tilt: the machine answers the hand, and the filaments follow it
  // through the renderer's own projection. Aim is measured inside the hero so
  // the resting pose sits under the pointer wherever the hero lands in the grid.
  portal.onMove = (event) => {
    const box = heroEl.getBoundingClientRect();
    if (!box.width) return;
    const nx = ((event.clientX - box.left) / box.width) * 2 - 1;
    const ny = ((event.clientY - box.top) / box.height) * 2 - 1;
    renderer.aim(Math.max(-1.4, Math.min(1.4, nx)), Math.max(-1.4, Math.min(1.4, ny)));
  };
  portal.onResize = () => fitRenderer(renderer, canvasEl, heroEl);
  stage.addEventListener("pointermove", portal.onMove);
  window.addEventListener("resize", portal.onResize);

  // Drag to orbit: the drag starts on the hero, move and release are tracked on
  // the window so the machine keeps following a quick flick, and the click that
  // follows a real drag is swallowed so it does not toggle the state.
  let dragging = false;
  let dragFrom = null;
  let dragTravel = 0;
  let suppressClick = false;

  portal.onDragMove = (event) => {
    if (!dragging || !dragFrom) return;
    const dx = event.clientX - dragFrom.x;
    const dy = event.clientY - dragFrom.y;
    dragTravel += Math.abs(dx) + Math.abs(dy);
    dragFrom = { x: event.clientX, y: event.clientY };
    renderer.drag(dx, dy);
  };
  portal.onDragEnd = () => {
    if (!dragging) return;
    dragging = false;
    dragFrom = null;
    suppressClick = dragTravel > 6;
    heroEl.classList.remove("is-dragging");
    window.removeEventListener("pointermove", portal.onDragMove);
    window.removeEventListener("pointerup", portal.onDragEnd);
    window.removeEventListener("pointercancel", portal.onDragEnd);
  };
  heroEl.addEventListener("pointerdown", (event) => {
    if (event.button !== undefined && event.button !== 0) return;
    if (portal.lit) return;
    dragging = true;
    dragTravel = 0;
    suppressClick = false;
    dragFrom = { x: event.clientX, y: event.clientY };
    heroEl.classList.add("is-dragging");
    window.addEventListener("pointermove", portal.onDragMove);
    window.addEventListener("pointerup", portal.onDragEnd);
    window.addEventListener("pointercancel", portal.onDragEnd);
  });

  heroEl.addEventListener("click", () => {
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    const lit = !portal.lit;
    setLit(lit);
    if (lit) projectorSound();
  });
  heroEl.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      heroEl.click();
    }
  });

  portal.onKey = (event) => {
    if (event.key === "Escape" && portal.lit) {
      setLit(false);
      heroEl.focus();
    }
  };
  window.addEventListener("keydown", portal.onKey);
}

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
    draw();
  });
  draw();
}

export function renderCinema(view, route) {
  const segments = route.segments ?? [];
  if (segments.length <= 1) {
    renderPortal(view);
    return;
  }
  const head = segments[1];
  if (head === "all") {
    renderAllTitles(view, route);
    return;
  }
  if (DIRECTORY_KINDS[head] && segments.length === 2) {
    renderDirectory(view, route);
    return;
  }
  if (segments.length > 2) renderSubPage(view, route);
  else renderHub(view, route);
}
