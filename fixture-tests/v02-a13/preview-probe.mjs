import {watchCompatibility} from "/js/version-check.js";
import * as store from "/js/store.js";
import * as sync from "/js/sync.js";
import {auth, login} from "/adapter.mjs";
import {previewBackup, recheckBackupPreview} from "/js/backup-preview.js";
import {createBackup, emptyPending} from "/backup-corrections/backup-format.mjs";
if (location.hostname !== "127.0.0.1" || location.pathname !== "/rules.html")
  throw Error("Isolated fixture required");
let user, preview, policyStart, policyWatch, policyNext, starts = 0;
export async function start(name="stage8j4") {
  user = await login(name);
  if (!(await store.authorizeLocalOwner(user)).ok) throw Error("Ownership denied");
  localStorage.setItem("sb:v1:seeded", "1");
  store.boot();
  // Synthetic live policy drives the same compatibility watcher used by the gate.
  policyWatch = watchCompatibility({
    uid:user.uid,
    listen:next => { policyNext=next; next({exists:()=>true,data:()=>({}),metadata:{fromCache:false,hasPendingWrites:false}}); return ()=>{}; },
    start:grant=> { starts++; policyStart = sync.startSync(user,grant); }, pause:()=>sync.stopSync(), report:()=>{}
  });
  window.addEventListener("sb:resume-compatible-sync", event => {
    if (event.detail?.uid === user.uid) policyWatch.resume();
  });
  await policyStart;
  store.save({id:"preview-base",type:"movie",title:"Synthetic base"});
}
export function ready() {
  return sync.syncStatus() === "synced" && store.pendingSyncIds().length === 0;
}
export async function checkPreview(secret = false) {
  const state = store.captureBackupLocalState(user.uid);
  const at = new Date().toISOString();
  const extra = {id:"preview-extra",type:"movie",title:"Synthetic addition",
    content:"",createdAt:at,updatedAt:at,tags:[],links:[],rev:1,
    meta:secret ? {apiKey:"synthetic-secret"} : {}};
  const nodes = [...state.nodes,extra];
  const high = Math.max(state.revisionHighWater,0,...nodes.flatMap(n => [n.rev ?? 0,...Object.values(n.fr ?? {})]));
  const backup = await createBackup({backupId:"synthetic-preview", exportedAt:new Date().toISOString(),
    accountScope:user.uid, scope:"account", markerCoverage:"complete", syncState:"settled",
    data:{nodes, deletionMarkers:state.deletionMarkers,
      pending:{...emptyPending(),pendingUpsertIds:[]}, revisionHighWater:high}});
  const result = await previewBackup(JSON.stringify(backup),user);
  if (!secret) preview = result;
  return {additions:result.publicationCandidates.map(x => x.id),
    blockers:result.globalBlockers, unchanged:result.unchanged.length};
}
export async function recheck() {
  const result = await recheckBackupPreview(preview,user);
  return {approved:result.approved, stale:result.stale, reasons:result.reasons ?? [],
    publicationAllowedHere:result.publicationAllowedHere};
}
export function change() { store.save({id:"preview-base",type:"movie",title:"Changed locally"}); }
export async function refusal() {
  sync.stopSync();
  store.save({id:"refusal",type:"note",title:"Keep this record"});
  const original = Storage.prototype.setItem;
  let removed;
  try {
    Storage.prototype.setItem = function(key,value) {
      if (key === "sb:v1:nodes") throw new DOMException("Synthetic quota","QuotaExceededError");
      return original.call(this,key,value);
    };
    removed = store.remove("refusal");
  } finally { Storage.prototype.setItem = original; }
  const op = store.deletionOperation("refusal")?.opId;
  const held = removed === false && !!op && !!store.get("refusal") &&
    !store.canReloadForUpdate() && !store.flushableDeletes().includes("refusal");
  store.closeStore();
  await store.waitForWriterRelease();
  if (!(await store.authorizeLocalOwner(user)).ok) throw Error("Reauthorization failed");
  store.boot();
  return held && !!store.get("refusal") && store.deletionOperation("refusal")?.opId === op &&
    !store.canReloadForUpdate() && !store.flushableDeletes().includes("refusal");
}


export async function revokedPreview() {
  const before=starts;
  policyNext({exists:()=>true,data:()=>({minClientVersion:9999}),metadata:{fromCache:false,hasPendingWrites:false}});
  await checkPreview();
  return starts === before && policyWatch.resume() === false;
}


// Exercise the actual Settings click handler and feed its downloaded bytes to preview.
export async function settingsRoundTrip() {
  let renderSettings; try { ({renderSettings} = await import("/js/views/settings.js")); } catch { throw Error("settings-module"); }
  const view = document.createElement("div");
  document.body.appendChild(view);
  const create = URL.createObjectURL, click = HTMLAnchorElement.prototype.click;
  let blob;
  try {
    URL.createObjectURL = value => { blob=value; return create.call(URL,value); };
    HTMLAnchorElement.prototype.click = function() {
      if (!this.download) return click.call(this);
    };
    try { renderSettings(view); } catch { throw Error("settings-render"); }
    const button=view.querySelector("#export-backup");
    button.click();
    const until=Date.now()+60000;
    while (button.disabled && Date.now()<until) await new Promise(r=>setTimeout(r,50));
    if (button.disabled) throw Error("settings-timeout");
    if (!blob) {
      try { await (await import("/js/backup-export.js")).exportSettingsBackup(); }
      catch (error) {
        const codes = {"Local storage requires attention":"storage", "Local snapshot changed":"snapshot",
          "Server evidence unavailable":"server", "Export authority changed":"authority",
          "Backup export refused: credentials detected":"secrets",
          "Backup export refused: unsupported records present":"unsupported"};
        throw Error("settings-" + (codes[error?.message] || "validation"));
      }
      throw Error("settings-download");
    }
    const text=await blob.text();
    const envelope=JSON.parse(text);
    const result=await previewBackup(text,user);
    const approval=await recheckBackupPreview(result,user);
    return {version:envelope.version, scope:envelope.manifest.scope,
      coverage:envelope.manifest.markerCoverage, unchanged:result.unchanged.length,
      additions:result.publicationCandidates.length, publication:approval.publicationAllowedHere, approved:approval.approved};
  } finally {
    URL.createObjectURL=create;
    HTMLAnchorElement.prototype.click=click;
    view.remove();
  }
}

let highRevision, highFieldRevision;
function offlineFlag() {
  Object.defineProperty(navigator,"onLine",{configurable:true,value:false});
  return () => { delete navigator.onLine; };
}
export function seedExportDeletion() {
  store.save({id:"export-delete",type:"note",title:"Synthetic synced deletion"});
}
export async function offlineDeletionExport() {
  const {db,disableNetwork,enableNetwork} = await import("/adapter.mjs");
  const {exportSettingsBackup} = await import("/js/backup-export.js");
  const {decodeBackup,canonicalJSON} = await import("/backup-corrections/backup-format.mjs");
  if (sync.syncStatus() !== "synced" || !store.get("export-delete")) throw Error("deletion-setup");
  await disableNetwork(db); // Real SDK network suspension; browser online flag is injected.
  const restore = offlineFlag();
  try {
    if (!store.remove("export-delete")) throw Error("deletion-write");
    const op = store.deletionOperation("export-delete");
    const queued = store.pendingSyncIds();
    if (!op?.opId || !queued.includes("export-delete")) throw Error("deletion-not-queued");
    const {json} = await exportSettingsBackup(user);
    const {data} = await decodeBackup(json);
    const after = store.deletionOperation("export-delete");
    return data.pending.deletedIds.includes("export-delete")
      && !data.pending.pendingUpsertIds.includes("export-delete")
      && canonicalJSON(data.pending.deletionOps["export-delete"]) === canonicalJSON(op)
      && canonicalJSON(after) === canonicalJSON(op)
      && JSON.stringify(store.pendingSyncIds()) === JSON.stringify(queued)
      && !store.get("export-delete") && !data.nodes.some(n=>n.id==="export-delete");
  } finally { restore(); await enableNetwork(db); }
}
export function seedExportRevision() {
  store.save({id:"export-revision",type:"note",title:"Synthetic revision"});
}
export async function sendHighRevision() {
  const {nodeDocument} = await import("/adapter.mjs");
  const {setDoc} = await import("/sdk/firebase-firestore.js");
  const node=store.get("export-revision");
  const counter=Number(localStorage.getItem("sb:v1:rev-seq") ?? 0);
  highRevision=Math.max(counter,node.rev ?? 0)+100;
  highFieldRevision=highRevision+1;
  const at=new Date(Date.now()+1000).toISOString();
  await setDoc(nodeDocument(user.uid,node.id),{...node,deleted:false,title:"Synthetic remote revision",
    updatedAt:at,rev:highRevision,fr:{...node.fr,title:highFieldRevision},fm:{...node.fm,title:at}});
}
export function highRevisionReceived() {
  return store.get("export-revision")?.fr?.title === highFieldRevision && sync.syncStatus() === "synced";
}
export async function offlineRevisionExport() {
  const {db,disableNetwork,enableNetwork} = await import("/adapter.mjs");
  const {exportSettingsBackup} = await import("/js/backup-export.js");
  const {decodeBackup,canonicalJSON} = await import("/backup-corrections/backup-format.mjs");
  await disableNetwork(db);
  const restore=offlineFlag();
  sync.stopSync();
  try {
    store.closeStore(); await store.waitForWriterRelease();
    if (!(await store.authorizeLocalOwner(user)).ok) throw Error("offline-owner");
    store.boot();
    const before=store.get("export-revision");
    const counter=localStorage.getItem("sb:v1:rev-seq");
    if (before?.rev !== highRevision || before?.fr?.title !== highFieldRevision) return false;
    const {json}=await exportSettingsBackup(user);
    const {data}=await decodeBackup(json);
    const archived=data.nodes.find(n=>n.id==="export-revision");
    return data.revisionHighWater >= highFieldRevision
      && canonicalJSON(archived) === canonicalJSON(before)
      && localStorage.getItem("sb:v1:rev-seq") === counter;
  } finally {
    restore(); await enableNetwork(db);
    if (policyWatch.resume()) await policyStart;
  }
}

export async function serverSeedReady(id) {
  if (sync.syncStatus() !== "synced" || !store.get(id)) return false;
  try {
    const {nodeDocument} = await import("/adapter.mjs");
    const {getDocFromServer} = await import("/sdk/firebase-firestore.js");
    const {sameLiveRecord} = await import("/backup-corrections/backup-plan.mjs");
    const doc=await getDocFromServer(nodeDocument(user.uid,id));
    return doc.exists() && sameLiveRecord(store.get(id),doc.data());
  } catch { return false; }
}
export async function deletionSettled() {
  return sync.syncStatus() === "synced" && !store.deletionOperation("export-delete")
    && !store.pendingSyncIds().includes("export-delete");
}
