import { all, save, get, openCinemaDetails, captureLocalOwner, isPendingDelete, restorationIntent as storeRestorationIntent, storageStatus } from "./store.js";
import { titleKey } from "./util.js";
import { isCinemaType } from "./catalog.js";
import { searchTmdbAny, tmdbDetailFull } from "./media.js";
import {
  applyManualTmdbPick,
  tmdbCoordinator,
  TMDB_FIELDS,
  runSafeBulkFill,
} from "./tmdb-refresh-guard.js";

// Bulk TMDB auto-fill. Two rules hold the whole module together:
//   1. The merge only writes what is missing, and never a field Notion or the
//      reader already owns (status, rating, types, rewatch, review, ...).
//   2. Every finished item is committed immediately, and every title TMDB could
//      not match is stamped `tmdbChecked`, so a reload resumes where it stopped.

export { PROTECTED_META_KEYS, mergeCinemaMeta, patchFor } from "./tmdb-refresh-guard.js";
import { cinemaRecords, existingMatch, kindOf, providerUpdate } from "./cinema/metadata.js";

function blank(value) {
  if (value === null || value === undefined) return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "object") return Object.values(value).every(blank);
  return String(value).trim() === "";
}

export function missingFields(node) {
  const meta = node?.meta ?? {};
  const missing = [];
  if (blank(meta.poster)) missing.push("poster");
  if (blank(meta.year)) missing.push("year");
  if (blank(meta.genres)) missing.push("genres");
  if (blank(meta.languages)) missing.push("languages");
  if (blank(meta.directors)) missing.push("directors");
  return missing;
}

export function needsFill(node) {
  if (!node || !isCinemaType(node.type)) return false;
  const meta = node.meta ?? {};
  if (meta.tmdbChecked === true) return false;
  return !meta.tmdbId || missingFields(node).length > 0;
}

// Titles with device-local corrections use the per-title refresh path.
function bulkCandidates(nodes = all()) {
  return nodes.filter(n => isCinemaType(n.type) && !openCinemaDetails(n.id).metadata);
}

export function pendingFill(nodes = bulkCandidates()) {
  return nodes.filter(needsFill);
}

export function unmatchedNodes(nodes = bulkCandidates()) {
  return nodes.filter((node) => isCinemaType(node.type) && node.meta?.tmdbChecked === true && !node.meta?.tmdbId);
}

// `/search/multi` returns films, series and people in one list. A series node
// comes back as "tv", so the media_type decides the node type. The year keeps
// remakes apart; a title with no word in common is never accepted, because a
// wrong match is worse than an unmatched title the reader can fix by hand.
export function pickMatch(results, node, year = node?.meta?.year) {
  const wanted = titleKey(node?.title ?? "");
  if (!wanted) return null;
  const targetYear = Number(year) || 0;
  let best = null;
  let bestScore = -Infinity;

  for (const item of results ?? []) {
    if (!item || (item.mediaType !== "movie" && item.mediaType !== "tv")) continue;
    const title = titleKey(item.title ?? item.originalTitle ?? "");
    const original = titleKey(item.originalTitle ?? "");
    let score = 0;
    if (title === wanted || original === wanted) score += 60;
    else if (title.startsWith(wanted) || (title && wanted.startsWith(title))) score += 30;
    else if (title.includes(wanted) || (title && wanted.includes(title))) score += 12;
    else continue;

    if (targetYear && item.year) {
      const gap = Math.abs(Number(item.year) - targetYear);
      if (gap === 0) score += 40;
      else if (gap <= 1) score += 25;
      else if (gap <= 2) score += 8;
      else score -= 15;
    } else if (!targetYear && item.voteCount) {
      score += Math.min(10, item.voteCount / 500);
    }
    score += Math.min(8, Number(item.popularity ?? 0) / 25);
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  return best;
}

// ── Staged fallback for imported titles ────────────────────────────────────
// Notion titles carry the reader's formatting: "Jack Ryan : Shadow Recruit",
// "The Godfather 2", "Il buono ... (The Good, the Bad and the Ugly)". TMDB
// wants the studio spelling, so each title is tried as a short list of
// rewrites, and a rewrite is only accepted when the result still looks like the
// title we asked for.

const SEQUEL_ROMAN = { 2: "II", 3: "III", 4: "IV", 5: "V" };
const ROMAN_SEQUEL = { ii: 2, iii: 3, iv: 4, v: 5 };

function tidy(title) {
  return String(title ?? "")
    .replace(/\s+/g, " ")
    .replace(/\s*:\s*/g, ": ")
    .replace(/\s+[-–—]\s*|\s*[-–—]\s+/g, " ")
    .replace(/\s*,\s*/g, ", ")
    .replace(/\s+([.!?;])/g, "$1")
    .trim();
}

// "The Godfather 2" → "The Godfather Part II", "The Expendables II" → "... 2".
function sequelForms(title) {
  const forms = [];
  const numbered = title.match(/^(.*\S)\s+Part\s+(\d{1,2})$/i);
  if (numbered && SEQUEL_ROMAN[Number(numbered[2])]) forms.push(`${numbered[1]} Part ${SEQUEL_ROMAN[Number(numbered[2])]}`);
  const arabic = title.match(/^(.*[^\s\d].*?)\s+(\d{1,2})$/);
  if (arabic && SEQUEL_ROMAN[Number(arabic[2])]) {
    forms.push(`${arabic[1]} Part ${SEQUEL_ROMAN[Number(arabic[2])]}`, `${arabic[1]} ${SEQUEL_ROMAN[Number(arabic[2])]}`);
  }
  const roman = title.match(/^(.*\S)\s+(ii|iii|iv|v)$/i);
  if (roman) {
    forms.push(`${roman[1]} ${ROMAN_SEQUEL[roman[2].toLowerCase()]}`, `${roman[1]} Part ${roman[2].toUpperCase()}`);
  }
  return forms;
}

// "Guy Richie's The Covenant" → "The Covenant". Only when an article follows,
// so "The Reader's Companion" keeps its owner.
function dropDirectorPossessive(title) {
  const match = title.match(/^(.{1,40}?)['’]s\s+(.*)$/);
  if (!match) return "";
  const rest = match[2].trim();
  return /^(the|a|an)\b/i.test(rest) ? rest : "";
}

function swapCommonForms(title) {
  if (/\bwe are\b/i.test(title)) return title.replace(/\bwe are\b/gi, "We're");
  if (/\bwe['’]re\b/i.test(title)) return title.replace(/\bwe['’]re\b/gi, "We Are");
  return "";
}

export function titleVariants(title) {
  const raw = String(title ?? "").trim();
  if (!raw) return [];
  const out = [];
  const push = (query, stage) => {
    const value = String(query ?? "").trim();
    if (!value) return;
    if (out.some((item) => item.query.toLowerCase() === value.toLowerCase())) return;
    out.push({ query: value, stage });
  };

  const normalized = raw.normalize("NFKC")
    .replace(/^\s*(?:\d{1,4}[.)]|\d{1,4}\s+[-–—:])\s+/, "")
    .replace(/[\p{Cf}\p{So}\uFE0F]/gu, " ").replace(/\s+/g, " ").trim();
  push(normalized, "normalized");
  push(raw, "exact");

  const cleaned = tidy(raw.replace(/\([^)]*\)/g, " "));
  push(cleaned, "clean");

  for (const form of sequelForms(cleaned)) push(form, "sequel");

  const alias = tidy((raw.match(/\(([^)]*)\)/) ?? [])[1]);
  push(alias, "alias");

  push(tidy(dropDirectorPossessive(cleaned)), "prefix");

  for (const base of [cleaned, alias]) {
    for (const form of sequelForms(base)) push(form, "sequel");
    push(tidy(dropDirectorPossessive(base)), "prefix");
    push(tidy(swapCommonForms(base)), "common");
  }

  return out;
}

const similarityText = (text) =>
  String(text ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9\u00c0-\uffff]+/g, " ")
    .trim();

function editDistance(left, right) {
  if (left === right) return 0;
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= right.length; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
    }
    previous = current;
  }
  return previous[right.length];
}

// 1 means the same title. The better of word overlap and letter-level distance,
// so "Dexter Original Sins" still recognises "Dexter: Original Sin" while an
// unrelated film stays at zero.
export function titleSimilarity(left, right) {
  const a = similarityText(left);
  const b = similarityText(right);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const aWords = a.split(" ");
  const bWords = b.split(" ");
  const shared = aWords.filter((word) => bWords.includes(word)).length;
  const overlap = shared / (aWords.length + bWords.length - shared);
  const letters = 1 - editDistance(a, b) / Math.max(a.length, b.length);
  return Math.max(overlap, letters);
}

// A trailing sequel number, arabic or roman, so "The Godfather 2" can never
// settle for "The Godfather".
export function sequelMarker(text) {
  const flat = similarityText(text);
  const arabic = flat.match(/(?:^|\s)(\d{1,2})$/);
  if (arabic) return Number(arabic[1]);
  const roman = flat.match(/(?:^|\s)(ii|iii|iv|v)$/);
  if (roman) return ROMAN_SEQUEL[roman[1]] ?? 0;
  return 0;
}

export const MATCH_MIN_SIMILARITY = 0.6;

// The safe pick: a result is only accepted when its title still resembles the
// query and carries the same sequel number the query asked for.
function pickSimilar(results, query, year) {
  const targetYear = Number(year) || 0;
  let best = null;
  let bestScore = -Infinity;

  for (const item of results ?? []) {
    if (!item || (item.mediaType !== "movie" && item.mediaType !== "tv")) continue;
    const names = [item.title, item.originalTitle].filter(Boolean);
    if (!names.length) continue;
    const wanted = sequelMarker(query);
    let match = null;
    for (const name of names) {
      if (wanted && sequelMarker(name) !== wanted) continue;
      const similarity = titleSimilarity(query, name);
      if (similarity >= MATCH_MIN_SIMILARITY && (!match || similarity > match.similarity)) {
        match = { similarity, name };
      }
    }
    if (!match) continue;

    let score = match.similarity * 60;
    if (targetYear && item.year) {
      const gap = Math.abs(Number(item.year) - targetYear);
      if (gap === 0) score += 40;
      else if (gap <= 1) score += 25;
      else if (gap <= 2) score += 8;
      else score -= 15;
    } else if (!targetYear && item.voteCount) {
      score += Math.min(10, item.voteCount / 500);
    }
    score += Math.min(8, Number(item.popularity ?? 0) / 25);
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  return best;
}

// Walks every rewrite, and retries the whole list without the year before
// giving up. `search(query, { year })` is injected so the harness runs the real
// walk against mock payloads.
export async function matchTitle(node, search, options = {}) {
  const title = String(node?.title ?? "").trim();
  if (!title || typeof search !== "function") return null;
  const year = Number(options.year ?? node?.meta?.year) || 0;
  const variants = titleVariants(title);
  const passes = year ? [year, 0] : [0];

  for (const passYear of passes) {
    for (const variant of variants) {
      const results = await search(variant.query, { year: passYear || null });
      const match = pickSimilar(results, variant.query, passYear);
      if (match) return { match, stage: variant.stage, query: variant.query, year: passYear || null };
    }
  }
  return null;
}

// ── The run ────────────────────────────────────────────────────────────────

export const fill = {
  running: false,
  paused: false,
  finished: false,
  total: 0,
  done: 0,
  matched: 0,
  failed: 0,
  unmatched: [],
  skipped: [],
  current: "",
  error: "",
  retry: false,
};

const listeners = new Set();
let controller = null;

export function onFillChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function emit() {
  for (const listener of [...listeners]) {
    try {
      listener(fill);
    } catch (error) {
      console.error(error);
    }
  }
}

export function fillSnapshot() {
  return { ...fill, unmatched: [...fill.unmatched], skipped: [...(fill.skipped ?? [])] };
}

export function isFillRunning() {
  return fill.running;
}

export function resetFill() {
  if (fill.running) return fillSnapshot();
  Object.assign(fill, {
    paused: false,
    finished: false,
    total: 0,
    done: 0,
    matched: 0,
    failed: 0,
    unmatched: [],
    current: "",
    error: "",
    retry: false,
  });
  emit();
  return fillSnapshot();
}

export function pauseFill() {
  if (!fill.running) return fillSnapshot();
  controller?.abort();
  return fillSnapshot();
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function redraw() {
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new Event("sb:redraw"));
  }
}

// Shared request coordinator for bulk and manual TMDB refreshes. Both paths go
// through these helpers (js/tmdb-refresh-guard.js), so a manual pick supersedes
// an in-flight bulk request for the same title and vice versa.
export {tmdbCoordinator};
export { applyManualTmdbPick };

// `search`, `detail`, `commit`, `nodes` and `sleep` are injectable so the test
// harness runs the real loop against mock TMDB payloads.
export async function startFill(options = {}) {
  if (fill.running) return fillSnapshot();
  const {
    nodes = all(),
    search = searchTmdbAny,
    detail = tmdbDetailFull,
    commit = save,
    pace = 300,
    sleep = wait,
    retry = false,
    getNode = (id) => get(id) ?? null,
    isDeleted = isPendingDelete,
    isStorageOk = () => storageStatus() === "ok",
    restorationIntent = (id) => storeRestorationIntent(id),
  } = options;

  const current = captureLocalOwner();
  const candidates = commit === save ? bulkCandidates(nodes) : nodes;
  const queue = retry ? unmatchedNodes(candidates) : pendingFill(candidates);
  Object.assign(fill, {
    running: true,
    paused: false,
    finished: false,
    total: queue.length,
    done: 0,
    matched: 0,
    failed: 0,
    unmatched: [],
    skipped: [],
    current: "",
    error: "",
    retry,
  });
  emit();

  if (!queue.length) {
    fill.running = false;
    fill.finished = true;
    emit();
    redraw();
    return fillSnapshot();
  }

  controller = new AbortController();
  const { signal } = controller;

  try {
    const result = await runSafeBulkFill({
      queueIds: queue.map((n) => n.id),
      getNode,
      isDeleted,
      isCinemaType,
      matchTitle: (node, reqSignal) => {
        fill.current = node.title;
        emit();
        const mediaType = kindOf(node);
        if (node.meta?.tmdbId) return {match:{tmdbId:node.meta.tmdbId, mediaType}};
        return matchTitle(node, async (query, { year = null } = {}) => {
          const hits = await search(query, { year, signal: reqSignal ?? signal });
          const matches = hits.filter(p=>p.mediaType===mediaType && (!node.meta?.year || !p.year || Number(node.meta.year)===Number(p.year)));
          const exact = matches.filter(p=>titleKey(p.title)===titleKey(query));
          return exact.length>1 ? [] : matches;
        });
      },
      detail: (match, reqSignal) => detail(match, reqSignal ?? signal),
      commit:patch => {
        if (commit === save && (!current() || openCinemaDetails(patch.id).metadata ||
            (patch.meta?.tmdbId && existingMatch(cinemaRecords(),patch.meta,patch.id)))) return null;
        if (commit !== save || !patch.meta?.tmdbId) return commit(patch);
        const original = get(patch.id);
        // Record only fields actually filled by this request. An equal pre-existing
        // value is not proof of provider ownership.
        const added = {tmdbId:patch.meta.tmdbId, mediaType:patch.meta.mediaType};
        for (const key of TMDB_FIELDS) {
          if (blank(original.meta?.[key]) && !blank(patch.meta[key])) added[key]=patch.meta[key];
        }
        const saved = commit(patch);
        if (saved && Object.keys(added).length>2) {
          openCinemaDetails(saved.id).save({metadata:providerUpdate(saved,undefined,added,true)});
        }
        return saved;
      },
      isStorageOk,
      restorationIntent,
      coordinator: tmdbCoordinator,
      retry,
      signal,
      pace,
      sleep,
      onProgress: (progress) => {
        fill.done = progress.done;
        fill.matched = progress.matched;
        fill.failed = progress.failed + progress.refused;
        fill.unmatched = [...progress.unmatched];
        fill.skipped = [...(progress.skipped ?? [])];
        emit();
      },
    });
    fill.done = result.done;
    fill.matched = result.matched;
    fill.failed = result.failed + result.refused;
    fill.unmatched = [...result.unmatched];
    fill.skipped = [...(result.skipped ?? [])];
    if (result.error) fill.error = result.error;
    else if (result.refused > 0 && result.matched === 0) {
      fill.error = "Could not save TMDB details — storage refused the write. Nothing was overwritten.";
    }
  } finally {
    const aborted = signal.aborted;
    fill.running = false;
    fill.paused = aborted && fill.done < fill.total && !fill.error;
    fill.finished = !fill.paused;
    fill.current = "";
    controller = null;
    emit();
    redraw();
  }

  return fillSnapshot();
}
