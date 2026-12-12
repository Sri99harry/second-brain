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

export async function searchTmdb(query, signal) {
  const data = await tmdbGet("/search/multi", { query, page: 1, include_adult: "false" }, signal);
  return (data.results ?? [])
    .filter((item) => item.media_type === "movie" || item.media_type === "tv")
    .slice(0, 8)
    .map((item) => {
      const type = typeForSource("tmdb", item.media_type);
      return {
        tmdbId: item.id,
        mediaType: item.media_type,
        type,
        typeLabel: category(type)?.label ?? "Title",
        title: item.title || item.name || "Untitled",
        year: tmdbYear(item.release_date || item.first_air_date),
        poster: tmdbImage(item.poster_path, "w342"),
        thumb: tmdbImage(item.poster_path, "w185"),
        overview: item.overview ?? "",
      };
    });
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
