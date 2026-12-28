// The front door. The app stays behind an opaque overlay (html.is-locked) until
// Firebase reports a signed-in Google account, and only the owner's address gets
// through. This gate is convenience, not security: what actually protects the
// data is the Firestore rule, which checks request.auth.token.email.
import {
  ALLOWED_EMAIL,
  auth,
  configured,
  db,
  doc,
  onSnapshot,
  getRedirectResult,
  onAuthStateChanged,
  provider,
  signInWithPopup,
  signInWithRedirect,
  signOut,
} from "./firebase.js";
import { saveFirebaseKey } from "./firebase-config.js";
import { startSync, stopSync, requestSynchronizationSuspension, inspectSynchronizationSettlement, retrySynchronizationSettlement, requestCompatibleSyncResume, captureRecoverySettlementInspection } from "./sync.js";
import { allowSyncConnectionRetry, isFirestoreQuotaError, pauseSyncConnection,
  restoreSyncConnectionPause, syncConnectionPause, syncStatus } from "./sync.js";
import { captureLocalOwner, captureRecoveryDurableSnapshot } from "./store.js";
import { generation, withExclusiveStorageAccess } from "./storage-coordination.js";
import { withControlledRecoveryHandoff } from "../recovery-corrections/recovery-handoff.mjs";
import { authorizeLocalOwner, closeStore, flush, canReloadForUpdate, hasLocalOwner, readOnlyTitles, waitForWriterRelease, LOCAL_OWNER_KEY } from "./store.js";
import { GENERATION_KEY } from "./storage-coordination.js";
import { watchCompatibility } from "./version-check.js";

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
let authGeneration = 0;
let ownershipBlocked = false;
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

let endPolicy;
let writerUid = null, readerUid = null, requestId = null;
let writerChannel = null;
try { if (typeof BroadcastChannel === "function") writerChannel = new BroadcastChannel("second-brain-writer-transfer-v1"); } catch {}
function removeReader() {
  readerUid = null; requestId = null;
  document.getElementById("writer-readonly")?.remove();
}
function showReader(user) {
  const titles = readOnlyTitles(user.uid);
  const pendingRequest = requestId;
  removeReader();
  requestId = pendingRequest;
  readerUid = user.uid;
  showLocked();
  $("lock-signin").hidden = true;
  $("lock-retry").hidden = true;
  say("Read-only tab. Another tab owns write access.", "warn");
  const panel = document.createElement("section");
  panel.id = "writer-readonly";
  const heading = document.createElement("h2");
  heading.textContent = "Read-only titles";
  panel.append(heading);
  const list = document.createElement("ul");
  for (const title of titles) {
    const item = document.createElement("li");
    item.textContent = title.title;
    list.append(item);
  }
  panel.append(list);
  const request = document.createElement("button");
  request.type = "button"; request.textContent = "Request writer takeover";
  request.addEventListener("click", () => {
    if (!writerChannel) { say("Close the writer tab, then retry writer access.", "warn"); return; }
    requestId = crypto.randomUUID();
    writerChannel.postMessage({type:"request", uid:readerUid, id:requestId});
    say("Takeover requested. The writer must approve.", "warn");
  });
  const retry = document.createElement("button");
  retry.type = "button"; retry.textContent = "Retry writer access";
  retry.addEventListener("click", () => {
    sessionStorage.removeItem("sb:writer-yielded");
    location.reload();
  });
  panel.append(request, retry);
  $("lock").append(panel);
}
writerChannel?.addEventListener("message", async event => {
  const msg = event.data;
  if (!msg || typeof msg.id !== "string") return;
  if (msg.type === "released" && readerUid === msg.uid && requestId === msg.id) {
    sessionStorage.removeItem("sb:writer-yielded");
    location.reload();
    return;
  }
  if (msg.type !== "request" || !unlocked || writerUid !== msg.uid || !hasLocalOwner()) return;
  if (!window.confirm("Another tab requests write access. Save or close open editors before releasing this tab.")) return;
  try {
    if (!window.dispatchEvent(new Event("sb:before-update", {cancelable:true})) ||
        !flush() || !canReloadForUpdate()) return;
    sessionStorage.setItem("sb:writer-yielded", writerUid);
    if (sessionStorage.getItem("sb:writer-yielded") !== writerUid) return;
    lockAccount();
    await waitForWriterRelease();
    writerChannel.postMessage({type:"released", uid:msg.uid, id:msg.id});
    location.reload();
  } catch { say("Writer access could not be safely released.", "warn"); }
});

function endSession() {
  endPolicy?.();
  endPolicy = null;
  stopSync();
}
window.addEventListener("sb:pause-for-update", endSession);
window.addEventListener("sb:sync-connection-paused", event => {
  if (event.detail?.uid !== writerUid) return;
  endPolicy?.();
  endPolicy = null;
});
window.addEventListener("sb:retry-sync-connection", () => {
  const user = auth?.currentUser;
  if (!unlocked || user?.uid !== writerUid || endPolicy || !allowSyncConnectionRetry(writerUid)) return;
  startPolicy(user);
});
window.addEventListener("sb:resume-compatible-sync", event => {
  const uid = event.detail?.uid;
  if (unlocked && uid && writerUid === uid && auth?.currentUser?.uid === uid && hasLocalOwner(uid))
    endPolicy?.resume?.();
});
function lockAccount() {
  recoverySession = null;
  writerUid = null;
  removeReader();
  endSession();
  closeStore();
  unlocked = false;
  document.documentElement.classList.add("is-locked");
  lockBackground();
  window.dispatchEvent(new Event("sb:account-locked"));
}
window.addEventListener("storage", event => {
  if (readerUid) {
    try { showReader({uid:readerUid}); }
    catch { removeReader(); showLocked(); say("Local ownership changed.", "warn"); }
    return;
  }
  if (unlocked && (event.key === LOCAL_OWNER_KEY || event.key === GENERATION_KEY || event.key === null) && !hasLocalOwner()) {
    authGeneration++;
    lockAccount();
    ownershipBlocked = true;
    showLocked();
    $("lock-retry").hidden = false;
    say("Local ownership changed. Keep this browser's data and reload to review.", "warn");
  }
});

// Release the shared lease when a page is suspended. A BFCache restore must
// reauthorize and reread storage before any writer can resume.
let suspended = false;
window.addEventListener("pagehide", () => {
  recoverySession = null;
  if (!unlocked) return;
  try { if (!flush()) return; } catch { return; }
  suspended = true;
  lockAccount();
});
window.addEventListener("pageshow", event => {
  if (event.persisted && suspended) location.reload();
});

function startPolicy(user) {
  if (restoreSyncConnectionPause(user)) return;
  const owns = captureLocalOwner(user.uid);
  endPolicy = watchCompatibility({
    uid:user.uid,
    current:()=>unlocked && writerUid === user.uid && auth?.currentUser?.uid === user.uid && owns(),
    listen: (next, error) => onSnapshot(doc(db, "appMeta", "compatibility"),
      { includeMetadataChanges: true }, next, error),
    start: grant => startSync(user,grant).catch(() => console.warn("[sync] start failed")),
    pause: () => {
      if (!["quota-paused", "reconnect-paused"].includes(syncStatus())) stopSync();
    },
    onError(error) {
      if (!isFirestoreQuotaError(error) && !syncConnectionPause(user.uid)) return false;
      pauseSyncConnection(user.uid, isFirestoreQuotaError(error) ? "quota-paused" : "reconnect-paused");
      return true;
    },
    report: status => window.dispatchEvent(new CustomEvent("sb:compatibility", { detail: status })),
  });
}

function handOver(user, onSignedIn) {
  endSession();
  try {
    onSignedIn(user);
  } catch {
    say("Could not safely open local records. Keep this browser's data and retry after checking storage.", "warn");
    return;
  }
  writerUid = user.uid;
  unlocked = true;
  document.documentElement.classList.remove("is-locked");
  const lock = $("lock");
  if (lock) lock.setAttribute("aria-hidden", "true");
  unlockBackground();
  document.title = "Second Brain — Night Index";
  startPolicy(user);
  const main = document.getElementById("view");
  if (main) main.focus?.({ preventScroll: true });
}

export function startGate({ onSignedIn }) {
  window.__sbGate = true;
  lockBackground();

  if ($("lock-signin")) $("lock-signin").addEventListener("click", signIn);
  if ($("lock-retry")) {
    $("lock-retry").addEventListener("click", () => {
      if (ownershipBlocked) {
        signOut(auth).catch(() => say("Could not sign out. Retry.", "warn"));
        return;
      }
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
    const generation = ++authGeneration;
    const wasUnlocked = unlocked;
    lockAccount();
    ownershipBlocked = false;
    if (!user) {
      if (wasUnlocked) {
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
    if (sessionStorage.getItem("sb:writer-yielded") === user.uid) {
      try { showReader(user); } catch { showLocked(); say("Read-only access unavailable.", "warn"); }
      return;
    }
    const result = await authorizeLocalOwner(user);
    if (generation === authGeneration && !result.ok && result.reason === "writer-busy") {
      try { showReader(user); } catch { showLocked(); say("Read-only access unavailable.", "warn"); }
      return;
    }
    if (generation !== authGeneration) return;
    if (!result.ok) {
      ownershipBlocked = true;
      showLocked();
      $("lock-signin").hidden = true;
      $("lock-retry").hidden = false;
      say(result.reason === "account-mismatch"
        ? "This browser's records belong to a different account. Use the original account."
        : result.reason === "legacy-ownership-unknown"
          ? "Legacy records have no verified owner. Keep this browser's data for reviewed recovery."
          : "Local ownership could not be verified. Keep this browser's data and retry.", "warn");
      return;
    }
    handOver(user, onSignedIn);
  });
}

let recoverySession = null;

// No UI invokes this entry point. The existing architecture has no independent
// legacy-retirement attestation, so the trusted host refuses handoff today.
// A future reviewed integration must supply that contract here, never from UI.
export async function withControlledRecoveryInspection(task) {
  const uid = writerUid;
  if (!uid || !unlocked || auth?.currentUser?.uid !== uid || !hasLocalOwner(uid) ||
      !endPolicy?.authorized(uid) || typeof task !== "function") throw Error("Verified recovery session required");
  const token = {}, epoch = authGeneration;
  recoverySession = token;
  const current = () => recoverySession === token && authGeneration === epoch &&
    auth?.currentUser?.uid === uid;
  try {
    return await withControlledRecoveryHandoff({
      uid,current,readOwnerRaw:()=>localStorage.getItem(LOCAL_OWNER_KEY),
      verifyLegacyRetirement:async()=>false,
      suspend:()=>requestSynchronizationSuspension({uid}),
      settle:()=>inspectSynchronizationSettlement({uid}),
      canRelease:()=>hasLocalOwner(uid) &&
        window.dispatchEvent(new Event("sb:before-update",{cancelable:true})) && canReloadForUpdate(),
      captureSnapshot:()=>captureRecoveryDurableSnapshot(uid),
      captureSettlement:()=>captureRecoverySettlementInspection(uid,current),
      releaseWriter:()=>{ lockAccount(); recoverySession = token; },
      waitForRelease:waitForWriterRelease,
      coordination:{generation,withExclusiveStorageAccess},
      abortSuspension:async authority=>{
        const result = await retrySynchronizationSettlement({uid},authority);
        if (result.released && result.remaining.length === 0) requestCompatibleSyncResume({uid});
      }
    },task);
  } finally { if (recoverySession === token) recoverySession = null; }
}
