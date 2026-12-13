import { getSettings } from "./store.js";
import { category, CINEMA_STATUS_DEFAULT, typeForSource } from "./catalog.js";
import {
  bestThumb,
  creditsFromVideo,
  isPlaylistId,
  trackFromItem,
  trackWithCredits,
  youtubePlaylistAppUrl,
  youtubePlaylistEmbedUrl,
} from "./playlists-lib.js";

const YOUTUBE_BASE = "https://www.googleapis.com/youtube/v3";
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
export function youtubeKey() {
  return String(getSettings().youtubeKey ?? "").trim();
}

export function hasYoutubeKey() {
  return Boolean(youtubeKey());
}

function youtubeAuth() {
  const key = youtubeKey();
  if (!key) throw new MediaError("no-key", "Add a YouTube Data API key in Settings to sync playlists.");
  return key;
}

// The key travels in the header, never in the query string, so it stays out of
// browser history and referrers.
async function youtubeGet(path, params, signal) {
  const key = youtubeAuth();
  const url = new URL(YOUTUBE_BASE + path);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, String(value));

  let response;
  try {
    response = await fetch(url, { signal, headers: { "x-goog-api-key": key } });
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new MediaError("network", "YouTube could not be reached. Check your connection and try again.");
  }
  if (response.status === 401 || response.status === 403) {
    throw new MediaError("key", "YouTube rejected that key, or the YouTube Data API is not enabled for it.", response.status);
  }
  if (response.status === 404) {
    throw new MediaError("missing", "YouTube has no playlist with that id.", response.status);
  }
  if (!response.ok) {
    throw new MediaError("http", `YouTube answered ${response.status}. Try again in a moment.`, response.status);
  }
  return response.json();
}

const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);
const CREDIT_RETRY_MS = 400;

// Credits live in each video's description, one `videos` call per 50 ids. A
// quota hit or a dropped connection only costs the credits: the tracks keep
// their channel names, and the caller reports how much came back.
export async function fetchVideoCredits(videoIds, signal) {
  const ids = [...new Set((videoIds ?? []).map((id) => String(id ?? "").trim()).filter(Boolean))];
  const credits = new Map();
  const warnings = [];

  for (let index = 0; index < ids.length; index += 50) {
    const chunk = ids.slice(index, index + 50);
    let page = null;
    for (let attempt = 0; attempt < 2 && !page; attempt += 1) {
      try {
        page = await youtubeGet("/videos", { part: "snippet", id: chunk.join(","), maxResults: 50 }, signal);
      } catch (error) {
        if (error.name === "AbortError") throw error;
        const retryable = error?.kind === "http" && RETRYABLE_STATUS.has(Number(error.status));
        if (!retryable || attempt === 1) {
          warnings.push(error?.message ?? "YouTube did not return the track credits.");
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, CREDIT_RETRY_MS));
      }
    }
    for (const item of page?.items ?? []) {
      const id = String(item?.id ?? "").trim();
      if (id) credits.set(id, creditsFromVideo(item));
    }
  }

  return { credits, warnings };
}

// Reads a playlist's name, artwork and tracks. Pages of 50 are followed up to
// `maxTracks`, so a 300-track playlist costs six requests and stops there.
export async function fetchYouTubePlaylist(listId, { signal, maxTracks = 150 } = {}) {
  const list = String(listId ?? "").trim();
  if (!isPlaylistId(list)) throw new MediaError("missing", "That playlist id is not one YouTube accepts.");

  const first = await youtubeGet("/playlists", { part: "snippet,contentDetails", id: list, maxResults: 1 }, signal);
  const head = first?.items?.[0];
  if (!head) throw new MediaError("missing", "YouTube has no playlist with that id.");

  const tracks = [];
  let pageToken = "";
  while (tracks.length < maxTracks) {
    const params = { part: "snippet,contentDetails", playlistId: list, maxResults: 50 };
    if (pageToken) params.pageToken = pageToken;
    const page = await youtubeGet("/playlistItems", params, signal);
    for (const item of page?.items ?? []) {
      const track = trackFromItem(item, tracks.length + 1);
      // Deleted and private videos keep a row but carry no video id.
      if (track.videoId) tracks.push(track);
      if (tracks.length >= maxTracks) break;
    }
    pageToken = String(page?.nextPageToken ?? "");
    if (!pageToken) break;
  }

  const { credits, warnings } = await fetchVideoCredits(
    tracks.map((track) => track.videoId),
    signal,
  );
  const credited = tracks.map((track) => trackWithCredits(track, credits.get(track.videoId)));
  const matched = credited.filter((track) => credits.has(track.videoId)).length;

  const snippet = head.snippet ?? {};
  return {
    title: String(snippet.title ?? "").trim(),
    channel: String(snippet.channelTitle ?? "").trim(),
    thumb: bestThumb(snippet.thumbnails),
    itemCount: Number(head.contentDetails?.itemCount ?? tracks.length),
    tracks: credited,
    credits: !credited.length ? "none" : matched === credited.length ? "full" : matched ? "partial" : "none",
    warnings,
    fetchedAt: new Date().toISOString(),
  };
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
    googleId: pick.googleId ?? "",
    cover: pick.cover ?? "",
    author: pick.author ?? "",
    year: pick.year ?? null,
    pages: pick.pages ?? null,
    genres: pick.genres ?? [],
    languages: pick.languages ?? [],
    isbn: pick.isbn ?? "",
    publisher: pick.publisher ?? "",
    overview: pick.overview ?? "",
    rating: rating ?? null,
    notes,
  };
}

// ── Google Books, the fallback when Open Library has nothing ───────────────
const GOOGLE_BOOKS = "https://www.googleapis.com/books/v1";

// Open Library editions carry MARC three-letter codes ("fre"), Google Books the
// two-letter ISO code ("fr"); both end up as the English name in `languages`.
const MARC_LANGUAGES = {
  eng: "en",
  fre: "fr",
  fra: "fr",
  ger: "de",
  deu: "de",
  spa: "es",
  ita: "it",
  rus: "ru",
  jpn: "ja",
  chi: "zh",
  zho: "zh",
  hin: "hi",
  ara: "ar",
  por: "pt",
  dut: "nl",
  nld: "nl",
  swe: "sv",
  kor: "ko",
  pol: "pl",
  tur: "tr",
  ukr: "uk",
  heb: "he",
  gre: "el",
  ell: "el",
  rum: "ro",
  ron: "ro",
  per: "fa",
  fas: "fa",
  swa: "sw",
};

function bookLanguage(code) {
  const key = String(code ?? "").trim().split("/").pop().toLowerCase();
  if (!key) return "";
  return languageName(MARC_LANGUAGES[key] ?? key.slice(0, 2), key.toUpperCase());
}

function httpsImage(url) {
  return String(url ?? "").replace(/^http:/i, "https:");
}

function isbnOf(info) {
  const ids = info?.industryIdentifiers ?? [];
  const found = ids.find((entry) => entry.type === "ISBN_13") ?? ids.find((entry) => entry.type === "ISBN_10");
  return found?.identifier ?? "";
}

function pickFromGoogle(item) {
  const info = item?.volumeInfo ?? {};
  const cover = httpsImage(info.imageLinks?.thumbnail ?? info.imageLinks?.smallThumbnail ?? "");
  const year = String(info.publishedDate ?? "").match(/\d{4}/);
  return {
    type: "book",
    typeLabel: "Book",
    source: "google",
    googleId: item?.id ?? "",
    olKey: "",
    title: info.title || "Untitled",
    author: (info.authors ?? [])[0] ?? "",
    year: year ? Number(year[0]) : null,
    cover,
    thumb: cover,
    pages: info.pageCount ?? null,
    genres: (info.categories ?? []).slice(0, 4),
    languages: info.language ? [bookLanguage(info.language)].filter(Boolean) : [],
    isbn: isbnOf(info),
    publisher: info.publisher ?? "",
    overview: info.description ?? "",
  };
}

export async function searchGoogleBooks(query, signal) {
  const url = new URL(`${GOOGLE_BOOKS}/volumes`);
  url.searchParams.set("q", query);
  url.searchParams.set("maxResults", "8");
  url.searchParams.set("printType", "books");

  let response;
  try {
    response = await fetch(url, { signal });
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new MediaError("network", "Google Books could not be reached. Check your connection and try again.");
  }
  if (!response.ok) {
    throw new MediaError("http", `Google Books answered ${response.status}. Try again in a moment.`, response.status);
  }

  const data = await response.json();
  return (data.items ?? []).slice(0, 8).map(pickFromGoogle);
}

// Open Library first, because it is open and has the covers this app uses;
// Google Books only when Open Library answers with nothing at all. A network or
// HTTP failure is never papered over with the fallback — the reader is told.
export async function searchBooksAny(query, signal) {
  const found = await searchBooks(query, signal);
  if (found.length) return found;
  return searchGoogleBooks(query, signal);
}

async function fetchJson(url, signal, label) {
  let response;
  try {
    response = await fetch(url, { signal });
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new MediaError("network", `${label} could not be reached. Check your connection and try again.`);
  }
  if (response.status === 404) throw new MediaError("missing", `${label} has no record of this book.`);
  if (!response.ok) throw new MediaError("http", `${label} answered ${response.status}. Try again in a moment.`, response.status);
  return response.json();
}

function overviewOf(description) {
  if (!description) return "";
  if (typeof description === "string") return description;
  return String(description.value ?? "");
}

// A pick carries only what the search returned; the detail call adds the rest
// (page count, ISBN, subjects, blurb) from the work and a full edition.
export async function bookDetail(pick, signal) {
  if (pick?.googleId) {
    const data = await fetchJson(
      `${GOOGLE_BOOKS}/volumes/${encodeURIComponent(pick.googleId)}`,
      signal,
      "Google Books",
    );
    return { ...pick, ...pickFromGoogle(data), source: "google" };
  }
  if (!pick?.olKey) throw new MediaError("missing", "This book has no Open Library or Google Books id to look up.");

  const work = await fetchJson(`${OPEN_LIBRARY}${pick.olKey}.json`, signal, "Open Library");
  let editions = [];
  try {
    const data = await fetchJson(`${OPEN_LIBRARY}${pick.olKey}/editions.json?limit=25`, signal, "Open Library");
    editions = data.entries ?? [];
  } catch (error) {
    if (error.name === "AbortError") throw error;
    editions = [];
  }
  const edition =
    editions.find((entry) => entry.number_of_pages && (entry.isbn_13?.length || entry.isbn_10?.length)) ??
    editions.find((entry) => entry.number_of_pages) ??
    editions[0] ??
    {};
  const year =
    pick.year ?? (Number(String(work.first_publish_date ?? edition.publish_date ?? "").match(/\d{4}/)?.[0]) || null);
  const subjects = (work.subjects ?? []).filter((subject) => String(subject).length <= 40);
  const languages = (edition.languages ?? []).map((entry) => bookLanguage(entry.key)).filter(Boolean);

  return {
    ...pick,
    source: "openlibrary",
    title: pick.title || work.title || "Untitled",
    author: pick.author || "",
    year,
    cover: pick.cover || olCover(work.covers?.find((id) => id > 0), "L"),
    pages: work.number_of_pages ?? edition.number_of_pages ?? pick.pages ?? null,
    genres: subjects.slice(0, 6),
    languages: languages.length ? languages : pick.languages ?? [],
    isbn: edition.isbn_13?.[0] ?? edition.isbn_10?.[0] ?? pick.isbn ?? "",
    publisher: (edition.publishers ?? [])[0] ?? pick.publisher ?? "",
    overview: overviewOf(work.description) || pick.overview || "",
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
    if (url.pathname === "/watch") {
      // "watch?v=…&list=…" is a track queued from a playlist: the video is what
      // plays, but the list is kept so the app link can reopen the playlist.
      const list = url.searchParams.get("list");
      const video = youTube(url.searchParams.get("v"), url);
      if (video && isPlaylistId(list)) return youTubeWithList(video, list);
      return video;
    }
    if (url.pathname === "/playlist") {
      const list = url.searchParams.get("list");
      if (!isPlaylistId(list)) return null;
      return {
        provider: host === "music.youtube.com" ? "YT Music" : "YouTube",
        kind: "playlist",
        ytList: list,
        ytKey: "",
        sourceUrl: `https://www.youtube.com/playlist?list=${list}`,
        appUrl: youtubePlaylistAppUrl(list),
        embedUrl: youtubePlaylistEmbedUrl(list),
        thumb: "",
      };
    }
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
    kind: "track",
    ytKey: id,
    ytList: "",
    sourceUrl: `https://www.youtube.com/watch?v=${id}`,
    appUrl: `https://music.youtube.com/watch?v=${id}`,
    embedUrl: `https://www.youtube.com/embed/${id}`,
    thumb: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
  };
}

// A track remembered with the playlist it was queued from: the player plays the
// video, "Open in YT Music" still lands on the whole playlist.
function youTubeWithList(track, list) {
  return { ...track, ytList: list, appUrl: youtubePlaylistAppUrl(list) };
}

// YouTube's public oEmbed endpoint: no key, CORS-enabled, returns { title,
// thumbnail_url } for both watch and playlist URLs.
export function youTubeOembedUrl(refs) {
  const target = refs?.ytList && !refs.ytKey
    ? `https://www.youtube.com/playlist?list=${refs.ytList}`
    : refs?.ytKey
      ? `https://www.youtube.com/watch?v=${refs.ytKey}`
      : "";
  return target ? `https://www.youtube.com/oembed?url=${encodeURIComponent(target)}&format=json` : "";
}

export async function fetchYouTubeMeta(refs, signal) {
  const url = youTubeOembedUrl(refs);
  if (!url) throw new MediaError("missing", "This link has no video or playlist id to look up.");
  let response;
  try {
    response = await fetch(url, { signal });
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new MediaError("network", "YouTube could not be reached. Check your connection and try again.");
  }
  if (!response.ok) throw new MediaError("http", `YouTube answered ${response.status}. Try again in a moment.`, response.status);
  const data = await response.json();
  return {
    title: String(data.title ?? "").trim(),
    author: String(data.author_name ?? "").trim(),
    thumb: String(data.thumbnail_url ?? "").trim(),
  };
}

export function playlistMeta(parsed, notes = "") {
  const ytList = parsed.ytList ?? "";
  return {
    provider: parsed.provider,
    sourceUrl: parsed.sourceUrl,
    appUrl: parsed.appUrl || (ytList ? youtubePlaylistAppUrl(ytList) : ""),
    embedUrl: parsed.embedUrl || (ytList ? youtubePlaylistEmbedUrl(ytList) : ""),
    thumb: parsed.thumb ?? "",
    ytKey: parsed.ytKey ?? "",
    ytList,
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
