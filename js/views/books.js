import { all, findByTitle } from "../store.js";
import { TYPE_MARK } from "../parser.js";
import { BOOK_SORTS, BOOK_STATUS_DEFAULT, bookGroupFor } from "../catalog.js";
import {
  booksOnShelf,
  countLabel,
  hubCards,
  hubSearch,
  hubSections,
  isBookAxis,
  matchesBookCategory,
  readSubState,
  subBooks,
  subHref,
  subPage,
} from "../books-lib.js";
import { emptyState } from "../rows.js";
import { esc, go, hueOf, posterPair, watchPosters } from "../util.js";

watchPosters();

// Books, in the same two screens Cinema has: `#/books` is the hub (a search box,
// then cards for the shelves, genres and authors), and `#/books/<axis>/<slug>` is
// one category with its own search, sort and grid/list.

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
        ${
          entry.note
            ? `<span class="hub-note" title="Also in this shelf: ${esc(entry.noteTitle)}">${esc(entry.note)}</span>`
            : ""
        }
        <span class="hub-count">${bookCount(entry.count)}</span>
      </span>
    </a>`;
}

function hubSectionHtml(section) {
  const more =
    section.expandable || section.expanded
      ? `<button class="hub-more" type="button" data-hub-more="${esc(section.key)}" aria-expanded="${
          section.expanded
        }">${section.expanded ? "Show less" : `Show all (${section.total})`}</button>`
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

function hubBodyHtml(nodes, expanded) {
  const shelf = booksOnShelf(nodes);
  if (!shelf.length) {
    return emptyHtml({
      title: "No books yet",
      body: "The shelf is empty. Add a book, or run the Notion import in Settings to bring the Book World across.",
    });
  }
  return hubSections(nodes, { expanded })
    .filter((section) => section.cards.length)
    .map(hubSectionHtml)
    .join("");
}

function renderHub(view, route) {
  const nodes = all();
  const state = readSubState(route.query);
  const expanded = {};
  const shelf = booksOnShelf(nodes);
  // "On Hold" only exists as a shelf when a stored book uses it; the select
  // mirrors the same list so the two filters can never disagree.
  const statusCards = hubCards(nodes, "status").filter((card) => card.slug !== "all" && card.count > 0);
  const recent = shelf
    .slice()
    .sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")))
    .slice(0, 12);

  view.innerHTML = `
    <header class="cinema-head">
      <div class="section-head">
        <h2>Books</h2>
        <span class="count" id="books-count">${bookCount(shelf.length)}</span>
      </div>
      <div class="cinema-head-actions">${addButton()}</div>
    </header>
    ${
      statusCards.length > 1
        ? `<div class="hub-selects hub-selects-solo"><label class="hub-select"><span>Status</span>
          <select data-hub-jump="status"><option value="">Any status</option>${statusCards
            .map(
              (card) =>
                `<option value="${esc(subHref("status", card.slug))}">${esc(card.name)} (${card.count})</option>`,
            )
            .join("")}</select>
        </label></div>`
        : ""
    }
    ${
      recent.length > 1
        ? `<section class="media-rail" aria-labelledby="rail-books-recent">
        <div class="media-rail-head">
          <h3 id="rail-books-recent">Recently added</h3>
          <a class="rail-more" href="${esc(subHref("status", "all"))}">See all <span aria-hidden="true">→</span></a>
        </div>
        <ul class="media-rail-track">
          ${recent
            .map(
              (node) => `<li class="media-rail-item">
            <a class="media-rail-card" href="#/node/${esc(node.id)}" data-media-open="${esc(node.id)}">
              ${artOf(node, "rail-poster")}
              <span class="rail-title">${esc(node.title)}</span>
              <span class="rail-sub">${esc(subtitle(node))}</span>
            </a>
          </li>`,
            )
            .join("")}
        </ul>
      </section>`
        : ""
    }
    ${searchField(state, "Search every book, author or genre", "Search books")}
    <div id="books-body"></div>`;

  const body = view.querySelector("#books-body");
  const input = view.querySelector("#books-q");

  view.querySelectorAll("[data-hub-jump]").forEach((select) => {
    select.addEventListener("change", () => {
      if (select.value) go(select.value);
    });
  });

  const draw = () => {
    if (!state.q) {
      body.innerHTML = hubBodyHtml(nodes, expanded);
      return;
    }
    const shown = hubSearch(nodes, state.q);
    const adapted = shown.filter((node) => matchesBookCategory(node, "status", "adapted"));
    body.innerHTML = shown.length
      ? `<div class="cinema-results-head"><p class="results-line">${bookCount(shown.length)} matching “${esc(
          state.q,
        )}”</p></div>${resultsHtml(shown, state)}${
          adapted.length ? `<div class="cinema-results-head"><p class="results-line">Adapted to cinema</p></div>${adaptedRows(adapted)}` : ""
        }`
      : emptyHtml({
          title: "Nothing matches that search",
          body: `No book matches “${state.q}”. Try an author, a genre or a year.`,
        });
  };

  body.addEventListener("click", (event) => {
    const button = event.target.closest?.("[data-hub-more]");
    if (!button) return;
    const key = button.dataset.hubMore;
    expanded[key] = !expanded[key];
    body.innerHTML = hubBodyHtml(nodes, expanded);
    body.querySelector(`[data-hub-more="${key}"]`)?.focus();
  });

  input.addEventListener("input", () => {
    state.q = input.value.trim();
    history.replaceState(null, "", state.q ? `#/books?q=${encodeURIComponent(state.q)}` : "#/books");
    draw();
  });

  draw();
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
  else renderHub(view, route);

  view.querySelectorAll(".shelf-art img").forEach((img) => {
    img.addEventListener("error", () => {
      const art = img.closest(".shelf-art");
      img.remove();
      art?.classList.add("is-blank");
    });
  });
}
