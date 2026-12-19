import test from "node:test";
import assert from "node:assert/strict";
import {installTestLocks} from "../storage-lock-fixture.mjs";
import {seedNodes} from "./synthetic.mjs";
import {createEmptyRatingData} from "../../js/cinema/ratings/rating-engine.js";
import {createEmptyViewingData} from "../../js/cinema/ratings/viewing-engine.js";

installTestLocks();
globalThis.window = new EventTarget();
const disk = new Map();
let refuse = false;
globalThis.localStorage = {
  get length() { return disk.size; },
  key: i => [...disk.keys()][i] ?? null,
  getItem: key => disk.get(key) ?? null,
  removeItem: key => disk.delete(key),
  setItem(key,value) {
    if (refuse) throw new DOMException("Synthetic quota","QuotaExceededError");
    disk.set(key,String(value));
  }
};
const id = "demo-0";
const viewingData = {...createEmptyViewingData(),sessions:[{id:"watch",watchedOn:"2025-01-01"}]};
const ratingData = {...createEmptyRatingData(),viewings:[{id:"rating",viewingId:"watch",criteria:{story:5}}]};
let sequence = 0;
async function restart(t) {
  const store = await import("../../js/store.js?cinema=" + ++sequence);
  assert.equal((await store.authorizeLocalOwner({uid:"local-A"})).ok,true);
  if (!disk.has("sb:v1:nodes")) disk.set("sb:v1:nodes",JSON.stringify(seedNodes()));
  store.boot();
  t.after(async()=>{store.closeStore(); await store.waitForWriterRelease();});
  return store;
}
test.beforeEach(()=>{disk.clear(); refuse=false;});

test("fresh store boot retains both records without changing nodes, drafts or sync",async t=>{
  const a=await restart(t);
  const before=structuredClone(a.exportData().nodes);
  const record=a.openCinemaDetails(id);
  record.save({ratingData});
  record.save({viewingData});
  assert.deepEqual(a.pendingSyncIds(),[]);
  assert.deepEqual(a.pendingDrafts(),[]);
  a.closeStore();
  await a.waitForWriterRelease();
  const b=await restart(t);
  assert.deepEqual(b.openCinemaDetails(id).ratingData,ratingData);
  assert.deepEqual(b.openCinemaDetails(id).viewingData,viewingData);
  assert.deepEqual(b.exportData().nodes,before);
  assert.equal(b.openCinemaDetails("demo-1").ratingData,null);
  assert.throws(()=>record.save({ratingData:null}));
});

test("wrong account, revoked grant and stale sessions cannot open or modify Cinema data",async t=>{
  const store=await restart(t);
  const stale=store.openCinemaDetails(id);
  stale.save({ratingData});
  const owner=disk.get(store.LOCAL_OWNER_KEY);
  disk.set(store.LOCAL_OWNER_KEY,JSON.stringify({version:1,state:"owned",uid:"local-B"}));
  assert.throws(()=>store.openCinemaDetails(id));
  assert.throws(()=>stale.save({viewingData}));
  disk.set(store.LOCAL_OWNER_KEY,owner);
  assert.equal((await store.authorizeLocalOwner({uid:"local-B"})).reason,"account-mismatch");
  assert.throws(()=>store.openCinemaDetails(id));
  assert.equal((await store.authorizeLocalOwner({uid:"local-A"})).ok,true);
  store.boot();
  assert.throws(()=>stale.save({viewingData}));
  assert.deepEqual(store.openCinemaDetails(id).ratingData,ratingData);
  assert.equal(store.openCinemaDetails(id).viewingData,null);
});

test("refused combined update retains both records and permits retry",async t=>{
  const store=await restart(t);
  const record=store.openCinemaDetails(id);
  record.save({ratingData,viewingData});
  const empty={ratingData:createEmptyRatingData(),viewingData:createEmptyViewingData()};
  refuse=true;
  assert.throws(()=>record.save(empty));
  assert.deepEqual(store.openCinemaDetails(id).ratingData,ratingData);
  assert.deepEqual(store.openCinemaDetails(id).viewingData,viewingData);
  refuse=false;
  record.save(empty);
  assert.deepEqual(store.openCinemaDetails(id).ratingData,empty.ratingData);
  assert.deepEqual(store.openCinemaDetails(id).viewingData,empty.viewingData);
});

test("stale editors, malformed data and obsolete storage generations fail closed",async t=>{
  const store=await restart(t);
  const old=store.openCinemaDetails(id);
  store.openCinemaDetails(id).save({viewingData});
  assert.throws(()=>old.save({ratingData}));
  const key=[...disk.keys()].find(k=>k.startsWith("sb:v1:cinema-local:"));
  const saved=disk.get(key);
  disk.set(key,'{"version":99}');
  assert.throws(()=>store.openCinemaDetails(id));
  assert.equal(disk.get(key),'{"version":99}');
  disk.set(key,saved);
  const current=store.openCinemaDetails(id);
  disk.set("sb:v1:storage-generation-v1","1");
  assert.throws(()=>current.save({ratingData}));
  assert.equal(disk.get(key),saved);
});
