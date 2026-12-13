import { all, save } from "../store.js";
import { TYPE_MARK } from "../parser.js";
import { emptyState } from "../rows.js";
import { esc } from "../util.js";
import {
  PLAYLIST_MOODS,
  hubPlaylists,
  isPlaylistPlayable,
  moodCount,
  moodFacets,
  moodGradient,
  moodTagsOf,
  playlistByRef,
} from "../playlists-lib.js";

// `#/playlists` is the YouTube Music hub: a search box, mood pills, and 16:9
// cover cards. `#/playlists/:id` is one playlist with its embedded player and an
// editable notes/lyrics area. `#/shelves` lands here too, so old links keep
// working without a redirect.

const ADD_ATTR = `data-open-media data-open-media-group="link"`;
const ADD_LABEL = "+ Add Playlist";

const moodPill = (mood) => `<button class="pill-mood" type="button" data-mood="${esc(mood)}">${esc(mood)}</button>`;

function card(node) {
  const meta = node.meta ?? {};
  const moods = moodTagsOf(node);
  const art = String(meta.thumb ?? "").trim();
  const badge = moods[0] ?? "";
  return `<a class="playlist-card" href="#/playlists/${esc(node.id)}" aria-label="${esc(node.title)}${badge ? ` — ${esc(badge)}` : ""}">
      <span class="playlist-art"${
        art ? "" : ` style="background:${esc(moodGradient(badge))}"`
      } aria-hidden="true">
        ${art ? `<img src="${esc(art)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" />` : ""}
        ${
          isPlaylistPlayable(node)
            ? `<span class="playlist-play" aria-hidden="true">▶</span>`
            : `<span class="playlist-play is-mark" aria-hidden="true">${TYPE_MARK.playlist}</span>`
        }
      </span>
      <span class="playlist-body">
        <span class="playlist-title">${esc(node.title)}</span>
        <span class="playlist-moods">
          ${moods.slice(0, 3).map((mood) => `<span class="chip chip-mood" data-mood-name="${esc(mood)}">${esc(mood)}</span>`).join("")}
          ${meta.language ? `<span class="chip chip-lang">${esc(meta.language)}</span>` : ""}
        </span>
      </span>
    </a>`;
}

function pillsHtml(active) {
  const moods = moodFacets(all());
  return `<div class="cinema-pills playlist-pills" role="tablist" aria-label="Filter by mood">
      <button class="pill-mood${active ? "" : " is-on"}" type="button" data-mood="">All</button>
      ${moods.map((mood) => `<button class="pill-mood${mood === active ? " is-on" : ""}" type="button" data-mood="${esc(
        mood,
      )}">${esc(mood)} <span class="pill-count">${moodCount(all(), mood)}</span></button>`).join("")}
    </div>`;
}

function notFound(view) {
  view.innerHTML = `
    <header class="cinema-head">
      <a class="cinema-back" href="#/playlists"><span aria-hidden="true">←</span> Playlists</a>
      <div class="section-head"><h2>Playlist not found</h2></div>
    </header>
    <p class="cinema-note">No playlist lives at this address. <a href="#/playlists">Back to Playlists</a>.</p>`;
}

// The detail page's editor: notes/lyrics save like any other meta edit, so sync
// treats it as an ordinary field.
function notesArea(node) {
  return `<div class="playlist-notes">
      <label class="label" for="pl-notes">Notes · lyrics · context</label>
      <textarea class="input" id="pl-notes" rows="7" maxlength="4000"
        placeholder="Favourite lyrics, standout tracks, the film or memory this playlist is tied to…">${esc(
          node.meta?.notes ?? "",
        )}</textarea>
      <p class="hint" id="pl-notes-hint" role="status"></p>
    </div>`;
}

function renderHub(view, route) {
  const nodes = all();
  const state = { mood: route.query.get("mood") ?? "", q: route.query.get("q") ?? "" };
  const total = nodes.filter((node) => node.type === "playlist").length;

  view.innerHTML = `
    <header class="cinema-head">
      <div class="section-head">
        <h2>Playlists</h2>
        <span class="count" id="pl-count">${total} ${total === 1 ? "playlist" : "playlists"}</span>
      </div>
      <div class="cinema-head-actions">
        <button class="btn btn-primary" type="button" ${ADD_ATTR}>${ADD_LABEL}</button>
      </div>
    </header>
    <div class="cinema-search">
      <input id="pl-q" type="search" value="${esc(state.q)}" placeholder="Search playlists, moods, languages or notes"
        aria-label="Search playlists" autocomplete="off" />
    </div>
    <div id="pl-pills"></div>
    <div id="pl-body"></div>`;

  const pills = view.querySelector("#pl-pills");
  const body = view.querySelector("#pl-body");
  const count = view.querySelector("#pl-count");
  const input = view.querySelector("#pl-q");

  const drawPills = () => {
    pills.innerHTML = pillsHtml(state.mood);
  };

  const draw = () => {
    const shown = hubPlaylists(nodes, state);
    count.textContent = `${shown.length} ${shown.length === 1 ? "playlist" : "playlists"}`;
    body.innerHTML = shown.length
      ? `<div class="playlists-grid">${shown.map(card).join("")}</div>`
      : nodes.some((node) => node.type === "playlist")
        ? emptyState({
            title: "Nothing matches",
            body: `No playlist matches ${[state.q && `“${state.q}”`, state.mood].filter(Boolean).join(" in ") || "that filter"}.`,
          })
        : emptyState({
            title: "No playlists yet",
            body: "Paste a YouTube or YT Music link and it becomes a card here, playable on its own page.",
            actionLabel: ADD_LABEL,
            actionAttr: ADD_ATTR,
          });
  };

  pills.addEventListener("click", (event) => {
    const button = event.target.closest("[data-mood]");
    if (!button) return;
    state.mood = button.dataset.mood;
    const search = new URLSearchParams();
    if (state.mood) search.set("mood", state.mood);
    if (state.q) search.set("q", state.q);
    history.replaceState(null, "", `#/playlists${search.toString() ? `?${search}` : ""}`);
    drawPills();
    draw();
  });

  input.addEventListener("input", () => {
    state.q = input.value.trim();
    draw();
  });

  drawPills();
  draw();
}

function renderDetail(view, route, node) {
  const meta = node.meta ?? {};
  const moods = moodTagsOf(node);
  const art = String(meta.thumb ?? "").trim();

  view.innerHTML = `
    <header class="cinema-head">
      <a class="cinema-back" href="#/playlists"><span aria-hidden="true">←</span> Playlists</a>
      <div class="section-head">
        <h2>${esc(node.title)}</h2>
        <span class="count">${esc(meta.provider ?? "Playlist")}</span>
      </div>
      <div class="cinema-head-actions">
        ${
          meta.appUrl || meta.sourceUrl
            ? `<a class="btn btn-primary" href="${esc(meta.appUrl || meta.sourceUrl)}" target="_blank" rel="noopener noreferrer">Open in YT Music ↗</a>`
            : ""
        }
      </div>
    </header>
    <div class="playlist-tags">
      ${moods.map((mood) => `<span class="chip chip-mood" data-mood-name="${esc(mood)}">${esc(mood)}</span>`).join("")}
      ${meta.language ? `<span class="chip chip-lang">${esc(meta.language)}</span>` : ""}
    </div>
    ${
      meta.embedUrl
        ? `<div class="media-player playlist-player"><iframe src="${esc(meta.embedUrl)}" title="${esc(
            node.title,
          )} player" loading="lazy" allow="autoplay; encrypted-media; picture-in-picture" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe></div>`
        : art
          ? `<span class="playlist-hero" aria-hidden="true"><img src="${esc(art)}" alt="" referrerpolicy="no-referrer" /></span>`
          : ""
    }
    ${
      meta.sourceUrl
        ? `<p class="cinema-note">Source: <a href="${esc(meta.sourceUrl)}" target="_blank" rel="noopener noreferrer">${esc(
            meta.sourceUrl,
          )}</a></p>`
        : ""
    }
    ${notesArea(node)}`;

  const notes = view.querySelector("#pl-notes");
  const hint = view.querySelector("#pl-notes-hint");
  let timer = null;
  notes.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      save({ id: node.id, meta: { ...(node.meta ?? {}), notes: notes.value } });
      hint.textContent = "Saved";
      setTimeout(() => {
        if (hint.isConnected) hint.textContent = "";
      }, 1500);
    }, 600);
  });
}

export function renderPlaylists(view, route) {
  const ref = route.segments?.[1];
  if (ref) {
    const node = playlistByRef(all(), ref);
    if (!node) notFound(view);
    else renderDetail(view, route, node);
    return;
  }
  renderHub(view, route);
}
