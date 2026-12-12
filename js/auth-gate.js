// The front door. The app stays behind an opaque overlay (html.is-locked) until
// Firebase reports a signed-in Google account, and only the owner's address gets
// through. This gate is convenience, not security: what actually protects the
// data is the Firestore rule, which checks request.auth.token.email.
import {
  ALLOWED_EMAIL,
  auth,
  configured,
  getRedirectResult,
  onAuthStateChanged,
  provider,
  signInWithPopup,
  signInWithRedirect,
  signOut,
} from "./firebase.js";
import { saveFirebaseKey } from "./firebase-config.js";
import { startSync, stopSync } from "./sync.js";

const $ = (id) => document.getElementById(id);

const COPY = {
  locked: {
    title: "Second Brain",
    sub: "Private index. One Google account opens it.",
  },
  denied: {
    title: "Private — Access Denied",
    sub: "This index belongs to one person. That account is not it.",
  },
};

let unlocked = false;
let denied = false;

function say(text, tone = "") {
  const note = $("lock-note");
  if (!note) return;
  note.textContent = text;
  note.dataset.tone = tone;
}

function setHeading(state) {
  const copy = COPY[state];
  if ($("lock-title")) $("lock-title").textContent = copy.title;
  if ($("lock-sub")) $("lock-sub").textContent = copy.sub;
}

function showLocked() {
  denied = false;
  setHeading("locked");
  $("lock-setup").hidden = !configured ? false : true;
  $("lock-signin").hidden = !configured;
  $("lock-retry").hidden = true;
  if ($("lock-signin")) $("lock-signin").disabled = false;
  say(
    configured
      ? "Signed in once, this device stays signed in."
      : "One-time setup: paste your Firebase web API key below.",
    ""
  );
}

function showDenied(address) {
  denied = true;
  setHeading("denied");
  $("lock-setup").hidden = true;
  $("lock-signin").hidden = true;
  $("lock-retry").hidden = false;
  say(`Signed out of ${address}. Use the button to try another account.`, "warn");
}

function lockBackground() {
  for (const element of document.querySelectorAll(".app, nav, #fab, .sheet-layer")) {
    element.setAttribute("inert", "");
  }
}

function unlockBackground() {
  for (const element of document.querySelectorAll("[inert]")) {
    element.removeAttribute("inert");
  }
}

function awaitRedirect() {
  if (!auth) return;
  getRedirectResult(auth).catch((error) => {
    const code = error?.code ?? "";
    if (code === "auth/unauthorized-domain") {
      say("This domain is not in Firebase → Authentication → Authorized domains yet.", "warn");
    } else if (code) {
      say(`Google sign-in failed: ${code}`, "warn");
    }
  });
}

async function signIn() {
  if (!auth || !provider) return;
  const button = $("lock-signin");
  if (button) button.disabled = true;
  say("Opening Google…");
  try {
    await signInWithPopup(auth, provider);
  } catch (error) {
    const code = error?.code ?? "";
    if (code === "auth/popup-blocked" || code === "auth/operation-not-supported-in-this-environment") {
      say("Opening Google in this tab…");
      await signInWithRedirect(auth, provider).catch((redirectError) => {
        say(`Google sign-in failed: ${redirectError?.code ?? redirectError?.message ?? "unknown"}`, "warn");
        if (button) button.disabled = false;
      });
      return;
    }
    if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") {
      say("Sign-in cancelled.");
    } else if (code === "auth/unauthorized-domain") {
      say("Add this domain in Firebase → Authentication → Authorized domains.", "warn");
    } else if (code === "auth/network-request-failed") {
      say("No connection to Google. Try again when you are online.", "warn");
    } else if (code === "auth/invalid-api-key" || code === "auth/api-key-not-valid") {
      say("That API key was refused. Paste the Firebase web API key again below.", "warn");
      $("lock-setup").hidden = false;
    } else {
      say(`Google sign-in failed: ${code || error?.message || "unknown"}`, "warn");
    }
    if (button) button.disabled = false;
  }
}

function handOver(user, onSignedIn) {
  unlocked = true;
  document.documentElement.classList.remove("is-locked");
  const lock = $("lock");
  if (lock) lock.setAttribute("aria-hidden", "true");
  unlockBackground();
  document.title = "Second Brain — Night Index";

  try {
    onSignedIn(user);
  } catch (error) {
    console.error(error);
  }
  startSync(user).catch((error) => console.warn("[sync] start failed:", error?.code ?? error?.message ?? error));

  const main = document.getElementById("view");
  if (main) main.focus?.({ preventScroll: true });
}

export function startGate({ onSignedIn }) {
  window.__sbGate = true;
  lockBackground();

  if ($("lock-signin")) $("lock-signin").addEventListener("click", signIn);
  if ($("lock-retry")) {
    $("lock-retry").addEventListener("click", () => {
      showLocked();
      signIn();
    });
  }
  if ($("lock-setup")) {
    $("lock-setup").addEventListener("submit", (event) => {
      event.preventDefault();
      const key = String($("lock-key")?.value ?? "").trim();
      if (!key) {
        say("Paste the key first.", "warn");
        return;
      }
      saveFirebaseKey(key);
      say("Key saved. Reloading…");
      location.reload();
    });
  }

  if (!configured) {
    showLocked();
    return;
  }

  showLocked();
  say("Checking sign-in…");
  awaitRedirect();

  onAuthStateChanged(auth, async (user) => {
    if (!user) {
      if (unlocked) {
        unlocked = false;
        stopSync();
        location.reload();
        return;
      }
      if (!denied) showLocked();
      return;
    }

    const address = String(user.email ?? "").toLowerCase();
    if (address !== ALLOWED_EMAIL) {
      showDenied(address);
      await signOut(auth).catch(() => {});
      return;
    }
    handOver(user, onSignedIn);
  });
}
