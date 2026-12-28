// Shared identity, ownership and request ordering checks for Cinema refreshes.
export const TMDB_FIELDS = Object.freeze([
  "releaseDate", "producers", "tvType", "recommendations",
  "poster",
  "backdrop",
  "year",
  "genres",
  "languages",
  "directors",
  "creators",
  "actors",
  "cast",
  "crew",
  "writers",
  "cinematographers",
  "editors",
  "composers",
  "runTime",
  "overview",
  "originalTitle",
  "tmdbTitle",
  "alternativeTitles",
  "lastAirDate",
  "tagline",
  "productionStatus",
  "externalIds",
  "alternativeArtwork",
  "originCountries",
  "networks",
  "providerCollection",
  "crewCredits",
  "originalLanguage",
  "originalLanguageCode",
  "productionCountries",
  "productionCompanies",
  "tmdbRating",
  "tmdbVoteCount",
  "seasons",
  "seasonDetails",
  "trailers",
  "watchProviders",
]);

export const PROTECTED_META_KEYS = Object.freeze([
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
  "favorite",
  "formatId",
  "industries",
  "cinemaRating",
  "viewingHistory",
]);

const PROTECTED_SET = new Set(PROTECTED_META_KEYS);

const defaultIsCinemaType = (type) => type === "movie" || type === "series";
const listOf = (value) => (Array.isArray(value) ? value.map((v) => String(v ?? "").trim()).filter(Boolean) : []);

function blank(value) {
  if (value === null || value === undefined) return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === "object") return Object.values(value).every(blank);
  return String(value).trim() === "";
}

// Fill missing fields only. Device-local refresh handles known TMDB-owned values.
export function mergeCinemaMeta(node, detail) {
  const meta = { ...(node?.meta ?? {}) };
  if ((meta.tmdbId && detail?.tmdbId && Number(meta.tmdbId)!==Number(detail.tmdbId)) ||
      (meta.mediaType && detail?.mediaType && meta.mediaType!==detail.mediaType)) {
    throw Error("TMDB association conflict.");
  }
  for (const key of TMDB_FIELDS) {
    if (PROTECTED_SET.has(key)) continue;
    const value = detail?.[key];
    if (blank(value)) continue;
    // Historical records carry no proof that a populated value belongs to TMDB.
    if (blank(meta[key]) && !(key === "runTime" && meta.runtime) &&
        !(key === "overview" && (meta.synopsis || meta.description))) meta[key] = value;
  }
  if (detail?.tmdbId && !meta.tmdbId) meta.tmdbId = detail.tmdbId;
  if (detail?.mediaType && !meta.mediaType) meta.mediaType = detail.mediaType;
  if (!listOf(meta.types).length && detail?.typeLabel) meta.types = [detail.typeLabel];
  meta.tmdbChecked = true;
  return meta;
}

export function patchFor(node, detail, options = {}) {
  const meta = mergeCinemaMeta(node, detail, options);
  return { id: node.id, type:node.type, meta };
}

/**
 * Captures the identity invariants of a title before an async TMDB request.
 */
export function captureTitleSnapshot(node) {
  return {
    id: node?.id ?? null,
    type: node?.type ?? "",
    title: String(node?.title ?? "").trim(),
    year: node?.meta?.year ?? null,
    tmdbId: node?.meta?.tmdbId ?? null,
  };
}

/**
 * Coordinates per-title in-flight TMDB requests so overlapping refreshes
 * (bulk vs. manual, or consecutive manual picks) supersede and abort stale ones.
 */
export function createTmdbCoordinator() {
  let seq = 0;
  const activeByTitle = new Map(); // titleId -> { token, kind, controller }

  function begin(titleId, kind = "auto", parentSignal = null) {
    const prev = activeByTitle.get(titleId);
    if (prev) {
      prev.controller?.abort();
    }
    seq += 1;
    const token = seq;
    const controller = new AbortController();
    if (parentSignal) {
      if (parentSignal.aborted) controller.abort();
      else parentSignal.addEventListener("abort", () => controller.abort(), { once: true });
    }
    const entry = { token, kind, controller };
    activeByTitle.set(titleId, entry);
    return {
      token,
      signal: controller.signal,
      isCurrent: () => activeByTitle.get(titleId)?.token === token,
      finish: () => {
        if (activeByTitle.get(titleId)?.token === token) {
          activeByTitle.delete(titleId);
        }
      },
    };
  }

  function supersede(titleId) {
    const prev = activeByTitle.get(titleId);
    if (prev) {
      prev.controller?.abort();
      activeByTitle.delete(titleId);
    }
    seq += 1;
    return seq;
  }

  function isCurrent(titleId, token) {
    return activeByTitle.get(titleId)?.token === token;
  }

  return { begin, supersede, isCurrent };
}

export const tmdbCoordinator = createTmdbCoordinator();

/**
 * Pure post-fetch validation against the latest live store record.
 * Never mutates `latest`; returns `{ apply: true, patch }` or `{ apply: false, reason }`.
 */
export function planSafeTmdbCommit({
  snapshot,
  latest,
  details = null,
  unmatched = false,
  replace = false,
  isDeleted = false,
  isCurrentRequest = true,
  isCinemaType = defaultIsCinemaType,
} = {}) {
  if (!isCurrentRequest) {
    return { apply: false, reason: "superseded" };
  }
  if (!latest || isDeleted) {
    return { apply: false, reason: "deleted" };
  }
  if (!isCinemaType(latest.type)) {
    return { apply: false, reason: "not-cinema" };
  }

  const latestTmdbId = latest.meta?.tmdbId ?? null;
  const latestTitle = String(latest.title ?? "").trim();
  const latestYear = latest.meta?.year ?? null;

  // For manual and bulk runs (including unmatched stamps), verify neither
  // title identity nor TMDB association was changed while the request was pending.
  if (snapshot) {
    if (latestTmdbId !== (snapshot.tmdbId ?? null)) {
      return { apply: false, reason: "tmdb-changed" };
    }
    if (latestTitle !== snapshot.title || latest.type !== snapshot.type || (latestYear ?? null) !== (snapshot.year ?? null)) {
      return { apply: false, reason: "identity-changed" };
    }
  }

  if (unmatched) {
    // Do not stamp tmdbChecked if a manual TMDB match already arrived.
    if (latestTmdbId != null) {
      return { apply: false, reason: "tmdb-changed" };
    }
    return {
      apply: true,
      patch: { id: latest.id, meta: { ...(latest.meta ?? {}), tmdbChecked: true } },
    };
  }

  if (!details || typeof details !== "object") {
    return { apply: false, reason: "no-details" };
  }

  if ((details.type && details.type !== latest.type) ||
      (details.mediaType && details.mediaType !== (latest.type === "series" ? "tv" : "movie")) ||
      (latestTmdbId && details.tmdbId && Number(latestTmdbId) !== Number(details.tmdbId))) {
    return {apply:false, reason:"identity-changed"};
  }
  return {
    apply: true,
    patch: patchFor(latest, details, { replace }),
  };
}

/**
 * Race-safe bulk TMDB fill runner for `js/tmdb-bulk.js`.
 * Re-reads live records after every async step, checks deletion/identity/concurrency
 * guards, and checks commit success before updating progress counters.
 */
export async function runSafeBulkFill({
  queueIds,
  getNode,
  isDeleted = () => false,
  isCinemaType = defaultIsCinemaType,
  matchTitle,
  detail,
  commit,
  isStorageOk = () => true,
  restorationIntent = () => null,
  coordinator = createTmdbCoordinator(),
  retry = false,
  signal = null,
  pace = 0,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  onProgress = () => {},
} = {}) {
  const startedAt = new Date().toISOString();
  const result = {
    total: Array.isArray(queueIds) ? queueIds.length : 0,
    done: 0,
    matched: 0,
    unmatched: [],
    skipped: [],
    failed: 0,
    refused: 0,
    aborted: false,
    error: "",
  };

  if (!result.total) return result;

  // Retry pass clears `tmdbChecked` from the LIVE record only (skipping deleted
  // or already-matched records).
  if (retry) {
    for (const id of queueIds) {
      if (signal?.aborted) break;
      const latest = getNode(id);
      if (!latest || isDeleted(id) || !isCinemaType(latest.type) || latest.meta?.tmdbId) continue;
      if (latest.meta?.tmdbChecked) {
        const meta = { ...(latest.meta ?? {}) };
        delete meta.tmdbChecked;
        commit({ id: latest.id, meta });
      }
    }
  }

  for (const id of queueIds) {
    if (signal?.aborted) {
      result.aborted = true;
      break;
    }
    // A delete followed by an authoritative restoration during this run means
    // the record was recreated; the pending response belongs to the old one.
    const restoredNow = () => {
      const at = restorationIntent(id);
      return Boolean(at) && String(at) >= startedAt;
    };
    if (restoredNow()) {
      result.skipped.push({ id, reason: "restored" });
      result.done += 1;
      continue;
    }

    const initial = getNode(id);
    if (!initial || isDeleted(id) || !isCinemaType(initial.type)) {
      result.skipped.push({ id, reason: "deleted-or-ineligible" });
      result.done += 1;
      continue;
    }

    const snapshot = captureTitleSnapshot(initial);
    const req = coordinator.begin(id, "bulk", signal);

    try {
      const resolved = await matchTitle(initial, req.signal);
      const match = resolved?.match ?? null;

      if (!match) {
        if (restoredNow()) {
          result.skipped.push({ id, reason: "restored" });
        } else {
        const decision = planSafeTmdbCommit({
          snapshot,
          latest: getNode(id),
          unmatched: true,
          replace: false,
          isDeleted: isDeleted(id),
          isCurrentRequest: req.isCurrent(),
          isCinemaType,
        });
        if (!decision.apply) {
          result.skipped.push({ id, reason: decision.reason });
        } else {
          const saved = commit(decision.patch);
          if (!saved || !isStorageOk()) result.refused += 1;
          else result.unmatched.push(snapshot.title);
        }
        }
      } else {
        const details = await detail(match, req.signal);
        if (restoredNow()) {
          result.skipped.push({ id, reason: "restored" });
        } else {
        const decision = planSafeTmdbCommit({
          snapshot,
          latest: getNode(id),
          details,
          replace: false,
          isDeleted: isDeleted(id),
          isCurrentRequest: req.isCurrent(),
          isCinemaType,
        });
        if (!decision.apply) {
          result.skipped.push({ id, reason: decision.reason });
        } else {
          const saved = commit(decision.patch);
          if (!saved || !isStorageOk()) result.refused += 1;
          else result.matched += 1;
        }
        }
      }
    } catch (error) {
      if (error?.name === "AbortError") {
        // Distinguish overall bulk pause from per-title supersession by manual pick.
        if (signal?.aborted) {
          result.aborted = true;
          req.finish();
          break;
        }
        result.skipped.push({ id, reason: "superseded" });
      } else if (error?.kind === "no-key" || error?.kind === "key") {
        result.error = error.message || "TMDB key error";
        req.finish();
        break;
      } else {
        // Transient failure: do not stamp tmdbChecked and do not touch personal fields.
        result.failed += 1;
      }
    } finally {
      req.finish();
    }

    result.done += 1;
    onProgress({ ...result });
    if (pace > 0) await sleep(pace);
  }

  return result;
}

/**
 * Race-safe single-title manual/auto pick helper for `js/views/cinema-panel.js`.
 */
export async function applyManualTmdbPick({
  titleId,
  pick,
  replace = true,
  getNode,
  isDeleted = () => false,
  isCinemaType = defaultIsCinemaType,
  detail,
  commit,
  isStorageOk = () => true,
  restorationIntent = () => null,
  coordinator,
  signal = null,
} = {}) {
  const initial = getNode(titleId);
  if (!initial || isDeleted(titleId) || !isCinemaType(initial.type)) {
    return { applied: false, reason: "deleted" };
  }
  const snapshot = captureTitleSnapshot(initial);
  const startedAt = new Date().toISOString();
  const req = coordinator ? coordinator.begin(titleId, "manual", signal) : null;

  try {
    const details = await detail(pick, req ? req.signal : signal);
    // Deleted and then restored while TMDB was responding: the restored record
    // is a new identity, so the pending response must not be applied.
    const restoredAt = restorationIntent(titleId);
    if (restoredAt && String(restoredAt) >= startedAt) {
      return { applied: false, reason: "restored" };
    }
    const decision = planSafeTmdbCommit({
      snapshot,
      latest: getNode(titleId),
      details,
      replace,
      isDeleted: isDeleted(titleId),
      isCurrentRequest: !signal?.aborted && (req ? req.isCurrent() : true),
      isCinemaType,
    });
    if (!decision.apply) {
      return { applied: false, reason: decision.reason };
    }
    const saved = commit(decision.patch);
    if (!saved || !isStorageOk()) {
      return { applied: false, reason: "save-refused" };
    }
    return { applied: true, node: saved, details };
  } catch (error) {
    if (error?.name === "AbortError") {
      return { applied: false, reason: "superseded" };
    }
    throw error;
  } finally {
    req?.finish();
  }
}
