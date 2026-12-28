import { save, captureLocalOwner } from "./store.js";
import { go } from "./router.js";
import { cinemaRecords, existingMatch } from "./cinema/metadata.js";
import { possibleCinemaMatches, saveNewCinemaTitle } from "./cinema/title-creation.js";
import { MEDIA_CATALOG, MEDIA_GROUPS, CINEMA_STATUS, CINEMA_STATUS_DEFAULT } from "./catalog.js";
import {
  MediaError,
  debounce,
  hasTmdbKey,
  mediaNodeInput,
  parseMediaUrl,
  playlistMeta,
  searchBooks,
  searchTmdb,
  tmdbDetail,
  tmdbDetailFull,
} from "./media.js";
import { esc, toast } from "./util.js";
import { DEFAULT_FORMATS } from "./cinema-library-adapter.js";

const layer = document.getElementById("media-layer");
const kindsEl = document.getElementById("media-kinds");
const bodyEl = document.getElementById("media-add-body");

let lastFocus = null;
let current = "screen";
let results = [];
let controller = null;
let picked = null;
let requestId = 0;

function groupOf(key) {
  return MEDIA_GROUPS.find((item) => item.key === key) ?? MEDIA_GROUPS[0];
}

export function isMediaSheetOpen() {
  return Boolean(layer) && !layer.hidden;
}

export function openMediaSheet(groupKey) {
  if (!layer) return;
  const wanted = MEDIA_GROUPS.some((item) => item.key === groupKey) ? groupKey : null;
  lastFocus = document.activeElement;
  layer.hidden = false;
  layer.removeAttribute("aria-hidden");
  document.body.style.overflow = "hidden";
  renderKinds();
  paint(wanted ?? "screen");
}

export function closeMediaSheet() {
  if (!layer) return;
  const wasOpen = !layer.hidden;
  abortSearch();
  layer.hidden = true;
  layer.setAttribute("aria-hidden", "true");
  document.body.style.overflow = "";
  results = [];
  picked = null;
  const target = lastFocus;
  lastFocus = null;
  if (wasOpen && target && document.contains(target) && typeof target.focus === "function") {
    target.focus({ preventScroll: true });
  }
}

function abortSearch() {
  if (controller) {
    controller.abort();
    controller = null;
  }
  requestId += 1;
}

function renderKinds() {
  kindsEl.innerHTML = MEDIA_GROUPS.map(
    (group) => `<button
        class="media-kind${group.key === current ? " is-active" : ""}"
        type="button"
        data-media-kind="${esc(group.key)}"
        aria-pressed="${group.key === current}"
      >
        <span class="media-kind-mark" aria-hidden="true">${group.mark}</span>
        <span class="media-kind-label">${esc(group.label)}</span>
      </button>`,
  ).join("");
}

function paint(groupKey) {
  current = groupKey;
  abortSearch();
  results = [];
  picked = null;
  for (const button of kindsEl.querySelectorAll("[data-media-kind]")) {
    const active = button.dataset.mediaKind === groupKey;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  }

  const group = groupOf(groupKey);

  if (group.source === "link") {
    paintLink(group);
    return;
  }

  if (group.source === "tmdb" && !hasTmdbKey()) {
    bodyEl.innerHTML = `
      <div class="media-key" role="status">
        <p class="media-key-title">A TMDB key is needed to search films and series.</p>
        <p class="hint">It is free to make one at themoviedb.org, then paste it into Settings. It stays in this browser.</p>
        <button class="btn btn-primary btn-sm" type="button" data-media-settings>Open Settings</button>
        <button class="btn btn-quiet btn-sm" type="button" data-media-manual> Create manually </button>
      </div>`;
    return;
  }

  bodyEl.innerHTML = `
    <label class="sr-only" for="media-q">Search ${esc(group.label)}</label>
    <input
      class="input"
      id="media-q"
      type="search"
      autocomplete="off"
      autocapitalize="off"
      spellcheck="false"
      placeholder="${esc(group.placeholder)}"
    />
    <p class="hint" id="media-hint">${esc(group.hint)}</p>
    ${group.key==="screen" ? cinemaStatus() : ""}
    <div class="media-results-list" id="media-results" role="listbox" aria-label="Search results"></div>
    ${group.key === "screen" ? '<button class="btn btn-quiet btn-sm" type="button" data-media-manual>Create manually</button>' : ""}`;

  bodyEl.querySelector("#media-q").addEventListener("input", onQuery);
  requestAnimationFrame(() => bodyEl.querySelector("#media-q")?.focus({ preventScroll: true }));
}

function cinemaStatus() {
  return `<label class="label">Viewing status<select class="select" name="cinemaStatus">${CINEMA_STATUS.map(status=>
    `<option ${status===CINEMA_STATUS_DEFAULT?"selected":""}>${esc(status)}</option>`).join("")}</select></label>`;
}

function paintManual() {
  bodyEl.innerHTML = `<form id="media-manual-form">
    <h3>Create Cinema title</h3>
    <p class="hint">Add a title without TMDB. You can correct its metadata in the title editor later.</p>
    <label class="label" for="media-manual-title">Title</label>
    <input class="input" id="media-manual-title" name="title" required maxlength="200" />
    <label class="label" for="media-manual-format">Format</label>
    <select class="select" id="media-manual-format" name="format">${DEFAULT_FORMATS.map((format) => `<option value="${esc(format.id)}">${esc(format.name)}</option>`).join("")}</select>
    <label class="label" for="media-manual-year">Release year (optional)</label>
    <input class="input" id="media-manual-year" name="year" type="number" min="1870" max="2200" />
    ${cinemaStatus()}
    <p class="hint" id="media-manual-error" role="status"></p>
    <button class="btn btn-primary" type="submit">Add title</button>
  </form>`;
  bodyEl.querySelector("#media-manual-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const title = form.elements.title.value.trim();
    const formatId = form.elements.format.value;
    const year = form.elements.year.value ? Number(form.elements.year.value) : null;
    const format = DEFAULT_FORMATS.find((entry) => entry.id === formatId);
    const error = form.querySelector("#media-manual-error");
    if (!title || !format) { error.textContent = "Enter a title and format."; return; }
    const type = format.episodic ? "series" : "movie";
    const duplicate = cinemaRecords().find((node) => node.type === type &&
      node.title.trim().toLocaleLowerCase() === title.toLocaleLowerCase() &&
      (Number(node.meta?.year) || null) === year);
    if (duplicate) { finish(duplicate, duplicate.title, true); return; }
    try {
      const { node, sourceWarning } = saveNewCinemaTitle(
        { title, type, content: "", tags: [], meta: { formatId, year, status: form.elements.cinemaStatus.value } }, { year });
      if (!node) throw Error("Save refused");
      finish(node, title);
      if (sourceWarning) toast(sourceWarning);
    } catch { error.textContent = "Could not save the title. Check local storage and try again."; }
  });
  requestAnimationFrame(() => bodyEl.querySelector("#media-manual-title")?.focus());
}

const onQuery = debounce((event) => {
  runSearch(event.target.value);
}, 340);

async function runSearch(rawQuery) {
  const query = String(rawQuery ?? "").trim();
  const resultsEl = bodyEl.querySelector("#media-results");
  if (!resultsEl) return;
  if (query.length < 2) {
    abortSearch();
    results = [];
    resultsEl.innerHTML = "";
    return;
  }

  abortSearch();
  const id = requestId;
  controller = new AbortController();
  resultsEl.innerHTML = `<p class="media-status">Searching…</p>`;

  try {
    const group = groupOf(current);
    const found =
      group.source === "books"
        ? await searchBooks(query, controller.signal)
        : await searchTmdb(query, controller.signal);
    if (id !== requestId) return;
    results = found;
    resultsEl.innerHTML = found.length ? found.map(resultRow).join("") : statusRow("Nothing matched that. Try a shorter title.");
  } catch (error) {
    if (error.name === "AbortError" || id !== requestId) return;
    results = [];
    resultsEl.innerHTML = statusFor(error);
  } finally {
    if (id === requestId) controller = null;
  }
}

function statusRow(message) {
  return `<p class="media-status">${esc(message)}</p>`;
}

function statusFor(error) {
  if (error instanceof MediaError && (error.kind === "no-key" || error.kind === "key")) {
    return `<div class="media-status">${esc(error.message)}
        <button class="btn btn-primary btn-sm" type="button" data-media-settings>Open Settings</button></div>`;
  }
  const message = error instanceof MediaError ? error.message : "That search did not work. Try again.";
  return statusRow(message);
}

function resultRow(pick, index) {
  const art = pick.thumb || pick.cover || "";
  const label = pick.typeLabel || MEDIA_CATALOG[pick.type]?.label || "";
  const bits = [label, pick.year, pick.author].filter(Boolean).join(" · ");
  return `<button class="media-result" type="button" role="option" aria-selected="false" data-pick="${index}">
      ${
        art
          ? `<img src="${esc(art)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" />`
          : `<span class="media-result-blank" aria-hidden="true">${esc(MEDIA_CATALOG[pick.type]?.mark ?? "·")}</span>`
      }
      <span class="media-result-text">
        <span class="media-result-title">${esc(pick.title)}</span>
        <span class="media-result-sub">${esc(bits)}</span>
      </span>
    </button>`;
}

function paintLink(group) {
  bodyEl.innerHTML = `
    <label class="label" for="media-url">YouTube or Spotify link</label>
    <input class="input" id="media-url" type="url" inputmode="url" autocomplete="off" spellcheck="false" placeholder="${esc(
      group.placeholder,
    )}" />
    <p class="hint" id="media-hint">${esc(group.hint)}</p>
    <div id="media-link-preview"></div>
    <label class="label" for="media-name">Name (optional)</label>
    <input class="input" id="media-name" type="text" maxlength="120" placeholder="Late night focus" />
    <div class="media-actions">
      <button class="btn btn-primary" type="button" id="media-add-link" disabled>Add playlist</button>
    </div>`;

  const urlInput = bodyEl.querySelector("#media-url");
  const addButton = bodyEl.querySelector("#media-add-link");
  const preview = bodyEl.querySelector("#media-link-preview");

  const sync = () => {
    const parsed = parseMediaUrl(urlInput.value);
    picked = parsed;
    addButton.disabled = !parsed;
    preview.innerHTML = parsed
      ? `<div class="media-picked">
          ${parsed.thumb ? `<img src="${esc(parsed.thumb)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" />` : `<span class="media-result-blank" aria-hidden="true">♪</span>`}
          <span>
            <p class="media-picked-title">${esc(parsed.provider)}</p>
            <p class="hint">${esc(parsed.embedUrl)}</p>
          </span>
        </div>`
      : urlInput.value.trim()
        ? `<p class="media-status">That link is not a YouTube or Spotify video, track, album or playlist.</p>`
        : "";
  };

  urlInput.addEventListener("input", sync);
  addButton.addEventListener("click", () => {
    if (!picked) return;
    const titleInput = bodyEl.querySelector("#media-name");
    const title = titleInput.value.trim() || `${picked.provider} playlist`;
    const node = save({ title, type: "playlist", content: "", tags: [], meta: playlistMeta(picked) });
    finish(node, title);
  });

  requestAnimationFrame(() => urlInput.focus({ preventScroll: true }));
}

async function choose(index) {
  const active = captureLocalOwner();
  const request = requestId;
  const pick = results[Number(index)];
  if (!pick || !pick.type) return;

  const rows = bodyEl.querySelector("#media-results");
  if (rows) rows.classList.add("is-busy");
  for (const row of bodyEl.querySelectorAll("[data-pick]")) row.disabled = true;

  try {
    const group = groupOf(current);
    let full = pick;
    if (group.source === "tmdb") {
      const deadline = AbortSignal.timeout(12000);
      const signal = controller ? AbortSignal.any([controller.signal, deadline]) : deadline;
      try {
        full = group.key === "screen"
          ? await tmdbDetailFull(pick, signal, { includeEpisodes: false })
          : await tmdbDetail(pick, signal);
      } catch (error) {
        if (error.name === "AbortError") return;
        if (!(error instanceof MediaError)) throw error;
        full = pick;
      }
      if (!active() || request !== requestId) return;
      const records = cinemaRecords();
      const existing = existingMatch(records,full);
      if (existing) return finish(existing, existing.title, true);
      const manual = possibleCinemaMatches(records, full);
      if (manual.length) {
        if (rows) {
          rows.classList.remove("is-busy");
          rows.innerHTML = '<p class="hint">Possible existing title. Open it and use Metadata to link TMDB, or confirm a distinct work.</p>';
          for (const record of manual) {
            const open = document.createElement("button");
            open.className = "btn btn-quiet";
            open.textContent = record.title + " (" + (record.meta?.year || "year unknown") + ")";
            open.onclick = () => finish(record,record.title,true);
            rows.append(open);
          }
          const distinct = document.createElement("button");
          distinct.className = "btn btn-quiet";
          distinct.textContent = "Add as a distinct work";
          distinct.onclick = () => addCinema(full);
          rows.append(distinct);
        }
        return;
      }
      return addCinema(full);
      function addCinema(details) {
        if (!active() || request !== requestId) return;
        const duplicate = existingMatch(cinemaRecords(), details);
        if (duplicate) return finish(duplicate,duplicate.title,true);
        const input = mediaNodeInput(details.type, details);
        input.meta.status = bodyEl.querySelector("[name=cinemaStatus]")?.value || CINEMA_STATUS_DEFAULT;
        const { node: created, sourceWarning } = saveNewCinemaTitle(input, { details });
        if (!created) { if (rows) rows.textContent="Title could not be saved."; return; }
        finish(created,created.title);
        if (sourceWarning) toast(sourceWarning);
      }
    }
    const input = mediaNodeInput(full.type, full);
    const node = save(input);
    finish(node, node.title);
  } catch (error) {
    if (rows) rows.classList.remove("is-busy");
    if (rows) rows.innerHTML = statusFor(error);
  }
}

function finish(node, title, alreadyExists = false) {
  closeMediaSheet();
  // A new playlist opens on its own page. Cinema titles use their dedicated
  // detail route; other nodes keep the ordinary reader.
  go(node.type === "playlist" ? `/playlists/${node.id}` :
    node.type === "movie" || node.type === "series" ? `/cinema/title/${node.id}` : `/node/${node.id}`);
  toast(alreadyExists ? `${title} is already in Cinema` : `Added ${title}`);
}

document.addEventListener("click", (event) => {
  const kind = event.target.closest("[data-media-kind]");
  if (kind && layer.contains(kind)) {
    paint(kind.dataset.mediaKind);
    return;
  }

  if (event.target.closest("[data-close-media]")) {
    closeMediaSheet();
    return;
  }

  if (event.target.closest("[data-media-settings]")) {
    closeMediaSheet();
    go("/settings");
    return;
  }

  if (event.target.closest("[data-media-manual]") && layer.contains(event.target)) {
    paintManual();
    return;
  }

  const pickButton = event.target.closest("[data-pick]");
  if (pickButton && layer.contains(pickButton)) {
    choose(pickButton.dataset.pick);
  }
});

layer?.addEventListener("mousedown", (event) => {
  if (event.target === layer) closeMediaSheet();
});
