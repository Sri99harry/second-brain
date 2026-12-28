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
  { key: "album", path: "album", label: "Movies & Albums", layout: "medium", cap: 8 },
  { key: "singer", path: "singer", label: "Singers", layout: "compact", cap: 8 },
  { key: "director", path: "director", label: "Music Directors", layout: "compact", cap: 8 },
  { key: "language", path: "language", label: "Languages", layout: "medium", cap: 8 },
];

// These three axes count songs across the whole shelf, not playlists: a singer
// card says how many tracks credit them, so the hub reads like a catalog.
export const SONG_AXES = ["album", "singer", "director"];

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
export const albumsOf = (node) => namesOf(node?.meta?.album);

const uniqueNames = (list) => [...new Map(list.map((name) => [name.toLowerCase(), name])).values()];

// The same three fields on a single synced track, as typed by the Topic
// description parser below rather than by the editor.
export const trackSingersOf = (track) => namesOf(track?.singers);
export const trackDirectorsOf = (track) => namesOf(track?.musicDirectors);
export const trackAlbumsOf = (track) => namesOf(track?.album);

// One track's names on one axis, with the playlist's own names as the fallback
// for a shelf that was never synced.
export function trackNames(track, node, kind) {
  if (kind === "singer") return track ? trackSingersOf(track) : [];
  if (kind === "director") return track ? trackDirectorsOf(track) : [];
  return track ? trackAlbumsOf(track) : [];
}

// Everything a playlist contributes to an axis: each track's credits, or the
// playlist's own names when it has no tracklist.
export function songNames(node, kind) {
  const tracks = playlistTracksOf(node);
  if (tracks.length) return uniqueNames(tracks.flatMap((track) => trackNames(track, node, kind)));
  return uniqueNames(
    kind === "singer" ? singersOf(node) : kind === "director" ? musicDirectorsOf(node) : albumsOf(node),
  );
}

// Every track on the shelf, paired with the playlist it came from.
export function songsOf(nodes) {
  const rows = [];
  for (const node of playlistOf(nodes)) {
    for (const track of playlistTracksOf(node)) rows.push({ track, node });
  }
  return rows;
}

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
  album: (node) => songNames(node, "album"),
  director: (node) => songNames(node, "director"),
  singer: (node) => songNames(node, "singer"),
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
  if (SONG_AXES.includes(kind)) return songCards(nodes, kind);
  return [...counted(shelf, read).entries()]
    .map(([name, count]) => ({ name, value: name, slug: playlistSlug(name), count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

// Song counts for the three credit axes: one count per distinct track that
// credits the name. A playlist with no tracklist still contributes its own
// credits once, so an unsynced shelf never vanishes from the hub.
export function songCards(nodes, kind) {
  const counts = new Map();
  for (const node of playlistOf(nodes)) {
    const tracks = playlistTracksOf(node);
    const rows = tracks.length ? tracks.map((track) => trackNames(track, node, kind)) : [songNames(node, kind)];
    for (const names of rows) {
      for (const name of uniqueNames(names)) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, value: name, slug: playlistSlug(name), count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

// The tracks behind a song card, in shelf order, for the card's own page.
export function songsFor(nodes, kind, value) {
  const needle = String(value ?? "").toLowerCase();
  if (!needle) return songsOf(nodes);
  return songsOf(nodes).filter(({ track, node }) =>
    trackNames(track, node, kind).some((name) => name.toLowerCase() === needle),
  );
}

// Up to three covers from the tracks behind a card, newest playlist first, for
// the collage. A track with no artwork falls back to its playlist's cover.
export function songArt(nodes, kind, card, limit = 3) {
  const rows = songsFor(nodes, kind, card?.value ?? "").sort(
    (a, b) => new Date(b.node.updatedAt ?? 0).getTime() - new Date(a.node.updatedAt ?? 0).getTime(),
  );
  const seen = new Set();
  const art = [];
  for (const { track, node } of rows) {
    const thumb = String(track.thumb ?? "").trim() || String(node.meta?.thumb ?? "").trim();
    if (!thumb || seen.has(thumb)) continue;
    seen.add(thumb);
    art.push(thumb);
    if (art.length >= limit) break;
  }
  return art;
}

// Up to three covers from the playlists behind a card, newest first, for the
// collage. A playlist with no artwork is fine: the card falls back to a gradient.
export function hubCardArt(nodes, kind, card, limit = 3) {
  if (SONG_AXES.includes(kind)) return songArt(nodes, kind, card, limit);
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
    ...playlistTracksOf(node).map((track) => trackHaystack(track)),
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

// ── track credits ─────────────────────────────────────────────────────────
// A YouTube "Artist - Topic" upload ships a description like:
//
//   Provided to YouTube by T-Series
//
//   Kesariya · Arijit Singh · Pritam · Amitabh Bhattacharya
//
//   Brahmastra
//
//   ℗ 2022 Super Cassettes Industries Private Limited
//   Released on: 2022-07-17
//
// The credit line is the one built from "·": title first, then the performers,
// then (for a film song) the composer and the lyricist. Explicit "Label:" lines
// win whenever the uploader wrote them.
const CREDIT_FIELDS = [
  {
    field: "singers",
    labels: ["singer", "singers", "singer(s)", "vocals", "vocals by", "lead vocals", "artist", "artists"],
  },
  {
    field: "musicDirectors",
    labels: ["music director", "music directors", "composer", "composers", "composed by", "music", "music by", "music composed by"],
  },
  { field: "lyricists", labels: ["lyricist", "lyricists", "lyrics", "lyrics by", "written by"] },
  { field: "album", labels: ["album", "from the album"] },
];

const CREDIT_BOILERPLATE =
  /^(provided to youtube by|auto-generated by youtube|licensed to youtube by|released on|℗|©)\b/i;

const GENERIC_CHANNELS = new Set([
  "",
  "various artists",
  "topic",
  "release",
  "youtube",
  "youtube music",
  "auto-generated by youtube",
]);

const splitCreditNames = (value) =>
  String(value ?? "")
    .split(/[·•,;]|\s+&\s+/)
    .map((entry) => entry.trim())
    .filter(Boolean);

function addCredits(credits, field, value) {
  if (field === "album") {
    const album = String(value ?? "").trim();
    if (album && !credits.album) credits.album = album;
    return;
  }
  credits[field].push(...splitCreditNames(value));
}

// Three names on the credit line are a performer, a composer and a lyricist,
// which is how YT Music orders a film song; anything longer keeps the extra
// performers in front of that pair.
function addCreditParts(credits, parts) {
  const names = parts.filter(Boolean);
  if (!names.length) return;
  if (names.length <= 2) {
    credits.singers.push(...names);
    return;
  }
  credits.singers.push(...names.slice(0, names.length - 2));
  credits.musicDirectors.push(names[names.length - 2]);
  credits.lyricists.push(names[names.length - 1]);
}

export function parseTopicCredits(description, channel = "") {
  const credits = { singers: [], musicDirectors: [], lyricists: [], album: "", year: "" };
  const lines = String(description ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  let sawCreditLine = false;
  let sawAlbum = false;

  for (const line of lines) {
    const released = /^released on:\s*(\d{4})/i.exec(line);
    if (released) {
      if (!credits.year) credits.year = released[1];
      continue;
    }
    const copyright = /[℗©]\s*(\d{4})/.exec(line);
    if (copyright) {
      if (!credits.year) credits.year = copyright[1];
      continue;
    }
    if (CREDIT_BOILERPLATE.test(line)) continue;

    const labeled = /^([A-Za-z ()/']{2,32}):\s*(.+)$/.exec(line);
    if (labeled) {
      const key = labeled[1].trim().toLowerCase();
      const hit = CREDIT_FIELDS.find((entry) => entry.labels.includes(key));
      if (hit) addCredits(credits, hit.field, labeled[2]);
      // Any other "Something:" line is studio trivia, not a credit.
      continue;
    }

    if (!sawCreditLine && line.includes("·")) {
      sawCreditLine = true;
      addCreditParts(
        credits,
        line
          .split("·")
          .map((part) => part.trim())
          .slice(1),
      );
      continue;
    }

    // The line right under the credit line names the album.
    if (sawCreditLine && !sawAlbum) {
      sawAlbum = true;
      if (!credits.album && line.length <= 90) credits.album = line.replace(/\s*\(\d{4}\)\s*$/, "").trim();
    }
  }

  if (!credits.singers.length) {
    const fallback = cleanYouTubeTitle(channel).trim();
    if (!GENERIC_CHANNELS.has(fallback.toLowerCase())) credits.singers.push(fallback);
  }

  return {
    singers: uniqueNames(credits.singers),
    musicDirectors: uniqueNames(credits.musicDirectors),
    lyricists: uniqueNames(credits.lyricists),
    album: credits.album,
    year: credits.year,
  };
}

// The `videos` call returns the same snippet shape as `playlistItems`, so one
// reader covers both.
export function creditsFromVideo(item) {
  const snippet = item?.snippet ?? {};
  return parseTopicCredits(snippet.description, snippet.videoOwnerChannelTitle ?? snippet.channelTitle ?? "");
}

// Merges parsed credits onto a track. A real singer is never replaced by the
// channel name that the description did not mention.
export function trackWithCredits(track, credits) {
  const merged = { ...track };
  const singers = credits?.singers?.length ? credits.singers : trackSingersOf(track);
  merged.singers = singers.length ? singers : track.artist ? [track.artist] : [];
  if (credits?.musicDirectors?.length) merged.musicDirectors = credits.musicDirectors;
  if (credits?.lyricists?.length) merged.lyricists = credits.lyricists;
  if (credits?.album) merged.album = credits.album;
  if (credits?.year) merged.year = credits.year;
  return merged;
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
    singers: GENERIC_CHANNELS.has(channel.toLowerCase()) ? [] : [channel],
    musicDirectors: [],
    lyricists: [],
    album: "",
    year: "",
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
      singers: namesOf(track.singers),
      musicDirectors: namesOf(track.musicDirectors),
      lyricists: namesOf(track.lyricists),
      album: String(track.album ?? "").trim(),
      year: String(track.year ?? "").trim(),
    }));
}

export const trackHaystack = (track) =>
  [
    track.title,
    track.artist,
    track.album,
    ...namesOf(track.singers),
    ...namesOf(track.musicDirectors),
    ...namesOf(track.lyricists),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

export function filterTracks(tracks, query) {
  const needle = String(query ?? "").trim().toLowerCase();
  if (!needle) return tracks ?? [];
  return (tracks ?? []).filter((track) => trackHaystack(track).includes(needle));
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
