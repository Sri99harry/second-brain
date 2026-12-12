import { all, save } from "./store.js";
import { titleKey } from "./util.js";
import { isCinemaType } from "./catalog.js";
import { searchTmdbAny, tmdbDetailFull } from "./media.js";

// Bulk TMDB auto-fill. Two rules hold the whole module together:
//   1. The merge only writes what is missing, and never a field Notion or the
//      reader already owns (status, rating, types, rewatch, review, ...).
//   2. Every finished item is committed immediately, and every title TMDB could
//      not match is stamped `tmdbChecked`, so a reload resumes where it stopped.

const TMDB_FIELDS = ["poster", "year", "genres", "languages", "directors", "actors", "runTime", "overview"];

// Owned by Notion, by the reader, or by another module: TMDB never touches these,
// not even in a manual re-match.
export const PROTECTED_META_KEYS = [
  "status",
  "ratingLabel",
  "rating",
  "types",
  "rewatch",
  "watchedOn",
  "seen",
  "review",
  "notes",
  "adaptedFrom",
  "whereToWatch",
  "awards",
  "movieSeries",
  "basedOn",
  "link",
  "notionId",
  "done",
];

const listOf = (value) => (Array.isArray(value) ? value.map((item) => String(item ?? "").trim()).filter(Boolean) : []);

function blank(value) {
  if (value === null || value === undefined) return true;
  if (Array.isArray(value)) return listOf(value).length === 0;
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

export function pendingFill(nodes = all()) {
  return nodes.filter(needsFill);
}

export function unmatchedNodes(nodes = all()) {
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

// `replace` is for a manual pick only: the reader said this is the right title,
// so the TMDB-owned fields are replaced — the protected ones still never are.
export function mergeCinemaMeta(node, detail, { replace = false } = {}) {
  const meta = { ...(node.meta ?? {}) };
  for (const key of TMDB_FIELDS) {
    if (PROTECTED_META_KEYS.includes(key)) continue;
    const value = detail?.[key];
    if (blank(value)) continue;
    if (replace || blank(meta[key])) meta[key] = value;
  }
  if (detail?.tmdbId) meta.tmdbId = replace || !meta.tmdbId ? detail.tmdbId : meta.tmdbId;
  if (detail?.mediaType) meta.mediaType = replace || !meta.mediaType ? detail.mediaType : meta.mediaType;
  // The Notion Type property is only filled when it is empty; a saved value wins.
  if (!listOf(meta.types).length && detail?.typeLabel) meta.types = [detail.typeLabel];
  meta.tmdbChecked = true;
  return meta;
}

export function patchFor(node, detail, options = {}) {
  const meta = mergeCinemaMeta(node, detail, options);
  const type = detail?.type && isCinemaType(detail.type) ? detail.type : node.type;
  return { id: node.id, type, meta };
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
  return { ...fill, unmatched: [...fill.unmatched] };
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
  } = options;

  const queue = retry ? unmatchedNodes(nodes) : pendingFill(nodes);
  Object.assign(fill, {
    running: true,
    paused: false,
    finished: false,
    total: queue.length,
    done: 0,
    matched: 0,
    failed: 0,
    unmatched: [],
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

  // A retry clears the mark on the titles it is about to try again.
  if (retry) {
    for (const node of queue) {
      const meta = { ...(node.meta ?? {}) };
      delete meta.tmdbChecked;
      commit({ id: node.id, meta });
    }
  }

  controller = new AbortController();
  const { signal } = controller;

  try {
    for (const node of queue) {
      if (signal.aborted) break;
      fill.current = node.title;
      emit();
      try {
        const results = await search(node.title, { year: node.meta?.year ?? null, signal });
        const match = pickMatch(results, node);
        if (!match) {
          commit({ id: node.id, meta: { ...(node.meta ?? {}), tmdbChecked: true } });
          fill.unmatched.push(node.title);
        } else {
          const details = await detail(match, signal);
          commit(patchFor(node, details));
          fill.matched += 1;
        }
      } catch (error) {
        if (error?.name === "AbortError") break;
        if (error?.kind === "no-key" || error?.kind === "key") {
          fill.error = error.message;
          break;
        }
        // A network or HTTP hiccup is not a "no match": leave it unmarked so the
        // next run picks it up again.
        fill.failed += 1;
      }
      fill.done += 1;
      emit();
      if (pace) await sleep(pace);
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
