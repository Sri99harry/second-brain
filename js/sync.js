// Keeps the local cache and Firestore in step. The local cache stays the thing
// the UI reads: whatever happens to the network, the app already has the notes.
import {
  configured,
  db,
  deleteDoc,
  getDocs,
  nodeDocument,
  nodesCollection,
  onSnapshot,
  setDoc,
  writeBatch,
} from "./firebase.js";
import { all, applyRemote, dropTombstone, get, isPendingDelete, nodeMap, pendingDeletes, subscribe } from "./store.js";
import { planLocalWrites, planMerge, shouldApplyRemote } from "./sync-core.js";

const OWNER_KEY = "sb:v1:sync-owner";

let uid = null;
let email = "";
let status = "idle";
let unsubscribeRemote = null;
let unsubscribeStore = null;
let remoteUpdatedAt = new Map();
let timer = 0;
let applying = false;
let activeFlush = null;
let snapshotPending = false;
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

function hasLocalWork() {
  return pendingDeletes().length > 0 || planLocalWrites(all(), remoteUpdatedAt).length > 0;
}

function updateStatus(localPending = false) {
  if (navigator.onLine === false) return setStatus("offline");
  const pending = activeFlush || snapshotPending || localPending;
  setStatus(pending ? "syncing" : "synced");
}

function onOnline() {
  setStatus("syncing");
  scheduleFlush();
}

function onOffline() {
  setStatus("offline");
}

export async function startSync(user) {
  if (!configured || !db || !user) return;
  if (uid === user.uid && unsubscribeRemote) return;
  stopSync();

  uid = user.uid;
  email = String(user.email ?? "");
  setStatus("connecting");

  try {
    if (readOwner() !== uid) await firstMerge(uid);
  } catch (error) {
    console.warn("[sync] first merge skipped:", error?.code ?? error?.message ?? error);
  }
  if (!uid) return;

  unsubscribeRemote = onSnapshot(
    nodesCollection(uid),
    { includeMetadataChanges: true },
    onRemote,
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
  if (unsubscribeStore) {
    unsubscribeStore();
    unsubscribeStore = null;
  }
  window.removeEventListener("online", onOnline);
  window.removeEventListener("offline", onOffline);
  clearTimeout(timer);
  timer = 0;
  uid = null;
  email = "";
  remoteUpdatedAt = new Map();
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
  applying = true;
  try {
    // One id -> node map over the snapshot and one batched applyRemote: calling
    // per document paid a full reindex + persist + emit for every change.
    const local = nodeMap();
    const batch = [];
    for (const change of snapshot.docChanges()) {
      const id = change.doc.id;
      const data = change.doc.data() || {};
      if (change.type === "removed" || data.deleted) {
        remoteUpdatedAt.delete(id);
        // Consume our own removal once. A confirmed rewrite also ends protection,
        // even if no removal event was delivered (e.g. an already absent ID).
        const ownDelete = awaitingRemoval.delete(id);
        if (change.type === "removed" && ownDelete && local.has(id) && !isPendingDelete(id)) continue;
        batch.push({ id, deleted: true });
        continue;
      }
      // A confirmed live document starts a new lifetime for this ID. Its next
      // removal is legitimate, even if the previous delete never emitted one.
      if (!snapshot.metadata.fromCache && !change.doc.metadata?.hasPendingWrites && !isPendingDelete(id)) {
        awaitingRemoval.delete(id);
      }
      remoteUpdatedAt.set(id, data.updatedAt ?? "");
      if (shouldApplyRemote(data, local.get(id))) batch.push({ ...data, id });
    }
    if (batch.length) applyRemote(batch);
  } finally {
    applying = false;
  }

  snapshotPending = Boolean(snapshot.metadata.hasPendingWrites);
  updateStatus(hasLocalWork());
  scheduleFlush();
}

function scheduleFlush() {
  if (!uid || applying) return;
  clearTimeout(timer);
  timer = setTimeout(flush, 400);
}

async function flush() {
  if (!uid || applying || !configured || activeFlush) return;
  const owner = uid;
  const deletes = pendingDeletes();
  const writes = planLocalWrites(all(), remoteUpdatedAt).filter((node) => !deletes.includes(node.id));

  if (!deletes.length && !writes.length) {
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
      try {
        await deleteDoc(nodeDocument(owner, id));
      } catch (error) {
        if (activeFlush === token) awaitingRemoval.delete(id);
        throw error;
      }
      if (activeFlush !== token) return;
      remoteUpdatedAt.delete(id);
      if (isPendingDelete(id)) dropTombstone(id);
    }
    for (const node of writes) {
      if (get(node.id) !== node) continue;
      const { id, ...fields } = node;
      await setDoc(nodeDocument(owner, id), { ...fields, id, deleted: false });
      if (activeFlush !== token) return;
      awaitingRemoval.delete(id);
      remoteUpdatedAt.set(id, node.updatedAt);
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
  const remaining = hasLocalWork();
  updateStatus(remaining);
  // A timer may have fired while the previous request was still in flight.
  if (remaining) scheduleFlush();
}

// The first sign-in on a device joins the two halves: notes made offline here,
// and notes made on the other device. Nothing is thrown away.
async function firstMerge(owner) {
  const snapshot = await getDocs(nodesCollection(owner));
  const remoteDocs = snapshot.docs.map((entry) => ({ ...(entry.data() || {}), id: entry.id }));
  const { upserts, incoming } = planMerge(all(), remoteDocs);

  if (upserts.length) {
    const batch = writeBatch(db);
    for (const node of upserts) {
      const { id, ...fields } = node;
      batch.set(nodeDocument(owner, id), { ...fields, id, deleted: false });
    }
    await batch.commit();
  }

  for (const doc of remoteDocs) remoteUpdatedAt.set(doc.id, doc.updatedAt ?? "");
  for (const node of upserts) remoteUpdatedAt.set(node.id, node.updatedAt);

  if (incoming.length) applyRemote(incoming);
  writeOwner(owner);
}
