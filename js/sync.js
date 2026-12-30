// Keeps the local cache and Firestore in step. The local cache stays the thing
// the UI reads: whatever happens to the network, the app already has the notes.
import {createSettlement, fingerprint} from "./sync-settlement.js";
import {hasSyncPolicy} from "./version-check.js";
import {
  configured,
  db,
  deletionDocument,
  deletionsCollection,
  getDocsFromServer,
  nodeDocument,
  nodesCollection,
  onSnapshot,
  runTransaction,
} from "./firebase.js";
import {
  all,
  hasLocalOwner,
  captureLocalOwner,
  writeOwnedStorage,
  removeOwnedStorage,
  applyDeletionMarkers,
  applyRemote,
  checkRecords,
  updateRequired,
  ambiguousDeletes,
  bindRestorationRevision,
  clearRestoration,
  deletionOperation,
  dropTombstone,
  ensureDeletionOperation,
  flushableDeletes,
  get,
  hasRestorationConflicts,
  isPendingDelete,
  markDeletionAmbiguous,
  markRestorationConflict,
  markRestorationOpCancelled,
  nodeMap,
  markQueued,
  markSynced,
  pendingSyncIds,
  restorationAuthRecord,
  restorationConflict,
  restorationIntent,
  adoptRestoration,
  recordVersion,
  restorationIntents,
  storageStatus,
  subscribe,
} from "./store.js";
import {
  activeDeletionOpId,
  activeDeletionRevision,
  compareMarkers,
  canonicalJSON,
  stampFields,
  deletionOperationDecision,
  hasFieldStamps,
  isMarkerActive,
  mergeNodes,
  nextDeletionMarker,
  nextRestorationMarker,
  planLocalWrites,
  planMerge,
  restorationAuthorized,
  shouldApplyRemote,
} from "./sync-core.js";

const settlement = createSettlement({
  storage: localStorage,
  write: writeOwnedStorage, remove: removeOwnedStorage, owns: hasLocalOwner,
  locks: {request: (...args) => navigator.locks.request(...args)},
  fingerprint: value => fingerprint(value, canonicalJSON),
  uuid: () => crypto.randomUUID()
});
function tracked(owner, kind, id, opId, callback) {
  return settlement.dispatch(owner, {kind, id, opId},
    arm => runTransaction(db, tx => callback(tx, arm))).catch(error => {
    if (isFirestoreQuotaError(error)) pauseSyncConnection(owner, "quota-paused");
    throw error;
  });
}
async function readPair(owner, id) {
  if (syncConnectionPause(owner) && !retryOwns(owner)) throw Error("Sync connection paused");
  try {
    return await runTransaction(db, async tx => {
      const marker = await tx.get(deletionDocument(owner, id));
      const node = await tx.get(nodeDocument(owner, id));
      return [node.exists() ? node.data() : null, marker.exists() ? marker.data() : null];
    });
  } catch (error) {
    if (isFirestoreQuotaError(error)) pauseSyncConnection(owner, "quota-paused");
    throw error;
  }
}
// Suspension is durable and precedes session invalidation. A busy or
// unprovable result leaves dispatch suspended. No restore is published here.
export function requestSynchronizationSuspension(user) {
  try { return settlement.pause(user?.uid, "requested"); }
  finally { stopSync(); }
}
export async function suspendSynchronization(user) {
  const owner = user?.uid;
  const authority = requestSynchronizationSuspension(user);
  const result = await settlement.reconcile(owner, id => readPair(owner, id));
  return {...result, authority};
}
export async function retrySynchronizationSettlement(user, authority) {
  const owner = user?.uid;
  if (!authority) throw Error("Matching suspension authority required");
  const result = await settlement.reconcile(owner, id => readPair(owner, id), authority);
  return result;
}

export function synchronizationSuspensions(user) { return settlement.suspensions(user?.uid); }
export function inspectSynchronizationSettlement(user) {
  return settlement.reconcile(user?.uid, id => readPair(user.uid, id));
}
// Explicit retry of requests created by this runtime only. Requests from
// another tab or a previous runtime are never implicitly released.
export async function retryAutomaticSynchronization(user) {
  let result = {settled:false, released:false};
  for (const authority of settlement.automaticAuthorities(user?.uid)) {
    result = await settlement.reconcile(user.uid, id => readPair(user.uid, id), authority);
    if (!result.settled) return result;
  }
  if (result.released && result.remaining.length === 0) requestCompatibleSyncResume(user);
  return result;
}

// One controller per V3 session. V3 owns the barrier, data and upload logic.
const transient = new Set([
  "aborted", "cancelled", "deadline-exceeded", "internal",
  "unavailable", "unknown"
]);
const errorCode = error => String(error?.code ?? "").replace(/^firestore\//, "");
export const isFirestoreQuotaError = error => errorCode(error) === "resource-exhausted";
const MAX_RECONNECTS = 3;
const STABLE_CONNECTION_MS = 60000;

function resetBudgetIfStable(budget) {
  if (budget.readySince !== null && Date.now() - budget.readySince >= STABLE_CONNECTION_MS)
    budget.reconnects = 0;
  budget.readySince = null;
}

function createListenerRecovery({
  kinds = ["nodes","deletions"],
  isCurrent, online, listen, receive, ready, invalidate,
  budget, timeoutMs, setTimer = setTimeout, clearTimer = clearTimeout, random = Math.random
}) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new RangeError("timeoutMs");
  let phase = "idle";
  let attempt = null;
  let alarm = null;
  const live = () => phase !== "stopped" && isCurrent();
  const owns = pair => live() && attempt === pair;
  const complete = () => kinds.every(ready);

  // Ticket identity also rejects callbacks already queued when cancelled.
  function cancel() {
    const old = alarm;
    alarm = null;
    if (old) clearTimer(old.handle);
  }
  function schedule(ms, fn) {
    cancel();
    const ticket = {};
    alarm = ticket;
    ticket.handle = setTimer(() => {
      if (!live() || alarm !== ticket) return;
      alarm = null;
      fn();
    }, ms);
  }
  function detach(stop) {
    try { stop(); } catch { /* Invalidated callbacks can no longer deliver. */ }
  }
  function close(next, error) {
    const old = attempt;
    attempt = null;
    phase = next;
    cancel();
    try {
      // The adapter closes V3's barrier synchronously, before unsubscribe.
      if (next !== "stopped") invalidate(next, error);
    } finally {
      for (const stop of old?.stops ?? []) detach(stop);
    }
  }
  function reserveReconnect(error) {
    if (budget.reconnects >= MAX_RECONNECTS) {
      close("reconnect-paused", error);
      return false;
    }
    budget.reconnects++;
    return true;
  }
  function fail(pair, error) {
    if (!owns(pair)) return;
    if (isFirestoreQuotaError(error)) return close("quota-paused", error);
    if (!transient.has(errorCode(error))) return close("blocked", error);
    resetBudgetIfStable(budget);
    if (!online()) return close("offline", error);
    if (!reserveReconnect(error)) return;
    const ceiling = 1000 * (2 ** (budget.reconnects - 1));
    close("waiting", error);
    if (live() && phase === "waiting")
      schedule(Math.round(ceiling * (0.5 + random() / 2)), connect);
  }
  function deliver(pair, kind, snapshot) {
    if (!owns(pair)) return;
    if (!online()) return offline();
    // Initial cache is harmless. Losing authority after readiness invalidates
    // the whole attempt, even if the browser never signalled offline.
    if (snapshot.metadata?.fromCache === true) {
      if (ready(kind)) fail(pair, {code:"unavailable"});
      return;
    }
    try {
      receive(kind, snapshot);
    } catch (error) {
      // Store/handler failures must not be retried as transport failures.
      if (owns(pair)) close("blocked", error);
      return;
    }
    if (owns(pair) && phase !== "ready" && complete()) {
      cancel();
      budget.readySince = Date.now();
      phase = "ready";
    }
  }
  function connect() {
    if (!live() || attempt) return;
    if (!online()) return close("offline");
    const pair = {stops:[]};
    attempt = pair;
    phase = "connecting";
    schedule(timeoutMs, () => fail(pair, {code:"deadline-exceeded"}));
    for (const kind of kinds) {
      if (!owns(pair)) break;
      try {
        const stop = listen(kind, snapshot => deliver(pair, kind, snapshot),
          error => fail(pair, error));
        if (typeof stop !== "function") throw new TypeError("Missing listener cleanup");
        // A synchronous failure may precede delivery of the cleanup handle.
        if (owns(pair)) pair.stops.push(stop);
        else detach(stop);
      } catch (error) {
        fail(pair, error);
      }
    }
  }
  function offline() {
    if (!live() || !["ready", "connecting", "waiting"].includes(phase)) return;
    resetBudgetIfStable(budget);
    close("offline");
  }
  return {
    start() { if (phase === "idle") connect(); },
    offline,
    interrupt(error) { if (attempt) fail(attempt, error); },
    online() { if (phase === "offline" && online() && reserveReconnect()) connect(); },
    retry() {
      if (phase === "blocked" && online()) {
        budget.reconnects = 0;
        budget.readySince = null;
        connect();
      }
    },
    stop() { if (phase !== "stopped") close("stopped"); },
    get phase() { return phase; },
    // Capture before awaiting a listener-dependent read. Never grant write
    // permission from this predicate alone.
    capture() {
      const pair = phase === "ready" && online() ? attempt : null;
      return () => !!pair && owns(pair) && phase === "ready" && online() && complete();
    }
  };
}

const OWNER_KEY = "sb:v1:sync-owner";
const connectionPauseKey = owner => "sb:v1:sync-connection-pause:" + owner;
const inMemoryPauses = new Map();
let connectionRetry = null;
let reconnectBudget = null;

export function syncConnectionPause(owner) {
  if (!owner) return null;
  if (inMemoryPauses.has(owner)) return inMemoryPauses.get(owner);
  try {
    const state = localStorage.getItem(connectionPauseKey(owner));
    return state === null || state === "-" ? null : state === "q" ? "quota-paused" : "reconnect-paused";
  } catch { return "reconnect-paused"; }
}

function retryOwns(owner) {
  return connectionRetry?.owner === owner && connectionRetry.current();
}

// An explicit retry grants only the current writer a single probe. A reload
// or writer handoff before the authoritative streams return retains the pause.
export function allowSyncConnectionRetry(owner) {
  if (!hasLocalOwner(owner) || !syncConnectionPause(owner) || retryOwns(owner) ||
      navigator.onLine === false) return false;
  connectionRetry = {owner, current: captureLocalOwner(owner)};
  reconnectBudget = null;
  setStatus("connecting");
  return true;
}

export function restoreSyncConnectionPause(user) {
  if (!hasLocalOwner(user?.uid) || retryOwns(user.uid)) return false;
  let pause = syncConnectionPause(user.uid);
  if (!pause) {
    // Reserve a same-size storage slot before opening any Firestore stream.
    try {
      const key = connectionPauseKey(user.uid);
      if (localStorage.getItem(key) === null) writeOwnedStorage(key, "-");
    } catch { pause = "reconnect-paused"; }
  }
  if (!pause) return false;
  email = String(user.email ?? "");
  setStatus(pause);
  return true;
}

export function pauseSyncConnection(owner, reason) {
  if (!hasLocalOwner(owner)) return;
  if (syncConnectionPause(owner) === "quota-paused") reason = "quota-paused";
  connectionRetry = null;
  inMemoryPauses.set(owner, reason);
  try {
    const key = connectionPauseKey(owner);
    const value = reason === "quota-paused" ? "q" : "r";
    writeOwnedStorage(key, value);
    if (localStorage.getItem(key) === value) inMemoryPauses.delete(owner);
  }
  catch { /* Stay paused in this writer if storage becomes unavailable. */ }
  const ownerEmail = email;
  stopSync();
  email = ownerEmail;
  setStatus(reason);
  window.dispatchEvent(new CustomEvent("sb:sync-connection-paused", {detail: {uid: owner}}));
}

function completeConnectionRetry(owner) {
  if (!retryOwns(owner)) return true;
  try {
    const key = connectionPauseKey(owner);
    writeOwnedStorage(key, "-");
    if (localStorage.getItem(key) !== "-") return false;
    inMemoryPauses.delete(owner);
    connectionRetry = null;
    return true;
  } catch { return false; }
}
const BARRIER_TIMEOUT_MS = 10000;
// Kept separate from the flush scheduler timer used by deterministic tests.
const barrierSetTimeout = globalThis.setTimeout.bind(globalThis);
const barrierClearTimeout = globalThis.clearTimeout.bind(globalThis);

let uid = null;
let ownerLease = null;
let email = "";
let status = "idle";
let recovery = null;
let cinema = null;
let reconnectView = new Map();
let unsubscribeStore = null;
let remoteState = new Map();
let deletionMarkers = new Map();
let timer = 0;
let barrierTimer = 0;
let applying = false;
let activeFlush = null;
let snapshotPending = false;
let nodesReady = false;
let deletionsReady = false;
let barrierOpen = false;
let barrierTimedOut = false;
let listenerBlocked = false;
// Every start/stop creates a new session generation. Async work and listener
// callbacks capture the generation they belong to and become inert once it is
// no longer current. M02 listener recovery can reuse this same gate.
let session = 0;
let sessionListeners = null;
// A delete acknowledgement and its listener event can arrive in either order.
const awaitingRemoval = new Set();
// A completed restoration leaves a compact receipt. Missing cloud records
// with a receipt are verified before upload, even if the client crashed
// between a removal notification and its scheduled read.
const receiptKey = owner => "sb:v1:restore-checks:" + owner;
let receipts = new Map();
let receiptFailure = false;
const verifying = new Map();

function remember(id, node) {
  const value = node ? recordVersion(node) : null;
  if ((receipts.get(id) ?? null) === value && !receiptFailure) return true;
  const next = new Map(receipts);
  if (node) next.set(id, value);
  else next.delete(id);
  try {
    const key = receiptKey(uid);
    const data = JSON.stringify([...next]);
    writeOwnedStorage(key, data);
    if (localStorage.getItem(key) !== data) throw new Error("unverified receipt");
    receipts = next;
    receiptFailure = false;
    return true;
  } catch {
    receiptFailure = true;
    return false;
  }
}

function checkMissing() {
  // A crash can precede the final receipt write. A cancelled operation
  // supplies no authority to create a missing document.
  for (const id of restorationIntents().keys()) {
    if (!remoteState.has(id) && restorationAuthRecord(id)?.cancelled) verifying.set(id, {});
  }
  for (const id of receipts.keys()) {
    if (isPendingDelete(id)) continue;
    if (!get(id)) {
      remember(id, null);
    } else if (!remoteState.has(id) && !restorationConflict(id)) {
      verifying.set(id, {});
    }
  }
}

// Stop the current V3 session before the first incompatible payload can
// enter merge planning, marker reconciliation or an SDK transaction write.
function compatible(records) {
  if (checkRecords(records) && !updateRequired()) return true;
  stopSync();
  setStatus("update-required");
  return false;
}

function eligible(node) {
  return !isPendingDelete(node.id) && !verifying.has(node.id) && !restorationConflict(node.id);
}

function beginSession() {
  session += 1;
  return session;
}

function isCurrentSession(token) {
  return token === session && (!uid || Boolean(ownerLease?.()));
}

function readOwner() {
  try {
    return localStorage.getItem(OWNER_KEY);
  } catch {
    return null;
  }
}

function writeOwner(value) {
  try {
    writeOwnedStorage(OWNER_KEY, value);
  } catch {
    /* private mode — the merge simply runs again next time */
  }
}

export function syncStatus() {
  return status;
}

export function cinemaSyncActive() {
  return Boolean(cinema && barrierOpen && !listenerBlocked);
}

export function syncEmail() {
  return email;
}

function setStatus(next, token = session) {
  if (!isCurrentSession(token) || status === next) return;
  status = next;
  window.dispatchEvent(new CustomEvent("sb:sync", { detail: { status: next, email } }));
}

function asRemoteState(doc) {
  const copy = { ...doc };
  if (!copy.deleted) delete copy.deleted;
  return copy;
}

function activeMarkerIds() {
  const active = new Set();
  for (const [id, marker] of deletionMarkers) {
    if (isMarkerActive(marker)) active.add(id);
  }
  return active;
}

function reconcileMarkers(list, options) {
  const result = applyDeletionMarkers(list, options);
  deletionMarkers = new Map(result.markers);
  return result;
}

function reconcileAckMarker(id, marker) {
  if (!marker) {
    return { stale: isMarkerActive(deletionMarkers.get(id)), marker: deletionMarkers.get(id) ?? null };
  }
  const result = reconcileMarkers([marker], { authoritative: false });
  return { stale: result.stale.has(id), marker: deletionMarkers.get(id) ?? null };
}

function sameIntent(a, b) {
  if (!a || !b) return !a && !b;
  if (a.restoreId || b.restoreId) return Boolean(a.restoreId && a.restoreId === b.restoreId);
  return a.at === b.at && (a.revision ?? null) === (b.revision ?? null) && (a.opId ?? null) === (b.opId ?? null);
}

function nodesEquivalent(a, b) {
  const content = ({ id, createdAt, updatedAt, deleted, fm, fr, rev, ...fields }) => canonicalJSON(fields);
  return !!a && !!b && content(a) === content(b);
}

// Merge only a restoration against the live document read in the transaction.
// Stamped values and stamped clears win over unversioned data. Never resolve
// two incompatible legacy versions by argument order.
function mergeMixedRestoration(local, server) {
  const [stamped, legacy] = hasFieldStamps(local) ? [local, server] : [server, local];
  const out = { ...stamped, meta: { ...stamped.meta } };
  const add = (target, fields, prefix) => {
    for (const [key, value] of Object.entries(fields ?? {})) {
      if (!prefix && ["id", "meta", "deleted", "fm", "fr", "updatedAt", "rev"].includes(key)) continue;
      if (!Object.hasOwn(target, key) && !Object.hasOwn(stamped.fm, prefix + key)) {
        target[key] = value;
      }
    }
  };
  add(out, legacy, "");
  add(out.meta, legacy.meta, "meta.");
  return stampFields(stamped, { ...out, rev: Math.max(stamped.rev || 0, legacy.rev || 0) }, stamped.updatedAt);
}

function settle(id, intent, remote) {
  const local = get(id);
  if (!sameIntent(restorationAuthRecord(id), intent) || verifying.has(id)) return true;
  if (!local) return clearRestoration(id, intent.restoreId);
  if (!nodesEquivalent(local, remote)) {
    return !!markRestorationConflict(id, null, intent.restoreId);
  }
  if (storageStatus() === "error" || !remember(id, local)) return false;
  return clearRestoration(id, intent.restoreId);
}

// Both firstMerge and normal flush use the same compare-and-set. A stale
// acknowledgment cannot consume a second undo or replace an intervening edit.
function acceptWrite(expected, result, intent) {
  const id = expected.id;
  const committed = asRemoteState({ ...result.node, id });
  remoteState.set(id, committed);
  if (!sameIntent(restorationAuthRecord(id), intent) || verifying.has(id)) return true;
  const current = get(id) === expected;
  if (intent && current) {
    if (!adoptRestoration(expected, committed) || !settle(id, intent, committed)) return false;
  } else {
    applyRemote([committed]);
    if (!intent && receipts.has(id) && nodesEquivalent(get(id), committed) && !remember(id, get(id))) return false;
  }
  // A merge can adopt a different server revision. Only acknowledge the
  // originally observed record after successful reconciliation and settlement.
  if (current && !verifying.has(id) && !restorationAuthRecord(id) && nodesEquivalent(get(id), committed)) {
    markSynced(id, committed.rev ?? null);
  }
  return true;
}

function markerForConflict(decision, marker) {
  return decision.stale ? (decision.marker ?? marker) : marker;
}

function hasLocalWork() {
  if (flushableDeletes().length > 0) return true;
  if (verifying.size > 0) return true;
  if (restorationIntents().size > 0) return true;
  return planLocalWrites(all().filter(eligible), remoteState, {
    blocked: activeMarkerIds(),
    restorations: restorationIntents(),
  }).length > 0;
}

function updateStatus(localPending = false, token = session) {
  if (!isCurrentSession(token)) return;
  if (navigator.onLine === false) return setStatus("offline", token);
  if (!barrierOpen) return setStatus(barrierTimedOut || listenerBlocked ? "error" : "connecting", token);
  try { if (settlement.suspended(uid)) return setStatus("error", token); } catch { return setStatus("error", token); }
  if (receiptFailure || storageStatus() === "error") return setStatus("error", token);
  const pending = activeFlush || snapshotPending || localPending || cinema?.dirty;
  if (pending) return setStatus("syncing", token);
  // Retained ambiguous deletion intents, unresolved restoration conflicts,
  // or storage persistence failures must never report synchronized.
  const attention = ambiguousDeletes().length > 0 || hasRestorationConflicts() || cinema?.attention;
  setStatus(attention ? "error" : "synced", token);
}

function openBarrierIfReady(token = session) {
  if (!isCurrentSession(token) || !uid || barrierOpen || !nodesReady || !deletionsReady) return;
  if (cinema && !cinema.streams.every(cinema.ready)) return;
  checkMissing();
  if (!completeConnectionRetry(uid)) return pauseSyncConnection(uid, "reconnect-paused");
  barrierOpen = true;
  barrierTimedOut = false;
  if (barrierTimer) {
    barrierClearTimeout(barrierTimer);
    barrierTimer = 0;
  }
  // Both authoritative listeners have delivered and reconciled. A first merge
  // that could not reach the server offline can now safely record ownership.
  if (readOwner() !== uid) writeOwner(uid);
  updateStatus(hasLocalWork(), token);
  scheduleFlush(token);
}

export async function startSync(user, grant) {
  if (!configured || !db || !user || !hasLocalOwner(user.uid) || !hasSyncPolicy(grant,user.uid)) return;
  if (restoreSyncConnectionPause(user)) return;
  if (!compatible(all())) return;
  if (uid === user.uid && ownerLease?.()) return;
  // Keep failures in the same writer's budget across policy changes. A
  // deliberate policy change after all streams were authoritative is not a
  // failed reconnect, and still does not reset previous failures.
  if (reconnectBudget?.owner === user.uid && reconnectBudget.current()) {
    const wasReady = reconnectBudget.readySince !== null;
    resetBudgetIfStable(reconnectBudget);
    if (!wasReady) {
      if (reconnectBudget.reconnects >= MAX_RECONNECTS)
        return pauseSyncConnection(user.uid, "reconnect-paused");
      reconnectBudget.reconnects++;
    }
  } else {
    reconnectBudget = {owner: user.uid, current: captureLocalOwner(user.uid),
      reconnects: 0, readySince: null};
  }
  stopSync();
  const token = beginSession();
  reconcileMarkers([], { authoritative: true });
  uid = user.uid;
  const owns = captureLocalOwner(uid);
  ownerLease = () => owns() && hasSyncPolicy(grant,uid);
  let cinemaRestart=false;
  try {
    cinemaRestart=grant.cinema && settlement.hasCinemaFlight(uid);
    if (!cinemaRestart && (settlement.suspended(uid) || settlement.hasCinemaEvidence(uid))) {
      if (retryOwns(uid)) pauseSyncConnection(uid, "reconnect-paused");
      else setStatus("error", token);
      return;
    }
    if (!cinemaRestart && settlement.hasEvidence(uid)) {
      const authority = settlement.pause(uid, "startup-reconciliation");
      const result = await settlement.reconcile(uid, id => readPair(user.uid, id), authority);
      if (!isCurrentSession(token) || !result.settled || !result.released || result.remaining.length) {
        if (isCurrentSession(token)) setStatus("error", token);
        return;
      }
    }
  } catch { setStatus("error", token); return; }
  if (!isCurrentSession(token)) return;
  try {
    receipts = new Map(JSON.parse(localStorage.getItem(receiptKey(uid)) ?? "[]"));
  } catch {
    receiptFailure = true;
    setStatus("error", token);
    return;
  }
  email = String(user.email ?? "");
  setStatus("connecting", token);
  // Do not race a second firstMerge against an outstanding transaction.
  barrierTimer = barrierSetTimeout(() => {
    if (!isCurrentSession(token)) return;
    barrierTimedOut = true;
    updateStatus(false, token);
  }, BARRIER_TIMEOUT_MS);
  try {
    if (!cinemaRestart && readOwner() !== uid) await firstMerge(uid, token);
  } catch (error) {
    if (!isCurrentSession(token)) return;
    if (isFirestoreQuotaError(error)) return pauseSyncConnection(uid, "quota-paused");
    // Fresh listeners will establish authority; pending work remains local.
  } finally {
    if (isCurrentSession(token)) {
      barrierClearTimeout(barrierTimer);
      barrierTimer = 0;
      barrierTimedOut = false;
    }
  }
  if (!isCurrentSession(token) || !uid) return;
  const owner = uid;
  if (grant.cinema) {
    const {cinemaTransport}=await import("./cinema/sync-transport.js");
    if (!isCurrentSession(token)) return;
    cinema=cinemaTransport(owner,settlement,()=>isCurrentSession(token) && uid===owner,()=>{
      updateStatus(true,token);
      scheduleFlush(token);
    });
  }
  const controller = createListenerRecovery({
    kinds:["nodes","deletions",...(cinema?.streams ?? [])],
    isCurrent: () => isCurrentSession(token) && uid === owner,
    online: () => navigator.onLine !== false,
    budget: reconnectBudget,
    timeoutMs: BARRIER_TIMEOUT_MS,
    setTimer: barrierSetTimeout, clearTimer: barrierClearTimeout,
    listen(kind, next, fail) {
      if (cinema?.streams.includes(kind)) {
        return onSnapshot(cinema.ref(kind),{includeMetadataChanges:true},snapshot=>{
          if (!snapshot.metadata.hasPendingWrites) next(snapshot);
        },fail);
      }
      const ref = kind === "nodes" ? nodesCollection(owner) : deletionsCollection(owner);
      return onSnapshot(ref, {includeMetadataChanges: true}, snapshot => {
        // A speculative SDK view cannot establish or retain authority.
        if (snapshot.metadata?.hasPendingWrites)
          next({metadata: {fromCache: true}});
        else next(snapshot);
      }, fail);
    },
    ready: kind => kind === "nodes" ? nodesReady : kind === "deletions" ? deletionsReady : cinema.ready(kind),
    receive(kind, snapshot) {
      if (cinema?.streams.includes(kind)) {
        cinema.receive(kind,snapshot);
        openBarrierIfReady(token);
        return;
      }
      cinema?.retryParents();
      if (kind === "nodes") onRemote(snapshot, token);
      else onDeletionSnapshot(snapshot, token);
    },
    invalidate(phase, error) {
      if (phase === "quota-paused" || phase === "reconnect-paused" ||
          (phase === "blocked" && retryOwns(owner))) {
        pauseSyncConnection(owner, phase === "quota-paused" ? phase : "reconnect-paused");
        return;
      }
      cinema?.invalidate();
      if (error?.code === "deadline-exceeded") barrierTimedOut = true;
      for (const [id, node] of remoteState) reconnectView.set(id, node);
      remoteState = new Map();
      barrierOpen = nodesReady = deletionsReady = snapshotPending = false;
      listenerBlocked = phase === "blocked";
      clearTimeout(timer);
      timer = 0;
      updateStatus(false, token);
    }
  });
  recovery = controller;
  const stop = subscribe(() => {
    if (!isCurrentSession(token) || applying) return;
    markQueued(queuedCandidateIds());
    updateStatus(true, token);
    scheduleFlush(token);
  });
  unsubscribeStore = typeof stop === "function" ? stop : null;
  const online = () => controller.online();
  const offline = () => controller.offline();
  sessionListeners = { online, offline };
  window.addEventListener("online", online);
  window.addEventListener("offline", offline);
  controller.start();
}

// Call after correcting a terminal listener error. Pending work is retained.
export function retrySyncConnection() {
  if (recovery?.phase !== "blocked" || navigator.onLine === false) return;
  listenerBlocked = false;
  recovery.retry();
  updateStatus(false);
}

export function stopSync() {
  // Invalidate every operation from the previous session before cleaning up.
  session += 1;
  if (sessionListeners) {
    window.removeEventListener("online", sessionListeners.online);
    window.removeEventListener("offline", sessionListeners.offline);
    sessionListeners = null;
  }
  recovery?.stop();
  recovery = null;
  cinema?.stop();
  cinema = null;
  reconnectView.clear();
  listenerBlocked = false;
  if (unsubscribeStore) {
    unsubscribeStore();
    unsubscribeStore = null;
  }
  clearTimeout(timer);
  timer = 0;
  if (barrierTimer) barrierClearTimeout(barrierTimer);
  barrierTimer = 0;
  uid = null;
  ownerLease = null;
  email = "";
  remoteState = new Map();
  deletionMarkers = new Map();
  nodesReady = false;
  deletionsReady = false;
  barrierOpen = false;
  barrierTimedOut = false;
  activeFlush = null;
  snapshotPending = false;
  awaitingRemoval.clear();
  verifying.clear();
  receipts.clear();
  receiptFailure = false;
  setStatus("idle");
}

function onRemote(snapshot, token = session) {
  if (!isCurrentSession(token) || applying) return;
  const fromCache = snapshot.metadata?.fromCache === true;
  // A cached snapshot is not authoritative: it neither reconciles nor opens
  // the upload barrier. The server snapshot that follows will do both.
  if (fromCache) {
    updateStatus(hasLocalWork(), token);
    return;
  }
  applying = true;
  try {
    // One id -> node map over the snapshot and one batched applyRemote: calling
    // per document paid a full reindex + persist + emit for every change.
    const local = nodeMap();
    const batch = [];
    const handleRemoved = (id, removedEvent) => {
      const previous = remoteState.get(id);
      remoteState.delete(id);
      // Consume our own removal once. A confirmed rewrite also ends protection,
      // even if no removal event was delivered (e.g. an already absent ID).
      const ownDelete = awaitingRemoval.delete(id);
      if (removedEvent && local.has(id) && !isPendingDelete(id)) {
        if (restorationIntent(id)
            || receipts.has(id) || deletionMarkers.get(id)?.state === "superseded") {
          // An equivalent reimport can legitimately change the field stamps.
          // Never refresh the receipt from an unconfirmed local edit.
          if (nodesEquivalent(previous, local.get(id))) remember(id, local.get(id));
          else if (!receipts.has(id) && previous) remember(id, previous);
          verifying.set(id, {});
          return;
        }
        if (ownDelete) return;
      }
      batch.push({ id, deleted: true });
    };
    const handleLive = (id, data, pendingWrites = false) => {
      // A confirmed live document starts a new lifetime for this ID. Its next
      // removal is legitimate, even if the previous delete never emitted one.
      if (!pendingWrites && !isPendingDelete(id)) awaitingRemoval.delete(id);
      if (!pendingWrites) verifying.delete(id);
      remoteState.set(id, asRemoteState({ ...data, id }));
      const incoming = { ...data, id };
      if (shouldApplyRemote(incoming, local.get(id))) batch.push(incoming);
    };

    const changes = typeof snapshot.docChanges === "function" ? snapshot.docChanges() : [];
    const incoming = !nodesReady && Array.isArray(snapshot.docs) ? snapshot.docs
      : changes.filter(change => change.type !== "removed").map(change => change.doc);
    if (!compatible(incoming.map(doc => ({ ...doc.data(), id: doc.id })))) return;
    if (!nodesReady && Array.isArray(snapshot.docs)) {
      // A reconnect's initial snapshot need not contain removal deltas for
      // documents deleted while disconnected. Verify against the previous view.
      const present = new Set(snapshot.docs.filter(doc => !doc.data()?.deleted).map(doc => doc.id));
      for (const [id, previous] of reconnectView) {
        if (present.has(id) || !get(id) || isPendingDelete(id)) continue;
        if (!receipts.has(id) && !remember(id, previous)) throw Error("Receipt not durable");
        verifying.set(id, {});
      }
      reconnectView.clear();
      // First authoritative snapshot: reconcile the full server document set,
      // not only delta events that may have been calculated against cache.
      for (const entry of snapshot.docs) {
        const id = entry.id;
        const data = entry.data() || {};
        if (data.deleted) {
          handleRemoved(id, false);
          continue;
        }
        handleLive(id, data, Boolean(entry.metadata?.hasPendingWrites));
      }
      for (const change of changes) {
        if (change.type !== "removed") continue;
        const id = change.doc.id;
        handleRemoved(id, true);
      }
    } else {
      for (const change of changes) {
        const id = change.doc.id;
        const data = change.doc.data() || {};
        if (change.type === "removed" || data.deleted) {
          handleRemoved(id, change.type === "removed");
          continue;
        }
        handleLive(id, data, Boolean(change.doc.metadata?.hasPendingWrites));
      }
    }
    if (batch.length) applyRemote(batch);
  } finally {
    applying = false;
  }

  nodesReady = true;
  openBarrierIfReady(token);
  snapshotPending = Boolean(snapshot.metadata?.hasPendingWrites);
  updateStatus(hasLocalWork(), token);
  scheduleFlush(token);
}

function onDeletionSnapshot(snapshot, token = session) {
  if (!isCurrentSession(token) || applying) return;
  if (snapshot.metadata?.fromCache === true) return;
  applying = true;
  try {
    let list = [];
    if (Array.isArray(snapshot.docs)) {
      list = snapshot.docs.map((entry) => ({ ...(entry.data() || {}), id: entry.id }));
    } else if (typeof snapshot.docChanges === "function") {
      const map = new Map(deletionMarkers);
      for (const change of snapshot.docChanges()) {
        const id = change.doc.id;
        const data = change.doc.data() || {};
        if (change.type === "removed") map.delete(id);
        else map.set(id, { ...data, id });
      }
      list = [...map.values()];
    }
    // Only a settled, full collection listener can establish local coverage.
    // Startup resets, deltas and individual transaction reads cannot.
    const owner = uid;
    const recoveryView = {uid:owner, snapshot, current:() =>
      isCurrentSession(token) && uid === owner && barrierOpen && deletionsReady};
    reconcileMarkers(list, { authoritative: true, preserveLocal: true, recoveryView });
    // A live node document may have arrived while this marker was still active.
    // Once the marker is gone or superseded, re-apply the held server copy so
    // the final state does not depend on listener callback order.
    const replays = [];
    for (const [id, doc] of remoteState) {
      if (doc?.deleted) continue;
      if (isMarkerActive(deletionMarkers.get(id))) continue;
      if (shouldApplyRemote(doc, get(id))) replays.push(doc);
    }
    if (replays.length) applyRemote(replays);
  } finally {
    applying = false;
  }
  deletionsReady = true;
  openBarrierIfReady(token);
  updateStatus(hasLocalWork(), token);
  scheduleFlush(token);
}

function scheduleFlush(token = session) {
  if (!isCurrentSession(token) || !uid || applying) return;
  clearTimeout(timer);
  timer = setTimeout(() => {
    if (!isCurrentSession(token)) return;
    return flush(token);
  }, 400);
}

function clearSettledRestorations() {
  for (const id of restorationIntents().keys()) {
    const auth = restorationAuthRecord(id);
    const local = get(id);
    if (!local) {
      if (!clearRestoration(id, auth.restoreId)) return false;
      continue;
    }
    if (verifying.has(id) || isMarkerActive(deletionMarkers.get(id))) continue;
    const remote = remoteState.get(id);
    if (!remote || remote.deleted || planLocalWrites([local], remoteState).length) continue;
    if (shouldApplyRemote(remote, local)) applyRemote([remote]);
    // Equal content can still carry newer cloud clocks. Adopt only the
    // server snapshot we compared, keeping its field clear history.
    if (get(id) === local && !hasFieldStamps(local) && hasFieldStamps(remote)
        && nodesEquivalent(local, remote) && !adoptRestoration(local, remote)) return false;
    if (!settle(id, auth, remote)) return false;
  }
  return true;
}

// Read the node and marker in one read-only transaction. Each listener
// removal replaces the ticket; a later live snapshot invalidates it. Never
// publish a delayed negative read over a new marker, edit or restore.
async function verifyPendingRemovals(owner, token, valid = () => isCurrentSession(token)) {
  for (const [id, ticket] of [...verifying]) {
    if (!isCurrentSession(token)) return false;
    const before = get(id);
    const known = deletionMarkers.get(id);
    const auth = restorationAuthRecord(id);
    const result = await runTransaction(db, async tx => {
      if (!valid()) return null;
      const marker = await tx.get(deletionDocument(owner, id));
      if (!valid()) return null;
      const node = await tx.get(nodeDocument(owner, id));
      if (!valid()) return null;
      return { marker: marker.exists() ? marker.data() : null, live: node.exists() ? node.data() : null };
    });
    if (!valid() || !result) return false;
    if (verifying.get(id) !== ticket) continue;
    if (get(id) !== before || !sameIntent(auth, restorationAuthRecord(id))
        || compareMarkers(known, deletionMarkers.get(id)) !== 0) continue;
    const { marker, live } = result;
    if (live && !compatible([{ ...live, id }])) return false;
    if (compareMarkers(known, marker && { ...marker, id }) > 0) return false;
    if (marker) reconcileMarkers([{ ...marker, id }], { authoritative: false });
    if (!before || isPendingDelete(id) || isMarkerActive(marker)) {
      remoteState.delete(id);
    } else if (live && !live.deleted) {
      const remote = asRemoteState({ ...live, id });
      remoteState.set(id, remote);
      applyRemote([remote]);
    } else {
      remoteState.delete(id);
      // A known independent change after the acknowledged snapshot is
      // preserved for explicit resolution, never silently uploaded or lost.
      const changed = receipts.has(id) && receipts.get(id) !== recordVersion(before);
      if (changed || (auth && !receipts.has(id))) {
        if (!markRestorationConflict(id, null, auth?.restoreId)) return false;
      } else {
        if (auth && !clearRestoration(id, auth.restoreId)) return false;
        applyRemote([{ id, deleted: true }]);
        if (storageStatus() === "error" || !remember(id, null)) return false;
      }
    }
    if (verifying.get(id) === ticket) verifying.delete(id);
  }
  return true;
}

async function safeWriteNode(owner, node, intent, token = session, valid = () => isCurrentSession(token)) {
  const id = node.id;
  const at = new Date().toISOString();
  return tracked(owner, intent ? "restore" : "upsert", id, intent?.restoreId ?? null, async (transaction, arm) => {
    const markerRef = deletionDocument(owner, id);
    const nodeRef = nodeDocument(owner, id);
    if (!valid()) return { obsolete: true };
    const markerSnap = await transaction.get(markerRef);
    if (!valid()) return { written: false, blocked: false, obsolete: true };
    const nodeSnap = await transaction.get(nodeRef);
    if (!valid()) return { written: false, blocked: false, obsolete: true };
    const markerExists = typeof markerSnap?.exists === "function" ? markerSnap.exists() : Boolean(markerSnap?.exists);
    const nodeExists = typeof nodeSnap?.exists === "function" ? nodeSnap.exists() : Boolean(nodeSnap?.exists);
    const marker = markerExists ? markerSnap.data() : null;
    const serverNode = nodeExists ? { ...(nodeSnap.data() || {}), id } : null;
    if (!compatible(serverNode ? [node, serverNode] : [node])) return { obsolete: true };
    if (isMarkerActive(marker)) {
      if (!intent) return { written: false, blocked: true, marker };
      if (!restorationAuthorized(intent, marker)) {
        return { written: false, blocked: true, conflict: true, marker };
      }
    }
    // Absence may have overtaken the listener or a transaction retry.
    // A receipt records a prior live version, never permission to recreate it.
    if (!isMarkerActive(marker) && (!serverNode || serverNode.deleted)
        && (receipts.has(id) || intent?.cancelled || intent?.revision)) {
      return { blocked: true, conflict: true, marker };
    }
    let nextMarker = marker;
    if (isMarkerActive(marker)) {
      nextMarker = nextRestorationMarker(id, marker, at);
      if (!nextMarker) return { blocked: true, conflict: true, marker };
    }
    // Merge against the document read inside this transaction so concurrent
    // edits to different fields on other devices are preserved.
    let merged;
    if (serverNode && !serverNode.deleted) {
      const equalMs = Date.parse(node.updatedAt || 0) === Date.parse(serverNode.updatedAt || 0);
      if (intent && equalMs && !hasFieldStamps(node) && !hasFieldStamps(serverNode)
          && !nodesEquivalent(node, serverNode)) {
        return { blocked: true, conflict: true, marker };
      }
      if (intent && equalMs && hasFieldStamps(node) !== hasFieldStamps(serverNode)) {
        merged = mergeMixedRestoration(node, serverNode);
      } else {
        merged = mergeNodes(node, serverNode);
      }
    } else {
      merged = { ...node };
    }
    const committed = { ...merged, id, deleted: false };
    if (!committed.rev) committed.rev = 1;
    await arm(nodeExists ? nodeSnap.data() : null, marker, committed, nextMarker);
    if (!valid()) return { obsolete: true };
    if (nextMarker !== marker) transaction.set(markerRef, nextMarker);
    transaction.set(nodeRef, committed);
    return { written: true, blocked: false, marker: nextMarker, node: committed };
  });
}

// Records not yet acknowledged: locally saved nodes plus every pending
// durable deletion. Sync marks them queued and uploads each exactly once per
// acknowledged revision.
function queuedCandidateIds() {
  const ids = new Set(pendingSyncIds());
  for (const node of all()) ids.add(node.id);
  for (const id of flushableDeletes()) ids.add(id);
  return [...ids];
}

async function flush(sessionToken = session) {
  const valid = recovery?.capture();
  if (!valid?.()) {
    if (isCurrentSession(sessionToken)) updateStatus(false, sessionToken);
    return;
  }
  const ownerToken = {};
  try {
    await flushReady(sessionToken, valid, ownerToken);
  } finally {
    // Never release another session's flush. An interrupted request may
    // already have committed; the next fresh snapshot/transaction reconciles it.
    if (isCurrentSession(sessionToken) && activeFlush === ownerToken) {
      activeFlush = null;
      if (barrierOpen) scheduleFlush(sessionToken);
    }
  }
}

async function flushReady(sessionToken, valid, ownerToken) {
  if (!isCurrentSession(sessionToken) || !uid || applying || !configured || activeFlush) return;
  if (!compatible([])) return;
  // No upload may start until both authoritative listeners have reconciled.
  if (!barrierOpen) {
    updateStatus(false, sessionToken);
    return;
  }
  const owner = uid;
  // Startup and reconnection must reacquire all four authoritative streams
  // before inspecting a Cinema flight. Never send it to node reconciliation.
  if (cinema && settlement.hasCinemaFlight(owner)) {
    activeFlush=ownerToken;
    const current=()=>isCurrentSession(sessionToken) && activeFlush===ownerToken && valid() && barrierOpen;
    try {
      const settled=await cinema.resume(current);
      if (!current()) return;
      activeFlush=null;
      if (!settled) return setStatus("error",sessionToken);
    } catch (error) {
      if (!current()) return;
      activeFlush=null;
      recovery?.interrupt(error);
      return;
    }
  }
  if (settlement.suspended(owner) || settlement.hasCinemaEvidence(owner)) return setStatus("error",sessionToken);
  if (verifying.size) {
    const token = ownerToken;
    activeFlush = token;
    setStatus("syncing", sessionToken);
    try {
      const ok = await verifyPendingRemovals(owner, sessionToken, valid);
      if (!isCurrentSession(sessionToken) || activeFlush !== token || !valid()) return;
      if (!ok) {
        activeFlush = null;
        setStatus("error", sessionToken);
        return;
      }
    } catch (error) {
      if (!isCurrentSession(sessionToken) || activeFlush !== token || !valid()) return;
      activeFlush = null;
      recovery?.interrupt(error);
      return;
    }
    activeFlush = null;
  }
  const deletes = flushableDeletes();
  const restorations = restorationIntents();
  const active = activeMarkerIds();
  const writes = planLocalWrites(all().filter(eligible), remoteState, {
    blocked: active,
    restorations,
  }).filter((node) => !deletes.includes(node.id));

  if (!deletes.length && !writes.length) {
    if (!clearSettledRestorations()) return setStatus("error", sessionToken);
    if (cinema?.dirty && !verifying.size) {
      activeFlush=ownerToken;
      setStatus("syncing",sessionToken);
      try {
        await cinema.flush(()=>activeFlush===ownerToken && valid() && barrierOpen);
      } catch (error) {
        if (!isCurrentSession(sessionToken) || !valid()) return;
        activeFlush=null;
        recovery?.interrupt(error);
        return;
      }
      if (!isCurrentSession(sessionToken) || !valid()) return;
      activeFlush=null;
      if (cinema.dirty || hasLocalWork()) scheduleFlush(sessionToken);
    }
    updateStatus(hasLocalWork(), sessionToken);
    if (verifying.size) scheduleFlush(sessionToken);
    return;
  }

  const token = ownerToken;
  activeFlush = token;
  setStatus("syncing", sessionToken);
  const current = () => isCurrentSession(sessionToken) && activeFlush === token && valid();
  try {
    for (const id of deletes) {
      if (!current()) return;
      // Earlier requests may have yielded while a backup cancelled this delete.
      if (!isPendingDelete(id)) continue;
      if (!flushableDeletes().includes(id)) continue;
      // Metadata must be durable before any server operation is dispatched.
      const op = ensureDeletionOperation(id);
      if (!op) {
        activeFlush = null;
        setStatus("error", sessionToken);
        console.warn("[sync] deletion metadata not durable; upload paused");
        return;
      }
      // Persist the last observed server version before yielding. A crash
      // can otherwise lose the distinction between a cancelled delete
      // and a never-uploaded record while its undo is being written.
      const seen = remoteState.get(id);
      if (seen && !seen.deleted && !remember(id, seen)) {
        activeFlush = null;
        setStatus("error", sessionToken);
        return;
      }
      awaitingRemoval.add(id);
      const at = op.at || new Date().toISOString();
      let result;
      try {
        result = await tracked(owner, "delete", id, op.opId, async (transaction, arm) => {
          if (!current()) return null;
          const markerRef = deletionDocument(owner, id);
          const nodeRef = nodeDocument(owner, id);
          const snap = await transaction.get(markerRef);
          // An already dispatched transaction cannot be recalled, but an
          // obsolete session must not add new writes once it resumes.
          if (!current()) return null;
          const latest = deletionOperation(id);
          if (!latest || latest.opId !== op.opId) return { obsolete: true };
          const exists = typeof snap?.exists === "function" ? snap.exists() : Boolean(snap?.exists);
          // Only the authoritative marker read in this transaction decides
          // whether this operation already happened. In-memory state and
          // timestamps are never authoritative here.
          const previous = exists ? snap.data() : null;
          const decision = deletionOperationDecision(previous, latest);
          if (decision.action === "ambiguous") {
            return { outcome: decision.outcome, marker: previous, node: null, opId: op.opId };
          }
          if (decision.action === "settle") {
            let node = null;
            if (decision.outcome === "applied-superseded") {
              const nodeSnap = await transaction.get(nodeRef);
              if (!current()) return null;
              const nodeExists = typeof nodeSnap?.exists === "function" ? nodeSnap.exists() : Boolean(nodeSnap?.exists);
              if (nodeExists) {
                const data = nodeSnap.data();
                if (data && typeof data === "object") node = { ...data, id };
                if (node && !compatible([node])) return null;
              }
            }
            return { outcome: decision.outcome, marker: previous, node, opId: op.opId };
          }
          // A queued legacy delete can race an upgrade of the same ID.
          // Check the node in the transaction, including on SDK retries.
          const target = await transaction.get(nodeRef);
          if (!current()) return null;
          if (deletionOperation(id)?.opId !== op.opId) return { obsolete: true };
          if ((typeof target.exists === "function" ? target.exists() : target.exists)
              && !compatible([{ ...target.data(), id }])) return null;
          const next = nextDeletionMarker(id, previous, at, op.opId);
          await arm((typeof target.exists === "function" ? target.exists() : target.exists)
            ? target.data() : null, previous, null, next);
          if (!current()) return null;
          transaction.delete(nodeRef);
          transaction.set(markerRef, next);
          return { outcome: "applied", marker: next, node: null, opId: op.opId };
        });
      } catch (error) {
        if (current()) awaitingRemoval.delete(id);
        throw error;
      }
      if (!current()) {
        awaitingRemoval.delete(id);
        return;
      }
      if (!result) {
        awaitingRemoval.delete(id);
        return;
      }
      if (result.obsolete) {
        awaitingRemoval.delete(id);
        const auth = restorationAuthRecord(id);
        if (auth && auth.opId === op.opId) {
          if (!markRestorationOpCancelled(id, op.opId, auth.restoreId)) {
            activeFlush = null;
            setStatus("error", sessionToken);
            return;
          }
        }
        continue;
      }
      if (result.outcome === "ambiguous-legacy" || result.outcome === "ambiguous-history") {
        if (isPendingDelete(id) && deletionOperation(id)?.opId === op.opId) {
          markDeletionAmbiguous(id, op.opId);
        }
        awaitingRemoval.delete(id);
        continue;
      }
      // Never synthesize restoration authority from an acknowledgement.
      // Only an explicit, durable intent can supersede the acknowledged op.
      const acked = reconcileAckMarker(id, result.marker);
      const settled = acked.stale ? (deletionMarkers.get(id) ?? result.marker) : result.marker;
      const active = isMarkerActive(settled);
      const auth = restorationAuthRecord(id);
      if (auth && !auth.revision && auth.opId === op.opId && active && activeDeletionOpId(settled) === op.opId) {
        bindRestorationRevision(id, op.opId, activeDeletionRevision(settled), auth.restoreId);
      }
      const stillOwn = isPendingDelete(id) && deletionOperation(id)?.opId === op.opId;
      if (stillOwn && !dropTombstone(id, op.opId)) {
        activeFlush = null;
        awaitingRemoval.delete(id);
        setStatus("error", sessionToken);
        console.warn("[sync] deletion retirement not durable; upload paused");
        return;
      }
      // Only the identity-checked retirement above can settle a delete.
      // A late delete response must never acknowledge a live record.
      if (active) {
        if (!get(id) && receipts.has(id)) remember(id, null);
        remoteState.delete(id);
      } else if (stillOwn) {
        let incoming = result.node && typeof result.node === "object" ? result.node : null;
        const held = remoteState.get(id);
        if (held && !held.deleted) {
          if (!incoming || Date.parse(held.updatedAt ?? 0) >= Date.parse(incoming.updatedAt ?? 0)) incoming = held;
        }
        if (incoming) {
          remoteState.set(id, asRemoteState(incoming));
          applyRemote([incoming]);
        }
      }
      awaitingRemoval.delete(id);
    }
    for (const node of writes) {
      if (!current()) return;
      if (get(node.id) !== node || !eligible(node)) continue;
      const intent = restorationAuthRecord(node.id);
      const result = await safeWriteNode(owner, node, intent, sessionToken, current);
      if (!current() || result?.obsolete) return;
      if (result?.blocked) {
        const decision = reconcileAckMarker(node.id, result.marker);
        remoteState.delete(node.id);
        if (result.conflict && sameIntent(restorationAuthRecord(node.id), intent)) {
          markRestorationConflict(node.id, markerForConflict(decision, result.marker), intent?.restoreId);
        }
        continue;
      }
      awaitingRemoval.delete(node.id);
      const decision = reconcileAckMarker(node.id, result?.marker);
      if (decision.stale) continue;
      if (!acceptWrite(node, result, intent)) {
        activeFlush = null;
        setStatus("error", sessionToken);
        return;
      }
    }
  } catch (error) {
    if (!current()) return;
    activeFlush = null;
    // Reacquire both streams before retrying any uncertain transaction.
    // The durable operation identity remains the authority on the next pass.
    recovery?.interrupt(error);
    return;
  }
  if (!current()) return;
  activeFlush = null;
  if (!clearSettledRestorations()) return setStatus("error", sessionToken);
  const remaining = hasLocalWork();
  updateStatus(remaining, sessionToken);
  // A timer may have fired while the previous request was still in flight.
  if (remaining || cinema?.dirty) scheduleFlush(sessionToken);
}

// The first sign-in on a device joins the two halves: notes made offline here,
// and notes made on the other device. Nothing is thrown away.
async function firstMerge(owner, token = session) {
  const [snapshot, markerSnapshot] = await Promise.all([
    getDocsFromServer(nodesCollection(owner)),
    getDocsFromServer(deletionsCollection(owner)),
  ]);
  // Reads already sent cannot be recalled; their results belong to the old
  // session and must be discarded if synchronization stopped or restarted.
  if (!isCurrentSession(token)) return;
  const remoteDocsAll = snapshot.docs.map((entry) => ({
    ...(entry.data() || {}),
    id: entry.id,
  }));
  if (!compatible(remoteDocsAll)) return;
  const markers = markerSnapshot.docs.map((entry) => ({
    ...(entry.data() || {}),
    id: entry.id,
  }));
  applying = true;
  try {
    reconcileMarkers(markers, { authoritative: true });
  } finally {
    applying = false;
  }
  const remoteDocs = remoteDocsAll.filter((doc) =>
    !(isMarkerActive(deletionMarkers.get(doc.id)) && !restorationIntent(doc.id)),
  );
  const planned = nodeMap();
  const { upserts, incoming } = planMerge(all().filter(eligible), remoteDocs);

  remoteState = new Map(remoteDocsAll.map((doc) => [doc.id, asRemoteState(doc)]));
  checkMissing();
  for (const node of upserts) {
    if (!isCurrentSession(token)) return;
    const expected = planned.get(node.id);
    if (!expected || get(node.id) !== expected || !eligible(node)) continue;
    if (isMarkerActive(deletionMarkers.get(node.id)) && !restorationIntent(node.id)) continue;
    const intent = restorationAuthRecord(node.id);
    const result = await safeWriteNode(owner, node, intent, token);
    if (!isCurrentSession(token) || result?.obsolete) return;
    if (result?.blocked) {
      applying = true;
      try {
        const decision = reconcileAckMarker(node.id, result.marker);
        remoteState.delete(node.id);
        if (result.conflict && sameIntent(restorationAuthRecord(node.id), intent)) {
          markRestorationConflict(node.id, markerForConflict(decision, result.marker), intent?.restoreId);
        }
      } finally {
        applying = false;
      }
      continue;
    }
    let decision = { stale: false };
    applying = true;
    try {
      decision = reconcileAckMarker(node.id, result?.marker);
      if (!decision.stale && !acceptWrite(expected, result, intent)) return;
    } finally {
      applying = false;
    }
  }

  if (!isCurrentSession(token)) return;
  if (incoming.length) {
    applying = true;
    try {
      applyRemote(incoming.filter(doc => !restorationConflict(doc.id) && get(doc.id) === (planned.get(doc.id) ?? null)));
    } finally {
      applying = false;
    }
  }
  if (!isCurrentSession(token)) return;
  writeOwner(owner);
}

// Preview-only inspection. A matching durable suspension blocks dispatch, and
// evidence or another suspension prevents a settled preview.
export function inspectPreviewSettlement(user, authority) {
  const owner = user?.uid;
  if (!hasLocalOwner(owner) || !settlement.ownsSuspension(owner, authority))
    throw Error("Preview suspension authority lost");
  const suspensions = settlement.suspensions(owner);
  const unresolvedFlights = settlement.active(owner) + Number(settlement.hasEvidence(owner));
  return {suspensions, previewSuspensionId:authority.id, unresolvedFlights,
    settled:unresolvedFlights === 0 && suspensions.length === 1 && suspensions[0] === authority.id};
}

// Avoid creating a preview suspension over unrelated unresolved work.
export function previewSettlementReady(user) {
  const uid = user?.uid;
  return hasLocalOwner(uid) && !syncConnectionPause(uid) && settlement.suspensions(uid).length === 0
    && settlement.active(uid) === 0 && !settlement.hasEvidence(uid);
}

// A request carries no authority. The live authenticated policy watcher decides.
export function requestCompatibleSyncResume(user) {
  if (user?.uid) window.dispatchEvent(new CustomEvent("sb:resume-compatible-sync", {detail:{uid:user.uid}}));
}

// Evidence for export only. No suspension is released or synchronization started.
export function exportSettlementEvidence(uid) {
  if (!hasLocalOwner(uid)) throw Error("Account ownership required");
  const suspensions = settlement.suspensions(uid);
  const unresolvedFlights = settlement.active(uid) + Number(settlement.hasEvidence(uid));
  return {suspensions, unresolvedFlights, settled:suspensions.length === 0 && unresolvedFlights === 0, evidence:settlement.exportEvidence(uid)};
}

// Read-only facade for a verified recovery handoff. Ordinary dispatch and
// suspension release retain the original hasLocalOwner authority checks.
export function captureRecoverySettlementInspection(uid, current) {
  if (!hasLocalOwner(uid) || typeof current !== "function" || current() !== true)
    throw Error("Verified recovery ownership required");
  const check = u => u === uid && current() === true;
  const reader = createSettlement({storage:localStorage, owns:check});
  const requireCurrent = u => { if (!check(u)) throw Error("Recovery ownership expired"); };
  return Object.freeze({
    ownsSuspension(u, authority) { requireCurrent(u); return reader.ownsSuspension(u, authority); },
    suspensions(u) { requireCurrent(u); return reader.suspensions(u); },
    active(u) { requireCurrent(u); return settlement.active(u); },
    hasEvidence(u) { requireCurrent(u); return receiptFailure || verifying.size > 0 || reader.hasEvidence(u); }
  });
}
