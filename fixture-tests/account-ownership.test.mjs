import test from "node:test";
import assert from "node:assert/strict";
import {registerHooks} from "node:module";
import {installTestLocks} from "./storage-lock-fixture.mjs";
import {fixturePolicy} from "./sync-policy.mjs";

const disk = new Map();
let fault = "", chain = Promise.resolve();
globalThis.localStorage = {
  get length() { if (fault === "enumerate") throw Error("blocked"); return disk.size; },
  key: i => [...disk.keys()][i] ?? null,
  getItem: k => { if (fault === "read") throw Error("blocked"); return disk.get(k) ?? null; },
  setItem: (k,v) => {
    if (fault === "write") throw Error("blocked");
    if (fault !== "drop") disk.set(k,v);
  },
  removeItem: k => disk.delete(k)
};
Object.defineProperty(globalThis,"navigator",{configurable:true,value:{
  onLine:false, locks:{request(_name,fn) {
    const result=chain.then(fn); chain=result.catch(()=>{}); return result;
  }}
}});
installTestLocks();
globalThis.window = new EventTarget();
const callbacks=[];
registerHooks({
  resolve(spec,ctx,next) {
    if(spec==="./firebase.js") return {shortCircuit:true,url:"mock:ownership"};
    return next(spec,ctx);
  },
  load(url,ctx,next) {
    if(url==="mock:ownership") return {shortCircuit:true,format:"module",source:
      'export const configured=true,db={},nodesCollection=()=>"nodes",deletionsCollection=()=>"markers",'+
      'nodeDocument=()=>"",deletionDocument=()=>"",getDocsFromServer=async()=>{throw Error("offline")},'+
      'onSnapshot=(_,o,next)=>{globalThis.testCallbacks.push(next);return ()=>{}},runTransaction=async()=>{throw Error("unexpected write")};'};
    return next(url,ctx);
  }
});
globalThis.testCallbacks=callbacks;
const root = new URL("../",import.meta.url);
const store=await import(new URL("js/store.js",root));
const sync=await import(new URL("js/sync.js",root));
const A={uid:"synthetic-A"}, B={uid:"synthetic-B"};
function reset() {
  sync.stopSync(); store.closeStore(); disk.clear(); callbacks.length=0; fault="";
  navigator.onLine=false;
}
async function openA() {
  assert.deepEqual(await store.authorizeLocalOwner(A),{ok:true});
  disk.set("sb:v1:seeded","1"); store.boot();
}
test("empty storage is durably bound before boot; offline identity works",async()=>{
  reset();
  assert.throws(()=>store.boot(),/ownership/);
  await openA();
  assert.equal(JSON.parse(disk.get(store.LOCAL_OWNER_KEY)).uid,A.uid);
  assert.ok(store.save({id:"a",type:"note",title:"Synthetic"}));
  store.closeStore();
  assert.ok((await store.authorizeLocalOwner(A)).ok);
  store.boot(); assert.equal(store.get("a").title,"Synthetic");
});
test("legacy records, drafts and operations are never automatically claimed",async()=>{
  for(const key of ["nodes","write-drafts","deletion-ops","sync-owner","restore-ids"]) {
    reset(); disk.set("sb:v1:"+key,JSON.stringify({synthetic:true}));
    const before=[...disk];
    assert.equal((await store.authorizeLocalOwner(A)).reason,"legacy-ownership-unknown");
    assert.deepEqual([...disk],before);
    assert.throws(()=>store.boot(),/ownership/);
  }
});
test("refused, dropped, unreadable and unenumerable ownership fail closed",async()=>{
  for(const mode of ["write","drop","read","enumerate"]) {
    reset(); fault=mode;
    assert.equal((await store.authorizeLocalOwner(A)).ok,false);
    assert.throws(()=>store.boot(),/ownership/);
    assert.equal(disk.has("sb:v1:nodes"),false);
  }
  fault="";
});
test("account mismatch preserves all durable work and denies access",async()=>{
  reset(); await openA();
  store.save({id:"a",type:"note",title:"Synthetic"});
  store.remove("a");
  const before=[...disk];
  assert.equal((await store.authorizeLocalOwner(B)).reason,"account-mismatch");
  assert.throws(()=>store.pendingDeletes(),/ownership/);
  assert.throws(()=>store.save({type:"note",title:"wrong"}),/ownership/);
  await sync.startSync(B,fixturePolicy(B.uid)); assert.equal(callbacks.length,0);
  assert.deepEqual([...disk],before);
  assert.ok((await store.authorizeLocalOwner(A)).ok);
  store.boot(); assert.ok(store.pendingDeletes().includes("a"));
});
test("revocation fences old callbacks and prevents further uploads",async()=>{
  reset(); await openA();
  navigator.onLine=true;
  disk.set("sb:v1:sync-owner",A.uid);
  await sync.startSync(A,fixturePolicy(A.uid));
  const stale=callbacks.slice();
  assert.equal(stale.length,2);
  await store.authorizeLocalOwner(B);
  assert.ok((await store.authorizeLocalOwner(A)).ok);
  store.boot();
  const doc={id:"unexpected",data:()=>({id:"unexpected",type:"note",title:"Synthetic stale"})};
  stale[0]({metadata:{fromCache:false},docs:[doc],docChanges:()=>[{type:"added",doc}]});
  stale[1]({metadata:{fromCache:false},docs:[],docChanges:()=>[]});
  assert.equal(store.hasLocalOwner(A.uid),true);
  assert.equal(store.get("unexpected"),null);
  await store.authorizeLocalOwner(B);
  assert.throws(()=>store.all(),/ownership/);
  sync.stopSync();
});
test("changed ownership record invalidates reads and writes",async()=>{
  reset(); await openA();
  disk.set(store.LOCAL_OWNER_KEY,JSON.stringify({version:1,state:"owned",uid:B.uid}));
  assert.equal(store.hasLocalOwner(A.uid),false);
  assert.throws(()=>store.get("a"),/ownership/);
  assert.throws(()=>store.remove("a"),/ownership/);
});
test("simultaneous empty claims cannot both win",async()=>{
  reset();
  const other=await import(new URL("js/store.js?second-owner",root));
  const results=await Promise.all([store.authorizeLocalOwner(A),other.authorizeLocalOwner(B)]);
  assert.equal(results.filter(x=>x.ok).length,1);
  other.closeStore();
});
test("legacy sync-owner is not ownership evidence even for matching UID",async()=>{
  reset(); disk.set("sb:v1:sync-owner",A.uid);
  disk.set("sb:v1:nodes",'[{"id":"legacy"}]');
  const before=[...disk];
  assert.equal((await store.authorizeLocalOwner(A)).reason,"legacy-ownership-unknown");
  assert.deepEqual([...disk],before);
});
test.after(reset);
