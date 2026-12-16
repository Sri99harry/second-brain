import * as store from "/js/store.js";
import * as sync from "/js/sync.js";
import { db, deletionDocument, disableNetwork, enableNetwork, gate, login, nodeDocument, setDoc } from "/js/firebase.js";
import { deleteDoc, getDocFromServer, terminate, clearIndexedDbPersistence } from "/sdk/firebase-firestore.js";

if (location.hostname !== "127.0.0.1" || !["/A", "/B"].includes(location.pathname)) {
  throw Error("Requires the isolated Stage 2A runner");
}
const api = location.pathname;
let user;
let backup;
const markerSeen = new Map();
const local = id => store.get(id);
const edit = (id, patch) => store.save({ id, type: "movie", title: id,
  meta: { ...local(id)?.meta, ...patch } });
async function denied(ref) {
  const results = [];
  for (const attempt of [() => getDocFromServer(ref), () => setDoc(ref, { title: "forbidden" })]) {
    try { await attempt(); results.push("allowed"); }
    catch (e) { results.push(e.code); }
  }
  return results;
}
const actions = {
  async access() {
    const anon = await denied(nodeDocument("unowned", "probe"));
    const other = await login("other");
    const wrongEmail = await denied(nodeDocument(other.uid, "probe"));
    user = await login("owner");
    const wrongPath = await denied(nodeDocument(other.uid, "probe"));
    return [...anon, ...wrongEmail, ...wrongPath];
  },
  async start(hold = false) {
    user ??= await login("owner");
    localStorage.setItem("sb:v1:seeded", "1");
    store.boot();
    gate.hold = hold;
    await sync.startSync(user);
    return user.uid;
  },
  async disconnect() { await disableNetwork(db); },
  async reconnect() { await enableNetwork(db); },
  async sleep() { sync.stopSync(); await disableNetwork(db); },
  async evict() {
    // Simulate loss of only the SDK cache in this disposable profile.
    sync.stopSync();
    await terminate(db);
    await clearIndexedDbPersistence(db);
  },
  async wake() { await enableNetwork(db); await sync.startSync(user); },
  edit,
  remove(id) { store.remove(id); },
  remember() { backup = JSON.parse(JSON.stringify(store.exportData())); },
  restore() { store.importData(backup); },
  beforeFlush(id) { store.remove(id); store.importData(backup); },
  pauseDelete() { gate.ack = Promise.withResolvers(); },
  releaseDelete() { gate.ack.resolve(); gate.ack = null; },
  pauseTx() { gate.txPause = Promise.withResolvers(); },
  releaseTx() { gate.txPause?.resolve(); gate.txPause = null; },
  pauseRead() {
    gate.read = true;
    gate.readWaiting = false;
    gate.readReached = Promise.withResolvers();
    gate.readRelease = Promise.withResolvers();
  },
  releaseRead() { gate.readRelease?.resolve(); gate.readRelease = null; },
  forgetOwner() { localStorage.removeItem("sb:v1:sync-owner"); },
  stop() { sync.stopSync(); },
  async beginStart() {
    user ??= await login("owner");
    localStorage.setItem("sb:v1:seeded", "1");
    store.boot();
    sync.startSync(user).catch(() => {});
    return user.uid;
  },
  async reorderMarker(id) {
    const snap = await getDocFromServer(deletionDocument(user.uid, id));
    const marker = snap.data();
    const reordered = {
      deletedAt: marker.deletedAt ?? null,
      revisions: marker.revisions.map((revision) =>
        Object.fromEntries(Object.entries(revision).reverse())),
      state: marker.state,
      supersededAt: marker.supersededAt ?? null,
      updatedAt: marker.updatedAt,
      id: marker.id,
    };
    await setDoc(deletionDocument(user.uid, id), reordered);
    return Object.keys(reordered);
  },
  checkpointMarker(id) { markerSeen.set(id, store.knownMarker(id)); },
  markerReplaced(id) { return store.knownMarker(id) !== markerSeen.get(id); },
  markerKeys(id) {
    const marker = store.knownMarker(id);
    return marker ? Object.keys(marker) : null;
  },
  markerState(id) {
    return store.knownMarker(id)?.state ?? null;
  },
  deletionOp(id) { return store.deletionOperation(id); },
  injectLive(id) {
    const at = new Date().toISOString();
    store.applyRemote([{ id, type: "movie", title: id, content: "", createdAt: at,
      updatedAt: at, tags: [], links: [], meta: { status: "Watching", rating: 4 } }]);
    return Boolean(store.get(id));
  },
  hold() { gate.hold = true; },
  release() { gate.hold = false; for (const send of gate.queue.splice(0)) send(); },
  state(id) {
    return { meta: local(id)?.meta ?? null, queue: store.pendingDeletes(), sync: sync.syncStatus(),
      started: gate.started, finished: gate.finished, waiting: gate.queue.length,
      txWaiting: gate.txWaiting, readWaiting: gate.readWaiting, restoring: store.isRestoring(id),
      conflict: Boolean(store.restorationConflict(id)) };
  },
  async marker(id) {
    const snap = await getDocFromServer(deletionDocument(user.uid, id));
    return snap.exists() ? snap.data() : null;
  },
  async directWrite(id) {
    try {
      await setDoc(nodeDocument(user.uid, id), {
        id, title: id, type: "movie", content: "", createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(), tags: [], links: [], meta: { status: "Watching", rating: 4 },
      });
      return "allowed";
    } catch (e) { return e.code ?? String(e); }
  },
  async deleteMarker(id) {
    try {
      await deleteDoc(deletionDocument(user.uid, id));
      return "allowed";
    } catch (e) { return e.code ?? String(e); }
  },
  failRestore(id) {
    const original = Storage.prototype.setItem;
    let rejected = false;
    Storage.prototype.setItem = function (key, value) {
      if (key === "sb:v1:nodes") throw new DOMException("Synthetic quota", "QuotaExceededError");
      return original.call(this, key, value);
    };
    try { store.importData(backup); }
    catch (e) { rejected = /import cancelled/i.test(e.message); }
    finally { Storage.prototype.setItem = original; }
    return { rejected, persisted: JSON.parse(localStorage.getItem("sb:v1:nodes")).find(n => n.id === id)?.meta,
      queue: JSON.parse(localStorage.getItem("sb:v1:deleted") || "[]") };
  },
  reload() { sync.stopSync(); },
};
let result = { ready: true };
for (;;) {
  const response = await fetch(api, { method: "POST", body: JSON.stringify(result) });
  const { op, args } = await response.json();
  try { result = { value: await actions[op](...args) }; }
  catch (e) { result = { error: String(e.code || e.message) }; }
  if ((op === "reload" || op === "evict") && !result.error) { location.reload(); break; }
}
