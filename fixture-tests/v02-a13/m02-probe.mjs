// Disposable browser fixture, synthetic identities and loopback SDK only.
import {fixturePolicy} from "/sync-policy.mjs";
import * as store from "/js/store.js";
import * as sync from "/js/sync.js";
import {db, login, disableNetwork, enableNetwork, gate, nodeDocument, deletionDocument} from "/adapter.mjs";
import {injectFailure, replayOld, subscriptions, loseNextWriteAck, ackLost} from "/m02-firebase.mjs";
import {getDocFromServer} from "/sdk/firebase-firestore.js";
if (location.hostname !== "127.0.0.1" || location.pathname !== "/rules.html")
  throw Error("Isolated fixture required");
let user, backup, baseline;
export async function start() {
  user = await login("stage8i");
  if (!(await store.authorizeLocalOwner(user)).ok) throw Error("Fixture ownership denied");
  localStorage.setItem("sb:v1:seeded", "1");
  localStorage.setItem("sb:v1:sync-owner", user.uid);
  store.boot();
  await sync.startSync(user,fixturePolicy(user.uid));
}
export function state(id) {
  return {status: sync.syncStatus(), title: store.get(id)?.title ?? null,
    deleting: store.pendingDeletes().includes(id), restoring: store.isRestoring(id),
    subscriptions: subscriptions(), started: gate.started, finished: gate.finished,
    held: gate.queue.length};
}
export function save(id, title) {
  store.save({...store.get(id), id, type: "movie", title, meta: {}});
}
export function remember() { backup = JSON.parse(JSON.stringify(store.exportData())); }
export function remove(id) { store.remove(id); }
export function restore() { store.importData(backup); }
export async function disconnect() {
  await disableNetwork(db); // Real SDK network suspension, synthetic browser event.
  window.dispatchEvent(new Event("offline"));
}
export async function reconnect() { await enableNetwork(db); }
export function fail(kind) { gate.hold = true; injectFailure(kind); }
export function stale(kind) { replayOld(kind); }
export function releaseSnapshots() {
  gate.hold = false;
  for (const deliver of gate.queue.splice(0)) deliver();
}
export function pauseAck() {
  baseline = gate.finished;
  gate.ack = Promise.withResolvers();
}
export function ackHeld() { return !!gate.ack && gate.finished > baseline; }
export function releaseAck() { gate.ack?.resolve(); gate.ack = null; }
export async function remote(id) {
  const [node, marker] = await Promise.all([
    getDocFromServer(nodeDocument(user.uid, id)),
    getDocFromServer(deletionDocument(user.uid, id))
  ]);
  return {title: node.exists() ? node.data().title : null,
    rev: node.exists() ? node.data().rev : null,
    marker: marker.exists() ? marker.data().state : null,
    revisions: marker.exists() ? marker.data().revisions.length : 0};
}
export function loseAck() { loseNextWriteAck(); }
export function lostAck() { return ackLost(); }
let heldAuthority = null;
export async function suspend() {
  if (heldAuthority) return sync.inspectSynchronizationSettlement(user);
  const result = await sync.suspendSynchronization(user);
  heldAuthority = result.authority;
  return result;
}
export async function resumeSettlement() {
  const result = await sync.retrySynchronizationSettlement(user, heldAuthority);
  if (result.released) heldAuthority = null;
  return result;
}
export function retryAutomatic() { return sync.retryAutomaticSynchronization(user); }
const requests = [];
export async function requestSuspension() {
  const result = await sync.suspendSynchronization(user);
  requests.push(result.authority);
  return requests.length - 1;
}
export function releaseSuspension(index, wrong = false) {
  const authority = requests[index];
  return sync.retrySynchronizationSettlement(user, wrong ? {...authority, token:"wrong"} : authority);
}
export async function openWriter() {
  user = await login("stage8j-writer");
  const result = await store.authorizeLocalOwner(user);
  if (!result.ok) return result.reason;
  localStorage.setItem("sb:v1:seeded","1");
  store.boot();
  return "writer";
}
export function previewTitles() { return store.readOnlyTitles(user.uid).map(n=>n.id); }
export function writerSeed() {
  store.save({id:"X",type:"note",title:"Offline X"});
  const set=Storage.prototype.setItem;
  try {
    Storage.prototype.setItem=function(k,v) {
      if(k==="sb:v1:nodes") throw new DOMException("Synthetic quota","QuotaExceededError");
      return set.call(this,k,v);
    };
    return store.saveDetailed({id:"draft",type:"note",title:"Synthetic draft"}).draftStored;
  } finally { Storage.prototype.setItem=set; }
}
export function writerFinish() {
  if (!store.get("X") || !store.pendingDrafts().some(d=>d.id==="draft")) return false;
  store.save({id:"Y",type:"note",title:"Offline Y"});
  return true;
}
export function closeWriter() { sync.stopSync(); store.closeStore(); }
export function staleWriteDenied() {
  try { store.save({id:"stale",type:"note",title:"Stale"}); return false; } catch { return true; }
}
export function pending(id) { return store.pendingSyncIds().includes(id) || store.pendingDeletes().includes(id); }
export function stop() { sync.stopSync(); store.closeStore(); }
