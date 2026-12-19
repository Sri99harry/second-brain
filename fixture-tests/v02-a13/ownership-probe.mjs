// Loopback-only fixture. All identities and records are synthetic.
import {fixturePolicy} from "/sync-policy.mjs";
import * as store from "/js/store.js";
import * as sync from "/js/sync.js";
import {auth, db, login, disableNetwork, enableNetwork, nodesCollection,
  deletionsCollection, nodeDocument, deletionDocument} from "/adapter.mjs";
import {getDocsFromServer, getDocFromServer} from "/sdk/firebase-firestore.js";
if (location.hostname !== "127.0.0.1" || location.pathname !== "/rules.html")
  throw Error("Isolated fixture required");
let original, operation, saved, draft;
const keys = ["local-owner-v1","sync-owner","nodes","deleted","deletion-ops",
  "restorations","restoration-revisions","restoration-conflicts","write-drafts",
  "sync-acks","rev-seq","restore-ids"];
function snapshot() {
  return JSON.stringify(keys.map(k => [k, localStorage.getItem("sb:v1:" + k)]));
}
function denied(fn) {
  try { fn(); return false; } catch { return true; }
}
export async function start() {
  original = await login("stage8j1-a");
  if (!(await store.authorizeLocalOwner(original)).ok) throw Error("Ownership denied");
  localStorage.setItem("sb:v1:seeded", "1");
  store.boot();
  await sync.startSync(original,fixturePolicy(original.uid));
}
export function seed() {
  store.save({id:"j1-delete", type:"note", title:"Synthetic deletion"});
}
export function settled() { return sync.syncStatus() === "synced"; }
export async function seededOnServer() {
  return (await getDocFromServer(nodeDocument(original.uid, "j1-delete"))).exists();
}
export async function queueOffline() {
  await disableNetwork(db);
  window.dispatchEvent(new Event("offline"));
  store.remove("j1-delete");
  store.save({id:"j1-pending", type:"note", title:"Synthetic pending"});
  const set = Storage.prototype.setItem;
  let failure;
  try {
    Storage.prototype.setItem = function(k,v) {
      if (k === "sb:v1:nodes") throw new DOMException("Synthetic quota", "QuotaExceededError");
      return set.call(this,k,v);
    };
    failure = store.saveDetailed({id:"j1-draft", type:"note", title:"Synthetic draft"});
  } finally { Storage.prototype.setItem = set; }
  operation = store.deletionOperation("j1-delete")?.opId;
  draft = store.pendingDrafts().some(d => d.id === "j1-draft");
  saved = snapshot();
  return Boolean(operation && draft && !failure.ok && failure.draftStored
    && store.pendingDeletes().includes("j1-delete") && store.pendingSyncIds().includes("j1-pending"));
}
export async function mismatch() {
  sync.stopSync(); store.closeStore();
  await enableNetwork(db);
  const other = await login("stage8j1-b");
  const result = await store.authorizeLocalOwner(other);
  const bootDenied = denied(() => store.boot());
  const readDenied = denied(() => store.all());
  await sync.startSync(other,fixturePolicy(other.uid));
  const [nodes, markers] = await Promise.all([
    getDocsFromServer(nodesCollection(other.uid)),
    getDocsFromServer(deletionsCollection(other.uid))
  ]);
  return !result.ok && result.reason === "account-mismatch" && bootDenied && readDenied
    && snapshot() === saved && nodes.empty && markers.empty;
}
export async function prepareReturn() {
  const user = await login("stage8j1-a");
  await disableNetwork(db);
  return user.uid === original.uid && auth.currentUser?.uid === original.uid;
}
export async function offlineBoot() {
  const user = auth.currentUser;
  if (!user || !(await store.authorizeLocalOwner(user)).ok) return false;
  store.boot();
  await sync.startSync(user,fixturePolicy(user.uid));
  return navigator.onLine === false && sync.syncStatus() !== "synced"
    && store.get("j1-pending")?.title === "Synthetic pending"
    && store.deletionOperation("j1-delete")?.opId === operation
    && store.pendingDrafts().some(d => d.id === "j1-draft");
}
export async function resume() { await enableNetwork(db); }
export async function reconciled() {
  if (sync.syncStatus() !== "synced") return false;
  const [node, deleted, marker] = await Promise.all([
    getDocFromServer(nodeDocument(original.uid, "j1-pending")),
    getDocFromServer(nodeDocument(original.uid, "j1-delete")),
    getDocFromServer(deletionDocument(original.uid, "j1-delete"))
  ]);
  return node.exists() && !deleted.exists() && marker.data()?.state === "deleted"
    && marker.data()?.revisions?.length === 1 && !store.pendingDeletes().includes("j1-delete")
    && store.pendingDrafts().some(d => d.id === "j1-draft");
}
export async function legacy() {
  const user = await login("stage8j1-legacy");
  // An unattributed legacy fixture, including an old sync-owner hint.
  localStorage.setItem("sb:v1:nodes", JSON.stringify([{id:"legacy",type:"note",title:"Synthetic"}]));
  localStorage.setItem("sb:v1:sync-owner", user.uid);
  localStorage.setItem("sb:v1:deleted", JSON.stringify(["legacy-delete"]));
  localStorage.setItem("sb:v1:deletion-ops", JSON.stringify({
    "legacy-delete": {opId:"legacy-op",status:"pending",lifecycle:"create"}
  }));
  const before = snapshot();
  const result = await store.authorizeLocalOwner(user);
  const blocked = denied(() => store.boot());
  await sync.startSync(user,fixturePolicy(user.uid));
  const [nodes, markers] = await Promise.all([
    getDocsFromServer(nodesCollection(user.uid)), getDocsFromServer(deletionsCollection(user.uid))
  ]);
  return !result.ok && result.reason === "legacy-ownership-unknown" && blocked
    && snapshot() === before && nodes.empty && markers.empty;
}
let testLease;
export async function lockStart() {
  const {acquireWriter} = await import("/js/storage-coordination.js");
  testLease = await acquireWriter();
  return !!testLease?.current();
}
export async function lockBlocked() {
  const {withExclusiveStorageAccess} = await import("/js/storage-coordination.js");
  try { await withExclusiveStorageAccess(() => true, () => {}); return false; }
  catch (error) { return /writers still active/.test(error.message); }
}
export function lockEnd() { testLease?.release(); testLease = null; }
// Isolated origin only: no synchronization or real account is involved.
export async function lockAvailable() {
  const {withExclusiveStorageAccess} = await import("/js/storage-coordination.js");
  try { return await withExclusiveStorageAccess(() => true, cap => cap.generation === 0); }
  catch (error) {
    if (/writers still active/.test(error.message)) return false;
    throw error;
  }
}
export async function fenceStart() {
  const result = await store.authorizeLocalOwner({uid:"synthetic-fence"});
  if (!result.ok) return false;
  localStorage.setItem("sb:v1:seeded", "1");
  store.boot();
  return !!store.save({id:"fence",type:"note",title:"Synthetic"});
}
export async function fenceInvalidate() {
  const {GENERATION_KEY} = await import("/js/storage-coordination.js");
  const before = localStorage.getItem("sb:v1:nodes");
  // Inject an out-of-protocol generation change to simulate a stale tab.
  localStorage.setItem(GENERATION_KEY, "1");
  const refused = denied(() => store.save({id:"stale",type:"note",title:"Synthetic"}));
  const result = refused && !store.hasLocalOwner()
    && localStorage.getItem("sb:v1:nodes") === before;
  store.closeStore();
  return result;
}
export function stop() { sync.stopSync(); store.closeStore(); }
