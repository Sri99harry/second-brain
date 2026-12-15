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
import { all, applyRemote, dropTombstone, nodeMap, pendingDeletes, subscribe } from "./store.js";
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
  const stop = subscribe(scheduleFlush);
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
        batch.push({ id, deleted: true });
        continue;
      }
      remoteUpdatedAt.set(id, data.updatedAt ?? "");
      if (shouldApplyRemote(data, local.get(id))) batch.push({ ...data, id });
    }
    if (batch.length) applyRemote(batch);
  } finally {
    applying = false;
  }

  if (snapshot.metadata.fromCache && navigator.onLine === false) setStatus("offline");
  else setStatus(snapshot.metadata.hasPendingWrites ? "syncing" : "synced");
  scheduleFlush();
}

function scheduleFlush() {
  if (!uid || applying) return;
  clearTimeout(timer);
  timer = setTimeout(flush, 400);
}

async function flush() {
  if (!uid || applying || !configured) return;
  const owner = uid;
  const deletes = pendingDeletes();
  const writes = planLocalWrites(all(), remoteUpdatedAt).filter((node) => !deletes.includes(node.id));

  if (!deletes.length && !writes.length) {
    setStatus(navigator.onLine === false ? "offline" : "synced");
    return;
  }

  setStatus("syncing");
  try {
    for (const id of deletes) {
      await deleteDoc(nodeDocument(owner, id));
      remoteUpdatedAt.delete(id);
      dropTombstone(id);
    }
    for (const node of writes) {
      const { id, ...fields } = node;
      await setDoc(nodeDocument(owner, id), { ...fields, id, deleted: false });
      remoteUpdatedAt.set(id, node.updatedAt);
    }
    setStatus(navigator.onLine === false ? "offline" : "synced");
  } catch (error) {
    const code = error?.code ?? "";
    if (code === "permission-denied" || code === "unauthenticated") {
      setStatus("error");
      console.warn("[sync] write refused:", code);
    } else {
      setStatus("offline");
    }
  }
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
