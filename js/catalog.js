// One place to add a shelf category: append an entry to MEDIA_CATALOG and a
// group to MEDIA_GROUPS. Shelves filters, the Add Media dialog, the node reader
// and the editor all read from here.

export const BASE_TYPES = ["thought", "research", "task"];

export const MEDIA_CATALOG = {
  movie: {
    label: "Movie",
    plural: "Movies",
    mark: "▷",
    group: "screen",
    source: "tmdb",
    tmdbKind: "movie",
    artKey: "poster",
    artVariant: "is-poster",
    addLabel: "Movie",
    searchPlaceholder: "Film title, e.g. Dune",
    hint: "Pick a result and the poster, year, genres and overview are filled in.",
    emptyTitle: "No films yet",
    emptyBody: "Tap + Add media, choose Movie / Web Series, then pick a result to fill the poster, year and genres.",
  },
  series: {
    label: "Series",
    plural: "Series",
    mark: "▣",
    group: "screen",
    source: "tmdb",
    tmdbKind: "tv",
    artKey: "poster",
    artVariant: "is-poster",
    addLabel: "Web Series",
    searchPlaceholder: "Series title, e.g. Severance",
    hint: "Series use TMDB too — first-air year, genres and overview arrive with the poster.",
    emptyTitle: "No web series yet",
    emptyBody: "A series from the Movie / Web Series search lands here with its poster and first-air year.",
  },
  book: {
    label: "Book",
    plural: "Books",
    mark: "▤",
    group: "book",
    source: "books",
    artKey: "cover",
    artVariant: "is-cover",
    addLabel: "Book",
    searchPlaceholder: "Book title or author",
    hint: "Open Library needs no key. Pick a result for the cover, author and year.",
    emptyTitle: "No books yet",
    emptyBody: "Search Open Library by title or author and the cover, author and year fill themselves in.",
  },
  playlist: {
    label: "Playlist",
    plural: "Playlists",
    mark: "♪",
    group: "link",
    source: "link",
    artKey: "thumb",
    artVariant: "",
    addLabel: "Playlist",
    searchPlaceholder: "https://youtube.com/watch?v=…",
    hint: "Paste a YouTube or Spotify link and it becomes a player on the node.",
    emptyTitle: "No playlists yet",
    emptyBody: "Paste a YouTube or Spotify link and the player is embedded in the node.",
  },
};

export const MEDIA_GROUPS = [
  {
    key: "screen",
    label: "Movie / Web Series",
    short: "Screen",
    mark: "▷",
    types: ["movie", "series"],
    source: "tmdb",
    placeholder: "Film or series title",
    hint: "One TMDB search covers both. Films save as Movies, TV saves as Series.",
    emptyTitle: "Nothing on screen yet",
    emptyBody: "Search a film or a series and its poster, year, genres and overview arrive in one tap.",
  },
  {
    key: "book",
    label: "Book",
    short: "Book",
    mark: "▤",
    types: ["book"],
    source: "books",
    placeholder: "Book title or author",
    hint: "Open Library — no key needed.",
    emptyTitle: "No books yet",
    emptyBody: "Search a title or an author and the cover, author and year fill themselves in.",
  },
  {
    key: "link",
    label: "Playlist",
    short: "Playlist",
    mark: "♪",
    types: ["playlist"],
    source: "link",
    placeholder: "Paste a YouTube or Spotify URL",
    hint: "The player is embedded on the node.",
    emptyTitle: "No playlists yet",
    emptyBody: "Paste a YouTube or Spotify link and the player is embedded in the node.",
  },
];

export const MEDIA_TYPES = Object.keys(MEDIA_CATALOG);

export const ALL_TYPES = [...BASE_TYPES, ...MEDIA_TYPES];

export const BASE_LABEL = { thought: "Thought", research: "Research", task: "Task" };
export const BASE_MARK = { thought: "~", research: "?", task: "✓" };

export function isMediaType(type) {
  return MEDIA_TYPES.includes(type);
}

export function category(type) {
  return MEDIA_CATALOG[type] ?? null;
}

export function group(groupKey) {
  return MEDIA_GROUPS.find((item) => item.key === groupKey) ?? null;
}

export function groupForType(type) {
  const entry = category(type);
  return entry ? group(entry.group) : null;
}

export function typeForSource(source, tmdbKind) {
  if (source === "tmdb") return tmdbKind === "tv" ? "series" : "movie";
  if (source === "books") return "book";
  if (source === "link") return "playlist";
  return "thought";
}
