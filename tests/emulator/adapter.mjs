// Only the isolated loopback server maps /js/firebase.js to this file.
import { initializeApp } from "/sdk/firebase-app.js";
import { initializeAuth, inMemoryPersistence, connectAuthEmulator, GoogleAuthProvider,
  signInWithCredential } from "/sdk/firebase-auth.js";
import { collection, doc, initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  connectFirestoreEmulator, deleteDoc as remove, onSnapshot as listen,
  disableNetwork as sdkDisableNetwork, enableNetwork as sdkEnableNetwork,
  runTransaction as runSdkTransaction, getDocsFromServer as sdkGetDocsFromServer } from "/sdk/firebase-firestore.js";
export { getDoc, getDocs, setDoc, writeBatch } from "/sdk/firebase-firestore.js";

if (location.hostname !== "127.0.0.1") throw Error("Local test server required");
export const configured = true;
const app = initializeApp({ projectId: "demo-second-brain-stage2a", apiKey: "fake-emulator-only",
  appId: "1:123:web:stage2a" });
export const auth = initializeAuth(app, { persistence: inMemoryPersistence });
connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
export const db = initializeFirestore(app, {
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
});
connectFirestoreEmulator(db, "127.0.0.1", 8080);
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
export function onSnapshot(ref, options, next, error) {
  return listen(ref, options, snap => {
    if (gate.hold) gate.queue.push(() => next(snap));
    else next(snap);
  }, error);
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
