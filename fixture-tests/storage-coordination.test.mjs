import test from "node:test";
import assert from "node:assert/strict";
import {installTestLocks} from "./storage-lock-fixture.mjs";
import {acquireWriter, withExclusiveStorageAccess, GENERATION_KEY} from "../js/storage-coordination.js";
import * as store from "../js/store.js";

const disk = new Map();
globalThis.localStorage = {
  getItem:k => disk.get(k) ?? null, setItem:(k,v) => disk.set(k,String(v)),
  removeItem:k => disk.delete(k), key:i => [...disk.keys()][i] ?? null,
  get length() { return disk.size; }
};
installTestLocks();
test("only one writer may hold access and release permits exclusive access", async () => {
  const a = await acquireWriter(), b = await acquireWriter();
  assert.ok(a.current()); assert.equal(b, null);
  await assert.rejects(withExclusiveStorageAccess(() => true, () => {}), /writers/);
  a.release();
  await new Promise(setImmediate);
  await assert.rejects(withExclusiveStorageAccess(() => false, () => {}), /retirement/);
  let token;
  await withExclusiveStorageAccess(() => true, cap => {
    token = cap;
    assert.equal(cap.advanceGeneration(), 1);
    assert.throws(() => cap.advanceGeneration(), /changed/);
  });
  assert.throws(() => token.advanceGeneration(), /changed/);
  const c = await acquireWriter();
  assert.equal(c.generation, 1);
  disk.set(GENERATION_KEY, "2");
  assert.equal(c.current(), false);
  c.release();
});
test("account-bound store rejects writes after generation changes", async () => {
  disk.clear();
  assert.ok((await store.authorizeLocalOwner({uid:"synthetic"})).ok);
  disk.set("sb:v1:seeded", "1");
  store.boot();
  store.save({id:"one",type:"note",title:"Synthetic"});
  disk.set(GENERATION_KEY, "1");
  const before = [...disk];
  assert.equal(store.hasLocalOwner(), false);
  assert.throws(() => store.save({type:"note",title:"Stale"}), /ownership/);
  assert.deepEqual([...disk], before);
  store.closeStore();
});
test("missing lock support and malformed generations fail closed", async () => {
  disk.clear();
  disk.set(GENERATION_KEY, "bad");
  assert.equal(await acquireWriter(), null);
  disk.clear();
  Object.defineProperty(navigator, "locks", {configurable:true,value:undefined});
  assert.equal(await acquireWriter(), null);
  assert.equal((await store.authorizeLocalOwner({uid:"synthetic"})).ok, false);
  assert.equal(disk.size, 0);
  installTestLocks();
});
test("offline X/Y transfer reloads durable state and rejects stale writers", async () => {
  disk.clear();
  const other = await import("../js/store.js?writer-b");
  assert.ok((await store.authorizeLocalOwner({uid:"synthetic"})).ok);
  disk.set("sb:v1:seeded","1"); store.boot();
  assert.equal((await other.authorizeLocalOwner({uid:"synthetic"})).reason,"writer-busy");
  assert.deepEqual(other.readOnlyTitles("synthetic"),[]);
  store.save({id:"X",type:"note",title:"Offline X"});
  const set=localStorage.setItem;
  localStorage.setItem=(k,v)=>{if(k==="sb:v1:nodes")throw Object.assign(Error("quota"),{name:"QuotaExceededError"});set(k,v);};
  try { assert.equal(store.saveDetailed({id:"draft",type:"note",title:"Draft"}).draftStored,true); }
  finally { localStorage.setItem=set; }
  store.closeStore(); await new Promise(setImmediate);
  assert.ok((await other.authorizeLocalOwner({uid:"synthetic"})).ok); other.boot();
  assert.equal(other.get("X").title,"Offline X");
  assert.ok(other.pendingDrafts().some(d=>d.id==="draft"));
  other.save({id:"Y",type:"note",title:"Offline Y"});
  assert.throws(()=>store.save({id:"stale",type:"note",title:"Stale"}),/ownership/);
  assert.deepEqual(other.all().map(n=>n.id).sort(),["X","Y"]);
  other.closeStore();
});
test.after(() => store.closeStore());
