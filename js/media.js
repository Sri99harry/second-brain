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
  signal?.throwIfAborted();
  if (Date.now() < tmdbRetryAt) {
    const error = new MediaError("rate-limit", "TMDB asked this device to slow down.", 429);
    error.retryAfter = tmdbRetryAt - Date.now();
    throw error;
  }
  const auth = tmdbAuth();
  const url = new URL(TMDB_BASE + path);
  url.searchParams.set("language", "en-US");
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, String(value));
  if (auth.key) url.searchParams.set("api_key", auth.key);

  let response;
  try {
    response = await fetch(url, { signal, headers: auth.headers ?? {}, redirect: "error", referrerPolicy: "no-referrer" });
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new MediaError("network", "TMDB could not be reached. Check your connection and try again.");
  }
  if ([401, 403].includes(response.status)) throw new MediaError("key", "TMDB rejected that credential. Check it in Settings.", response.status);
  if (response.status === 404) throw new MediaError("missing", "TMDB could not find this title or season.", 404);
  if (response.status === 429) {
    const error = new MediaError("rate-limit", "TMDB asked this device to slow down.", 429);
    const header = response.headers.get("Retry-After");
    const requested = header == null ? NaN : /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
    error.retryAfter = Number.isFinite(requested) ? Math.max(1000, requested) : 30000;
    tmdbRetryAt = Date.now() + error.retryAfter;
    throw error;
  }
  if (!response.ok) throw new MediaError("http", `TMDB answered ${response.status}. Try again in a moment.`, response.status);
  return response.json();
}
let tmdbRetryAt = 0;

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

function externalIds(value, imdb) {
  const ids = {};
  for (const key of ["imdb_id", "wikidata_id", "tvdb_id", "tvrage_id", "freebase_id", "facebook_id", "instagram_id", "twitter_id", "tiktok_id", "youtube_id"]) {
    const id = (key === "imdb_id" ? imdb : null) || value?.[key];
    if (typeof id === "string" && id.trim() || typeof id === "number" && Number.isSafeInteger(id) && id > 0) ids[key] = id;
  }
  return ids;
}

function imagesFromTmdb(images, poster, backdrop) {
  const variants = (items, original, size) => unique(rows(items)
    .map(item => item.file_path)
    .filter(path => typeof path === "string" && /^\/[\w.-]+$/.test(path) && path !== original))
    .slice(0, 3).map(path => tmdbImage(path, size));
  return {
    posters: variants(images?.posters, poster, "w342"),
    backdrops: variants(images?.backdrops, backdrop, "w780"),
  };
}

function validDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return "";
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value) ? value : "";
}
const rows = value => Array.isArray(value) ? value.filter(item => item && typeof item === "object") : [];
const positiveId = value => Number.isSafeInteger(Number(value)) && Number(value)>0 ? Number(value) : null;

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
  for (const item of rows(spoken)) {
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
  return rows(data?.results)
    .filter(item => positiveId(item.id) && (item.title || item.name) && ["movie","tv"].includes(item.media_type))
    .map(mapTmdbItem);
}

// TMDB's default availability region for provider lookups (India).
export const DEFAULT_WATCH_REGION = "IN";

const TMDB_FULL_APPEND = "credits,videos,watch/providers,recommendations,external_ids,alternative_titles,images";
const titleAppend = kind => TMDB_FULL_APPEND + (kind === "tv" ? ",aggregate_credits" : "");

export async function checkTmdbConnection(signal) {
  const configuration = await tmdbGet("/configuration", {}, signal);
  if (!configuration.images?.secure_base_url) throw new MediaError("response", "TMDB returned an unexpected configuration.");
}

export async function tmdbPersonDetail(id, signal) {
  if (!positiveId(id)) throw Error("Invalid TMDB contributor.");
  const data = await tmdbGet(`/person/${id}`, { append_to_response: "combined_credits,external_ids" }, signal);
  if (Number(data?.id) !== Number(id) || !personEntry(data)) throw Error("TMDB returned a different contributor.");
  const works = new Map();
  for (const [items, acting] of [[rows(data.combined_credits?.cast), true], [rows(data.combined_credits?.crew), false]]) {
    for (const entry of items) {
      const title = String(entry.title || entry.name || "").trim();
      if (!title || !positiveId(entry.id) || !["movie", "tv"].includes(entry.media_type)) continue;
      const key = `${entry.media_type}:${entry.id}`;
      if (!works.has(key)) works.set(key, { tmdbId: Number(entry.id), mediaType: entry.media_type,
        title, year: tmdbYear(entry.release_date || entry.first_air_date),
        poster: tmdbImage(entry.poster_path, "w185"), roles: [] });
      const role = String(acting ? entry.character || "Cast" : entry.job || entry.department || "").trim();
      const work = works.get(key);
      if (!work.poster) work.poster = tmdbImage(entry.poster_path, "w185");
      if (role && !work.roles.includes(role)) work.roles.push(role);
    }
  }
  return {
    ...personEntry(data), birthday: validDate(data.birthday), deathday: validDate(data.deathday),
    birthplace: String(data.place_of_birth || "").trim(), department: String(data.known_for_department || "").trim(),
    aliases: unique(rows(data.also_known_as)), externalIds: externalIds(data.external_ids, data.imdb_id),
    works: [...works.values()].sort((a, b) => (b.year ?? 0) - (a.year ?? 0) || a.title.localeCompare(b.title)),
    filmographyAvailable: Boolean(data.combined_credits),
  };
}

const WRITER_JOBS = {
  Story: "story", "Original Story": "story", "Original Novel": "story", Novel: "story", Book: "story",
  Screenplay: "screenplay", Teleplay: "screenplay", Dialogue: "dialogue", Adaptation: "other", Writer: "other",
  "Series Creator": "other",
};
const CREW_ROLE_JOBS = {
  directors: new Set(["Director"]),
  cinematographers: new Set(["Director of Photography", "Cinematography"]),
  editors: new Set(["Editor"]),
  composers: new Set(["Original Music Composer", "Composer"]),
  producers: new Set(["Producer", "Executive Producer", "Co-Producer", "Associate Producer"]),
};

function personEntry(person) {
  const name = String(person?.name ?? "").trim();
  if (!name) return null;
  return {tmdbId:positiveId(person?.id),name,
    ...(person.profile_path ? {portrait:tmdbImage(person.profile_path,"w185")} : {}),
    ...(typeof person.biography==="string" && person.biography.trim() ? {biography:person.biography.trim()} : {})};
}

function uniquePeople(list) {
  const seen = new Set();
  const out = [];
  for (const person of list ?? []) {
    if (!person) continue;
    const key = JSON.stringify([person.tmdbId ?? person.name.toLowerCase(), person.job || "", person.creditId || ""]);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(person);
  }
  return out;
}

function castFromTmdb(credits) {
  const cast = new Map();
  for (const person of rows(credits?.cast)) {
    const entry = personEntry(person);
    if (!entry) continue;
    const roles = rows(person.roles);
    for (const role of roles.length ? roles : [person]) {
      const character = String(role.character || person.character || "").trim();
      const creditId = role.credit_id || (!roles.length && person.credit_id) || null;
      const key = JSON.stringify([entry.tmdbId ?? entry.name.toLowerCase(),character]);
      if (!cast.has(key)) cast.set(key,{...entry,character,
        ...(Number.isInteger(person.order) && person.order >= 0 ? { order: person.order } : {}),
        ...(Number.isInteger(role.episode_count) && role.episode_count >= 0 ? { episodeCount: role.episode_count } : {}),
        ...(creditId ? {creditId} : {})});
    }
  }
  return [...cast.values()];
}

function mappedCrew(credits) {
  return rows(credits).flatMap(person => {
    const entry = personEntry(person);
    if (!entry) return [];
    const jobs = rows(person.jobs);
    return (jobs.length ? jobs : [person]).filter(item => typeof item.job === "string" && item.job.trim()).map(item => ({
      ...entry, job: item.job.trim(), department: String(person.department || "").trim(),
      ...(item.credit_id ? { creditId: String(item.credit_id) } : {}),
      ...(Number.isInteger(item.episode_count) && item.episode_count >= 0 ? { episodeCount: item.episode_count } : {}),
    }));
  });
}

function writersFromTmdb(crew) {
  const writers = { story: [], screenplay: [], dialogue: [], other: [] };
  for (const person of crew ?? []) {
    const bucket = Object.hasOwn(WRITER_JOBS, person.job) ? WRITER_JOBS[person.job] :
      person.department === "Writing" ? "other" : null;
    if (!bucket) continue;
    writers[bucket].push(person);
  }
  return {
    story: uniquePeople(writers.story),
    screenplay: uniquePeople(writers.screenplay),
    dialogue: uniquePeople(writers.dialogue),
    other: uniquePeople(writers.other),
  };
}

// Creators come only from `created_by` (TV). Directors come only from the
// Director crew job, so a TV creator is never stored as a director.
function crewFromTmdb(crew, createdBy, kind) {
  const groups = { directors: [], creators: [], cinematographers: [], editors: [], composers: [], producers: [] };
  if (kind === "tv") groups.creators = uniquePeople(rows(createdBy).flatMap(person => {
    const entry = personEntry(person);
    return entry ? [{ ...entry, job: "Series Creator", ...(person.credit_id ? { creditId: person.credit_id } : {}) }] : [];
  }));
  for (const person of crew ?? []) {
    for (const [key, jobs] of Object.entries(CREW_ROLE_JOBS)) {
      if (jobs.has(person?.job)) {
        groups[key].push(person);
      }
    }
  }
  for (const key of Object.keys(CREW_ROLE_JOBS)) groups[key] = uniquePeople(groups[key]);
  return groups;
}

function trailersFromTmdb(videos) {
  const rank = (video) => (video.type === "Trailer" ? 0 : 1);
  return rows(videos?.results)
    .filter((video) => video && video.site === "YouTube" && video.key && (video.type === "Trailer" || video.type === "Teaser"))
    .sort((a, b) => Number(Boolean(b.official)) - Number(Boolean(a.official)) || rank(a) - rank(b))
    .slice(0, 6)
    .map((video) => ({
      key: String(video.key),
      name: String(video.name ?? "").trim(),
      type: String(video.type ?? ""),
      site: "YouTube",
      official: Boolean(video.official),
    }));
}

function providersFromTmdb(entry) {
  const list = (items) =>
    uniquePeople(
      rows(items).map((item) => {
        const name = String(item?.provider_name ?? "").trim();
        if (!name) return null;
        const id = Number(item?.provider_id);
        return { logo:tmdbImage(item.logo_path,"w92"), providerId: Number.isFinite(id) && item?.provider_id != null ? id : null, name };
      }),
    );
  return {
    flatrate: list(entry?.flatrate),
    free: list(entry?.free),
    ads: list(entry?.ads),
    rent: list(entry?.rent),
    buy: list(entry?.buy),
  };
}

// null = TMDB returned no provider data at all (not fetched or failed lookup);
// listed:false = data came back but has no entry for this region;
// listed:true with empty arrays = the region is listed with no availability.
function watchProvidersFromTmdb(data, region) {
  const results = data?.["watch/providers"]?.results;
  if (!results || typeof results !== "object" || Array.isArray(results)) return null;
  const entry = results[region];
  if (entry && ["flatrate","free","ads","rent","buy"].some(k=>entry[k]!=null && (!Array.isArray(entry[k]) ||
    entry[k].some(item=>typeof item?.provider_name!=="string" || !item.provider_name.trim())))) return null;
  if (Object.hasOwn(results,region) && (!entry || typeof entry !== "object" || Array.isArray(entry))) return null;
  if (!entry) {
    return { region, listed: false, link: "", flatrate: [], free: [], ads: [], rent: [], buy: [] };
  }
  return {
    region,
    listed: true,
    link: typeof entry.link === "string" ? entry.link : "",
    ...providersFromTmdb(entry),
  };
}

function seasonDetailsFromTmdb(seasons) {
  return rows(seasons)
    .map((season) => {
      if (season?.season_number == null) return null;
      const seasonNumber = Number(season.season_number);
      if (!Number.isSafeInteger(seasonNumber) || seasonNumber < 0) return null;
      const episodeCount = Number(season.episode_count);
      return {
        seasonNumber, tmdbId:positiveId(season.id),
        name: String(season.name ?? "").trim(),
        episodeCount: season.episode_count != null && Number.isSafeInteger(episodeCount) && episodeCount >= 0 ? episodeCount : null,
        airDate: validDate(season.air_date),
        poster: tmdbImage(season.poster_path, "w342"),
        overview: String(season.overview ?? "").trim(),
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.seasonNumber - b.seasonNumber);
}

// `/tv/{id}/season/{n}` payload → season with episode metadata.
export function seasonFromTmdb(data = {}) {
  const number = Number(data.season_number);
  const credits = data.aggregate_credits ?? data.credits;
  const crew = mappedCrew(credits?.crew);
  return {
    tmdbId:positiveId(data.id),
    seasonNumber: data.season_number != null && Number.isSafeInteger(number) && number >= 0 ? number : null,
    name: String(data.name ?? "").trim(),
    airDate: validDate(data.air_date),
    overview: String(data.overview ?? "").trim(),
    poster: tmdbImage(data.poster_path, "w342"),
    episodesListed: Array.isArray(data.episodes),
    cast: castFromTmdb(credits),
    crew: crewFromTmdb(crew, [], "season"),
    crewCredits: crew,
    writers: writersFromTmdb(crew),
    episodes: rows(data.episodes).filter(ep => positiveId(ep.episode_number) &&
      (ep.season_number == null || Number(ep.season_number) === number)).map((episode) => {
      const epNumber = Number(episode?.episode_number);
      const runtime = Number(episode?.runtime);
      const crew = mappedCrew(episode.crew);
      return {
        tmdbId: positiveId(episode.id),
        crew: crewFromTmdb(crew, [], "episode"),
        crewCredits: crew,
        writers: writersFromTmdb(crew),
        guestStars: castFromTmdb({cast:episode.guest_stars}),
        episodeNumber: episode?.episode_number != null && Number.isFinite(epNumber) ? epNumber : null,
        name: String(episode?.name ?? "").trim(),
        airDate: validDate(episode.air_date),
        runtime: episode?.runtime != null && Number.isFinite(runtime) && runtime > 0 ? runtime : null,
        overview: String(episode?.overview ?? "").trim(),
        still: tmdbImage(episode?.still_path, "w300"),
      };
    }),
  };
}

export async function tmdbSeasonDetail(tvId, seasonNumber, signal) {
  if (!positiveId(tvId) || !Number.isSafeInteger(seasonNumber) || seasonNumber < 0) throw Error("Invalid TMDB season.");
  const data = await tmdbGet(`/tv/${tvId}/season/${seasonNumber}`, { append_to_response: "aggregate_credits" }, signal);
  return seasonFromTmdb(data);
}

export async function tmdbDetail(pick, signal, { region = DEFAULT_WATCH_REGION } = {}) {
  const kind = pick.mediaType === "tv" ? "tv" : "movie";
  const data = await tmdbGet(`/${kind}/${pick.tmdbId}`, { append_to_response: titleAppend(kind) }, signal);
  const details = detailFromTmdb(data, { ...pick, mediaType: kind }, { region });
  return {
    ...pick,
    ...details,
    type: details.type,
    title: data.title || data.name || pick.title,
    year: details.year ?? pick.year,
    overview: details.overview || pick.overview,
    poster: details.poster || pick.poster,
  };
}

// Everything the Cinema panel needs for one title: genres, spoken languages,
// credits (directors vs creators kept apart), cast with characters and person
// ids, writers by job, crew roles, seasons, trailers and watch providers.
export async function tmdbDetailFull(pick, signal, { region = DEFAULT_WATCH_REGION, strictSeasons = false, includeEpisodes = true, knownSeasons } = {}) {
  const kind = pick.mediaType === "tv" ? "tv" : "movie";
  const data = await tmdbGet(`/${kind}/${pick.tmdbId}`, { append_to_response: titleAppend(kind) }, signal);
  const details = detailFromTmdb(data, { ...pick, mediaType: kind }, { region });
  if (!includeEpisodes || kind !== "tv" || !details.seasonDetails.length) return details;
  return { ...details, seasonDetails: await tmdbEpisodeDetails(pick.tmdbId, details.seasonDetails, signal, {
    strict: strictSeasons, knownSeasons,
  }) };
}

export function seasonNeedsEpisodes(season) {
  if (!Number.isInteger(season?.seasonNumber) || season.seasonNumber < 0 || season.episodeCount === 0) return false;
  const episodes = rows(season.episodes);
  return (season.episodeCount == null ? !season.episodesListed : season.episodeCount > episodes.length) ||
    episodes.some(episode => !Object.hasOwn(episode, "crewCredits"));
}

export async function tmdbEpisodeDetails(id, summaries, signal, { strict = false, knownSeasons = [] } = {}) {
  const seasonDetails = [];
  for (const summary of summaries) {
    const known = rows(knownSeasons).find(season => season?.seasonNumber === summary.seasonNumber &&
      !(season.tmdbId && summary.tmdbId && season.tmdbId !== summary.tmdbId));
    if (summary.episodeCount === 0 || known && !seasonNeedsEpisodes({ ...known, episodeCount: summary.episodeCount ?? known.episodeCount })) {
      seasonDetails.push(summary);
      continue;
    }
    try {
      const season = await tmdbSeasonDetail(id, summary.seasonNumber, signal);
      if (season.seasonNumber !== summary.seasonNumber ||
          (season.tmdbId && summary.tmdbId && season.tmdbId !== summary.tmdbId)) {
        if (strict) throw new MediaError("season", "TMDB returned a different season.");
        seasonDetails.push(summary);
        continue;
      }
      const available = Object.fromEntries(Object.entries(season).filter(([,v]) => v != null && v !== ""));
      const count=summary.episodeCount ?? (season.episodes.length || null);
      const announced=summary.episodes?.[0];
      if (announced) {
        const match=season.episodes.find(e=>e.episodeNumber===announced.episodeNumber);
        if (!match && !season.episodes.some(e=>e.tmdbId && e.tmdbId===announced.tmdbId)) {
          season.episodes.push(announced);
        } else if (match && !match.airDate && (!match.tmdbId || !announced.tmdbId || match.tmdbId===announced.tmdbId)) {
          match.airDate=announced.airDate;
        }
      }
      seasonDetails.push({...summary, ...available, episodeCount:count});
    } catch (error) {
      if (signal?.aborted || error?.name === "AbortError" || ["rate-limit", "key"].includes(error?.kind) ||
          (strict && error?.kind !== "missing")) throw error;
      seasonDetails.push(summary);
    }
  }
  return seasonDetails;
}

// The same mapping without the request, so the harness can feed it a payload.
export function detailFromTmdb(data, pick = {}, { region = DEFAULT_WATCH_REGION } = {}) {
  const kind = pick.mediaType === "tv" ? "tv" : "movie";
  const type = typeForSource("tmdb", kind);
  if (!data || typeof data !== "object" || Array.isArray(data) || data.success === false ||
      (pick.tmdbId != null && (!positiveId(data.id) || Number(data.id) !== Number(pick.tmdbId))) ||
      (data.media_type && data.media_type !== kind) ||
      (kind === "movie" ? data.first_air_date && !data.release_date : data.release_date && !data.first_air_date)) {
    throw Error("TMDB returned a different or invalid title. No changes were saved.");
  }
  const credits = data.aggregate_credits ?? data.credits;
  const crew = mappedCrew(credits?.crew);
  const releaseDate = validDate(kind === "tv" ? data.first_air_date : data.release_date);
  const crewRoles = crewFromTmdb(crew, data.created_by, kind);
  const writers = writersFromTmdb(crew);
  const cast = castFromTmdb(credits);
  const voteCount = data.vote_count != null && Number.isSafeInteger(Number(data.vote_count)) && Number(data.vote_count)>=0 ? Number(data.vote_count) : null;
  const average = data.vote_average != null && Number.isFinite(Number(data.vote_average)) ? Number(data.vote_average) : null;
  const languageCode = String(data.original_language ?? "").trim().toLowerCase();
  const seasonDetails = kind === "tv" ? seasonDetailsFromTmdb(data.seasons) : [];
  // TMDB may announce the next episode before publishing the full season.
  const next = kind === "tv" && data.next_episode_to_air;
  if (next && Number.isSafeInteger(next.season_number) && next.season_number >= 0 &&
      (next.show_id == null || Number(next.show_id) === Number(data.id))) {
    const number = next.season_number;
    const [episode] = seasonFromTmdb({season_number:number, episodes:[next]}).episodes;
    if (episode) {
      const summary = seasonDetails.find(s=>s.seasonNumber === number);
      if (summary) summary.episodes = [episode];
      else seasonDetails.push({seasonNumber:number, episodes:[episode]});
    }
  }
  const trailers = trailersFromTmdb(data.videos);
  const watchProviders = watchProvidersFromTmdb(data, region);

  return {
    tmdbId: data.id ?? pick.tmdbId,
    mediaType: kind,
    type,
    typeLabel: kind === "tv" ? "Web Series" : "Movie",
    title: data.title || data.name || pick.title,
    tmdbTitle: String(data.title || data.name || "").trim(),
    originalTitle: String(data.original_title || data.original_name || "").trim(),
    releaseDate,
    lastAirDate: kind === "tv" ? validDate(data.last_air_date) : null,
    year: tmdbYear(releaseDate) ?? pick.year ?? null,
    poster: tmdbImage(data.poster_path, "w500") || pick.poster || "",
    backdrop: tmdbImage(data.backdrop_path, "w1280") || pick.backdrop || "",
    overview: data.overview || pick.overview || "",
    tagline: String(data.tagline || "").trim(),
    productionStatus: String(data.status || "").trim(),
    alternativeTitles: unique(rows(data.alternative_titles?.titles ?? data.alternative_titles?.results).map(item => item.title)),
    externalIds: externalIds(data.external_ids, data.imdb_id),
    genres: unique(rows(data.genres).map(genre => genre.name)),
    languages: languageNames(data.spoken_languages),
    originalLanguageCode: languageCode,
    originalLanguage: languageCode ? languageName(languageCode) : "",
    productionCountries: unique(rows(data.production_countries).map(country => country.name)),
    productionCompanies: unique(rows(data.production_companies).map(company => company.name)),
    originCountries: unique(rows(data.origin_country)),
    networks: unique(rows(data.networks).map(network => network.name)),
    providerCollection: positiveId(data.belongs_to_collection?.id) && data.belongs_to_collection?.name
      ? { tmdbId: Number(data.belongs_to_collection.id), name: data.belongs_to_collection.name } : null,
    alternativeArtwork: imagesFromTmdb(data.images, data.poster_path, data.backdrop_path),
    recommendations: rows(data.recommendations?.results).filter(r => positiveId(r.id) && (r.title || r.name))
      .slice(0,12).map(r => ({tmdbId:Number(r.id),mediaType:r.media_type || kind,title:r.title || r.name})),
    tmdbRating: average != null && average >= 0 && average <= 10 && voteCount > 0 ? average : null,
    tmdbVoteCount: voteCount,
    directors: crewRoles.directors.map((person) => person.name).slice(0, 4),
    creators: crewRoles.creators.map((person) => person.name),
    cinematographers: crewRoles.cinematographers.map((person) => person.name),
    editors: crewRoles.editors.map((person) => person.name),
    composers: crewRoles.composers.map((person) => person.name),
    producers: crewRoles.producers.map((person) => person.name),
    writers,
    crewCredits: crew,
    cast,
    crew: crewRoles,
    actors: unique(cast.slice(0, 6).map((person) => person.name)),
    runTime: kind === "tv" ? formatRuntime((data.episode_run_time ?? [])[0]) : formatRuntime(data.runtime),
    // TMDB files a limited series under type "Miniseries"; the season count lets
    // the classifier tell it from an ordinary one-season show.
    tvType: kind === "tv" ? String(data.type ?? "") : "",
    seasons: kind === "tv" && data.number_of_seasons != null && Number.isSafeInteger(Number(data.number_of_seasons)) && Number(data.number_of_seasons)>=0 ? Number(data.number_of_seasons) : "",
    seasonDetails,
    trailers,
    watchProviders,
  };
}

export function movieMeta(pick, rating = null, notes = "") {
  const meta = {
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
  const extra = [
    "originalTitle",
    "originalLanguage",
    "originalLanguageCode",
    "productionCountries",
    "backdrop",
    "tmdbRating",
    "tmdbVoteCount",
    "writers",
    "cast",
    "crew",
    "directors",
    "creators",
    "cinematographers",
    "editors",
    "composers",
    "producers",
    "actors",
    "languages",
    "runTime",
    "tvType",
    "seasons",
    "seasonDetails",
    "trailers",
    "watchProviders",
  ];
  for (const key of extra) {
    const value = pick?.[key];
    if (value === undefined || value === null || value === "") continue;
    if (Array.isArray(value)) {
      if (!value.length) continue;
    } else if (typeof value === "object") {
      const hasData = key === "watchProviders"
        ? typeof value.listed === "boolean"
        : Object.values(value).some((entry) => (Array.isArray(entry) ? entry.length > 0 : Boolean(entry)));
      if (!hasData) continue;
    }
    meta[key] = value;
  }
  return meta;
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
