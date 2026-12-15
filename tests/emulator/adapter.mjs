// Only the isolated loopback server maps /js/firebase.js to this file.
import { initializeApp } from "/sdk/firebase-app.js";
import { initializeAuth, inMemoryPersistence, connectAuthEmulator, GoogleAuthProvider,
  signInWithCredential } from "/sdk/firebase-auth.js";
import { collection, doc, initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  connectFirestoreEmulator, deleteDoc as remove, onSnapshot as listen } from "/sdk/firebase-firestore.js";
export { getDocs, setDoc, writeBatch } from "/sdk/firebase-firestore.js";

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
export async function login(name) {
  const credential = GoogleAuthProvider.credential(JSON.stringify({
    sub: name, email: name + "@example.invalid", email_verified: true,
  }));
  return (await signInWithCredential(auth, credential)).user;
}

// Hold actual SDK callbacks at the application boundary for deterministic races.
export const gate = { hold: false, queue: [], ack: null, started: 0, finished: 0 };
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
