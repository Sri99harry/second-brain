// Pure viewing history & episodic progress engine for Second Brain — Absolute Cinema.
//
// Zero DOM access, zero persistence/sync side effects.
// Integrates cleanly with `rating-engine.js` without duplicating rating math:
// viewing sessions remain strictly independent of ratings, while linked rating
// references (`viewingId`) are explicitly resolved on edit and delete.

import { summarizeTitleRating } from "./rating-engine.js";

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

let sessionSeq = 0;
export function nextSessionId(prefix = "vh") {
  sessionSeq += 1;
  if (globalThis.crypto?.randomUUID) {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${sessionSeq}`;
}

export function createEmptyViewingData() {
  return {
    version: 1,
    sessions: [],
  };
}

function isoDateOrNull(value) {
  const s = String(value ?? "").trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

function yearOrNull(value) {
  if (value === "" || value == null) return null;
  const n = Number(value);
  return Number.isInteger(n) && n >= 1888 && n <= 2200 ? n : null;
}

function nonNegativeMinutesOrNull(value) {
  if (value === "" || value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

export function formatDurationMinutes(minutes) {
  if (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes < 0) return null;
  const rounded = Math.round(minutes);
  if (rounded === 0) return "0m";
  if (rounded < 60) return `${rounded}m`;
  const h = Math.floor(rounded / 60);
  const m = rounded % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}

function normalizeDateFields(raw) {
  const exact = isoDateOrNull(raw?.watchedOn);
  if (exact) {
    return {
      datePrecision: "exact",
      watchedOn: exact,
      watchedYear: Number(exact.slice(0, 4)),
      displayDate: exact,
    };
  }
  const year = yearOrNull(raw?.watchedYear);
  if (year != null) {
    return {
      datePrecision: "year",
      watchedOn: null,
      watchedYear: year,
      displayDate: String(year),
    };
  }
  return {
    datePrecision: "unknown",
    watchedOn: null,
    watchedYear: null,
    displayDate: "Unknown date",
  };
}

function resolveKind(input) {
  if (input?.kind === "series" || input?.kind === "movie") return input.kind;
  if (input?.episodic === true || input?.type === "series") return "series";
  return "movie";
}

function resolveViewingData(input) {
  const raw = input?.viewingData ?? input?.meta?.viewingHistory ?? null;
  if (!raw || typeof raw !== "object") return createEmptyViewingData();
  return {
    version: Number(raw.version) || 1,
    sessions: Array.isArray(raw.sessions) ? clone(raw.sessions) : [],
  };
}

function resolveRatingData(input) {
  const raw = input?.ratingData ?? input?.meta?.cinemaRating ?? null;
  if (!raw || typeof raw !== "object") {
    return { version: 1, unfinished: null, viewings: [], seasons: {}, episodes: [] };
  }
  return {
    version: Number(raw.version) || 1,
    unfinished: raw.unfinished ? clone(raw.unfinished) : null,
    viewings: Array.isArray(raw.viewings) ? clone(raw.viewings) : [],
    seasons: raw.seasons && typeof raw.seasons === "object" ? clone(raw.seasons) : {},
    episodes: Array.isArray(raw.episodes) ? clone(raw.episodes) : [],
  };
}

function parseMinutesValue(value) {
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? Math.round(value) : null;
  const raw = String(value ?? "").trim().toLowerCase();
  if (!raw) return null;
  if (/^\d+(?:\.\d+)?$/.test(raw)) return Math.max(1, Math.round(Number(raw)));
  const h = /(\d+)\s*(?:h|hr|hrs|hour|hours)\b/.exec(raw);
  const m = /(\d+)\s*(?:m|min|mins|minute|minutes)\b/.exec(raw);
  const total = (h ? Number(h[1]) * 60 : 0) + (m ? Number(m[1]) : 0);
  return total > 0 ? total : null;
}

function resolveSeasonCatalog(input) {
  const rawSeasons = input?.seasons ?? input?.meta?.seasonDetails ?? [];
  const map = new Map();
  for (const s of Array.isArray(rawSeasons) ? rawSeasons : []) {
    const seasonNumber = Number(s?.seasonNumber);
    if (!Number.isFinite(seasonNumber) || seasonNumber < 0) continue;
    const epList = Array.isArray(s?.episodes) ? s.episodes : [];
    const episodeCount =
      Number.isFinite(Number(s?.episodeCount)) && Number(s.episodeCount) >= 0
        ? Number(s.episodeCount)
        : epList.length > 0
          ? epList.length
          : null;
    const episodes = new Map();
    for (const ep of epList) {
      const epNum = Number(ep?.episodeNumber);
      if (!Number.isFinite(epNum) || epNum < 1) continue;
      episodes.set(epNum, {
        episodeNumber: epNum,
        title: String(ep?.name ?? ep?.title ?? "").trim() || `Episode ${epNum}`,
        runtime: parseMinutesValue(ep?.runtime),
      });
    }
    map.set(seasonNumber, {
      seasonNumber,
      name: String(s?.name ?? "").trim() || (seasonNumber === 0 ? "Specials" : `Season ${seasonNumber}`),
      isSpecial: seasonNumber === 0,
      episodeCount,
      defaultEpisodeRuntime: parseMinutesValue(s?.episodeRuntime ?? input?.episodeRuntime ?? input?.meta?.episodeRuntime),
      episodes,
    });
  }
  return map;
}

function normalizeSession(raw, kind) {
  if (!raw || typeof raw !== "object") return null;
  const scopeRaw = String(raw.scope ?? (kind === "series" ? "episode" : "movie")).trim().toLowerCase();
  const scope =
    kind === "series"
      ? ["episode", "season", "series"].includes(scopeRaw)
        ? scopeRaw
        : "episode"
      : "movie";

  const id = String(raw.id ?? "").trim() || nextSessionId("vh");
  const dateInfo = normalizeDateFields(raw);
  const completed = raw.completed !== false;
  const durationMinutes = nonNegativeMinutesOrNull(raw.durationMinutes);
  const seasonNumber =
    scope === "episode" || scope === "season"
      ? Number.isFinite(Number(raw.seasonNumber)) && Number(raw.seasonNumber) >= 0
        ? Math.round(Number(raw.seasonNumber))
        : 1
      : null;
  const episodeNumber =
    scope === "episode"
      ? Number.isFinite(Number(raw.episodeNumber)) && Number(raw.episodeNumber) >= 1
        ? Math.round(Number(raw.episodeNumber))
        : 1
      : null;

  const episodeNumbers =
    scope === "season" && Array.isArray(raw.episodeNumbers)
      ? [...new Set(raw.episodeNumbers.map(Number).filter((n) => Number.isInteger(n) && n >= 1))].sort((a, b) => a - b)
      : null;

  const passNumber =
    Number.isInteger(Number(raw.passNumber)) && Number(raw.passNumber) >= 1
      ? Number(raw.passNumber)
      : null;

  return {
    id,
    scope,
    completed,
    ...dateInfo,
    durationMinutes,
    seasonNumber,
    episodeNumber,
    episodeNumbers,
    passNumber,
    bulkGroupId: raw.bulkGroupId ? String(raw.bulkGroupId).trim() : null,
    isRewatch: raw.isRewatch === true,
    note: typeof raw.note === "string" ? raw.note.trim() : "",
    createdAt: raw.createdAt ? String(raw.createdAt) : null,
    updatedAt: raw.updatedAt ? String(raw.updatedAt) : null,
  };
}

/**
 * Deterministic chronological ordering for viewing sessions:
 * 1. Exact/year-known dates newest first (within same year, exact date > year-only).
 * 2. Unknown dates after known dates.
 * 3. CreatedAt / stable id tie-breaker.
 */
function compareSessionsDesc(a, b) {
  const ay = a.watchedYear;
  const by = b.watchedYear;
  if (ay != null && by == null) return -1;
  if (ay == null && by != null) return 1;
  if (ay != null && by != null) {
    if (ay !== by) return by - ay;
    // Same year: compare exact dates if both have one
    if (a.watchedOn && b.watchedOn && a.watchedOn !== b.watchedOn) {
      return b.watchedOn.localeCompare(a.watchedOn);
    }
    if (a.watchedOn && !b.watchedOn) return -1;
    if (!a.watchedOn && b.watchedOn) return 1;
  }
  const ac = String(a.updatedAt ?? a.createdAt ?? "");
  const bc = String(b.updatedAt ?? b.createdAt ?? "");
  if (ac !== bc) return bc.localeCompare(ac);
  return String(a.id).localeCompare(String(b.id));
}

function compareSessionsAsc(a, b) {
  return -compareSessionsDesc(a, b);
}

/**
 * Finds all rating entries inside `ratingData` whose `viewingId` references
 * `sessionId`. Enables explicit deletion/edit handling without hidden orphans.
 */
export function findLinkedRatings(sessionId, ratingData) {
  const id = String(sessionId ?? "").trim();
  const data = resolveRatingData({ ratingData });
  const matches = [];
  if (!id) return matches;

  for (const r of data.viewings) {
    if (r?.viewingId === id) matches.push({ scope: "viewing", ratingId: r.id, entry: r });
  }
  for (const [sKey, bucket] of Object.entries(data.seasons)) {
    for (const r of Array.isArray(bucket?.viewings) ? bucket.viewings : []) {
      if (r?.viewingId === id) {
        matches.push({
          scope: "season",
          seasonNumber: Number(bucket?.seasonNumber ?? sKey),
          ratingId: r.id,
          entry: r,
        });
      }
    }
  }
  for (const r of data.episodes) {
    if (r?.viewingId === id) {
      matches.push({
        scope: "episode",
        seasonNumber: Number(r.seasonNumber),
        episodeNumber: Number(r.episodeNumber),
        ratingId: r.id,
        entry: r,
      });
    }
  }
  return matches;
}

function buildLinkedIndex(ratingData) {
  const map = new Map();
  const add = (viewingId, item) => {
    if (!viewingId) return;
    if (!map.has(viewingId)) map.set(viewingId, []);
    map.get(viewingId).push(item);
  };
  for (const r of ratingData.viewings) add(r?.viewingId, { scope: "viewing", ratingId: r.id });
  for (const [sKey, bucket] of Object.entries(ratingData.seasons)) {
    for (const r of Array.isArray(bucket?.viewings) ? bucket.viewings : []) {
      add(r?.viewingId, { scope: "season", seasonNumber: Number(bucket?.seasonNumber ?? sKey), ratingId: r.id });
    }
  }
  for (const r of ratingData.episodes) {
    add(r?.viewingId, {
      scope: "episode",
      seasonNumber: Number(r.seasonNumber),
      episodeNumber: Number(r.episodeNumber),
      ratingId: r.id,
    });
  }
  return map;
}

function summarizeLatest(sessionsDesc) {
  if (!sessionsDesc.length) {
    return {
      latestViewing: null,
      latestKnownDate: null,
      latestKnownYear: null,
      hasUnknownDates: false,
    };
  }
  const hasUnknownDates = sessionsDesc.some((s) => s.datePrecision === "unknown");
  const known = sessionsDesc.filter((s) => s.datePrecision !== "unknown");
  const latest = known[0] ?? sessionsDesc[0];
  const exactOnly = sessionsDesc.filter((s) => s.watchedOn != null);
  return {
    latestViewing: {
      sessionId: latest.id,
      datePrecision: latest.datePrecision,
      watchedOn: latest.watchedOn,
      watchedYear: latest.watchedYear,
      displayDate: latest.displayDate,
      completed: latest.completed,
      scope: latest.scope,
    },
    latestKnownDate: exactOnly[0]?.watchedOn ?? null,
    latestKnownYear: known[0]?.watchedYear ?? null,
    hasUnknownDates,
  };
}

function summarizeSeriesProgress(sessions, seasonCatalog) {
  // Ensure every season seen in either catalog or sessions is represented.
  const seasonNums = new Set(seasonCatalog.keys());
  for (const s of sessions) {
    if (s.seasonNumber != null) seasonNums.add(s.seasonNumber);
  }
  // If a series-level session exists without any catalog seasons, track season 1 gracefully.
  if (seasonNums.size === 0 && sessions.some((s) => s.scope === "series")) {
    seasonNums.add(1);
  }

  // Per-(season, episode) watch & duration accounting with pass deduplication.
  // Key: `${seasonNumber}:${episodeNumber}` -> { completedPasses: Map<pass, session>, partialSessions: [] }
  const episodeWatches = new Map();
  const addEpPass = (seasonNumber, episodeNumber, pass, session) => {
    const key = `${seasonNumber}:${episodeNumber}`;
    if (!episodeWatches.has(key)) {
      episodeWatches.set(key, {
        seasonNumber,
        episodeNumber,
        completedPasses: new Map(),
        partialSessions: [],
      });
    }
    const rec = episodeWatches.get(key);
    if (!session.completed) {
      rec.partialSessions.push(session);
      return;
    }
    const p = pass ?? rec.completedPasses.size + 1;
    // If this pass already has an entry (e.g. episode logged individually AND
    // covered by a bulk season/series session on the same pass), keep the
    // episode-level session as primary so it is never double-counted.
    if (!rec.completedPasses.has(p)) {
      rec.completedPasses.set(p, session);
    } else if (session.scope === "episode" && rec.completedPasses.get(p).scope !== "episode") {
      rec.completedPasses.set(p, session);
    }
  };

  // Sort ascending so pass numbering is chronological.
  const asc = [...sessions].sort(compareSessionsAsc);

  // 1. Register explicit episode sessions first.
  const nextAutoPassForEp = new Map();
  for (const s of asc) {
    if (s.scope !== "episode") continue;
    const key = `${s.seasonNumber}:${s.episodeNumber}`;
    let pass = s.passNumber;
    if (s.completed && pass == null) {
      pass = (nextAutoPassForEp.get(key) ?? 0) + 1;
      nextAutoPassForEp.set(key, pass);
    }
    addEpPass(s.seasonNumber, s.episodeNumber, pass, s);
  }

  // 2. Register season-level bulk sessions without double-counting episodes
  //    already recorded in the same pass.
  const seasonBulkPasses = new Map(); // seasonNumber -> count
  for (const s of asc) {
    if (s.scope !== "season") continue;
    const sInfo = seasonCatalog.get(s.seasonNumber);
    const maxEp = sInfo?.episodeCount ?? (s.episodeNumbers ? Math.max(...s.episodeNumbers) : 0);
    const epList =
      s.episodeNumbers && s.episodeNumbers.length
        ? s.episodeNumbers
        : maxEp > 0
          ? Array.from({ length: maxEp }, (_, i) => i + 1)
          : [];

    if (!s.completed) {
      continue;
    }
    const nextPass = s.passNumber ?? (seasonBulkPasses.get(s.seasonNumber) ?? 0) + 1;
    seasonBulkPasses.set(s.seasonNumber, nextPass);
    for (const epNum of epList) {
      addEpPass(s.seasonNumber, epNum, nextPass, s);
    }
  }

  // 3. Register series-level bulk sessions across known regular seasons without
  //    double-counting underlying season/episode watches in the same pass.
  let seriesBulkPass = 0;
  for (const s of asc) {
    if (s.scope !== "series" || !s.completed) continue;
    seriesBulkPass = s.passNumber ?? seriesBulkPass + 1;
    for (const sNum of seasonNums) {
      if (sNum === 0) continue; // Specials are excluded from whole-series bulk coverage by default
      const sInfo = seasonCatalog.get(sNum);
      const maxEp = sInfo?.episodeCount ?? 0;
      for (let epNum = 1; epNum <= maxEp; epNum += 1) {
        addEpPass(sNum, epNum, seriesBulkPass, s);
      }
    }
  }

  // Deduplicated duration calculation across episode, season, and series sessions:
  // Episode sessions contribute their known durationMinutes directly.
  // Bulk season/series sessions only contribute remaining non-overlapping duration
  // (e.g., if a season bulk session declares 360 min while 2 covered episode
  // sessions in the same pass already declared 45+45=90 min, the bulk session
  // contributes max(0, 360 - 90) = 270 min, preventing double-counting!).
  let completedKnownMinutes = 0;
  let partialKnownMinutes = 0;
  let hasUnknownDuration = false;
  let doubleCountPreventedMinutes = 0;

  const episodeMinutesBySeasonPass = new Map(); // `${seasonNumber}:${pass}` -> minutes
  const episodeMinutesBySeriesPass = new Map(); // `${pass}` -> minutes

  for (const s of asc) {
    if (s.scope !== "episode") continue;
    if (s.durationMinutes == null) {
      hasUnknownDuration = true;
      continue;
    }
    if (s.completed) {
      completedKnownMinutes += s.durationMinutes;
      const key = `${s.seasonNumber}:${s.episodeNumber}`;
      const epRec = episodeWatches.get(key);
      // Find which pass this session holds
      for (const [pass, winner] of epRec?.completedPasses ?? []) {
        if (winner.id === s.id) {
          const spKey = `${s.seasonNumber}:${pass}`;
          episodeMinutesBySeasonPass.set(spKey, (episodeMinutesBySeasonPass.get(spKey) ?? 0) + s.durationMinutes);
          if (s.seasonNumber !== 0) {
            episodeMinutesBySeriesPass.set(pass, (episodeMinutesBySeriesPass.get(pass) ?? 0) + s.durationMinutes);
          }
          break;
        }
      }
    } else {
      partialKnownMinutes += s.durationMinutes;
    }
  }

  let seasonPassCounter = 0;
  const seasonPassMap = new Map();
  const seasonMinutesBySeriesPass = new Map();
  for (const s of asc) {
    if (s.scope !== "season") continue;
    if (!s.completed) {
      if (s.durationMinutes == null) hasUnknownDuration = true;
      else partialKnownMinutes += s.durationMinutes;
      continue;
    }
    const prev = seasonPassMap.get(s.seasonNumber) ?? 0;
    const pass = s.passNumber ?? prev + 1;
    seasonPassMap.set(s.seasonNumber, pass);
    seasonPassCounter = Math.max(seasonPassCounter, pass);

    if (s.durationMinutes == null) {
      // Do not fabricate runtime when unknown; underlying episode sessions already counted.
      const epCovered = episodeMinutesBySeasonPass.get(`${s.seasonNumber}:${pass}`) ?? 0;
      if (epCovered === 0) hasUnknownDuration = true;
      continue;
    }
    const alreadyCounted = episodeMinutesBySeasonPass.get(`${s.seasonNumber}:${pass}`) ?? 0;
    const netMinutes = Math.max(0, s.durationMinutes - alreadyCounted);
    if (alreadyCounted > 0) {
      doubleCountPreventedMinutes += Math.min(s.durationMinutes, alreadyCounted);
    }
    completedKnownMinutes += netMinutes;
    if (s.seasonNumber !== 0) {
      seasonMinutesBySeriesPass.set(pass, (seasonMinutesBySeriesPass.get(pass) ?? 0) + s.durationMinutes);
    }
  }

  let seriesPassCounter = 0;
  for (const s of asc) {
    if (s.scope !== "series") continue;
    if (!s.completed) {
      if (s.durationMinutes == null) hasUnknownDuration = true;
      else partialKnownMinutes += s.durationMinutes;
      continue;
    }
    const pass = s.passNumber ?? ++seriesPassCounter;
    if (s.durationMinutes == null) {
      const epCovered = episodeMinutesBySeriesPass.get(pass) ?? 0;
      const secCovered = seasonMinutesBySeriesPass.get(pass) ?? 0;
      if (epCovered === 0 && secCovered === 0) hasUnknownDuration = true;
      continue;
    }
    const alreadyCounted = Math.max(
      episodeMinutesBySeriesPass.get(pass) ?? 0,
      seasonMinutesBySeriesPass.get(pass) ?? 0,
    );
    const netMinutes = Math.max(0, s.durationMinutes - alreadyCounted);
    if (alreadyCounted > 0) {
      doubleCountPreventedMinutes += Math.min(s.durationMinutes, alreadyCounted);
    }
    completedKnownMinutes += netMinutes;
  }

  // Build per-season & per-episode summaries.
  const seasonsOut = [];
  const episodesOut = [];
  let completedEpisodeCount = 0;
  let totalKnownEpisodeCount = 0;
  let totalEpisodeWatches = 0;
  let completedSeasonCount = 0;
  let totalRegularSeasonCount = 0;

  const sortedSeasonNums = [...seasonNums].sort((a, b) => a - b);
  for (const sNum of sortedSeasonNums) {
    const info = seasonCatalog.get(sNum);
    const seasonEpNums = new Set();
    if (info?.episodeCount) {
      for (let i = 1; i <= info.episodeCount; i += 1) seasonEpNums.add(i);
    }
    for (const key of episodeWatches.keys()) {
      const [sn, en] = key.split(":").map(Number);
      if (sn === sNum) seasonEpNums.add(en);
    }

    const sortedEpNums = [...seasonEpNums].sort((a, b) => a - b);
    const seasonEpisodes = [];
    let seasonCompletedEps = 0;
    let seasonPartialEps = 0;

    for (const epNum of sortedEpNums) {
      const key = `${sNum}:${epNum}`;
      const rec = episodeWatches.get(key);
      const watchCount = rec ? rec.completedPasses.size : 0;
      const completedOnce = watchCount >= 1;
      const rewatchCount = Math.max(0, watchCount - 1);
      const partialCount = rec ? rec.partialSessions.length : 0;
      if (completedOnce) seasonCompletedEps += 1;
      else if (partialCount > 0) seasonPartialEps += 1;

      totalEpisodeWatches += watchCount;
      const epMeta = info?.episodes.get(epNum);
      const epEntry = {
        seasonNumber: sNum,
        episodeNumber: epNum,
        episodeCode: `S${String(sNum).padStart(2, "0")}E${String(epNum).padStart(2, "0")}`,
        title: epMeta?.title ?? `Episode ${epNum}`,
        runtime: epMeta?.runtime ?? info?.defaultEpisodeRuntime ?? null,
        completed: completedOnce,
        watchCount,
        rewatchCount,
        partialCount,
        inProgress: !completedOnce && partialCount > 0,
      };
      seasonEpisodes.push(epEntry);
      episodesOut.push(epEntry);
    }

    // The observed episodes are not a reliable denominator. Only explicit
    // season metadata (episodeCount or a complete episode catalog) establishes it.
    const knownTotalForSeason = info?.episodeCount ?? null;
    const isSpecial = sNum === 0;
    if (!isSpecial) {
      if (knownTotalForSeason != null) totalKnownEpisodeCount += knownTotalForSeason;
      completedEpisodeCount += seasonCompletedEps;
      totalRegularSeasonCount += 1;
    }

    const seasonDirectRewatches = sessions.filter(
      (s) => s.scope === "season" && s.seasonNumber === sNum && s.completed,
    ).length;
    const seasonCompleted = knownTotalForSeason != null && knownTotalForSeason > 0
      ? seasonCompletedEps >= knownTotalForSeason
      : false;

    if (!isSpecial && seasonCompleted) {
      completedSeasonCount += 1;
    }

    seasonsOut.push({
      seasonNumber: sNum,
      name: info?.name ?? (isSpecial ? "Specials" : `Season ${sNum}`),
      isSpecial,
      totalEpisodes: knownTotalForSeason,
      totalEpisodesKnown: knownTotalForSeason != null,
      completedEpisodes: seasonCompletedEps,
      partialEpisodes: seasonPartialEps,
      completed: seasonCompleted,
      completionRatio: knownTotalForSeason > 0 ? seasonCompletedEps / knownTotalForSeason : null,
      seasonBulkWatchCount: seasonDirectRewatches,
      episodes: seasonEpisodes,
    });
  }

  const completedSessionCount = sessions.filter((s) => s.completed).length;
  const partialSessionCount = sessions.filter((s) => !s.completed).length;
  const seriesBulkWatches = sessions.filter((s) => s.scope === "series" && s.completed).length;
  const allRegularCompleted =
    totalRegularSeasonCount > 0 && completedSeasonCount === totalRegularSeasonCount;

  return {
    completedSessionCount,
    partialSessionCount,
    completedKnownMinutes,
    partialKnownMinutes,
    totalKnownMinutes: completedKnownMinutes + partialKnownMinutes,
    hasUnknownDuration,
    doubleCountPreventedMinutes,
    completedWatchCount: seriesBulkWatches > 0 ? seriesBulkWatches : allRegularCompleted ? 1 : 0,
    rewatchCount: Math.max(0, seriesBulkWatches - 1),
    seriesCompleted: allRegularCompleted,
    completedEpisodeCount,
    totalKnownEpisodeCount,
    totalEpisodeWatches,
    completedEpisodeSessions: sessions.filter(s => s.scope === "episode" && s.completed).length,
    completedSeasonSessions: sessions.filter(s => s.scope === "season" && s.completed).length,
    completedSeriesSessions: seriesBulkWatches,
    completedSeasonCount,
    totalRegularSeasonCount,
    seasons: seasonsOut,
    episodes: episodesOut,
  };
}

/**
 * Computes the complete `ViewingSummary` for a movie or series title record,
 * cross-referenced with `summarizeTitleRating` from `rating-engine.js`.
 */
export function summarizeViewingHistory(titleInput, options = {}) {
  const kind = resolveKind(titleInput);
  const viewingData = resolveViewingData(titleInput);
  const ratingData = resolveRatingData(titleInput);
  const ratingSummary = summarizeTitleRating(titleInput, options);
  const seasonCatalog = resolveSeasonCatalog(titleInput);
  const linkedIndex = buildLinkedIndex(ratingData);

  const sessions = viewingData.sessions
    .map((raw) => normalizeSession(raw, kind))
    .filter(Boolean)
    .map((session) => {
      const linked = linkedIndex.get(session.id) ?? [];
      return {
        ...session,
        linkedRatings: linked,
        hasLinkedRating: linked.length > 0,
        displayDuration: formatDurationMinutes(session.durationMinutes),
      };
    })
    .sort(compareSessionsDesc);

  const latestInfo = summarizeLatest(sessions);

  if (kind === "series") {
    const series = summarizeSeriesProgress(sessions, seasonCatalog);
    return {
      titleId: titleInput?.id ?? null,
      kind,
      status: String(titleInput?.status ?? titleInput?.meta?.status ?? "").trim(),
      totalSessions: sessions.length,
      completedWatchCount: series.completedWatchCount,
      rewatchCount: series.rewatchCount,
      partialSessionCount: series.partialSessionCount,
      hasWatched: series.completedEpisodeCount > 0 || series.completedSessionCount > 0,
      isRewatched: series.totalEpisodeWatches > series.completedEpisodeCount || series.rewatchCount > 0,
      ...latestInfo,
      completedKnownMinutes: series.completedKnownMinutes,
      partialKnownMinutes: series.partialKnownMinutes,
      totalKnownMinutes: series.totalKnownMinutes,
      displayDuration: formatDurationMinutes(series.totalKnownMinutes),
      hasUnknownDuration: series.hasUnknownDuration,
      doubleCountPreventedMinutes: series.doubleCountPreventedMinutes,
      movie: null,
      series,
      sessions,
      ratingSummary,
    };
  }

  // Movie / standalone accounting.
  let completedKnownMinutes = 0;
  let partialKnownMinutes = 0;
  let hasUnknownDuration = false;
  let completedWatchCount = 0;
  let partialSessionCount = 0;

  for (const s of sessions) {
    if (s.completed) {
      completedWatchCount += 1;
      if (s.durationMinutes == null) hasUnknownDuration = true;
      else completedKnownMinutes += s.durationMinutes;
    } else {
      partialSessionCount += 1;
      if (s.durationMinutes == null) hasUnknownDuration = true;
      else partialKnownMinutes += s.durationMinutes;
    }
  }

  const totalKnownMinutes = completedKnownMinutes + partialKnownMinutes;
  const rewatchCount = Math.max(0, completedWatchCount - 1);
  const statusNorm = String(titleInput?.status ?? titleInput?.meta?.status ?? "").trim().toLowerCase();
  const isUnfinished = statusNorm === "unfinished" || ratingSummary.isUnfinished === true;

  return {
    titleId: titleInput?.id ?? null,
    kind,
    status: String(titleInput?.status ?? titleInput?.meta?.status ?? "").trim(),
    totalSessions: sessions.length,
    completedWatchCount,
    rewatchCount,
    partialSessionCount,
    hasWatched: completedWatchCount > 0,
    isRewatched: rewatchCount > 0,
    ...latestInfo,
    completedKnownMinutes,
    partialKnownMinutes,
    totalKnownMinutes,
    displayDuration: formatDurationMinutes(totalKnownMinutes),
    hasUnknownDuration,
    doubleCountPreventedMinutes: 0,
    movie: {
      completed: completedWatchCount > 0,
      isUnfinished,
      partialOnly: completedWatchCount === 0 && partialSessionCount > 0,
    },
    series: null,
    sessions,
    ratingSummary,
  };
}

/**
 * Pure analytics aggregation across unique title records (for Luna's Analytics).
 * Counts unique titles once regardless of how many category views include them.
 */
export function buildViewingAnalytics(titles = [], options = {}) {
  const seenIds = new Set();
  let uniqueTitles = 0;
  let titlesWatched = 0;
  let titlesRewatched = 0;
  let totalCompletedSessions = 0;
  let totalPartialSessions = 0;
  let totalKnownMinutes = 0;
  let completedKnownMinutes = 0;
  let partialKnownMinutes = 0;
  const byYear = new Map();

  for (const title of Array.isArray(titles) ? titles : []) {
    if (!title || typeof title !== "object") continue;
    const id = title.id ?? Symbol("anon");
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    uniqueTitles += 1;

    const sum = summarizeViewingHistory(title, options);
    if (sum.hasWatched) titlesWatched += 1;
    if (sum.isRewatched) titlesRewatched += 1;
    totalCompletedSessions += sum.sessions.filter((s) => s.completed).length;
    totalPartialSessions += sum.partialSessionCount;
    totalKnownMinutes += sum.totalKnownMinutes;
    completedKnownMinutes += sum.completedKnownMinutes;
    partialKnownMinutes += sum.partialKnownMinutes;

    for (const s of sum.sessions) {
      const yKey = s.watchedYear != null ? String(s.watchedYear) : "unknown";
      if (!byYear.has(yKey)) byYear.set(yKey, { year: s.watchedYear, sessions: 0, completed: 0, knownMinutes: 0 });
      const bucket = byYear.get(yKey);
      bucket.sessions += 1;
      if (s.completed) bucket.completed += 1;
      if (s.durationMinutes != null) bucket.knownMinutes += s.durationMinutes;
    }
  }

  return {
    uniqueTitles,
    titlesWatched,
    titlesRewatched,
    totalCompletedSessions,
    totalPartialSessions,
    totalKnownMinutes,
    completedKnownMinutes,
    partialKnownMinutes,
    displayTotalDuration: formatDurationMinutes(totalKnownMinutes) ?? "0m",
    byYear: [...byYear.entries()]
      .sort((a, b) => (b[1].year ?? -1) - (a[1].year ?? -1))
      .map(([, val]) => val),
  };
}

// ── Pure immutable viewing-data mutations ──────────────────────────────────

function ensureViewingData(viewingData) {
  if (!viewingData || typeof viewingData !== "object") return createEmptyViewingData();
  return {
    version: Number(viewingData.version) || 1,
    sessions: Array.isArray(viewingData.sessions) ? clone(viewingData.sessions) : [],
  };
}

export function upsertViewingSession(viewingData, input = {}, options = {}) {
  const now = options.now ?? new Date().toISOString();
  const kind = options.kind ?? (input.scope && input.scope !== "movie" ? "series" : "movie");
  const next = ensureViewingData(viewingData);

  const targetId = input?.id ? String(input.id).trim() : null;
  const idx = targetId ? next.sessions.findIndex((s) => s?.id === targetId) : -1;
  const existing = idx >= 0 ? next.sessions[idx] : null;

  const mergedRaw = {
    ...(existing ?? {}),
    ...input,
    id: existing?.id || targetId || nextSessionId("vh"),
    createdAt: existing?.createdAt || input.createdAt || now,
    updatedAt: now,
  };

  // Explicit date precision handling: if caller explicitly clears watchedOn
  // for year-only or unknown mode, do not keep an old exact date.
  if (input.datePrecision === "year") {
    mergedRaw.watchedOn = null;
  } else if (input.datePrecision === "unknown") {
    mergedRaw.watchedOn = null;
    mergedRaw.watchedYear = null;
  }

  const normalized = normalizeSession(mergedRaw, kind);
  if (!normalized) throw new Error("Invalid viewing session payload.");

  if (idx >= 0) next.sessions[idx] = normalized;
  else next.sessions.push(normalized);

  return { viewingData: next, session: normalized };
}

/**
 * Deletes a viewing session with explicit handling of linked rating references:
 * - `linkedRatingPolicy: "block"` (default when linked ratings exist): throws an error listing linked ratings.
 * - `linkedRatingPolicy: "unlink"`: clears `viewingId` on linked rating entries while keeping the ratings intact.
 * - `linkedRatingPolicy: "delete-ratings"`: deletes linked rating entries alongside the session.
 */
export function deleteViewingSession(viewingData, sessionId, options = {}) {
  const id = String(sessionId ?? "").trim();
  const nextViewing = ensureViewingData(viewingData);
  const before = nextViewing.sessions.length;
  const target = nextViewing.sessions.find((s) => s?.id === id) ?? null;
  if (!target) {
    return {
      viewingData: nextViewing,
      ratingData: options.ratingData ? resolveRatingData({ ratingData: options.ratingData }) : null,
      removed: false,
      affectedRatings: [],
    };
  }

  const ratingData = options.ratingData ? resolveRatingData({ ratingData: options.ratingData }) : null;
  const linked = ratingData ? findLinkedRatings(id, ratingData) : [];
  const policy = options.linkedRatingPolicy ?? (linked.length ? "block" : "unlink");

  if (linked.length > 0 && policy === "block") {
    throw new Error(
      `Viewing session "${id}" has ${linked.length} linked rating(s). Pass linkedRatingPolicy: "unlink" or "delete-ratings".`,
    );
  }

  nextViewing.sessions = nextViewing.sessions.filter((s) => s?.id !== id);

  if (ratingData && linked.length > 0) {
    if (policy === "unlink") {
      for (const r of ratingData.viewings) {
        if (r?.viewingId === id) r.viewingId = null;
      }
      for (const bucket of Object.values(ratingData.seasons)) {
        for (const r of Array.isArray(bucket?.viewings) ? bucket.viewings : []) {
          if (r?.viewingId === id) r.viewingId = null;
        }
      }
      for (const r of ratingData.episodes) {
        if (r?.viewingId === id) r.viewingId = null;
      }
    } else if (policy === "delete-ratings") {
      ratingData.viewings = ratingData.viewings.filter((r) => r?.viewingId !== id);
      for (const [sKey, bucket] of Object.entries(ratingData.seasons)) {
        if (!Array.isArray(bucket?.viewings)) continue;
        bucket.viewings = bucket.viewings.filter((r) => r?.viewingId !== id);
        if (bucket.viewings.length === 0) delete ratingData.seasons[sKey];
      }
      ratingData.episodes = ratingData.episodes.filter((r) => r?.viewingId !== id);
    } else {
      throw new Error(`Unsupported linkedRatingPolicy "${policy}".`);
    }
  }

  return {
    viewingData: nextViewing,
    ratingData,
    removed: nextViewing.sessions.length !== before,
    affectedRatings: linked,
  };
}

/**
 * Bulk marks unwatched episodes (or an entire season / series) as watched
 * without double-counting episodes that are already completed.
 *
 * - `mode: "complete-missing"` (default): marks only episodes not yet completed in pass 1.
 * - `mode: "rewatch"`: logs a cohesive rewatch session for the season or series.
 */
export function bulkMarkSeriesWatched(titleInput, request = {}, options = {}) {
  const now = options.now ?? new Date().toISOString();
  const next = ensureViewingData(titleInput?.viewingData ?? titleInput?.meta?.viewingHistory);
  const summaryBefore = summarizeViewingHistory({ ...titleInput, viewingData: next }, options);
  const mode = request.mode === "rewatch" ? "rewatch" : "complete-missing";
  const scope = request.scope === "series" ? "series" : "season";
  const datePatch = normalizeDateFields(request);
  const createdSessions = [];

  if (mode === "rewatch") {
    const targetSeason = scope === "season" ? Number(request.seasonNumber ?? 1) : null;
    const prevCount =
      scope === "series"
        ? summaryBefore.series?.completedWatchCount ?? 0
        : summaryBefore.series?.seasons.find((s) => s.seasonNumber === targetSeason)?.seasonBulkWatchCount ?? 0;

    const res = upsertViewingSession(
      next,
      {
        scope,
        seasonNumber: targetSeason,
        completed: true,
        isRewatch: true,
        passNumber: Math.max(2, prevCount + 1),
        datePrecision: datePatch.datePrecision,
        watchedOn: datePatch.watchedOn,
        watchedYear: datePatch.watchedYear,
        durationMinutes: request.durationMinutes ?? null,
        note: request.note ?? (scope === "series" ? "Full series rewatch" : `Season ${targetSeason} rewatch`),
      },
      { now, kind: "series" },
    );
    createdSessions.push(res.session);
    return { viewingData: res.viewingData, createdSessions, skippedAlreadyWatched: 0 };
  }

  // `complete-missing`: mark only episodes not yet completed so nothing is double-counted.
  let working = next;
  let skippedAlreadyWatched = 0;
  const targetSeasons =
    scope === "series"
      ? (summaryBefore.series?.seasons ?? []).filter((s) => !s.isSpecial)
      : (summaryBefore.series?.seasons ?? []).filter((s) => s.seasonNumber === Number(request.seasonNumber ?? 1));

  for (const season of targetSeasons) {
    const unwatchedEps = season.episodes.filter((ep) => !ep.completed);
    skippedAlreadyWatched += season.episodes.length - unwatchedEps.length;
    if (!unwatchedEps.length) continue;

    // If caller passes explicit total duration for the remaining episodes,
    // record it on one cohesive bulk season session covering ONLY `unwatchedEps`;
    // otherwise record individual episode completions using known episode runtimes
    // only when `useKnownRuntimes` is explicitly enabled (never fabricating unknown runtimes).
    if (request.durationMinutes != null) {
      const res = upsertViewingSession(
        working,
        {
          scope: "season",
          seasonNumber: season.seasonNumber,
          episodeNumbers: unwatchedEps.map((e) => e.episodeNumber),
          completed: true,
          passNumber: 1,
          datePrecision: datePatch.datePrecision,
          watchedOn: datePatch.watchedOn,
          watchedYear: datePatch.watchedYear,
          durationMinutes: request.durationMinutes,
          note: request.note ?? `Marked ${unwatchedEps.length} remaining episodes watched`,
        },
        { now, kind: "series" },
      );
      working = res.viewingData;
      createdSessions.push(res.session);
    } else {
      const bulkGroupId = nextSessionId("bulk");
      for (const ep of unwatchedEps) {
        const res = upsertViewingSession(
          working,
          {
            scope: "episode",
            seasonNumber: season.seasonNumber,
            episodeNumber: ep.episodeNumber,
            completed: true,
            passNumber: 1,
            bulkGroupId,
            datePrecision: datePatch.datePrecision,
            watchedOn: datePatch.watchedOn,
            watchedYear: datePatch.watchedYear,
            durationMinutes: request.useKnownRuntimes === true ? ep.runtime : null,
            note: request.note ?? "",
          },
          { now, kind: "series" },
        );
        working = res.viewingData;
        createdSessions.push(res.session);
      }
    }
  }

  return { viewingData: working, createdSessions, skippedAlreadyWatched };
}
