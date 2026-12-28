import { all, captureLocalOwner, get, getSettings, openCinemaDetails } from "./store.js";
import { buildFormats } from "./cinema-library-adapter.js";
import { cinemaRecords, existingMatch, hasWritingGaps, kindOf, metadataFor, refreshMetadata } from "./cinema/metadata.js";
import { searchTmdbAny, seasonNeedsEpisodes, tmdbDetailFull } from "./media.js";
import { titleVariants } from "./tmdb-bulk.js";
import { relaxedKey } from "./util.js";

const fields = {
  tmdbTitle: "TMDB title", originalTitle: "Original title", releaseDate: "Release date", year: "Year",
  overview: "Overview", genres: "Genres", originalLanguage: "Original language", languages: "Spoken languages",
  productionCountries: "Countries", productionCompanies: "Companies", runTime: "Runtime",
  poster: "Poster", backdrop: "Backdrop", cast: "Cast", crew: "Crew",
  directors: "Directors", writers: "Writers", tmdbRating: "TMDB rating", tmdbVoteCount: "TMDB votes",
  alternativeTitles: "Alternative titles", tagline: "Tagline", productionStatus: "Production status",
  externalIds: "External IDs", alternativeArtwork: "Alternative artwork", originCountries: "Origin countries",
  networks: "Networks", lastAirDate: "Last air date", providerCollection: "TMDB collection", crewCredits: "Full crew credits",
};
const blank = value => value == null || (typeof value === "string" && !value.trim()) ||
  (typeof value === "object" && Object.values(value).every(blank));
const validId = value => (typeof value === "number" || /^\d+$/.test(String(value))) &&
  Number.isSafeInteger(Number(value)) && Number(value) > 0;

export function posterReference(value) {
  if (blank(value)) return "missing";
  if (typeof value !== "string" || value !== value.trim() || /\s|\\/.test(value)) return "invalid";
  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      if (!url.username && !url.password && url.pathname !== "/" &&
          (url.hostname !== "image.tmdb.org" || /^\/t\/p\/[^/]+\/[^/]+$/.test(url.pathname))) return "present";
    } catch { /* Invalid reference. */ }
  }
  return /^(?:\/(?!\/)|\.\/|assets\/)[\w./-]+$/.test(value) && !value.includes("..") ? "present" : "invalid";
}

export function enrichmentAudit(nodes = all(), readMetadata = id => openCinemaDetails(id).metadata,
  formatState = getSettings().cinemaFormats) {
  const rows = [];
  const groups = new Map();
  for (const original of nodes) {
    if (!["movie", "series"].includes(original.type)) continue;
    const data = readMetadata(original.id);
    const { node, sources } = metadataFor(original, data);
    const { meta } = node;
    const kind = kindOf(node);
    const rawId = original.meta?.tmdbId;
    const hasId = !blank(rawId) || !blank(data?.tmdbId);
    const identity = validId(meta.tmdbId) && (!meta.mediaType || meta.mediaType === kind) &&
      (!data?.tmdbId || Number(data.tmdbId) === Number(meta.tmdbId))
      ? { tmdbId: Number(meta.tmdbId), mediaType: kind } : null;
    const seasonMissing = kind === "tv" && (!Array.isArray(meta.seasonDetails) || !meta.seasonDetails.length ||
      meta.seasonDetails.some(seasonNeedsEpisodes));
    const poster = posterReference(meta.poster);
    const missing = Object.keys(fields).filter(key => {
      if (["lastAirDate", "networks"].includes(key) && kind !== "tv" || key === "providerCollection" && kind !== "movie") return false;
      if (key === "poster") return poster !== "present";
      if (key === "writers" && hasWritingGaps(meta.writers)) return true;
      const alias = { runTime: meta.runtime, overview: meta.synopsis || meta.description }[key];
      return blank(meta[key]) && blank(alias);
    });
    if (seasonMissing) missing.push("seasonDetails");
    const row = {
      id: node.id, node, identity, hasId, missing,
      fillable: missing.filter(key => !Object.hasOwn(data?.manual ?? {}, key)),
      poster, sources,
      posterChecked: data?.posterCheck?.value === (original.meta?.poster ?? null) &&
        Date.now() - Date.parse(data.posterCheck.checkedAt) < 7 * 86400000,
      overrides: Boolean(Object.keys(data?.manual ?? {}).length),
      checked: data?.enrichmentVersion === 2, shared: false,
    };
    rows.push(row);
    if (identity) {
      const key = `${kind}:${identity.tmdbId}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
  }
  const formats = new Map(buildFormats(rows.map(row => row.node), formatState).titles.map(title => [title.id, title.formats[0]]));
  for (const row of rows) row.format = formats.get(row.id);
  const shared = [...groups.entries()].filter(([, matches]) => matches.length > 1);
  for (const [, matches] of shared) for (const row of matches) row.shared = true;
  return { rows, shared, fields: { ...fields, seasonDetails: "Seasons and episodes" } };
}

export function enrichmentCandidates(audit, limit, { pilot = false, recheck = false, postersOnly = false } = {}) {
  if (postersOnly) return audit.rows.filter(row => row.identity && !row.shared && !row.posterChecked && row.fillable.includes("poster"))
    .slice(0, limit).map(row => ({ ...row, fillable: ["poster"], postersOnly }));
  const eligible = audit.rows.filter(row => row.identity && !row.shared && row.fillable.length && (recheck || !row.checked));
  if (!pilot) return eligible.slice(0, limit);
  const represented = new Set();
  const selected = eligible.filter(row => {
    if (represented.has(row.format)) return false;
    represented.add(row.format);
    return true;
  });
  const first = new Set(selected);
  return [...selected, ...eligible.filter(row => !first.has(row))].slice(0, limit);
}

function matchQueries(node) {
  const variants = titleVariants(node.title);
  const queries = [variants[0]?.query, node.meta?.originalTitle,
    ...(Array.isArray(node.meta?.alternativeTitles) ? node.meta.alternativeTitles : []),
    ...variants.filter(({ stage }) => ["alias", "clean", "sequel"].includes(stage)).map(({ query }) => query)];
  return [...new Set(queries.filter(query => typeof query === "string" && query.trim()))].slice(0, 3);
}

export function reliableTmdbMatch(node, results) {
  const year = Number(node.meta?.year);
  if (!Number.isInteger(year) || year < 1870) return null;
  const names = new Set(matchQueries(node).map(relaxedKey).filter(Boolean));
  if (!names.size) return null;
  const sameName = results.filter(item => [item.title, item.originalTitle].some(value => names.has(relaxedKey(value || ""))));
  const candidates = sameName.filter(item => item.mediaType === kindOf(node));
  const exact = candidates.filter(item => item.year === year);
  return exact.length === 1 && candidates.every(item => item === exact[0] ||
    (item.year && Math.abs(item.year - year) > 1)) ? exact[0] : null;
}

export function enrichmentFailure(error) {
  if (error?.kind === "missing") return "Title unavailable on TMDB";
  if (error?.kind === "key" || error?.kind === "no-key") return "Credential rejected or missing";
  if (error?.kind === "rate-limit") return "Rate limited";
  if (error?.kind === "network" || error?.name === "TimeoutError") return "Connection failed or timed out";
  if (error?.kind === "match") return "Provider year conflicts with the saved year";
  if (error?.kind === "season") return "TMDB returned a conflicting season";
  return "Request or safe save failed";
}

const delay = (ms, signal) => new Promise(resolve => {
  if (signal.aborted) return resolve();
  const done = () => {
    clearTimeout(timer);
    signal.removeEventListener("abort", done);
    resolve();
  };
  const timer = setTimeout(done, ms);
  signal.addEventListener("abort", done, { once: true });
});

export async function enrichTitles(rows, { signal, progress, load = tmdbDetailFull, search = searchTmdbAny, pace = 350 } = {}) {
  const current = captureLocalOwner();
  for (const row of rows) {
    if (signal.aborted || !current()) break;
    const original = get(row.id);
    if (!original || original.createdAt !== row.node.createdAt) {
      progress(row, { status: "Title changed" });
      continue;
    }
    try {
      const request = AbortSignal.any([signal, AbortSignal.timeout(45000)]);
      let identity = row.identity;
      if (!identity) {
        const queries = original.meta?.year ? matchQueries(original) : [];
        const matches = [];
        for (const query of queries) {
          for (const result of await search(query, { signal: request })) {
            if (!matches.some(item => item.tmdbId === result.tmdbId && item.mediaType === result.mediaType)) matches.push(result);
          }
        }
        const match = reliableTmdbMatch(original, matches);
        if (!match || !current() || get(row.id) !== original || existingMatch(cinemaRecords(), match, row.id)) {
          progress(row, { status: matches.length ? "Review provider matches" : queries.length
            ? "No TMDB search results" : "Manual matching needed" });
          if (pace > 0) await delay(pace, signal);
          continue;
        }
        identity = match;
      }
      const detail = await refreshMetadata(row.id, identity, "IN", async (pick, guard, options) => {
        const response = await load(pick, guard, options);
        if (row.node.meta.year && response.year && Number(row.node.meta.year) !== Number(response.year)) {
          throw Object.assign(Error("Release year conflict"), { kind: "match" });
        }
        return response;
      }, { signal: request, missingOnly: row.fillable, enrichment: !row.postersOnly,
        replaceMissingPoster: row.postersOnly && row.poster === "invalid" && posterReference(original.meta?.poster) === "invalid" });
      const after = metadataFor(get(row.id), openCinemaDetails(row.id).metadata).node;
      progress(row, { status: "Checked", after, poster: detail.poster });
    } catch (error) {
      if (signal.aborted || !current()) break;
      progress(row, { status: enrichmentFailure(error) });
      if (["key", "no-key", "rate-limit", "network"].includes(error?.kind)) {
        return { reason: error.kind, retryAt: error.kind === "rate-limit"
          ? Date.now() + Math.max(1000, error.retryAfter || 30000) : null };
      }
    }
    if (pace > 0) await delay(pace, signal);
  }
  return {};
}
