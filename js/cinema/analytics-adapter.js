// Pure bridge between the existing Cinema engines and dev's Cinema Analytics
// component (js/cinema/analytics/analytics.js). No DOM, no store writes:
// takes title nodes (with the session overlay applied by the caller) and
// returns { titles, sessions, ratings } in the shape calculateAnalytics reads.
import { normalizeFormatState, formatsForNode } from "../cinema-library-adapter.js";
import { summarizeViewingHistory } from "./ratings/viewing-engine.js";
import { summarizeTitleRating } from "./ratings/rating-engine.js";
import { withPreviewOverlay } from "./ratings/preview-store.js";

const arr = (v) => (Array.isArray(v) ? v : v == null || v === "" ? [] : [v]);
const textOf = (v) => (typeof v === "string" ? v : v && typeof v === "object" ? String(v.name ?? v.title ?? "") : "");
const uniqNames = (values) => {
  const seen = new Set();
  const out = [];
  for (const value of values) {
    const name = textOf(value).trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
};

const WATCHED_STATUSES = ["done", "finished", "rewatch", "rewatched", "watched", "completed"];
const WATCHLIST_STATUSES = ["yet to watch", "not started", "not found", "downloaded", "to watch", "want to watch", "watchlist", "planned"];

// Notion-era statuses → the vocabulary analytics.js checks in its status fallback.
export function adaptAnalyticsStatus(status) {
  const s = String(status ?? "").trim().toLowerCase();
  if (WATCHED_STATUSES.includes(s)) return "Watched";
  if (WATCHLIST_STATUSES.includes(s)) return "To Watch";
  return status ?? "";
}

export function adaptAnalyticsTitle(node, formatState) {
  const meta = node.meta || {};
  const state = normalizeFormatState(formatState);
  const formatNames = uniqNames(
    formatsForNode(node, state)
      .map((id) => state.formats.find((f) => f.id === id)?.name || "")
      .concat(arr(meta.format)),
  );
  const languages = uniqNames([...arr(meta.originalLanguage), ...arr(meta.languages)]);
  const industries = uniqNames([...arr(meta.industries), meta.industry, meta.filmIndustry]);
  const nextMeta = { ...meta, status: adaptAnalyticsStatus(meta.status), languages, industries };
  if (formatNames.length) nextMeta.format = formatNames;
  return { id: node.id, type: node.type, title: node.title || "Untitled", meta: nextMeta };
}

export function adaptAnalyticsRating(node, summary) {
  const s = summary || summarizeTitleRating(node);
  const scale = s?.scoreScale;
  if (scale?.scale === "75-point" && typeof s.score === "number" && Number.isFinite(s.score)) {
    const rating = { titleId: node.id, system: "75", score: s.score };
    if (s.verdict) rating.verdict = s.verdict;
    if (s.criteriaAverages) rating.criteria = s.criteriaAverages;
    return rating;
  }
  if (s?.isUnfinished) {
    return { titleId: node.id, system: "75", verdict: s.unfinishedNote || "Worst — Unfinished" };
  }
  const legacy = s?.legacy;
  if (legacy?.hasLegacy) {
    const rating = { titleId: node.id, system: "legacy" };
    if (typeof legacy.rating === "number" && Number.isFinite(legacy.rating)) rating.score = legacy.rating;
    if (legacy.ratingLabel) rating.verdict = legacy.ratingLabel;
    return rating;
  }
  return null;
}

function seasonEpisodeNumbers(meta, seasonNumber) {
  const details = arr(meta.seasonDetails);
  const season = details.find((item) => Number(item?.seasonNumber) === Number(seasonNumber));
  if (!season) return [];
  if (Array.isArray(season.episodes) && season.episodes.length) {
    return season.episodes.map((ep) => Number(ep?.episodeNumber ?? ep)).filter(Number.isFinite);
  }
  const count = Number(season.episodeCount);
  return Number.isFinite(count) && count > 0 ? Array.from({ length: count }, (_, i) => i + 1) : [];
}

function bulkCoverage(session, meta) {
  if (session.scope === "season") {
    const seasonNumber = Number(session.seasonNumber);
    if (!Number.isInteger(seasonNumber) || seasonNumber <= 0) return [];
    let episodeNumbers;
    if (Array.isArray(session.episodeNumbers) && session.episodeNumbers.length) {
      episodeNumbers = session.episodeNumbers.map(Number).filter(Number.isFinite);
    } else {
      episodeNumbers = seasonEpisodeNumbers(meta, seasonNumber);
    }
    return episodeNumbers.map((episodeNumber) => ({ seasonNumber, episodeNumber }));
  }
  if (session.scope === "series") {
    const details = arr(meta.seasonDetails);
    const out = [];
    for (const season of details) {
      const seasonNumber = Number(season?.seasonNumber);
      if (!Number.isInteger(seasonNumber) || seasonNumber <= 0) continue;
      for (const episodeNumber of seasonEpisodeNumbers(meta, seasonNumber)) out.push({ seasonNumber, episodeNumber });
    }
    return out;
  }
  return [];
}

// Re-shapes summarizeViewingHistory().sessions for analytics.js:
// - exact dates stay dates; year-only stays year-only; never synthesizes a date
// - Season 0 specials are excluded from regular season/episode totals
// - a bulk season/series session on the same pass covers its episode sessions
//   (parentSessionId), so overlapping pass-1 episodes + bulk are not double-counted
export function adaptAnalyticsSessions(node, summary) {
  const meta = node.meta || {};
  const sessions = Array.isArray(summary?.sessions) ? summary.sessions : [];
  const asc = [...sessions].reverse(); // summary is sorted desc; reverse = chronological asc

  const epPass = new Map();
  const epSeen = new Map();
  for (const s of asc) {
    if (!s.completed) continue;
    if (s.scope !== "episode" || s.seasonNumber == null || s.episodeNumber == null) continue;
    if (Number(s.seasonNumber) === 0) continue;
    const key = `${s.seasonNumber}:${s.episodeNumber}`;
    const pass = Number.isInteger(Number(s.passNumber)) && Number(s.passNumber) >= 1 ? Number(s.passNumber) : (epSeen.get(key) ?? 0) + 1;
    epSeen.set(key, Math.max(epSeen.get(key) ?? 0, pass));
    epPass.set(s.id, pass);
  }

  const seasonBulkSeen = new Map();
  let seriesBulkSeen = 0;
  const bulkPass = new Map();
  for (const s of asc) {
    if (!s.completed) continue;
    if (s.scope === "season" && Number(s.seasonNumber) > 0) {
      const season = Number(s.seasonNumber);
      const pass = Number.isInteger(Number(s.passNumber)) && Number(s.passNumber) >= 1 ? Number(s.passNumber) : (seasonBulkSeen.get(season) ?? 0) + 1;
      seasonBulkSeen.set(season, Math.max(seasonBulkSeen.get(season) ?? 0, pass));
      bulkPass.set(s.id, pass);
    } else if (s.scope === "series") {
      const pass = Number.isInteger(Number(s.passNumber)) && Number(s.passNumber) >= 1 ? Number(s.passNumber) : ++seriesBulkSeen;
      seriesBulkSeen = Math.max(seriesBulkSeen, pass);
      bulkPass.set(s.id, pass);
    }
  }

  const childOf = new Map();
  const coverageById = new Map();
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const epKeysInPass = (pass) => {
    const keys = new Set();
    const ids = [];
    for (const [epId, epP] of epPass) {
      if (epP !== pass) continue;
      const session = byId.get(epId);
      if (!session) continue;
      keys.add(`${Number(session.seasonNumber)}:${Number(session.episodeNumber)}`);
      ids.push(epId);
    }
    return { keys, ids };
  };
  // Attach individual episodes to the narrower season event first.
  const bulkSessions = [...asc.filter(s => s.scope === "season"), ...asc.filter(s => s.scope === "series")];
  for (const s of bulkSessions) {
    if (!s.completed || !bulkPass.has(s.id)) continue;
    const pass = bulkPass.get(s.id);
    const coverage = bulkCoverage(s, meta);
    const { keys, ids } = epKeysInPass(pass);
    const remaining = coverage.filter((ep) => !keys.has(`${ep.seasonNumber}:${ep.episodeNumber}`));
    coverageById.set(s.id, remaining);
    for (const epId of ids) {
      if (childOf.has(epId)) continue;
      const session = byId.get(epId);
      if (!session) continue;
      if (coverage.some((ep) => ep.seasonNumber === Number(session.seasonNumber) && ep.episodeNumber === Number(session.episodeNumber))) {
        childOf.set(epId, { parentId: s.id, seasonNumber: Number(session.seasonNumber), episodeNumber: Number(session.episodeNumber) });
      }
    }
  }

  // Season and series logs for the same pass can cover the same episodes.
  // Keep explicit season counts and nest them under the corresponding series event.
  const seriesByPass = new Map(asc.filter(s => s.scope === "series" && bulkPass.has(s.id))
    .map(s => [bulkPass.get(s.id), s]));
  for (const s of asc) {
    if (s.scope !== "season" || !bulkPass.has(s.id)) continue;
    const series = seriesByPass.get(bulkPass.get(s.id));
    if (series) childOf.set(s.id, { parentId: series.id, seasonNumber: Number(s.seasonNumber) });
  }

  return sessions.map((s) => {
    const specialEpisode = s.scope === "episode" && Number(s.seasonNumber) === 0;
    const specialSeason = s.scope === "season" && Number(s.seasonNumber) === 0;
    const mappedScope = s.scope === "movie" || s.scope === "series" ? "title" : specialSeason || specialEpisode ? "special" : s.scope;
    const out = {
      id: s.id,
      titleId: node.id,
      scope: mappedScope,
      completed: Boolean(s.completed),
    };
    if (s.datePrecision === "exact" && s.watchedOn) out.date = s.watchedOn;
    if (Number.isInteger(Number(s.watchedYear)) && Number(s.watchedYear) >= 1000) out.year = Number(s.watchedYear);
    if (typeof s.durationMinutes === "number" && Number.isFinite(s.durationMinutes) && s.durationMinutes >= 0) out.actualMinutes = s.durationMinutes;
    if (!specialEpisode && !specialSeason) {
      if (s.seasonNumber != null) out.seasonNumber = Number(s.seasonNumber);
      if (s.episodeNumber != null) out.episodeNumber = Number(s.episodeNumber);
    }
    const parent = childOf.get(s.id);
    if (parent) {
      out.parentSessionId = parent.parentId;
      out.seasonNumber = parent.seasonNumber;
      out.episodeNumber = parent.episodeNumber;
    }
    const coverage = coverageById.get(s.id);
    if (coverage && coverage.length) out.coveredEpisodes = coverage;
    return out;
  });
}

export function buildAnalyticsData(nodes, formatState, personal = {}) {
  const catalog = arr(nodes)
    .filter((node) => node.type === "movie" || node.type === "series")
    .map((node) => {
      const local = personal.byTitle?.[node.id];
      if (!local) return withPreviewOverlay(node);
      return { ...node, meta: {
        ...node.meta,
        ...(local.ratingData ? { cinemaRating: local.ratingData } : {}),
        ...(local.viewingData ? { viewingHistory: local.viewingData } : {}),
      } };
    });
  const titles = catalog.map((node) => {
    const local = personal.byTitle?.[node.id] || {};
    const title = adaptAnalyticsTitle(node, formatState);
    title.meta.wantToRewatch = local.wantToRewatch === true;
    return title;
  });
  const sessions = [];
  const ratings = [];
  for (const node of catalog) {
    sessions.push(...adaptAnalyticsSessions(node, summarizeViewingHistory(node)));
    const summary = summarizeTitleRating(node);
    const rating = adaptAnalyticsRating(node, summary);
    if (rating) ratings.push(rating);
    for (const season of summary?.series?.seasons || []) if (typeof season.score === "number" && Number.isFinite(season.score))
      ratings.push({ titleId:node.id, system:"75", scope:"season", seasonNumber:season.seasonNumber, score:season.score, verdict:season.verdict || "" });
    for (const episode of summary?.series?.episodes || []) if (typeof episode.score === "number" && Number.isFinite(episode.score))
      ratings.push({ titleId:node.id, system:"75", scope:"episode", seasonNumber:episode.seasonNumber, episodeNumber:episode.episodeNumber, score:episode.score, verdict:episode.verdict || "" });
  }
  return { titles, sessions, ratings, journalEntries:personal.journalEntries || [], artReferences:personal.artReferences || [] };
}
