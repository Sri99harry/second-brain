import { dropRelation, setRelation } from "../para.js";
import {
  all,
  backlinksOf,
  flush,
  get,
  linkedWith,
  nodesOfType,
  outgoingLinks,
  projectProgress,
  remove,
  save,
  saveDetailed,
  storageStatus,
} from "../store.js";
import { renderBody, TYPES, TYPE_LABEL, TYPE_MARK } from "../parser.js";
import {
  isCinemaType,
  MEDIA_CATALOG,
  MEDIA_TYPES as MEDIA_TYPE_LIST,
  NOTE_TYPES,
  PROJECT_STATUS,
  TASK_PRIORITY,
} from "../catalog.js";
import { emptyState, progressBar } from "../rows.js";
import { PLAYLIST_MOODS } from "../playlists-lib.js";
import {
  LINK_HOSTS,
  bulkCandidates,
  bulkLinkable,
  bulkLinkUpdates,
  bulkMatch,
  contentsLabel,
  contentsSelection,
  contentsSources,
} from "../link-lib.js";
import {
  cinemaPanel,
  editorCinemaSection,
  readCinemaMeta,
  wireCinemaEditor,
  wireCinemaPanel,
} from "./cinema-panel.js";
import {
  booksPanel,
  editorBooksSection,
  readBooksMeta,
  wireBooksEditor,
  wireBooksPanel,
} from "./books-panel.js";
import { esc, fmtDateTime, fmtDay, fmtRelative, toast } from "../util.js";
import { go } from "../router.js";
import {
  bookDetail,
  debounce,
  hasTmdbKey,
  MediaError,
  movieMeta,
  parseMediaUrl,
  playlistMeta,
  fetchYouTubeMeta,
  searchBooksAny,
  searchTmdb,
  tmdbDetail,
} from "../media.js";

function notFound(view, id) {
  view.innerHTML = `
    <div class="crumbs"><a href="#/home">Index</a> / Missing</div>
    <div style="margin-top: var(--s5)">
      ${emptyState({
        title: "That node is gone",
        body: "It may have been deleted, or this device has a different brain loaded. Your other nodes are safe.",
        actionLabel: "Back to the index",
        href: "#/home",
      })}
    </div>
    <p class="hint" style="margin-top: var(--s4)">Requested id: <code>${esc(id ?? "none")}</code></p>
  `;
}

const MEDIA_TYPES = new Set(MEDIA_TYPE_LIST);

function monogram(node) {
  const letters = node.title
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word[0] ?? "")
    .join("");
  return letters.toUpperCase() || TYPE_MARK[node.type];
}

function ratingOptions(current) {
  const value = Number(current) || 0;
  const rest = Array.from({ length: 10 }, (_, index) => index + 1)
    .map((n) => `<option value="${n}"${n === value ? " selected" : ""}>${n}/10</option>`)
    .join("");
  return `<option value=""${value ? "" : " selected"}>Not rated</option>${rest}`;
}

function artBlock(node, url, variant) {
  if (url) {
    return `<div class="media-art ${variant}"><img src="${esc(url)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" /></div>`;
  }
  return `<div class="media-art ${variant} is-blank"><span class="media-monogram" aria-hidden="true">${esc(
    monogram(node),
  )}</span><span class="media-mark">${esc(TYPE_LABEL[node.type])}</span></div>`;
}

function factsLine(node) {
  const meta = node.meta ?? {};
  if (node.type === "book") return [meta.author, meta.year].filter(Boolean).join(" · ");
  if (node.type === "playlist") return meta.provider ?? "";
  const bits = [...(meta.genres ?? [])];
  if (meta.mediaType === "tv") bits.unshift("Series");
  if (meta.year) bits.unshift(String(meta.year));
  return bits.filter(Boolean).join(" · ");
}

function artFor(node, meta) {
  const entry = MEDIA_CATALOG[node.type];
  if (!entry?.artKey) return "";
  return artBlock(node, meta[entry.artKey], entry.artVariant);
}

function mediaPanel(node) {
  if (!MEDIA_TYPES.has(node.type)) return "";
  const meta = node.meta ?? {};
  const facts = factsLine(node);
  const art = artFor(node, meta);
  const player =
    node.type === "playlist" && meta.embedUrl
      ? `<div class="media-player"><iframe src="${esc(meta.embedUrl)}" title="${esc(
          node.title,
        )} player" loading="lazy" allow="accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe></div>`
      : "";
  const ratingBlock =
    node.type === "playlist"
      ? ""
      : `<div class="media-rating">
          <label class="label" for="media-rating">My rating</label>
          <select class="select" id="media-rating">${ratingOptions(meta.rating)}</select>
        </div>`;

  return `<section class="media-panel${art ? " has-art" : ""}" aria-labelledby="media-heading">
      ${art}
      ${player}
      <div class="media-body">
        <div class="media-top">
          <h2 id="media-heading">${esc(TYPE_LABEL[node.type])}</h2>
          ${facts ? `<span class="media-facts">${esc(facts)}</span>` : ""}
        </div>
        ${meta.overview ? `<p class="media-overview">${esc(meta.overview)}</p>` : ""}
        ${ratingBlock}
        <div class="field media-notes">
          <label class="label" for="media-notes">My notes</label>
          <textarea class="textarea" id="media-notes" rows="3" placeholder="Why it stayed with you…">${esc(
            meta.notes ?? "",
          )}</textarea>
          <div class="media-actions">
            <button class="btn btn-quiet btn-sm" type="button" data-save-notes>Save notes</button>
          </div>
        </div>
        ${
          node.type === "playlist" && meta.sourceUrl
            ? `<p class="hint">Source: <a href="${esc(meta.sourceUrl)}" target="_blank" rel="noopener noreferrer">${esc(
                meta.sourceUrl,
              )}</a></p>`
            : ""
        }
      </div>
    </section>`;
}

function wireMediaPanel(view, node) {
  const rating = view.querySelector("#media-rating");
  rating?.addEventListener("change", () => {
    const value = rating.value ? Number(rating.value) : null;
    save({ id: node.id, meta: { ...node.meta, rating: value } });
    toast(value ? `Rated ${value}/10` : "Rating cleared");
  });

  const notes = view.querySelector("#media-notes");
  view.querySelector("[data-save-notes]")?.addEventListener("click", () => {
    save({ id: node.id, meta: { ...node.meta, notes: notes.value } });
    toast("Notes saved");
  });
  notes?.addEventListener("blur", () => {
    if ((node.meta?.notes ?? "") !== notes.value) {
      save({ id: node.id, meta: { ...node.meta, notes: notes.value } });
    }
  });

  view.querySelectorAll(".media-art img").forEach((img) => {
    img.addEventListener("error", () => {
      const art = img.closest(".media-art");
      img.remove();
      art?.classList.add("is-blank");
    });
  });
}

function modeFor(type) {
  const entry = MEDIA_CATALOG[type];
  if (!entry) return "";
  if (entry.source === "tmdb") return "tmdb";
  if (entry.source === "books") return "books";
  return "playlist";
}

const settingsLink = `<button class="btn btn-primary btn-sm" type="button" data-goto-settings>Open Settings</button>`;

const MODE_COPY = {
  tmdb: { label: "Find on TMDB", placeholder: "Film or series name" },
  books: { label: "Find the book online", placeholder: "Book title or author" },
  playlist: { label: "Paste a link", placeholder: "https://youtube.com/watch?v=…" },
};

function editorParaSection(node) {
  const meta = node.meta ?? {};
  const flag = (value) => (value === true ? " checked" : "");
  return `<section class="field para-editor" id="para-editor">
      <div class="editor-para-group" data-para-for="relation" hidden>
        <div class="field">
          <label class="label" for="ed-relation" id="ed-relation-label">Area</label>
          <select class="select" id="ed-relation"></select>
        </div>
      </div>
      <div class="editor-para-group" data-para-for="project" hidden>
        <div class="editor-row">
          <div class="field">
            <label class="label" for="ed-status">Status</label>
            <select class="select" id="ed-status">${PROJECT_STATUS.map(
              (status) =>
                `<option value="${esc(status)}"${(meta.status || "Inbox") === status ? " selected" : ""}>${esc(status)}</option>`,
            ).join("")}</select>
          </div>
          <div class="field">
            <label class="label" for="ed-start">Start date</label>
            <input class="input" id="ed-start" type="date" value="${esc(meta.startDate ?? "")}" />
          </div>
          <div class="field">
            <label class="label" for="ed-end">End date</label>
            <input class="input" id="ed-end" type="date" value="${esc(meta.endDate ?? "")}" />
          </div>
        </div>
      </div>
      <div class="editor-para-group" data-para-for="task" hidden>
        <div class="editor-row">
          <div class="field">
            <label class="label" for="ed-priority">Priority</label>
            <select class="select" id="ed-priority"><option value="">No priority</option>${TASK_PRIORITY.map(
              (level) =>
                `<option value="${esc(level)}"${meta.priority === level ? " selected" : ""}>${esc(level)}</option>`,
            ).join("")}</select>
          </div>
          <div class="field">
            <label class="label" for="ed-due">Due date</label>
            <input class="input" id="ed-due" type="date" value="${esc(meta.dueDate ?? "")}" />
          </div>
        </div>
        <label class="check"><input type="checkbox" id="ed-task-done"${flag(meta.done)} /> Done</label>
      </div>
      <div class="editor-para-group" data-para-for="note" hidden>
        <div class="editor-row">
          <div class="field">
            <label class="label" for="ed-notebook">Notebook</label>
            <input class="input" id="ed-notebook" maxlength="80" list="notebook-options" value="${esc(
              meta.notebook ?? "",
            )}" placeholder="Pick or name a notebook" autocomplete="off" />
            <datalist id="notebook-options"></datalist>
          </div>
          <div class="field">
            <label class="label" for="ed-topic">Topic</label>
            <input class="input" id="ed-topic" maxlength="80" list="topic-options" value="${esc(
              meta.topic ?? "",
            )}" placeholder="e.g. Memory" autocomplete="off" />
            <datalist id="topic-options"></datalist>
          </div>
        </div>
        <span class="hint">A name that matches a notebook or topic links to it; any other name stays as text.</span>
      </div>
      <div class="editor-para-group" data-para-for="resource" hidden>
        <div class="field">
          <label class="label" for="ed-url">URL</label>
          <input class="input" id="ed-url" type="url" inputmode="url" maxlength="500" value="${esc(
            meta.url ?? "",
          )}" placeholder="https://" />
          <span class="hint">Opens in a new tab from the reader.</span>
        </div>
      </div>
      <div class="editor-para-group" data-para-for="flags" hidden>
        <label class="check"><input type="checkbox" id="ed-favorite"${flag(meta.favorite)} /> Favourite</label>
        <label class="check"><input type="checkbox" id="ed-archive"${flag(meta.archive)} /> Archived</label>
      </div>
    </section>`;
}

function wireEditorPara(view, node) {
  const section = view.querySelector("#para-editor");
  const typeSelect = view.querySelector("#ed-type");
  const relationSelect = view.querySelector("#ed-relation");
  const relationLabel = view.querySelector("#ed-relation-label");
  const paint = () => {
    const type = typeSelect.value;
    const wants = new Set();
    if (type === "project") {
      wants.add("project");
      wants.add("flags");
    } else if (type === "task") {
      wants.add("task");
    } else if (type === "resource") {
      wants.add("resource");
    } else if (NOTE_TYPES.includes(type)) {
      wants.add("note");
      wants.add("flags");
    } else if (type === "notebook") {
      wants.add("flags");
    }
    // A project and a notebook carry their area; a note or a task carries the
    // project it feeds.
    const relationType =
      type === "project" || type === "notebook"
        ? "area"
        : NOTE_TYPES.includes(type) || type === "task"
          ? "project"
          : "";
    if (relationType) {
      wants.add("relation");
      const current = linkedWith(node, [relationType])[0]?.title ?? "";
      relationLabel.textContent = relationType === "area" ? "Area" : "Project";
      relationSelect.innerHTML = [
        `<option value="">${relationType === "area" ? "No area" : "No project"}</option>`,
        ...nodesOfType(relationType)
          .filter((other) => other.id !== node.id)
          .map((other) => `<option value="${esc(other.title)}">${esc(other.title)}</option>`),
      ].join("");
      const known = [...relationSelect.options].some((option) => option.value === current);
      relationSelect.value = known ? current : "";
      relationSelect.dataset.current = known ? current : "";
    }
    section.querySelectorAll("[data-para-for]").forEach((group) => {
      group.hidden = !wants.has(group.dataset.paraFor);
    });
    section.hidden = !wants.size;
  };
  // Existing notebooks and topics are offered by name; picking one links it.
  const suggestions = (inputId, type) => {
    const list = view.querySelector(`#${inputId}-options`);
    const input = view.querySelector(`#${inputId}`);
    if (!list || !input) return;
    list.innerHTML = nodesOfType(type)
      .filter((other) => other.id !== node.id)
      .map((other) => `<option value="${esc(other.title)}"></option>`)
      .join("");
    const linked = linkedWith(node, [type])[0];
    if (!input.value && linked) input.value = linked.title;
  };
  suggestions("ed-notebook", "notebook");
  suggestions("ed-topic", "topic");
  typeSelect.addEventListener("change", paint);
  paint();
}

// The pickers edit the same [[Title]] words the importer writes, so there is one
// relation model and no parallel field to drift.
function relationPatch(content, view, node) {
  let out = content;
  const group = view.querySelector('[data-para-for="relation"]');
  const select = view.querySelector("#ed-relation");
  if (group && !group.hidden && select) {
    const current = select.dataset.current ?? "";
    const next = select.value;
    if (current && current !== next) out = dropRelation(out, current);
    if (next) out = setRelation(out, next);
  }
  // A typed Notebook or Topic links when a node carries that name; any other
  // name stays plain text in meta, where the reader still shows it.
  for (const [inputId, type] of [["ed-notebook", "notebook"], ["ed-topic", "topic"]]) {
    const input = view.querySelector(`#${inputId}`);
    if (!input || input.closest("[data-para-for]")?.hidden) continue;
    const current = linkedWith(node, [type])[0]?.title ?? "";
    const typed = input.value.trim().toLowerCase();
    const match = typed ? nodesOfType(type).find((other) => other.title.trim().toLowerCase() === typed) : null;
    const next = match?.title ?? "";
    if (current && current !== next) out = dropRelation(out, current);
    if (next) out = setRelation(out, next);
  }
  return out;
}

// Only the fields the node's own type owns are written, so switching type never
// smuggles a movie rating or a task priority onto something else.
export function readParaMeta(view, type) {
  const field = (id) => view.querySelector(`#${id}`);
  const text = (id) => String(field(id)?.value ?? "").trim();
  const on = (id) => field(id)?.checked === true;
  const meta = {};

  if (type === "project") {
    meta.status = text("ed-status") || "Inbox";
    meta.startDate = text("ed-start");
    meta.endDate = text("ed-end");
  }
  if (type === "task") {
    meta.priority = text("ed-priority");
    meta.dueDate = text("ed-due");
    meta.done = on("ed-task-done");
  }
  if (type === "resource") meta.url = text("ed-url");
  if (NOTE_TYPES.includes(type)) {
    // A name that matches a notebook or topic is carried by the link instead.
    const loose = (id, kind) => {
      const value = text(id);
      if (!value) return "";
      const hit = nodesOfType(kind).some((other) => other.title.trim().toLowerCase() === value.toLowerCase());
      return hit ? "" : value;
    };
    meta.notebook = loose("ed-notebook", "notebook");
    meta.topic = loose("ed-topic", "topic");
  }
  if (type === "project" || NOTE_TYPES.includes(type)) {
    meta.favorite = on("ed-favorite");
    meta.archive = on("ed-archive");
  }
  return meta;
}

function editorMediaSection(node) {
  const isMedia = MEDIA_TYPES.has(node.type);
  return `<section class="field media-editor" id="media-editor"${isMedia ? "" : " hidden"}>
      <label class="label" for="media-query" id="media-query-label">Find details</label>
      <div class="media-search">
        <input class="input" id="media-query" type="search" autocomplete="off" spellcheck="false" />
        <div class="media-results" id="media-results" role="listbox" aria-label="Search results" hidden></div>
      </div>
      <span class="hint" id="media-hint"></span>
      <div id="media-picked"></div>
      <div class="editor-row media-fields">
        <div class="field">
          <label class="label" for="media-rating-input">My rating</label>
          <select class="select" id="media-rating-input">${ratingOptions(node.meta?.rating)}</select>
        </div>
        <div class="field">
          <label class="label" for="media-notes-input">My notes</label>
          <input class="input" id="media-notes-input" value="${esc(
            node.meta?.notes ?? "",
          )}" maxlength="400" placeholder="One line worth keeping" />
        </div>
      </div>
      <div class="editor-row media-fields" id="playlist-fields">
        <div class="field">
          <label class="label" for="ed-pl-moods">Moods</label>
          <input class="input" id="ed-pl-moods" value="${esc((node.meta?.moods ?? []).join(", "))}" maxlength="120"
            list="ed-pl-mood-values" placeholder="Gym, Focus, Late Night" />
          <datalist id="ed-pl-mood-values">
            ${PLAYLIST_MOODS.map((mood) => `<option value="${esc(mood)}"></option>`).join("")}
          </datalist>
          <span class="hint">Comma-separated — these become the hub's filter pills.</span>
        </div>
        <div class="field">
          <label class="label" for="ed-pl-language">Language</label>
          <input class="input" id="ed-pl-language" value="${esc(node.meta?.language ?? "")}" maxlength="40"
            placeholder="Telugu, English, Hindi…" />
        </div>
        <div class="field">
          <label class="label" for="ed-pl-directors">Music directors</label>
          <input class="input" id="ed-pl-directors" value="${esc(
            (node.meta?.musicDirectors ?? []).join(", "),
          )}" maxlength="120" placeholder="A. R. Rahman, Devi Sri Prasad" />
          <span class="hint">Comma-separated — they get their own card on the hub.</span>
        </div>
        <div class="field">
          <label class="label" for="ed-pl-singers">Singers</label>
          <input class="input" id="ed-pl-singers" value="${esc(
            (node.meta?.singers ?? []).join(", "),
          )}" maxlength="120" placeholder="Sid Sriram, Shreya Ghoshal" />
        </div>
        <div class="field">
          <label class="label" for="ed-pl-cover">Cover art URL</label>
          <input class="input" id="ed-pl-cover" value="${esc(node.meta?.thumb ?? "")}" maxlength="400"
            placeholder="https://i.ytimg.com/…" inputmode="url" />
          <span class="hint">Sync fills this from YouTube; paste one to override it.</span>
        </div>
      </div>
    </section>`;
}

function wireEditorMedia(view, node) {
  const section = view.querySelector("#media-editor");
  if (!section) return () => node.meta;
  const typeSelect = view.querySelector("#ed-type");
  const titleInput = view.querySelector("#ed-title");
  const queryInput = view.querySelector("#media-query");
  const label = view.querySelector("#media-query-label");
  const results = view.querySelector("#media-results");
  const hint = view.querySelector("#media-hint");
  const picked = view.querySelector("#media-picked");
  const ratingSelect = view.querySelector("#media-rating-input");
  const notesInput = view.querySelector("#media-notes-input");
  const moodsInput = view.querySelector("#ed-pl-moods");
  const languageInput = view.querySelector("#ed-pl-language");
  const directorsInput = view.querySelector("#ed-pl-directors");
  const singersInput = view.querySelector("#ed-pl-singers");
  const coverInput = view.querySelector("#ed-pl-cover");
  const splitNames = (input) =>
    input
      ? input.value
          .split(/[,\n]/)
          .map((name) => name.trim())
          .filter(Boolean)
      : [];

  let mode = modeFor(typeSelect.value);
  let pick = null;
  let controller = null;
  let resultItems = [];

  const keyNotice = `<span>Add your TMDB key in Settings and search will fill the poster, year and genres for you.</span>${settingsLink}`;

  function baseMeta() {
    const meta = node.meta ?? {};
    if (mode === "tmdb") {
      return {
        tmdbId: meta.tmdbId ?? null,
        mediaType: meta.mediaType ?? MEDIA_CATALOG[typeSelect.value]?.tmdbKind ?? "movie",
        poster: meta.poster ?? "",
        year: meta.year ?? null,
        genres: meta.genres ?? [],
        overview: meta.overview ?? "",
      };
    }
    if (mode === "books") {
      return {
        olKey: meta.olKey ?? "",
        cover: meta.cover ?? "",
        author: meta.author ?? "",
        year: meta.year ?? null,
      };
    }
    return {
      // Spread first so a synced tracklist survives an edit to the other fields.
      ...meta,
      provider: meta.provider ?? "",
      sourceUrl: meta.sourceUrl ?? "",
      appUrl: meta.appUrl ?? "",
      embedUrl: meta.embedUrl ?? "",
      thumb: meta.thumb ?? "",
      ytKey: meta.ytKey ?? "",
      ytList: meta.ytList ?? "",
      moods: meta.moods ?? [],
      language: meta.language ?? "",
      musicDirectors: meta.musicDirectors ?? [],
      singers: meta.singers ?? [],
    };
  }

  function readMeta() {
    const rating = ratingSelect.value ? Number(ratingSelect.value) : null;
    const notes = notesInput.value.trim();
    const moods = moodsInput
      ? moodsInput.value
          .split(/[,\n]/)
          .map((mood) => mood.trim().replace(/^#/, ""))
          .filter(Boolean)
      : [];
    const language = languageInput ? languageInput.value.trim() : "";
    return {
      ...baseMeta(),
      ...(pick ?? {}),
      rating,
      notes,
      ...(mode === "playlist"
        ? {
            moods,
            language,
            musicDirectors: splitNames(directorsInput).length ? splitNames(directorsInput) : baseMeta().musicDirectors,
            singers: splitNames(singersInput).length ? splitNames(singersInput) : baseMeta().singers,
            thumb: coverInput ? coverInput.value.trim() : baseMeta().thumb,
          }
        : {}),
    };
  }

  function paintPicked() {
    if (!mode) {
      picked.innerHTML = "";
      return;
    }
    const meta = readMeta();
    if (mode === "playlist") {
      picked.innerHTML = meta.embedUrl
        ? `<div class="media-player is-preview"><iframe src="${esc(meta.embedUrl)}" title="Playlist preview" loading="lazy" allow="encrypted-media; picture-in-picture" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe></div><p class="hint">${esc(
            meta.provider,
          )} player attached. Save to keep it on the node.</p>`
        : "";
      return;
    }
    const art = mode === "tmdb" ? meta.poster : meta.cover;
    const bits = mode === "tmdb" ? [meta.year, ...(meta.genres ?? [])].filter(Boolean) : [meta.author, meta.year].filter(Boolean);
    picked.innerHTML = art || bits.length
      ? `<div class="media-picked">
          ${art ? `<img src="${esc(art)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" />` : ""}
          <div><p class="media-picked-title">${esc(titleInput.value || "Untitled")}</p><p class="hint">${esc(bits.join(" · "))}</p></div>
        </div>`
      : "";
  }

  function clearResults() {
    results.hidden = true;
    results.innerHTML = "";
  }

  function paintResults(list) {
    if (!list.length) {
      resultItems = [];
      results.innerHTML = `<p class="media-status">No matches. Check the spelling, or try the year.</p>`;
      results.hidden = false;
      return;
    }
    results.innerHTML = list
      .map(
        (item, index) => `<button type="button" role="option" aria-selected="false" class="media-result" data-media-index="${index}">
            ${
              item.thumb
                ? `<img src="${esc(item.thumb)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" />`
                : `<span class="media-result-blank" aria-hidden="true">${esc((item.title || "?").slice(0, 1).toUpperCase())}</span>`
            }
            <span class="media-result-text">
              <span class="media-result-title">${esc(item.title)}</span>
              <span class="hint">${esc(
                mode === "tmdb"
                  ? [item.mediaType === "tv" ? "Series" : "Film", item.year].filter(Boolean).join(" · ")
                  : [item.author, item.year].filter(Boolean).join(" · ") || "Book",
              )}</span>
            </span>
          </button>`,
      )
      .join("");
    results.dataset.list = "1";
    results.hidden = false;
    resultItems = list;
  }

  function paintError(error) {
    results.hidden = false;
    resultItems = [];
    if (error instanceof MediaError && (error.kind === "no-key" || error.kind === "key")) {
      results.innerHTML = `<div class="media-status media-key-note">${keyNotice}</div>`;
      hint.innerHTML = "";
      return;
    }
    const message = error instanceof MediaError ? error.message : "That search did not work. Try again.";
    results.innerHTML = `<p class="media-status">${esc(message)}</p><button class="btn btn-quiet btn-sm" type="button" data-media-retry>Try again</button>`;
  }

  async function runSearch() {
    const query = queryInput.value.trim();
    if (mode === "playlist") {
      const parsed = parseMediaUrl(query);
      pick = parsed;
      results.hidden = true;
      results.innerHTML = "";
      if (!parsed) {
        hint.innerHTML = query
          ? "That is not a YouTube or Spotify link yet. Paste the full URL from the share menu."
          : "Paste a YouTube or Spotify link and it becomes a player on the node.";
        paintPicked();
        return;
      }
      hint.innerHTML = "Link recognised — looking up the title and artwork…";
      paintPicked();
      // oEmbed fills in the real playlist title and artwork; a failure leaves the
      // pasted title and the parsed thumbnail, so the save is never blocked.
      try {
        const found = await fetchYouTubeMeta(parsed, controller?.signal);
        pick = { ...parsed, ...(found.title ? { title: found.title } : {}), ...(found.thumb ? { thumb: found.thumb } : {}) };
        if (found.title) titleInput.value = found.title;
        hint.innerHTML = "Linked. Add moods below, then save.";
      } catch (error) {
        if (error?.name === "AbortError") return;
        // A 401/403/404 from oEmbed means YouTube will not share the playlist —
        // in practice it is private. Record that so the reader shows the YT Music
        // card and the fix, instead of a dead "Video unavailable" frame.
        const refused =
          error instanceof MediaError &&
          error.kind === "http" &&
          [401, 403, 404].includes(error.status);
        if (refused && parsed.kind === "playlist") {
          pick = { ...parsed, embedOk: false };
          hint.innerHTML =
            "YouTube will not share this playlist — it may be private. Set it to Unlisted or Public to play it here, or open it in YT Music.";
        } else {
          hint.innerHTML = "Link attached. YouTube did not share its title — name it yourself.";
        }
      }
      paintPicked();
      return;
    }
    if (query.length < 2) {
      clearResults();
      return;
    }
    controller?.abort();
    controller = new AbortController();
    results.hidden = false;
    results.innerHTML = `<p class="media-status">Searching…</p>`;
    try {
      const list = mode === "tmdb" ? await searchTmdb(query, controller.signal) : await searchBooksAny(query, controller.signal);
      paintResults(list);
    } catch (error) {
      if (error.name === "AbortError") return;
      paintError(error);
    }
  }

  const scheduleSearch = debounce(runSearch, 360);

  function applyMode() {
    mode = modeFor(typeSelect.value);
    const active = Boolean(mode);
    section.hidden = !active;
    pick = null;
    clearResults();
    if (!active) return;
    const copy = MODE_COPY[mode];
    label.textContent = copy.label;
    queryInput.placeholder = copy.placeholder;
    queryInput.value = "";
    hint.innerHTML =
      mode === "tmdb" && !hasTmdbKey()
        ? `<span>Add your TMDB key in Settings to fill posters, years and genres automatically.</span> ${settingsLink}`
        : mode === "tmdb"
          ? "Pick a result and the poster, year, genres and overview are filled in."
          : mode === "books"
            ? "Open Library needs no key; Google Books answers when it has nothing. Pick a result for the cover, author, pages and year."
            : "Paste a YouTube or Spotify link and it becomes a player on the node.";
    paintPicked();
  }

  queryInput.addEventListener("input", () => {
    if (mode === "playlist") {
      const parsed = parseMediaUrl(queryInput.value);
      pick = parsed;
      hint.textContent = parsed
        ? `Link recognised (${parsed.provider}). The player is attached below.`
        : queryInput.value.trim()
          ? "That is not a YouTube or Spotify link yet. Paste the full URL from the share menu."
          : "Paste a YouTube or Spotify link and it becomes a player on the node.";
      paintPicked();
      return;
    }
    scheduleSearch();
  });

  results.addEventListener("click", async (event) => {
    const retry = event.target.closest("[data-media-retry]");
    if (retry) {
      runSearch();
      return;
    }
    const button = event.target.closest("[data-media-index]");
    if (!button) return;
    const item = resultItems[Number(button.dataset.mediaIndex)];
    if (!item) return;
    if (mode === "tmdb") {
      results.innerHTML = `<p class="media-status">Loading details…</p>`;
      try {
        pick = await tmdbDetail(item);
      } catch (error) {
        paintError(error);
        return;
      }
    } else if (mode === "books") {
      // A search result carries only title, author and year; the detail call adds
      // the page count, ISBN, subjects and blurb, which the editor then shows.
      results.innerHTML = `<p class="media-status">Loading details…</p>`;
      try {
        pick = await bookDetail(item);
      } catch (error) {
        if (error?.name === "AbortError") return;
        pick = item;
      }
    } else {
      pick = item;
    }
    if (pick?.title) titleInput.value = pick.title;
    queryInput.value = pick?.title ?? "";
    clearResults();
    paintPicked();
  });

  typeSelect.addEventListener("change", applyMode);
  ratingSelect.addEventListener("change", paintPicked);
  notesInput.addEventListener("input", paintPicked);

  applyMode();
  queryInput.value = "";
  if (mode === "tmdb" && !hasTmdbKey()) {
    hint.innerHTML = `<span>Add your TMDB key in Settings to fill posters, years and genres automatically.</span> ${settingsLink}`;
  }

  section.addEventListener("click", (event) => {
    if (event.target.closest("[data-goto-settings]")) go("/settings");
  });
  paintPicked();

  return readMeta;
}

function paraPill(text, kind = "") {
  return `<span class="pill${kind ? ` pill-${kind}` : ""}">${esc(text)}</span>`;
}

// A pill that is also a way in: a note's notebook and topics are pages of their
// own now, so the reader can step straight to one.
function pillLink(node, label) {
  return `<a class="pill pill-link" href="#/node/${esc(node.id)}">${esc(label)} · ${esc(node.title)}</a>`;
}

// The project's area, editable where the project is read. It writes the same
// [[Area]] token the editor writes, so both paths leave identical data.
function areaPicker(node) {
  const current = linkedWith(node, ["area"])[0]?.title ?? "";
  const areas = nodesOfType("area").filter((area) => area.id !== node.id);
  const known = areas.some((area) => area.title === current);
  return `<label class="para-pick">
      <span class="para-pick-label">Area</span>
      <select class="select select-sm" data-para-area aria-label="Assign an area">
        <option value="">No area</option>
        ${areas
          .map((area) => `<option value="${esc(area.title)}"${area.title === current ? " selected" : ""}>${esc(area.title)}</option>`)
          .join("")}
        ${current && !known ? `<option value="${esc(current)}" selected>${esc(current)}</option>` : ""}
      </select>
    </label>`;
}

function projectChip(node) {
  if (!(NOTE_TYPES.includes(node.type) || node.type === "task")) return "";
  const project = linkedWith(node, ["project"])[0];
  return project
    ? `<a class="pill pill-project" href="#/node/${esc(project.id)}">${esc(project.title)}</a>`
    : "";
}

function noteActions(node) {
  if (!bulkLinkable(node.type)) return "";
  const linked = linkedWith(node, [...NOTE_TYPES, "resource"]).map((note) => note.id);
  const free = all()
    .filter((other) => LINK_HOSTS[node.type].includes(other.type))
    .filter((other) => !linked.includes(other.id) && other.id !== node.id);
  return `<div class="para-actions">
      <button class="btn btn-quiet btn-sm" type="button" data-new-note>+ New note</button>
      <button class="btn btn-quiet btn-sm" type="button" data-bulk-link aria-haspopup="dialog">Bulk link…</button>
      ${
        free.length
          ? `<label class="para-link-existing">
              <span class="sr-only">Link an existing note</span>
              <select class="select select-sm" data-note-pick>
                <option value="">Link a note…</option>
                ${free.map((note) => `<option value="${esc(note.title)}">${esc(note.title)}</option>`).join("")}
              </select>
              <button class="btn btn-quiet btn-sm" type="button" data-link-note>Link</button>
            </label>`
          : ""
      }
    </div>`;
}

function paraGroup(title, list, { taskToggle = false } = {}) {
  if (!list.length) return "";
  return `<div class="para-group">
      <h3 class="para-group-title">${esc(title)} <span class="para-count">${list.length}</span></h3>
      <div class="backlink-list">${list
        .map((other) =>
          taskToggle && other.type === "task"
            ? `<div class="para-task">
                <button class="done-toggle done-toggle-sm" type="button" data-toggle-task="${esc(other.id)}" aria-pressed="${
                  other.meta?.done === true
                }" title="${other.meta?.done === true ? "Mark not done" : "Mark done"}"><span aria-hidden="true">${
                  other.meta?.done === true ? "✓" : "○"
                }</span></button>
                <a class="backlink" href="#/node/${esc(other.id)}"><span>${esc(other.title)}</span><span class="arrow" aria-hidden="true">→</span></a>
              </div>`
            : `<a class="backlink" href="#/node/${esc(other.id)}">
                <span><span class="type-mark" style="display:inline-grid;vertical-align:middle;margin-right:8px" aria-hidden="true">${
                  TYPE_MARK[other.type]
                }</span>${esc(other.title)}</span>
                <span class="arrow" aria-hidden="true">→</span>
              </a>`,
        )
        .join("")}</div>
    </div>`;
}

// PARA boxes for the reader. Nothing here is stored: the progress bar and the
// groups are recomputed from the links on every render.
function paraPanel(node) {
  const meta = node.meta ?? {};

  if (node.type === "project") {
    const progress = projectProgress(node);
    const status = meta.status || "Inbox";
    const dates = [meta.startDate, meta.endDate].filter(Boolean);
    return `<section class="panel para-panel" aria-labelledby="para-heading">
        <div class="panel-head">
          <h2 id="para-heading">Progress</h2>
          ${paraPill(status, "status")}
        </div>
        <div class="para-progress">${progressBar(progress.percent, progress)}</div>
        ${dates.length ? `<p class="hint">${esc(fmtDay(dates[0]))} → ${esc(fmtDay(dates[1] ?? dates[0]))}</p>` : ""}
        ${paraGroup("Tasks", linkedWith(node, ["task"]), { taskToggle: true })}
        ${noteActions(node)}
        ${paraGroup("Notes", linkedWith(node, NOTE_TYPES))}
        ${paraGroup("Areas", linkedWith(node, ["area"]))}
        ${paraGroup("Resources", linkedWith(node, ["resource"]))}
        ${
          progress.total
            ? ""
            : `<p class="hint">Link a task by writing <code>[[${esc(node.title)}]]</code> inside it, or <code>[[a task]]</code> here — the bar fills as tasks are marked done.</p>`
        }
      </section>`;
  }

  if (node.type === "area") {
    const projects = linkedWith(node, ["project"]);
    return `<section class="panel para-panel" aria-labelledby="para-heading">
        <div class="panel-head"><h2 id="para-heading">In this area</h2><span class="para-count">${projects.length}</span></div>
        ${noteActions(node)}
        ${paraGroup("Projects", projects)}
        ${paraGroup("Notes", linkedWith(node, NOTE_TYPES))}
        ${paraGroup("Tasks", linkedWith(node, ["task"]), { taskToggle: true })}
        ${paraGroup("Resources", linkedWith(node, ["resource"]))}
        ${
          projects.length || linkedWith(node).length
            ? ""
            : `<p class="hint">Nothing points here yet. Give a project its area by writing <code>[[${esc(node.title)}]]</code> in the project.</p>`
        }
      </section>`;
  }

  if (node.type === "resource") {
    const url = String(meta.url ?? "").trim();
    const safe = /^https?:\/\//i.test(url) ? url : "";
    return `<section class="panel para-panel" aria-labelledby="para-heading">
        <div class="panel-head"><h2 id="para-heading">Resource</h2></div>
        ${
          safe
            ? `<a class="resource-link" href="${esc(safe)}" target="_blank" rel="noopener noreferrer">${esc(
                safe,
              )}<span aria-hidden="true">↗</span></a>`
            : `<p class="hint">No URL saved yet — edit this resource to add one.</p>`
        }
        ${paraGroup("Projects", linkedWith(node, ["project"]))}
        ${paraGroup("Areas", linkedWith(node, ["area"]))}
      </section>`;
  }

  if (node.type === "task") {
    const priority = meta.priority || "";
    const due = meta.dueDate || "";
    if (!priority && !due) return "";
    return `<section class="panel para-panel" aria-labelledby="para-heading">
        <div class="panel-head"><h2 id="para-heading">Task</h2></div>
        <div class="pill-row">
          ${priority ? paraPill(priority, `priority-${priority.toLowerCase()}`) : ""}
          ${due ? paraPill(`due ${fmtDay(due)}`, meta.done ? "" : "due") : ""}
        </div>
        ${paraGroup("Projects", linkedWith(node, ["project"]))}
      </section>`;
  }

  if (node.type === "notebook") {
    const notes = linkedWith(node, NOTE_TYPES);
    return `<section class="panel para-panel" aria-labelledby="para-heading">
        <div class="panel-head"><h2 id="para-heading">In this notebook</h2><span class="para-count">${notes.length}</span></div>
        ${noteActions(node)}
        ${paraGroup("Notes", notes)}
        ${paraGroup("Areas", linkedWith(node, ["area"]))}
        ${paraGroup("Topics", linkedWith(node, ["topic"]))}
        ${
          notes.length || linkedWith(node).length
            ? ""
            : `<p class="hint">A note joins this notebook when it links <code>[[${esc(node.title)}]]</code> — pick the notebook in the note's editor.</p>`
        }
      </section>`;
  }

  if (node.type === "topic") {
    const notes = linkedWith(node, NOTE_TYPES);
    return `<section class="panel para-panel" aria-labelledby="para-heading">
        <div class="panel-head"><h2 id="para-heading">On this topic</h2><span class="para-count">${notes.length}</span></div>
        ${noteActions(node)}
        ${paraGroup("Notes", notes)}
        ${paraGroup("Notebooks", linkedWith(node, ["notebook"]))}
        ${paraGroup("Areas", linkedWith(node, ["area"]))}
        ${
          notes.length || linkedWith(node).length
            ? ""
            : `<p class="hint">A note joins this topic when it links <code>[[${esc(node.title)}]]</code> — pick the topic in the note's editor.</p>`
        }
      </section>`;
  }

  if (NOTE_TYPES.includes(node.type)) {
    const notebooks = linkedWith(node, ["notebook"]);
    const topics = linkedWith(node, ["topic"]);
    const looseNotebook = String(meta.notebook ?? "").trim();
    const looseTopic = String(meta.topic ?? "").trim();
    if (!notebooks.length && !topics.length && !looseNotebook && !looseTopic) return "";
    return `<section class="panel para-panel" aria-labelledby="para-heading">
        <div class="panel-head"><h2 id="para-heading">Filed under</h2></div>
        <div class="pill-row">
          ${notebooks.map((other) => pillLink(other, "notebook")).join("")}
          ${topics.map((other) => pillLink(other, "topic")).join("")}
          ${!notebooks.length && looseNotebook ? paraPill(`notebook · ${looseNotebook}`) : ""}
          ${!topics.length && looseTopic ? paraPill(`topic · ${looseTopic}`) : ""}
        </div>
      </section>`;
  }

  return "";
}

export function renderNode(view, route) {
  const node = get(route.param);
  if (!node) {
    notFound(view, route.param);
    return;
  }
  if (route.query.get("edit") === "1") renderEditor(view, node);
  else renderReader(view, node);
}

function renderReader(view, node) {
  const inbound = backlinksOf(node);
  const outbound = outgoingLinks(node);
  const done = Boolean(node.meta?.done);
  const bodyHtml = renderBody(node.content, outbound, node.id);

  view.innerHTML = `
    <article>
      <header class="node-head">
        <div class="crumbs">
          <a href="#/home">Index</a>
          <span aria-hidden="true">/</span>
          <a href="#/search?type=${esc(node.type)}">${esc(TYPE_LABEL[node.type])}</a>
        </div>
        <h1 class="node-h1">${esc(node.title)}</h1>
        <div class="node-sub">
          <span class="badge"><span aria-hidden="true">${TYPE_MARK[node.type]}</span>${esc(TYPE_LABEL[node.type])}</span>
          <span>created ${esc(fmtDateTime(node.createdAt))}</span>
          <span>updated ${esc(fmtRelative(node.updatedAt))}</span>
          <span>${inbound.length} linked from</span>
          ${projectChip(node)}
          ${node.meta?.favorite === true ? paraPill("Favourite") : ""}
          ${node.meta?.archive === true ? paraPill("Archived") : ""}
        </div>
        ${node.tags.length ? `<div class="tag-row">${node.tags
          .map((tag) => `<button class="tag" type="button" data-tag="${esc(tag)}">#${esc(tag)}</button>`)
          .join("")}</div>` : ""}
        <div class="node-actions">
          <a class="btn btn-quiet btn-sm" href="#/node/${esc(node.id)}?edit=1">Edit</a>
          ${
            node.type === "task"
              ? `<button class="done-toggle" type="button" data-toggle-done aria-pressed="${done}">
                  <span aria-hidden="true">${done ? "✓" : "○"}</span>${done ? "Done" : "Mark done"}
                </button>`
              : ""
          }
          ${node.type === "project" ? areaPicker(node) : ""}
          <button class="btn btn-quiet btn-sm" type="button" data-delete-node>Delete</button>
        </div>
      </header>

      ${
        bodyHtml
          ? `<div class="prose">${bodyHtml}</div>`
          : `<p class="lede" style="color: var(--muted-2)">No body yet. Edit to add markdown, #tags and [[links]].</p>`
      }

      ${mediaPanel(node)}
      ${cinemaPanel(node)}
      ${booksPanel(node)}
      ${paraPanel(node)}

      <section class="panel" aria-labelledby="linked-from-heading">
        <div class="panel-head">
          <h2 id="linked-from-heading">Linked from</h2>
          <span class="count" style="color: var(--muted-2); font-family: var(--font-mono); font-size: 12px">${inbound.length}</span>
        </div>
        ${
          inbound.length
            ? `<div class="backlink-list">${inbound
                .map(
                  (other) => `<a class="backlink" href="#/node/${esc(other.id)}">
                    <span><span class="type-mark" style="display:inline-grid;vertical-align:middle;margin-right:8px" aria-hidden="true">${TYPE_MARK[other.type]}</span>${esc(other.title)}</span>
                    <span class="arrow" aria-hidden="true">→</span>
                  </a>`,
                )
                .join("")}</div>`
            : `<p class="hint">No other node links here yet. Write <code>[[${esc(node.title)}]]</code> inside another node and it will appear here automatically.</p>`
        }
      </section>

      ${
        outbound.length
          ? `<section class="panel" aria-labelledby="links-out-heading">
              <div class="panel-head">
                <h2 id="links-out-heading">Links out</h2>
                <span class="count" style="color: var(--muted-2); font-family: var(--font-mono); font-size: 12px">${outbound.length}</span>
              </div>
              <div class="backlink-list">${outbound
                .map((link) =>
                  link.node
                    ? `<a class="backlink" href="#/node/${esc(link.node.id)}"><span>${esc(link.title)}</span><span class="arrow" aria-hidden="true">→</span></a>`
                    : link.canCreate
                      ? `<button class="backlink" type="button" data-create-link="${esc(link.title)}" data-link-source="${esc(node.id)}"><span>${esc(link.title)} <span class="meta-text">· not created</span></span><span class="arrow" aria-hidden="true">+</span></button>`
                      : `<div class="backlink"><span>${esc(link.title)} <span class="meta-text">· unresolved</span></span></div>`,
                )
                .join("")}</div>
            </section>`
          : ""
      }
    </article>
  `;

  view.querySelector("[data-toggle-done]")?.addEventListener("click", () => {
    save({ id: node.id, meta: { ...node.meta, done: !done } });
  });

  view.querySelectorAll("[data-toggle-task]").forEach((button) => {
    button.addEventListener("click", () => {
      const task = get(button.dataset.toggleTask);
      if (!task) return;
      save({ id: task.id, meta: { ...task.meta, done: task.meta?.done !== true } });
    });
  });

  view.querySelector("[data-para-area]")?.addEventListener("change", (event) => {
    const current = linkedWith(node, ["area"])[0]?.title ?? "";
    const next = event.target.value;
    let content = node.content ?? "";
    if (current && current !== next) content = dropRelation(content, current);
    if (next) content = setRelation(content, next);
    save({ id: node.id, content });
    renderNode(view, { param: node.id, query: new URLSearchParams() });
  });

  view.querySelector("[data-new-note]")?.addEventListener("click", () => {
    window.dispatchEvent(new CustomEvent("sb:capture", { detail: { type: "note", relation: node.title } }));
  });

  view.querySelector("[data-link-note]")?.addEventListener("click", () => {
    const pick = view.querySelector("[data-note-pick]");
    const title = pick?.value ?? "";
    if (!title) {
      pick?.focus();
      return;
    }
    save({ id: node.id, content: setRelation(node.content, title) });
    renderNode(view, { param: node.id, query: new URLSearchParams() });
  });

  view.querySelector("[data-bulk-link]")?.addEventListener("click", () => openBulkSheet(view, node));

  wireMediaPanel(view, node);
  wireCinemaPanel(view, node);
  wireBooksPanel(view, node);

  view.querySelector("[data-delete-node]")?.addEventListener("click", () => {
    if (!window.confirm(`Delete “${node.title}”? Links to it from other nodes will show as unlinked mentions.`)) return;
    if (!remove(node.id)) {
      toast("Couldn't delete. Check browser storage and retry.");
      return;
    }
    go("/home");
  });
}

// ---------- bulk linker ----------

let bulkState = null;

const KIND_LABEL = { note: "Notes", resource: "Resources", project: "Projects" };

function bulkRow(item, checked) {
  const mark = TYPE_MARK[item.node.type] ?? "·";
  const snippet = String(item.node.content ?? "")
    .replace(/\[\[|\]\]/g, "")
    .replace(/#+\*[\[\]]/g, " ")
    .slice(0, 90);
  return `<label class="bulk-row">
      <input type="checkbox" data-bulk-id="${esc(item.node.id)}" ${checked ? "checked" : ""} />
      <span class="type-mark" aria-hidden="true">${esc(mark)}</span>
      <span class="bulk-row-text">
        <span class="bulk-row-title">${esc(item.node.title)}</span>
        ${snippet ? `<span class="bulk-row-sub">${esc(snippet)}</span>` : ""}
      </span>
      ${item.linked ? `<span class="bulk-row-linked">linked</span>` : ""}
    </label>`;
}

function paintBulkList() {
  const sheet = document.querySelector("[data-bulk-sheet]");
  if (!sheet) return;
  const query = sheet.querySelector("[data-bulk-search]")?.value ?? "";
  const chip = sheet.querySelector("[data-bulk-kind].is-active");
  const hideLinked = sheet.querySelector("[data-bulk-hide]")?.classList.contains("is-active") ?? false;
  const titleOnly = sheet.querySelector("[data-bulk-title-only]")?.classList.contains("is-active") ?? false;
  const kind = chip?.dataset.bulkKind ?? "all";
  const shown = bulkMatch(bulkState.candidates, { query, kind, hideLinked, titleOnly });
  const list = sheet.querySelector("[data-bulk-list]");
  const status = sheet.querySelector("[data-bulk-status]");
  list.innerHTML = shown.length
    ? shown.map((item) => bulkRow(item, bulkState.selected.has(item.node.id))).join("")
    : "";
  if (status) {
    status.textContent = shown.length
      ? ""
      : query.trim()
        ? `Nothing matches “${query.trim()}”.`
        : "Nothing left to link here.";
  }
  sheet.querySelector("[data-bulk-count-shown]").textContent = String(shown.length);
  syncBulkFooter();
}

function syncBulkFooter() {
  const sheet = document.querySelector("[data-bulk-sheet]");
  if (!sheet) return;
  const count = bulkState.selected.size;
  const button = sheet.querySelector("[data-bulk-apply]");
  button.textContent = `Link ${count} selected`;
  button.disabled = count === 0;
}

function closeBulkSheet() {
  if (!document.querySelector("[data-bulk-sheet]")) return;
  const target = bulkState?.returnFocus;
  bulkState = null;
  sweepBulkLayers();
  if (target && document.contains(target)) target.focus({ preventScroll: true });
}

function sweepBulkLayers() {
  for (const orphan of document.querySelectorAll(".sheet-layer.bulk-layer")) orphan.remove();
  if (!document.querySelector(".sheet-layer.bulk-layer")) document.body.style.overflow = "";
}

function openBulkSheet(view, node) {
  const nodes = all();
  const contents = contentsSources(nodes, node);
  bulkState = {
    node,
    nodes,
    contents,
    candidates: bulkCandidates(node, nodes),
    selected: new Set(),
    returnFocus: view.querySelector("[data-bulk-link]"),
  };

  const layer = document.createElement("div");
  layer.className = "sheet-layer bulk-layer";
  layer.innerHTML = `
    <div class="sheet-backdrop" data-bulk-dismiss></div>
    <div class="sheet bulk-sheet" data-bulk-sheet role="dialog" aria-modal="true" aria-label="Bulk link into ${esc(node.title)}">
      <div class="sheet-grab" aria-hidden="true"></div>
      <div class="sheet-head">
        <h2>Bulk link into ${esc(node.title)}</h2>
        <button class="btn btn-quiet btn-sm" type="button" data-bulk-dismiss>Close</button>
      </div>
      ${
        contents.length
          ? `<label class="bulk-contents">
        <span class="bulk-contents-label">Select from a Contents note…</span>
        <select class="select" data-bulk-contents aria-label="Select every note linked from a Contents page">
          <option value="">— none —</option>
          ${contents
            .map(
              (source) =>
                `<option value="${esc(source.node.id)}">${esc(contentsLabel(source))}</option>`,
            )
            .join("")}
        </select>
        <span class="hint" data-bulk-contents-note hidden></span>
      </label>`
          : ""
      }
      <input
        class="input"
        type="search"
        data-bulk-search
        autocomplete="off"
        spellcheck="false"
        placeholder="Search titles"
        aria-label="Search candidates"
      />
      <div class="bulk-chips" role="group" aria-label="Filter by kind">
        <button class="chip is-active" type="button" data-bulk-kind="all">All</button>
        <button class="chip" type="button" data-bulk-kind="note">Notes</button>
        <button class="chip" type="button" data-bulk-kind="resource">Resources</button>
        ${node.type === "area" ? `<button class="chip" type="button" data-bulk-kind="project">Projects</button>` : ""}
        <button class="chip is-active" type="button" data-bulk-hide aria-pressed="true">Hide linked</button>
        <button class="chip is-active" type="button" data-bulk-title-only aria-pressed="true">Title only</button>
      </div>
      <div class="bulk-bar">
        <span class="hint" data-bulk-status></span>
        <span class="hint"><span data-bulk-count-shown>0</span> shown</span>
      </div>
      <div class="bulk-list" data-bulk-list></div>
      <div class="bulk-bar">
        <button class="btn btn-quiet btn-sm" type="button" data-bulk-all>Select all shown</button>
        <button class="btn btn-quiet btn-sm" type="button" data-bulk-clear>Clear</button>
      </div>
      <div class="bulk-foot">
        <button class="btn btn-quiet" type="button" data-bulk-dismiss>Cancel</button>
        <button class="btn btn-primary" type="button" data-bulk-apply disabled>Link 0 selected</button>
      </div>
    </div>`;
  sweepBulkLayers();
  document.body.appendChild(layer);
  document.body.style.overflow = "hidden";
  paintBulkList();

  layer.querySelector("[data-bulk-search]").addEventListener(
    "input",
    debounce(() => paintBulkList(), 120),
  );
  layer.querySelectorAll("[data-bulk-kind]").forEach((chip) => {
    chip.addEventListener("click", () => {
      layer.querySelectorAll("[data-bulk-kind]").forEach((other) => other.classList.remove("is-active"));
      chip.classList.add("is-active");
      paintBulkList();
    });
  });
  layer.querySelector("[data-bulk-hide]").addEventListener("click", (event) => {
    const chip = event.currentTarget;
    chip.classList.toggle("is-active");
    chip.setAttribute("aria-pressed", chip.classList.contains("is-active") ? "true" : "false");
    paintBulkList();
  });
  layer.querySelector("[data-bulk-title-only]").addEventListener("click", (event) => {
    const chip = event.currentTarget;
    chip.classList.toggle("is-active");
    const on = chip.classList.contains("is-active");
    chip.setAttribute("aria-pressed", on ? "true" : "false");
    layer.querySelector("[data-bulk-search]").placeholder = on ? "Search titles" : "Search titles, text, #tags";
    paintBulkList();
  });
  layer.querySelector("[data-bulk-contents]")?.addEventListener("change", (event) => {
    const source = bulkState.contents.find((item) => item.node.id === event.currentTarget.value);
    const note = layer.querySelector("[data-bulk-contents-note]");
    if (!source) {
      note.hidden = true;
      note.textContent = "";
      return;
    }
    const { ids, missing } = contentsSelection(source.node, bulkState.candidates, bulkState.nodes);
    for (const id of ids) bulkState.selected.add(id);
    note.hidden = false;
    note.textContent = `Selected ${ids.length} of ${source.linkCount} from ${source.node.title}${
      missing.length ? `; ${missing.length} link target${missing.length === 1 ? " is" : "s are"} not linkable here` : ""
    }.`;
    paintBulkList();
  });
  layer.querySelector("[data-bulk-list]").addEventListener("change", (event) => {
    const box = event.target.closest("[data-bulk-id]");
    if (!box) return;
    if (box.checked) bulkState.selected.add(box.dataset.bulkId);
    else bulkState.selected.delete(box.dataset.bulkId);
    syncBulkFooter();
  });
  layer.querySelector("[data-bulk-all]").addEventListener("click", () => {
    const query = layer.querySelector("[data-bulk-search]")?.value ?? "";
    const chip = layer.querySelector("[data-bulk-kind].is-active");
    const hideLinked = layer.querySelector("[data-bulk-hide]")?.classList.contains("is-active") ?? false;
    const titleOnly = layer.querySelector("[data-bulk-title-only]")?.classList.contains("is-active") ?? false;
    for (const item of bulkMatch(bulkState.candidates, {
      query,
      kind: chip?.dataset.bulkKind ?? "all",
      hideLinked,
      titleOnly,
    })) {
      bulkState.selected.add(item.node.id);
    }
    paintBulkList();
  });
  layer.querySelector("[data-bulk-clear]").addEventListener("click", () => {
    bulkState.selected.clear();
    const pick = layer.querySelector("[data-bulk-contents]");
    const note = layer.querySelector("[data-bulk-contents-note]");
    if (pick) pick.value = "";
    if (note) {
      note.hidden = true;
      note.textContent = "";
    }
    paintBulkList();
  });
  layer.querySelectorAll("[data-bulk-dismiss]").forEach((button) => {
    button.addEventListener("click", closeBulkSheet);
  });
  layer.querySelector("[data-bulk-apply]").addEventListener("click", () => {
    const selected = [...bulkState.selected].map((id) => get(id)).filter(Boolean);
    const updates = bulkLinkUpdates(node, selected, all());
    for (const update of updates) save(update, { silent: true });
    const ok = updates.length ? flush() : true;
    closeBulkSheet();
    if (!ok) toast("Storage is full — the links did not save. Free some space and retry.");
    else toast(updates.length ? `Linked ${selected.length} into ${node.title}` : "Already linked");
    renderNode(view, { param: node.id, query: new URLSearchParams() });
  });
  layer.addEventListener("mousedown", (event) => {
    if (event.target === layer) closeBulkSheet();
  });
  layer.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeBulkSheet();
  });
  requestAnimationFrame(() => layer.querySelector("[data-bulk-search]")?.focus({ preventScroll: true }));
  window.addEventListener(
    "hashchange",
    () => {
      sweepBulkLayers();
      if (bulkState) {
        const target = bulkState.returnFocus;
        bulkState = null;
        if (target && document.contains(target)) target.focus({ preventScroll: true });
      }
    },
    { once: true },
  );
}

// Keep failure state only for the mounted form. Leaving the editor or
// deleting the node discards that form and its draft.
const failedEditors = new WeakMap();
const SAVE_FAILED_MESSAGE =
  "Couldn't save — storage is full or blocked. Your changes are kept; try again.";

function captureEditorDraft(view) {
  const form = view.querySelector("#node-editor");
  if (!form) return null;
  const values = [...form.querySelectorAll("input, select, textarea")]
    .filter((element) => element.id)
    .map((element) => ({
      id: element.id,
      type: element.type ?? "",
      value: element.value,
      checked: Boolean(element.checked),
    }));
  const doc = form.ownerDocument ?? (typeof document !== "undefined" ? document : null);
  const active = doc?.activeElement ?? null;
  const focus = active && active.id && form.contains?.(active) ? active.id : null;
  const selection =
    focus && typeof active.selectionStart === "number"
      ? { start: active.selectionStart, end: active.selectionEnd }
      : null;
  return { values, focus, selection, draftId: failedEditors.get(form)?.draftId };
}

function applyEditorFailure(view, node, draft) {
  const form = view.querySelector("#node-editor");
  if (!form || !draft) return;
  failedEditors.set(form, { id: node.id, draftId: draft.draftId });
  for (const entry of draft.values) {
    const element = view.querySelector(`#${entry.id}`);
    if (!element) continue;
    if (entry.type === "checkbox" || entry.type === "radio") {
      element.checked = entry.checked;
    } else if (element.value !== entry.value) {
      element.value = entry.value;
      if (entry.id === "ed-type") element.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }
  const titleInput = view.querySelector("#ed-title");
  const titleError = view.querySelector("#title-error");
  titleInput?.removeAttribute("aria-invalid");
  if (titleError) {
    titleError.textContent = SAVE_FAILED_MESSAGE;
    titleError.hidden = false;
  }
  const target = draft.focus ? view.querySelector(`#${draft.focus}`) : null;
  if (target) {
    if (draft.selection && typeof target.setSelectionRange === "function") {
      target.setSelectionRange(draft.selection.start, draft.selection.end);
    }
    target.focus();
  }
}

function renderEditor(view, node) {
  // Read the live controls just before replacing them, including any typing
  // or selection changes since the last failed submission.
  const previousForm = view.querySelector("#node-editor");
  const pendingDraft = failedEditors.get(previousForm)?.id === node.id ? captureEditorDraft(view) : null;
  const suggestions = all().filter((other) => other.id !== node.id);

  view.innerHTML = `
    <form class="editor" id="node-editor" novalidate>
      <div class="crumbs"><a href="#/node/${esc(node.id)}">← ${esc(node.title)}</a></div>
      <h1 class="page-title">Edit node</h1>
      <div class="field">
        <label class="label" for="ed-title">Title</label>
        <input class="input" id="ed-title" value="${esc(node.title)}" maxlength="140" required />
        <span class="hint" id="title-error" hidden style="color: var(--danger)">Give it a title so it can be linked.</span>
      </div>
      <div class="editor-row">
        <div class="field">
          <label class="label" for="ed-type">Type</label>
          <select class="select" id="ed-type">
            ${TYPES.map(
              (type) =>
                `<option value="${type}"${type === node.type ? " selected" : ""}>${TYPE_LABEL[type]}</option>`,
            ).join("")}
          </select>
        </div>
        <div class="field">
          <label class="label" for="ed-tags">Tags</label>
          <input class="input" id="ed-tags" value="${esc(node.tags.join(" "))}" placeholder="mindset writing" />
          <span class="hint">Space separated, no #. Tags written in the body are added too.</span>
        </div>
      </div>
      <div class="field">
        <label class="label" for="ed-content">Content</label>
        <div class="composer">
          <textarea class="textarea" id="ed-content" rows="12" spellcheck="true">${esc(node.content)}</textarea>
          <div class="autocomplete" id="link-autocomplete" role="listbox" aria-label="Link suggestions" hidden></div>
        </div>
        <span class="hint">Markdown-lite: <code>**bold**</code>, <code>- list</code>, <code>#tag</code>, and <code>[[another node]]</code> to link.</span>
      </div>
      ${editorParaSection(node)}
      ${editorMediaSection(node)}
      ${editorCinemaSection(node)}
      ${editorBooksSection(node)}
      <div class="editor-actions">
        <button class="btn btn-primary" type="submit">Save changes</button>
        <a class="btn btn-quiet" href="#/node/${esc(node.id)}">Cancel</a>
        <span class="spacer"></span>
        <button class="btn btn-danger" type="button" data-delete-node>Delete</button>
      </div>
    </form>
  `;

  const titleInput = view.querySelector("#ed-title");
  const titleError = view.querySelector("#title-error");
  const typeSelect = view.querySelector("#ed-type");
  const tagsInput = view.querySelector("#ed-tags");
  const textarea = view.querySelector("#ed-content");
  const listbox = view.querySelector("#link-autocomplete");

  let items = [];
  let activeIndex = 0;
  let range = null;

  function closeAutocomplete() {
    listbox.hidden = true;
    listbox.innerHTML = "";
    items = [];
    range = null;
  }

  function paintAutocomplete() {
    if (!items.length) {
      closeAutocomplete();
      return;
    }
    listbox.innerHTML = items
      .map(
        (item, index) =>
          `<button type="button" role="option" aria-selected="${index === activeIndex}" data-ac-index="${index}">
            <span>${esc(item.title)}</span>
            <span class="ac-key">${item.create ? "new" : "link"}</span>
          </button>`,
      )
      .join("");
    listbox.hidden = false;
  }

  function updateAutocomplete() {
    const before = textarea.value.slice(0, textarea.selectionStart);
    const match = /\[\[([^[\]\n]{0,60})$/.exec(before);
    if (!match) {
      closeAutocomplete();
      return;
    }
    const fragment = match[1].trim().toLowerCase();
    range = {
      start: textarea.selectionStart - match[0].length,
      end: textarea.selectionStart,
    };
    const found = suggestions
      .filter((other) => !fragment || other.title.toLowerCase().includes(fragment))
      .slice(0, 6)
      .map((other) => ({ title: other.title, create: false }));
    const fragmentTitle = match[1].trim();
    if (fragmentTitle && !suggestions.some((other) => other.title.toLowerCase() === fragmentTitle.toLowerCase())) {
      found.push({ title: fragmentTitle, create: true });
    }
    items = found;
    activeIndex = 0;
    paintAutocomplete();
  }

  function applySuggestion(index) {
    const item = items[index];
    if (!item || !range) return;
    const text = `[[${item.title}]]`;
    const value = textarea.value;
    const caret = range.start + text.length;
    textarea.value = value.slice(0, range.start) + text + value.slice(range.end);
    textarea.setSelectionRange(caret, caret);
    textarea.focus();
    closeAutocomplete();
  }

  textarea.addEventListener("input", updateAutocomplete);
  textarea.addEventListener("click", updateAutocomplete);
  textarea.addEventListener("blur", () => setTimeout(closeAutocomplete, 120));

  textarea.addEventListener("keydown", (event) => {
    if (listbox.hidden || !items.length) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      activeIndex = (activeIndex + 1) % items.length;
      paintAutocomplete();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      activeIndex = (activeIndex - 1 + items.length) % items.length;
      paintAutocomplete();
    } else if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      applySuggestion(activeIndex);
    } else if (event.key === "Escape") {
      event.preventDefault();
      closeAutocomplete();
    }
  });

  listbox.addEventListener("mousedown", (event) => {
    const button = event.target.closest("[data-ac-index]");
    if (!button) return;
    event.preventDefault();
    applySuggestion(Number(button.dataset.acIndex));
  });

  const readMediaMeta = wireEditorMedia(view, node);
  wireEditorPara(view, node);
  wireCinemaEditor(view, typeSelect, node);
  wireBooksEditor(view, typeSelect);

  view.querySelector("#node-editor").addEventListener("submit", (event) => {
    event.preventDefault();
    const title = titleInput.value.trim();
    if (!title) {
      titleInput.setAttribute("aria-invalid", "true");
      titleError.hidden = false;
      titleInput.focus();
      return;
    }
    titleInput.removeAttribute("aria-invalid");
    const draft = captureEditorDraft(view);
    const tags = tagsInput.value
      .split(/[\s,]+/)
      .map((tag) => tag.replace(/^#/, "").trim().toLowerCase())
      .filter(Boolean);
    const nextType = typeSelect.value;
    const mediaMeta = MEDIA_TYPES.has(nextType) ? readMediaMeta() : {};
    const result = saveDetailed({
      id: node.id,
      title,
      type: nextType,
      content: relationPatch(textarea.value, view, node),
      tags,
      meta: {
        ...node.meta,
        ...mediaMeta,
        ...(isCinemaType(nextType) ? readCinemaMeta(view, node) : {}),
        ...(nextType === "book" ? readBooksMeta(view) : {}),
        ...readParaMeta(view, nextType),
      },
    }, { draftId: draft?.draftId });
    // Persistence first: saveDetailed refuses to mutate memory when storage
    // rejects the write, so a failed save emits nothing and sync never sees
    // it. The failed attempt's draft is kept; the next submission retries it
    // without allocating a new record id.
    if (!result.ok) {
      // Storage refused the write: save() may have triggered a re-render, so
      // re-apply the draft and error to the editor currently in the view.
      if (draft && result.draftId) draft.draftId = result.draftId;
      applyEditorFailure(view, node, draft);
      return;
    }
    failedEditors.delete(view.querySelector("#node-editor"));
    go(`/node/${result.node.id}`);
  });

  view.querySelector("[data-delete-node]").addEventListener("click", () => {
    if (!window.confirm(`Delete “${node.title}”? This cannot be undone.`)) return;
    if (!remove(node.id)) {
      toast("Couldn't delete. Check browser storage and retry.");
      return;
    }
    go("/home");
  });

  if (pendingDraft) applyEditorFailure(view, node, pendingDraft);
}
