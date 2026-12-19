import {installTestLocks} from "./storage-lock-fixture.mjs";
// Run with: node --test --test-isolation=none fixture-tests/integration-v3-storage.test.mjs
// Pins the Stage 8F combined guarantees: V3 transaction/recovery contracts
// hold while storage-reliability primitives are the only persistence engine.
import test from "node:test";
import assert from "node:assert/strict";

const seen = new Set();
// The app resolves seed/util imports relative to the process cwd, matching
// how tests/*.test.mjs run from the repo root.

// Minimal localStorage stand-in with failure injection, kept local so the
// production failure-storage fixture stays untouched.
const disk = new Map();
let failFrom = null;
let failMode = null;
globalThis.localStorage = {
  getItem: k => (disk.has(k) ? disk.get(k) : null),
  setItem(k, v) {
    if (k === failFrom) throw new Error("refused " + k);
    if (failMode === "quota") throw Object.assign(new Error("quota exceeded"), { name: "QuotaExceededError" });
    if (failMode === "drop") return; // silent-drop storage
    disk.set(k, v);
  },
  removeItem(k) {
    if (failMode === "blocked") throw Object.assign(new Error("access denied"), { name: "SecurityError" });
    disk.delete(k);
  },
  key: i => [...disk.keys()][i] ?? null,
  get length() { return disk.size; },
};
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
globalThis.document = { addEventListener() {}, removeEventListener() {} };
globalThis.window = globalThis;
if (!Object.getOwnPropertyDescriptor(globalThis, "navigator")?.get) globalThis.navigator = { onLine: true };

// Each test imports its own store copy (?case=n busts the module cache) so
// the shared singleton state of --test-isolation=none cannot leak between
// cases.
async function freshStore(n) {
  installTestLocks();
  disk.set("sb:v1:local-owner-v1", JSON.stringify({version:1,state:"owned",uid:"fixture"}));
  const store = await import(`../js/store.js?case=${n}`);
  assert.ok((await store.authorizeLocalOwner({uid:"fixture"})).ok);
  return store;
}
function item(id, title = `T ${id}`) {
  return { id, title, type: "note", content: `Body of ${id}`, tags: [], createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", rev: 0 };
}
function fresh(n) {
  for (const k of [...disk.keys()]) disk.delete(k);
  disk.set("sb:v1:seeded","1");
  failFrom = null; failMode = null;
  return freshStore(n);
}
function snapshotNodes() {
  return JSON.parse(disk.get("sb:v1:nodes") ?? "[]");
}

test("a refused save mutates nothing in memory and never emits", async () => {
  const store = await fresh(1);
  store.boot();
  let emissions = 0;
  store.subscribe(() => { emissions++; });
  failMode = "quota";
  const result = store.saveDetailed(item("a"));
  assert.equal(result.ok, false);
  assert.equal(result.state, "failed");
  assert.ok(result.draftId, "failed save keeps a retryable draft");
  assert.equal(store.get("a"), null, "memory untouched");
  assert.equal(emissions, 0, "failed save must not emit");
  assert.equal(snapshotNodes().some(n => n.id === "a"), false, "disk untouched");
  assert.equal(store.recordState("a"), "failed");
  assert.match(store.failureInfo("a").code, /quota|payload-too-large/);
  // Retry without failure: same record id, strictly higher revision, emits once.
  failMode = null;
  const retry = store.retrySave(result.draftId);
  assert.equal(retry.ok, true);
  assert.equal(retry.node.id, "a");
  assert.equal(emissions, 1);
  // Saved locally and not yet uploaded: pending until sync acknowledges it.
  assert.equal(store.recordState("a"), "pending-sync");
});

test("a failed flush keeps staged edits, emits nothing and sync never sees them", async () => {
  const store = await fresh(2);
  store.boot();
  let emissions = 0;
  store.subscribe(() => { emissions++; });
  store.save(item("b"), { silent: true });
  assert.equal(store.get("b"), null, "silent save stays staged");
  assert.equal(store.recordState("b"), "staged");
  failMode = "drop"; // silent-drop storage passes setItem but fails read-back
  assert.equal(store.flush(), false);
  assert.equal(emissions, 0, "refused flush must not emit");
  assert.equal(store.get("b"), null);
  assert.equal(store.pendingSyncIds().includes("b"), false, "staged record is not queued for sync");
  failMode = null;
  assert.equal(store.flush(), true);
  assert.equal(emissions, 1);
  assert.ok(store.get("b"));
  assert.equal(store.pendingSyncIds().includes("b"), true);
});

test("markSynced refuses stale revisions and pending state survives", async () => {
  const store = await fresh(3);
  store.boot();
  store.save(item("c"));
  const rev = store.get("c").rev;
  assert.equal(store.markSynced("c", rev), true);
  assert.equal(store.recordState("c"), "synced");
  // A stale revision can never retire the pending state of a newer edit.
  store.save({ ...item("c"), title: "T c edited" });
  assert.equal(store.recordState("c"), "pending-sync");
  assert.equal(store.markSynced("c", rev - 1), false);
  assert.equal(store.recordState("c"), "pending-sync");
  assert.equal(store.markSynced("c", store.get("c").rev), true);
  assert.equal(store.recordState("c"), "synced");
});

test("a refused remove keeps V3's pending intention and blocks dispatch", async () => {
  const store = await fresh(4);
  store.boot();
  store.save(item("d"));
  const before = store.get("d");
  let emissions = 0;
  store.subscribe(() => emissions++);
  failMode = "quota";
  assert.equal(store.remove("d"), false);
  assert.equal(store.isPendingDelete("d"), true, "intention survives metadata refusal");
  const opId = store.deletionOperation("d")?.opId;
  assert.ok(opId);
  assert.equal(store.failureInfo("d")?.operation, "remove");
  assert.equal(store.get("d"), before);
  assert.equal(emissions, 0);
  assert.equal(store.ensureDeletionOperation("d"), null);
  assert.ok(snapshotNodes().some(n => n.id === "d"));
  failMode = null;
  assert.equal(store.remove("d"), true);
  assert.equal(store.get("d"), null);
  assert.equal(emissions, 1);
  assert.ok(!snapshotNodes().some(n => n.id === "d"));
  assert.equal(JSON.parse(disk.get("sb:v1:deletion-ops")).d.opId, opId);
  assert.equal(store.ensureDeletionOperation("d").opId, opId);
});

test("a failed save does not upload: no emit, no queued sync id", async () => {
  const store = await fresh(5);
  store.boot();
  let emissions = 0;
  store.subscribe(() => { emissions++; });
  failMode = "quota";
  store.save(item("e"));
  assert.deepEqual(store.pendingSyncIds(), []);
  assert.equal(emissions, 0);
  // Drafts are durable or flagged non-durable; the failed attempt is recorded.
  assert.ok(store.pendingDrafts().some(d => d.id === "e"));
});

test("F02 equal batch length with different IDs survives reboot", async () => {
  const s = await fresh(6);
  s.boot();
  s.save(item("a"));
  s.save(item("b"));
  s.save(item("a","edited"), {silent:true});
  s.save(item("c"), {silent:true});
  assert.equal(s.flush(), true);
  assert.deepEqual(snapshotNodes(), [...s.nodeMap().values()]);
  const reload = await freshStore(61);
  reload.boot();
  assert.equal(reload.get("b").title, "T b");
  assert.equal(reload.get("a").title, "edited");
  assert.equal(reload.get("c").title, "T c");
});

test("F03 first ack must match the current revision exactly", async () => {
  const s = await fresh(7);
  s.boot();
  const old = s.save(item("c"));
  const current = s.save(item("c","new"));
  for (const rev of [old.rev, null, current.rev+1]) {
    assert.equal(s.markSynced("c",rev), false);
    assert.deepEqual(s.pendingSyncIds(),["c"]);
  }
  assert.equal(s.markSynced("c",current.rev),true);
});

test("F04 same time and revision cannot authorize a different operation",async()=>{
  const core=await import("../js/sync-core.js");
  const t="2026-01-01T00:00:00.000Z";
  const m=core.nextDeletionMarker("x",null,t,"other");
  const revision=core.activeDeletionRevision(m);
  assert.equal(core.restorationAuthorized({revision,opId:"old"},m),false);
  assert.equal(core.restorationAuthorized({revision,opId:"other"},m),true);
  assert.equal(core.restorationAuthorized({revision:"wrong",opId:"other"},m),false);
  assert.equal(core.restorationAuthorized({revision},core.nextDeletionMarker("x",null,t)),true);
  assert.equal(core.restorationAuthorized({opId:"other"},m),true);
});

test("creation retry across reload keeps allocated ID",async()=>{
  const s=await fresh(8);
  s.boot();
  failFrom="sb:v1:nodes";
  const failed=s.saveDetailed({title:"new"});
  failFrom=null;
  const reload=await freshStore(81);
  reload.boot();
  const saved=reload.retrySave(failed.draftId);
  assert.equal(saved.id,failed.id);
  assert.equal(reload.pendingDrafts().length,0);
  assert.equal(reload.retrySave(failed.draftId).ok,false);
  assert.deepEqual(snapshotNodes().map(n=>n.id),[failed.id]);
});

test("successful silent retry clears batch failures and drafts",async()=>{
  const s=await fresh(9);
  s.boot();
  s.save(item("a"),{silent:true});
  s.save(item("b"),{silent:true});
  failFrom="sb:v1:nodes";
  assert.equal(s.flush(),false);
  assert.equal(s.flush(),false);
  failFrom=null;
  assert.equal(s.flush(),true);
  assert.equal(s.failureInfo("a"),null);
  assert.equal(s.lastStorageError(),null);
  assert.equal(s.storageStatus(),"ok");
  assert.deepEqual(s.pendingDrafts(),[]);
  assert.equal(s.recordState("a"),"pending-sync");
  assert.deepEqual(s.pendingSyncIds().sort(),["a","b"]);
});

test("silent restorations publish only on verified flush with unrelated additions",async()=>{
  const s=await fresh(10);
  s.boot();
  for(const id of ["a","b"]) { s.save(item(id)); s.remove(id); }
  const op=s.deletionOperation("a").opId;
  let events=0;
  s.subscribe(()=>events++);
  for(const id of ["a","b","c"]) s.save(item(id),{silent:true});
  assert.equal(s.get("a"),null);
  assert.equal(s.restorationIntent("a"),null);
  assert.equal(s.isPendingDelete("a"),true);
  assert.deepEqual(snapshotNodes(),[]);
  failFrom="sb:v1:nodes";
  assert.equal(s.flush(),false);
  assert.equal(events,0);
  assert.equal(s.deletionOperation("a").opId,op);
  assert.deepEqual(snapshotNodes(),[]);
  failFrom=null;
  assert.equal(s.flush(),true);
  assert.equal(events,1);
  assert.equal(s.restorationAuthRecord("a").opId,op);
  assert.equal(s.restorationIntent("c"),null);
  assert.equal(s.isPendingDelete("b"),false);
  assert.deepEqual(snapshotNodes(),[...s.nodeMap().values()]);
});

test("F01 unrelated merge cannot retire a refused delete before explicit retry",async()=>{
  const s=await fresh(11);
  s.boot();
  s.save(item("keep-intent"));
  failFrom="sb:v1:nodes";
  assert.equal(s.remove("keep-intent"),false);
  const op=s.deletionOperation("keep-intent");
  failFrom=null;
  assert.throws(()=>s.importData([item("unrelated")],{mode:"merge"}),/Import paused/);
  s.applyRemote([item("unrelated")]);
  assert.equal(s.deletionOperation("keep-intent")?.opId,op.opId);
  assert.ok(s.isPendingDelete("keep-intent"));
  assert.equal(s.ensureDeletionOperation("keep-intent"),null);
  assert.ok(s.get("keep-intent"));
});

test("F01 reboot never authorizes dispatch while the node list is still refused",async()=>{
  const s=await fresh(12);
  s.boot();
  s.save(item("x"));
  failFrom="sb:v1:nodes";
  assert.equal(s.remove("x"),false);
  const op=s.deletionOperation("x");
  assert.equal(s.canReloadForUpdate(),false);
  assert.equal(s.ensureDeletionOperation("x"),null);
  s.closeStore(); // Simulate involuntary writer loss.
  failFrom=null;
  const reload=await freshStore(121);
  reload.boot();
  assert.equal(reload.canReloadForUpdate(),false);
  assert.equal(reload.get("x").id,"x");
  assert.equal(reload.deletionOperation("x").opId,op.opId);
  assert.equal(reload.ensureDeletionOperation("x"),null);
  assert.deepEqual(reload.flushableDeletes(),[]);
  assert.equal(snapshotNodes()[0].id,"x");
  assert.equal(reload.remove("x"),true); // Explicit user retry.
  assert.deepEqual(snapshotNodes(),[]);
  assert.equal(reload.canReloadForUpdate(),true);
  reload.closeStore();
});
