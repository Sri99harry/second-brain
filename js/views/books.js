import { all, findByTitle } from "../store.js";
import { TYPE_MARK } from "../parser.js";
import { BOOK_SORTS, BOOK_STATUS_DEFAULT, bookGroupFor } from "../catalog.js";
import {
  booksOnShelf,
  bookWorlds,
  countLabel,
  isBookAxis,
  matchesBookCategory,
  readSubState,
  subBooks,
  subHref,
  subPage,
} from "../books-lib.js";
import { emptyState } from "../rows.js";
import { bookPalette, createBookRenderer } from "../book-renderer.js";
import { mountPortal } from "../portal-stage.js";
import { esc, hueOf, posterPair, watchPosters } from "../util.js";

watchPosters();

// `#/books` is the Book portal: one open hardcover, eight worlds around it, in
// the same two states as Cinema. `#/books/<axis>/<slug>` is still one category
// with its own search, sort and grid/list.

const ADD_LABEL = "+ Add a book";
const ADD_ATTR = `data-open-capture data-capture-type="book"`;

const bookCount = (count) => `${count} ${count === 1 ? "book" : "books"}`;

const statusOf = (node) => node.meta?.status || BOOK_STATUS_DEFAULT;

function statusChip(node) {
  const status = statusOf(node);
  const group = bookGroupFor(status);
  return `<span class="chip chip-cinema-status" data-group="${esc(group?.key ?? "")}" title="Status: ${esc(
    status,
  )}">${esc(status)}</span>`;
}

function artOf(node, className) {
  const cover = String(node.meta?.cover ?? "").trim();
  const genre = [node.meta?.genres ?? []].flat().filter(Boolean)[0] || "Book";
  const tint = hueOf(genre);
  if (cover) {
    const { full, small } = posterPair(cover);
    const veil =
      small && small !== full
        ? `<span class="blur-veil" style="background-image:url('${esc(small)}')" aria-hidden="true"></span>`
        : "";
    return `<span class="${className} is-cover blur-up" style="--tint:${tint}">${veil}<img src="${esc(
      full,
    )}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" /></span>`;
  }
  const letter = String(node.title ?? "?").trim().charAt(0).toUpperCase() || "?";
  return `<span class="${className} is-blank is-cover" style="--tint:${tint}"><span class="cover-monogram" aria-hidden="true">${esc(
    letter,
  )}</span></span>`;
}

function subtitle(node) {
  const meta = node.meta ?? {};
  const bits = [meta.author, meta.year].filter(Boolean);
  return bits.length ? bits.join(" · ") : "Book";
}

function card(node) {
  const rating = node.meta?.ratingLabel || "";
  return `<a class="shelf-card books-card" href="#/node/${esc(node.id)}" data-media-open="${esc(node.id)}">
      ${artOf(node, "shelf-art")}
      <span class="shelf-body">
        <span class="shelf-title">${esc(node.title)}</span>
        <span class="shelf-sub">${esc(subtitle(node))}</span>
        <span class="shelf-meta">${statusChip(node)}${rating ? `<span class="shelf-rating">${esc(rating)}</span>` : ""}</span>
      </span>
    </a>`;
}

// The list view: the fields a 2:3 cover card has no room for.
function row(node) {
  const meta = node.meta ?? {};
  const genres = [meta.genres ?? []].flat().filter(Boolean);
  const languages = [meta.languages ?? []].flat().filter(Boolean);
  const rating = meta.ratingLabel || "";
  const sub = [meta.author, meta.publisher, languages.join(", ")].filter(Boolean).join(" · ");
  return `<a class="cinema-row" href="#/node/${esc(node.id)}" data-media-open="${esc(node.id)}">
      ${artOf(node, "row-art")}
      <span class="row-main">
        <span class="row-title">${esc(node.title)}</span>
        <span class="row-meta">${esc([meta.year, genres.join(", ")].filter(Boolean).join(" · "))}</span>
        ${sub ? `<span class="row-sub">${esc(sub)}</span>` : ""}
      </span>
      <span class="row-right">${rating ? `<span class="shelf-rating">${esc(rating)}</span>` : ""}${statusChip(node)}</span>
    </a>`;
}

function resultsHtml(nodes, state) {
  if (!nodes.length) return "";
  return state.view === "list"
    ? `<div class="cinema-list">${nodes.map(row).join("")}</div>`
    : `<div class="shelf-grid cinema-grid books-grid">${nodes.map(card).join("")}</div>`;
}

function emptyHtml({ title, body }) {
  return emptyState({ title, body, actionLabel: ADD_LABEL, actionAttr: ADD_ATTR });
}

function searchField(state, placeholder, label) {
  return `<div class="cinema-search">
      <input id="books-q" type="search" value="${esc(state.q)}" placeholder="${esc(
        placeholder,
      )}" aria-label="${esc(label)}" autocomplete="off" />
    </div>`;
}

function addButton() {
  return `<button class="btn btn-quiet" type="button" data-open-capture data-capture-type="book">+ Add</button>`;
}

// The Notion "Adapted to Cinema" view: a row holds two links (the book and the
// film), so it cannot itself be an <a> — the browser would hoist the inner one.
function adaptedRows(nodes) {
  return `<div class="list">${nodes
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

// ── the book portal (State A: the room waiting, State B: eight worlds) ─────
// `#/books` is the same composition as Cinema — one rendered object in the
// obsidian void, an invisible hero that takes the click and the drag, and
// eight worlds around it — but the object here is the thing the library is made
// of: a hardcover lying open, its gutter warm with reading light. Clicking the
// book ignites it: light floods the pages, dust rises off the spread and the
// worlds bloom outward along filaments. Escape folds it back to State A.

let bookPortal = null;

export function booksIsLive() {
  return Boolean(bookPortal);
}

export function leaveBooks() {
  bookPortal?.stop();
  bookPortal = null;
}

// An empty world keeps its grid slot — the column must not collapse — but it
// draws no filament and holds no link, so no line points at a door that opens
// nothing.
function worldNodeHtml(world, index) {
  const side = esc(world.side ?? "left");
  const slot = `--i:${index};--row:${world.row ?? 0}`;
  if (!world.live) {
    return `<span class="portal-node is-empty" data-side="${side}" data-anchor="${index}" data-empty="true" style="${slot}" aria-hidden="true"></span>`;
  }
  const n = String(index + 1).padStart(2, "0");
  return `<a class="portal-node" href="${esc(world.href)}" data-world="${esc(world.key)}" data-side="${side}" data-anchor="${index}" style="${slot}">
      <span class="portal-node-badge" aria-hidden="true">${world.icon}</span>
      <span class="portal-node-body">
        <span class="portal-node-name"><span class="portal-node-n">${n} /</span> ${esc(world.label)}</span>
        <span class="portal-node-blurb">${esc(world.note)}</span>
        <span class="portal-node-count">${esc(bookCount(world.count))}</span>
      </span>
    </a>`;
}

function renderBookPortal(view) {
  const nodes = all();
  const shelf = booksOnShelf(nodes);

  // Nothing on the shelf: a portal into an empty library would be a dead room,
  // so say what is missing and offer the two ways to fill it.
  if (!shelf.length) {
    view.innerHTML = `
      <header class="cinema-head">
        <div class="section-head"><h2>Books</h2><span class="count">0 books</span></div>
        <div class="cinema-head-actions">${addButton()}</div>
      </header>
      ${emptyHtml({
        title: "The shelf is empty",
        body: "Add the first book, or run the Notion import in Settings to bring the Book World across.",
      })}`;
    return;
  }

  const worlds = bookWorlds(nodes);
  view.innerHTML = `
    <div class="portal-stage portal-stage--books">
      <canvas class="portal-canvas" aria-hidden="true"></canvas>
      <div class="portal-center">
        <div class="portal-hero" role="button" tabindex="0" aria-pressed="false" aria-label="An open hardcover with ${esc(bookCount(shelf.length))} in its pages. Activate to open the Book Worlds. Drag to turn the book.">
          <span class="portal-grip" aria-hidden="true">Drag to turn</span>
        </div>
        <p class="portal-hint" id="portal-hint">
          <span id="portal-hint-text">Click the open book to enter the Book Worlds <span class="portal-bullet" aria-hidden="true">•</span> ${esc(bookCount(shelf.length))}</span>
          <span class="portal-caret" aria-hidden="true"></span>
        </p>
      </div>
      <svg class="portal-filaments" aria-hidden="true" focusable="false"></svg>
      <nav class="portal-ring" id="portal-ring" aria-label="Book worlds" aria-hidden="true" hidden>
        ${worlds.map(worldNodeHtml).join("")}
      </nav>
    </div>`;

  const canvasEl = view.querySelector(".portal-canvas");
  const idleHint = `Click the open book to enter the Book Worlds <span class="portal-bullet" aria-hidden="true">•</span> ${esc(bookCount(shelf.length))}`;
  const litHint = `Second click closes the book <span class="portal-bullet" aria-hidden="true">•</span> Press Escape to return`;
  bookPortal = mountPortal(view, {
    renderer: createBookRenderer(canvasEl, { palette: bookPalette() }),
    idleHint,
    litHint,
  });
}

function renderSubPage(view, route) {
  const nodes = all();
  const axis = route.segments[1];
  const slug = route.segments[2];
  const state = readSubState(route.query);
  const page = subPage(nodes, axis, slug);

  if (!page) {
    view.innerHTML = `
      <header class="cinema-head">
        <div class="section-head"><h2>Category not found</h2></div>
        <div class="cinema-head-actions">${addButton()}</div>
      </header>
      <p class="cinema-note">No category lives at this address. <a href="#/books">Back to Books</a>.</p>`;
    return;
  }

  view.innerHTML = `
    <header class="cinema-head">
      <a class="cinema-back" href="#/books"><span aria-hidden="true">←</span> Books</a>
      <div class="section-head">
        <h2>${esc(page.name)}</h2>
        <span class="count" id="books-count"></span>
      </div>
      <div class="cinema-head-actions">${addButton()}</div>
    </header>
    <div class="cinema-subbar">
      ${searchField(state, `Search in ${page.name.toLowerCase()}`, `Search within ${page.name}`)}
      <label class="cinema-sort"><span class="sr-only">Sort by</span>
        <select id="books-sort">${BOOK_SORTS.map(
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
    <div id="books-body"></div>`;

  const body = view.querySelector("#books-body");
  const count = view.querySelector("#books-count");
  const input = view.querySelector("#books-q");
  const sort = view.querySelector("#books-sort");

  const draw = () => {
    const shown = subBooks(nodes, page, state);
    count.textContent = countLabel(page, shown.length);
    if (page.value === "adapted" && !state.q && state.view === "grid") {
      body.innerHTML = shown.length
        ? `<div class="cinema-results-head"><p class="results-line">${bookCount(shown.length)}</p></div>${adaptedRows(shown)}`
        : emptyHtml({
            title: `Nothing in ${page.name} yet`,
            body: "This category is empty. Add a book, or pick another category on the Books hub.",
          });
      return;
    }
    body.innerHTML = shown.length
      ? resultsHtml(shown, state)
      : state.q
        ? emptyHtml({
            title: "Nothing matches in this category",
            body: `No book in ${page.name} matches “${state.q}”. Clear the search to see the whole category.`,
          })
        : emptyHtml({
            title: `Nothing in ${page.name} yet`,
            body: "This category is empty. Add a book, or pick another category on the Books hub.",
          });
    view.querySelectorAll("[data-view]").forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.view === state.view));
    });
  };

  const sync = () => history.replaceState(null, "", subHref(page.axis, page.slug, state));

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

export function renderBooks(view, route) {
  if (route.segments && route.segments.length > 2 && isBookAxis(route.segments[1])) renderSubPage(view, route);
  else renderBookPortal(view);

  view.querySelectorAll(".shelf-art img").forEach((img) => {
    img.addEventListener("error", () => {
      const art = img.closest(".shelf-art");
      img.remove();
      art?.classList.add("is-blank");
    });
  });
}
