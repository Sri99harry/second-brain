// Public Firebase project identifiers — safe to commit and served to everyone.
// The apiKey is the one value Google uses to identify the project, and this repo
// is public, so it is kept on the device instead of in git: it is pasted once on
// the lock screen and stored in localStorage next to the other local-only keys.
const KEY_STORAGE = "sb:v1:firebase-key";

export function readFirebaseKey() {
  try {
    return String(localStorage.getItem(KEY_STORAGE) ?? "").trim();
  } catch {
    return "";
  }
}

export function saveFirebaseKey(value) {
  try {
    const clean = String(value ?? "").trim();
    if (clean) localStorage.setItem(KEY_STORAGE, clean);
    else localStorage.removeItem(KEY_STORAGE);
  } catch {
    /* storage blocked — the lock screen reports it */
  }
}

export const firebaseKey = readFirebaseKey();
export const hasFirebaseKey = Boolean(firebaseKey);

export const firebaseConfig = {
  apiKey: firebaseKey,
  authDomain: "me-vs-me-df8c2.firebaseapp.com",
  projectId: "me-vs-me-df8c2",
  storageBucket: "me-vs-me-df8c2.firebasestorage.app",
  messagingSenderId: "1044514141132",
  appId: "1:1044514141132:web:e6f1baab90367f30a32369",
};
