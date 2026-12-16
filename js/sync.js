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
  clearRestoration,
  dropTombstone,
  get,
  isPendingDelete,
  knownMarker,
  markRestorationConflict,
  nodeMap,
  pendingDeletes,
  restorationIntent,
  restorationIntentRecord,
  restorationIntents,
  subscribe,
} from "./store.js";
import {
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
// A delete acknowledgement and its listener event can arrive in either order.
const awaitingRemoval = new Set();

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

function setStatus(next) {
  if (status === next) return;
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
  if (pendingDeletes().length > 0) return true;
  return planLocalWrites(all(), remoteState, {
    blocked: activeMarkerIds(),
    restorations: restorationIntents(),
  }).length > 0;
}

function updateStatus(localPending = false) {
  if (navigator.onLine === false) return setStatus("offline");
  if (!barrierOpen) return setStatus(barrierTimedOut ? "error" : "connecting");
  const pending = activeFlush || snapshotPending || localPending;
  setStatus(pending ? "syncing" : "synced");
}

function onOnline() {
  if (barrierOpen) setStatus("syncing");
  else updateStatus();
  scheduleFlush();
}

function onOffline() {
  setStatus("offline");
}

function openBarrierIfReady() {
  if (!uid || barrierOpen || !nodesReady || !deletionsReady) return;
  barrierOpen = true;
  barrierTimedOut = false;
  if (barrierTimer) {
    barrierClearTimeout(barrierTimer);
    barrierTimer = 0;
  }
  // Both authoritative listeners have delivered and reconciled. A first merge
  // that could not reach the server offline can now safely record ownership.
  if (readOwner() !== uid) writeOwner(uid);
  updateStatus(hasLocalWork());
  scheduleFlush();
}

export async function startSync(user) {
  if (!configured || !db || !user) return;
  if (uid === user.uid && unsubscribeRemote) return;
  stopSync();
  reconcileMarkers([], { authoritative: true });

  uid = user.uid;
  email = String(user.email ?? "");
  nodesReady = false;
  deletionsReady = false;
  barrierOpen = false;
  barrierTimedOut = false;
  setStatus("connecting");
  // The timeout only reports trouble: it never opens the upload barrier.
  barrierTimer = barrierSetTimeout(() => {
    barrierTimer = 0;
    if (!barrierOpen && uid) {
      barrierTimedOut = true;
      updateStatus();
      console.warn("[sync] authoritative state not ready; uploads stay paused");
    }
  }, BARRIER_TIMEOUT_MS);

  try {
    if (readOwner() !== uid) await firstMerge(uid);
  } catch (error) {
    console.warn("[sync] first merge skipped:", error?.code ?? error?.message ?? error);
  }
  if (!uid) {
    if (barrierTimer) barrierClearTimeout(barrierTimer);
    barrierTimer = 0;
    return;
  }

  unsubscribeRemote = onSnapshot(
    nodesCollection(uid),
    { includeMetadataChanges: true },
    onRemote,
    onRemoteError
  );
  unsubscribeDeletions = onSnapshot(
    deletionsCollection(uid),
    { includeMetadataChanges: true },
    onDeletionSnapshot,
    onRemoteError
  );
  const stop = subscribe(() => {
    if (applying) return;
    updateStatus(true);
    scheduleFlush();
  });
  unsubscribeStore = typeof stop === "function" ? stop : null;
  window.addEventListener("online", onOnline);
  window.addEventListener("offline", onOffline);
  scheduleFlush();
}

export function stopSync() {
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
  window.removeEventListener("online", onOnline);
  window.removeEventListener("offline", onOffline);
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

function onRemoteError(error) {
  const offline = navigator.onLine === false || error?.code === "unavailable";
  setStatus(offline ? "offline" : "error");
  if (!offline) console.warn("[sync] listener:", error?.code ?? error?.message ?? error);
}

function onRemote(snapshot) {
  if (applying) return;
  const fromCache = snapshot.metadata?.fromCache === true;
  // A cached snapshot is not authoritative: it neither reconciles nor opens
  // the upload barrier. The server snapshot that follows will do both.
  if (fromCache) {
    updateStatus(hasLocalWork());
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
  openBarrierIfReady();
  snapshotPending = Boolean(snapshot.metadata?.hasPendingWrites);
  updateStatus(hasLocalWork());
  scheduleFlush();
}

function onDeletionSnapshot(snapshot) {
  if (applying) return;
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
  openBarrierIfReady();
  updateStatus(hasLocalWork());
  scheduleFlush();
}

function scheduleFlush() {
  if (!uid || applying) return;
  clearTimeout(timer);
  timer = setTimeout(flush, 400);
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

async function safeWriteNode(owner, node, intent) {
  const id = node.id;
  const at = new Date().toISOString();
  return runTransaction(db, async (transaction) => {
    const markerRef = deletionDocument(owner, id);
    const nodeRef = nodeDocument(owner, id);
    const markerSnap = await transaction.get(markerRef);
    const nodeSnap = await transaction.get(nodeRef);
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

async function flush() {
  if (!uid || applying || !configured || activeFlush) return;
  // No upload may start until both authoritative listeners have reconciled.
  if (!barrierOpen) {
    updateStatus();
    return;
  }
  const owner = uid;
  const deletes = pendingDeletes();
  const restorations = restorationIntents();
  const active = activeMarkerIds();
  const writes = planLocalWrites(all(), remoteState, {
    blocked: active,
    restorations,
  }).filter((node) => !deletes.includes(node.id));

  if (!deletes.length && !writes.length) {
    clearSettledRestorations();
    updateStatus();
    return;
  }

  const token = {};
  activeFlush = token;
  setStatus("syncing");
  try {
    for (const id of deletes) {
      // Earlier requests may have yielded while a backup cancelled this delete.
      if (!isPendingDelete(id)) continue;
      awaitingRemoval.add(id);
      const at = new Date().toISOString();
      let marker;
      try {
        marker = await runTransaction(db, async (transaction) => {
          const markerRef = deletionDocument(owner, id);
          const snap = await transaction.get(markerRef);
          const exists = typeof snap?.exists === "function" ? snap.exists() : Boolean(snap?.exists);
          const previous = exists ? snap.data() : (deletionMarkers.get(id) ?? null);
          const next = nextDeletionMarker(id, previous, at);
          transaction.delete(nodeDocument(owner, id));
          transaction.set(markerRef, next);
          return next;
        });
      } catch (error) {
        if (activeFlush === token) awaitingRemoval.delete(id);
        throw error;
      }
      if (activeFlush !== token) return;
      remoteState.delete(id);
      reconcileAckMarker(id, marker);
      if (isPendingDelete(id)) dropTombstone(id);
    }
    for (const node of writes) {
      if (get(node.id) !== node) continue;
      const intent = restorationIntentRecord(node.id);
      const result = await safeWriteNode(owner, node, intent);
      if (activeFlush !== token) return;
      if (result?.blocked) {
        const decision = reconcileAckMarker(node.id, result.marker);
        remoteState.delete(node.id);
        if (result.conflict && sameIntent(restorationIntentRecord(node.id), intent)) {
          markRestorationConflict(node.id, markerForConflict(decision, result.marker));
        }
        if (isPendingDelete(node.id)) dropTombstone(node.id);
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
    if (activeFlush !== token) return;
    activeFlush = null;
    const code = error?.code ?? "";
    if (code === "permission-denied" || code === "unauthenticated") {
      setStatus("error");
      console.warn("[sync] write refused:", code);
    } else {
      setStatus("offline");
    }
    return;
  }
  activeFlush = null;
  clearSettledRestorations();
  const remaining = hasLocalWork();
  updateStatus(remaining);
  // A timer may have fired while the previous request was still in flight.
  if (remaining) scheduleFlush();
}

// The first sign-in on a device joins the two halves: notes made offline here,
// and notes made on the other device. Nothing is thrown away.
async function firstMerge(owner) {
  const [snapshot, markerSnapshot] = await Promise.all([
    getDocsFromServer(nodesCollection(owner)),
    getDocsFromServer(deletionsCollection(owner)),
  ]);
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
    if (!get(node.id)) continue;
    const intent = restorationIntentRecord(node.id);
    const result = await safeWriteNode(owner, node, intent);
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

  if (incoming.length) {
    applying = true;
    try {
      applyRemote(incoming);
    } finally {
      applying = false;
    }
  }
  writeOwner(owner);
}
