import { all, save } from "../store.js";
import { TYPE_MARK } from "../parser.js";
import { emptyState } from "../rows.js";
import { esc } from "../util.js";
import { MediaError, fetchYouTubePlaylist, hasYoutubeKey } from "../media.js";
import {
  filterTracks,
  hubPlaylists,
  hubSections,
  isPlaylistHubSection,
  isPlaylistPlayable,
  moodGradient,
  moodTagsOf,
  musicDirectorsOf,
  playlistAppUrl,
  playlistByRef,
  playlistListId,
  playlistOf,
  playlistSubHref,
  playlistSubPage,
  playlistTracksOf,
  singersOf,
  syncedLabel,
  trackAppUrl,
  trackCountLabel,
} from "../playlists-lib.js";

// `#/playlists` is the YouTube Music hub: a search box over cover-card sections
// for moods, languages, directors and singers. `#/playlists/<axis>/<slug>` (and
// `#/playlists/all`) is one category; `#/playlists/:id` is one playlist: a cover
// hero that launches YT Music, plus an editable notes/lyrics area.

const ADD_ATTR = `data-open-media data-open-media-group="link"`;
const ADD_LABEL = "+ Add Playlist";

const countLabel = (n) => `${n} ${n === 1 ? "playlist" : "playlists"}`;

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

// A hub card is a category, not a playlist: a collage of up to three covers
// behind a gradient, with the name and how many playlists live inside.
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
  return `<a class="hub-card" href="${esc(
    playlistSubHref({ kind: section.key, path: section.path, slug: entry.slug }),
  )}" data-axis="${esc(section.key)}" data-layout="${esc(section.layout ?? "compact")}"${
    section.key === "mood" ? ` data-mood="${esc(entry.value)}"` : ""
  }>
      ${artHtml}
      <span class="hub-shade" aria-hidden="true"></span>
      <span class="hub-body">
        <span class="hub-name">${esc(entry.name)}</span>
        <span class="hub-count">${entry.count}</span>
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
  return `<section class="hub-section" aria-labelledby="pl-hub-${esc(section.key)}" data-axis="${esc(section.key)}">
      <div class="hub-head">
        <h3 id="pl-hub-${esc(section.key)}">${esc(section.label)}</h3>
        <span class="count">${section.total}</span>
        ${more}
      </div>
      <div class="hub-grid" data-layout="${esc(section.layout ?? "compact")}">${section.cards
        .map((entry) => hubCardHtml(section, entry))
        .join("")}</div>
    </section>`;
}

function hubBodyHtml(nodes, expanded) {
  if (!playlistOf(nodes).length) {
    return emptyState({
      title: "No playlists yet",
      body: "Paste a YouTube or YT Music link and it becomes a card here, playable on its own page.",
      actionLabel: ADD_LABEL,
      actionAttr: ADD_ATTR,
    });
  }
  return hubSections(nodes, { expanded })
    .filter((section) => section.cards.length)
    .map(hubSectionHtml)
    .join("");
}

function notFound(view) {
  view.innerHTML = `
    <header class="cinema-head">
      <a class="cinema-back" href="#/playlists"><span aria-hidden="true">←</span> Playlists</a>
      <div class="section-head"><h2>Playlist not found</h2></div>
    </header>
    <p class="cinema-note">No playlist lives at this address. <a href="#/playlists">Back to Playlists</a>.</p>`;
}

function categoryNotFound(view) {
  view.innerHTML = `
    <header class="cinema-head">
      <a class="cinema-back" href="#/playlists"><span aria-hidden="true">←</span> Playlists</a>
      <div class="section-head"><h2>Category not found</h2></div>
      <div class="cinema-head-actions"><button class="btn btn-primary" type="button" ${ADD_ATTR}>${ADD_LABEL}</button></div>
    </header>
    <p class="cinema-note">No category lives at this address. <a href="#/playlists">Back to Playlists</a>.</p>`;
}

// The detail page's editor: notes/lyrics save like any other meta edit, so sync
// treats it as an ordinary field.
function notesArea(node) {
  return `<div class="playlist-notes">
      <label class="label" for="pl-notes">Notes · lyrics · context</label>
      <textarea class="input" id="pl-notes" rows="10" maxlength="4000"
        placeholder="Favourite lyrics, standout tracks, the film or memory this playlist is tied to…">${esc(
          node.meta?.notes ?? "",
        )}</textarea>
      <p class="hint" id="pl-notes-hint" role="status"></p>
    </div>`;
}

function renderHub(view, route) {
  const nodes = all();
  const state = { q: route.query.get("q") ?? "" };
  const total = playlistOf(nodes).length;
  const expanded = {};

  view.innerHTML = `
    <header class="cinema-head">
      <div class="section-head">
        <h2>Playlists</h2>
        <span class="count" id="pl-count">${countLabel(total)}</span>
      </div>
      <div class="cinema-head-actions">
        <button class="btn btn-primary" type="button" ${ADD_ATTR}>${ADD_LABEL}</button>
      </div>
    </header>
    <div class="cinema-search">
      <input id="pl-q" type="search" value="${esc(state.q)}" placeholder="Search playlists, moods, languages or notes"
        aria-label="Search playlists" autocomplete="off" />
    </div>
    <div id="pl-body"></div>`;

  const body = view.querySelector("#pl-body");
  const count = view.querySelector("#pl-count");
  const input = view.querySelector("#pl-q");

  const draw = () => {
    if (!state.q) {
      count.textContent = countLabel(total);
      body.innerHTML = hubBodyHtml(nodes, expanded);
      return;
    }
    const shown = hubPlaylists(nodes, { q: state.q });
    count.textContent = countLabel(shown.length);
    body.innerHTML = shown.length
      ? `<div class="cinema-results-head"><p class="results-line">${shown.length} of ${total} playlists match “${esc(
          state.q,
        )}”</p></div><div class="playlists-grid">${shown.map(card).join("")}</div>`
      : emptyState({
          title: "Nothing matches",
          body: `No playlist matches “${state.q}”. Try a mood, a language, a director or a singer.`,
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
    history.replaceState(null, "", state.q ? `#/playlists?q=${encodeURIComponent(state.q)}` : "#/playlists");
    draw();
  });

  draw();
}

// One category: the same 16:9 playlist cards as the search results, filtered by
// the axis the URL names, with its own search kept in the URL so the page can be
// shared or reloaded mid-search.
function renderSubPage(view, route) {
  const nodes = all();
  const [kind, slug] = [route.segments[1], route.segments[2]];
  const state = { q: route.query.get("q") ?? "" };
  const page = playlistSubPage(nodes, kind, slug);

  if (!page) {
    categoryNotFound(view);
    return;
  }

  view.innerHTML = `
    <header class="cinema-head">
      <a class="cinema-back" href="#/playlists"><span aria-hidden="true">←</span> Playlists</a>
      <div class="section-head">
        <h2>${esc(page.name)}</h2>
        <span class="count" id="pl-count"></span>
      </div>
      <div class="cinema-head-actions">
        <button class="btn btn-primary" type="button" ${ADD_ATTR}>${ADD_LABEL}</button>
      </div>
    </header>
    <div class="cinema-subbar">
      <div class="cinema-search">
        <input id="pl-q" type="search" value="${esc(state.q)}" placeholder="Search in ${esc(
          page.name.toLowerCase(),
        )}" aria-label="Search within ${esc(page.name)}" autocomplete="off" />
      </div>
    </div>
    <div id="pl-body"></div>`;

  const body = view.querySelector("#pl-body");
  const count = view.querySelector("#pl-count");
  const input = view.querySelector("#pl-q");

  const draw = () => {
    const shown = hubPlaylists(nodes, { axis: page.kind, value: page.value, q: state.q });
    count.textContent = state.q ? `${shown.length} of ${page.count} playlists` : countLabel(page.count);
    body.innerHTML = shown.length
      ? `<div class="playlists-grid">${shown.map(card).join("")}</div>`
      : state.q
        ? emptyState({
            title: "Nothing matches in this category",
            body: `No playlist in ${page.name} matches “${state.q}”. Clear the search to see the whole category.`,
          })
        : emptyState({
            title: `Nothing in ${page.name} yet`,
            body: "This category is empty. Add a playlist, or pick another category on the Playlists hub.",
            actionLabel: ADD_LABEL,
            actionAttr: ADD_ATTR,
          });
  };

  input.addEventListener("input", () => {
    state.q = input.value.trim();
    history.replaceState(null, "", playlistSubHref(page, state));
    draw();
  });

  draw();
}

// The playlist's front door: a 16:9 cover under a dark scrim, the title, the
// chips a listener scans for, and one primary way in. No iframe — YT Music's
// short PL ids and private lists do not play reliably in a frame, and a button
// that always works beats a player that sometimes does not.
function playlistHero(node, openUrl, art, moods) {
  const meta = node.meta ?? {};
  const directors = musicDirectorsOf(node);
  const singers = singersOf(node);
  const tracks = playlistTracksOf(node);
  const chips = [
    meta.language ? `<span class="chip chip-lang">${esc(meta.language)}</span>` : "",
    ...directors.map((name) => `<span class="chip">${esc(name)}</span>`),
    ...singers.map((name) => `<span class="chip">${esc(name)}</span>`),
    ...moods.map((mood) => `<span class="chip chip-mood" data-mood-name="${esc(mood)}">${esc(mood)}</span>`),
  ].filter(Boolean);
  const synced = syncedLabel(meta.tracksSyncAt);

  return `<section class="playlist-hero${art ? "" : " is-blank"}"${
    art ? "" : ` style="--hero-tint:${esc(moodGradient(moods[0] ?? ""))}"`
  }>
      ${art ? `<span class="playlist-hero-art" aria-hidden="true"><img src="${esc(art)}" alt="" decoding="async" referrerpolicy="no-referrer" /></span>` : ""}
      <div class="playlist-hero-body">
        <p class="playlist-hero-kicker">${esc(meta.provider ?? "YT Music")} playlist</p>
        <h2 class="playlist-hero-title">${esc(node.title)}</h2>
        <p class="playlist-hero-meta" id="pl-hero-meta">
          ${tracks.length ? `<span>${trackCountLabel(tracks.length)}</span>` : ""}
          ${synced ? `<span class="playlist-hero-stamp">${esc(synced)}</span>` : ""}
        </p>
        ${chips.length ? `<div class="playlist-hero-chips">${chips.join("")}</div>` : ""}
        <div class="playlist-hero-actions">
          ${
            openUrl
              ? `<a class="btn btn-primary playlist-hero-cta" href="${esc(openUrl)}" target="_blank" rel="noopener noreferrer"><span aria-hidden="true">▶</span> Open in YT Music ↗</a>`
              : `<p class="playlist-hero-hint">No link saved yet — edit this playlist to add one.</p>`
          }
          ${syncButtonHtml(node)}
          <a class="btn btn-quiet" href="#/node/${esc(node.id)}?edit=1">Edit</a>
        </div>
        <p class="playlist-hero-status" id="pl-sync-status" role="status" aria-live="polite"></p>
        ${
          meta.embedOk === false
            ? `<p class="playlist-hero-hint">YouTube would not share this playlist. Set it to Unlisted or Public in YT Music and the link above still opens it.</p>`
            : ""
        }
      </div>
    </section>`;
}

// Reading the tracklist costs one Data API request per 50 tracks, so the button
// only appears once a key is saved and the node carries a usable list id.
function syncButtonHtml(node) {
  if (!playlistListId(node) || !hasYoutubeKey()) return "";
  return `<button class="btn btn-quiet" type="button" id="pl-sync"><span aria-hidden="true">↻</span> Sync tracks</button>`;
}

function trackRow(track) {
  const url = trackAppUrl(track.videoId);
  const art = track.thumb
    ? `<img src="${esc(track.thumb)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" />`
    : `<span class="pl-track-mark" aria-hidden="true">♪</span>`;
  const inner = `
      <span class="pl-track-art" aria-hidden="true">${art}</span>
      <span class="pl-track-text">
        <span class="pl-track-title">${esc(track.title)}</span>
        ${track.artist ? `<span class="pl-track-artist">${esc(track.artist)}</span>` : ""}
      </span>
      <span class="pl-track-open" aria-hidden="true">↗</span>`;
  return url
    ? `<li><a class="pl-track" href="${esc(url)}" target="_blank" rel="noopener noreferrer" aria-label="${esc(
        `${track.title}${track.artist ? ` by ${track.artist}` : ""} on YT Music`,
      )}">${inner}</a></li>`
    : `<li><span class="pl-track is-dead">${inner}</span></li>`;
}

function trackListHtml(node) {
  const tracks = playlistTracksOf(node);
  const head = `<div class="section-head"><h2>Tracklist</h2><span class="count" id="pl-track-count">${trackCountLabel(
    tracks.length,
  )}</span></div>`;

  if (!tracks.length) {
    return `<section class="pl-tracks" data-tracklist="empty">
      ${head}
      ${
        syncButtonHtml(node)
          ? `<p class="pl-tracks-hint">Sync this playlist to pull its tracks from YouTube.</p>`
          : `<p class="pl-tracks-hint">No tracklist saved. ${
              playlistListId(node)
                ? "Add a YouTube Data API key in Settings, then sync."
                : "Save a YT Music link in the editor first."
            }</p>`
      }
    </section>`;
  }

  return `<section class="pl-tracks" data-tracklist="ready">
      ${head}
      ${
        tracks.length > 10
          ? `<div class="pl-track-search"><input class="input" id="pl-track-q" type="search" placeholder="Filter ${tracks.length} tracks" aria-label="Filter the tracklist" autocomplete="off" /></div>`
          : ""
      }
      <ol class="pl-track-list" id="pl-track-list">${tracks.map(trackRow).join("")}</ol>
      <p class="pl-tracks-hint" id="pl-track-none" hidden>No track matches that filter.</p>
    </section>`;
}

function wireTrackList(view, node) {
  const input = view.querySelector("#pl-track-q");
  const list = view.querySelector("#pl-track-list");
  const count = view.querySelector("#pl-track-count");
  const none = view.querySelector("#pl-track-none");
  if (!input || !list) return;
  const tracks = playlistTracksOf(node);
  input.addEventListener("input", () => {
    const shown = filterTracks(tracks, input.value);
    list.innerHTML = shown.map(trackRow).join("");
    count.textContent = input.value.trim() ? `${shown.length} of ${tracks.length} tracks` : trackCountLabel(tracks.length);
    none.hidden = shown.length > 0;
  });
}

function wireSync(view, node) {
  const button = view.querySelector("#pl-sync");
  if (!button) return;
  const status = view.querySelector("#pl-sync-status");
  let busy = false;

  button.addEventListener("click", async () => {
    if (busy) return;
    busy = true;
    const label = button.innerHTML;
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    button.textContent = "Syncing…";
    status.textContent = "Reading the playlist from YouTube…";
    status.className = "playlist-hero-status";

    try {
      const data = await fetchYouTubePlaylist(playlistListId(node));
      const patch = { tracks: data.tracks, tracksSyncAt: data.fetchedAt };
      if (data.title) patch.youtubeTitle = data.title;
      if (data.thumb) patch.thumb = data.thumb;
      save({ id: node.id, meta: { ...(node.meta ?? {}), ...patch } });
      // Re-render the page so the hero, count and tracklist agree with what was saved.
      window.dispatchEvent(new Event("sb:redraw"));
    } catch (error) {
      const message =
        error instanceof MediaError ? error.message : "The sync did not finish. Try again in a moment.";
      status.textContent = message;
      status.className = "playlist-hero-status is-error";
      button.disabled = false;
      button.innerHTML = label;
      button.removeAttribute("aria-busy");
      busy = false;
    }
  });
}

function renderDetail(view, route, node) {
  const meta = node.meta ?? {};
  const moods = moodTagsOf(node);
  const art = String(meta.thumb ?? "").trim();
  const openUrl = playlistAppUrl(node);

  view.innerHTML = `
    <header class="cinema-head">
      <a class="cinema-back" href="#/playlists"><span aria-hidden="true">←</span> Playlists</a>
    </header>
    ${playlistHero(node, openUrl, art, moods)}
    ${
      meta.sourceUrl
        ? `<p class="cinema-note">Source: <a href="${esc(meta.sourceUrl)}" target="_blank" rel="noopener noreferrer">${esc(
            meta.sourceUrl,
          )}</a></p>`
        : ""
    }
    ${trackListHtml(node)}
    ${notesArea(node)}`;

  wireSync(view, node);
  wireTrackList(view, node);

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
  const [kind, slug] = [route.segments?.[1], route.segments?.[2]];
  // A category is `all` or an axis with a slug. `#/playlists/mood` with no slug
  // is the hub, and any other ref is a playlist id.
  if (kind === "all" || (kind && slug && isPlaylistHubSection(kind))) {
    renderSubPage(view, route);
    return;
  }
  if (!kind || isPlaylistHubSection(kind)) {
    renderHub(view, route);
    return;
  }
  const node = playlistByRef(all(), kind);
  if (!node) notFound(view);
  else renderDetail(view, route, node);
}
