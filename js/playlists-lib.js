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

export const isPlaylistPlayable = (node) => Boolean(String(node?.meta?.embedUrl ?? "").trim());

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
export function hubPlaylists(nodes, { mood = "", q = "" } = {}) {
  return playlistOf(nodes)
    .filter((node) => inMood(node, mood) && matchesPlaylistSearch(node, q))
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
