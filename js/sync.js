// Keeps the local cache and Firestore in step. The local cache stays the thing
// the UI reads: whatever happens to the network, the app already has the notes.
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
  applyDeletionMarkers,
  applyRemote,
  ambiguousDeletes,
  clearRestoration,
  deletionOperation,
  dropTombstone,
  ensureDeletionOperation,
  flushableDeletes,
  get,
  isPendingDelete,
  knownMarker,
  markDeletionAmbiguous,
  markRestorationConflict,
  nodeMap,
  restorationIntent,
  restorationIntentRecord,
  restorationIntents,
  subscribe,
} from "./store.js";
import {
  deletionOperationDecision,
  activeDeletionRevision,
  isMarkerActive,
  mergeNodes,
  nextDeletionMarker,
  nextRestorationMarker,
  planLocalWrites,
  planMerge,
  restorationAuthorized,
  shouldApplyRemote,
} from "./sync-core.js";

const OWNER_KEY = "sb:v1:sync-owner";
const BARRIER_TIMEOUT_MS = 10000;
// Kept separate from the flush scheduler timer used by deterministic tests.
const barrierSetTimeout = globalThis.setTimeout.bind(globalThis);
const barrierClearTimeout = globalThis.clearTimeout.bind(globalThis);

let uid = null;
let email = "";
let status = "idle";
let unsubscribeRemote = null;
let unsubscribeDeletions = null;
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
// Every start/stop creates a new session generation. Async work and listener
// callbacks capture the generation they belong to and become inert once it is
// no longer current. M02 listener recovery can reuse this same gate.
let session = 0;
let sessionListeners = null;
// A delete acknowledgement and its listener event can arrive in either order.
const awaitingRemoval = new Set();

function beginSession() {
  session += 1;
  return session;
}

function isCurrentSession(token) {
  return token === session;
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
    localStorage.setItem(OWNER_KEY, value);
  } catch {
    /* private mode — the merge simply runs again next time */
  }
}

export function syncStatus() {
  return status;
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
  return a.at === b.at && (a.revision ?? null) === (b.revision ?? null);
}

function markerForConflict(decision, marker) {
  return decision.stale ? (decision.marker ?? marker) : marker;
}

function hasLocalWork() {
  if (flushableDeletes().length > 0) return true;
  return planLocalWrites(all(), remoteState, {
    blocked: activeMarkerIds(),
    restorations: restorationIntents(),
  }).length > 0;
}

function updateStatus(localPending = false, token = session) {
  if (!isCurrentSession(token)) return;
  if (navigator.onLine === false) return setStatus("offline", token);
  if (!barrierOpen) return setStatus(barrierTimedOut ? "error" : "connecting", token);
  const pending = activeFlush || snapshotPending || localPending;
  if (pending) return setStatus("syncing", token);
  // A retained ambiguous deletion intent needs attention and must not be
  // reported as fully synchronized.
  setStatus(ambiguousDeletes().length > 0 ? "error" : "synced", token);
}

function openBarrierIfReady(token = session) {
  if (!isCurrentSession(token) || !uid || barrierOpen || !nodesReady || !deletionsReady) return;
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

export async function startSync(user) {
  if (!configured || !db || !user) return;
  if (uid === user.uid && unsubscribeRemote) return;
  stopSync();
  const token = beginSession();
  reconcileMarkers([], { authoritative: true });

  uid = user.uid;
  email = String(user.email ?? "");
  nodesReady = false;
  deletionsReady = false;
  barrierOpen = false;
  barrierTimedOut = false;
  setStatus("connecting", token);
  // The timeout only reports trouble: it never opens the upload barrier.
  barrierTimer = barrierSetTimeout(() => {
    if (!isCurrentSession(token)) return;
    barrierTimer = 0;
    if (!barrierOpen && uid) {
      barrierTimedOut = true;
      updateStatus(false, token);
      console.warn("[sync] authoritative state not ready; uploads stay paused");
    }
  }, BARRIER_TIMEOUT_MS);

  try {
    if (readOwner() !== uid) await firstMerge(uid, token);
  } catch (error) {
    if (!isCurrentSession(token)) return;
    console.warn("[sync] first merge skipped:", error?.code ?? error?.message ?? error);
  }
  if (!isCurrentSession(token) || !uid) {
    if (isCurrentSession(token) && barrierTimer) barrierClearTimeout(barrierTimer);
    if (isCurrentSession(token)) barrierTimer = 0;
    return;
  }

  unsubscribeRemote = onSnapshot(
    nodesCollection(uid),
    { includeMetadataChanges: true },
    (snapshot) => {
      if (isCurrentSession(token)) onRemote(snapshot, token);
    },
    (error) => {
      if (isCurrentSession(token)) onRemoteError(error, token);
    }
  );
  unsubscribeDeletions = onSnapshot(
    deletionsCollection(uid),
    { includeMetadataChanges: true },
    (snapshot) => {
      if (isCurrentSession(token)) onDeletionSnapshot(snapshot, token);
    },
    (error) => {
      if (isCurrentSession(token)) onRemoteError(error, token);
    }
  );
  const stop = subscribe(() => {
    if (!isCurrentSession(token) || applying) return;
    updateStatus(true, token);
    scheduleFlush(token);
  });
  unsubscribeStore = typeof stop === "function" ? stop : null;
  const online = () => {
    if (!isCurrentSession(token)) return;
    if (barrierOpen) setStatus("syncing", token);
    else updateStatus(false, token);
    scheduleFlush(token);
  };
  const offline = () => {
    if (!isCurrentSession(token)) return;
    setStatus("offline", token);
  };
  sessionListeners = { online, offline };
  window.addEventListener("online", online);
  window.addEventListener("offline", offline);
  scheduleFlush(token);
}

export function stopSync() {
  // Invalidate every operation from the previous session before cleaning up.
  session += 1;
  if (sessionListeners) {
    window.removeEventListener("online", sessionListeners.online);
    window.removeEventListener("offline", sessionListeners.offline);
    sessionListeners = null;
  }
  if (unsubscribeRemote) {
    unsubscribeRemote();
    unsubscribeRemote = null;
  }
  if (unsubscribeDeletions) {
    unsubscribeDeletions();
    unsubscribeDeletions = null;
  }
  if (unsubscribeStore) {
    unsubscribeStore();
    unsubscribeStore = null;
  }
  clearTimeout(timer);
  timer = 0;
  if (barrierTimer) barrierClearTimeout(barrierTimer);
  barrierTimer = 0;
  uid = null;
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
  setStatus("idle");
}

function onRemoteError(error, token = session) {
  if (!isCurrentSession(token)) return;
  const offline = navigator.onLine === false || error?.code === "unavailable";
  setStatus(offline ? "offline" : "error", token);
  if (!offline) console.warn("[sync] listener:", error?.code ?? error?.message ?? error);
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
      remoteState.delete(id);
      // Consume our own removal once. A confirmed rewrite also ends protection,
      // even if no removal event was delivered (e.g. an already absent ID).
      const ownDelete = awaitingRemoval.delete(id);
      if (removedEvent && ownDelete && local.has(id) && !isPendingDelete(id)) return;
      batch.push({ id, deleted: true });
    };
    const handleLive = (id, data, pendingWrites = false) => {
      // A confirmed live document starts a new lifetime for this ID. Its next
      // removal is legitimate, even if the previous delete never emitted one.
      if (!pendingWrites && !isPendingDelete(id)) awaitingRemoval.delete(id);
      remoteState.set(id, asRemoteState({ ...data, id }));
      const incoming = { ...data, id };
      if (shouldApplyRemote(incoming, local.get(id))) batch.push(incoming);
    };

    const changes = typeof snapshot.docChanges === "function" ? snapshot.docChanges() : [];
    if (!nodesReady && Array.isArray(snapshot.docs)) {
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
    reconcileMarkers(list, { authoritative: true, preserveLocal: true });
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
  const intents = restorationIntents();
  for (const id of intents.keys()) {
    const local = get(id);
    if (!local) {
      clearRestoration(id);
      continue;
    }
    const marker = deletionMarkers.get(id);
    if (isMarkerActive(marker)) continue;
    const remote = remoteState.get(id);
    if (remote && !remote.deleted
      && planLocalWrites([local], new Map([[id, remote]])).length === 0) {
      clearRestoration(id);
    }
  }
}

async function safeWriteNode(owner, node, intent, token = session) {
  const id = node.id;
  const at = new Date().toISOString();
  return runTransaction(db, async (transaction) => {
    const markerRef = deletionDocument(owner, id);
    const nodeRef = nodeDocument(owner, id);
    const markerSnap = await transaction.get(markerRef);
    if (!isCurrentSession(token)) return { written: false, blocked: false, obsolete: true };
    const nodeSnap = await transaction.get(nodeRef);
    if (!isCurrentSession(token)) return { written: false, blocked: false, obsolete: true };
    const markerExists = typeof markerSnap?.exists === "function" ? markerSnap.exists() : Boolean(markerSnap?.exists);
    const nodeExists = typeof nodeSnap?.exists === "function" ? nodeSnap.exists() : Boolean(nodeSnap?.exists);
    const marker = markerExists ? markerSnap.data() : null;
    const serverNode = nodeExists ? { ...(nodeSnap.data() || {}), id } : null;
    if (isMarkerActive(marker)) {
      if (!intent) return { written: false, blocked: true, marker };
      if (!restorationAuthorized(intent, marker)) {
        return { written: false, blocked: true, conflict: true, marker };
      }
    }
    let nextMarker = marker;
    if (isMarkerActive(marker)) {
      nextMarker = nextRestorationMarker(id, marker, at);
      if (nextMarker) transaction.set(markerRef, nextMarker);
    }
    // Merge against the document read inside this transaction so concurrent
    // edits to different fields on other devices are preserved.
    const merged = serverNode && !serverNode.deleted ? mergeNodes(node, serverNode) : { ...node };
    const committed = { ...merged, id, deleted: false };
    transaction.set(nodeRef, committed);
    return { written: true, blocked: false, marker: nextMarker, node: committed };
  });
}

async function flush(sessionToken = session) {
  if (!isCurrentSession(sessionToken) || !uid || applying || !configured || activeFlush) return;
  // No upload may start until both authoritative listeners have reconciled.
  if (!barrierOpen) {
    updateStatus(false, sessionToken);
    return;
  }
  const owner = uid;
  const deletes = flushableDeletes();
  const restorations = restorationIntents();
  const active = activeMarkerIds();
  const writes = planLocalWrites(all(), remoteState, {
    blocked: active,
    restorations,
  }).filter((node) => !deletes.includes(node.id));

  if (!deletes.length && !writes.length) {
    clearSettledRestorations();
    updateStatus(false, sessionToken);
    return;
  }

  const token = {};
  activeFlush = token;
  setStatus("syncing", sessionToken);
  const current = () => isCurrentSession(sessionToken) && activeFlush === token;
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
      awaitingRemoval.add(id);
      const at = op.at || new Date().toISOString();
      let result;
      try {
        result = await runTransaction(db, async (transaction) => {
          const markerRef = deletionDocument(owner, id);
          const nodeRef = nodeDocument(owner, id);
          const snap = await transaction.get(markerRef);
          // An already dispatched transaction cannot be recalled, but an
          // obsolete session must not add new writes once it resumes.
          if (!isCurrentSession(sessionToken)) return null;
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
              if (!isCurrentSession(sessionToken)) return null;
              const nodeExists = typeof nodeSnap?.exists === "function" ? nodeSnap.exists() : Boolean(nodeSnap?.exists);
              if (nodeExists) {
                const data = nodeSnap.data();
                if (data && typeof data === "object") node = { ...data, id };
              }
            }
            return { outcome: decision.outcome, marker: previous, node, opId: op.opId };
          }
          const next = nextDeletionMarker(id, previous, at, op.opId);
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
        continue;
      }
      if (result.outcome === "ambiguous-legacy" || result.outcome === "ambiguous-history") {
        if (isPendingDelete(id) && deletionOperation(id)?.opId === op.opId) {
          markDeletionAmbiguous(id, op.opId);
        }
        awaitingRemoval.delete(id);
        continue;
      }
      // A newer save may have retired this pending deletion while the delete
      // transaction was already dispatched. Repair before any marker
      // reconciliation: reconciling the still-active marker first would drop
      // the newer record, and the dispatched deletion must not outlive its
      // retirement. A pending restoration intent keeps its own write loop
      // settlement (and echo timing), so it is not repaired here.
      if (isMarkerActive(result.marker) && !isPendingDelete(id) && get(id) && !restorationIntent(id)) {
        const newer = get(id);
        const intent = {
          revision: activeDeletionRevision(result.marker),
          at: new Date().toISOString(),
        };
        const repair = await safeWriteNode(owner, newer, intent, sessionToken);
        if (!current() || repair?.obsolete) {
          awaitingRemoval.delete(id);
          return;
        }
        if (repair?.written && !repair?.blocked) {
          reconcileAckMarker(id, repair.marker ?? result.marker);
          const committed = { ...repair.node, id };
          remoteState.set(id, asRemoteState(committed));
          applyRemote([committed]);
        }
        awaitingRemoval.delete(id);
        continue;
      }
      const acked = reconcileAckMarker(id, result.marker);
      const settled = acked.stale ? (deletionMarkers.get(id) ?? result.marker) : result.marker;
      const active = isMarkerActive(settled);
      const stillOwn = isPendingDelete(id) && deletionOperation(id)?.opId === op.opId;
      if (stillOwn && !dropTombstone(id, op.opId)) {
        activeFlush = null;
        awaitingRemoval.delete(id);
        setStatus("error", sessionToken);
        console.warn("[sync] deletion retirement not durable; upload paused");
        return;
      }
      if (active) {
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
      if (get(node.id) !== node) continue;
      const intent = restorationIntentRecord(node.id);
      const result = await safeWriteNode(owner, node, intent, sessionToken);
      if (!current() || result?.obsolete) return;
      if (result?.blocked) {
        const decision = reconcileAckMarker(node.id, result.marker);
        remoteState.delete(node.id);
        if (result.conflict && sameIntent(restorationIntentRecord(node.id), intent)) {
          markRestorationConflict(node.id, markerForConflict(decision, result.marker));
        }
        if (isPendingDelete(node.id) && !dropTombstone(node.id)) {
          activeFlush = null;
          setStatus("error", sessionToken);
          console.warn("[sync] deletion retirement not durable; upload paused");
          return;
        }
        continue;
      }
      awaitingRemoval.delete(node.id);
      const decision = reconcileAckMarker(node.id, result?.marker);
      if (decision.stale) continue;
      const committed = result?.node ? { ...result.node, id: node.id } : { ...node, id: node.id };
      remoteState.set(node.id, asRemoteState(committed));
      // Reconcile the committed merge locally without discarding edits made
      // while this transaction was pending; applyRemote keeps newer field stamps.
      applyRemote([committed]);
      if (sameIntent(restorationIntentRecord(node.id), intent)) clearRestoration(node.id);
    }
  } catch (error) {
    if (!current()) return;
    activeFlush = null;
    const code = error?.code ?? "";
    if (code === "permission-denied" || code === "unauthenticated") {
      setStatus("error", sessionToken);
      console.warn("[sync] write refused:", code);
    } else {
      setStatus("offline", sessionToken);
    }
    return;
  }
  if (!current()) return;
  activeFlush = null;
  clearSettledRestorations();
  const remaining = hasLocalWork();
  updateStatus(remaining, sessionToken);
  // A timer may have fired while the previous request was still in flight.
  if (remaining) scheduleFlush(sessionToken);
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
  const remoteDocsAll = snapshot.docs.map((entry) => ({
    ...(entry.data() || {}),
    id: entry.id,
  }));
  const remoteDocs = remoteDocsAll.filter((doc) =>
    !(isMarkerActive(deletionMarkers.get(doc.id)) && !restorationIntent(doc.id)),
  );
  const { upserts, incoming } = planMerge(all(), remoteDocs);

  remoteState = new Map(remoteDocsAll.map((doc) => [doc.id, asRemoteState(doc)]));
  for (const node of upserts) {
    if (!isCurrentSession(token)) return;
    if (!get(node.id)) continue;
    const intent = restorationIntentRecord(node.id);
    const result = await safeWriteNode(owner, node, intent, token);
    if (!isCurrentSession(token) || result?.obsolete) return;
    if (result?.blocked) {
      applying = true;
      try {
        const decision = reconcileAckMarker(node.id, result.marker);
        remoteState.delete(node.id);
        if (result.conflict && sameIntent(restorationIntentRecord(node.id), intent)) {
          markRestorationConflict(node.id, markerForConflict(decision, result.marker));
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
      if (!decision.stale) {
        const committed = result?.node ? { ...result.node, id: node.id } : { ...node, id: node.id };
        remoteState.set(node.id, asRemoteState(committed));
        applyRemote([committed]);
      }
    } finally {
      applying = false;
    }
    if (!decision.stale && sameIntent(restorationIntentRecord(node.id), intent)) clearRestoration(node.id);
  }

  if (!isCurrentSession(token)) return;
  if (incoming.length) {
    applying = true;
    try {
      applyRemote(incoming);
    } finally {
      applying = false;
    }
  }
  if (!isCurrentSession(token)) return;
  writeOwner(owner);
}
