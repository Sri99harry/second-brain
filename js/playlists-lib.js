// The DOM-free half of the Playlists hub: what a YouTube link becomes, which
// moods a playlist carries, how the hub sorts and filters. The views only paint;
// the harness runs every function here in Node.

// The moods the pill row always offers, in display order; moods the reader typed
// themselves join the end of the row.
export const PLAYLIST_MOODS = ["Gym", "Focus", "Chill", "Late Night", "Telugu", "Favorites"];

// One gradient per mood, plus a neutral fallback, so a playlist without artwork
// still reads as its mood at a glance.
export const MOOD_GRADIENTS = {
  Gym: "linear-gradient(135deg, #ff5f6d, #7a1f3d)",
  Focus: "linear-gradient(135deg, #2b5876, #10243e)",
  Chill: "linear-gradient(135deg, #43cea2, #185a9d)",
  "Late Night": "linear-gradient(135deg, #35244f, #0b0e1a)",
  Telugu: "linear-gradient(135deg, #f2994a, #99330f)",
  Favorites: "linear-gradient(135deg, #f7b733, #b31217)",
};

export const moodGradient = (mood) => MOOD_GRADIENTS[mood] ?? "linear-gradient(135deg, #3a3f52, #14171f)";

const listOf = (value) =>
  [value ?? []]
    .flat(Infinity)
    .map((entry) => String(entry ?? "").trim())
    .filter(Boolean);

// A playlist's moods are its `meta.moods` list; a body `#tag` that names a known
// mood counts too, so imported playlists keep their vibe without a re-edit.
export function moodTagsOf(node) {
  const saved = listOf(node?.meta?.moods).map((mood) => mood.replace(/^#/, ""));
  const tagged = listOf(node?.tags)
    .map((tag) => tag.replace(/^#/, ""))
    .filter((tag) => PLAYLIST_MOODS.some((mood) => mood.toLowerCase() === tag.toLowerCase()));
  const seen = new Set();
  return [...saved, ...tagged].filter((mood) => {
    const key = mood.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Every mood in the library, library moods first: the pill row renders this.
export function moodFacets(nodes) {
  const custom = new Set();
  for (const node of nodes ?? []) {
    for (const mood of moodTagsOf(node)) {
      if (!PLAYLIST_MOODS.some((known) => known.toLowerCase() === mood.toLowerCase())) custom.add(mood);
    }
  }
  return [...PLAYLIST_MOODS, ...custom];
}

export const playlistOf = (nodes) => (nodes ?? []).filter((node) => node.type === "playlist");

// A playlist id is everything after `list=`: the 34-character ids and the short
// 12–13 character PL… ids newer exports use, with their case intact.
export const isPlaylistId = (value) => /^[\w-]{12,}$/.test(String(value ?? ""));

export const youtubePlaylistEmbedUrl = (list) =>
  `https://www.youtube.com/embed?listType=playlist&list=${encodeURIComponent(list)}`;

export const youtubePlaylistAppUrl = (list) =>
  `https://music.youtube.com/playlist?list=${encodeURIComponent(list)}`;

// The address a reader can always reach, even when YouTube refuses to embed the
// playlist (private, or oEmbed did not answer).
export function playlistAppUrl(node) {
  const meta = node?.meta ?? {};
  const direct = String(meta.appUrl ?? "").trim();
  if (direct) return direct;
  const list = String(meta.ytList ?? "").trim();
  if (isPlaylistId(list)) return youtubePlaylistAppUrl(list);
  return String(meta.sourceUrl ?? "").trim();
}

export function playlistEmbedUrl(node) {
  const meta = node?.meta ?? {};
  if (meta.embedOk === false) return "";
  // Rebuild from the list id first, so rows saved before the listType form are
  // read correctly too.
  const list = String(meta.ytList ?? "").trim();
  if (isPlaylistId(list)) return youtubePlaylistEmbedUrl(list);
  const direct = String(meta.embedUrl ?? "").trim();
  if (!direct) return "";
  const legacy = /^https:\/\/www\.youtube(?:-nocookie)?\.com\/embed\/videoseries\?list=([\w-]{12,})$/.exec(direct);
  return legacy ? youtubePlaylistEmbedUrl(legacy[1]) : direct;
}

export const isPlaylistPlayable = (node) => Boolean(playlistEmbedUrl(node));

// The id the Data API wants: meta.ytList first, otherwise the `list=` value in
// whichever link the node was saved with.
export function playlistListId(node) {
  const meta = node?.meta ?? {};
  const direct = String(meta.ytList ?? "").trim();
  if (isPlaylistId(direct)) return direct;
  for (const raw of [meta.appUrl, meta.sourceUrl, meta.embedUrl]) {
    const found = /[?&]list=([\w-]{12,})/.exec(String(raw ?? ""));
    if (found) return found[1];
  }
  return "";
}

// The hub's counts are library-wide, so a mood pill never moves while a search
// is running.
export function moodCounts(nodes) {
  const counts = new Map();
  for (const node of playlistOf(nodes)) {
    for (const mood of moodTagsOf(node)) counts.set(mood, (counts.get(mood) ?? 0) + 1);
  }
  return counts;
}

export function moodCount(nodes, mood) {
  if (!mood) return playlistOf(nodes).length;
  return playlistOf(nodes).filter((node) => moodTagsOf(node).some((tag) => tag.toLowerCase() === mood.toLowerCase())).length;
}

// ── the hub's categories ──────────────────────────────────────────────────
// One section per axis, each a grid of cards that links to
// `#/playlists/<path>/<slug>`. Moods lead, because that is what the shelf is
// browsed by, and they start with `All Playlists` so the whole library is one
// tap away. Languages, directors and singers keep their biggest cards until
// "Show all" is pressed.
export const PLAYLIST_HUB_SECTIONS = [
  { key: "mood", path: "mood", label: "Moods & Vibes", layout: "featured", cap: Infinity },
  { key: "language", path: "language", label: "Languages", layout: "medium", cap: 8 },
  { key: "director", path: "director", label: "Music Directors", layout: "compact", cap: 8 },
  { key: "singer", path: "singer", label: "Singers", layout: "compact", cap: 8 },
];

// Metadata that holds several names is typed as one comma-separated line in the
// editor and stored as an array by the importer, so read both shapes the same.
const namesOf = (value) =>
  [value ?? []]
    .flat(Infinity)
    .flatMap((entry) => String(entry ?? "").split(/[,\n]/))
    .map((entry) => entry.trim())
    .filter(Boolean);

export const musicDirectorsOf = (node) => namesOf(node?.meta?.musicDirectors);
export const singersOf = (node) => namesOf(node?.meta?.singers);

export function playlistSlug(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function isPlaylistHubSection(kind) {
  return PLAYLIST_HUB_SECTIONS.some((section) => section.key === kind);
}

const axisValues = {
  mood: (node) => moodTagsOf(node),
  language: (node) => namesOf(node?.meta?.language),
  director: (node) => musicDirectorsOf(node),
  singer: (node) => singersOf(node),
};

function counted(nodes, read) {
  const counts = new Map();
  for (const node of nodes) {
    for (const value of new Set(read(node))) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return counts;
}

// Known moods keep the order the library defines them in, so the card row does
// not shuffle as counts change; anything the reader typed themselves follows.
const moodRank = (mood) => {
  const index = PLAYLIST_MOODS.findIndex((known) => known.toLowerCase() === mood.toLowerCase());
  return index === -1 ? PLAYLIST_MOODS.length : index;
};

// Every card carries the value it filters by, a slug for the URL and a count of
// the whole shelf — counts never move while a search is running on a sub-page.
export function hubCards(nodes, kind) {
  const shelf = playlistOf(nodes);

  if (kind === "mood") {
    const cards = [{ name: "All Playlists", value: "", slug: "all", count: shelf.length }];
    const moods = [...counted(shelf, axisValues.mood).entries()].sort(
      (a, b) => moodRank(a[0]) - moodRank(b[0]) || b[1] - a[1] || a[0].localeCompare(b[0]),
    );
    for (const [name, count] of moods) {
      cards.push({ name, value: name, slug: playlistSlug(name), count });
    }
    return cards;
  }

  const read = axisValues[kind];
  if (!read) return [];
  return [...counted(shelf, read).entries()]
    .map(([name, count]) => ({ name, value: name, slug: playlistSlug(name), count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

// Up to three covers from the playlists behind a card, newest first, for the
// collage. A playlist with no artwork is fine: the card falls back to a gradient.
export function hubCardArt(nodes, kind, card, limit = 3) {
  const shelf = playlistOf(nodes)
    .filter((node) => matchesPlaylistAxis(node, kind, card?.value ?? ""))
    .sort((a, b) => new Date(b.updatedAt ?? 0).getTime() - new Date(a.updatedAt ?? 0).getTime());
  const seen = new Set();
  const art = [];
  for (const node of shelf) {
    const thumb = String(node.meta?.thumb ?? "").trim();
    if (!thumb || seen.has(thumb)) continue;
    seen.add(thumb);
    art.push(thumb);
    if (art.length >= limit) break;
  }
  return art;
}

// What the hub draws, per axis: the cards with their artwork, how many there are
// in total, and whether a "Show all" button is needed.
export function hubSections(nodes, { expanded = {} } = {}) {
  return PLAYLIST_HUB_SECTIONS.map((section) => {
    const list = hubCards(nodes, section.key).map((card) => ({
      ...card,
      art: hubCardArt(nodes, section.key, card),
    }));
    const total = list.length;
    const showAll = Boolean(expanded[section.key]);
    const cards = Number.isFinite(section.cap) && !showAll ? list.slice(0, section.cap) : list;
    return { ...section, cards, total, expandable: total > cards.length, expanded: showAll };
  });
}

// A sub-page is the card the URL names, resolved against the live shelf, so a
// renamed or emptied category lands on a plain not-found page, not a crash.
export function playlistSubPage(nodes, kind, slug) {
  const shelf = playlistOf(nodes);
  if (kind === "all") {
    return shelf.length
      ? { kind: "mood", path: "all", slug: "all", name: "All Playlists", value: "", count: shelf.length }
      : null;
  }
  if (!isPlaylistHubSection(kind) || !slug) return null;
  const card = hubCards(nodes, kind).find((entry) => entry.slug === slug);
  if (!card) return null;
  const section = PLAYLIST_HUB_SECTIONS.find((entry) => entry.key === kind);
  return { kind, path: section?.path ?? kind, slug, name: card.name, value: card.value, count: card.count };
}

export function matchesPlaylistAxis(node, kind, value) {
  if (!kind || !value) return true;
  const read = axisValues[kind];
  if (!read) return false;
  return read(node).some((entry) => entry.toLowerCase() === String(value).toLowerCase());
}

export function playlistSubHref(page, state = {}) {
  if (!page) return "#/playlists";
  const params = new URLSearchParams();
  if (state.q) params.set("q", state.q);
  const search = params.toString();
  const base = page.path === "all" ? "#/playlists/all" : `#/playlists/${page.path}/${page.slug}`;
  return `${base}${search ? `?${search}` : ""}`;
}

// ── search ─────────────────────────────────────────────────────────────────
export function playlistHaystack(node) {
  const meta = node?.meta ?? {};
  return [
    node?.title,
    meta.provider,
    meta.language,
    meta.notes,
    ...moodTagsOf(node),
    ...listOf(node?.tags),
    ...musicDirectorsOf(node),
    ...singersOf(node),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

export function matchesPlaylistSearch(node, query) {
  const tokens = String(query ?? "")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (!tokens.length) return true;
  const haystack = playlistHaystack(node);
  return tokens.every((token) => haystack.includes(token));
}

export function inMood(node, mood) {
  if (!mood) return true;
  return moodTagsOf(node).some((tag) => tag.toLowerCase() === mood.toLowerCase());
}

// The hub list: the mood pill, then the page's own search, favorites first.
export function hubPlaylists(nodes, { mood = "", q = "", axis = "", value = "" } = {}) {
  return playlistOf(nodes)
    .filter(
      (node) => inMood(node, mood) && matchesPlaylistAxis(node, axis, value) && matchesPlaylistSearch(node, q),
    )
    .sort((a, b) => {
      const aFav = moodTagsOf(a).some((tag) => tag.toLowerCase() === "favorites") ? 1 : 0;
      const bFav = moodTagsOf(b).some((tag) => tag.toLowerCase() === "favorites") ? 1 : 0;
      if (aFav !== bFav) return bFav - aFav;
      return new Date(b.updatedAt ?? 0).getTime() - new Date(a.updatedAt ?? 0).getTime();
    });
}

export function playlistByRef(nodes, ref) {
  return playlistOf(nodes).find((node) => node.id === ref) ?? null;
}

// ── tracks ────────────────────────────────────────────────────────────────
// A synced tracklist lives on the node's meta, so the shelf never needs the
// network to draw it. These helpers read and filter that list; the API call
// itself lives in media.js.

const THUMB_ORDER = ["maxres", "standard", "high", "medium", "default"];

// YouTube reports one thumbnail per size; the largest that exists wins.
export function bestThumb(thumbs) {
  if (!thumbs) return "";
  for (const size of THUMB_ORDER) {
    const url = thumbs[size]?.url;
    if (url) return String(url);
  }
  return "";
}

// Auto-generated "Artist - Topic" channels name the artist twice otherwise.
export function cleanYouTubeTitle(title) {
  return String(title ?? "")
    .replace(/\s*-\s*Topic\s*$/i, "")
    .trim();
}

export function trackAppUrl(videoId) {
  const id = String(videoId ?? "").trim();
  return id ? `https://music.youtube.com/watch?v=${encodeURIComponent(id)}` : "";
}

export function trackFromItem(item, position = 0) {
  const snippet = item?.snippet ?? {};
  const videoId = String(snippet.resourceId?.videoId ?? "").trim();
  const title = cleanYouTubeTitle(snippet.title) || "Untitled track";
  const channel = cleanYouTubeTitle(snippet.videoOwnerChannelTitle ?? "");
  return {
    videoId,
    title,
    artist: channel,
    position,
    thumb: bestThumb(snippet.thumbnails),
  };
}

export function playlistTracksOf(node) {
  const list = node?.meta?.tracks;
  if (!Array.isArray(list)) return [];
  return list
    .filter((track) => track && typeof track === "object")
    .map((track, index) => ({
      videoId: String(track.videoId ?? "").trim(),
      title: String(track.title ?? "").trim() || "Untitled track",
      artist: String(track.artist ?? "").trim(),
      position: Number.isFinite(track.position) ? track.position : index + 1,
      thumb: String(track.thumb ?? "").trim(),
    }));
}

export function filterTracks(tracks, query) {
  const needle = String(query ?? "").trim().toLowerCase();
  if (!needle) return tracks ?? [];
  return (tracks ?? []).filter((track) =>
    `${track.title} ${track.artist}`.toLowerCase().includes(needle),
  );
}

export function trackCountLabel(count) {
  if (!count) return "No tracks yet";
  return count === 1 ? "1 track" : `${count} tracks`;
}

// The hero shows when the list was last read, so a stale count is never silent.
export function syncedLabel(iso) {
  const stamp = Date.parse(String(iso ?? ""));
  if (!Number.isFinite(stamp)) return "";
  const days = Math.floor((Date.now() - stamp) / 86400000);
  if (days <= 0) return "synced today";
  if (days === 1) return "synced yesterday";
  return `synced ${days} days ago`;
}
