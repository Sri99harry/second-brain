import { all, findByTitle, save } from "../store.js";
import {
  BOOK_META_FIELDS,
  BOOK_STATUS,
  BOOK_STATUS_DEFAULT,
  BOOK_STATUS_GROUPS,
  BOOK_TYPE_VALUES,
  isBookType,
} from "../catalog.js";
import { esc, toast } from "../util.js";
import { bookPickHtml, wireBookPick } from "./books-fill.js";

// Books carry the Notion "Book World" properties. The reader and the editor use
// one list of fields (BOOK_META_FIELDS) and one Status vocabulary, so an imported
// document shows up without a translation step. Cover, author and year still
// arrive from Open Library — see js/media.js.

const text = (value) => String(value ?? "").trim();
const listOf = (value) => (Array.isArray(value) ? value.map(String).filter(Boolean) : []);
const splitList = (value) =>
  text(value)
    .split(/[,;]/)
    .map((part) => part.trim())
    .filter(Boolean);

const finished = (status) => BOOK_STATUS_GROUPS[2].statuses.includes(status);

function savedLabels(key) {
  const seen = new Set();
  for (const node of all()) {
    const value = node.meta?.[key];
    if (Array.isArray(value)) value.forEach((item) => text(item) && seen.add(text(item)));
    else if (text(value)) seen.add(text(value));
  }
  return [...seen].sort((a, b) => a.localeCompare(b));
}

function datalist(id, values) {
  if (!values.length) return "";
  return `<datalist id="${id}">${values
    .map((value) => `<option value="${esc(value)}"></option>`)
    .join("")}</datalist>`;
}

function statusSelect(id, current, extra = "") {
  const chosen = BOOK_STATUS.includes(current) ? current : BOOK_STATUS_DEFAULT;
  return `<select class="select" id="${id}"${extra}>${BOOK_STATUS_GROUPS.map(
    (group) =>
      `<optgroup label="${esc(group.label)}">${group.statuses
        .map((status) => `<option value="${esc(status)}"${status === chosen ? " selected" : ""}>${esc(status)}</option>`)
        .join("")}</optgroup>`,
  ).join("")}</select>`;
}

function groupKey(status) {
  return BOOK_STATUS_GROUPS.find((group) => group.statuses.includes(status))?.key ?? "";
}

const statusOf = (meta) => (BOOK_STATUS.includes(meta?.status) ? meta.status : BOOK_STATUS_DEFAULT);

// The film is a real node once it exists, so the adaptation links to it; until
// then the title stays plain text instead of a dead link.
function linkedTitle(value) {
  const title = text(value).replace(/^\[\[|\]\]$/g, "").trim();
  if (!title) return "";
  const match = findByTitle(title);
  return match
    ? `<a href="#/node/${esc(match.id)}">${esc(title)}</a>`
    : `<span class="meta-text">${esc(title)} · not created</span>`;
}

function renderValue(field, meta) {
  const value = meta[field.key];
  if (field.list) {
    const items = listOf(value);
    if (!items.length) return "";
    return `<div class="pill-row">${items.map((item) => `<span class="pill">${esc(item)}</span>`).join("")}</div>`;
  }
  const raw = text(value);
  if (!raw) return "";
  if (field.href) {
    return /^https?:\/\//i.test(raw)
      ? `<a class="resource-link" href="${esc(raw)}" target="_blank" rel="noopener noreferrer">${esc(raw)}</a>`
      : esc(raw);
  }
  if (field.key === "adaptedMovie") return linkedTitle(raw);
  if (field.key === "timesRead") return esc(`${raw}${Number(raw) === 1 ? " time" : " times"}`);
  return esc(raw);
}

export function booksPanel(node) {
  if (!isBookType(node.type)) return "";
  const meta = node.meta ?? {};
  const status = statusOf(meta);
  const facts = BOOK_META_FIELDS.map((field) => {
    const html = renderValue(field, meta);
    return html ? `<div class="cinema-fact"><dt>${esc(field.label)}</dt><dd>${html}</dd></div>` : "";
  })
    .filter(Boolean)
    .join("");

  return `<section class="panel cinema-panel book-panel" aria-labelledby="book-heading">
      <div class="panel-head">
        <h2 id="book-heading">Book</h2>
        <span class="chip chip-cinema-status" data-group="${esc(groupKey(status))}" data-book-badge>${esc(status)}</span>
      </div>
      <div class="cinema-controls">
        <div class="field">
          <label class="label" for="book-status">Status</label>
          ${statusSelect("book-status", status)}
        </div>
        <div class="field">
          <label class="label" for="book-rating">Rating</label>
          <input class="input" id="book-rating" type="text" maxlength="40" list="book-ratings" value="${esc(
            meta.ratingLabel ?? "",
          )}" placeholder="e.g. Life-changing" />
          ${datalist("book-ratings", savedLabels("ratingLabel"))}
        </div>
      </div>
      ${
        facts
          ? `<dl class="cinema-facts">${facts}</dl>`
          : `<p class="hint">Author and year arrive from Open Library. Type, genre, language, series and the adapted film are added from Edit.</p>`
      }
      ${bookPickHtml(node)}
      <div class="cinema-controls">
        <label class="done-toggle" for="book-done">
          <span aria-hidden="true">${finished(status) ? "✓" : "○"}</span>
          <input class="sr-only" id="book-done" type="checkbox" data-book-done${finished(status) ? " checked" : ""} />
          Finished reading
        </label>
      </div>
    </section>`;
}

export function wireBooksPanel(view, node) {
  if (!isBookType(node.type)) return;
  wireBookPick(view, node, {
    after: () => window.dispatchEvent(new Event("sb:redraw")),
  });
  const status = view.querySelector("#book-status");
  status?.addEventListener("change", () => {
    save({
      id: node.id,
      meta: { ...node.meta, status: status.value, done: finished(status.value) },
    });
    const badge = view.querySelector("[data-book-badge]");
    if (badge) {
      badge.textContent = status.value;
      badge.dataset.group = groupKey(status.value);
    }
    const toggle = view.querySelector("[data-book-done]");
    if (toggle) toggle.checked = finished(status.value);
    toast(`Status: ${status.value}`);
  });

  const rating = view.querySelector("#book-rating");
  const commitRating = () => {
    const value = rating.value.trim();
    if (value === text(node.meta?.ratingLabel)) return;
    save({ id: node.id, meta: { ...node.meta, ratingLabel: value } });
    toast(value ? `Rated ${value}` : "Rating cleared");
  };
  rating?.addEventListener("change", commitRating);
  rating?.addEventListener("blur", commitRating);

  const done = view.querySelector("[data-book-done]");
  done?.addEventListener("change", () => {
    const next = done.checked ? BOOK_STATUS_GROUPS[2].statuses[0] : BOOK_STATUS_GROUPS[1].statuses[0];
    save({ id: node.id, meta: { ...node.meta, done: done.checked, status: next } });
    if (status) status.value = next;
    const badge = view.querySelector("[data-book-badge]");
    if (badge) {
      badge.textContent = next;
      badge.dataset.group = groupKey(next);
    }
    toast(done.checked ? "Marked as read" : `Status: ${next}`);
  });
}

export function editorBooksSection(node) {
  const meta = node.meta ?? {};
  const listValue = (key) => (listOf(meta[key]).length ? meta[key].join(", ") : text(meta[key]));
  return `<div class="panel cinema-editor" id="books-editor"${isBookType(node.type) ? "" : " hidden"}>
      <div class="panel-head"><h2>Book properties</h2><span class="hint">Notion “Book World” fields</span></div>
      <div class="cinema-row">
        <div class="field">
          <label class="label" for="ed-b-status">Status</label>
          ${statusSelect("ed-b-status", meta.status)}
        </div>
        <div class="field">
          <label class="label" for="ed-b-rating">Rating label</label>
          <input class="input" id="ed-b-rating" type="text" maxlength="40" list="ed-b-ratings" value="${esc(
            meta.ratingLabel ?? "",
          )}" />
          ${datalist("ed-b-ratings", savedLabels("ratingLabel"))}
        </div>
      </div>
      <div class="cinema-row">
        <div class="field">
          <label class="label" for="ed-b-author">Author</label>
          <input class="input" id="ed-b-author" type="text" maxlength="140" list="ed-b-author-values" value="${esc(
            meta.author ?? "",
          )}" />
          ${datalist("ed-b-author-values", savedLabels("author"))}
        </div>
        <div class="field">
          <label class="label" for="ed-b-type">Type</label>
          <input class="input" id="ed-b-type" type="text" list="ed-b-type-values" value="${esc(
            meta.bookType ?? "",
          )}" placeholder="${BOOK_TYPE_VALUES.join(", ")}" />
          ${datalist("ed-b-type-values", BOOK_TYPE_VALUES)}
        </div>
      </div>
      <div class="cinema-row">
        <div class="field">
          <label class="label" for="ed-b-genres">Genre</label>
          <input class="input" id="ed-b-genres" type="text" value="${esc(listValue("genres"))}" placeholder="Comma separated" />
        </div>
        <div class="field">
          <label class="label" for="ed-b-lang">Language</label>
          <input class="input" id="ed-b-lang" type="text" value="${esc(listValue("languages"))}" placeholder="Comma separated" />
        </div>
      </div>
      <div class="cinema-row">
        <div class="field">
          <label class="label" for="ed-b-series">Series</label>
          <input class="input" id="ed-b-series" type="text" maxlength="140" list="ed-b-series-values" value="${esc(
            meta.series ?? "",
          )}" />
          ${datalist("ed-b-series-values", savedLabels("series"))}
        </div>
        <div class="field">
          <label class="label" for="ed-b-year">Year</label>
          <input class="input" id="ed-b-year" type="text" inputmode="numeric" maxlength="4" value="${esc(
            meta.year ?? "",
          )}" />
        </div>
      </div>
      <div class="cinema-row">
        <div class="field">
          <label class="label" for="ed-b-first">First read</label>
          <input class="input" id="ed-b-first" type="date" value="${esc(text(meta.firstRead).slice(0, 10))}" />
        </div>
        <div class="field">
          <label class="label" for="ed-b-times">Times read</label>
          <input class="input" id="ed-b-times" type="number" min="0" max="99" value="${esc(meta.timesRead ?? "")}" />
        </div>
      </div>
      <div class="field">
        <label class="label" for="ed-b-adapted">Adapted to cinema</label>
        <input class="input" id="ed-b-adapted" type="text" maxlength="140" value="${esc(
          meta.adaptedMovie ?? "",
        )}" placeholder="[[Movie title]]" />
        <span class="hint">A film title links itself once that film is saved in Cinema.</span>
      </div>
      <div class="cinema-row">
        <div class="field">
          <label class="label" for="ed-b-pages">Pages</label>
          <input class="input" id="ed-b-pages" type="number" min="1" max="20000" value="${esc(meta.pages ?? "")}" />
        </div>
        <div class="field">
          <label class="label" for="ed-b-publisher">Publisher</label>
          <input class="input" id="ed-b-publisher" type="text" maxlength="120" list="ed-b-publisher-values" value="${esc(
            meta.publisher ?? "",
          )}" />
          ${datalist("ed-b-publisher-values", savedLabels("publisher"))}
        </div>
      </div>
      <div class="field">
        <label class="label" for="ed-b-isbn">ISBN</label>
        <input class="input" id="ed-b-isbn" type="text" inputmode="numeric" maxlength="20" value="${esc(meta.isbn ?? "")}" />
      </div>
      <div class="field">
        <label class="label" for="ed-b-overview">About</label>
        <textarea class="input" id="ed-b-overview" rows="3" maxlength="2000">${esc(meta.overview ?? "")}</textarea>
        <span class="hint">Open Library or Google Books writes a short description here; edit it freely.</span>
      </div>
      <div class="field">
        <label class="label" for="ed-b-link">Source link</label>
        <input class="input" id="ed-b-link" type="url" inputmode="url" maxlength="500" value="${esc(
          meta.link ?? "",
        )}" placeholder="https://" />
      </div>
    </div>`;
}

export function readBooksMeta(view) {
  const value = (id) => text(view.querySelector(`#${id}`)?.value);
  const status = value("ed-b-status") || BOOK_STATUS_DEFAULT;
  const fields = {
    status,
    done: finished(status),
    ratingLabel: value("ed-b-rating"),
    author: value("ed-b-author"),
    bookType: value("ed-b-type"),
    genres: splitList(value("ed-b-genres")),
    languages: splitList(value("ed-b-lang")),
    series: value("ed-b-series"),
    year: value("ed-b-year"),
    pages: value("ed-b-pages") ? Number(value("ed-b-pages")) : "",
    publisher: value("ed-b-publisher"),
    isbn: value("ed-b-isbn"),
    overview: value("ed-b-overview"),
    firstRead: value("ed-b-first"),
    timesRead: value("ed-b-times"),
    adaptedMovie: value("ed-b-adapted").replace(/^\[\[|\]\]$/g, "").trim(),
    link: value("ed-b-link"),
  };
  // An empty list or blank field is written as cleared, so editing out a value
  // actually removes it from the node.
  return fields;
}

// The editor renders the section only for books; switching the type select opens
// it without a reload.
export function wireBooksEditor(view, typeSelect) {
  const section = view.querySelector("#books-editor");
  if (!section || !typeSelect) return;
  typeSelect.addEventListener("change", () => {
    section.hidden = !isBookType(typeSelect.value);
  });
}
