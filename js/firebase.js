// Firebase Web SDK, modular, from the CDN — no npm, no build step.
// The version is pinned on purpose: a floating major would one day break the
// copy the service worker keeps for a device that is offline.
import { initializeApp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
import {
  browserLocalPersistence,
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  setPersistence,
  signInWithPopup,
  signInWithRedirect,
  signOut,
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  getDocsFromServer,
  initializeFirestore,
  onSnapshot,
  persistentLocalCache,
  persistentMultipleTabManager,
  runTransaction,
  setDoc,
  writeBatch,
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { firebaseConfig, hasFirebaseKey } from "./firebase-config.js";

export const ALLOWED_EMAIL = "srih3601@gmail.com";

// Everything is created only once a key is on the device, so an unconfigured
// first visit shows the setup form instead of throwing during module load.
export const configured = hasFirebaseKey;
export const firebaseApp = configured ? initializeApp(firebaseConfig) : null;
export const auth = configured ? getAuth(firebaseApp) : null;

// Persistent cache is what makes an offline capture survive: the write queues in
// IndexedDB and lands in Firestore when the connection comes back.
export const db =
  configured && auth
    ? initializeFirestore(firebaseApp, {
        localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
      })
    : null;

export const provider = auth ? new GoogleAuthProvider() : null;
if (provider) provider.setCustomParameters({ prompt: "select_account" });

if (auth) {
  // Survive a closed tab: the session lives in IndexedDB, so the app opens
  // straight into the brain instead of asking Google again.
  setPersistence(auth, browserLocalPersistence).catch(() => {});
}

export function nodesCollection(uid) {
  return collection(db, "users", uid, "nodes");
}

export function nodeDocument(uid, id) {
  return doc(db, "users", uid, "nodes", id);
}

export function deletionsCollection(uid) {
  return collection(db, "users", uid, "deletions");
}

export function deletionDocument(uid, id) {
  return doc(db, "users", uid, "deletions", id);
}

export function userDocument(uid) {
  return doc(db, "users", uid);
}

export {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  getDocsFromServer,
  onAuthStateChanged,
  onSnapshot,
  getRedirectResult,
  runTransaction,
  setDoc,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  writeBatch,
};
