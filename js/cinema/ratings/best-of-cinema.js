// Pure Best of Cinema recognition, individual criterion excellence, and
// Best Episodes derivation, search, filtering, and sorting.
//
// Strictly delegates all rating math and qualification rules to
// `rating-engine.js` (`summarizeTitleRating`). Never duplicates title records,
// never persists derived results, and never qualifies legacy ratings without
// structured 10-criterion data.

import { ALL_CRITERIA, CORE_MAX, SUPPORTING_MAX, TOTAL_MAX } from "./rating-rubric.js";
import { formatScore, summarizeTitleRating } from "./rating-engine.js";

const DEFAULT_FORMAT_NAMES = {
  movies: "Movies",
  "web-series": "Web Series",
  sitcoms: "Sitcoms",
  miniseries: "Miniseries",
  documentaries: "Documentaries",
  "documentary-series": "Documentary Series",
};

function norm(value) {
  return String(value ?? "").normalize("NFKC").toLowerCase().trim();
}

function listOf(value) {
  return [value ?? []]
    .flat(Infinity)
    .map((entry) => {
      if (entry && typeof entry === "object") return String(entry.name ?? entry.label ?? "").trim();
      return String(entry ?? "").trim();
    })
    .filter(Boolean);
}

function uniqueStrings(values) {
  const seen = new Set();
  const out = [];
  for (const val of values) {
    const clean = String(val ?? "").trim();
    if (!clean) continue;
    const key = norm(clean);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

function resolveFormatLabel(raw, formatLookup) {
  const explicit = String(raw?.format ?? raw?.formatName ?? "").trim();
  if (explicit) return explicit;
  const formatId = String(raw?.formatId ?? raw?.meta?.formatId ?? "").trim();
  if (formatId) {
    if (formatLookup.has(formatId)) return formatLookup.get(formatId);
    if (DEFAULT_FORMAT_NAMES[formatId]) return DEFAULT_FORMAT_NAMES[formatId];
  }
  const declaredTypes = listOf(raw?.meta?.types);
  if (declaredTypes.length) return declaredTypes[0];
  return raw?.kind === "series" || raw?.type === "series" ? "Web Series" : "Movies";
}

function extractTitleMeta(raw, formatLookup) {
  const meta = raw?.meta && typeof raw.meta === "object" ? raw.meta : {};
  const yearNum = Number(raw?.year ?? meta.year);
  const year = Number.isFinite(yearNum) && yearNum > 0 ? Math.round(yearNum) : null;
  const genres = uniqueStrings([...listOf(raw?.genres), ...listOf(meta.genres)]);
  const languages = uniqueStrings([
    ...listOf(raw?.language),
    ...listOf(raw?.languages),
    ...listOf(meta.originalLanguage),
    ...listOf(meta.languages),
  ]);
  const directors = uniqueStrings([...listOf(raw?.directors), ...listOf(meta.directors)]);
  const creators = uniqueStrings([...listOf(raw?.creators), ...listOf(meta.creators)]);
  const format = resolveFormatLabel(raw, formatLookup);
  const formatId = String(raw?.formatId ?? meta.formatId ?? "").trim() || norm(format);

  return {
    titleId: raw?.id ?? null,
    title: String(raw?.title ?? raw?.name ?? "Untitled").trim() || "Untitled",
    originalTitle: String(raw?.originalTitle ?? meta.originalTitle ?? "").trim(),
    poster: String(raw?.poster ?? meta.poster ?? "").trim(),
    kind: raw?.kind === "series" || raw?.type === "series" ? "series" : "movie",
    format,
    formatId,
    year,
    genres,
    languages,
    directors,
    creators,
    status: String(raw?.status ?? meta.status ?? "").trim(),
  };
}

function makeFormatLookup(formats) {
  const map = new Map();
  for (const item of Array.isArray(formats) ? formats : []) {
    if (item && item.id && item.name) {
      map.set(String(item.id), String(item.name));
    }
  }
  return map;
}

/**
 * Derives Best of Cinema, all 10 Individual Criterion Excellence sections,
 * and Best Episodes dynamically from the central `titles` array.
 *
 * @param {Array<object>} titles
 * @param {object} [options]
 */
export function buildBestOfCinemaCatalog(titles = [], options = {}) {
  const formatLookup = makeFormatLookup(options.formats);
  const bestTitles = [];
  const bestEpisodes = [];
  const criterionBuckets = new Map(
    ALL_CRITERIA.map((criterion) => [
      criterion.id,
      {
        criterionId: criterion.id,
        label: criterion.label,
        group: criterion.group,
        max: criterion.max,
        excellenceThreshold: criterion.excellenceThreshold,
        thresholdLabel: `> ${criterion.excellenceThreshold} / ${criterion.max}`,
        definition: criterion.definition,
        definitionProvisional: criterion.definitionProvisional,
        items: [],
      },
    ]),
  );

  const formatFacetSet = new Set();
  const genreFacetSet = new Set();
  const languageFacetSet = new Set();
  const yearFacetSet = new Set();

  function collectFacets(meta) {
    if (meta.format) formatFacetSet.add(meta.format);
    for (const g of meta.genres) genreFacetSet.add(g);
    for (const l of meta.languages) languageFacetSet.add(l);
    if (meta.year != null) yearFacetSet.add(meta.year);
  }

  for (const rawTitle of Array.isArray(titles) ? titles : []) {
    if (!rawTitle || typeof rawTitle !== "object") continue;
    const summary = summarizeTitleRating(rawTitle, options);
    const meta = extractTitleMeta(rawTitle, formatLookup);

    // Strictly never qualify legacy ratings or non-structured titles.
    const isStructured = summary.scoreScale?.isStructured === true;

    if (isStructured && summary.bestOfCinema === true) {
      collectFacets(meta);
      bestTitles.push({
        ...meta,
        titleRef: rawTitle,
        summary,
        score: summary.score,
        displayScore: summary.displayScore,
        coreTotal: summary.coreTotal,
        displayCoreTotal: summary.displayCoreTotal,
        supportingTotal: summary.supportingTotal,
        displaySupportingTotal: summary.displaySupportingTotal,
        verdict: summary.verdict,
        criteriaAverages: summary.criteriaAverages,
        criterionExcellence: summary.criterionExcellence,
        ratedViewingCount: summary.ratedViewingCount,
      });
    }

    if (isStructured && Array.isArray(summary.criterionExcellence) && summary.criterionExcellence.length > 0) {
      collectFacets(meta);
      for (const hit of summary.criterionExcellence) {
        const bucket = criterionBuckets.get(hit.criterionId);
        if (!bucket) continue;
        bucket.items.push({
          ...meta,
          titleRef: rawTitle,
          summary,
          criterionId: hit.criterionId,
          criterionLabel: hit.label,
          criterionScore: hit.score,
          displayCriterionScore: hit.displayScore,
          criterionMax: hit.max,
          score: summary.score,
          displayScore: summary.displayScore,
          coreTotal: summary.coreTotal,
          displayCoreTotal: summary.displayCoreTotal,
          supportingTotal: summary.supportingTotal,
          displaySupportingTotal: summary.displaySupportingTotal,
          verdict: summary.verdict,
          criteriaAverages: summary.criteriaAverages,
        });
      }
    }

    // Best Episodes: evaluated independently of overall series verdict/completion.
    if (meta.kind === "series" && summary.series && Array.isArray(summary.series.bestEpisodes)) {
      for (const ep of summary.series.bestEpisodes) {
        collectFacets(meta);
        bestEpisodes.push({
          ...meta,
          seriesTitle: meta.title,
          titleRef: rawTitle,
          summary,
          episodeId: ep.id,
          seasonNumber: ep.seasonNumber,
          episodeNumber: ep.episodeNumber,
          episodeCode: ep.episodeCode,
          episodeTitle: ep.title || `Episode ${ep.episodeNumber}`,
          watchedOn: ep.watchedOn,
          note: ep.note,
          score: ep.score,
          displayScore: ep.displayScore,
          coreTotal: ep.coreTotal,
          displayCoreTotal: ep.displayCoreTotal,
          supportingTotal: ep.supportingTotal,
          displaySupportingTotal: ep.displaySupportingTotal,
          verdict: ep.verdict,
          criteria: ep.criteria,
          criterionExcellence: ep.criterionExcellence,
        });
      }
    }
  }

  bestTitles.sort((a, b) => b.coreTotal - a.coreTotal || b.score - a.score || a.title.localeCompare(b.title));
  bestEpisodes.sort(
    (a, b) =>
      b.coreTotal - a.coreTotal ||
      b.score - a.score ||
      a.seriesTitle.localeCompare(b.seriesTitle) ||
      a.seasonNumber - b.seasonNumber ||
      a.episodeNumber - b.episodeNumber,
  );

  const criterionSections = ALL_CRITERIA.map((criterion) => {
    const bucket = criterionBuckets.get(criterion.id);
    bucket.items.sort(
      (a, b) =>
        b.criterionScore - a.criterionScore ||
        b.score - a.score ||
        a.title.localeCompare(b.title),
    );
    return bucket;
  });

  const totalCriterionHonors = criterionSections.reduce((sum, s) => sum + s.items.length, 0);

  return {
    generatedAt: new Date().toISOString(),
    thresholds: {
      bestOfCinemaCore: 45,
      coreMax: CORE_MAX,
      supportingMax: SUPPORTING_MAX,
      totalMax: TOTAL_MAX,
      coreCriterionExcellence: 9,
      supportingCriterionExcellence: 4.5,
    },
    bestTitles,
    criterionSections,
    bestEpisodes,
    facets: {
      formats: [...formatFacetSet].sort((a, b) => a.localeCompare(b)),
      genres: [...genreFacetSet].sort((a, b) => a.localeCompare(b)),
      languages: [...languageFacetSet].sort((a, b) => a.localeCompare(b)),
      years: [...yearFacetSet].sort((a, b) => b - a),
    },
    stats: {
      totalEvaluated: Array.isArray(titles) ? titles.length : 0,
      bestTitlesCount: bestTitles.length,
      bestEpisodesCount: bestEpisodes.length,
      totalCriterionHonors,
      activeCriterionSections: criterionSections.filter((s) => s.items.length > 0).length,
    },
  };
}

function matchesSearch(item, qTokens) {
  if (!qTokens.length) return true;
  const hay = [
    item.title,
    item.originalTitle,
    item.seriesTitle,
    item.episodeTitle,
    item.episodeCode,
    item.format,
    item.year,
    item.verdict,
    ...item.genres,
    ...item.languages,
    ...item.directors,
    ...item.creators,
  ]
    .filter((v) => v != null && v !== "")
    .join(" ")
    .normalize("NFKC")
    .toLowerCase();
  return qTokens.every((token) => hay.includes(token));
}

function matchesMetaFilters(item, state) {
  if (state.format && norm(item.format) !== norm(state.format)) return false;
  if (state.genre && !item.genres.some((g) => norm(g) === norm(state.genre))) return false;
  if (state.language && !item.languages.some((l) => norm(l) === norm(state.language))) return false;
  if (state.year != null && state.year !== "" && Number(item.year) !== Number(state.year)) return false;
  return true;
}

function compareYears(a, b, dir) {
  const ay = a.year;
  const by = b.year;
  if (ay == null && by == null) return 0;
  if (ay == null) return 1;
  if (by == null) return -1;
  return dir * (ay - by);
}

function sortItems(items, sortKey, isCriterionList = false) {
  const copy = [...items];
  copy.sort((a, b) => {
    const titleCmp = String(a.seriesTitle ?? a.title).localeCompare(String(b.seriesTitle ?? b.title));
    switch (sortKey) {
      case "score-desc":
        return b.score - a.score || b.coreTotal - a.coreTotal || titleCmp;
      case "score-asc":
        return a.score - b.score || a.coreTotal - b.coreTotal || titleCmp;
      case "year-desc":
        return compareYears(a, b, -1) || b.score - a.score || titleCmp;
      case "year-asc":
        return compareYears(a, b, 1) || b.score - a.score || titleCmp;
      case "title-asc":
        return titleCmp || b.score - a.score;
      case "criterion-desc":
        if (isCriterionList) {
          return b.criterionScore - a.criterionScore || b.score - a.score || titleCmp;
        }
        return b.coreTotal - a.coreTotal || b.score - a.score || titleCmp;
      case "core-desc":
      default:
        if (isCriterionList) {
          return b.criterionScore - a.criterionScore || b.coreTotal - a.coreTotal || titleCmp;
        }
        return b.coreTotal - a.coreTotal || b.score - a.score || titleCmp;
    }
  });
  return copy;
}

export const BEST_OF_CINEMA_SORTS = Object.freeze([
  { id: "core-desc", label: "Core score highest" },
  { id: "score-desc", label: "Overall score highest" },
  { id: "score-asc", label: "Overall score lowest" },
  { id: "criterion-desc", label: "Criterion score highest" },
  { id: "year-desc", label: "Release year newest" },
  { id: "year-asc", label: "Release year oldest" },
  { id: "title-asc", label: "Title A–Z" },
]);

/**
 * Pure search, filtering (format, genre, language, year), and sorting over a
 * derived `BestOfCinemaCatalog`.
 */
export function filterAndSortBestOfCinema(catalog, queryState = {}) {
  const state = {
    q: String(queryState.q ?? "").trim(),
    format: String(queryState.format ?? "").trim(),
    genre: String(queryState.genre ?? "").trim(),
    language: String(queryState.language ?? "").trim(),
    year: queryState.year === "" || queryState.year == null ? null : Number(queryState.year),
    criterionId: String(queryState.criterionId ?? "").trim(),
    sort: String(queryState.sort ?? "core-desc").trim() || "core-desc",
  };
  const qTokens = state.q ? state.q.normalize("NFKC").toLowerCase().split(/\s+/).filter(Boolean) : [];
  const matches = (item) => matchesMetaFilters(item, state) && matchesSearch(item, qTokens);

  const titles = sortItems(catalog.bestTitles.filter(matches), state.sort, false);
  const episodes = sortItems(catalog.bestEpisodes.filter(matches), state.sort, false);

  const criterionSections = catalog.criterionSections
    .filter((sec) => !state.criterionId || sec.criterionId === state.criterionId)
    .map((sec) => ({
      ...sec,
      items: sortItems(sec.items.filter(matches), state.sort, true),
    }));

  const criterionHonors = criterionSections.reduce((sum, sec) => sum + sec.items.length, 0);

  return {
    state,
    titles,
    criterionSections,
    episodes,
    counts: {
      titles: titles.length,
      criterionHonors,
      episodes: episodes.length,
    },
  };
}

/**
 * Helper to format all 10 criterion averages/scores for display cards.
 */
export function criterionBreakdownEntries(criteriaMap) {
  if (!criteriaMap || typeof criteriaMap !== "object") return [];
  return ALL_CRITERIA.map((criterion) => ({
    id: criterion.id,
    label: criterion.label,
    group: criterion.group,
    max: criterion.max,
    value: criteriaMap[criterion.id],
    displayValue: formatScore(criteriaMap[criterion.id]),
    isExcellent: Number(criteriaMap[criterion.id]) > criterion.excellenceThreshold,
  }));
}
