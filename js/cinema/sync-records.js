// Local Cinema adapter for V3. The transport and store own dispatch and writes.
// Keep the original v1 payload as the only copy of the user's data. A pending
// head and its payload always share one verified localStorage write.
import {
  activeDeletionOpId, activeDeletionRevision, canonicalJSON, deletionContext,
  deletionOperationDecision, isMarkerActive, nextDeletionMarker,
  nextRestorationMarker, restorationAuthorized, stampFields,
} from "../sync-core.js";

const same = (a, b) => canonicalJSON(a) === canonicalJSON(b);
const object = v => !!v && typeof v === "object" && !Array.isArray(v);
const key = v => typeof v === "string" && v.length > 0;
function check(ok) {
  if (!ok) throw Error("Unrecognized or inconsistent Cinema record. Saved data was preserved.");
}

export function checkCinemaScope(scope, data) {
  check(key(scope.uid) && object(data) && (data.ownerUid == null || data.ownerUid === scope.uid));
  check(data.schemaVersion === undefined || data.schemaVersion === 1);
  const sync = data.cinemaSync;
  if (sync !== undefined) {
    check(sync?.version === 1 && same(scope, sync.scope) &&
      Array.isArray(sync.pending) && sync.pending.length > 0);
  }
}

// Keys are reversible and unambiguous even for JSON person/assessment IDs.
// Neither ordering, title text, provider ID nor the device determines identity.
export function project(scope, data) {
  const records = new Map();
  const {uid, store, titleId, titleCreatedAt} = scope;
  checkCinemaScope(scope, data);
  function put(kind, sourceId, value) {
    check(key(sourceId) && value !== undefined);
    const type = "cinema_" + kind;
    const parent = store === "details" ? [titleId, titleCreatedAt] : [];
    const id = [type, uid, store, ...parent, sourceId].map(encodeURIComponent).join(":");
    check(!records.has(id));
    records.set(id, {schemaVersion:1, id, type, title:"", content:"", tags:[], links:[],
      meta:{schemaVersion:1, scope, sourceId, value}});
  }
  function rows(kind, list) {
    check(Array.isArray(list));
    for (const item of list) {
      check(object(item));
      put(kind, item.id, item);
    }
  }
  if (store === "details") {
    check(data.version === 1 && key(titleId) && key(titleCreatedAt));
    const {ratingData:rating, viewingData:history, metadata} = data;
    if (rating !== null) {
      check(rating?.version === 1 && object(rating.seasons));
      rows("rating", rating.viewings);
      rows("episode_rating", rating.episodes);
      if (rating.unfinished != null) put("unfinished", "title", rating.unfinished);
      for (const [season, bucket] of Object.entries(rating.seasons)) {
        check(object(bucket));
        const {viewings, ...info} = bucket;
        put("season", season, info);
        check(Array.isArray(viewings));
        for (const entry of viewings) {
          check(key(entry?.id));
          put("season_rating", canonicalJSON([season, entry.id]), {season, entry});
        }
      }
    }
    if (history !== null) {
      check(history?.version === 1);
      rows("viewing", history.sessions);
    }
    rows("relationship", data.relationships ?? []);
    if (data.wantToRewatch === true) put("rewatch", "title", true);
    if (metadata !== undefined) {
      check(metadata?.version === 1 && object(metadata.manual) && object(metadata.base) && object(metadata.provider));
      // The match and manual corrections are intentional. Retain the exact
      // base guard for each correction, never the provider's cache/history.
      if (metadata.tmdbId != null) {
        check(Number.isSafeInteger(metadata.tmdbId) && metadata.tmdbId > 0 &&
          ["movie","tv"].includes(metadata.mediaType));
        put("match", "tmdb", {tmdbId:metadata.tmdbId, mediaType:metadata.mediaType});
      }
      for (const [field, value] of Object.entries(metadata.manual)) {
        put("override", field, {value, base:metadata.base[field] ?? null});
      }
    }
  } else if (store === "notebook") {
    check(data.version === 1);
    rows("journal", data.entries);
    rows("art_ref", data.references);
    rows("technique", data.techniques);
    rows("person_pref", data.people ?? []);
    rows("assessment", data.assessments ?? []);
    rows("character", (data.characters ?? []).map(c => ({
      ...c, portrayals:c.portrayals.map(({missing, ...p}) => p),
    })));
    rows("upcoming", data.upcoming ?? []);
  } else if (store === "formats") {
    // Assignments predate title creation guards. Never bind them to a
    // current title by ID alone or materialize inferred defaults on read.
    rows("format", data.formats ?? []);
  } else {
    check(store === "library" && object(data.prefs) && (data.version === undefined || data.version === 1));
    rows("preset", data.saved);
    for (const [format, filters] of Object.entries(data.prefs)) put("filters", format, filters);
  }
  return records;
}

// Reconstruct the append-only history using the same V3 marker functions
// that created it. A local marker can never authorize a server restoration.
export function verifyHistory(id, marker) {
  if (marker === null) return;
  check(marker?.id === id && Array.isArray(marker.revisions) && marker.revisions.length);
  let prior = null;
  const seen = new Set();
  for (const r of marker.revisions) {
    check(key(r?.at));
    if (r.action === "deleted") {
      check(!isMarkerActive(prior) && key(r.opId) && !seen.has(r.opId));
      seen.add(r.opId);
      prior = nextDeletionMarker(id, prior, r.at, r.opId);
    } else {
      check(r.action === "restored" && isMarkerActive(prior));
      prior = nextRestorationMarker(id, prior, r.at);
    }
  }
  check(same(prior, marker));
}

// Detect a partial edit by an incompatible local writer, including a removed
// pending delete. V3's change detector is not authentication or a receipt.
export function snapshotVersion(records, pending, versionOf) {
  return versionOf({records:Object.fromEntries(records), pending});
}

function inspect(scope, data, versionOf) {
  const records = project(scope, data);
  const pending = new Map();
  const sync = data.cinemaSync;
  if (sync !== undefined) {
    check(sync.snapshot === snapshotVersion(records, sync.pending, versionOf));
    const seen = new Set();
    for (const head of sync.pending) {
      const {id, opId, rev, marker, kind, at, createdRev} = head;
      const record = records.get(id);
      check(key(id) && key(opId) && !pending.has(id) && !seen.has(opId) &&
        Number.isSafeInteger(rev) && Number.isSafeInteger(createdRev) &&
        rev >= createdRev && createdRev > 0 && key(at) && key(head.createdAt));
      seen.add(opId);
      verifyHistory(id, marker);
      if (kind === "delete") {
        check(!record && activeDeletionOpId(marker) === opId && marker.updatedAt === at);
      } else {
        check(kind === "upsert" && record && !isMarkerActive(marker));
      }
      pending.set(id, head);
    }
  }
  return {records, pending};
}

export function stageCinemaRecords(scope, before, after, nextRevision, versionOf) {
  const {records, pending} = inspect(scope, before, versionOf);
  const next = project(scope, after);
  const changed = [...new Set([...records.keys(), ...next.keys()])]
    .filter(id => !same(records.get(id), next.get(id)));
  if (!changed.length) return before.cinemaSync;
  const at = new Date().toISOString();
  let high = 0;
  for (const head of pending.values()) high = Math.max(high, head.rev);
  const rev = nextRevision(high);
  check(Number.isSafeInteger(rev) && rev > high);
  for (const id of changed) {
    const previous = pending.get(id);
    const prior = previous?.marker ?? null;
    const record = next.get(id);
    const opId = crypto.randomUUID();
    const head = {id, rev, opId, at, createdAt:previous?.createdAt ?? at, createdRev:previous?.createdRev ?? rev,
      kind:record ? "upsert" : "delete", marker:prior};
    if (previous?.base) head.base = previous.base;
    if (!record) {
      head.context = deletionContext(prior);
      check(deletionOperationDecision(prior, head).action === "apply");
      head.marker = nextDeletionMarker(id, prior, at, opId);
    } else if (isMarkerActive(prior)) {
      check(previous.base?.opId !== previous.opId);
      const intent = {revision:activeDeletionRevision(prior), opId:previous.opId, opState:"bound-revision"};
      check(restorationAuthorized(intent, prior));
      head.marker = nextRestorationMarker(id, prior, at);
    }
    // The store blocks edits while a durable Cinema dispatch is in flight.
    // Retain the last observed base through coalesced offline edits.
    pending.set(id, head);
  }
  const heads = [...pending.values()];
  return {version:1, scope, pending:heads, snapshot:snapshotVersion(next, heads, versionOf)};
}

// Rebuild V3 clocks without duplicating the body in storage. Identity fields
// keep their original revision. The entire personal value changes as a unit.
export function stampRecord(record, head) {
  const {value, ...identity} = record.meta;
  const base = {...record, createdAt:head.createdAt};
  const initial = stampFields(null, {...base, meta:identity, rev:head.createdRev}, head.createdAt);
  return stampFields(initial, {...base, meta:{...identity, value, opId:head.opId}, rev:head.rev}, head.at);
}

export function inspectCinemaRecords(scope, data, versionOf) {
  const {records, pending} = inspect(scope, data, versionOf);
  const operations = [];
  for (const head of pending.values()) {
    const record = records.get(head.id);
    const live = record ? stampRecord(record, head) : null;
    operations.push({...head, ownerUid:scope.uid, record:live});
    records.delete(head.id);
  }
  return {operations, legacy:[...records.values()]};
}

// Read-only transaction assessment. This does not dispatch, acknowledge,
// resolve a suspension or treat an absence read as a closed attempt.
export function assessCinemaPair(expected, current, observed) {
  if (!expected || !same(expected, current)) return "stale";
  const {id, kind, record, marker} = current;
  if (!key(current.ownerUid) || !observed || observed.id !== id || observed.ownerUid !== current.ownerUid ||
      observed.fromCache !== false || observed.hasPendingWrites !== false ||
      observed.record === undefined || observed.marker === undefined) return "unproven";
  if (observed.marker !== null) {
    try { verifyHistory(id, observed.marker); } catch { return "conflict"; }
  }
  if (kind === "delete") {
    const decision = deletionOperationDecision(observed.marker, current);
    if (decision.reason !== "operation-recorded") return observed.marker || observed.record ? "conflict" : "unproven";
  }
  if (!same(marker, observed.marker) || !same(record, observed.record)) {
    return observed.record === null && observed.marker === null ? "unproven" : "conflict";
  }
  return "matches";
}
