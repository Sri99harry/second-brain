// Pure rating calculation, aggregation, validation, and state-transition engine
// for Second Brain — Absolute Cinema.
//
// Zero DOM access, zero persistence/sync side effects. All arithmetic and
// qualification checks operate on unrounded floating-point values; display
// formatting (`formatScore`) rounds only at presentation boundaries.

import {
  ALL_CRITERIA,
  BEST_OF_CINEMA_CORE_THRESHOLD,
  CORE_CRITERIA,
  CORE_EXCELLENCE_THRESHOLD,
  CORE_MAX,
  DEFAULT_VERDICT_BANDS,
  SUPPORTING_CRITERIA,
  SUPPORTING_EXCELLENCE_THRESHOLD,
  SUPPORTING_MAX,
  TOTAL_MAX,
  UNFINISHED_VERDICT,
} from "./rating-rubric.js";

const SHOULDNT_WATCH_STATUSES = new Set([
  "shouldnt-watch",
  "shouldn't watch",
  "not gonna watch it anymore",
]);

const UNWATCHED_STATUSES = new Set([
  "to-watch",
  "to watch",
  "yet to watch",
  "not started",
  "not found",
  "downloaded",
]);

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function normStatus(status) {
  return String(status ?? "").trim().toLowerCase();
}

export function isShouldntWatchStatus(status) {
  return SHOULDNT_WATCH_STATUSES.has(normStatus(status));
}

export function isUnwatchedStatus(status) {
  const s = normStatus(status);
  return !s || UNWATCHED_STATUSES.has(s);
}

/**
 * Returns true when a title's viewing status permits structured 75-point
 * ratings (watched/completed, or active/historical series statuses).
 * Unwatched ("To Watch", etc.), "Shouldn't Watch", and "Unfinished" titles
 * are not eligible for completed-work 75-point structured ratings.
 */
export function isEligibleForStructuredRating(status) {
  const s = normStatus(status);
  if (!s) return false;
  if (isShouldntWatchStatus(s) || isUnwatchedStatus(s)) return false;
  if (s === "unfinished") return false;
  return true;
}

/**
 * Evaluates season rating eligibility independently of overall series completion.
 * Series statuses such as "Currently Watching", "Waiting for New Season",
 * "Waiting for Show to End", "On Hold", and "Dropped" remain eligible.
 * If an explicit `seasonStatus` is provided (e.g., Season 1 "Completed" on a
 * series still marked "To Watch", or Season 3 "To Watch" on a running series),
 * that season's own status governs unless the overall series is Shouldn't Watch.
 */
export function isEligibleForSeasonRating(seriesStatus, seasonStatus = null) {
  if (isShouldntWatchStatus(seriesStatus)) return false;
  if (seasonStatus != null && String(seasonStatus).trim() !== "") {
    return isEligibleForStructuredRating(seasonStatus);
  }
  return isEligibleForStructuredRating(seriesStatus);
}

/**
 * Evaluates episode rating eligibility independently of overall series completion.
 */
export function isEligibleForEpisodeRating(seriesStatus, episodeStatus = null) {
  if (isShouldntWatchStatus(seriesStatus)) return false;
  if (episodeStatus != null && String(episodeStatus).trim() !== "") {
    return isEligibleForStructuredRating(episodeStatus);
  }
  return isEligibleForStructuredRating(seriesStatus);
}

/**
 * Formats a numeric score to one decimal place for display without mutating
 * the underlying unrounded calculation value.
 */
export function formatScore(value, decimals = 1) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return value.toFixed(decimals);
}

/**
 * Validates and normalizes a 10-criterion score map.
 * Core criteria accept 0..10 in 0.5 increments; supporting accept 0..5 in 0.5 increments.
 */
export function normalizeCriteriaScores(rawScores) {
  const input = rawScores && typeof rawScores === "object" ? rawScores : {};
  const scores = {};
  const errors = [];

  for (const criterion of ALL_CRITERIA) {
    const raw = input[criterion.id];
    const num = typeof raw === "number" ? raw : raw === "" || raw == null ? NaN : Number(raw);
    if (!Number.isFinite(num)) {
      errors.push(`${criterion.label} is required.`);
      continue;
    }
    if (num < 0 || num > criterion.max) {
      errors.push(`${criterion.label} must be between 0 and ${criterion.max}.`);
      continue;
    }
    // Half-point check: 2 * num must be an exact integer (tolerating float noise).
    if (Math.abs(num * 2 - Math.round(num * 2)) > 1e-9) {
      errors.push(`${criterion.label} must use 0.5-point increments.`);
      continue;
    }
    scores[criterion.id] = Math.round(num * 2) / 2;
  }

  if (errors.length > 0) {
    return {
      valid: false,
      errors,
      scores: null,
      coreTotal: null,
      supportingTotal: null,
      total: null,
    };
  }

  const coreTotal = CORE_CRITERIA.reduce((sum, c) => sum + scores[c.id], 0);
  const supportingTotal = SUPPORTING_CRITERIA.reduce((sum, c) => sum + scores[c.id], 0);
  const total = coreTotal + supportingTotal;

  return {
    valid: true,
    errors: [],
    scores,
    coreTotal,
    supportingTotal,
    total,
  };
}

/**
 * Resolves a continuous verdict label from an unrounded 0..75 score against
 * configurable verdict bands.
 */
export function deriveVerdict(score, verdictBands = DEFAULT_VERDICT_BANDS) {
  if (typeof score !== "number" || !Number.isFinite(score)) return null;
  const bands = Array.isArray(verdictBands) && verdictBands.length ? verdictBands : DEFAULT_VERDICT_BANDS;
  for (const band of bands) {
    const minOk = band.minInclusive === false ? score > band.min : score >= band.min;
    const maxOk = band.maxInclusive === true ? score <= band.max : score < band.max;
    if (minOk && maxOk) return band.label;
  }
  return null;
}

/**
 * Computes Best of Cinema (> 45/50 core) and Individual Criterion Excellence
 * (> 9/10 core or > 4.5/5 supporting) using unrounded values and strict `>`.
 */
export function deriveExcellence(criteriaScores) {
  if (!criteriaScores || typeof criteriaScores !== "object") {
    return {
      coreTotal: null,
      supportingTotal: null,
      total: null,
      bestOfCinema: false,
      criterionExcellence: [],
    };
  }

  let coreTotal = 0;
  let supportingTotal = 0;
  const criterionExcellence = [];

  for (const criterion of CORE_CRITERIA) {
    const val = Number(criteriaScores[criterion.id]);
    if (!Number.isFinite(val)) {
      return {
        coreTotal: null,
        supportingTotal: null,
        total: null,
        bestOfCinema: false,
        criterionExcellence: [],
      };
    }
    coreTotal += val;
    if (val > CORE_EXCELLENCE_THRESHOLD) {
      criterionExcellence.push({
        criterionId: criterion.id,
        label: criterion.label,
        group: "core",
        score: val,
        displayScore: formatScore(val),
        max: criterion.max,
        threshold: CORE_EXCELLENCE_THRESHOLD,
      });
    }
  }

  for (const criterion of SUPPORTING_CRITERIA) {
    const val = Number(criteriaScores[criterion.id]);
    if (!Number.isFinite(val)) {
      return {
        coreTotal: null,
        supportingTotal: null,
        total: null,
        bestOfCinema: false,
        criterionExcellence: [],
      };
    }
    supportingTotal += val;
    if (val > SUPPORTING_EXCELLENCE_THRESHOLD) {
      criterionExcellence.push({
        criterionId: criterion.id,
        label: criterion.label,
        group: "supporting",
        score: val,
        displayScore: formatScore(val),
        max: criterion.max,
        threshold: SUPPORTING_EXCELLENCE_THRESHOLD,
      });
    }
  }

  const total = coreTotal + supportingTotal;
  const bestOfCinema = coreTotal > BEST_OF_CINEMA_CORE_THRESHOLD;

  return {
    coreTotal,
    supportingTotal,
    total,
    bestOfCinema,
    criterionExcellence,
  };
}

/**
 * Equal-weight arithmetic average across a list of normalized criterion score maps.
 */
function averageCriteriaList(entries) {
  if (!entries.length) return null;
  const averages = {};
  for (const criterion of ALL_CRITERIA) {
    let sum = 0;
    for (const entry of entries) {
      sum += entry.criteria[criterion.id];
    }
    averages[criterion.id] = sum / entries.length;
  }
  return averages;
}

function normalizeViewingEntry(raw) {
  if (!raw || typeof raw !== "object") return null;
  const normalized = normalizeCriteriaScores(raw.criteria ?? raw.scores);
  if (!normalized.valid) return null;
  const excellence = deriveExcellence(normalized.scores);
  return {
    id: String(raw.id ?? "").trim() || nextRatingId("rate"),
    viewingId: raw.viewingId != null ? String(raw.viewingId).trim() : null,
    watchedOn: raw.watchedOn != null ? String(raw.watchedOn).trim() : null,
    watchedYear: Number.isFinite(Number(raw.watchedYear)) && Number(raw.watchedYear) > 0
      ? Number(raw.watchedYear)
      : null,
    ratedAt: String(raw.ratedAt ?? "").trim() || null,
    updatedAt: String(raw.updatedAt ?? "").trim() || null,
    note: typeof raw.note === "string" ? raw.note.trim() : "",
    criteria: normalized.scores,
    coreTotal: excellence.coreTotal,
    supportingTotal: excellence.supportingTotal,
    score: excellence.total,
    displayScore: formatScore(excellence.total),
    bestOfCinema: excellence.bestOfCinema,
    criterionExcellence: excellence.criterionExcellence,
  };
}

function summarizeViewingCollection(rawEntries, verdictBands) {
  const entries = (Array.isArray(rawEntries) ? rawEntries : [])
    .map(normalizeViewingEntry)
    .filter(Boolean)
    .map((entry) => ({
      ...entry,
      verdict: deriveVerdict(entry.score, verdictBands),
    }));

  if (!entries.length) {
    return {
      ratedCount: 0,
      entries: [],
      criteriaAverages: null,
      coreTotal: null,
      supportingTotal: null,
      score: null,
      displayScore: null,
      displayCoreTotal: null,
      displaySupportingTotal: null,
      verdict: null,
      bestOfCinema: false,
      criterionExcellence: [],
    };
  }

  const criteriaAverages = averageCriteriaList(entries);
  const excellence = deriveExcellence(criteriaAverages);
  const verdict = deriveVerdict(excellence.total, verdictBands);

  return {
    ratedCount: entries.length,
    entries,
    criteriaAverages,
    coreTotal: excellence.coreTotal,
    supportingTotal: excellence.supportingTotal,
    score: excellence.total,
    displayScore: formatScore(excellence.total),
    displayCoreTotal: formatScore(excellence.coreTotal),
    displaySupportingTotal: formatScore(excellence.supportingTotal),
    verdict,
    bestOfCinema: excellence.bestOfCinema,
    criterionExcellence: excellence.criterionExcellence,
  };
}

function extractLegacyInfo(input) {
  const meta = input?.meta && typeof input.meta === "object" ? input.meta : {};
  const legacyObj = input?.legacy && typeof input.legacy === "object" ? input.legacy : {};
  const rawRating = legacyObj.rating !== undefined ? legacyObj.rating : meta.rating;
  const rawLabel = legacyObj.ratingLabel !== undefined ? legacyObj.ratingLabel : meta.ratingLabel;

  const numeric = rawRating === "" || rawRating == null ? null : Number(rawRating);
  const rating = Number.isFinite(numeric) && numeric > 0 ? numeric : null;
  const ratingLabel = typeof rawLabel === "string" ? rawLabel.trim() : rawLabel != null ? String(rawLabel).trim() : "";

  const hasNumeric = rating !== null;
  const hasLabel = ratingLabel.length > 0;

  return {
    rating,
    ratingLabel,
    hasLegacy: hasNumeric || hasLabel,
    hasNumeric,
    hasLabel,
    displayText: hasLabel ? ratingLabel : hasNumeric ? `${rating}/10` : "",
  };
}

function resolveKind(input) {
  if (input?.kind === "series" || input?.kind === "movie") return input.kind;
  if (input?.episodic === true || input?.type === "series") return "series";
  return "movie";
}

function resolveStatus(input) {
  return String(input?.status ?? input?.meta?.status ?? "").trim();
}

function resolveManualFavorite(input) {
  if (typeof input?.manualFavorite === "boolean") return input.manualFavorite;
  if (typeof input?.ratingData?.manualFavorite === "boolean") return input.ratingData.manualFavorite;
  if (typeof input?.meta?.manualFavorite === "boolean") return input.meta.manualFavorite;
  return input?.favorite === true || input?.meta?.favorite === true;
}

function resolveRatingData(input) {
  const candidate = input?.ratingData ?? input?.meta?.cinemaRating ?? null;
  if (!candidate || typeof candidate !== "object") return createEmptyRatingData();
  return {
    version: Number(candidate.version) || 1,
    unfinished: candidate.unfinished && typeof candidate.unfinished === "object" ? clone(candidate.unfinished) : null,
    viewings: Array.isArray(candidate.viewings) ? clone(candidate.viewings) : [],
    seasons: candidate.seasons && typeof candidate.seasons === "object" ? clone(candidate.seasons) : {},
    episodes: Array.isArray(candidate.episodes) ? clone(candidate.episodes) : [],
  };
}

export function createEmptyRatingData() {
  return {
    version: 1,
    unfinished: null,
    viewings: [],
    seasons: {},
    episodes: [],
  };
}

let idCounter = 0;
function nextRatingId(prefix = "rate") {
  idCounter += 1;
  if (globalThis.crypto?.randomUUID) {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${idCounter}`;
}

function countPreservedStructuredEntries(ratingData) {
  let count = Array.isArray(ratingData?.viewings) ? ratingData.viewings.length : 0;
  for (const seasonRaw of Object.values(ratingData?.seasons ?? {})) {
    if (Array.isArray(seasonRaw?.viewings)) count += seasonRaw.viewings.length;
    else if (seasonRaw?.criteria) count += 1;
  }
  if (Array.isArray(ratingData?.episodes)) count += ratingData.episodes.length;
  return count;
}
function makeScale(scale, label) {
  if (scale === "75-point") {
    return {
      scale: "75-point",
      maxScore: TOTAL_MAX,
      coreMax: CORE_MAX,
      supportingMax: SUPPORTING_MAX,
      isStructured: true,
      isLegacy: false,
      isUnfinished: false,
      label: label ?? "75-point rubric",
    };
  }
  if (scale === "unfinished") {
    return {
      scale: "unfinished",
      maxScore: null,
      coreMax: null,
      supportingMax: null,
      isStructured: false,
      isLegacy: false,
      isUnfinished: true,
      label: label ?? UNFINISHED_VERDICT,
    };
  }
  if (scale === "10-point") {
    return {
      scale: "10-point",
      maxScore: 10,
      coreMax: null,
      supportingMax: null,
      isStructured: false,
      isLegacy: true,
      isUnfinished: false,
      label: label ?? "Legacy 10-point",
    };
  }
  if (scale === "label-only") {
    return {
      scale: "label-only",
      maxScore: null,
      coreMax: null,
      supportingMax: null,
      isStructured: false,
      isLegacy: true,
      isUnfinished: false,
      label: label ?? "Legacy label",
    };
  }
  return {
    scale: "none",
    maxScore: null,
    coreMax: null,
    supportingMax: null,
    isStructured: false,
    isLegacy: false,
    isUnfinished: false,
    label: label ?? "Unrated",
  };
}

function summarizeSeries(ratingData, options, seriesStatus = "") {
  const verdictBands = options.verdictBands ?? DEFAULT_VERDICT_BANDS;
  const includeSpecials = options.includeSpecialsInSeriesAverage === true;
  const seasonMap = ratingData.seasons && typeof ratingData.seasons === "object" ? ratingData.seasons : {};

  const seasonSummaries = [];
  for (const [key, seasonRaw] of Object.entries(seasonMap)) {
    const seasonNumber = Number(seasonRaw?.seasonNumber ?? key);
    if (!Number.isFinite(seasonNumber)) continue;
    const seasonStatus = seasonRaw?.status ?? null;
    if (!isEligibleForSeasonRating(seriesStatus, seasonStatus)) continue;
    const rawEntries = Array.isArray(seasonRaw?.viewings)
      ? seasonRaw.viewings
      : seasonRaw?.criteria
        ? [seasonRaw]
        : [];
    const agg = summarizeViewingCollection(rawEntries, verdictBands);
    const isSpecial = seasonNumber === 0;
    const includedInSeriesAverage = agg.ratedCount > 0 && (!isSpecial || includeSpecials);

    seasonSummaries.push({
      seasonNumber,
      name: String(seasonRaw?.name ?? "").trim() || (isSpecial ? "Specials" : `Season ${seasonNumber}`),
      isSpecial,
      rated: agg.ratedCount > 0,
      includedInSeriesAverage,
      ratedViewingCount: agg.ratedCount,
      criteriaAverages: agg.criteriaAverages,
      coreTotal: agg.coreTotal,
      supportingTotal: agg.supportingTotal,
      score: agg.score,
      displayScore: agg.displayScore,
      displayCoreTotal: agg.displayCoreTotal,
      displaySupportingTotal: agg.displaySupportingTotal,
      verdict: agg.verdict,
      bestOfCinema: agg.bestOfCinema,
      criterionExcellence: agg.criterionExcellence,
      history: agg.entries,
    });
  }

  seasonSummaries.sort((a, b) => a.seasonNumber - b.seasonNumber);

  const contributing = seasonSummaries.filter((s) => s.includedInSeriesAverage);
  let seriesCriteriaAverages = null;
  let seriesExcellence = {
    coreTotal: null,
    supportingTotal: null,
    total: null,
    bestOfCinema: false,
    criterionExcellence: [],
  };
  let seriesVerdict = null;

  if (contributing.length > 0) {
    // Equal-weight average across rated regular seasons (never weighted by
    // episode count or runtime).
    seriesCriteriaAverages = averageCriteriaList(
      contributing.map((s) => ({ criteria: s.criteriaAverages })),
    );
    seriesExcellence = deriveExcellence(seriesCriteriaAverages);
    seriesVerdict = deriveVerdict(seriesExcellence.total, verdictBands);
  }

  // Independent episode ratings (do not affect season or series averages or
  // artist achievement points).
  const episodeSummaries = (Array.isArray(ratingData.episodes) ? ratingData.episodes : [])
    .map((ep) => {
      if (!isEligibleForEpisodeRating(seriesStatus, ep?.status ?? null)) return null;
      const normalized = normalizeViewingEntry(ep);
      if (!normalized) return null;
      const seasonNumber = Number(ep.seasonNumber);
      const episodeNumber = Number(ep.episodeNumber);
      if (!Number.isFinite(seasonNumber) || !Number.isFinite(episodeNumber)) return null;
      const verdict = deriveVerdict(normalized.score, verdictBands);
      return {
        id: normalized.id,
        seasonNumber,
        episodeNumber,
        episodeCode: `S${String(seasonNumber).padStart(2, "0")}E${String(episodeNumber).padStart(2, "0")}`,
        title: String(ep.title ?? "").trim(),
        watchedOn: normalized.watchedOn,
        ratedAt: normalized.ratedAt,
        updatedAt: normalized.updatedAt,
        note: normalized.note,
        criteria: normalized.criteria,
        coreTotal: normalized.coreTotal,
        supportingTotal: normalized.supportingTotal,
        score: normalized.score,
        displayScore: normalized.displayScore,
        displayCoreTotal: formatScore(normalized.coreTotal),
        displaySupportingTotal: formatScore(normalized.supportingTotal),
        verdict,
        bestOfCinema: normalized.bestOfCinema,
        isBestEpisode: normalized.bestOfCinema,
        criterionExcellence: normalized.criterionExcellence,
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.seasonNumber - b.seasonNumber || a.episodeNumber - b.episodeNumber);

  const bestEpisodes = episodeSummaries.filter((ep) => ep.isBestEpisode);

  return {
    ratedSeasonCount: contributing.length,
    totalRatedSeasonsIncludingSpecials: seasonSummaries.filter((s) => s.rated).length,
    hasSpecialsRated: seasonSummaries.some((s) => s.isSpecial && s.rated),
    includeSpecialsInSeriesAverage: includeSpecials,
    criteriaAverages: seriesCriteriaAverages,
    coreTotal: seriesExcellence.coreTotal,
    supportingTotal: seriesExcellence.supportingTotal,
    score: seriesExcellence.total,
    displayScore: formatScore(seriesExcellence.total),
    displayCoreTotal: formatScore(seriesExcellence.coreTotal),
    displaySupportingTotal: formatScore(seriesExcellence.supportingTotal),
    verdict: seriesVerdict,
    bestOfCinema: seriesExcellence.bestOfCinema,
    criterionExcellence: seriesExcellence.criterionExcellence,
    seasons: seasonSummaries,
    episodes: episodeSummaries,
    bestEpisodes,
  };
}

/**
 * Computes the complete RatingSummary for a movie or series title record.
 *
 * Designed as the read interface for Luna's detail page, library adapters,
 * and Best of Cinema views.
 */
export function summarizeTitleRating(titleInput, options = {}) {
  const verdictBands = options.verdictBands ?? DEFAULT_VERDICT_BANDS;
  const kind = resolveKind(titleInput);
  const status = resolveStatus(titleInput);
  const manualFavorite = resolveManualFavorite(titleInput);
  const legacy = extractLegacyInfo(titleInput);
  const ratingData = resolveRatingData(titleInput);

  const baseFavorite = (autoFavorite) => ({
    manualFavorite,
    autoFavorite,
    isFavorite: Boolean(manualFavorite || autoFavorite),
    favoriteSources: {
      manual: manualFavorite,
      automatic: autoFavorite,
    },
  });

  const preservedStructuredCount = countPreservedStructuredEntries(ratingData);

  // Rule: A Shouldn't Watch title must not be treated as rated or watched,
  // while keeping any stored legacy or structured entries preserved on the record.
  if (isShouldntWatchStatus(status)) {
    return {
      titleId: titleInput?.id ?? null,
      kind,
      status,
      eligibleForRating: false,
      ineligibleReason: "shouldnt-watch",
      isUnwatched: false,
      preservedStructuredCount,
      source: "unrated",
      scoreScale: makeScale("none"),
      isUnfinished: false,
      unfinishedNote: "",
      score: null,
      displayScore: null,
      coreTotal: null,
      displayCoreTotal: null,
      supportingTotal: null,
      displaySupportingTotal: null,
      verdict: null,
      bestOfCinema: false,
      criterionExcellence: [],
      criteriaAverages: null,
      ratedViewingCount: 0,
      history: [],
      series: null,
      legacy,
      ...baseFavorite(false),
    };
  }

  const isUnwatched = isUnwatchedStatus(status);

  // For series, seasons or episodes carrying their own eligible status can be
  // evaluated independently of overall series completion.
  if (kind === "series" && !ratingData.unfinished?.active) {
    const series = summarizeSeries(ratingData, options, status);
    if (series.ratedSeasonCount > 0) {
      const autoFavorite = series.verdict === "Masterpiece";
      return {
        titleId: titleInput?.id ?? null,
        kind,
        status,
        eligibleForRating: true,
        ineligibleReason: null,
        isUnwatched,
        preservedStructuredCount,
        source: "structured",
        scoreScale: makeScale("75-point"),
        isUnfinished: false,
        unfinishedNote: "",
        score: series.score,
        displayScore: series.displayScore,
        coreTotal: series.coreTotal,
        displayCoreTotal: series.displayCoreTotal,
        supportingTotal: series.supportingTotal,
        displaySupportingTotal: series.displaySupportingTotal,
        verdict: series.verdict,
        bestOfCinema: series.bestOfCinema,
        criterionExcellence: series.criterionExcellence,
        criteriaAverages: series.criteriaAverages,
        ratedViewingCount: series.ratedSeasonCount,
        history: [],
        series,
        legacy,
        ...baseFavorite(autoFavorite),
      };
    }

    if (isEligibleForStructuredRating(status)) {
      const directSeriesViewings = summarizeViewingCollection(ratingData.viewings, verdictBands);
      if (directSeriesViewings.ratedCount > 0) {
        const autoFavorite = directSeriesViewings.verdict === "Masterpiece";
        return {
          titleId: titleInput?.id ?? null,
          kind,
          status,
          eligibleForRating: true,
          ineligibleReason: null,
          isUnwatched,
          preservedStructuredCount,
          source: "structured",
          scoreScale: makeScale("75-point"),
          isUnfinished: false,
          unfinishedNote: "",
          score: directSeriesViewings.score,
          displayScore: directSeriesViewings.displayScore,
          coreTotal: directSeriesViewings.coreTotal,
          displayCoreTotal: directSeriesViewings.displayCoreTotal,
          supportingTotal: directSeriesViewings.supportingTotal,
          displaySupportingTotal: directSeriesViewings.displaySupportingTotal,
          verdict: directSeriesViewings.verdict,
          bestOfCinema: directSeriesViewings.bestOfCinema,
          criterionExcellence: directSeriesViewings.criterionExcellence,
          criteriaAverages: directSeriesViewings.criteriaAverages,
          ratedViewingCount: directSeriesViewings.ratedCount,
          history: directSeriesViewings.entries,
          series,
          legacy,
          ...baseFavorite(autoFavorite),
        };
      }
    }

    const seriesEligible = isEligibleForStructuredRating(status);
    if (legacy.hasLegacy) {
      const scale = legacy.hasNumeric ? makeScale("10-point") : makeScale("label-only");
      return {
        titleId: titleInput?.id ?? null,
        kind,
        status,
        eligibleForRating: seriesEligible,
        ineligibleReason: seriesEligible ? null : isUnwatched ? "unwatched" : normStatus(status) || "unwatched",
        isUnwatched,
        preservedStructuredCount,
        source: "legacy",
        scoreScale: scale,
        isUnfinished: false,
        unfinishedNote: "",
        score: null,
        displayScore: null,
        coreTotal: null,
        displayCoreTotal: null,
        supportingTotal: null,
        displaySupportingTotal: null,
        verdict: null,
        bestOfCinema: false,
        criterionExcellence: [],
        criteriaAverages: null,
        ratedViewingCount: 0,
        history: [],
        series,
        legacy,
        ...baseFavorite(false),
      };
    }

    return {
      titleId: titleInput?.id ?? null,
      kind,
      status,
      eligibleForRating: seriesEligible,
      ineligibleReason: seriesEligible ? null : isUnwatched ? "unwatched" : normStatus(status) || "unwatched",
      isUnwatched,
      preservedStructuredCount,
      source: "unrated",
      scoreScale: makeScale("none"),
      isUnfinished: false,
      unfinishedNote: "",
      score: null,
      displayScore: null,
      coreTotal: null,
      displayCoreTotal: null,
      supportingTotal: null,
      displaySupportingTotal: null,
      verdict: null,
      bestOfCinema: false,
      criterionExcellence: [],
      criteriaAverages: null,
      ratedViewingCount: 0,
      history: [],
      series,
      legacy,
      ...baseFavorite(false),
    };
  }

  // Rule: Unwatched titles cannot hold structured 75-point ratings until eligible.
  if (isUnwatched) {
    const scale = legacy.hasLegacy
      ? legacy.hasNumeric
        ? makeScale("10-point")
        : makeScale("label-only")
      : makeScale("none");
    return {
      titleId: titleInput?.id ?? null,
      kind,
      status,
      eligibleForRating: false,
      ineligibleReason: "unwatched",
      isUnwatched: true,
      preservedStructuredCount,
      source: legacy.hasLegacy ? "legacy" : "unrated",
      scoreScale: scale,
      isUnfinished: false,
      unfinishedNote: "",
      score: null,
      displayScore: null,
      coreTotal: null,
      displayCoreTotal: null,
      supportingTotal: null,
      displaySupportingTotal: null,
      verdict: null,
      bestOfCinema: false,
      criterionExcellence: [],
      criteriaAverages: null,
      ratedViewingCount: 0,
      history: [],
      series: null,
      legacy,
      ...baseFavorite(false),
    };
  }

  // Rule: Worst — Unfinished non-numerical exception (for abandoned titles).
  if (ratingData.unfinished?.active) {
    return {
      titleId: titleInput?.id ?? null,
      kind,
      status,
      eligibleForRating: false,
      ineligibleReason: "unfinished",
      isUnwatched: false,
      preservedStructuredCount,
      source: "unfinished",
      scoreScale: makeScale("unfinished"),
      isUnfinished: true,
      unfinishedNote: String(ratingData.unfinished.note ?? "").trim(),
      unfinishedAt: ratingData.unfinished.at ?? null,
      score: null,
      displayScore: null,
      coreTotal: null,
      displayCoreTotal: null,
      supportingTotal: null,
      displaySupportingTotal: null,
      verdict: UNFINISHED_VERDICT,
      bestOfCinema: false,
      criterionExcellence: [],
      criteriaAverages: null,
      ratedViewingCount: 0,
      history: [],
      series: kind === "series" ? summarizeSeries(ratingData, options, status) : null,
      legacy,
      ...baseFavorite(false),
    };
  }

  if (!isEligibleForStructuredRating(status)) {
    const scale = legacy.hasLegacy
      ? legacy.hasNumeric
        ? makeScale("10-point")
        : makeScale("label-only")
      : makeScale("none");
    return {
      titleId: titleInput?.id ?? null,
      kind,
      status,
      eligibleForRating: false,
      ineligibleReason: normStatus(status) || "unwatched",
      isUnwatched: false,
      preservedStructuredCount,
      source: legacy.hasLegacy ? "legacy" : "unrated",
      scoreScale: scale,
      isUnfinished: false,
      unfinishedNote: "",
      score: null,
      displayScore: null,
      coreTotal: null,
      displayCoreTotal: null,
      supportingTotal: null,
      displaySupportingTotal: null,
      verdict: null,
      bestOfCinema: false,
      criterionExcellence: [],
      criteriaAverages: null,
      ratedViewingCount: 0,
      history: [],
      series: null,
      legacy,
      ...baseFavorite(false),
    };
  }

  // Movie / standalone: equal-weight average across rated viewings.
  const agg = summarizeViewingCollection(ratingData.viewings, verdictBands);
  if (agg.ratedCount > 0) {
    const autoFavorite = agg.verdict === "Masterpiece";
    return {
      titleId: titleInput?.id ?? null,
      kind,
      status,
      eligibleForRating: true,
      ineligibleReason: null,
      isUnwatched,
      source: "structured",
      scoreScale: makeScale("75-point"),
      isUnfinished: false,
      unfinishedNote: "",
      score: agg.score,
      displayScore: agg.displayScore,
      coreTotal: agg.coreTotal,
      displayCoreTotal: agg.displayCoreTotal,
      supportingTotal: agg.supportingTotal,
      displaySupportingTotal: agg.displaySupportingTotal,
      verdict: agg.verdict,
      bestOfCinema: agg.bestOfCinema,
      criterionExcellence: agg.criterionExcellence,
      criteriaAverages: agg.criteriaAverages,
      ratedViewingCount: agg.ratedCount,
      history: agg.entries,
      series: null,
      legacy,
      ...baseFavorite(autoFavorite),
    };
  }

  // Legacy fallback (untouched 10-point or label-only values).
  if (legacy.hasLegacy) {
    const scale = legacy.hasNumeric ? makeScale("10-point") : makeScale("label-only");
    return {
      titleId: titleInput?.id ?? null,
      kind,
      status,
      eligibleForRating: true,
      ineligibleReason: null,
      isUnwatched,
      source: "legacy",
      scoreScale: scale,
      isUnfinished: false,
      unfinishedNote: "",
      score: null,
      displayScore: null,
      coreTotal: null,
      displayCoreTotal: null,
      supportingTotal: null,
      displaySupportingTotal: null,
      verdict: null,
      bestOfCinema: false,
      criterionExcellence: [],
      criteriaAverages: null,
      ratedViewingCount: 0,
      history: [],
      series: null,
      legacy,
      ...baseFavorite(false),
    };
  }

  return {
    titleId: titleInput?.id ?? null,
    kind,
    status,
    eligibleForRating: true,
    ineligibleReason: null,
    isUnwatched,
    source: "unrated",
    scoreScale: makeScale("none"),
    isUnfinished: false,
    unfinishedNote: "",
    score: null,
    displayScore: null,
    coreTotal: null,
    displayCoreTotal: null,
    supportingTotal: null,
    displaySupportingTotal: null,
    verdict: null,
    bestOfCinema: false,
    criterionExcellence: [],
    criteriaAverages: null,
    ratedViewingCount: 0,
    history: [],
    series: null,
    legacy,
    ...baseFavorite(false),
  };
}

// ── Pure immutable rating-data mutations ───────────────────────────────────

function ensureRatingData(ratingData) {
  if (!ratingData || typeof ratingData !== "object") return createEmptyRatingData();
  return {
    version: Number(ratingData.version) || 1,
    unfinished: ratingData.unfinished ? clone(ratingData.unfinished) : null,
    viewings: Array.isArray(ratingData.viewings) ? clone(ratingData.viewings) : [],
    seasons: ratingData.seasons && typeof ratingData.seasons === "object" ? clone(ratingData.seasons) : {},
    episodes: Array.isArray(ratingData.episodes) ? clone(ratingData.episodes) : [],
  };
}

function buildEntryRecord(input, existing, prefix, now) {
  const normalized = normalizeCriteriaScores(input?.criteria ?? input?.scores);
  if (!normalized.valid) {
    throw new Error(normalized.errors[0] || "Invalid criterion scores.");
  }
  return {
    id: existing?.id || (input?.id ? String(input.id).trim() : nextRatingId(prefix)),
    viewingId: input?.viewingId !== undefined ? (input.viewingId ? String(input.viewingId).trim() : null) : (existing?.viewingId ?? null),
    watchedOn: input?.watchedOn !== undefined ? (input.watchedOn ? String(input.watchedOn).trim() : null) : (existing?.watchedOn ?? null),
    watchedYear: input?.watchedYear !== undefined
      ? (Number.isFinite(Number(input.watchedYear)) && Number(input.watchedYear) > 0 ? Number(input.watchedYear) : null)
      : (existing?.watchedYear ?? null),
    ratedAt: existing?.ratedAt || input?.ratedAt || now,
    updatedAt: now,
    note: input?.note !== undefined ? String(input.note ?? "").trim() : (existing?.note ?? ""),
    criteria: normalized.scores,
  };
}

function assertRatingEligibility(options) {
  if (options && options.status !== undefined && !isEligibleForStructuredRating(options.status)) {
    throw new Error(`Title with status "${options.status || "Unwatched"}" is not eligible for structured ratings.`);
  }
}

export function upsertViewingRating(ratingData, input, options = {}) {
  assertRatingEligibility(options);
  const now = options.now ?? new Date().toISOString();
  const next = ensureRatingData(ratingData);
  // Adding a numerical rating clears an active Unfinished exception.
  next.unfinished = null;

  const targetId = input?.id ? String(input.id).trim() : null;
  const idx = targetId ? next.viewings.findIndex((item) => item?.id === targetId) : -1;
  const existing = idx >= 0 ? next.viewings[idx] : null;
  const record = buildEntryRecord(input, existing, "rate", now);

  if (idx >= 0) next.viewings[idx] = record;
  else next.viewings.push(record);

  return { ratingData: next, entry: record };
}

export function deleteViewingRating(ratingData, ratingId) {
  const next = ensureRatingData(ratingData);
  const id = String(ratingId ?? "").trim();
  const before = next.viewings.length;
  next.viewings = next.viewings.filter((item) => item?.id !== id);
  return { ratingData: next, removed: next.viewings.length !== before };
}

export function setUnfinishedException(ratingData, input = {}, options = {}) {
  const now = options.now ?? new Date().toISOString();
  const next = ensureRatingData(ratingData);
  next.unfinished = {
    active: true,
    note: typeof input?.note === "string" ? input.note.trim() : "",
    at: input?.at ?? now,
    watchedMinutes: Number.isFinite(Number(input?.watchedMinutes)) && Number(input.watchedMinutes) >= 0
      ? Number(input.watchedMinutes)
      : null,
  };
  return { ratingData: next };
}

export function clearUnfinishedException(ratingData) {
  const next = ensureRatingData(ratingData);
  next.unfinished = null;
  return { ratingData: next };
}

export function upsertSeasonRating(ratingData, input, options = {}) {
  const seasonStatus = options.seasonStatus ?? input?.seasonStatus ?? null;
  if (options.status !== undefined || seasonStatus !== null) {
    if (!isEligibleForSeasonRating(options.status ?? "", seasonStatus)) {
      throw new Error("Season is not eligible for structured ratings in its current status.");
    }
  }
  const now = options.now ?? new Date().toISOString();
  const seasonNumber = Number(input?.seasonNumber);
  if (!Number.isFinite(seasonNumber) || seasonNumber < 0) {
    throw new Error("Valid seasonNumber (0 or greater) is required.");
  }
  const next = ensureRatingData(ratingData);
  next.unfinished = null;

  const key = String(seasonNumber);
  const bucket = next.seasons[key] && typeof next.seasons[key] === "object"
    ? next.seasons[key]
    : { seasonNumber, name: "", viewings: [] };

  if (input?.seasonName) bucket.name = String(input.seasonName).trim();
  if (seasonStatus !== null && String(seasonStatus).trim() !== "") bucket.status = String(seasonStatus).trim();
  if (!Array.isArray(bucket.viewings)) bucket.viewings = [];

  const targetId = input?.id ? String(input.id).trim() : null;
  const idx = targetId ? bucket.viewings.findIndex((item) => item?.id === targetId) : -1;
  const existing = idx >= 0 ? bucket.viewings[idx] : null;
  const record = buildEntryRecord(input, existing, `s${seasonNumber}`, now);

  if (idx >= 0) bucket.viewings[idx] = record;
  else bucket.viewings.push(record);

  next.seasons[key] = bucket;
  return { ratingData: next, entry: record };
}

export function deleteSeasonRating(ratingData, seasonNumber, ratingId) {
  const next = ensureRatingData(ratingData);
  const key = String(Number(seasonNumber));
  const bucket = next.seasons[key];
  if (!bucket || !Array.isArray(bucket.viewings)) {
    return { ratingData: next, removed: false };
  }
  const id = String(ratingId ?? "").trim();
  const before = bucket.viewings.length;
  bucket.viewings = bucket.viewings.filter((item) => item?.id !== id);
  const removed = bucket.viewings.length !== before;
  if (bucket.viewings.length === 0) {
    delete next.seasons[key];
  }
  return { ratingData: next, removed };
}

export function upsertEpisodeRating(ratingData, input, options = {}) {
  const episodeStatus = options.episodeStatus ?? input?.episodeStatus ?? null;
  if (options.status !== undefined || episodeStatus !== null) {
    if (!isEligibleForEpisodeRating(options.status ?? "", episodeStatus)) {
      throw new Error("Episode is not eligible for structured ratings in its current status.");
    }
  }
  const now = options.now ?? new Date().toISOString();
  const seasonNumber = Number(input?.seasonNumber);
  const episodeNumber = Number(input?.episodeNumber);
  if (!Number.isFinite(seasonNumber) || seasonNumber < 0) {
    throw new Error("Valid seasonNumber is required.");
  }
  if (!Number.isFinite(episodeNumber) || episodeNumber < 1) {
    throw new Error("Valid episodeNumber (1 or greater) is required.");
  }
  const next = ensureRatingData(ratingData);

  const targetId = input?.id ? String(input.id).trim() : null;
  const idx = targetId
    ? next.episodes.findIndex((item) => item?.id === targetId)
    : next.episodes.findIndex(
        (item) => Number(item?.seasonNumber) === seasonNumber && Number(item?.episodeNumber) === episodeNumber,
      );
  const existing = idx >= 0 ? next.episodes[idx] : null;
  const record = {
    ...buildEntryRecord(input, existing, `s${seasonNumber}e${episodeNumber}`, now),
    seasonNumber,
    episodeNumber,
    title: input?.episodeTitle !== undefined
      ? String(input.episodeTitle ?? "").trim()
      : input?.title !== undefined
        ? String(input.title ?? "").trim()
        : (existing?.title ?? ""),
    ...(episodeStatus !== null && String(episodeStatus).trim() !== ""
      ? { status: String(episodeStatus).trim() }
      : existing?.status ? { status: existing.status } : {}),
  };

  if (idx >= 0) next.episodes[idx] = record;
  else next.episodes.push(record);

  return { ratingData: next, entry: record };
}

export function deleteEpisodeRating(ratingData, ratingIdOrSeason, episodeNumber) {
  const next = ensureRatingData(ratingData);
  const before = next.episodes.length;
  if (episodeNumber === undefined) {
    const id = String(ratingIdOrSeason ?? "").trim();
    next.episodes = next.episodes.filter((item) => item?.id !== id);
  } else {
    const s = Number(ratingIdOrSeason);
    const e = Number(episodeNumber);
    next.episodes = next.episodes.filter(
      (item) => !(Number(item?.seasonNumber) === s && Number(item?.episodeNumber) === e),
    );
  }
  return { ratingData: next, removed: next.episodes.length !== before };
}
