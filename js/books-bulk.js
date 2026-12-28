import { all, save } from "./store.js";
import { BOOK_FILL_FIELDS, isBookType } from "./catalog.js";
import { bookDetail, searchBooksAny } from "./media.js";
import { MATCH_MIN_SIMILARITY, sequelMarker, titleSimilarity, titleVariants } from "./tmdb-bulk.js";

// Bulk book auto-fill: Open Library first, Google Books as the fallback, the
// same staged title rewrites Cinema uses, and a merge that only ever fills a
// blank. Everything the reader owns — status, rating, type, read dates, the
// adaptation link, notes — is on the protected list and is never written.

export const BOOK_PROTECTED_KEYS = [
  "status",
  "rating",
  "ratingLabel",
  "bookType",
  "firstRead",
  "timesRead",
  "adaptedMovie",
  "link",
  "notionId",
  "done",
  "notes",
];

function blank(value) {
  if (value === null || value === undefined) return true;
  if (Array.isArray(value)) return value.map((entry) => String(entry ?? "").trim()).filter(Boolean).length === 0;
  return String(value).trim() === "";
}

export function bookMissingFields(node) {
  const meta = node?.meta ?? {};
  const missing = [];
  if (blank(meta.cover)) missing.push("cover");
  if (blank(meta.year)) missing.push("year");
  if (blank(meta.genres)) missing.push("genres");
  if (blank(meta.languages)) missing.push("languages");
  return missing;
}

const hasBookId = (node) => Boolean(String(node?.meta?.olKey ?? "").trim() || String(node?.meta?.googleId ?? "").trim());

// A book is only scanned when nothing says it was already looked up. A book that
// already carries an id but still has blanks is looked up again by id, no search.
export function needsBookFill(node) {
  if (!node || !isBookType(node.type)) return false;
  if (node.meta?.olChecked === true) return false;
  return !hasBookId(node) || bookMissingFields(node).length > 0;
}

export function pendingBookFill(nodes = all()) {
  return nodes.filter(needsBookFill);
}

export function unmatchedBooks(nodes = all()) {
  return nodes.filter((node) => isBookType(node.type) && node.meta?.olChecked === true && !hasBookId(node));
}

// ── Matching ───────────────────────────────────────────────────────────────

// An author is a soft signal: Open Library spells names a dozen ways, so a
// matching author adds confidence but a different one never vetoes a match.
function authorScore(wanted, found) {
  const left = String(wanted ?? "").trim().toLowerCase();
  const right = String(found ?? "").trim().toLowerCase();
  if (!left || !right) return 0;
  const a = left.split(/\s+/);
  const b = right.split(/\s+/);
  const shared = a.filter((word) => b.includes(word) && word.length > 1).length;
  return shared ? Math.min(20, shared * 10) : 0;
}

// The safe pick: a result only wins when its title still resembles the query
// (≥ 0.6, the same bar as Cinema) and it carries the sequel number the query
// asked for. `search` is injected so the harness runs this against mock payloads.
export function pickBookMatch(results, node, query = node?.title) {
  const wanted = sequelMarker(query);
  const year = Number(node?.meta?.year) || 0;
  const author = node?.meta?.author;
  let best = null;
  let bestScore = -Infinity;

  for (const item of results ?? []) {
    if (!item || !item.title) continue;
    if (wanted && sequelMarker(item.title) !== wanted) continue;
    const similarity = titleSimilarity(query, item.title);
    if (similarity < MATCH_MIN_SIMILARITY) continue;

    let score = similarity * 60;
    if (year && item.year) {
      const gap = Math.abs(Number(item.year) - year);
      if (gap === 0) score += 30;
      else if (gap <= 1) score += 18;
      else if (gap <= 3) score += 6;
      else score -= 12;
    }
    score += authorScore(author, item.author);
    if (item.cover) score += 2;
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  return best;
}

// Every title rewrite Cinema tries, plus a punctuation pass of its own and each
// of them with the saved author appended — Open Library ranks "Ursula K. Le Guin
// The Dispossessed" above the bare title when the title is generic.
export function bookTitleVariants(node) {
  const title = String(node?.title ?? "").trim();
  const author = String(node?.meta?.author ?? "").trim();
  // Cinema tightens the spaces around a colon ("Jack Ryan: Shadow Recruit")
  // because TMDB wants that spelling; a book catalogue is just as happy with the
  // punctuation gone ("Jack Ryan Shadow Recruit"), so try that form first.
  const spaced = title
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\s*[:\-–—]\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const variants =
    spaced && spaced !== title ? [{ query: spaced, stage: "punctuation" }, ...titleVariants(title)] : titleVariants(title);
  if (!author) return variants;
  const seen = new Set(variants.map((entry) => entry.query.toLowerCase()));
  for (const variant of [...variants]) {
    const withAuthor = `${variant.query} ${author}`;
    if (seen.has(withAuthor.toLowerCase())) continue;
    seen.add(withAuthor.toLowerCase());
    variants.push({ query: withAuthor, stage: `${variant.stage}+author` });
  }
  return variants;
}

// Walks every rewrite, then the whole list again without the author. A plain
// network/HTTP failure is thrown, never turned into "no match".
export async function matchBook(node, search) {
  const title = String(node?.title ?? "").trim();
  if (!title || typeof search !== "function") return null;

  for (const variant of bookTitleVariants(node)) {
    const results = await search(variant.query);
    const match = pickBookMatch(results, node, variant.query);
    if (match) {
      const byTitle = pickBookMatch(results, node, title);
      return { match, stage: variant.stage, query: variant.query, byTitle: Boolean(byTitle) };
    }
  }
  return null;
}

// `replace` is for a manual pick only: the reader chose this book, so the
// book-owned fields are replaced — the protected ones still never are.
export function mergeBookMeta(node, detail, { replace = false } = {}) {
  const meta = { ...(node.meta ?? {}) };
  for (const key of BOOK_FILL_FIELDS) {
    if (BOOK_PROTECTED_KEYS.includes(key)) continue;
    const value = detail?.[key];
    if (blank(value)) continue;
    if (replace || blank(meta[key])) meta[key] = value;
  }
  if (detail?.olKey) meta.olKey = replace || !meta.olKey ? detail.olKey : meta.olKey;
  if (detail?.googleId) meta.googleId = replace || !meta.googleId ? detail.googleId : meta.googleId;
  meta.olChecked = true;
  return meta;
}

export function bookPatchFor(node, detail, options = {}) {
  return { id: node.id, type: "book", meta: mergeBookMeta(node, detail, options) };
}

// ── The run ────────────────────────────────────────────────────────────────

export const bookFill = {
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

export function onBookFillChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function emit() {
  for (const listener of [...listeners]) {
    try {
      listener(bookFill);
    } catch (error) {
      console.error(error);
    }
  }
}

export function bookFillSnapshot() {
  return { ...bookFill, unmatched: [...bookFill.unmatched] };
}

export function isBookFillRunning() {
  return bookFill.running;
}

export function resetBookFill() {
  if (bookFill.running) return bookFillSnapshot();
  Object.assign(bookFill, {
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
  return bookFillSnapshot();
}

export function pauseBookFill() {
  if (!bookFill.running) return bookFillSnapshot();
  controller?.abort();
  return bookFillSnapshot();
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function redraw() {
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new Event("sb:redraw"));
  }
}

// `search`, `detail`, `commit`, `nodes` and `sleep` are injectable so the harness
// runs the real loop against mock Open Library and Google Books payloads.
export async function startBookFill(options = {}) {
  if (bookFill.running) return bookFillSnapshot();
  const {
    nodes = all(),
    search = searchBooksAny,
    detail = bookDetail,
    commit = save,
    pace = 350,
    sleep = wait,
    retry = false,
  } = options;

  const queue = retry ? unmatchedBooks(nodes) : pendingBookFill(nodes);
  Object.assign(bookFill, {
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
    bookFill.running = false;
    bookFill.finished = true;
    emit();
    redraw();
    return bookFillSnapshot();
  }

  if (retry) {
    for (const node of queue) {
      const meta = { ...(node.meta ?? {}) };
      delete meta.olChecked;
      commit({ id: node.id, meta });
    }
  }

  controller = new AbortController();
  const { signal } = controller;

  try {
    for (const node of queue) {
      if (signal.aborted) break;
      bookFill.current = node.title;
      emit();
      try {
        // A book that already has an id is refreshed by id: no search, no risk of
        // a different book.
        const detailPick = hasBookId(node)
          ? { olKey: node.meta.olKey ?? "", googleId: node.meta.googleId ?? "", title: node.title }
          : null;
        let details = null;
        if (detailPick) {
          try {
            details = await detail(detailPick, signal);
          } catch (error) {
            if (error?.name === "AbortError") throw error;
            if (error?.kind === "missing") details = null;
            else throw error;
          }
        }
        if (!details) {
          const resolved = await matchBook(node, (query) => search(query, signal));
          if (!resolved) {
            commit({ id: node.id, meta: { ...(node.meta ?? {}), olChecked: true } });
            bookFill.unmatched.push(node.title);
            details = null;
          } else {
            details = await detail(resolved.match, signal);
          }
        }
        if (details) {
          commit(bookPatchFor(node, details));
          bookFill.matched += 1;
        }
      } catch (error) {
        if (error?.name === "AbortError") break;
        // A network or HTTP hiccup is not a "no match": leave it unmarked so the
        // next run picks it up again.
        bookFill.failed += 1;
      }
      bookFill.done += 1;
      emit();
      if (pace) await sleep(pace);
    }
  } finally {
    const aborted = signal.aborted;
    bookFill.running = false;
    bookFill.paused = aborted && bookFill.done < bookFill.total && !bookFill.error;
    bookFill.finished = !bookFill.paused;
    bookFill.current = "";
    controller = null;
    emit();
    redraw();
  }

  return bookFillSnapshot();
}
