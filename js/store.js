import { acquireWriter, generation, writerReleased } from "./storage-coordination.js";
import { assessCinemaPair, checkCinemaScope, inspectCinemaRecords, stageCinemaRecords } from "./cinema/sync-records.js";
import { mergeCinemaScope } from "./cinema/merge-candidate.js";
import { validateCinemaOperation } from "./cinema/cloud-contract.js";
import { extractLinks, extractTags, resolveLinks, TYPES } from "./parser.js";
import { recordIssue } from "./version-check.js";
import { linkedWithIn, progressIn } from "./para.js";
import { seedNodes } from "./seed.js";
import { titleKey, relaxedKey } from "./util.js";
import {
  activeDeletionOpId,
  activeDeletionRevision,
  compareMarkers,
  canonicalJSON,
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
const DRAFTS_KEY = "sb:v1:write-drafts";
const SYNC_ACKS_KEY = "sb:v1:sync-acks";

// Storage-reliability classification, shared with the editor retry path.
export const FAILURE_CODES = Object.freeze({
  QUOTA: "quota-exceeded",
  BLOCKED: "storage-blocked",
  UNVERIFIED: "unverified",
  TOO_LARGE: "payload-too-large",
});
const RECORD_STATES = Object.freeze({
  FAILED: "failed",
  STAGED: "staged",
  SYNCED: "synced",
  PENDING_SYNC: "pending-sync",
  SAVED_LOCAL: "saved-local",
});

const DEFAULT_SETTINGS = {
  geminiKey: "",
  tmdbKey: "",
  youtubeKey: "",
  theme: "dark",
};

let nodes = [];
let settings = { ...DEFAULT_SETTINGS };
let storageState = "ok";
let lastStorageFailure = null;
const subscribers = new Set();
const storageEventSubscribers = new Set();

// Silent batches hold edits here until flush() proves the write landed.
const staged = new Map(); // id -> { node, input }
// Records whose last durable write was refused. Cleared only by a successful
// local write of the same record (never by sync or reads).
const failures = new Map(); // id -> { operation, code, message, at }
// Records queued for synchronization by the sync subscriber. Cleared by
// markSynced() or by a newer successful local write.
const queued = new Set();
// Unsaved user content, durable when storage allows it, in-memory otherwise.
let drafts = new Map(); // draftId -> { draftId, id, kind, input, reason, at }
let draftsDurable = true;
let draftSerial = 0;
// Upload acknowledgements, keyed by record id, valued by the acknowledged
// revision. Missing or stale entries mean "pending synchronization".
let syncAcks = new Map();

// Monotonic per-record edit revision. Timestamps alone cannot order two edits
// written in the same millisecond, so every save consumes the next number from
// a persisted device counter and merges adopt the higher revision.
const REV_SEQ_KEY = "sb:v1:rev-seq";
let revSeq = null;
function nextRev(existing, checked = false) {
  if (checked) {
    const persisted = Number(localStorage.getItem(REV_SEQ_KEY) ?? 0);
    if (!Number.isSafeInteger(persisted) || persisted < 0) throw Error("Invalid revision counter");
    adoptRev(persisted);
  }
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
  if (checked && (!Number.isSafeInteger(revSeq + 1) || revSeq < 0)) throw Error("Invalid revision counter");
  revSeq += 1;
  if (checked) {
    writeChecked(REV_SEQ_KEY, String(revSeq));
    return revSeq;
  }
  try {
    writeStorage(REV_SEQ_KEY, String(revSeq));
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
const tombstones = new Set();
const deletionOps = new Map();
const restorations = new Map();
function newRestorationId() {
  try {
    if (globalThis.crypto?.randomUUID) return `r_${globalThis.crypto.randomUUID()}`;
  } catch {
    /* non-secure context */
  }
  return `r_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

const VALID_OP_STATES = new Set([
  "bound-revision",
  "pending-op",
  "committed-op",
  "cancelled",
  "new-import",
  "legacy-ambiguous",
]);

function makeRestorationMeta({
  restoreId = newRestorationId(),
  revision = null,
  opId = null,
  opState = "legacy-ambiguous",
  legacy = false,
} = {}) {
  return {
    version: 1,
    restoreId: String(restoreId || newRestorationId()),
    revision: typeof revision === "string" && revision ? revision : null,
    opId: typeof opId === "string" && opId ? opId : null,
    opState: VALID_OP_STATES.has(opState) ? opState : "legacy-ambiguous",
    legacy: Boolean(legacy),
  };
}

function cleanRestorationMeta(raw, fallbackId = "") {
  if (typeof raw === "string" && raw) {
    return makeRestorationMeta({
      restoreId: `legacy_rev_${fallbackId || raw}`,
      revision: raw,
      opId: null,
      opState: "bound-revision",
      legacy: false,
    });
  }
  if (!raw || typeof raw !== "object") return null;
  const revision = typeof raw.revision === "string" && raw.revision ? raw.revision : null;
  const opId = typeof raw.opId === "string" && raw.opId ? raw.opId : null;
  let opState = VALID_OP_STATES.has(raw.opState) ? raw.opState : null;
  if (!opState) {
    if (revision) opState = "bound-revision";
    else if (opId) opState = "pending-op";
    else opState = "legacy-ambiguous";
  }
  return makeRestorationMeta({
    restoreId: typeof raw.restoreId === "string" && raw.restoreId ? raw.restoreId : newRestorationId(),
    revision,
    opId,
    opState,
    legacy: raw.legacy === true || opState === "legacy-ambiguous",
  });
}

function sameRestorationMeta(a, b) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

// Which deletion revision and/or operation identity each restoration intent is
// authorized to supersede (durable versioned metadata, backwards compatible
// with legacy string revision entries).
const restorationRevisions = new Map();
const conflicts = new Map();
let deletionMarkers = new Map();
let recoveryIndex = null;
let markerEpoch = 0;
const markerKey = uid => "sb:v1:recovery-deletions:" + uid;

// Recovery excludes every observed marker ID forever, including intentional
// restorations. Never replay this index into ordinary V3 reconciliation.
function rememberDeletionIds(incoming, list, fullView) {
  markerEpoch++;
  const uid = ownerGrant?.uid;
  if (!uid || (!incoming.size && !fullView)) {
    if (recoveryIndex) recoveryIndex.current = null;
    return;
  }
  try {
    const key = markerKey(uid);
    const raw = localStorage.getItem(key);
    if (!recoveryIndex) {
      const saved = raw === null ? {version:1, uid, ids:[]} : JSON.parse(raw);
      if (saved.version !== 1 || saved.uid !== uid || !Array.isArray(saved.ids) ||
          saved.ids.some(id => typeof id !== "string" || !id || id.includes("/")) ||
          new Set(saved.ids).size !== saved.ids.length) throw Error("Invalid deletion index");
      recoveryIndex = {raw, ids:new Set(saved.ids)};
    }
    const index = recoveryIndex;
    index.current = null;
    if (index.failed || raw !== index.raw || !hasLocalOwner(uid)) throw Error("Deletion index changed");
    const before = index.ids.size;
    for (const id of incoming.keys()) index.ids.add(id);
    if (raw === null || before !== index.ids.size) {
      const next = JSON.stringify({version:1, uid, ids:[...index.ids].sort()});
      // No quota pruning or repairs for optional recovery evidence.
      writeOwnedStorage(key,next);
      if (localStorage.getItem(key) !== next) throw Error("Deletion index not durable");
      index.raw = next;
    }
    const snapshot = fullView?.snapshot;
    if (fullView?.uid === uid && index.ids.size === incoming.size &&
        typeof fullView.current === "function" && snapshot?.metadata?.fromCache === false &&
        snapshot.metadata.hasPendingWrites === false && snapshot.size === incoming.size &&
        Array.isArray(snapshot.docs) && snapshot.docs.length === incoming.size &&
        snapshot.docs.every((doc,i) => {
          const marker = doc.data();
          return doc.ref?.parent?.path === "users/" + uid + "/deletions" &&
            doc.id === list[i].id && (!Object.hasOwn(marker, "id") || marker.id === doc.id) &&
            typeof marker.deletedAt === "string" && !!marker.deletedAt;
        })) index.current = fullView.current;
  } catch {
    // Keep ordinary deletion handling independent of recovery storage failures.
    recoveryIndex = {failed:true};
  }
}

// Firebase auth supplies the UID to authorizeLocalOwner. The durable record
// binds this single local store to that UID; sync-owner alone is not proof.
export const LOCAL_OWNER_KEY = "sb:v1:local-owner-v1";
let ownerGrant = null;
let writerLease = null;
function writeStorage(key, value) {
  if (!writerLease?.current()) throw Error("Storage writer lease required");
  localStorage.setItem(key, value);
}
function removeStorage(key) {
  if (!writerLease?.current()) throw Error("Storage writer lease required");
  localStorage.removeItem(key);
}
export function waitForWriterRelease() { return writerReleased(); }
export function removeOwnedStorage(key) {
  if (!hasLocalOwner()) throw Error("Local ownership required");
  removeStorage(key);
}
export function writeOwnedStorage(key, value) {
  if (!hasLocalOwner()) throw Error("Local ownership required");
  writeStorage(key, value);
}
let ownershipEpoch = 0;
let storeOpen = false;
function ownerRecord() {
  const raw = localStorage.getItem(LOCAL_OWNER_KEY);
  if (raw === null) return null;
  const value = JSON.parse(raw);
  if (!value || value.version !== 1 || value.state !== "owned" ||
      typeof value.uid !== "string" || !value.uid) throw Error("Uncertain ownership");
  return {raw, uid:value.uid};
}
function hasUnattributedData() {
  for (let i=0; i<localStorage.length; i++) {
    const key=localStorage.key(i);
    if (key === null) throw Error("Storage enumeration failed");
    if (/^sb:/i.test(key) && key !== LOCAL_OWNER_KEY && key !== "sb:v1:firebase-key") return true;
  }
  return false;
}
export function hasLocalOwner(uid = ownerGrant?.uid) {
  if (!ownerGrant || uid !== ownerGrant.uid || !writerLease?.current()) return false;
  try { return ownerRecord()?.raw === ownerGrant.raw; } catch { return false; }
}
// A lease is tied to this specific authorization, even for a later login
// with the same UID. Obsolete sync continuations cannot regain authority.
export function captureLocalOwner(uid) {
  const grant = ownerGrant;
  return () => !!grant && ownerGrant === grant && hasLocalOwner(uid);
}
function requireOpen() {
  if (!storeOpen || !hasLocalOwner()) throw Error("Local ownership required");
}
// The auth gate calls this only with the user from onAuthStateChanged.
// New claims require a cross-tab lock and an empty app namespace.
// Read-only previews never boot the mutable store or run recovery.
export function readOnlyTitles(uid) {
  const before = ownerRecord(), epoch = generation();
  if (!uid || before?.uid !== uid) throw Error("Local ownership required");
  const raw = JSON.parse(localStorage.getItem(NODES_KEY) ?? "[]");
  if (!Array.isArray(raw)) throw Error("Invalid local records");
  const titles = raw.filter(n => !recordIssue(n, TYPES))
    .map(n => ({id:n.id, title:String(n.title ?? ""), type:n.type}));
  if (ownerRecord()?.raw !== before.raw || generation() !== epoch)
    throw Error("Local ownership changed");
  return titles;
}
export async function authorizeLocalOwner(user) {
  closeStore();
  const epoch = ownershipEpoch;
  const uid = user?.uid;
  if (typeof uid !== "string" || !uid.trim()) return {ok:false, reason:"identity-unavailable"};
  const claim = () => {
    if (epoch !== ownershipEpoch) return {ok:false, reason:"obsolete-session"};
    const existing = ownerRecord();
    if (existing && existing.uid !== uid) return {ok:false, reason:"account-mismatch"};
    if (!existing) {
      if (hasUnattributedData()) return {ok:false, reason:"legacy-ownership-unknown"};
      if (!globalThis.navigator?.locks?.request) return {ok:false, reason:"lock-unavailable"};
      const claiming = JSON.stringify({version:1, state:"claiming", uid});
      writeStorage(LOCAL_OWNER_KEY, claiming);
      if (localStorage.getItem(LOCAL_OWNER_KEY) !== claiming) throw Error("Unverified ownership");
      // A legacy writer may have appeared during the claim. Leave the
      // incomplete claim blocked for review without touching its data.
      if (hasUnattributedData()) return {ok:false, reason:"legacy-ownership-unknown"};
      const owned = JSON.stringify({version:1, state:"owned", uid});
      writeStorage(LOCAL_OWNER_KEY, owned);
    }
    const verified = ownerRecord();
    if (!verified || verified.uid !== uid || epoch !== ownershipEpoch) throw Error("Unverified ownership");
    ownerGrant = verified;
    return {ok:true};
  };
  const lease = await acquireWriter();
  if (!lease) {
    try {
      if (ownerRecord()?.uid === uid && globalThis.navigator?.locks?.request)
        return {ok:false, reason:"writer-busy"};
    } catch {}
    return {ok:false, reason:"lock-unavailable"};
  }
  if (epoch !== ownershipEpoch) { lease.release(); return {ok:false, reason:"obsolete-session"}; }
  writerLease = lease;
  try {
    const result = await navigator.locks.request("second-brain-local-owner-v1", claim);
    if (!result.ok) { lease.release(); if (writerLease === lease) writerLease = null; }
    return result;
  } catch {
    lease.release();
    if (writerLease === lease) writerLease = null;
    return {ok:false, reason:"ownership-unverified"};
  }
}
export function closeStore() {
  writerLease?.release();
  writerLease = null;
  ownershipEpoch++;
  ownerGrant = null;
  recoveryIndex = null;
  storeOpen = false;
  nodes = [];
  settings = {...DEFAULT_SETTINGS};
  for (const map of [staged, failures, queued, drafts, syncAcks, tombstones, deletionOps,
    restorations, restorationRevisions, conflicts, deletionMarkers, authoritativeActive,
    markerSource]) map.clear();
  revSeq = null;
  draftsDurable = true;
  draftSerial = 0;
  storageState = "ok";
  lastStorageFailure = null;
  quarantine = [];
  quarantineFailed = false;
}


export function isRestoring(id) {
  requireOpen();
  return restorations.has(id);
}

export function restorationIntent(id) {
  requireOpen();
  return restorations.get(id) ?? null;
}

export function restorationIntents() {
  requireOpen();
  return new Map(restorations);
}

export function restorationIntentRecord(id) {
  requireOpen();
  const at = restorations.get(id);
  if (at === undefined) return null;
  const meta = restorationRevisions.get(id) ?? null;
  return { at, revision: meta?.revision ?? null };
}

export function restorationAuthRecord(id) {
  requireOpen();
  const at = restorations.get(id);
  if (at === undefined) return null;
  const meta = restorationRevisions.get(id) ?? makeRestorationMeta({ opState: "legacy-ambiguous", legacy: true });
  return {
    at,
    restoreId: meta.restoreId,
    revision: meta.revision,
    opId: meta.opId,
    opState: meta.opState,
    cancelled: meta.opState === "cancelled",
    legacy: meta.legacy,
  };
}

export function markRestorationOpCancelled(id, opId, expectedRestoreId = null) {
  requireOpen();
  if (!restorations.has(id) || !opId) return false;
  const current = restorationRevisions.get(id);
  if (!current || current.opId !== opId) return false;
  if (expectedRestoreId && current.restoreId !== expectedRestoreId) return false;
  if (current.opState === "cancelled") return true;
  if (current.revision) return false;
  const updated = makeRestorationMeta({ ...current, opState: "cancelled", legacy: false });
  const nextRevisions = new Map(restorationRevisions);
  nextRevisions.set(id, updated);
  if (!persistRestorationRevisions(nextRevisions)) return false;
  restorationRevisions.set(id, updated);
  return true;
}

export function bindRestorationRevision(id, opId, revision, expectedRestoreId = null) {
  requireOpen();
  if (!restorations.has(id) || !revision) return false;
  const current = restorationRevisions.get(id);
  if (!current) return false;
  if (expectedRestoreId && current.restoreId !== expectedRestoreId) return false;
  if (current.opState === "cancelled") return false;
  if (opId && current.opId && current.opId !== opId) return false;
  if (current.revision === revision && current.opState === "committed-op") return true;
  if (current.revision && current.revision !== revision) return false;
  const updated = makeRestorationMeta({
    ...current,
    revision,
    opId: opId || current.opId,
    opState: "committed-op",
    legacy: false,
  });
  const nextRevisions = new Map(restorationRevisions);
  nextRevisions.set(id, updated);
  if (!persistRestorationRevisions(nextRevisions)) return false;
  restorationRevisions.set(id, updated);
  return true;
}

export function hasRestorationConflicts() {
  requireOpen();
  return conflicts.size > 0;
}

export function restorationRevision(id) {
  requireOpen();
  return restorationRevisions.get(id)?.revision ?? null;
}

export function restorationConflict(id) {
  requireOpen();
  return conflicts.get(id) ?? null;
}

export function markRestorationConflict(id, marker, expectedRestoreId = null) {
  requireOpen();
  if (!restorations.has(id) && !conflicts.has(id) && !get(id)) return null;
  const current = restorationRevisions.get(id) ?? null;
  if (expectedRestoreId && (!current || current.restoreId !== expectedRestoreId)) return null;
  const info = {
    at: new Date().toISOString(),
    intentAt: restorations.get(id) ?? null,
    restoreId: current?.restoreId ?? null,
    boundRevision: current?.revision ?? null,
    opId: current?.opId ?? null,
    markerRevision: marker ? activeDeletionRevision(marker) : null,
  };
  const nextConflicts = new Map(conflicts);
  nextConflicts.set(id, info);
  const nextRestorations = new Map(restorations);
  nextRestorations.delete(id);
  const nextRevisions = new Map(restorationRevisions);
  nextRevisions.delete(id);
  if (!persistConflicts(nextConflicts)) return null;
  if (!persistRestorations(nextRestorations)) {
    persistConflicts(conflicts);
    return null;
  }
  if (!persistRestorationRevisions(nextRevisions)) {
    persistRestorations(restorations);
    persistConflicts(conflicts);
    return null;
  }
  conflicts.set(id, info);
  restorations.delete(id);
  restorationRevisions.delete(id);
  return info;
}

export function clearRestoration(id, expectedRestoreId = null) {
  requireOpen();
  const had = restorations.has(id);
  const meta = restorationRevisions.get(id) ?? null;
  if (!had && !meta) return true;
  if (expectedRestoreId && meta?.restoreId !== expectedRestoreId) return false;
  const nextRestorations = new Map(restorations);
  nextRestorations.delete(id);
  const nextRevisions = new Map(restorationRevisions);
  nextRevisions.delete(id);
  if (!persistRestorations(nextRestorations)) return false;
  if (!persistRestorationRevisions(nextRevisions)) {
    persistRestorations(restorations);
    return false;
  }
  restorations.delete(id);
  restorationRevisions.delete(id);
  return true;
}

// Verified storage primitives (storage-reliability port). Every durable write
// goes through runWrites: setItem, read back, compare, classify on refusal.
// A failed write never reports success and never mutates memory.
function attemptSet(key, value, { verify = true } = {}) {
  try {
    writeStorage(key, value);
  } catch (error) {
    if (isQuotaError(error)) {
      // A full localStorage usually holds an old snapshot: drop recoverable
      // ones and retry once before classifying the write itself as too large.
      if (pruneSnapshots().length) {
        try {
          writeStorage(key, value);
        } catch {
          return { ok: false, code: FAILURE_CODES.TOO_LARGE, error };
        }
      } else {
        return { ok: false, code: FAILURE_CODES.QUOTA, error };
      }
    } else if (error?.name === "SecurityError" || /denied|private/i.test(error?.message ?? "")) {
      return { ok: false, code: FAILURE_CODES.BLOCKED, error };
    } else {
      return { ok: false, code: FAILURE_CODES.QUOTA, error };
    }
  }
  if (verify && localStorage.getItem(key) !== value) {
    return { ok: false, code: FAILURE_CODES.UNVERIFIED, error: new Error("Storage verification failed: " + key) };
  }
  return { ok: true };
}

function attemptRemove(key, { verify = true } = {}) {
  try {
    removeStorage(key);
  } catch (error) {
    return { ok: false, code: FAILURE_CODES.BLOCKED, error };
  }
  if (verify && localStorage.getItem(key) !== null) {
    return { ok: false, code: FAILURE_CODES.UNVERIFIED, error: new Error("Storage verification failed: " + key) };
  }
  return { ok: true };
}

// Ordered, verified multi-key write. Entries after the first are only written
// when earlier ones succeeded; callers order metadata before the record list.
function runWrites(entries) {
  const written = [];
  for (const entry of entries) {
    const outcome = entry.value === null ? attemptRemove(entry.key) : attemptSet(entry.key, entry.value, entry);
    if (!outcome.ok) {
      return { ...outcome, failedKey: entry.key, written };
    }
    written.push(entry);
  }
  return { ok: true, written };
}

function classifyFailure(code, error) {
  const message = error?.message ?? String(error ?? "");
  if (code === FAILURE_CODES.QUOTA) return { code, message: "Storage quota exceeded. " + message };
  if (code === FAILURE_CODES.TOO_LARGE) return { code, message: "Record too large for storage. " + message };
  if (code === FAILURE_CODES.BLOCKED) return { code, message: "Storage is blocked or unavailable. " + message };
  return { code: FAILURE_CODES.UNVERIFIED, message: "Storage could not be verified. " + message };
}

function recordStorageFailure(id, operation, outcome) {
  const info = classifyFailure(outcome.code, outcome.error);
  lastStorageFailure = { id, operation, ...info, at: new Date().toISOString() };
  if (id) failures.set(id, { operation, ...info, at: lastStorageFailure.at });
  storageState = "error";
  return { ...info, id, operation, at: lastStorageFailure.at };
}

function clearStorageFailure(id) {
  if (id) failures.delete(id);
  if (!failures.size) {
    lastStorageFailure = null;
    if (storageState !== "ok") storageState = "ok";
  }
}

// Use the storage candidate's read-back contract, including removals. Throws
// for transactional callers (imports, commitRecords) which roll back wholesale.
function writeChecked(key, value) {
  const outcome = value === null ? attemptRemove(key) : attemptSet(key, value);
  if (!outcome.ok) {
    const info = classifyFailure(outcome.code, outcome.error);
    lastStorageFailure = { id: null, operation: "write", ...info, at: new Date().toISOString() };
    storageState = "error";
    throw new Error(info.message);
  }
  clearStorageFailure(null);
  return true;
}

function persistMap(key, queue) {
  try {
    writeChecked(key, queue.size ? JSON.stringify(Object.fromEntries(queue)) : null);
    return true;
  } catch {
    storageState = "error";
    return false;
  }
}

const persistRestorations = (queue = restorations) => persistMap(RESTORATIONS_KEY, queue);
const persistRestorationRevisions = (queue = restorationRevisions) => persistMap(RESTORATION_REVISIONS_KEY, queue);
const persistConflicts = (queue = conflicts) => persistMap(CONFLICTS_KEY, queue);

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
export function applyDeletionMarkers(list, { authoritative = true, preserveLocal = false, recoveryView = null } = {}) {
  requireOpen();
  const incoming = new Map();
  for (const marker of Array.isArray(list) ? list : []) {
    const id = String(marker?.id ?? "");
    if (id) incoming.set(id, marker);
  }
  rememberDeletionIds(incoming, list, authoritative && Array.isArray(list) && incoming.size === list.length && recoveryView);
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
  let intentChanged = false;
  const active = new Set();
  authoritativeActive.clear();
  for (const [id, marker] of deletionMarkers) {
    if (!isMarkerActive(marker)) continue;
    active.add(id);
    if (markerSource.get(id) === "authoritative") authoritativeActive.add(id);
  }
  for (const [id, marker] of deletionMarkers) {
    if (!isMarkerActive(marker)) continue;
    const intent = restorationAuthRecord(id);
    if (!intent) continue;
    if (!restorationAuthorized(intent, marker)) {
      if (markRestorationConflict(id, marker, intent.restoreId)) intentChanged = true;
    } else if (!intent.revision && intent.opId) {
      if (bindRestorationRevision(id, intent.opId, activeDeletionRevision(marker), intent.restoreId)) intentChanged = true;
    }
  }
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
    changed: changed || queueChanged || opsChanged || intentChanged,
    markers: new Map(deletionMarkers),
    active,
    accepted,
    stale,
  };
}

export function knownMarker(id) {
  requireOpen();
  return deletionMarkers.get(id) ?? null;
}

function persistTombstones(queue = tombstones) {
  try {
    writeChecked(DELETED_KEY, JSON.stringify([...queue]));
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
    ...(raw.base && typeof raw.base === "object" ? { base: raw.base } : {}),
    opId: String(raw.opId),
    at: typeof raw.at === "string" ? raw.at : "",
    legacy: raw.legacy === true,
    status: raw.status === "ambiguous" ? "ambiguous" : "pending",
    lifecycle: raw.lifecycle === "create" || raw.lifecycle === "retire" ? raw.lifecycle : null,
    context,
  };
}

const persistDeletionOps = (queue = deletionOps) => persistMap(DELETION_OPS_KEY, queue);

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
  restorations.clear();
  for (const [id, at] of Object.entries(readJSON(RESTORATIONS_KEY, {}) || {})) {
    if (typeof id === "string" && typeof at === "string") restorations.set(id, at);
  }
  restorationRevisions.clear();
  for (const [id, raw] of Object.entries(readJSON(RESTORATION_REVISIONS_KEY, {}) || {})) {
    if (typeof id !== "string") continue;
    const meta = cleanRestorationMeta(raw, id);
    if (meta) restorationRevisions.set(id, meta);
  }
  for (const id of restorations.keys()) {
    if (!restorationRevisions.has(id)) {
      restorationRevisions.set(id, makeRestorationMeta({ opState: "legacy-ambiguous", legacy: true }));
    }
  }
  conflicts.clear();
  for (const [id, info] of Object.entries(readJSON(CONFLICTS_KEY, {}) || {})) {
    if (typeof id === "string" && info && typeof info === "object") conflicts.set(id, info);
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
    if (persisted && !get(id) && !restorations.has(id) && !staged.has(id)) queued.delete(id);
    return persisted;
  }
  return true;
}

export function deletionOperation(id) {
  requireOpen();
  const op = deletionOps.get(id);
  if (!op) return null;
  return { ...op, context: op.context ? { ...op.context } : null };
}

// Durably record the operation before any server transaction starts. Returns
// null when storage refuses the metadata so the caller must not dispatch.
export function ensureDeletionOperation(id) {
  requireOpen();
  if (!tombstones.has(id)) return null;
  // A metadata refusal may leave a live record and an R03 intention.
  // Retry the whole transition, never just its queue and operation keys.
  if (get(id)) {
    const failure = failures.get(id);
    if (failure?.operation !== "remove" || failure.finalWrite || !remove(id)) return null;
    return deletionOperation(id);
  }
  let op = deletionOps.get(id);
  if (op) {
    if (op.lifecycle === "retire" || op.status === "ambiguous") return null;
  } else {
    op = createDeletionOperation(id, { legacy: true });
    deletionOps.set(id, op);
  }
  if (!persistDeletionOps()) return null;
  if (!persistTombstones()) return null;
  // Also covers restart after an interrupted create with stale nodes on disk.
  if (!persistNodes()) return null;
  return deletionOperation(id);
}

export function markDeletionAmbiguous(id, expectedOpId = null) {
  requireOpen();
  const op = deletionOps.get(id);
  if (!op) return false;
  if (expectedOpId && op.opId !== expectedOpId) return false;
  if (op.status === "ambiguous") return true;
  op.status = "ambiguous";
  return persistDeletionOps();
}

export function isPendingDelete(id) {
  requireOpen();
  return tombstones.has(id);
}

export function pendingDeletes() {
  requireOpen();
  return [...tombstones];
}

export function flushableDeletes() {
  requireOpen();
  return [...tombstones].filter((id) => {
    // A refused final write awaits local retry. It must not stall other IDs.
    if (failures.get(id)?.finalWrite && get(id)) return false;
    const op = deletionOps.get(id);
    return op?.status !== "ambiguous" && op?.lifecycle !== "retire";
  });
}

export function ambiguousDeletes() {
  requireOpen();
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
  requireOpen();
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
      removeStorage(key);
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

export function recordVersion(node) {
  return String(node.rev ?? 0) + ":" + digestText(canonicalJSON(node));
}

function digestText(text) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${text.length}:${(hash >>> 0).toString(16)}`;
}

// Writes the whole record list (or an explicitly given list), and says whether
// the browser accepted it. Verified through runWrites; on refusal the caller
// sees false and lastStorageFailure carries the classification.
function persistNodes(list = nodes) {
  const payload = JSON.stringify(list);
  const outcome = attemptSet(NODES_KEY, payload);
  if (!outcome.ok) {
    recordStorageFailure(list.length && list[0]?.id ? list[0].id : null, "flush", outcome);
    return false;
  }
  storageState = "ok";
  if (!failures.size) lastStorageFailure = null;
  return true;
}

function persistSettings() {
  const outcome = attemptSet(SETTINGS_KEY, JSON.stringify(settings), { verify: false });
  if (!outcome.ok) {
    lastStorageFailure = { id: null, operation: "write", ...classifyFailure(outcome.code, outcome.error), at: new Date().toISOString() };
    storageState = "error";
    return;
  }
  if (!failures.size && storageState !== "ok") storageState = "ok";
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

const QUARANTINE_KEY = "sb:v1:quarantined-nodes";
let quarantine = [];
let quarantineFailed = false;

export function updateRequired() {
  return quarantineFailed || quarantine.some(entry => entry.source !== "import" && recordIssue(entry.raw, TYPES));
}

function protectedId(id) {
  return quarantine.some(entry => entry.source !== "import" && entry.raw?.id === id);
}

// Preserve separate versions of the same ID. Only remove a local payload
// from the working set once the quarantine copy passes storage read-back.
export function checkRecords(records, source = "remote") {
  requireOpen();
  const additions = [];
  for (const raw of records) {
    const reason = recordIssue(raw, TYPES);
    if (reason) additions.push({ id: raw?.id ?? null, source, reason, raw });
  }
  if (!additions.length) return true;
  try {
    const next = JSON.parse(localStorage.getItem(QUARANTINE_KEY) ?? "[]");
    if (!Array.isArray(next)) throw Error("Invalid quarantine");
    const seen = new Set(next.map(entry => JSON.stringify([entry.source, entry.raw])));
    for (const entry of additions) {
      const key = JSON.stringify([source, entry.raw]);
      if (seen.has(key)) continue;
      seen.add(key);
      next.push(entry);
    }
    writeChecked(QUARANTINE_KEY, JSON.stringify(next));
    quarantine = next;
  } catch {
    quarantineFailed = true;
    storageState = "error";
  }
  return false;
}

function normalise(raw) {
  if (recordIssue(raw, TYPES)) throw Error("Unsupported record. Update Second Brain first.");
  const now = new Date().toISOString();
  const type = raw.type ?? "thought";
  const node = {
    ...(raw.schemaVersion !== undefined ? { schemaVersion: raw.schemaVersion } : {}),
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
        if (!restorationRevisions.has(id)) {
          restorationRevisions.set(id, makeRestorationMeta({ opState: "legacy-ambiguous", legacy: true }));
          revisionChanged = true;
        }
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
      const revision = restoration ? cleanRestorationMeta(entry.revision, id) : null;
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
      if (!sameRestorationMeta(restorationRevisions.get(id) ?? null, revision)) {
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
  if (tombOk && opsOk && restoreOk && revisionOk && conflictOk) removeStorage(RESTORE_IDS_KEY);
}

export function boot({ seedSamples = true } = {}) {
  if (!hasLocalOwner()) throw Error("Local ownership required");
  storeOpen = true;
  try { return bootOwned(seedSamples); }
  catch (error) { closeStore(); throw error; }
}
function bootOwned(seedSamples) {
  const stored = JSON.parse(localStorage.getItem(NODES_KEY) ?? "null");
  if (stored !== null && !Array.isArray(stored)) throw Error("Unrecognized local record list");
  quarantine = JSON.parse(localStorage.getItem(QUARANTINE_KEY) ?? "[]");
  if (!Array.isArray(quarantine)) throw Error("Unrecognized quarantine");
  quarantineFailed = false;
  if (stored) checkRecords(stored, "local");
  if (quarantineFailed) throw Error("Could not preserve unsupported records. Local storage is unchanged.");
  reloadDeletionState();
  recoverRestore(stored);
  settings = { ...DEFAULT_SETTINGS, ...readJSON(SETTINGS_KEY, {}) };

  if (Array.isArray(stored) && stored.length) {
    // V3 receipts hash the full record. Upgrade unstamped records on their
    // next edit/upload, never by changing a receipt-bound version at boot.
    nodes = stored.filter(raw => !recordIssue(raw, TYPES)).map(normalise);
  } else if (seedSamples && !updateRequired() && !localStorage.getItem(SEEDED_KEY)) {
    nodes = seedNodes().map(normalise);
    try {
      writeStorage(SEEDED_KEY, "1");
    } catch {
      storageState = "error";
    }
    persistNodes();
  } else {
    nodes = [];
  }

  // A live record alongside a pending deletion may be a refused final
  // write or an interrupted write. Neither authorizes automatic deletion.
  for (const id of tombstones) {
    if (!nodes.some(node => node.id === id) || restorations.has(id) || conflicts.has(id)) continue;
    const failure = recordStorageFailure(id, "remove", {
      code: FAILURE_CODES.UNVERIFIED, error: Error("Deletion requires explicit retry")
    });
    failures.get(id).finalWrite = true;
  }
  reindexAll();
  if (tombstones.size) {
    const before = nodes.length;
    nodes = nodes.filter((node) => !tombstones.has(node.id) || restorations.has(node.id) || conflicts.has(node.id) || failures.get(node.id)?.finalWrite);
    if (nodes.length !== before) reindexAll();
  }
  if (storageState === "ok") persistNodes();
  loadDraftsAndAcks();
  return { settings: getSettings(), storage: storageState };
}

// Restores unsaved drafts and upload acknowledgements from durable storage.
// A refusal here degrades to in-memory drafts (draftsDurable false) rather
// than blocking boot; the editor retry path still works for this session.
function loadDraftsAndAcks() {
  try {
    const rawDrafts = JSON.parse(localStorage.getItem(DRAFTS_KEY) ?? "[]");
    if (Array.isArray(rawDrafts)) drafts = new Map(rawDrafts.filter(e => e?.draftId).map(e => [e.draftId, e]));
  } catch {
    drafts = new Map();
    draftsDurable = false;
  }
  try {
    const rawAcks = JSON.parse(localStorage.getItem(SYNC_ACKS_KEY) ?? "[]");
    if (Array.isArray(rawAcks)) syncAcks = new Map(rawAcks.filter(([id]) => typeof id === "string"));
  } catch {
    syncAcks = new Map();
  }
}

// One id -> node map over the current store. Snapshot-sized callers (the sync
// merge) build it once instead of re-deriving it from `all()` per document.
export function nodeMap() {
  requireOpen();
  const map = new Map();
  for (const node of nodes) map.set(node.id, node);
  return map;
}

export function all() {
  requireOpen();
  return [...nodes].sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
}

export function allByCreated() {
  requireOpen();
  return [...nodes].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
}

export function get(id) {
  requireOpen();
  return nodes.find((node) => node.id === id) ?? null;
}

export function findByTitle(title) {
  requireOpen();
  return nodes.find((node) => titleKey(node.title) === titleKey(title)) ?? null;
}

// `silent` stages the edit in a side map: memory stays untouched until
// flush() proves the write landed, so a bulk batch either appears once or not
// at all, and a failed flush can never leak into sync or the UI.
export function save(input, { silent = false } = {}) {
  requireOpen();
  return saveDetailed(input, { silent }).node;
}

// Full-fidelity save for the editor paths: callers keep the draft id and can
// retry a refused write without re-deriving the record.
export function saveDetailed(input, { silent = false, draftId = null } = {}) {
  requireOpen();
  const retry = draftId && drafts.get(draftId);
  if (retry && !input.id) input = { ...input, id: retry.id };
  const now = new Date().toISOString();
  // An undo is an edit of the removed record. Keep unchanged field clocks,
  // even when the device counter has advanced since the original save.
  const existing = input.id ? get(input.id) ?? deletionOps.get(input.id)?.base ?? null : null;
  if (quarantineFailed || protectedId(input.id) || recordIssue(input, TYPES) ||
      (existing && recordIssue(existing, TYPES))) {
    return { ok: false, id: input.id, node: null, state: "failed", draftId,
      draftStored: false, error: "update-required" };
  }
  const clean = normalise({
    ...(existing ?? {}),
    ...input,
    id: existing ? existing.id : input.id || newId(),
    createdAt: existing ? existing.createdAt : input.createdAt || now,
    updatedAt: now,
  });
  if (existing?.meta?.schemaVersion !== undefined) {
    clean.meta.schemaVersion ??= existing.meta.schemaVersion;
  }
  // Ordinary edits never restore a record with an active durable deletion
  // marker. Only an explicit import (restoration intent) may supersede it.
  const marker = deletionMarkers.get(clean.id);
  if (!restorations.has(clean.id) && !conflicts.has(clean.id) && isMarkerActive(marker)) {
    return { ok: false, id: clean.id, node: null, state: "failed", draftId: null, draftStored: false, error: "deletion-active" };
  }

  const map = titleMap(clean);
  clean.links = resolveLinks(extractLinks(clean.content), map);
  clean.tags = [...new Set([...clean.tags, ...extractTags(clean.content), ...extractTags(clean.title)])];
  // Allocate before the retirement attempt: a failed save still consumes the
  // sequence number, so a retried save orders strictly above any earlier write.
  clean.rev = nextRev(existing);
  const base = stampFields(existing, clean, now);

  if (silent) {
    const prior = staged.get(base.id);
    staged.set(base.id, { node: base, input, draftId: draftId || prior?.draftId,
      opId: deletionOps.get(base.id)?.opId ?? null });
    return { ok: true, id: base.id, node: base, state: RECORD_STATES.STAGED, draftId: null, draftStored: false, error: null };
  }
  if (tombstones.has(base.id) || deletionOps.has(base.id)) {
    // Reuse the C02 journal. A failure must leave the original operation
    // retryable, including a failure of the final retirement cleanup.
    try {
      commitRecords([base], "merge", new Set([base.id]), true);
      finishSave(base.id, draftId);
      emit();
      return { ok: true, id: base.id, node: get(base.id), state: RECORD_STATES.SAVED_LOCAL, draftId: null, draftStored: false, error: null };
    } catch (error) {
      const failure = recordStorageFailure(base.id, "save", { code: FAILURE_CODES.UNVERIFIED, error });
      const stored = storeDraft(base.id, input, failure, draftId);
      return { ok: false, id: base.id, node: null, state: RECORD_STATES.FAILED, draftId: stored.draftId, draftStored: stored.stored, error: failure.message };
    }
  }


  // Persistence first: the browser must accept the record before memory
  // changes, so a refused write cannot emit or reach synchronization.
  const index = nodes.findIndex((node) => node.id === base.id);
  const nextNodes = [...nodes];
  if (index >= 0) nextNodes[index] = base;
  else nextNodes.unshift(base);
  const outcome = attemptSet(NODES_KEY, JSON.stringify(nextNodes));
  if (!outcome.ok) {
    const failure = recordStorageFailure(base.id, "save", outcome);
    const stored = storeDraft(base.id, input, failure, draftId);
    return { ok: false, id: base.id, node: null, state: RECORD_STATES.FAILED, draftId: stored.draftId, draftStored: stored.stored, error: failure.message };
  }
  nodes = nextNodes;
  reindexAll();
  finishSave(base.id, draftId);
  emit();
  return { ok: true, id: base.id, node: base, state: RECORD_STATES.SAVED_LOCAL, draftId: null, draftStored: false, error: null };
}

function finishSave(id, draftId) {
  staged.delete(id);
  queued.add(id);
  clearStorageFailure(id);
  if (draftId && drafts.get(draftId)?.id === id) clearDraft(draftId);
}

function storeDraft(id, input, failure, draftId = null) {
  const entry = {
    draftId: draftId || `d_${Date.now().toString(36)}${(draftSerial++).toString(36)}`,
    id,
    kind: "save",
    input: { ...input, id },
    reason: failure.code,
    message: failure.message,
    at: failure.at,
  };
  drafts.set(entry.draftId, entry);
  persistDrafts();
  return { draftId: entry.draftId, stored: drafts.has(entry.draftId) };
}

function persistDrafts() {
  const outcome = attemptSet(DRAFTS_KEY, JSON.stringify([...drafts.values()]), { verify: false });
  if (!outcome.ok) {
    draftsDurable = false;
    storageState = "error";
    return false;
  }
  return true;
}

// Ends a silent batch: one durable write, one repaint. Returns whether the
// browser accepted the write; a refused flush keeps the edits staged and
// drafts durable, emits nothing and never lets sync see the records.
export function flush() {
  requireOpen();
  if (!staged.size) return true;
  if (quarantineFailed || [...staged.keys()].some(protectedId)) return false;
  const next = mergeStaged();
  const restoring = new Set();
  let outcome = { ok: true };
  for (const [id, entry] of staged) {
    if ((deletionOps.get(id)?.opId ?? null) !== entry.opId ||
        (isMarkerActive(deletionMarkers.get(id)) && !restorations.has(id) && !conflicts.has(id))) {
      outcome = { ok: false, code: FAILURE_CODES.UNVERIFIED, error: new Error("Deletion changed during batch") };
      break;
    }
    if (deletionOps.has(id) || tombstones.has(id)) restoring.add(id);
  }
  if (outcome.ok && restoring.size) {
    try {
      // Use the same journal as direct undo. Ordinary additions in this
      // batch must not acquire import or restoration authority.
      commitRecords(next, "batch", restoring, true);
    } catch (error) {
      outcome = { ok: false, code: FAILURE_CODES.UNVERIFIED, error };
    }
  } else if (outcome.ok) {
    outcome = attemptSet(NODES_KEY, JSON.stringify(next));
    if (outcome.ok) nodes = next;
  }
  if (!outcome.ok) {
    for (const [id, entry] of staged) {
      const failure = recordStorageFailure(id, "flush", outcome);
      entry.draftId = storeDraft(id, entry.input, failure, entry.draftId).draftId;
    }
    return false;
  }
  for (const [id, entry] of staged) finishSave(id, entry.draftId);
  emit();
  return true;
}

function mergeStaged() {
  const map = new Map();
  for (const node of nodes) map.set(node.id, node);
  for (const [id, entry] of staged) map.set(id, entry.node);
  const next = [...map.values()].map(node => ({ ...node }));
  reindexAll(next);
  return next;
}

// Persistence-first deletion: metadata and the record list are staged and
// written in one ordered batch (nodes last); memory changes only if every
// write verified. A refused delete leaves the record exactly as it was,
// records the failure and returns false. Success returns true.
export function remove(id, { silent = false } = {}) {
  requireOpen();
  if (quarantineFailed || protectedId(id)) return false;
  const removed = get(id);
  if (!removed) {
    // A staged-but-unflushed edit can still be dropped without a durable write.
    if (staged.delete(id)) clearStorageFailure(id);
    return true;
  }
  const retry = tombstones.has(id) && deletionOps.get(id)?.lifecycle === "create";
  const nextNodes = nodes.filter((node) => node.id !== id);
  const nextOps = new Map(deletionOps);
  if (!retry) nextOps.set(id, { ...createDeletionOperation(id), base: removed });
  const hadRestoration = restorations.has(id);
  const hadRevision = restorationRevisions.has(id);
  const nextRestorations = new Map(restorations);
  nextRestorations.delete(id);
  const nextRevisions = new Map(restorationRevisions);
  nextRevisions.delete(id);
  const hadConflict = conflicts.has(id);
  const nextConflicts = new Map(conflicts);
  nextConflicts.delete(id);

  // The durable create marker is written before the queue entry so recovery
  // can rebuild a queue entry lost to a partial write; sync still refuses to
  // dispatch until ensureDeletionOperation verifies both writes were accepted.
  const outcome = runWrites([
    ...(hadRestoration ? [{ key: RESTORATIONS_KEY, value: JSON.stringify(Object.fromEntries(nextRestorations)) }] : []),
    ...(hadRevision || hadRestoration ? [{ key: RESTORATION_REVISIONS_KEY, value: JSON.stringify(Object.fromEntries(nextRevisions)) }] : []),
    ...(hadConflict ? [{ key: CONFLICTS_KEY, value: JSON.stringify(Object.fromEntries(nextConflicts)) }] : []),
    { key: DELETION_OPS_KEY, value: JSON.stringify(Object.fromEntries(nextOps)) },
    { key: DELETED_KEY, value: JSON.stringify([...new Set([...tombstones, id])]) },
    { key: NODES_KEY, value: JSON.stringify(nextNodes) },
  ]);
  if (!outcome.ok) {
    // Keep the R03 intention and its identity, but never publish a failed
    // removal. A refused final record write requires an explicit retry.
    recordStorageFailure(id, "remove", outcome);
    failures.get(id).finalWrite = outcome.failedKey === NODES_KEY;
    tombstones.add(id);
    deletionOps.set(id, nextOps.get(id));
    return false;
  }

  nodes = nextNodes;
  reindexAll();
  tombstones.add(id);
  deletionOps.set(id, nextOps.get(id));
  if (hadRestoration) restorations.delete(id);
  if (hadRevision || hadRestoration) restorationRevisions.delete(id);
  if (hadConflict) conflicts.delete(id);
  staged.delete(id);
  failures.delete(id);
  queued.delete(id);
  drafts = new Map([...drafts].filter(([, entry]) => entry.id !== id));
  persistDrafts();
  clearStorageFailure(id);
  if (!silent) emit();
  return true;
}

// Per-record truth for the settings banner and editor retry flows.
export function recordState(id) {
  requireOpen();
  const node = get(id);
  if (!node && !staged.has(id)) {
    if (failures.has(id)) return RECORD_STATES.FAILED;
    if (drafts && [...drafts.values()].some((entry) => entry.id === id)) return RECORD_STATES.FAILED;
    return null;
  }
  if (failures.has(id)) return RECORD_STATES.FAILED;
  if (staged.has(id)) return RECORD_STATES.STAGED;
  const node0 = node ?? staged.get(id).node;
  if (queued.has(id)) return RECORD_STATES.PENDING_SYNC;
  const ack = syncAcks.get(id);
  if (ack !== undefined) {
    if (Number(ack?.revision ?? -1) >= Number(node0.rev ?? 0)) return RECORD_STATES.SYNCED;
    return RECORD_STATES.PENDING_SYNC;
  }
  return RECORD_STATES.SAVED_LOCAL;
}

export function failureInfo(id) {
  requireOpen();
  return failures.get(id) ?? null;
}

export function failuresList() {
  requireOpen();
  return [...failures.entries()].map(([id, info]) => ({ id, ...info }));
}

export function lastStorageError() {
  return lastStorageFailure ? { ...lastStorageFailure } : null;
}

export function onStorageEvent(fn) {
  storageEventSubscribers.add(fn);
  return () => storageEventSubscribers.delete(fn);
}

function emitStorageEvent(event) {
  for (const fn of storageEventSubscribers) {
    try { fn(event); } catch { /* a listener must never break persistence */ }
  }
}

// Sync-side hooks. markQueued is called by the sync subscriber when a save
// lands; markSynced only on an acknowledged upload with its exact revision —
// a stale revision can never retire the pending state (receipt identity is
// still checked by sync itself; this map never replaces that safeguard).
export function markQueued(ids) {
  requireOpen();
  for (const id of Array.isArray(ids) ? ids : [ids]) {
    if (failures.has(id) || staged.has(id)) continue;
    if (get(id) || tombstones.has(id)) queued.add(id);
  }
}

export function markSynced(id, revision = null) {
  requireOpen();
  // Deletions are settled by their operation identity in retireDeletion.
  // A revisionless acknowledgement must never consume a live edit.
  const node = get(id);
  if (!node || revision == null || revision !== node.rev || tombstones.has(id)
      || restorations.has(id) || conflicts.has(id) || failures.has(id) || staged.has(id)) return false;
  const current = syncAcks.get(id);
  if (current?.revision > revision) return false;
  syncAcks.set(id, { revision, at: new Date().toISOString() });
  queued.delete(id);
  persistSyncAcks();
  return true;
}

// Ids persisted locally but not yet acknowledged by sync. Refused writes are
// deliberately excluded: a record the browser would not store must never be
// uploaded (their state is reported by recordState/failureInfo and their
// content lives in retryable drafts).
export function pendingSyncIds() {
  requireOpen();
  return [...queued];
}

function persistSyncAcks() {
  attemptSet(SYNC_ACKS_KEY, JSON.stringify([...syncAcks.entries()]), { verify: false });
}

// Draft retry without duplicating ids: the failed attempt's record id is
// reused, so a retried save orders above the refused one and sync never sees
// two records for one edit.
export function retrySave(draftId) {
  requireOpen();
  const entry = drafts.get(draftId);
  if (!entry) return { ok: false, id: null, node: null, state: RECORD_STATES.FAILED, draftId: null, draftStored: false, error: "draft-not-found" };
  return saveDetailed({ ...entry.input, id: entry.id }, { draftId });
}

export function pendingDrafts() {
  requireOpen();
  return [...drafts.values()];
}

// Worker activation must not discard edits that exist only in this tab.
// Durable queues and drafts are safe to leave for the next boot.
export function canReloadForUpdate() {
  requireOpen();
  if (staged.size || quarantineFailed || [...failures.values()].some(f => f.operation === "remove" && f.finalWrite)) return false;
  try {
    if (drafts.size && localStorage.getItem(DRAFTS_KEY) !== JSON.stringify([...drafts.values()])) return false;
    const persisted = JSON.parse(localStorage.getItem(DELETION_OPS_KEY) ?? "{}");
    for (const [id, op] of deletionOps) {
      if (persisted[id]?.opId !== op.opId) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function draftById(draftId) {
  requireOpen();
  return drafts.get(draftId) ?? null;
}

export function clearDraft(draftId) {
  requireOpen();
  if (!drafts.delete(draftId)) return false;
  persistDrafts();
  return true;
}

function clearDraftsForRecord(id) {
  const kept = [...drafts].filter(([, entry]) => entry.id !== id);
  if (kept.length !== drafts.size) {
    drafts = new Map(kept);
    persistDrafts();
  }
}

// Apply documents that came from Firestore. The newer updatedAt wins on both
// sides, and a soft-deleted document removes the node here too — otherwise the
// next snapshot would bring back something deleted on the other device.
export function adoptRestoration(expected, committed) {
  requireOpen();
  if (!checkRecords([committed]) || protectedId(committed.id)) return false;
  if (!expected || expected.id !== committed.id || get(expected.id) !== expected
    || tombstones.has(expected.id) || authoritativeActive.has(expected.id)) return false;
  const next = normalise(committed);
  const records = nodes.map(n => n === expected ? next : n);
  try { writeChecked(NODES_KEY, JSON.stringify(records)); }
  catch { storageState = "error"; return false; }
  nodes = records;
  adoptRev(next.rev);
  storageState = "ok";
  emit();
  return true;
}

export function applyRemote(list) {
  requireOpen();
  const docs = Array.isArray(list) ? list : [];
  if (!docs.length) return false;
  if (!checkRecords(docs) || docs.some(doc => protectedId(doc.id))) return false;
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
    if (tombstones.has(id) || conflicts.has(id)) continue;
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
  requireOpen();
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
  requireOpen();
  if (!node) return [];
  return node.links.map((link) => ({
    ...link,
    node: link.id ? get(link.id) : findByTitle(link.title),
  }));
}

// Relation and rollup logic lives in para.js so the Brain Agent can use it
// without a storage module; here it is bound to the live node list.
export function linkedWith(node, types = null) {
  requireOpen();
  return linkedWithIn(node, nodes, types);
}

export function nodesOfType(type) {
  requireOpen();
  return all().filter((node) => node.type === type);
}

// Live rollup, recomputed on every render and never persisted: completed linked
// tasks over all linked tasks. Notion's rollup computes the same number.
export function projectProgress(project) {
  requireOpen();
  return progressIn(project, nodes);
}

export function danglingLinks() {
  requireOpen();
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
  requireOpen();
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

// Revision gaps are safe on refusal. A record and its pending operation
// must never commit separately. Never emit these through the node subscriber.
const cinemaSubscribers = new Set();
export function subscribeCinema(fn) {
  cinemaSubscribers.add(fn);
  return () => cinemaSubscribers.delete(fn);
}
function cinemaEdited() {
  for (const fn of cinemaSubscribers) fn();
}

// A successful upload changes the observed base and snapshot, not the
// user's edit. Keep an open editor usable across just those acknowledgements.
function sameCinemaEdit(a,b) {
  function comparable(data) {
    if (!data?.cinemaSync) return data;
    const {snapshot,pending,...sync}=data.cinemaSync;
    return {...data,cinemaSync:{...sync,pending:pending.map(({base,...head})=>head)}};
  }
  return canonicalJSON(comparable(a))===canonicalJSON(comparable(b));
}
function currentCinemaRaw(key,raw) {
  const latest=localStorage.getItem(key);
  if (latest!==raw && !sameCinemaEdit(JSON.parse(raw),JSON.parse(latest)))
    throw Error("Cinema data changed. Reopen before saving.");
  return latest;
}

// Hold the competing server operation separately. The local body stays
// exclusively in its original scope with its original pending identity.
const conflictKey=uid=>"sb:v1:cinema-conflicts:"+encodeURIComponent(uid);
const unresolvedCinemaKey=uid=>"sb:v1:cinema-unresolved:"+encodeURIComponent(uid);
export function cinemaConflicts(uid) {
  requireOpen();
  if (!hasLocalOwner(uid)) throw Error("Cinema owner unavailable");
  const raw=localStorage.getItem(conflictKey(uid));
  const rows=raw===null ? [] : JSON.parse(raw);
  const conflicts=new Map();
  if (!Array.isArray(rows)) throw Error("Invalid Cinema conflicts");
  for (const row of rows) {
    validateCinemaOperation(row.remote,uid);
    if (row.id!==row.remote.id || !row.opId || conflicts.has(row.id)) throw Error("Invalid Cinema conflict");
    conflicts.set(row.id,row);
  }
  return conflicts;
}
export function retainCinemaConflict(op,remote) {
  const uid=op.ownerUid;
  const conflicts=cinemaConflicts(uid);
  validateCinemaOperation(remote,uid);
  if (updateRequired() || op.id!==remote.id || conflicts.has(op.id) ||
      canonicalJSON(inspectCinemaTransaction(uid,op.id).operation)!==canonicalJSON(op))
    throw Error("Cinema conflict changed");
  writeChecked(conflictKey(uid),JSON.stringify([...conflicts.values(),{id:op.id,opId:op.opId,remote}]));
}

function unresolvedCinema(uid) {
  requireOpen();
  if (!hasLocalOwner(uid)) throw Error("Cinema owner unavailable");
  const rows=JSON.parse(localStorage.getItem(unresolvedCinemaKey(uid)) ?? "[]");
  if (!Array.isArray(rows)) throw Error("Invalid unresolved Cinema records");
  const versions=new Map();
  for (const row of rows) {
    validateCinemaOperation(row,uid);
    const key=canonicalJSON(row);
    if (versions.has(key)) throw Error("Duplicate unresolved Cinema version");
    versions.set(key,row);
  }
  return versions;
}

// These versions have no write or restoration authority. Preserve them even
// if the server head changes before the next synchronization or export.
export function retainUnresolvedCinema(uid, rows) {
  if (!rows.length) return;
  const versions=unresolvedCinema(uid);
  if (updateRequired()) throw Error("Cinema owner unavailable");
  const count=versions.size;
  for (const row of rows) {
    validateCinemaOperation(row,uid);
    versions.set(canonicalJSON(row),row);
  }
  if (versions.size!==count) writeChecked(unresolvedCinemaKey(uid),JSON.stringify([...versions.values()]));
}

function retainedCinemaDeletes(uid) {
  return new Set([...unresolvedCinema(uid).values()].filter(op=>op.kind==="delete").map(op=>op.id));
}

function prepareCinemaWrite(scope, before, after) {
  // An unresolved Cinema flight pins the original payload as well as its
  // operation ID. Editing it would coalesce a possibly dispatched operation.
  const prefix = "sb:v1:sync-flight:" + encodeURIComponent(scope.uid) + ":";
  const pins=cinemaConflicts(scope.uid);
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key) throw Error("Cannot verify pending Cinema operations");
    if (!key.startsWith(prefix)) continue;
    const flight=JSON.parse(localStorage.getItem(key));
    if (flight.route!=="cinema-v1") continue;
    if (!flight.localId || !flight.opId) throw Error("Cinema synchronization is awaiting settlement.");
    pins.set(flight.localId,flight);
  }
  const sync = stageCinemaRecords(scope, before, after, high => nextRev({rev:high}, true), recordVersion);
  const previous=new Map((before.cinemaSync?.pending ?? []).map(head=>[head.id,head.opId]));
  const terminal=retainedCinemaDeletes(scope.uid);
  for (const head of sync?.pending ?? []) {
    if (pins.has(head.id) && pins.get(head.id).opId!==head.opId)
      throw Error("Cinema edit is awaiting settlement. Saved versions were preserved.");
    if (head.kind==="upsert" && terminal.has(head.id) && previous.get(head.id)!==head.opId)
      throw Error("Cinema deletion requires review. Saved versions were preserved.");
  }
  if (sync) after.cinemaSync = sync;
  return after;
}

const cinemaDetailsPrefix = uid => "sb:v1:cinema-local:" + encodeURIComponent(uid) + ":";
const cinemaNotebookKey = uid => "sb:v1:cinema-notebook:" + encodeURIComponent(uid);

function validateCinemaNotebook(value) {
  const validList = rows => Array.isArray(rows) && rows.every(r => typeof r?.id === "string" && r.id)
    && new Set(rows.map(r => r.id)).size === rows.length;
  if (value?.version !== 1 || !validList(value.entries) || !validList(value.references) ||
      !validList(value.upcoming) || !validList(value.people) || !validList(value.assessments) || !validList(value.characters) ||
      value.assessments.some(a=>a.id!==a.key || !a.titleId || a.episodeNumber!=null) ||
      value.characters.some(c=>!Array.isArray(c.portrayals) || !c.portrayals.length ||
        c.portrayals.some(p=>!p?.titleId || !p.key)) ||
      !validList(value.techniques) || value.entries.some(e => !e.titleId) ||
      value.references.some(r => !Array.isArray(r.techniqueIds) || !Array.isArray(r.screenshots)) ||
      value.techniques.some(t => typeof t.name !== "string")) {
    throw Error("Unrecognized Cinema notebook. Saved records were preserved.");
  }
  const refs = new Map(value.references.map(r => [r.id,r]));
  for (const entry of value.entries) {
    if (!entry.referenceId) continue;
    const ref = refs.get(entry.referenceId);
    if (!ref || ref.titleId !== entry.titleId || ref.titleCreatedAt !== entry.titleCreatedAt) {
      throw Error("Keep the reference on the same title as its journal entries. Unlink it in Journal first.");
    }
  }
}

// One checked write keeps journal links and their Art targets consistent.
// Retain records for removed titles without attaching them to reused IDs.
export function openCinemaNotebook() {
  requireOpen();
  const uid = ownerGrant.uid;
  const current = captureLocalOwner(uid);
  const key = cinemaNotebookKey(uid);
  let raw = localStorage.getItem(key);
  let data = raw === null ? {version:1, entries:[], references:[], techniques:[]} : JSON.parse(raw);
  data = {upcoming:[], people:[], assessments:[], characters:[], ...data};
  const scope = {uid, store:"notebook"};
  checkCinemaScope(scope, data);
  const titles = new Map(all().filter(n => ["movie","series"].includes(n.type)).map(n => [n.id,n]));
  validateCinemaNotebook(data);
  const visible = row => !row.titleId || (titles.has(row.titleId) &&
    titles.get(row.titleId).createdAt === row.titleCreatedAt);
  function snapshot() {
    return structuredClone({upcoming:data.upcoming.filter(visible), entries:data.entries.filter(visible),
      references:data.references.filter(visible), techniques:data.techniques,
      people:Object.fromEntries(data.people.map(p=>[p.id,p])),
      assessments:data.assessments.filter(visible),
      characters:data.characters.map(c=>({...c,portrayals:c.portrayals.map(p=>({...p,missing:!visible(p)}))}))});
  }
  function change(list, id, item) {
    requireOpen();
    if (!current() || updateRequired()) {
      throw Error("Account or saved data changed. Reopen this page before saving.");
    }
    const latest=currentCinemaRaw(key,raw);
    if (latest!==raw) {
      raw=latest;
      data.cinemaSync=JSON.parse(raw).cinemaSync;
    }
    const rows = data[list];
    const old = rows.find(r => r.id === id);
    if (old && !visible(old)) throw Error("Record unavailable.");
    const linked = list==="characters" && item ? item.portrayals.map(p=>p.titleId) : [];
    for (const titleId of [old?.titleId, item?.titleId, ...linked]) {
      if (titleId && (!titles.has(titleId) || get(titleId) !== titles.get(titleId) || isPendingDelete(titleId))) {
        throw Error("Title changed. Reopen this page before saving.");
      }
    }
    if (list==="characters" && item) {
      const keys = new Set(item.portrayals.map(p=>p.key));
      if (item.portrayals.some(p => (p.titleCreatedAt && !visible(p)) ||
          old?.portrayals.some(prior => prior.key === p.key && !visible(prior)))) {
        throw Error("Portrayal belongs to a different title. Reopen this profile.");
      }
      if (rows.some(c=>c.id!==id && c.portrayals.some(p=>visible(p) && keys.has(p.key)))) {
        throw Error("A selected portrayal already has a profile. Edit that profile to add more portrayals.");
      }
      item = {...item,portrayals:item.portrayals.map(p=>({...p,titleCreatedAt:titles.get(p.titleId).createdAt}))};
    }
    const next = {...data, [list]:rows.filter(r => r.id !== id)};
    if (item) next[list].push({...item, titleCreatedAt:titles.get(item.titleId)?.createdAt});
    validateCinemaNotebook(next);
    const detached = JSON.parse(JSON.stringify(next));
    validateCinemaNotebook(detached);
    const encoded = JSON.stringify(prepareCinemaWrite(scope, data, detached));
    if (!current() || localStorage.getItem(key) !== raw) throw Error("Cinema notebook changed.");
    writeChecked(key, encoded);
    raw = encoded;
    data = detached;
    cinemaEdited();
    return snapshot();
  }
  return {
    ...snapshot(),
    saveUpcoming: ({region,enabledSince,deliveredKeys}) => {
      if (!/^[A-Z]{2}$/.test(region) || !Array.isArray(deliveredKeys)) throw Error("Invalid availability preferences.");
      return change("upcoming","preferences",{id:"preferences",region,enabledSince,deliveredKeys});
    },
    followSeries: (titleId,on) => {
      if (titles.get(titleId)?.type!=="series") throw Error("Select a series.");
      const id=JSON.stringify([titleId,titles.get(titleId).createdAt]);
      return change("upcoming",id,on?{id,titleId}:null);
    },
    savePerson: (id,info) => change("people",id,{id,favorite:!!info.favorite,notes:String(info.notes??"").trim()}),
    saveAssessment: a => change("assessments",a.key,{...a,id:a.key}),
    saveCharacter: profile => change("characters",profile.id,profile),
    deleteCharacter: id => change("characters",id,null),
    saveEntry: entry => change("entries",entry.id,entry),
    deleteEntry: id => change("entries",id,null),
    saveReference: ref => change("references",ref.id,ref),
    deleteReference: id => change("references",id,null),
    saveTechnique: technique => change("techniques",technique.id,technique),
  };
}

function validateCinemaDetails(value, id) {
  const rating = value?.ratingData;
  const history = value?.viewingData;
  const metadata = value?.metadata;
  if (metadata !== undefined && (metadata?.version !== 1 ||
      [metadata.manual, metadata.provider, metadata.base].some(v => !v || typeof v !== "object" || Array.isArray(v)))) {
    throw Error("Unrecognized Cinema metadata. Saved records were preserved.");
  }
  if (value?.relationships !== undefined && (!Array.isArray(value.relationships) || value.relationships.some((edge) =>
    !edge || typeof edge !== "object" || typeof edge.id !== "string" || !edge.type || edge.sourceId !== id || edge.targetId == null))) {
    throw Error("Unrecognized local Cinema relationships. Saved records were preserved.");
  }
  if (value?.wantToRewatch !== undefined && typeof value.wantToRewatch !== "boolean") {
    throw Error("Unrecognized local Cinema data. Saved records were preserved.");
  }
  if (value?.version !== 1 ||
      (rating !== null && (rating?.version !== 1 || !Array.isArray(rating.viewings) ||
        !Array.isArray(rating.episodes) || !rating.seasons || typeof rating.seasons !== "object" ||
        Array.isArray(rating.seasons))) ||
      (history !== null && (history?.version !== 1 || !Array.isArray(history.sessions)))) {
    throw Error("Unrecognized local Cinema data. Saved records were preserved.");
  }
}

// Device-only Cinema data must never enter node upserts or settings.
// Pin the account grant and title incarnation for the lifetime of an editor.
export function openCinemaDetails(id) {
  const node = get(id);
  if (!node || !["movie", "series"].includes(node.type)) throw Error("Cinema title unavailable");
  const uid = ownerGrant.uid;
  const current = captureLocalOwner(uid);
  const key = cinemaDetailsPrefix(uid) + [id, node.createdAt].map(encodeURIComponent).join(":");
  let raw = localStorage.getItem(key);
  const data = raw === null ? {version:1, ratingData:null, viewingData:null, wantToRewatch:false, relationships:[]} : JSON.parse(raw);
  const scope = {uid, store:"details", titleId:id, titleCreatedAt:node.createdAt};
  checkCinemaScope(scope, data);
  validateCinemaDetails(data, id);
  return {
    ratingData: data.ratingData,
    viewingData: data.viewingData,
    wantToRewatch: data.wantToRewatch === true,
    relationships: Array.isArray(data.relationships) ? data.relationships : [],
    metadata:data.metadata,
    save({ratingData, viewingData, wantToRewatch, relationships, metadata}) {
      requireOpen();
      if (!current() || get(id) !== node || updateRequired() || isPendingDelete(id)) {
        throw Error("Title or account changed. Reopen this title before saving.");
      }
      raw=currentCinemaRaw(key,raw);
      const before = raw === null ? {version:1, ratingData:null, viewingData:null} : JSON.parse(raw);
      const next = {...before};
      if (ratingData !== undefined) next.ratingData = ratingData;
      if (viewingData !== undefined) next.viewingData = viewingData;
      if (wantToRewatch !== undefined) next.wantToRewatch = wantToRewatch;
      if (relationships !== undefined) next.relationships = relationships;
      if (metadata !== undefined) next.metadata = metadata;
      validateCinemaDetails(next, id);
      const detached = JSON.parse(JSON.stringify(next));
      validateCinemaDetails(detached, id);
      const encoded = JSON.stringify(prepareCinemaWrite(scope, before, detached));
      if (!current() || get(id) !== node || localStorage.getItem(key) !== raw) throw Error("Cinema title changed.");
      writeChecked(key, encoded);
      raw = encoded;
      cinemaEdited();
    },
  };
}

function verifyLibrarySettings({writingLibrary = false} = {}) {
  const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}");
  if (canonicalJSON(saved.cinemaLibrary) !== canonicalJSON(settings.cinemaLibrary) ||
      canonicalJSON(saved.cinemaFormats) !== canonicalJSON(settings.cinemaFormats) ||
      (writingLibrary && canonicalJSON({...DEFAULT_SETTINGS, ...saved}) !== canonicalJSON(settings))) {
    throw Error("Saved library settings changed. Reopen the application.");
  }
}

// Enumerate by exact account prefix, not by currently visible titles. Removed
// and replaced titles still own their original records and deletion history.
function cinemaKeys(uid) {
  const prefix = cinemaDetailsPrefix(uid);
  const keys = [];
  if (!Number.isSafeInteger(localStorage.length)) throw Error("Cinema enumeration unavailable");
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key === null) throw Error("Cinema enumeration failed");
    if (key === cinemaNotebookKey(uid) || key.startsWith(prefix)) keys.push(key);
  }
  return keys.sort();
}

// Detached input for local inspection and a future, separately versioned
// backup format. Never expose raw settings, cached responses or write access.
export function captureCinemaSyncState(uid) {
  requireOpen();
  const current = captureLocalOwner(uid);
  if (!uid || !current()) throw Error("Account ownership changed");
  const operations = [], legacy = [];
  const keys = cinemaKeys(uid);
  const raw = keys.map(key => localStorage.getItem(key));
  function include(scope, data) {
    const result = inspectCinemaRecords({uid, ...scope}, data, recordVersion);
    operations.push(...result.operations);
    legacy.push(...result.legacy);
  }
  keys.forEach((key, index) => {
    const data = JSON.parse(raw[index]);
    if (key === cinemaNotebookKey(uid)) {
      validateCinemaNotebook({upcoming:[], people:[], assessments:[], characters:[], ...data});
      include({store:"notebook"}, data);
    } else {
      const parts = key.slice(cinemaDetailsPrefix(uid).length).split(":");
      if (parts.length !== 2 || parts.some(p => encodeURIComponent(decodeURIComponent(p)) !== p))
        throw Error("Invalid Cinema detail identity");
      const [titleId, titleCreatedAt] = parts.map(decodeURIComponent);
      validateCinemaDetails(data, titleId);
      include({store:"details", titleId, titleCreatedAt}, data);
    }
  });
  verifyLibrarySettings();
  if (settings.cinemaLibrary != null) include({store:"library"}, structuredClone(settings.cinemaLibrary));
  if (settings.cinemaFormats != null) include({store:"formats"}, structuredClone(settings.cinemaFormats));
  if (!current() || canonicalJSON(keys) !== canonicalJSON(cinemaKeys(uid)) ||
      keys.some((key,i) => localStorage.getItem(key) !== raw[i]))
    throw Error("Cinema snapshot changed");
  let revisionHighWater = 0;
  for (const op of operations) revisionHighWater = Math.max(revisionHighWater, op.rev);
  return {version:1, uid, markerCoverage:"local-only", publicationEnabled:false,
    revisionHighWater, operations, legacy};
}

export function captureCinemaBackupState(uid) {
  const state=captureCinemaSyncState(uid);
  const assignments=settings.cinemaFormats?.assignments;
  if (assignments != null && Object.keys(assignments).length) state.formatAssignments=structuredClone(assignments);
  // The stored base of an acknowledged row names itself. Compare the body
  // and operation independently of that local acknowledgement metadata.
  const version=({base,...op})=>canonicalJSON(op);
  const known=new Set(state.operations.map(version));
  const unresolved=[];
  const candidates=[...unresolvedCinema(uid).values(), ...[...cinemaConflicts(uid).values()].map(row=>row.remote)];
  for (const remote of candidates) {
    const key=version(remote);
    if (known.has(key)) continue;
    known.add(key);
    unresolved.push(remote);
    state.revisionHighWater=Math.max(state.revisionHighWater,remote.rev);
  }
  if (unresolved.length) state.unresolved=unresolved;
  return state;
}

// Commit one detached scope in a single checked write. Settings scopes
// share a container, so always build from the latest verified settings.
export function applyCinemaScope(scope,operations) {
  requireOpen();
  const {uid,store,titleId,titleCreatedAt}=scope;
  const current=captureLocalOwner(uid);
  if (!current() || updateRequired()) throw Error("Cinema owner unavailable");
  const terminal=retainedCinemaDeletes(uid);
  if (operations.some(op=>op.kind==="upsert" && terminal.has(op.id))) return false;
  const field=store==="library" ? "cinemaLibrary" : store==="formats" ? "cinemaFormats" : null;
  if (field) verifyLibrarySettings({writingLibrary:true});
  const key=field ? SETTINGS_KEY : store==="notebook" ? cinemaNotebookKey(uid) :
    cinemaDetailsPrefix(uid)+[titleId,titleCreatedAt].map(encodeURIComponent).join(":");
  const raw=localStorage.getItem(key);
  const before=field ? settings[field] ?? (store==="library" ? {ownerUid:uid,prefs:{},saved:[]} : {ownerUid:uid}) :
    JSON.parse(raw) ?? (store==="notebook" ? {version:1,entries:[],references:[],techniques:[]} :
      {version:1,ratingData:null,viewingData:null});
  const {data,conflicts}=mergeCinemaScope(scope,before,operations,recordVersion);
  if (conflicts.length) return false;
  if (canonicalJSON(data)===canonicalJSON(before)) return true;
  if (store==="details") validateCinemaDetails(data,titleId);
  if (store==="notebook") validateCinemaNotebook({upcoming:[],people:[],assessments:[],characters:[],...data});
  const next=field ? {...settings,[field]:data} : data;
  if (!current() || updateRequired() || localStorage.getItem(key)!==raw) throw Error("Cinema scope changed");
  writeChecked(key,JSON.stringify(next));
  if (field) settings=next;
  if (!sameCinemaEdit(before,data)) emit();
  return true;
}

// Compare an observed transaction pair with the exact still-pending local
// operation. An identical pair is informative only. No receipt is issued.
export function inspectCinemaTransaction(uid, id) {
  const current = captureLocalOwner(uid);
  const read = () => captureCinemaSyncState(uid).operations.find(op => op.id === id);
  const expected = read();
  if (!expected || updateRequired()) throw Error("Cinema operation unavailable");
  const meta = expected.record?.meta;
  const parents = [meta?.scope, meta?.value, ...(expected.record?.type === "cinema_character"
    ? meta.value.portrayals : [])].filter(ref => ref?.titleId);
  const attached = () => parents.every(({titleId, titleCreatedAt}) => {
    const node = get(titleId);
    return node && ["movie","series"].includes(node.type) && node.createdAt === titleCreatedAt &&
      !isPendingDelete(titleId) && !restorationIntent(titleId);
  });
  if (!attached()) throw Error("Cinema title unavailable");
  return Object.freeze({
    operation:structuredClone(expected),
    assess(observed) {
      if (!current() || updateRequired() || !attached()) return "stale";
      return assessCinemaPair(expected, read(), observed);
    },
  });
}

// Library queries stay in device settings. Legacy untagged queries belong to
// the verified owner of this store. Never reuse a handle across grants.
export function openCinemaLibrarySettings() {
  requireOpen();
  const uid = ownerGrant.uid;
  const current = captureLocalOwner(uid);
  let expected = settings.cinemaLibrary;
  const scope = {uid, store:"library"};
  function check() {
    requireOpen();
    verifyLibrarySettings();
    if (expected != null) checkCinemaScope(scope, expected);
    if (!current() || (expected !== settings.cinemaLibrary && !sameCinemaEdit(expected,settings.cinemaLibrary))) {
      throw Error("Library account or preferences changed. Reopen the library.");
    }
    expected=settings.cinemaLibrary;
  }
  check();
  return {
    strict: true,
    current,
    getItem() {
      check();
      return expected == null ? null : JSON.stringify(expected);
    },
    setItem(_key, value) {
      check();
      if (updateRequired()) throw Error("Update required before saving library preferences.");
      const queries = JSON.parse(value);
      checkCinemaScope(scope, queries);
      if (!Array.isArray(queries?.saved) || !queries.prefs || typeof queries.prefs !== "object") {
        throw Error("Invalid library preferences.");
      }
      const library = {...expected, prefs:queries.prefs, saved:queries.saved, ownerUid:uid};
      prepareCinemaWrite(scope, expected ?? {prefs:{}, saved:[]}, library);
      check();
      verifyLibrarySettings({writingLibrary:true});
      const next = {...settings, cinemaLibrary:library};
      writeChecked(SETTINGS_KEY, JSON.stringify(next));
      settings = next;
      expected = next.cinemaLibrary;
      cinemaEdited();
    },
  };
}

export function getSettings() {
  requireOpen();
  return structuredClone(settings);
}

export function setSettings(patch) {
  requireOpen();
  if (Object.hasOwn(patch, "cinemaLibrary")) throw Error("Use the Cinema library editor.");
  if (Object.hasOwn(patch, "cinemaFormats")) {
    const uid = ownerGrant.uid;
    const current = captureLocalOwner(uid);
    const scope = {uid,store:"formats"};
    const before = settings.cinemaFormats ?? {};
    const input = structuredClone(patch.cinemaFormats);
    checkCinemaScope(scope,input);
    if (!current() || updateRequired() || Object.hasOwn(input,"cinemaSync"))
      throw Error("Reopen the library before editing formats.");
    const formats = {...before,...input,ownerUid:uid};
    prepareCinemaWrite(scope,before,formats);
    verifyLibrarySettings({writingLibrary:true});
    const next = {...settings,...patch,cinemaFormats:formats};
    writeChecked(SETTINGS_KEY,JSON.stringify(next));
    settings = next;
    cinemaEdited();
    emit();
    return getSettings();
  }
  verifyLibrarySettings();
  settings = { ...settings, ...patch };
  persistSettings();
  emit();
  return getSettings();
}

export function hasKey(name) {
  requireOpen();
  return Boolean(String(settings[name] ?? "").trim());
}

export function storageStatus() {
  for (const [id, failure] of failures) {
    if (failure.finalWrite && tombstones.has(id) && get(id)) return "error";
  }
  return storageState;
}

export function exportData({ includeKeys = false } = {}) {
  requireOpen();
  const payload = {
    app: "second-brain",
    version: 1,
    exportedAt: new Date().toISOString(),
    nodes,
  };
  if (includeKeys) payload.settings = getSettings();
  return payload;
}

export function importData(payload, { mode = "replace" } = {}) {
  requireOpen();
  const incoming = Array.isArray(payload) ? payload : payload?.nodes;
  if (updateRequired() || (Array.isArray(incoming) && !checkRecords(incoming, "import"))) {
    throw Error("Unsupported records. Import stopped. Update Second Brain first.");
  }
  throw Error("Import paused until coordinated recovery is available.");
}

function commitRecords(payload, mode, savingIds = null, silent = false) {
  const incoming = Array.isArray(payload) ? payload : payload?.nodes;
  if (!Array.isArray(incoming)) {
    throw new Error("That file has no nodes array.");
  }
  const existingIds = new Set(nodes.map(node => node.id));
  const preparedBatch = savingIds && mode === "batch";
  const clean = preparedBatch ? incoming : incoming.map(normalise);
  let nextNodes = clean;
  if (mode !== "replace" && !preparedBatch) {
    // Reindexing mutates content, links and tags. Leave live records untouched.
    const byId = new Map(nodes.map(node => [node.id, savingIds ? node : { ...node }]));
    for (const node of clean) byId.set(node.id, node);
    nextNodes = [...byId.values()];
  }
  if (!savingIds) reindexAll(nextNodes);
  const live = new Set(nextNodes.map(node => node.id));
  const nextDeletes = new Set(tombstones);
  const restoredIds = [];
  // A still-visible failed removal is not an implicit undo when merging
  // unrelated records. Only IDs supplied by this action may retire it.
  const importedSet = savingIds ?? new Set(clean.map(node => node.id));
  for (const id of live) {
    if (!importedSet.has(id)) continue;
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
  for (const id of live) {
    const explicit = importedSet.has(id)
      && (restoredSet.has(id) || !existingIds.has(id) || conflicts.has(id));
    if (!explicit) continue;
    nextConflicts.delete(id);
    const priorOp = previousOps.get(id);
    if (nextRestorations.has(id) && nextRevisions.has(id) && !priorOp) continue;
    nextRestorations.set(id, now);
    const marker = deletionMarkers.get(id);
    if (isMarkerActive(marker)) {
      nextRevisions.set(id, makeRestorationMeta({
        revision: activeDeletionRevision(marker),
        opId: activeDeletionOpId(marker),
        opState: "bound-revision",
        legacy: false,
      }));
    } else if (priorOp) {
      if (!priorOp.legacy && priorOp.opId) {
        nextRevisions.set(id, makeRestorationMeta({
          opId: priorOp.opId,
          opState: "pending-op",
          legacy: false,
        }));
      } else {
        nextRevisions.set(id, makeRestorationMeta({ opState: "legacy-ambiguous", legacy: true }));
      }
    } else {
      nextRevisions.set(id, makeRestorationMeta({ opState: "new-import", legacy: false }));
    }
  }
  const restorationsChanged = nextRestorations.size !== restorations.size
    || [...nextRestorations].some(([id, at]) => restorations.get(id) !== at);
  const revisionsChanged = nextRevisions.size !== restorationRevisions.size
    || [...nextRevisions].some(([id, meta]) => !sameRestorationMeta(restorationRevisions.get(id), meta));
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
    writeStorage(key, value);
    undo.push([key, previous]);
    if (localStorage.getItem(key) !== value) throw new Error("Unverified restore");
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
    if (savingIds && [...savingIds].some(id => previousOps.has(id))) {
      const retiring = new Map(previousOps);
      for (const id of savingIds) {
        if (previousOps.has(id)) retiring.set(id, { ...previousOps.get(id), lifecycle: "retire" });
      }
      stage(DELETION_OPS_KEY, JSON.stringify(Object.fromEntries(retiring)));
    }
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
    stage(NODES_KEY, targetNodes);
  } catch {
    storageState = "error";
    let incomplete = false;
    for (const [key, previous] of undo.reverse()) {
      if (key === RESTORE_IDS_KEY && incomplete) break;
      try {
        writeChecked(key, previous);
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
  if (hasJournal) {
    try { writeChecked(RESTORE_IDS_KEY, null); }
    catch { storageState = "error"; }
  }
  if (!silent) emit();
  return nodes.length;
}

export function clearAll() {
  requireOpen();
  if (updateRequired()) return false;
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
    writeStorage(SEEDED_KEY, "1");
  } catch {
    /* ignore */
  }
  emit();
}

export { TYPES };

// Read-only detached state for the preview coordinator. Never exposes settings.
export function captureBackupLocalState(uid) {
  requireOpen();
  if (!hasLocalOwner(uid)) throw Error("Account ownership changed");
  const copy = value => JSON.parse(JSON.stringify(value));
  // The sync queue can contain deletions as well as live writes. Archive the
  // former through their original tombstone and operation, never as upserts.
  const liveIds = new Set(nodes.map(n => n.id));
  const pendingUpsertIds = [];
  for (const id of queued) {
    if (tombstones.has(id)) {
      if (!deletionOps.get(id)?.opId) throw Error("Unexplained queued deletion");
    } else {
      if (!liveIds.has(id) || deletionOps.has(id)) throw Error("Unexplained queued operation");
      pendingUpsertIds.push(id);
    }
  }
  const persistedCounter = Number(localStorage.getItem(REV_SEQ_KEY) ?? 0);
  const counters = [persistedCounter, revSeq ?? 0];
  if (counters.some(v => !Number.isSafeInteger(v) || v < 0)) throw Error("Invalid revision counter");
  let revisionHighWater = Math.max(...counters);
  // Remote merges can advance records without persisting the device counter.
  // The exported high-water mark must cover the exact captured revisions.
  for (const node of [...nodes, ...[...staged.values()].map(entry => entry.node)]) {
    for (const rev of [node?.rev, ...Object.values(node?.fr ?? {})]) {
      if (rev === undefined) continue;
      if (!Number.isSafeInteger(rev) || rev < 0) throw Error("Invalid captured revision");
      revisionHighWater = Math.max(revisionHighWater, rev);
    }
  }
  return copy({
    nodes, deletionMarkers:[...deletionMarkers.values()],
    pending:{deletedIds:[...tombstones], deletionOps:Object.fromEntries(deletionOps),
      restorations:Object.fromEntries(restorations),
      restorationRevisions:Object.fromEntries(restorationRevisions),
      conflicts:Object.fromEntries(conflicts), pendingUpsertIds},
    stagedIds:[...staged.keys()], stagedRecords:[...staged.entries()].map(([id,value]) => ({id,...value})), drafts:[...drafts.values()],
    failures:[...failures.values()], quarantined:quarantine,
    updateRequired:updateRequired(), storageError:storageStatus() !== "ok" || !draftsDurable,
    revisionHighWater
  });
}
export function backupOwnershipEvidence(uid) {
  requireOpen();
  if (!hasLocalOwner(uid)) throw Error("Account ownership changed");
  return ownerGrant.raw;
}

// A read-only view of the actual session lease. It expires on takeover or close.
export function captureBackupWriterLease(uid) {
  requireOpen();
  const lease = writerLease;
  if (!hasLocalOwner(uid) || !lease?.current()) throw Error("Writer authority required");
  return {generation:lease.generation, current:() =>
    writerLease === lease && hasLocalOwner(uid) && lease.current()};
}

// Stage 8J.5D. Capture only while the ordinary writer is verified. The returned
// reader never boots, repairs or writes the store. The exclusive handoff must
// recheck matches() before using it.
export function captureRecoveryDurableSnapshot(uid) {
  const state = captureBackupLocalState(uid);
  // The current recovery manifest cannot represent Cinema dependencies.
  const cinemaPresent = () => {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}");
    return cinemaKeys(uid).length > 0 || saved.cinemaLibrary != null || saved.cinemaFormats != null ||
      localStorage.getItem(conflictKey(uid)) !== null || localStorage.getItem(unresolvedCinemaKey(uid)) !== null;
  };
  if (cinemaPresent()) throw Error("Cinema recovery coverage unavailable");
  if (state.storageError || state.stagedIds.length || state.failures.length ||
      !Array.isArray(state.pending.pendingUpsertIds)) throw Error("Unsettled local writes");
  const keys = [NODES_KEY, DELETED_KEY, DELETION_OPS_KEY, RESTORE_IDS_KEY,
    RESTORATIONS_KEY, RESTORATION_REVISIONS_KEY, CONFLICTS_KEY, DRAFTS_KEY,
    QUARANTINE_KEY, SYNC_ACKS_KEY, REV_SEQ_KEY, "sb:v1:restore-checks:" + uid, markerKey(uid)];
  const raw = keys.map(key => localStorage.getItem(key));
  const read = (key, fallback) => {
    const value = raw[keys.indexOf(key)];
    return value === null ? fallback : JSON.parse(value);
  };
  const same = (a,b) => canonicalJSON(a) === canonicalJSON(b);
  if (read(RESTORE_IDS_KEY, null) !== null ||
      !same(read(NODES_KEY, []), state.nodes) ||
      !same(read(DELETED_KEY, []), state.pending.deletedIds) ||
      !same(read(DELETION_OPS_KEY, {}), state.pending.deletionOps) ||
      !same(read(RESTORATIONS_KEY, {}), state.pending.restorations) ||
      !same(read(RESTORATION_REVISIONS_KEY, {}), state.pending.restorationRevisions) ||
      !same(read(CONFLICTS_KEY, {}), state.pending.conflicts) ||
      !same(read(DRAFTS_KEY, []), state.drafts) ||
      !same(read(QUARANTINE_KEY, []), state.quarantined))
    throw Error("Local recovery snapshot is not durably verified");
  // Reconstruct possible pending live revisions from durable acknowledgements.
  // The in-memory queue is empty after boot. Missing or inconsistent receipts
  // never prove synchronization. Restoration receipts are separate sync guards.
  const pairs = (key, valid) => {
    const entries = read(key, []);
    if (!Array.isArray(entries)) throw Error("Invalid synchronization evidence");
    const result = new Map();
    for (const pair of entries) {
      if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== "string" ||
          !pair[0] || result.has(pair[0]) || !valid(pair[1]))
        throw Error("Invalid synchronization evidence");
      result.set(pair[0], pair[1]);
    }
    return result;
  };
  const acks = pairs(SYNC_ACKS_KEY, ack => !!ack && Number.isSafeInteger(ack.revision) && ack.revision >= 0);
  const receipts = pairs("sb:v1:restore-checks:" + uid, value => typeof value === "string" && !!value);
  const pendingIds = new Set(state.pending.pendingUpsertIds);
  for (const node of state.nodes) {
    if (!Number.isSafeInteger(node.rev) || node.rev < 1 || acks.get(node.id)?.revision !== node.rev)
      pendingIds.add(node.id);
  }
  state.pending.pendingUpsertIds = [...pendingIds];
  state.restorationReceipts = Object.fromEntries(receipts);
  const epoch = markerEpoch, storageGeneration = writerLease.generation;
  const ownerRaw = ownerGrant.raw;
  const index = recoveryIndex;
  const capturedIds = new Set(state.deletionMarkers.map(m => m.id));
  const verified = index?.current?.() === true && index.raw === raw[keys.indexOf(markerKey(uid))] &&
    capturedIds.size === state.deletionMarkers.length && capturedIds.size === index.ids.size &&
    state.deletionMarkers.every(m => index.ids.has(m.id));
  state.markerCoverage = verified ? "verified" : "memory-only";
  const matches = () => {
    try { return epoch === markerEpoch && generation() === storageGeneration && ownerRecord()?.raw === ownerRaw &&
      !cinemaPresent() && keys.every((key,i) => localStorage.getItem(key) === raw[i]); }
    catch { return false; }
  };
  if (!matches()) throw Error("Local recovery snapshot changed");
  return Object.freeze({
    matches,
    inspect() {
      if (!matches()) throw Error("Local recovery snapshot changed");
      return JSON.parse(JSON.stringify(state));
    }
  });
}
