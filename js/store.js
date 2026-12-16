import { extractLinks, extractTags, resolveLinks, TYPES } from "./parser.js";
import { linkedWithIn, progressIn } from "./para.js";
import { seedNodes } from "./seed.js";
import { titleKey, relaxedKey } from "./util.js";
import {
  activeDeletionRevision,
  compareMarkers,
  deletionContext,
  isMarkerActive,
  mergeNodes,
  restorationAuthorized,
  shouldApplyRemote,
  stampFields,
} from "./sync-core.js";

const NODES_KEY = "sb:v1:nodes";
const SETTINGS_KEY = "sb:v1:settings";
const SEEDED_KEY = "sb:v1:seeded";
const DELETED_KEY = "sb:v1:deleted";
const DELETION_OPS_KEY = "sb:v1:deletion-ops";
const RESTORE_IDS_KEY = "sb:v1:restore-ids";
const RESTORATIONS_KEY = "sb:v1:restorations";
const RESTORATION_REVISIONS_KEY = "sb:v1:restoration-revisions";
const CONFLICTS_KEY = "sb:v1:restoration-conflicts";

const DEFAULT_SETTINGS = {
  geminiKey: "",
  tmdbKey: "",
  youtubeKey: "",
  theme: "dark",
};

let nodes = [];
let settings = { ...DEFAULT_SETTINGS };
let storageState = "ok";
const subscribers = new Set();

// Monotonic per-record edit revision. Timestamps alone cannot order two edits
// written in the same millisecond, so every save consumes the next number from
// a persisted device counter and merges adopt the higher revision.
const REV_SEQ_KEY = "sb:v1:rev-seq";
let revSeq = null;
function nextRev(existing) {
  if (revSeq === null) {
    try {
      revSeq = Number(localStorage.getItem(REV_SEQ_KEY) ?? 0) || 0;
    } catch {
      revSeq = 0;
    }
  }
  // A restored or imported node may be ahead of this device's counter.
  adoptRev(existing?.rev);
  for (const revision of Object.values(existing?.fr ?? {})) adoptRev(revision);
  revSeq += 1;
  try {
    localStorage.setItem(REV_SEQ_KEY, String(revSeq));
  } catch {
    /* keep the in-memory counter; persistence retried on the next save */
  }
  return revSeq;
}
function adoptRev(value) {
  const rev = Number(value);
  if (Number.isFinite(rev) && rev > (revSeq ?? 0)) revSeq = rev;
}

// Ids deleted on this device that the cloud may still hold. They are kept until
// Firestore confirms the delete, so an offline delete is not re-added by the
// next snapshot.
const tombstones = new Set((readJSON(DELETED_KEY, []) || []).filter((id) => typeof id === "string"));
// Durable deletion operation identity and revision context for each pending
// tombstone. Pre-R03 tombstones without an entry are treated as legacy.
const deletionOps = new Map(
  Object.entries(readJSON(DELETION_OPS_KEY, {}) || {})
    .filter(([id, op]) => typeof id === "string" && op && typeof op === "object" && typeof op.opId === "string" && op.opId)
    .map(([id, op]) => [id, cleanDeletionOp(op)]),
);
// Intentional restorations are durable local intent until the cloud transaction
// supersedes the deletion marker. Ordinary edits and saves never add to this.
const restorations = new Map(
  Object.entries(readJSON(RESTORATIONS_KEY, {}) || {})
    .filter(([id, at]) => typeof id === "string" && typeof at === "string"),
);
// Which deletion revision each restoration intent is authorized to supersede.
// Missing entries are legacy/offline intents authorized by timestamp instead.
const restorationRevisions = new Map(
  Object.entries(readJSON(RESTORATION_REVISIONS_KEY, {}) || {})
    .filter(([id, revision]) => typeof id === "string" && typeof revision === "string"),
);
// Conflicting local copies kept for explicit reconciliation after an older
// restoration intent met a newer deletion revision.
const conflicts = new Map(
  Object.entries(readJSON(CONFLICTS_KEY, {}) || {})
    .filter(([id, info]) => typeof id === "string" && info && typeof info === "object"),
);
// Latest deletion marker per id, refreshed from the authoritative listener.
let deletionMarkers = new Map();

export function isRestoring(id) {
  return restorations.has(id);
}

export function restorationIntent(id) {
  return restorations.get(id) ?? null;
}

export function restorationIntents() {
  return new Map(restorations);
}

export function restorationIntentRecord(id) {
  const at = restorations.get(id);
  if (at === undefined) return null;
  return { at, revision: restorationRevisions.get(id) ?? null };
}

export function restorationRevision(id) {
  return restorationRevisions.get(id) ?? null;
}

export function restorationConflict(id) {
  return conflicts.get(id) ?? null;
}

export function markRestorationConflict(id, marker) {
  if (!restorations.has(id) && !conflicts.has(id)) return null;
  const info = {
    at: new Date().toISOString(),
    intentAt: restorations.get(id) ?? null,
    boundRevision: restorationRevisions.get(id) ?? null,
    markerRevision: marker ? activeDeletionRevision(marker) : null,
  };
  conflicts.set(id, info);
  restorations.delete(id);
  restorationRevisions.delete(id);
  persistRestorations();
  persistRestorationRevisions();
  persistConflicts();
  return info;
}

export function clearRestoration(id) {
  const had = restorations.delete(id);
  const revision = restorationRevisions.delete(id);
  if (!had && !revision) return false;
  persistRestorations();
  persistRestorationRevisions();
  return true;
}

function persistRestorations(queue = restorations) {
  try {
    if (!queue.size) localStorage.removeItem(RESTORATIONS_KEY);
    else localStorage.setItem(RESTORATIONS_KEY, JSON.stringify(Object.fromEntries(queue)));
    return true;
  } catch {
    storageState = "error";
    return false;
  }
}

function persistRestorationRevisions(queue = restorationRevisions) {
  try {
    if (!queue.size) localStorage.removeItem(RESTORATION_REVISIONS_KEY);
    else localStorage.setItem(RESTORATION_REVISIONS_KEY, JSON.stringify(Object.fromEntries(queue)));
    return true;
  } catch {
    storageState = "error";
    return false;
  }
}

function persistConflicts(queue = conflicts) {
  try {
    if (!queue.size) localStorage.removeItem(CONFLICTS_KEY);
    else localStorage.setItem(CONFLICTS_KEY, JSON.stringify(Object.fromEntries(queue)));
    return true;
  } catch {
    storageState = "error";
    return false;
  }
}

// IDs whose current active marker came from an authoritative deletion
// listener snapshot. Those markers override live node notifications in either
// callback order (H03); locally transacted markers let a newer remote
// recreation through as before (V02).
const authoritativeActive = new Set();
const markerSource = new Map();

// Active deletion markers are authoritative over stale live copies. An
// intentional restoration keeps its local node so the transactional upload can
// supersede the marker; every other local copy is removed without queuing a
// fresh delete (the cloud record is already gone).
// One revision-aware reconciliation point for authoritative snapshots and
// transaction acknowledgements: incoming markers never replace a newer known
// revision; equal revisions keep provenance; local acknowledgements a snapshot
// has not caught up with survive a preserveLocal snapshot.
export function applyDeletionMarkers(list, { authoritative = true, preserveLocal = false } = {}) {
  const incoming = new Map();
  for (const marker of Array.isArray(list) ? list : []) {
    const id = String(marker?.id ?? "");
    if (id) incoming.set(id, marker);
  }
  const accepted = new Set();
  const stale = new Set();
  if (authoritative) {
    for (const id of [...deletionMarkers.keys()]) {
      if (incoming.has(id)) continue;
      if (preserveLocal && markerSource.get(id) !== "authoritative") continue;
      deletionMarkers.delete(id);
      markerSource.delete(id);
    }
  }
  for (const [id, marker] of incoming) {
    const current = deletionMarkers.get(id) ?? null;
    const order = compareMarkers(marker, current);
    if (current && order < 0) {
      stale.add(id);
      continue;
    }
    deletionMarkers.set(id, marker);
    if (!current || order > 0) markerSource.set(id, authoritative ? "authoritative" : "local");
    else if (order === 0 && authoritative) markerSource.set(id, "authoritative");
    accepted.add(id);
  }
  const active = new Set();
  authoritativeActive.clear();
  for (const [id, marker] of deletionMarkers) {
    if (!isMarkerActive(marker)) continue;
    active.add(id);
    if (markerSource.get(id) === "authoritative") authoritativeActive.add(id);
  }
  let conflictChanged = false;
  let restorationChanged = false;
  let revisionChanged = false;
  for (const [id, marker] of deletionMarkers) {
    if (!isMarkerActive(marker)) continue;
    if (!restorations.has(id)) continue;
    const intent = {
      at: restorations.get(id),
      revision: restorationRevisions.get(id) ?? null,
    };
    if (restorationAuthorized(intent, marker)) continue;
    // The marker carries a later deletion revision than this restoration was
    // authorized for. Stop trying to supersede it and keep the local copy.
    conflicts.set(id, {
      at: new Date().toISOString(),
      intentAt: intent.at,
      boundRevision: intent.revision,
      markerRevision: activeDeletionRevision(marker),
    });
    restorations.delete(id);
    restorationRevisions.delete(id);
    conflictChanged = true;
    restorationChanged = true;
    revisionChanged = true;
  }
  if (restorationChanged) persistRestorations();
  if (revisionChanged) persistRestorationRevisions();
  if (conflictChanged) persistConflicts();
  let changed = false;
  const keep = [];
  for (const node of nodes) {
    if (active.has(node.id) && !restorations.has(node.id) && !conflicts.has(node.id)) {
      changed = true;
      continue;
    }
    keep.push(node);
  }
  if (changed) {
    nodes = keep;
    reindexAll();
    persistNodes();
    emit();
  }
  let queueChanged = false;
  let opsChanged = false;
  // Only an authoritative listener may retire a pending deletion directly;
  // an acknowledgement is retired by sync with its exact operation identity.
  if (authoritative) {
    for (const id of active) {
      if (!tombstones.has(id) && !deletionOps.has(id)) continue;
      const hadTombstone = tombstones.has(id);
      const hadOp = deletionOps.has(id);
      retireDeletion(id);
      if (hadTombstone && !tombstones.has(id)) queueChanged = true;
      if (hadOp && !deletionOps.has(id)) opsChanged = true;
    }
  }
  return {
    changed: changed || queueChanged || opsChanged || conflictChanged || restorationChanged || revisionChanged,
    markers: new Map(deletionMarkers),
    active,
    accepted,
    stale,
  };
}

export function knownMarker(id) {
  return deletionMarkers.get(id) ?? null;
}

function persistTombstones(queue = tombstones) {
  try {
    localStorage.setItem(DELETED_KEY, JSON.stringify([...queue]));
    return true;
  } catch {
    storageState = "error";
    return false;
  }
}

function cleanDeletionOp(raw) {
  const context = raw.context && typeof raw.context === "object"
    ? {
        state: String(raw.context.state ?? ""),
        revisions: Number.isFinite(Number(raw.context.revisions)) ? Number(raw.context.revisions) : 0,
        activeRevision: raw.context.activeRevision == null ? null : String(raw.context.activeRevision),
        lastAction: String(raw.context.lastAction ?? ""),
        lastAt: String(raw.context.lastAt ?? ""),
      }
    : null;
  return {
    opId: String(raw.opId),
    at: typeof raw.at === "string" ? raw.at : "",
    legacy: raw.legacy === true,
    status: raw.status === "ambiguous" ? "ambiguous" : "pending",
    lifecycle: raw.lifecycle === "create" || raw.lifecycle === "retire" ? raw.lifecycle : null,
    context,
  };
}

function persistDeletionOps(queue = deletionOps) {
  try {
    if (!queue.size) localStorage.removeItem(DELETION_OPS_KEY);
    else localStorage.setItem(DELETION_OPS_KEY, JSON.stringify(Object.fromEntries(queue)));
    return true;
  } catch {
    storageState = "error";
    return false;
  }
}

function newDeletionOpId() {
  try {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  } catch {
    /* non-secure context */
  }
  return `d_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

function createDeletionOperation(id, { legacy = false } = {}) {
  return {
    opId: newDeletionOpId(),
    at: new Date().toISOString(),
    legacy: Boolean(legacy),
    status: "pending",
    lifecycle: "create",
    context: deletionContext(deletionMarkers.get(id) ?? null),
  };
}

function reloadDeletionState() {
  tombstones.clear();
  for (const id of readJSON(DELETED_KEY, []) || []) {
    if (typeof id === "string") tombstones.add(id);
  }
  deletionOps.clear();
  const stored = readJSON(DELETION_OPS_KEY, {}) || {};
  const storedOps = new Map();
  for (const [id, raw] of Object.entries(stored)) {
    if (typeof id !== "string" || !raw || typeof raw !== "object") continue;
    if (typeof raw.opId !== "string" || !raw.opId) continue;
    storedOps.set(id, cleanDeletionOp(raw));
  }
  const recoveredCreations = new Set();
  const retireIds = [];
  let queueChanged = false;
  let opsChanged = false;
  for (const [id, op] of storedOps) {
    if (op.lifecycle === "retire") {
      // A durable retirement marker means the deletion was already settled.
      // Finish removing both keys and never rebuild the tombstone.
      retireIds.push(id);
      queueChanged = true;
      opsChanged = true;
      continue;
    }
    if (tombstones.has(id)) {
      deletionOps.set(id, op);
      continue;
    }
    if (op.lifecycle === "create" && op.status === "pending") {
      // The create marker is written before the queue entry, so an operation
      // without its tombstone is an interrupted deletion: recover the queue
      // with the original operation identity and context.
      tombstones.add(id);
      deletionOps.set(id, op);
      recoveredCreations.add(id);
      queueChanged = true;
      continue;
    }
    // Without durable create or retire proof an orphan operation may be an
    // interrupted deletion or an interrupted retirement. Hold it explicitly
    // unresolved instead of discarding it or authorizing a delete.
    if (op.status !== "ambiguous") {
      op.status = "ambiguous";
      opsChanged = true;
    }
    deletionOps.set(id, op);
  }
  for (const id of retireIds) {
    tombstones.delete(id);
    deletionOps.delete(id);
  }
  if (queueChanged) {
    if (!persistTombstones()) {
      // Never drop the durable retirement marker while its queue entry may
      // still exist; keep the pair for the next recovery attempt.
      const storedRetired = readJSON(DELETED_KEY, []);
      for (const id of retireIds) {
        deletionOps.set(id, cleanDeletionOp(stored[id]));
        if (Array.isArray(storedRetired) && storedRetired.includes(id)) tombstones.add(id);
      }
      return recoveredCreations;
    }
  }
  if (opsChanged) persistDeletionOps();
  return recoveredCreations;
}

// Retire a tombstone and its operation as one durable transition. The retire
// marker is written before the queue entry disappears, so an interruption can
// neither lose the settled state nor rebuild a queue entry from the operation.
function retireDeletion(id, expectedOpId = null) {
  const op = deletionOps.get(id);
  if (expectedOpId !== null && expectedOpId !== undefined && op && op.opId !== expectedOpId) return false;
  if (!op && !tombstones.has(id)) return true;
  if (op && op.lifecycle !== "retire") {
    const previous = op.lifecycle;
    op.lifecycle = "retire";
    if (!persistDeletionOps()) {
      op.lifecycle = previous;
      return false;
    }
  }
  if (tombstones.has(id)) {
    const nextQueue = new Set(tombstones);
    nextQueue.delete(id);
    if (!persistTombstones(nextQueue)) return false;
    tombstones.delete(id);
  }
  if (op) {
    const nextOps = new Map(deletionOps);
    nextOps.delete(id);
    const persisted = persistDeletionOps(nextOps);
    deletionOps.delete(id);
    return persisted;
  }
  return true;
}

export function deletionOperation(id) {
  const op = deletionOps.get(id);
  if (!op) return null;
  return { ...op, context: op.context ? { ...op.context } : null };
}

// Durably record the operation before any server transaction starts. Returns
// null when storage refuses the metadata so the caller must not dispatch.
export function ensureDeletionOperation(id) {
  if (!tombstones.has(id)) return null;
  let op = deletionOps.get(id);
  if (op) {
    if (op.lifecycle === "retire" || op.status === "ambiguous") return null;
  } else {
    op = createDeletionOperation(id, { legacy: true });
    deletionOps.set(id, op);
  }
  if (!persistDeletionOps()) return null;
  if (!persistTombstones()) return null;
  persistNodes();
  return deletionOperation(id);
}

export function markDeletionAmbiguous(id, expectedOpId = null) {
  const op = deletionOps.get(id);
  if (!op) return false;
  if (expectedOpId && op.opId !== expectedOpId) return false;
  if (op.status === "ambiguous") return true;
  op.status = "ambiguous";
  return persistDeletionOps();
}

export function isPendingDelete(id) {
  return tombstones.has(id);
}

export function pendingDeletes() {
  return [...tombstones];
}

export function flushableDeletes() {
  return [...tombstones].filter((id) => {
    const op = deletionOps.get(id);
    return op?.status !== "ambiguous" && op?.lifecycle !== "retire";
  });
}

export function ambiguousDeletes() {
  const ids = new Set();
  for (const id of tombstones) {
    const op = deletionOps.get(id);
    if (op?.status === "ambiguous" || op?.lifecycle === "retire") ids.add(id);
  }
  for (const [id, op] of deletionOps) {
    if (op.status === "ambiguous" || op.lifecycle === "retire") ids.add(id);
  }
  return [...ids];
}

export function dropTombstone(id, expectedOpId = null) {
  return retireDeletion(id, expectedOpId);
}

export function subscribe(fn) {
  subscribers.add(fn);
  return () => subscribers.delete(fn);
}

function emit() {
  subscribers.forEach((fn) => fn());
}

function readJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

// This app's own throwaway copies: a probe's restore point, an older build's
// snapshot. They are never read by the app, so a full disk can reclaim them.
const SNAPSHOT_KEY = /^sb:(?:v\d+:)?(?:[a-z-]+:)?(?:backup|snapshot)/i;

function pruneSnapshots() {
  const removed = [];
  try {
    for (let index = localStorage.length - 1; index >= 0; index -= 1) {
      const key = localStorage.key(index);
      if (!key || key === NODES_KEY || key === DELETED_KEY || !SNAPSHOT_KEY.test(key)) continue;
      localStorage.removeItem(key);
      removed.push(key);
    }
  } catch {
    /* private mode: nothing to reclaim */
  }
  return removed;
}

function isQuotaError(error) {
  return error?.name === "QuotaExceededError" || /quota|exceeded/i.test(error?.message ?? "");
}

function digestText(text) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${text.length}:${(hash >>> 0).toString(16)}`;
}

// Writes the whole list, and says whether the browser accepted it. A full
// localStorage is usually an old snapshot, so one is dropped and the write
// retried once — the import must not look finished while nothing was saved.
function persistNodes() {
  const payload = JSON.stringify(nodes);
  try {
    localStorage.setItem(NODES_KEY, payload);
    storageState = "ok";
    return true;
  } catch (error) {
    if (isQuotaError(error) && pruneSnapshots().length) {
      try {
        localStorage.setItem(NODES_KEY, payload);
        storageState = "ok";
        return true;
      } catch {
        /* the payload itself is too large */
      }
    }
    storageState = "error";
    return false;
  }
}

function persistSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    storageState = "error";
  }
}

export function newId() {
  return `n_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

function cleanStamps(fm) {
  if (!fm || typeof fm !== "object" || Array.isArray(fm)) return null;
  const entries = Object.entries(fm).filter(([key, value]) =>
    key && typeof value === "string" && Number.isFinite(Date.parse(value)),
  );
  return entries.length ? Object.fromEntries(entries) : null;
}

function cleanRevisions(fr) {
  if (!fr || typeof fr !== "object" || Array.isArray(fr)) return null;
  const entries = Object.entries(fr)
    .map(([key, value]) => [key, Number(value)])
    .filter(([key, value]) => key && Number.isFinite(value) && value > 0);
  return entries.length ? Object.fromEntries(entries) : null;
}

function normalise(raw) {
  const now = new Date().toISOString();
  const type = TYPES.includes(raw.type) ? raw.type : "thought";
  const node = {
    id: String(raw.id || newId()),
    title: String(raw.title || "Untitled").trim() || "Untitled",
    type,
    content: String(raw.content ?? ""),
    createdAt: raw.createdAt || now,
    updatedAt: raw.updatedAt || raw.createdAt || now,
    tags: Array.isArray(raw.tags) ? raw.tags.map((t) => String(t).toLowerCase()) : [],
    links: Array.isArray(raw.links) ? raw.links : [],
    meta: cleanMeta(raw.meta),
  };
  const fm = cleanStamps(raw.fm);
  if (fm) node.fm = fm;
  const fr = cleanRevisions(raw.fr);
  if (fr) node.fr = fr;
  const rev = Number(raw.rev);
  if (Number.isFinite(rev) && rev > 0) node.rev = rev;
  return node;
}

// Firestore refuses a document holding `undefined`, so a field cleared in the
// editor is dropped here instead of failing the write.
function cleanMeta(meta) {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return {};
  return Object.fromEntries(Object.entries(meta).filter(([, value]) => value !== undefined));
}

function titleMap(extra) {
  const map = new Map();
  for (const node of nodes) map.set(titleKey(node.title), node);
  if (extra) map.set(titleKey(extra.title), extra);
  return map;
}

function reindexAll(records = nodes) {
  const base = new Map();
  const relaxed = new Map();
  for (const node of records) {
    base.set(titleKey(node.title), node);
    relaxed.set(relaxedKey(node.title), node);
  }

  // A relation exported by Notion arrives as the CSV cell text, so it can be
  // "Health - Fitness" where the node is "Health & Fitness". Left alone the
  // token dangles and the area box stays empty; rewriting it to the node's own
  // title heals data imported before the importer learned to do this itself.
  const repair = (content, map) =>
    String(content ?? "").replace(/\[\[([^[\]\n]{1,140})\]\]/g, (full, raw) => {
      const title = raw.trim();
      if (!title || map.get(titleKey(title))) return full;
      const node = relaxed.get(relaxedKey(title));
      return node ? `[[${node.title}]]` : full;
    });

  for (const node of records) {
    const key = titleKey(node.title);
    const previous = base.get(key);
    // The node's own title sits on top of the shared map while it resolves, so a
    // self-link resolves to itself even when another page holds the same title
    // (the old per-node map did exactly that, at O(N) instead of O(N²)).
    base.set(key, node);
    node.content = repair(node.content, base);
    node.links = resolveLinks(extractLinks(node.content), base);
    node.tags = [...new Set([...node.tags, ...extractTags(node.content), ...extractTags(node.title)])];
    if (previous === undefined) base.delete(key);
    else base.set(key, previous);
  }
}

// On interruption, the persisted library decides which queue changes committed.
// The journal records direction: restored ids are explicit restorations; ids
// removed by a replacement import never gain restoration intent just because
// the old node is still present when the journal is replayed. Version 3 also
// records prior restoration, revision and conflict state plus a digest of the
// node payload; when the node write did not commit, that metadata is put back.
function recoverRestore(stored) {
  const journal = readJSON(RESTORE_IDS_KEY, null);
  if (!journal || !Array.isArray(stored)) return;
  const live = new Set(stored.map(node => node.id));
  const structured = !Array.isArray(journal) && typeof journal === "object";
  const restoredIds = structured
    ? (Array.isArray(journal.restored) ? journal.restored.filter(id => typeof id === "string") : [])
    : journal.filter(id => typeof id === "string");
  const removedIds = structured
    ? (Array.isArray(journal.removed) ? journal.removed.filter(id => typeof id === "string") : [])
    : [];
  const hasDigest = structured && typeof journal.nodes === "string";
  const rawNodes = hasDigest ? localStorage.getItem(NODES_KEY) : null;
  const nodesCommitted = hasDigest ? rawNodes !== null && digestText(rawNodes) === journal.nodes : null;
  let tombChanged = false;
  let opsChanged = false;
  let restoredChanged = false;
  let revisionChanged = false;
  let conflictChanged = false;
  const reconcile = (id, intentional) => {
    if (live.has(id)) {
      if (tombstones.delete(id)) tombChanged = true;
      if (deletionOps.delete(id)) opsChanged = true;
      if (intentional && !restorations.has(id)) {
        restorations.set(id, new Date().toISOString());
        restoredChanged = true;
      }
    } else {
      if (!tombstones.has(id)) {
        tombstones.add(id);
        tombChanged = true;
      }
      if (restorations.delete(id)) restoredChanged = true;
      if (restorationRevisions.delete(id)) revisionChanged = true;
    }
  };
  // Legacy array journals did not record direction; reconcile membership only.
  for (const id of restoredIds) reconcile(id, structured);
  for (const id of removedIds) reconcile(id, false);
  if (nodesCommitted === false && journal.prior && typeof journal.prior === "object") {
    for (const [id, entry] of Object.entries(journal.prior)) {
      if (!entry || typeof entry !== "object") continue;
      const restoration = live.has(id) && typeof entry.restoration === "string" ? entry.restoration : null;
      const revision = restoration && typeof entry.revision === "string" ? entry.revision : null;
      const conflict = live.has(id) && entry.conflict && typeof entry.conflict === "object" ? entry.conflict : null;
      const priorOp = entry.deletionOp && typeof entry.deletionOp === "object" ? cleanDeletionOp(entry.deletionOp) : null;
      if (JSON.stringify(deletionOps.get(id) ?? null) !== JSON.stringify(priorOp)) {
        if (priorOp) deletionOps.set(id, priorOp);
        else deletionOps.delete(id);
        opsChanged = true;
      }
      if ((restorations.get(id) ?? null) !== restoration) {
        if (restoration === null) restorations.delete(id);
        else restorations.set(id, restoration);
        restoredChanged = true;
      }
      if ((restorationRevisions.get(id) ?? null) !== revision) {
        if (revision === null) restorationRevisions.delete(id);
        else restorationRevisions.set(id, revision);
        revisionChanged = true;
      }
      if (JSON.stringify(conflicts.get(id) ?? null) !== JSON.stringify(conflict)) {
        if (conflict === null) conflicts.delete(id);
        else conflicts.set(id, conflict);
        conflictChanged = true;
      }
    }
  }
  const tombOk = tombChanged ? persistTombstones() : true;
  const opsOk = opsChanged ? persistDeletionOps() : true;
  const restoreOk = restoredChanged ? persistRestorations() : true;
  const revisionOk = revisionChanged ? persistRestorationRevisions() : true;
  const conflictOk = conflictChanged ? persistConflicts() : true;
  if (tombOk && opsOk && restoreOk && revisionOk && conflictOk) localStorage.removeItem(RESTORE_IDS_KEY);
}

export function boot() {
  const stored = readJSON(NODES_KEY, null);
  reloadDeletionState();
  recoverRestore(stored);
  settings = { ...DEFAULT_SETTINGS, ...readJSON(SETTINGS_KEY, {}) };

  if (Array.isArray(stored) && stored.length) {
    nodes = stored.map(normalise);
  } else if (!localStorage.getItem(SEEDED_KEY)) {
    nodes = seedNodes().map(normalise);
    try {
      localStorage.setItem(SEEDED_KEY, "1");
    } catch {
      storageState = "error";
    }
    persistNodes();
  } else {
    nodes = [];
  }

  reindexAll();
  if (tombstones.size) {
    const before = nodes.length;
    nodes = nodes.filter((node) => !tombstones.has(node.id) || restorations.has(node.id) || conflicts.has(node.id));
    if (nodes.length !== before) reindexAll();
  }
  if (storageState === "ok") persistNodes();
  return { settings: getSettings(), storage: storageState };
}

// One id -> node map over the current store. Snapshot-sized callers (the sync
// merge) build it once instead of re-deriving it from `all()` per document.
export function nodeMap() {
  const map = new Map();
  for (const node of nodes) map.set(node.id, node);
  return map;
}

export function all() {
  return [...nodes].sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
}

export function allByCreated() {
  return [...nodes].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
}

export function get(id) {
  return nodes.find((node) => node.id === id) ?? null;
}

export function findByTitle(title) {
  return nodes.find((node) => titleKey(node.title) === titleKey(title)) ?? null;
}

// `silent` updates memory only: a bulk import writes a thousand nodes, and one
// persist plus one repaint per node would repaint the page a thousand times.
export function save(input, { silent = false } = {}) {
  const now = new Date().toISOString();
  const existing = input.id ? get(input.id) : null;
  const clean = normalise({
    ...(existing ?? {}),
    ...input,
    id: existing ? existing.id : input.id || newId(),
    createdAt: existing ? existing.createdAt : input.createdAt || now,
    updatedAt: now,
  });
  // Ordinary edits never restore a record with an active durable deletion
  // marker. Only an explicit import (restoration intent) may supersede it.
  const marker = deletionMarkers.get(clean.id);
  if (!restorations.has(clean.id) && !conflicts.has(clean.id) && isMarkerActive(marker)) {
    return null;
  }

  const map = titleMap(clean);
  clean.links = resolveLinks(extractLinks(clean.content), map);
  clean.tags = [...new Set([...clean.tags, ...extractTags(clean.content), ...extractTags(clean.title)])];
  // Allocate before the retirement attempt: a failed save still consumes the
  // sequence number, so a retried save orders strictly above any earlier write.
  clean.rev = nextRev(existing);
  const base = stampFields(existing, clean, now);

  if (tombstones.has(base.id) || deletionOps.has(base.id)) {
    // Saving over a pending deletion retires it. The dispatched server
    // deletion cannot be recalled, so bind a durable restoration intent to
    // this save first: any session, now or after a reload, must supersede
    // the authoritative marker with this newer record.
    const hadIntent = restorations.has(base.id);
    if (!hadIntent) restorations.set(base.id, now);
    if (!persistRestorations()) {
      if (!hadIntent) restorations.delete(base.id);
      storageState = "error";
      return null;
    }
    if (!retireDeletion(base.id)) {
      storageState = "error";
      return null;
    }
  }

  const index = nodes.findIndex((node) => node.id === base.id);
  if (index >= 0) nodes[index] = base;
  else nodes.unshift(base);
  if (!silent) {
    persistNodes();
    emit();
  }
  return base;
}

// Ends a silent batch: one write, one repaint. Returns whether the browser
// accepted the write, so a caller can say so instead of failing quietly.
export function flush() {
  const saved = persistNodes();
  emit();
  return saved;
}

export function remove(id, { silent = false } = {}) {
  const before = nodes.length;
  nodes = nodes.filter((node) => node.id !== id);
  if (nodes.length !== before) {
    tombstones.add(id);
    deletionOps.set(id, createDeletionOperation(id));
    const hadRestoration = restorations.delete(id);
    const hadRevision = restorationRevisions.delete(id);
    if (hadRestoration) persistRestorations();
    if (hadRevision || hadRestoration) persistRestorationRevisions();
    if (conflicts.delete(id)) persistConflicts();
    // The durable create marker is written before the queue entry so recovery
    // can rebuild a queue entry lost to a partial write; sync still refuses to
    // dispatch until ensureDeletionOperation verifies both writes were accepted.
    const opsOk = persistDeletionOps();
    const queueOk = persistTombstones();
    if (opsOk || queueOk) {
      if (!silent) {
        persistNodes();
        emit();
      }
    } else if (!silent) {
      emit();
    }
    if (!(opsOk && queueOk)) storageState = "error";
  }
}

// Apply documents that came from Firestore. The newer updatedAt wins on both
// sides, and a soft-deleted document removes the node here too — otherwise the
// next snapshot would bring back something deleted on the other device.
export function applyRemote(list) {
  const docs = Array.isArray(list) ? list : [];
  if (!docs.length) return false;
  // One id -> node map for the whole batch: updates keep their position, new
  // ids append and deletes drop out, so the rebuilt list matches the old
  // per-document array surgery in exactly one pass.
  const map = new Map();
  for (const node of nodes) map.set(node.id, node);
  let changed = false;
  for (const raw of docs) {
    const id = String(raw?.id ?? "");
    if (!id) continue;
    if (raw.deleted) {
      // A pending restoration or preserved conflict copy survives a stale
      // removal notification; explicit reconciliation decides its fate.
      if (restorations.has(id) || conflicts.has(id)) continue;
      if (map.delete(id)) changed = true;
      continue;
    }
    // Deleted here but the delete has not reached Firestore yet: a snapshot from
    // before that delete must not put the node back on screen.
    if (tombstones.has(id)) continue;
    const incoming = normalise(raw);
    adoptRev(incoming.rev);
    // A listener-confirmed active marker wins over a live node notification
    // whichever callback fires first.
    if (authoritativeActive.has(id)) continue;
    const existing = map.get(id);
    if (!existing) {
      map.set(id, incoming);
      changed = true;
    } else if (shouldApplyRemote(incoming, existing)) {
      const merged = mergeNodes(existing, incoming);
      merged.id = id;
      adoptRev(merged.rev);
      map.set(id, merged);
      changed = true;
    }
  }
  if (!changed) return false;
  nodes = [...map.values()];
  reindexAll();
  persistNodes();
  emit();
  return true;
}

export function backlinksOf(node) {
  if (!node) return [];
  const key = titleKey(node.title);
  return nodes.filter((other) => {
    if (other.id === node.id) return false;
    return other.links.some(
      (link) => link.id === node.id || (link.id === null && titleKey(link.title) === key),
    );
  });
}

export function outgoingLinks(node) {
  if (!node) return [];
  return node.links.map((link) => ({
    ...link,
    node: link.id ? get(link.id) : findByTitle(link.title),
  }));
}

// Relation and rollup logic lives in para.js so the Brain Agent can use it
// without a storage module; here it is bound to the live node list.
export function linkedWith(node, types = null) {
  return linkedWithIn(node, nodes, types);
}

export function nodesOfType(type) {
  return all().filter((node) => node.type === type);
}

// Live rollup, recomputed on every render and never persisted: completed linked
// tasks over all linked tasks. Notion's rollup computes the same number.
export function projectProgress(project) {
  return progressIn(project, nodes);
}

export function danglingLinks() {
  const seen = new Map();
  for (const node of nodes) {
    for (const link of node.links) {
      if (link.id) continue;
      const key = titleKey(link.title);
      if (!seen.has(key)) seen.set(key, { title: link.title, from: [] });
      seen.get(key).from.push(node.id);
    }
  }
  return [...seen.values()];
}

export function stats() {
  const tags = new Set();
  let links = 0;
  const byType = Object.fromEntries(TYPES.map((type) => [type, 0]));
  for (const node of nodes) {
    node.tags.forEach((tag) => tags.add(tag));
    links += node.links.length;
    byType[node.type] = (byType[node.type] ?? 0) + 1;
  }
  return { nodes: nodes.length, tags: tags.size, links, byType };
}

export function getSettings() {
  return { ...settings };
}

export function setSettings(patch) {
  settings = { ...settings, ...patch };
  persistSettings();
  emit();
  return getSettings();
}

export function hasKey(name) {
  return Boolean(String(settings[name] ?? "").trim());
}

export function storageStatus() {
  return storageState;
}

export function exportData({ includeKeys = false } = {}) {
  const payload = {
    app: "second-brain",
    version: 1,
    exportedAt: new Date().toISOString(),
    nodes,
  };
  if (includeKeys) payload.settings = { ...settings };
  return payload;
}

export function importData(payload, { mode = "replace" } = {}) {
  const incoming = Array.isArray(payload) ? payload : payload?.nodes;
  if (!Array.isArray(incoming)) {
    throw new Error("That file has no nodes array.");
  }
  const existingIds = new Set(nodes.map(node => node.id));
  const clean = incoming.map(normalise);
  let nextNodes = clean;
  if (mode !== "replace") {
    // Reindexing mutates content, links and tags. Leave live records untouched.
    const byId = new Map(nodes.map(node => [node.id, { ...node }]));
    for (const node of clean) byId.set(node.id, node);
    nextNodes = [...byId.values()];
  }
  reindexAll(nextNodes);
  const live = new Set(nextNodes.map(node => node.id));
  const nextDeletes = new Set(tombstones);
  const restoredIds = [];
  for (const id of live) {
    if (nextDeletes.delete(id)) restoredIds.push(id);
  }
  const removedIds = [];
  for (const { id } of nodes) {
    if (!live.has(id) && !nextDeletes.has(id)) {
      nextDeletes.add(id);
      removedIds.push(id);
    }
  }
  const previousOps = new Map(deletionOps);
  const nextOps = new Map(previousOps);
  for (const id of restoredIds) {
    if (nextOps.get(id)?.status !== "ambiguous") nextOps.delete(id);
  }
  for (const id of removedIds) {
    if (!nextOps.has(id)) nextOps.set(id, createDeletionOperation(id));
  }
  for (const id of [...nextOps.keys()]) {
    if (nextOps.get(id)?.status === "ambiguous") continue;
    if (!nextDeletes.has(id)) nextOps.delete(id);
  }
  const opsChangedIds = [...new Set([...previousOps.keys(), ...nextOps.keys()])]
    .filter((id) => JSON.stringify(previousOps.get(id) ?? null) !== JSON.stringify(nextOps.get(id) ?? null));
  // Every created, changed or retired operation is journaled and staged with
  // the other metadata before the node write, so new deletions for this import
  // survive an interruption and a refused write cancels the whole import.
  const now = new Date().toISOString();
  const nextRestorations = new Map(restorations);
  for (const id of [...nextRestorations.keys()]) {
    if (!live.has(id)) nextRestorations.delete(id);
  }
  const nextRevisions = new Map(restorationRevisions);
  for (const id of [...nextRevisions.keys()]) {
    if (!live.has(id) || !nextRestorations.has(id)) nextRevisions.delete(id);
  }
  const nextConflicts = new Map(conflicts);
  for (const id of [...nextConflicts.keys()]) {
    if (!live.has(id)) nextConflicts.delete(id);
  }
  // Bringing back a node that was not live here (or was pending delete), or
  // explicitly importing a conflicted local record, is an explicit
  // restoration. New ids from an import are recorded too, and sync clears the
  // intent once no cloud marker is active for them.
  const restoredSet = new Set(restoredIds);
  const importedSet = new Set(clean.map(node => node.id));
  for (const id of live) {
    const explicit = importedSet.has(id)
      && (restoredSet.has(id) || !existingIds.has(id) || conflicts.has(id));
    if (!explicit) continue;
    nextConflicts.delete(id);
    if (nextRestorations.has(id)) continue;
    nextRestorations.set(id, now);
    const marker = deletionMarkers.get(id);
    if (isMarkerActive(marker)) nextRevisions.set(id, activeDeletionRevision(marker));
    else nextRevisions.delete(id);
  }
  const restorationsChanged = nextRestorations.size !== restorations.size
    || [...nextRestorations].some(([id, at]) => restorations.get(id) !== at);
  const revisionsChanged = nextRevisions.size !== restorationRevisions.size
    || [...nextRevisions].some(([id, revision]) => restorationRevisions.get(id) !== revision);
  const conflictsChanged = nextConflicts.size !== conflicts.size
    || [...nextConflicts].some(([id, info]) => JSON.stringify(conflicts.get(id)) !== JSON.stringify(info));
  const includeSettings = payload?.settings && typeof payload.settings === "object";
  const nextSettings = includeSettings ? { ...settings, ...payload.settings } : settings;
  const changedMeta = new Set();
  const noteChanges = (current, next, same = (a, b) => (a ?? null) === (b ?? null)) => {
    for (const id of new Set([...current.keys(), ...next.keys()])) {
      if (!same(current.get(id), next.get(id))) changedMeta.add(id);
    }
  };
  noteChanges(restorations, nextRestorations);
  noteChanges(restorationRevisions, nextRevisions);
  noteChanges(conflicts, nextConflicts, (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null));
  const priorMeta = {};
  for (const id of new Set([...changedMeta, ...opsChangedIds])) {
    priorMeta[id] = {
      restoration: restorations.get(id) ?? null,
      revision: restorationRevisions.get(id) ?? null,
      conflict: conflicts.get(id) ?? null,
      deletionOp: previousOps.get(id) ?? null,
    };
  }
  const hasJournal = restoredIds.length > 0 || removedIds.length > 0 || changedMeta.size > 0 || opsChangedIds.length > 0;
  const targetNodes = JSON.stringify(nextNodes);

  // Write nodes last. Never prune backups to make room for an import.
  const undo = [];
  const stage = (key, value) => {
    const previous = localStorage.getItem(key);
    localStorage.setItem(key, value);
    undo.push([key, previous]);
  };
  try {
    if (hasJournal) {
      // Direction-aware journal with prior restoration, revision and conflict
      // state so an interruption before the node write rolls metadata back.
      stage(RESTORE_IDS_KEY, JSON.stringify({
        version: 3,
        restored: restoredIds,
        removed: removedIds,
        nodes: digestText(targetNodes),
        prior: priorMeta,
      }));
    }
    stage(SEEDED_KEY, "1");
    if (includeSettings) stage(SETTINGS_KEY, JSON.stringify(nextSettings));
    stage(DELETED_KEY, JSON.stringify([...nextDeletes]));
    if (opsChangedIds.length) {
      stage(DELETION_OPS_KEY, nextOps.size ? JSON.stringify(Object.fromEntries(nextOps)) : "{}");
    }
    if (restorationsChanged) {
      stage(RESTORATIONS_KEY, nextRestorations.size ? JSON.stringify(Object.fromEntries(nextRestorations)) : "{}");
    }
    if (revisionsChanged) {
      stage(RESTORATION_REVISIONS_KEY, nextRevisions.size ? JSON.stringify(Object.fromEntries(nextRevisions)) : "{}");
    }
    if (conflictsChanged) {
      stage(CONFLICTS_KEY, nextConflicts.size ? JSON.stringify(Object.fromEntries(nextConflicts)) : "{}");
    }
    localStorage.setItem(NODES_KEY, targetNodes);
  } catch {
    storageState = "error";
    let incomplete = false;
    for (const [key, previous] of undo.reverse()) {
      if (key === RESTORE_IDS_KEY && incomplete) break;
      try {
        if (previous === null) localStorage.removeItem(key);
        else localStorage.setItem(key, previous);
      } catch {
        incomplete = true;
      }
    }
    if (incomplete) throw new Error("Backup import cancelled. Storage rollback incomplete. Free space and reload before retrying.");
    throw new Error("Backup import cancelled. Browser storage is full or blocked.");
  }
  nodes = nextNodes;
  settings = nextSettings;
  tombstones.clear();
  for (const id of nextDeletes) tombstones.add(id);
  deletionOps.clear();
  for (const [id, op] of nextOps) deletionOps.set(id, op);
  restorations.clear();
  for (const [id, at] of nextRestorations) restorations.set(id, at);
  restorationRevisions.clear();
  for (const [id, revision] of nextRevisions) restorationRevisions.set(id, revision);
  conflicts.clear();
  for (const [id, info] of nextConflicts) conflicts.set(id, info);
  if (restorationsChanged && !restorations.size) persistRestorations();
  if (revisionsChanged && !restorationRevisions.size) persistRestorationRevisions();
  if (conflictsChanged && !conflicts.size) persistConflicts();
  storageState = "ok";
  if (hasJournal) localStorage.removeItem(RESTORE_IDS_KEY);
  emit();
  return nodes.length;
}

export function clearAll() {
  for (const node of nodes) {
    tombstones.add(node.id);
    deletionOps.set(node.id, createDeletionOperation(node.id));
  }
  nodes = [];
  if (restorations.size) {
    restorations.clear();
    persistRestorations();
  }
  if (restorationRevisions.size) {
    restorationRevisions.clear();
    persistRestorationRevisions();
  }
  if (conflicts.size) {
    conflicts.clear();
    persistConflicts();
  }
  const opsOk = persistDeletionOps();
  const queueOk = persistTombstones();
  if (opsOk || queueOk) persistNodes();
  else storageState = "error";
  try {
    localStorage.setItem(SEEDED_KEY, "1");
  } catch {
    /* ignore */
  }
  emit();
}

export { TYPES };
