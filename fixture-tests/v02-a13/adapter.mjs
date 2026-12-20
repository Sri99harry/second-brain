// Only the isolated loopback server maps /js/firebase.js to this file.
import { initializeApp } from "/sdk/firebase-app.js";
import { initializeAuth, inMemoryPersistence, connectAuthEmulator, GoogleAuthProvider,
  signInWithCredential } from "/sdk/firebase-auth.js";
import { collection, doc, initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  connectFirestoreEmulator, deleteDoc as remove, onSnapshot as listen,
  disableNetwork as sdkDisableNetwork, enableNetwork as sdkEnableNetwork,
  runTransaction as runSdkTransaction, getDocsFromServer as sdkGetDocsFromServer } from "/sdk/firebase-firestore.js";
export { collection, doc, getDoc, getDocs, setDoc, writeBatch } from "/sdk/firebase-firestore.js";

if (location.hostname !== "127.0.0.1") throw Error("Local test server required");
export const configured = true;
const spark = location.search === "?spark";
const app = initializeApp({ projectId: spark ? "demo-second-brain-s1" : "demo-second-brain-h04", apiKey: "fake-emulator-only",
  appId: "1:123:web:h04" });
export const auth = initializeAuth(app, { persistence: inMemoryPersistence });
connectAuthEmulator(auth, spark ? "http://127.0.0.1:19100" : "http://127.0.0.1:9099", { disableWarnings: true });
export const db = initializeFirestore(app, {
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
});
connectFirestoreEmulator(db, "127.0.0.1", spark ? 18081 : 8080);
export const nodesCollection = uid => collection(db, "users", uid, "nodes");
export const nodeDocument = (uid, id) => doc(nodesCollection(uid), id);
export const deletionsCollection = uid => collection(db, "users", uid, "deletions");
export const deletionDocument = (uid, id) => doc(deletionsCollection(uid), id);
export async function login(name) {
  const credential = GoogleAuthProvider.credential(JSON.stringify({
    sub: name, email: name + "@example.invalid", email_verified: true,
  }));
  return (await signInWithCredential(auth, credential)).user;
}

// Hold actual SDK callbacks at the application boundary for deterministic races.
export const gate = { hold: false, queue: [], ack: null, txPause: null, txWaiting: false,
  read: false, readWaiting: false, readReached: null, readRelease: null,
  started: 0, finished: 0, network: true };
export async function getDocsFromServer(ref) {
  const snapshot = await sdkGetDocsFromServer(ref);
  if (gate.read && String(ref?.path ?? "").includes("/nodes")) {
    gate.read = false;
    gate.readWaiting = true;
    gate.readReached?.resolve();
    await gate.readRelease?.promise;
    gate.readWaiting = false;
  }
  return snapshot;
}
export async function disableNetwork(firestore) {
  gate.network = false;
  await sdkDisableNetwork(firestore);
}
export async function enableNetwork(firestore) {
  await sdkEnableNetwork(firestore);
  gate.network = true;
  window.dispatchEvent(new Event("online"));
}
// Retain only the latest confirmed query for each current subscription.
// A replay uses the very same next callback as the SDK, including V3's
// session guard. Do not turn a cached or optimistic view into server evidence.
const streams = new Map();
export function onSnapshot(ref, options, next, error) {
  const stream = { next, snapshot: null };
  streams.set(ref.id, stream);
  const stop = listen(ref, options, snap => {
    const deliver = () => {
      if (!snap.metadata.fromCache && !snap.metadata.hasPendingWrites) stream.snapshot = snap;
      if (ref.id === "nodes" && gate.probe && !snap.metadata.fromCache) {
        for (const change of snap.docChanges()) {
          if (change.doc.id === gate.probe.id) gate.probe[change.type]++;
        }
      }
      next(snap);
    };
    if (gate.hold) gate.queue.push(deliver);
    else deliver();
  }, error);
  return () => {
    if (streams.get(ref.id) === stream) streams.delete(ref.id);
    stop();
  };
}

export function confirmedDoc(kind, id) {
  return streams.get(kind)?.snapshot?.docs.find(doc => doc.id === id);
}

export function hasSubscription(kind) {
  return streams.has(kind);
}

// Firestore maps have no meaningful insertion order. Re-serializing the
// same values is not a reliable way to generate a second query event.
export function replayMarker(id) {
  const stream = streams.get("deletions");
  const doc = confirmedDoc("deletions", id);
  if (!doc || gate.hold) throw Error("Missing confirmed marker snapshot");
  const original = doc.data();
  const reverse = value => Object.fromEntries(Object.entries(value).reverse());
  const reordered = reverse(original);
  reordered.revisions = original.revisions.map(reverse);
  if (JSON.stringify(original.revisions) === JSON.stringify(reordered.revisions)) {
    throw Error("Revision key order did not change");
  }
  // Keep the complete query. A partial list would discard unrelated markers.
  const docs = stream.snapshot.docs.map(entry => entry.id === id
    ? { id, metadata: doc.metadata, data: () => reordered } : entry);
  stream.next({ metadata: stream.snapshot.metadata, docs });
  return reordered;
}

export function replayLive(doc) {
  const stream = streams.get("nodes");
  if (!doc || !stream?.snapshot || gate.hold) throw Error("Missing confirmed live snapshot");
  let consumed = false;
  const delayed = { id: doc.id, metadata: doc.metadata, data() {
    consumed = true;
    return doc.data();
  } };
  stream.next({ metadata: stream.snapshot.metadata,
    docChanges: () => [{ type: "added", doc: delayed }] });
  if (!consumed) throw Error("Sync ignored delayed live document");
}
export async function deleteDoc(ref) {
  gate.started++;
  await remove(ref);
  gate.finished++;
  if (gate.ack) await gate.ack.promise;
}
export async function runTransaction(firestore, updateFunction) {
  if (!gate.network) {
    const error = new Error("offline");
    error.code = "unavailable";
    throw error;
  }
  if (gate.txPause) {
    gate.txWaiting = true;
    await gate.txPause.promise;
    gate.txWaiting = false;
  }
  gate.started++;
  const result = await runSdkTransaction(firestore, updateFunction);
  gate.finished++;
  if (gate.ack) await gate.ack.promise;
  return result;
}
