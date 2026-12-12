import { getSettings } from "./store.js";
import { category, CINEMA_STATUS_DEFAULT, typeForSource } from "./catalog.js";

const TMDB_BASE = "https://api.themoviedb.org/3";
const TMDB_IMG = "https://image.tmdb.org/t/p";
const OPEN_LIBRARY = "https://openlibrary.org";
const COVERS = "https://covers.openlibrary.org";

export class MediaError extends Error {
  constructor(kind, message, status = 0) {
    super(message);
    this.name = "MediaError";
    this.kind = kind;
    this.status = status;
  }
}

export function tmdbKey() {
  return String(getSettings().tmdbKey ?? "").trim();
}

export function hasTmdbKey() {
  return Boolean(tmdbKey());
}

function tmdbAuth() {
  const key = tmdbKey();
  if (!key) throw new MediaError("no-key", "Add a TMDB key in Settings to search movies and series.");
  const token = key.startsWith("eyJ") || key.length > 60;
  return token ? { headers: { Authorization: `Bearer ${key}` } } : { key };
}

async function tmdbGet(path, params, signal) {
  const auth = tmdbAuth();
  const url = new URL(TMDB_BASE + path);
  url.searchParams.set("language", "en-US");
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, String(value));
  if (auth.key) url.searchParams.set("api_key", auth.key);

  let response;
  try {
    response = await fetch(url, { signal, headers: auth.headers ?? {} });
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new MediaError("network", "TMDB could not be reached. Check your connection and try again.");
  }
  if (response.status === 401) throw new MediaError("key", "TMDB rejected that key. Check it in Settings.");
  if (!response.ok) throw new MediaError("http", `TMDB answered ${response.status}. Try again in a moment.`, response.status);
  return response.json();
}

function tmdbImage(path, size) {
  return path ? `${TMDB_IMG}/${size}${path}` : "";
}

function tmdbYear(date) {
  const year = String(date ?? "").slice(0, 4);
  return /^\d{4}$/.test(year) ? Number(year) : null;
}

// The spoken languages TMDB reports as ISO 639-1 codes, as the names the
// Notion "Movie Data" lookup table uses. An unmapped code keeps its own name.
const ISO_LANGUAGES = {
  en: "English",
  hi: "Hindi",
  te: "Telugu",
  ta: "Tamil",
  ml: "Malayalam",
  kn: "Kannada",
  mr: "Marathi",
  bn: "Bengali",
  pa: "Punjabi",
  ur: "Urdu",
  gu: "Gujarati",
  si: "Sinhala",
  ko: "Korean",
  ja: "Japanese",
  zh: "Chinese",
  cn: "Chinese",
  th: "Thai",
  vi: "Vietnamese",
  id: "Indonesian",
  ms: "Malay",
  fil: "Filipino",
  tl: "Filipino",
  fr: "French",
  it: "Italian",
  es: "Spanish",
  pt: "Portuguese",
  de: "German",
  nl: "Dutch",
  sv: "Swedish",
  no: "Norwegian",
  nb: "Norwegian",
  da: "Danish",
  fi: "Finnish",
  pl: "Polish",
  cs: "Czech",
  hu: "Hungarian",
  ro: "Romanian",
  el: "Greek",
  tr: "Turkish",
  ru: "Russian",
  uk: "Ukrainian",
  ar: "Arabic",
  fa: "Persian",
  he: "Hebrew",
  sw: "Swahili",
};

export function languageName(code, fallback = "") {
  const clean = String(code ?? "").trim().toLowerCase();
  const name = String(fallback ?? "").trim();
  if (!clean) return name;
  return ISO_LANGUAGES[clean] || name || clean.toUpperCase();
}

// `spoken_languages` is a list of {iso_639_1, english_name, name} objects.
export function languageNames(spoken = []) {
  const seen = new Set();
  for (const item of spoken ?? []) {
    const code = String(item?.iso_639_1 ?? "").trim().toLowerCase();
    const label = ISO_LANGUAGES[code] || String(item?.english_name || item?.name || "").trim();
    if (label) seen.add(label);
  }
  return [...seen];
}

export function formatRuntime(minutes) {
  const total = Number(minutes);
  if (!Number.isFinite(total) || total <= 0) return "";
  if (total < 60) return `${Math.round(total)} min`;
  const hours = Math.floor(total / 60);
  const rest = Math.round(total - hours * 60);
  return rest ? `${hours}h ${rest}m` : `${hours}h`;
}

function unique(values) {
  return [...new Set(values.map((value) => String(value ?? "").trim()).filter(Boolean))];
}

function mapTmdbItem(item) {
  const type = typeForSource("tmdb", item.media_type);
  return {
    tmdbId: item.id,
    mediaType: item.media_type,
    type,
    typeLabel: category(type)?.label ?? "Title",
    title: item.title || item.name || "Untitled",
    originalTitle: item.original_title || item.original_name || "",
    year: tmdbYear(item.release_date || item.first_air_date),
    poster: tmdbImage(item.poster_path, "w342"),
    thumb: tmdbImage(item.poster_path, "w185"),
    overview: item.overview ?? "",
    popularity: Number(item.popularity ?? 0),
    voteCount: Number(item.vote_count ?? 0),
  };
}

export async function searchTmdb(query, signal) {
  return (await searchTmdbAny(query, { signal })).slice(0, 8);
}

// Every film and series the query returns, unmapped to eight, so the bulk
// matcher can pick by title and year instead of trusting TMDB's first hit.
export async function searchTmdbAny(query, { signal } = {}) {
  const data = await tmdbGet("/search/multi", { query, page: 1, include_adult: "false" }, signal);
  return (data.results ?? [])
    .filter((item) => item.media_type === "movie" || item.media_type === "tv")
    .map(mapTmdbItem);
}

export async function tmdbDetail(pick, signal) {
  const path = `/${pick.mediaType === "tv" ? "tv" : "movie"}/${pick.tmdbId}`;
  const data = await tmdbGet(path, {}, signal);
  const type = typeForSource("tmdb", pick.mediaType);
  return {
    ...pick,
    type,
    title: data.title || data.name || pick.title,
    year: tmdbYear(data.release_date || data.first_air_date) ?? pick.year,
    overview: data.overview || pick.overview,
    poster: tmdbImage(data.poster_path, "w500") || pick.poster,
    genres: (data.genres ?? []).map((genre) => genre.name).slice(0, 4),
  };
}

// Everything the Cinema panel needs for one title: genres, spoken languages as
// names, directors (TV has no Director crew, it has `created_by`), top six cast
// and a run time, fetched with the credits in the same request.
export async function tmdbDetailFull(pick, signal) {
  const kind = pick.mediaType === "tv" ? "tv" : "movie";
  const data = await tmdbGet(`/${kind}/${pick.tmdbId}`, { append_to_response: "credits" }, signal);
  return detailFromTmdb(data, { ...pick, mediaType: kind });
}

// The same mapping without the request, so the harness can feed it a payload.
export function detailFromTmdb(data, pick = {}) {
  const kind = pick.mediaType === "tv" ? "tv" : "movie";
  const type = typeForSource("tmdb", kind);
  const crew = data.credits?.crew ?? [];
  const seriesDirectors = (data.created_by ?? []).map((person) => person.name);
  const directors =
    kind === "tv"
      ? seriesDirectors.length
        ? seriesDirectors
        : crew.filter((person) => person.job === "Director").map((person) => person.name)
      : crew.filter((person) => person.job === "Director").map((person) => person.name);

  return {
    tmdbId: data.id ?? pick.tmdbId,
    mediaType: kind,
    type,
    typeLabel: kind === "tv" ? "Web Series" : "Movie",
    title: data.title || data.name || pick.title,
    year: tmdbYear(data.release_date || data.first_air_date) ?? pick.year ?? null,
    poster: tmdbImage(data.poster_path, "w500") || pick.poster || "",
    overview: data.overview || pick.overview || "",
    genres: unique((data.genres ?? []).map((genre) => genre.name)),
    languages: languageNames(data.spoken_languages),
    directors: unique(directors).slice(0, 4),
    actors: unique((data.credits?.cast ?? []).slice(0, 6).map((person) => person.name)),
    runTime: kind === "tv" ? formatRuntime((data.episode_run_time ?? [])[0]) : formatRuntime(data.runtime),
    // TMDB files a limited series under type "Miniseries"; the season count lets
    // the classifier tell it from an ordinary one-season show.
    tvType: kind === "tv" ? String(data.type ?? "") : "",
    seasons: kind === "tv" && Number.isFinite(Number(data.number_of_seasons)) ? Number(data.number_of_seasons) : "",
  };
}

export function movieMeta(pick, rating = null, notes = "") {
  return {
    tmdbId: pick.tmdbId,
    mediaType: pick.mediaType,
    poster: pick.poster ?? "",
    year: pick.year ?? null,
    genres: pick.genres ?? [],
    overview: pick.overview ?? "",
    rating: rating ?? null,
    // A film added from the sheet is queued for watching, which is the Notion
    // "Yet to watch" dashboard.
    status: CINEMA_STATUS_DEFAULT,
    notes,
  };
}

function olCover(id, size) {
  return id ? `${COVERS}/b/id/${id}-${size}.jpg` : "";
}

export async function searchBooks(query, signal) {
  const url = new URL(`${OPEN_LIBRARY}/search.json`);
  url.searchParams.set("q", query);
  url.searchParams.set("limit", "8");
  url.searchParams.set("fields", "key,title,author_name,first_publish_year,cover_i");

  let response;
  try {
    response = await fetch(url, { signal });
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new MediaError("network", "Open Library could not be reached. Check your connection and try again.");
  }
  if (!response.ok) throw new MediaError("http", `Open Library answered ${response.status}. Try again in a moment.`, response.status);

  const data = await response.json();
  return (data.docs ?? []).slice(0, 8).map((doc) => ({
    type: "book",
    typeLabel: "Book",
    olKey: doc.key ?? "",
    title: doc.title || "Untitled",
    author: (doc.author_name ?? [])[0] ?? "",
    year: doc.first_publish_year ?? null,
    cover: olCover(doc.cover_i, "L"),
    thumb: olCover(doc.cover_i, "M"),
  }));
}

export function bookMeta(pick, rating = null, notes = "") {
  return {
    olKey: pick.olKey ?? "",
    cover: pick.cover ?? "",
    author: pick.author ?? "",
    year: pick.year ?? null,
    rating: rating ?? null,
    notes,
  };
}

const YOUTUBE_HOSTS = new Set(["youtube.com", "m.youtube.com", "music.youtube.com", "youtube-nocookie.com"]);
const SPOTIFY_TYPES = new Set(["track", "album", "playlist", "episode", "show", "artist"]);

export function parseMediaUrl(rawUrl) {
  const raw = String(rawUrl ?? "").trim();
  if (!raw) return null;
  let url;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }

  const host = url.hostname.replace(/^www\./, "");

  if (host === "youtu.be") {
    const id = url.pathname.slice(1).split("/")[0];
    return youTube(id, url);
  }

  if (YOUTUBE_HOSTS.has(host)) {
    if (url.pathname === "/watch") return youTube(url.searchParams.get("v"), url);
    const match = url.pathname.match(/^\/(?:embed|shorts|live|v)\/([\w-]{6,})/);
    if (match) return youTube(match[1], url);
    return null;
  }

  if (host === "open.spotify.com") {
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts[0] === "intl" || parts[0]?.startsWith("intl-")) parts.shift();
    const [type, id] = parts;
    if (!SPOTIFY_TYPES.has(type) || !id) return null;
    return {
      provider: "Spotify",
      sourceUrl: `https://open.spotify.com/${type}/${id}`,
      embedUrl: `https://open.spotify.com/embed/${type}/${id}`,
      thumb: "",
    };
  }

  return null;
}

function youTube(id, url) {
  if (!id || !/^[\w-]{6,}$/.test(id)) return null;
  return {
    provider: "YouTube",
    sourceUrl: `https://www.youtube.com/watch?v=${id}`,
    embedUrl: `https://www.youtube-nocookie.com/embed/${id}`,
    thumb: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
  };
}

export function playlistMeta(parsed, notes = "") {
  return {
    provider: parsed.provider,
    sourceUrl: parsed.sourceUrl,
    embedUrl: parsed.embedUrl,
    thumb: parsed.thumb ?? "",
    notes,
  };
}

export function metaForType(type, pick, { rating = null, notes = "" } = {}) {
  if (type === "book") return bookMeta(pick, rating, notes);
  if (type === "playlist") return playlistMeta(pick, notes);
  return movieMeta(pick, rating, notes);
}

export function mediaNodeInput(type, pick, { rating = null, notes = "", content = "" } = {}) {
  return {
    title: String(pick?.title || "Untitled").trim() || "Untitled",
    type,
    content,
    meta: metaForType(type, pick, { rating, notes }),
  };
}

export function debounce(fn, wait = 320) {
  let timer = 0;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}
