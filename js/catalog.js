// One place to add a shelf category: append an entry to MEDIA_CATALOG and a
// group to MEDIA_GROUPS. Shelves filters, the Add Media dialog, the node reader
// and the editor all read from here.

export const BASE_TYPES = ["thought", "note", "research", "task", "area", "project", "resource"];

// The PARA backbone. A node joins the backbone by linking another one with
// [[Title]]; areas, projects, tasks and resources need no extra relation field,
// because backlinks already give the two-way edge Notion calls "dual".
export const PROJECT_STATUS = ["Inbox", "Planned", "In progress", "Done", "Continuity"];

// The order Projects groups are drawn in. Continuity is a project kept alive on
// purpose, so it comes after Done and before the archive.
export const PROJECT_GROUPS = ["In progress", "Planned", "Inbox", "Continuity", "Done"];

export const TASK_PRIORITY = ["Low", "Medium", "High"];

// Types that read as notes: they take notebook/topic and the favourite and
// archive flags. `thought` and `research` came first and keep working.
export const NOTE_TYPES = ["thought", "note", "research"];

export const PARA_TYPES = ["area", "project", "resource"];

// What the + capture sheet offers as one-tap chips, in the order a thought
// usually moves through the brain.
export const CAPTURE_TYPES = ["thought", "note", "task", "project", "area", "resource"];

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

export const BASE_LABEL = {
  thought: "Thought",
  note: "Note",
  research: "Research",
  task: "Task",
  area: "Area",
  project: "Project",
  resource: "Resource",
};
export const BASE_MARK = {
  thought: "~",
  note: "✎",
  research: "?",
  task: "✓",
  area: "◇",
  project: "◈",
  resource: "↗",
};

export function isMediaType(type) {
  return MEDIA_TYPES.includes(type);
}

export function isParaType(type) {
  return PARA_TYPES.includes(type);
}

export function isNoteType(type) {
  return NOTE_TYPES.includes(type);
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

// ── Cinema ──────────────────────────────────────────────────────────────────
// Films and series carry the vocabulary of the Notion "Pictures" database, so an
// import writes labels that already exist and nothing has to be remapped later.
// Node types stay `movie`/`series` (see CINEMA_TYPE_VALUES for the Notion Type
// property): TMDB auto-fill, posters and the Shelves cards keep working.

export const CINEMA_TYPES = ["movie", "series"];

export function isCinemaType(type) {
  return CINEMA_TYPES.includes(type);
}

// The exact Status options of the Notion `Pictures` database, with the three
// option groups Notion draws them in.
export const CINEMA_STATUS_GROUPS = [
  { key: "todo", label: "To-do", statuses: ["Not Found", "Not started"] },
  {
    key: "progress",
    label: "In progress",
    statuses: ["Waiting for show to Complete", "Waiting for new Season", "Downloaded", "In progress"],
  },
  { key: "complete", label: "Complete", statuses: ["Not Gonna Watch it Anymore", "Done"] },
];

export const CINEMA_STATUS = CINEMA_STATUS_GROUPS.flatMap((group) => group.statuses);

export const CINEMA_STATUS_DEFAULT = "Not started";

export function cinemaGroupFor(status) {
  return CINEMA_STATUS_GROUPS.find((group) => group.statuses.includes(status)) ?? null;
}

// The status pills, as buckets rather than one pill per Notion option: every
// Notion status lands in exactly one bucket (see `cinemaBucketFor`), so no title
// can drop off the shelf because its status was not one of the eight.
export const CINEMA_STATUS_BUCKETS = [
  { key: "all", label: "All" },
  { key: "watching", label: "Watching", statuses: ["In progress", "Watching now", "Watching"] },
  { key: "todo", label: "Yet to Watch", statuses: ["Not started", "Not Found", "Downloaded"] },
  { key: "completed", label: "Completed", statuses: ["Done", "Completed", "Finished"] },
  { key: "rewatch", label: "Rewatch", rewatch: true },
  {
    key: "hold",
    label: "On Hold",
    statuses: ["Waiting for show to Complete", "Waiting for new Season", "On Hold", "Paused"],
  },
  { key: "dropped", label: "Dropped", statuses: ["Not Gonna Watch it Anymore", "Dropped"] },
];

// A status nobody assigned still lands in the bucket its Notion group points at,
// and a status outside the option list falls into Yet to Watch rather than
// nowhere at all.
const BUCKET_FOR_GROUP = { todo: "todo", progress: "hold", complete: "completed" };

export function cinemaBucketFor(status) {
  const value = String(status ?? "").trim();
  const exact = CINEMA_STATUS_BUCKETS.find((bucket) => bucket.statuses?.includes(value));
  if (exact) return exact;
  const key = BUCKET_FOR_GROUP[cinemaGroupFor(value)?.key] ?? "todo";
  return CINEMA_STATUS_BUCKETS.find((bucket) => bucket.key === key);
}

const YES_FLAGS = new Set(["yes", "true", "y", "1", "rewatch", "re-watch"]);

export function cinemaHasRewatch(node) {
  const value = node?.meta?.rewatch;
  if (value === true) return true;
  const text = String(value ?? "").trim().toLowerCase();
  if (!text) return false;
  if (YES_FLAGS.has(text)) return true;
  return !["no", "none", "false", "n", "0"].includes(text);
}

// Every bucket a title belongs to: its status bucket, plus Rewatch when flagged.
export function cinemaBucketKeys(node) {
  const bucket = cinemaBucketFor(node?.meta?.status || CINEMA_STATUS_DEFAULT);
  const keys = bucket && bucket.key !== "all" ? [bucket.key] : [];
  if (cinemaHasRewatch(node) && !keys.includes("rewatch")) keys.push("rewatch");
  return keys;
}

// The `Type` property values. Stored in `meta.types[]`, not as node types, so
// one database can hold films, series and documentaries side by side.
export const CINEMA_CONTENT_TYPES = [
  "Movie",
  "TV Series",
  "Miniseries",
  "Docuseries",
  "Documentary",
  "Sitcom",
  "Short Film",
  "Special",
];

// Notion's own spellings and the label an import is most likely to write, folded
// onto one of the eight above so a saved "Web Series" still browses as a TV
// Series instead of forming a category of its own.
const CONTENT_TYPE_ALIASES = {
  "web series": "TV Series",
  "web-series": "TV Series",
  "tv series": "TV Series",
  "tv show": "TV Series",
  "tv shows": "TV Series",
  series: "TV Series",
  "mini series": "Miniseries",
  "mini-series": "Miniseries",
  miniseries: "Miniseries",
  "doc series": "Docuseries",
  "docu series": "Docuseries",
  docuseries: "Docuseries",
  "documentry": "Documentary",
  documentaries: "Documentary",
  documentary: "Documentary",
  film: "Movie",
  films: "Movie",
  movies: "Movie",
};

export function cinemaContentType(value) {
  const clean = String(value ?? "").trim();
  if (!clean) return "";
  const exact = CINEMA_CONTENT_TYPES.find((type) => type.toLowerCase() === clean.toLowerCase());
  return exact ?? CONTENT_TYPE_ALIASES[clean.toLowerCase()] ?? clean;
}

// Kept for the reader/editor datalists: they offer the eight canonical values.
export const CINEMA_TYPE_VALUES = CINEMA_CONTENT_TYPES;

export const CINEMA_SORTS = [
  { key: "added", label: "Recently added" },
  { key: "title", label: "Title A–Z" },
  { key: "year", label: "Release year" },
  { key: "rating", label: "Personal rating" },
];

// The category directories the Notion "Movie Data" hub browses by. Each one reads
// a meta field, counts it, and links to the filter that wears the same name.
export const CINEMA_DIRECTORY = [
  { key: "types", label: "Types", metaKey: "types", filter: "type", order: CINEMA_TYPE_VALUES },
  { key: "genres", label: "Genres", metaKey: "genres", filter: "genre" },
  { key: "languages", label: "Languages", metaKey: "languages", filter: "lang" },
  { key: "ratings", label: "Ratings", metaKey: "ratingLabel", filter: "rating" },
];


// ── Books ───────────────────────────────────────────────────────────────────
// The `book` node type carries the Notion "Book World" properties. Open Library
// still owns cover, author and year; everything else is written by the reader.

export const BOOK_TYPES = ["book"];

export function isBookType(type) {
  return BOOK_TYPES.includes(type);
}

// Status groups behind the Book World views (Reading / Yet to Read / Done).
export const BOOK_STATUS_GROUPS = [
  { key: "todo", label: "To read", statuses: ["Yet to Read", "Not Found"] },
  { key: "progress", label: "Reading", statuses: ["Reading", "Paused"] },
  { key: "complete", label: "Finished", statuses: ["Done", "Dropped"] },
];

export const BOOK_STATUS = BOOK_STATUS_GROUPS.flatMap((group) => group.statuses);

export const BOOK_STATUS_DEFAULT = "Yet to Read";

export function bookGroupFor(status) {
  return BOOK_STATUS_GROUPS.find((group) => group.statuses.includes(status)) ?? null;
}

// The Notion `Type` property of a book, stored in `meta.bookType`.
export const BOOK_TYPE_VALUES = ["Book", "Novel", "Play", "Novel Series"];

export const BOOK_TABS = [
  { key: "all", label: "All" },
  { key: "reading", label: "Reading", statuses: BOOK_STATUS_GROUPS[1].statuses },
  { key: "todo", label: "Yet to Read", statuses: BOOK_STATUS_GROUPS[0].statuses },
  { key: "done", label: "Done", statuses: BOOK_STATUS_GROUPS[2].statuses },
  { key: "authors", label: "Authors", groupBy: "author" },
  { key: "series", label: "Series", groupBy: "series" },
  { key: "adapted", label: "Adapted to Cinema", flag: "adaptedMovie" },
];

// Reader labels for the Book World properties, in the order they are shown.
export const BOOK_META_FIELDS = [
  { key: "author", label: "Author" },
  { key: "bookType", label: "Type" },
  { key: "genres", label: "Genre", list: true },
  { key: "languages", label: "Language", list: true },
  { key: "series", label: "Series" },
  { key: "firstRead", label: "First read" },
  { key: "timesRead", label: "Times read" },
  { key: "adaptedMovie", label: "Adapted to cinema" },
  { key: "link", label: "Source link", href: true },
];

// Reader labels for the Pictures properties, in the order they are shown.
export const CINEMA_META_FIELDS = [
  { key: "types", label: "Type", list: true },
  { key: "genres", label: "Genres", list: true },
  { key: "movieSeries", label: "Movie series" },
  { key: "runTime", label: "Run time" },
  { key: "directors", label: "Directors", list: true },
  { key: "actors", label: "Actors", list: true },
  { key: "languages", label: "Language", list: true },
  { key: "whereToWatch", label: "Where to watch", list: true },
  { key: "rewatch", label: "Rewatch" },
  { key: "watchedOn", label: "Watched on" },
  { key: "awards", label: "Awards", list: true },
  { key: "basedOn", label: "Based on" },
  { key: "adaptedFrom", label: "Adapted from" },
  { key: "link", label: "Source link", href: true },
];
