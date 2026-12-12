import { all, backlinksOf, get, outgoingLinks, remove, save } from "../store.js";
import { renderBody, TYPES, TYPE_LABEL, TYPE_MARK } from "../parser.js";
import { MEDIA_CATALOG, MEDIA_TYPES as MEDIA_TYPE_LIST } from "../catalog.js";
import { emptyState } from "../rows.js";
import { esc, fmtDateTime, fmtRelative, toast } from "../util.js";
import { go } from "../router.js";
import {
  bookMeta,
  debounce,
  hasTmdbKey,
  MediaError,
  movieMeta,
  parseMediaUrl,
  playlistMeta,
  searchBooks,
  searchTmdb,
  tmdbDetail,
} from "../media.js";

function titleMap() {
  const map = new Map();
  for (const node of all()) map.set(node.title.trim().toLowerCase(), node);
  return map;
}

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
  books: { label: "Find on Open Library", placeholder: "Book title or author" },
  playlist: { label: "Paste a link", placeholder: "https://youtube.com/watch?v=…" },
};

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
      provider: meta.provider ?? "",
      sourceUrl: meta.sourceUrl ?? "",
      embedUrl: meta.embedUrl ?? "",
      thumb: meta.thumb ?? "",
    };
  }

  function readMeta() {
    const rating = ratingSelect.value ? Number(ratingSelect.value) : null;
    const notes = notesInput.value.trim();
    return { ...baseMeta(), ...(pick ?? {}), rating, notes };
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
      hint.innerHTML = parsed
        ? "Link recognised — the player is attached below."
        : query
          ? "That is not a YouTube or Spotify link yet. Paste the full URL from the share menu."
          : "Paste a YouTube or Spotify link and it becomes a player on the node.";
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
      const list = mode === "tmdb" ? await searchTmdb(query, controller.signal) : await searchBooks(query, controller.signal);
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
            ? "Open Library needs no key. Pick a result for the cover, author and year."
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
  const bodyHtml = renderBody(node.content, titleMap());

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
          <button class="btn btn-quiet btn-sm" type="button" data-delete-node>Delete</button>
        </div>
      </header>

      ${
        bodyHtml
          ? `<div class="prose">${bodyHtml}</div>`
          : `<p class="lede" style="color: var(--muted-2)">No body yet. Edit to add markdown, #tags and [[links]].</p>`
      }

      ${mediaPanel(node)}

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
                    : `<button class="backlink" type="button" data-create-link="${esc(link.title)}"><span>${esc(link.title)} <span class="meta-text">· not created</span></span><span class="arrow" aria-hidden="true">+</span></button>`,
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

  wireMediaPanel(view, node);

  view.querySelector("[data-delete-node]")?.addEventListener("click", () => {
    if (!window.confirm(`Delete “${node.title}”? Links to it from other nodes will show as unlinked mentions.`)) return;
    remove(node.id);
    go("/home");
  });
}

function renderEditor(view, node) {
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
      ${editorMediaSection(node)}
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
    const tags = tagsInput.value
      .split(/[\s,]+/)
      .map((tag) => tag.replace(/^#/, "").trim().toLowerCase())
      .filter(Boolean);
    const saved = save({
      id: node.id,
      title,
      type: typeSelect.value,
      content: textarea.value,
      tags,
      meta: readMediaMeta(),
    });
    go(`/node/${saved.id}`);
  });

  view.querySelector("[data-delete-node]").addEventListener("click", () => {
    if (!window.confirm(`Delete “${node.title}”? This cannot be undone.`)) return;
    remove(node.id);
    go("/home");
  });
}
