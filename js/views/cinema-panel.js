import { all, findByTitle, get, isPendingDelete, restorationIntent, save, storageStatus } from "../store.js";
import {
  CINEMA_META_FIELDS,
  CINEMA_STATUS,
  CINEMA_STATUS_DEFAULT,
  CINEMA_STATUS_GROUPS,
  CINEMA_TYPE_VALUES,
  cinemaContentType,
  cinemaSubtypeFor,
  isCinemaType,
} from "../catalog.js";
import { esc, fmtDay, toast } from "../util.js";
import { MediaError, hasTmdbKey, searchTmdbAny, tmdbDetailFull } from "../media.js";
import { applyManualTmdbPick, pickMatch, tmdbCoordinator } from "../tmdb-bulk.js";

// Films and series carry the Notion "Pictures" properties. The reader and the
// editor share one list of fields (CINEMA_META_FIELDS) and the same Status
// vocabulary, so an imported document shows up without a translation step.

const text = (value) => String(value ?? "").trim();
const listOf = (value) => (Array.isArray(value) ? value.map(String).filter(Boolean) : []);
// Whether a saved `types` list already contains one of the eight, ignoring case
// and the spaces a typed list picks up (" tv series ").
const hasType = (types, value) => {
  const wanted = text(value).toLowerCase();
  return [types ?? []]
    .flat(Infinity)
    .some((entry) => text(entry).toLowerCase() === wanted);
};
const splitList = (value) =>
  text(value)
    .split(/[,;]/)
    .map((part) => part.trim())
    .filter(Boolean);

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
  const chosen = text(current) || CINEMA_STATUS_DEFAULT;
  const imported = CINEMA_STATUS.includes(chosen)
    ? ""
    : `<option value="${esc(chosen)}" selected>${esc(chosen)}</option>`;
  return `<select class="select" id="${id}"${extra}>${imported}${CINEMA_STATUS_GROUPS.map(
    (group) =>
      `<optgroup label="${esc(group.label)}">${group.statuses
        .map((status) => `<option value="${esc(status)}"${status === chosen ? " selected" : ""}>${esc(status)}</option>`)
        .join("")}</optgroup>`,
  ).join("")}</select>`;
}

function groupKey(status) {
  return CINEMA_STATUS_GROUPS.find((group) => group.statuses.includes(status))?.key ?? "";
}

function linkedTitle(value) {
  const title = text(value);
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
  if (field.key === "watchedOn") return esc(fmtDay(raw));
  if (field.key === "adaptedFrom" || field.key === "basedOn") return linkedTitle(raw);
  return esc(raw);
}

// One title at a time, for the remakes and regional titles the bulk matcher
// rightly refuses to guess: search TMDB and pick the exact film or series.
function tmdbState(meta) {
  if (!meta.tmdbId) return "No TMDB match";
  return `${meta.mediaType === "tv" ? "Series" : "Movie"} · TMDB #${meta.tmdbId}`;
}

function tmdbMatchBlock(node) {
  const meta = node.meta ?? {};
  return `<div class="tmdb-match" data-tmdb-match>
      <div class="panel-head">
        <h3>TMDB match</h3>
        <span class="hint" data-tmdb-state>${esc(tmdbState(meta))}</span>
      </div>
      <p class="hint" data-tmdb-note>Fills only what is empty. A remake or a regional title needs the right pick by hand.</p>
      <div class="tmdb-actions">
        <button class="btn btn-quiet btn-sm" type="button" data-tmdb-auto>Fetch / fix TMDB match</button>
        <button class="btn btn-quiet btn-sm" type="button" data-tmdb-open aria-expanded="false">Search manually</button>
      </div>
      <div class="tmdb-search" data-tmdb-search hidden>
        <label class="sr-only" for="tmdb-query">Search TMDB</label>
        <input class="input" id="tmdb-query" type="search" autocomplete="off" value="${esc(node.title)}" />
        <button class="btn btn-primary btn-sm" type="button" data-tmdb-run>Search</button>
      </div>
      <div class="tmdb-results" data-tmdb-results></div>
    </div>`;
}

export function cinemaPanel(node) {
  if (!isCinemaType(node.type)) return "";
  const meta = node.meta ?? {};
  const status = text(meta.status) || CINEMA_STATUS_DEFAULT;
  const type = (meta.types ?? []).map((value) => text(value)).find(Boolean) ?? (node.type === "series" ? "Series" : "Movie");
  const rows = CINEMA_META_FIELDS.map((field) => {
    const html = renderValue(field, meta);
    return html ? `<div class="cinema-fact"><dt>${esc(field.label)}</dt><dd>${html}</dd></div>` : "";
  })
    .filter(Boolean)
    .join("");

  return `<section class="panel cinema-panel" aria-labelledby="cinema-heading">
      <div class="panel-head">
        <h2 id="cinema-heading">Cinema</h2>
        <span class="chip chip-type">${esc(type)}</span>
        <span class="chip chip-cinema-status" data-group="${esc(groupKey(status))}" data-cinema-badge>${esc(status)}</span>
      </div>
      <div class="cinema-controls">
        <div class="field">
          <label class="label" for="cinema-status">Status</label>
          ${statusSelect("cinema-status", status)}
        </div>
        <div class="field">
          <label class="label" for="cinema-rating">Rating</label>
          <input class="input" id="cinema-rating" type="text" maxlength="40" list="cinema-ratings" value="${esc(
            meta.ratingLabel ?? "",
          )}" placeholder="e.g. Masterpiece" />
          ${datalist("cinema-ratings", savedLabels("ratingLabel"))}
        </div>
      </div>
      ${rows ? `<dl class="cinema-facts">${rows}</dl>` : ""}
      ${
        rows
          ? ""
          : `<p class="hint">Type, language, where to watch, awards and an adapted-from book are added from Edit — the Notion properties are all kept.</p>`
      }
      ${tmdbMatchBlock(node)}
    </section>`;
}

function resultRow(item, index) {
  return `<button class="tmdb-result" type="button" data-tmdb-pick="${index}">
      ${
        item.thumb
          ? `<img src="${esc(item.thumb)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" />`
          : `<span class="tmdb-noart" aria-hidden="true">◎</span>`
      }
      <span class="tmdb-copy">
        <span class="tmdb-title">${esc(item.title)}</span>
        <span class="tmdb-sub">${esc([item.year, item.typeLabel].filter(Boolean).join(" · "))}</span>
      </span>
    </button>`;
}

function wireTmdbMatch(view, node) {
  const block = view.querySelector("[data-tmdb-match]");
  if (!block) return;
  const stateEl = block.querySelector("[data-tmdb-state]");
  const noteEl = block.querySelector("[data-tmdb-note]");
  const searchBox = block.querySelector("[data-tmdb-search]");
  const queryEl = block.querySelector("#tmdb-query");
  const resultsEl = block.querySelector("[data-tmdb-results]");
  const autoButton = block.querySelector("[data-tmdb-auto]");
  const openButton = block.querySelector("[data-tmdb-open]");
  let results = [];

  const note = (message, kind = "") => {
    noteEl.textContent = message;
    if (kind) noteEl.dataset.kind = kind;
    else delete noteEl.dataset.kind;
  };

  // Manual and bulk refreshes share one request coordinator: a newer request
  // for this title supersedes the earlier one, and the commit is refused if the
  // record was deleted, changed identity, or storage refused the write.
  const applyPick = async (pick, { replace }) => {
    note(`Fetching ${pick.title}…`);
    const result = await applyManualTmdbPick({
      titleId: node.id,
      pick,
      replace,
      getNode: (id) => get(id) ?? null,
      isDeleted: isPendingDelete,
      isCinemaType,
      detail: (match, signal) => tmdbDetailFull(match, signal),
      commit: save,
      isStorageOk: () => storageStatus() === "ok",
      restorationIntent: (id) => restorationIntent(id),
      coordinator: tmdbCoordinator,
    });
    if (!result.applied) {
      const messages = {
        superseded: "A newer TMDB request replaced this one; nothing was overwritten.",
        deleted: "This record was deleted while TMDB was responding; nothing was restored.",
        restored: "This record was deleted and restored while TMDB was responding; the obsolete response was discarded.",
        "identity-changed": "The title changed while TMDB was responding; nothing was overwritten.",
        "tmdb-changed": "A manual TMDB match took over while this request was running; nothing was overwritten.",
        "save-refused": "Could not save TMDB details — storage refused the write. Nothing was overwritten.",
        "not-cinema": "Only film and series records can be matched to TMDB.",
        "no-details": "TMDB returned no details for this pick.",
      };
      const message = messages[result.reason] || "TMDB details were not applied.";
      note(message, "error");
      if (result.reason === "superseded" || result.reason === "save-refused") toast(message);
      return;
    }
    // The node re-renders from the save; the reader shows the filled details.
    toast(`TMDB: ${result.details.title}`);
  };

  const run = async (fn) => {
    if (!hasTmdbKey()) {
      note("Add a TMDB key in Settings first — nothing is sent anywhere else.", "error");
      return;
    }
    try {
      await fn();
    } catch (error) {
      note(
        error instanceof MediaError || error?.kind
          ? error.message
          : "TMDB could not be reached. Check the connection and try again.",
        "error",
      );
    }
  };

  autoButton?.addEventListener("click", () =>
    run(async () => {
      autoButton.disabled = true;
      note(`Searching TMDB for “${node.title}”…`);
      try {
        const found = await searchTmdbAny(node.title);
        const match = pickMatch(found, node);
        if (!match) {
          note("No confident match. Use Search manually and pick the exact title.", "error");
          return;
        }
        // An existing match is a correction, so its TMDB fields are replaced.
        // Read the live record: it may have changed while the search ran.
        await applyPick(match, { replace: Boolean(get(node.id)?.meta?.tmdbId) });
      } finally {
        autoButton.disabled = false;
      }
    }),
  );

  openButton?.addEventListener("click", () => {
    const open = searchBox.hidden;
    searchBox.hidden = !open;
    openButton.setAttribute("aria-expanded", String(open));
    if (open) queryEl?.focus();
  });

  const searchNow = () =>
    run(async () => {
      const query = queryEl?.value.trim() || node.title;
      note(`Searching TMDB for “${query}”…`);
      resultsEl.innerHTML = "";
      results = await searchTmdbAny(query);
      resultsEl.innerHTML = results.length
        ? results.map(resultRow).join("")
        : `<p class="hint">TMDB found nothing for “${esc(query)}”. Try the original title.</p>`;
      if (results.length) note("Pick the exact film or series.");
    });

  block.querySelector("[data-tmdb-run]")?.addEventListener("click", searchNow);
  queryEl?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      searchNow();
    }
  });

  resultsEl?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-tmdb-pick]");
    if (!button) return;
    const pick = results[Number(button.dataset.tmdbPick)];
    if (!pick) return;
    button.disabled = true;
    run(() => applyPick(pick, { replace: true }));
  });

  if (!hasTmdbKey() && stateEl) stateEl.textContent = `${tmdbState(node.meta ?? {})} · no key`;
}

export function wireCinemaPanel(view, node) {
  if (!isCinemaType(node.type)) return;
  wireTmdbMatch(view, node);
  const status = view.querySelector("#cinema-status");
  status?.addEventListener("change", () => {
    const latest = get(node.id);
    if (!latest) return;
    save({ id: node.id, meta: { ...latest.meta, status: status.value } });
    const badge = view.querySelector("[data-cinema-badge]");
    if (badge) {
      badge.textContent = status.value;
      badge.dataset.group = groupKey(status.value);
    }
    toast(`Status: ${status.value}`);
  });

  const rating = view.querySelector("#cinema-rating");
  const commitRating = () => {
    const value = rating.value.trim();
    const latest = get(node.id);
    if (!latest || value === text(latest.meta?.ratingLabel)) return;
    save({ id: node.id, meta: { ...latest.meta, ratingLabel: value } });
    toast(value ? `Rated ${value}` : "Rating cleared");
  };
  rating?.addEventListener("change", commitRating);
  rating?.addEventListener("blur", commitRating);
}

export function editorCinemaSection(node) {
  const meta = node.meta ?? {};
  const listValue = (key) => (listOf(meta[key]).length ? meta[key].join(", ") : text(meta[key]));
  return `<div class="panel cinema-editor" id="cinema-editor"${isCinemaType(node.type) ? "" : " hidden"}>
      <div class="panel-head"><h2>Cinema properties</h2><span class="hint">Notion “Pictures” fields</span></div>
      <div class="tmdb-editor-row">
        <button class="btn btn-quiet btn-sm" type="button" data-tmdb-editor-fill>Fill missing details from TMDB</button>
        <span class="hint" data-tmdb-editor-note>Only empty fields are written. Save when it looks right.</span>
      </div>
      <div class="cinema-row">
        <div class="field">
          <label class="label" for="ed-c-status">Status</label>
          ${statusSelect("ed-c-status", meta.status)}
        </div>
        <div class="field">
          <label class="label" for="ed-c-rating">Rating label</label>
          <input class="input" id="ed-c-rating" type="text" maxlength="40" list="ed-c-ratings" value="${esc(
            meta.ratingLabel ?? "",
          )}" />
          ${datalist("ed-c-ratings", savedLabels("ratingLabel"))}
        </div>
      </div>
      <div class="cinema-row">
        <div class="field field-wide">
          <label class="label" for="ed-c-types">Type</label>
          <div class="type-chips" role="group" aria-label="Pick a type">${CINEMA_TYPE_VALUES.map(
            (value) =>
              `<button class="type-chip" type="button" data-type-value="${esc(value)}" aria-pressed="${hasType(
                meta.types,
                value,
              )}">${esc(value)}</button>`,
          ).join("")}</div>
          <input class="input" id="ed-c-types" type="text" list="ed-c-type-values" value="${esc(
            listValue("types"),
          )}" placeholder="${CINEMA_TYPE_VALUES.join(", ")}" />
          ${datalist("ed-c-type-values", CINEMA_TYPE_VALUES)}
          <span class="hint">Tap any of the eight, or type your own. Comma separated.</span>
        </div>
      </div>
      <div class="cinema-row">
        <div class="field">
          <label class="label" for="ed-c-genres">Genres</label>
          <input class="input" id="ed-c-genres" type="text" value="${esc(listValue("genres"))}" />
        </div>
        <div class="field">
          <label class="label" for="ed-c-runtime">Episode / run time</label>
          <input class="input" id="ed-c-runtime" type="text" maxlength="40" value="${esc(meta.runTime ?? "")}" placeholder="2h 15m" />
        </div>
      </div>
      <div class="cinema-row">
        <div class="field">
          <label class="label" for="ed-c-directors">Directors</label>
          <input class="input" id="ed-c-directors" type="text" list="ed-c-director-values" value="${esc(
            listValue("directors"),
          )}" />
          ${datalist("ed-c-director-values", savedLabels("directors"))}
        </div>
        <div class="field">
          <label class="label" for="ed-c-actors">Actors</label>
          <input class="input" id="ed-c-actors" type="text" list="ed-c-actor-values" value="${esc(
            listValue("actors"),
          )}" />
          ${datalist("ed-c-actor-values", savedLabels("actors"))}
        </div>
      </div>
      <div class="cinema-row">
        <div class="field">
          <label class="label" for="ed-c-lang">Languages</label>
          <input class="input" id="ed-c-lang" type="text" value="${esc(listValue("languages"))}" />
        </div>
        <div class="field">
          <label class="label" for="ed-c-where">Where to watch</label>
          <input class="input" id="ed-c-where" type="text" value="${esc(listValue("whereToWatch"))}" />
        </div>
      </div>
      <div class="cinema-row">
        <div class="field">
          <label class="label" for="ed-c-series">Movie series</label>
          <input class="input" id="ed-c-series" type="text" value="${esc(meta.movieSeries ?? "")}" />
        </div>
        <div class="field">
          <label class="label" for="ed-c-collections">Personal collections</label>
          <input class="input" id="ed-c-collections" type="text" value="${esc(listValue("collections"))}" placeholder="Comma-separated collection names" />
        </div>
        <div class="field">
          <label class="label" for="ed-c-seasons">Seasons</label>
          <input class="input" id="ed-c-seasons" type="text" maxlength="20" inputmode="numeric" value="${esc(
            meta.seasons ?? "",
          )}" placeholder="1" />
          <span class="hint">One season plus “Miniseries” as the type marks a limited series.</span>
        </div>
      </div>
      <div class="cinema-row">
        <div class="field">
          <label class="label" for="ed-c-rewatch">Rewatch</label>
          <input class="input" id="ed-c-rewatch" type="text" maxlength="40" value="${esc(meta.rewatch ?? "")}" />
        </div>
        <div class="field">
          <label class="label" for="ed-c-watched">Watched on</label>
          <input class="input" id="ed-c-watched" type="date" value="${esc(text(meta.watchedOn).slice(0, 10))}" />
        </div>
      </div>
      <div class="field">
        <label class="label" for="ed-c-awards">Awards</label>
        <input class="input" id="ed-c-awards" type="text" value="${esc(listValue("awards"))}" />
      </div>
      <div class="cinema-row">
        <div class="field">
          <label class="label" for="ed-c-based">Based on</label>
          <input class="input" id="ed-c-based" type="text" value="${esc(meta.basedOn ?? "")}" />
        </div>
        <div class="field">
          <label class="label" for="ed-c-adapted">Adapted from</label>
          <input class="input" id="ed-c-adapted" type="text" maxlength="140" value="${esc(meta.adaptedFrom ?? "")}" placeholder="[[Book title]]" />
          <span class="hint">A book title links itself once that book is saved.</span>
        </div>
      </div>
      <div class="field">
        <label class="label" for="ed-c-link">Source link</label>
        <input class="input" id="ed-c-link" type="url" inputmode="url" maxlength="500" value="${esc(meta.link ?? "")}" placeholder="https://" />
      </div>
    </div>`;
}

export function readCinemaMeta(view, node = null) {
  const field = (id) => view.querySelector(`#${id}`);
  const value = (id) => text(field(id)?.value);
  const selected = value("ed-c-status");
  const initial = text(node?.meta?.status) || CINEMA_STATUS_DEFAULT;
  // A title-only edit must not undo a status change made since the form opened.
  const unchanged = node && isCinemaType(node.type) && (!selected || selected === initial);
  const fields = {
    status: unchanged ? (get(node.id) ?? node).meta?.status ?? "" : selected || CINEMA_STATUS_DEFAULT,
    ratingLabel: value("ed-c-rating"),
    types: splitList(value("ed-c-types")),
    genres: splitList(value("ed-c-genres")),
    directors: splitList(value("ed-c-directors")),
    actors: splitList(value("ed-c-actors")),
    languages: splitList(value("ed-c-lang")),
    whereToWatch: splitList(value("ed-c-where")),
    movieSeries: value("ed-c-series"),
    collections: splitList(value("ed-c-collections")),
    seasons: value("ed-c-seasons"),
    runTime: value("ed-c-runtime"),
    rewatch: value("ed-c-rewatch"),
    watchedOn: value("ed-c-watched"),
    awards: splitList(value("ed-c-awards")),
    basedOn: value("ed-c-based"),
    adaptedFrom: value("ed-c-adapted").replace(/^\[\[|\]\]$/g, "").trim(),
    link: value("ed-c-link"),
  };
  // An empty collection list is an explicit removal in the existing node editor.
  return Object.fromEntries(Object.entries(fields).filter(([key, item]) => key === "collections" || (item !== "" && item.length !== 0)));
}

// The editor renders the section only for films and series; switching the type
// select opens it without a reload. The TMDB button writes into empty fields
// only — the Save button still decides what is stored.
export function wireCinemaEditor(view, typeSelect, node = null) {
  const section = view.querySelector("#cinema-editor");
  if (!section || !typeSelect) return;
  typeSelect.addEventListener("change", () => {
    section.hidden = !isCinemaType(typeSelect.value);
  });

  // The eight type chips are a keyboard-friendly way to fill the comma-separated
  // Type field: each one toggles its own value, and typing in the field keeps
  // them in step.
  const typesInput = view.querySelector("#ed-c-types");
  const chips = [...section.querySelectorAll("[data-type-value]")];
  const syncChips = () => {
    const chosen = splitList(typesInput?.value);
    for (const chip of chips) {
      const value = chip.dataset.typeValue;
      chip.setAttribute("aria-pressed", String(chosen.some((entry) => cinemaContentType(entry) === value)));
    }
  };
  typesInput?.addEventListener("input", syncChips);
  section.addEventListener("click", (event) => {
    const chip = event.target.closest?.("[data-type-value]");
    if (!chip || !typesInput) return;
    const value = chip.dataset.typeValue;
    const chosen = splitList(typesInput.value);
    const exists = chosen.some((entry) => cinemaContentType(entry) === value);
    const next = exists ? chosen.filter((entry) => cinemaContentType(entry) !== value) : [...chosen, value];
    typesInput.value = next.join(", ");
    syncChips();
  });

  const button = view.querySelector("[data-tmdb-editor-fill]");
  const noteEl = view.querySelector("[data-tmdb-editor-note]");
  const note = (message, kind = "") => {
    if (!noteEl) return;
    noteEl.textContent = message;
    if (kind) noteEl.dataset.kind = kind;
    else delete noteEl.dataset.kind;
  };

  button?.addEventListener("click", async () => {
    if (!hasTmdbKey()) {
      note("Add a TMDB key in Settings first.", "error");
      return;
    }
    const title = text(view.querySelector("#ed-title")?.value) || text(node?.title);
    if (!title) {
      note("Give the title a name first.", "error");
      return;
    }
    button.disabled = true;
    note(`Searching TMDB for “${title}”…`);
    try {
      const found = await searchTmdbAny(title);
      const probe = { title, meta: { year: node?.meta?.year ?? null, types: [] } };
      const match = pickMatch(found, probe);
      if (!match) {
        note("No confident match. Match it from the reader with Search manually.", "error");
        return;
      }
      const details = await tmdbDetailFull(match);
      const setIfEmpty = (id, value) => {
        const field = view.querySelector(`#${id}`);
        if (!field || !value || String(field.value ?? "").trim()) return false;
        field.value = value;
        return true;
      };
      const filled = [];
      const tmdbType =
        cinemaSubtypeFor(details.type, {
          genres: details.genres,
          runTime: details.runTime,
          tvType: details.tvType,
          seasons: details.seasons,
        }) || details.typeLabel;
      if (setIfEmpty("ed-c-types", tmdbType)) filled.push("Type");
      if (setIfEmpty("ed-c-genres", details.genres.join(", "))) filled.push("Genres");
      if (setIfEmpty("ed-c-directors", details.directors.join(", "))) filled.push("Directors");
      if (setIfEmpty("ed-c-actors", details.actors.join(", "))) filled.push("Actors");
      if (setIfEmpty("ed-c-lang", details.languages.join(", "))) filled.push("Languages");
      if (setIfEmpty("ed-c-runtime", details.runTime)) filled.push("Run time");
      if (details.seasons && !text(view.querySelector("#ed-c-seasons")?.value)) {
        view.querySelector("#ed-c-seasons").value = String(details.seasons);
        filled.push("Seasons");
      }
      syncChips();
      if (!text(view.querySelector("#ed-c-types")?.value)) typeSelect.value = details.type;
      note(
        filled.length
          ? `Filled ${filled.join(", ")} from ${details.title}.`
          : `Everything TMDB had was already filled — ${details.title}.`,
        filled.length ? "" : "error",
      );
    } catch (error) {
      note(error?.message || "TMDB could not be reached. Try again.", "error");
    } finally {
      button.disabled = false;
    }
  });
}
