import {installTestLocks} from "./storage-lock-fixture.mjs";
import {fixturePolicy} from "./sync-policy.mjs";
// node --test --test-isolation=none fixture-tests/m01.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync, existsSync } from "node:fs";
import { posix } from "node:path";
import { runInNewContext } from "node:vm";
import { ALL_TYPES } from "../js/catalog.js";
import { currentBuild, evaluateClientCompatibility, watchCompatibility } from "../js/version-check.js";
import { coordinateUpgrade } from "../js/upgrade-coordinator.js";

const root = new URL("../", import.meta.url);
const read = path => readFileSync(new URL(path, root), "utf8");
const key = name => "sb:v1:" + name;
const old = { id:"film", type:"movie", title:"Legacy", meta:{ rating:7, ratingLabel:"Good" } };
const future = { id:"next", type:"cinema_rating", meta:{ schemaVersion:1, values:[1,2] }, opaque:{v:4} };
const newer = { ...old, id:"new-schema", meta:{ schemaVersion:2, untouched:true } };
let seq = 0;
globalThis.window = new EventTarget();
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "./firebase.js") return {shortCircuit:true, url:"mock:m01"};
    if (spec === "./store.js" && ctx.parentURL?.includes("sync.js?m01=")) {
      const p = new URL(ctx.parentURL);
      return {shortCircuit:true, url:new URL(spec + p.search, p).href};
    }
    return next(spec,ctx);
  },
  load(url,ctx,next) {
    if (url === "mock:m01") return {shortCircuit:true,format:"module",source:
      "export const configured=true,db={},nodesCollection=()=>'nodes',deletionsCollection=()=>'markers'," +
      "nodeDocument=()=>'node',deletionDocument=()=>'marker',getDocsFromServer=k=>globalThis.lab.read(k)," +
      "onSnapshot=(k,o,f)=>globalThis.lab.listen(k,f),runTransaction=(_,cb)=>globalThis.lab.tx(cb);"};
    if (url.endsWith("/firebase.js")) throw Error("Unexpected SDK");
    return next(url,ctx);
  }
});

async function fixture(t, records=[], owner="local") {
  installTestLocks();
  const disk = new Map([[key("seeded"),"1"],[key("nodes"),JSON.stringify(records)],[key("sync-owner"),owner]]);
  const entry = d => ({id:d.id,data:()=>structuredClone(d),metadata:{hasPendingWrites:false}});
  const snapshot = list => ({docs:list.map(entry),metadata:{fromCache:false},docChanges:()=>[]});
  const callbacks={}, writes=[];
  globalThis.localStorage = {
    get length(){return disk.size;}, key:i=>[...disk.keys()][i]??null,
    getItem:k=>disk.get(k)??null, setItem:(k,v)=>disk.set(k,v), removeItem:k=>disk.delete(k)
  };
  globalThis.lab={
    read:k=>snapshot(k==="nodes" ? lab.remote??[] : []),
    listen(k,f) {callbacks[k]=f; f(lab.read(k));return ()=>delete callbacks[k];},
    tx:async cb=>cb({get:async k=>({exists:()=>k==="node" && !!lab.target,data:()=>lab.target}),
      delete:k=>writes.push(["delete",k]),set:(k,d)=>writes.push([k,d])})
  };
  const suffix="?m01="+(++seq);
  disk.set(key("local-owner-v1"),JSON.stringify({version:1,state:"owned",uid:"local"}));
  const s=await import("../js/store.js"+suffix);
  assert.ok((await s.authorizeLocalOwner({uid:"local"})).ok);
  const y=await import("../js/sync.js"+suffix);
  let tick;
  t.mock.method(globalThis,"setTimeout",(fn,ms)=>{if(ms===400) tick=fn; return 0;});
  t.after(()=>y.stopSync());
  return {s,y,disk,callbacks,writes,start:()=>y.startSync({uid:"local"},fixturePolicy("local")),run:()=>tick?.()};
}

test("M01 version floors, explicit retirement and malformed policy",()=>{
  const check = policy=>evaluateClientCompatibility(currentBuild,policy);
  const next = currentBuild.clientVersion + 1;
  for (const policy of [{minClientVersion:"v"+next},{minProtocolVersion:3},{blockedVersions:["v"+currentBuild.clientVersion]},
    {blockedBuilds:[currentBuild.buildId]},{minClientVersion:"?"}]) assert.equal(check(policy).uploadAllowed,false);
  assert.equal(check({minClientVersion:78,minProtocolVersion:2}).compatible,true);
  assert.equal(check({recommendedVersion:next}).status,"update-recommended");
  assert.equal(evaluateClientCompatibility({clientVersion:74,protocolVersion:2}).compatible,false);
});

test("M01 retirement enforces embedded floors and canonical block lists",()=>{
  const weak={minClientVersion:1,minProtocolVersion:0};
  const check=(client,policy=weak)=>evaluateClientCompatibility({...currentBuild,...client},policy);
  assert.equal(check({}).minClientVersion,78);
  assert.equal(check({}).minProtocolVersion,2);
  assert.ok(check({clientVersion:78}).compatible);
  for(const clientVersion of [77,"v77.999",77.5,"tag-v999-fake","9007199254740993"])
    assert.equal(check({clientVersion}).uploadAllowed,false);
  for(const protocolVersion of [1,"2",2.5,Infinity,true])
    assert.equal(check({protocolVersion}).readAllowed,false);
  assert.equal(check({clientVersion:"v078.0"},{blockedVersions:[78]}).compatible,false);
  assert.equal(check({clientVersion:78},{blockedVersions:["V78.00"]}).compatible,false);
  for(const policy of [null,[],false,{minClientVersion:null},{minProtocolVersion:"2"},
    {blockedVersions:"78"},{blockedVersions:[null]},{blockedBuilds:[false]}])
    assert.equal(check({},policy).reason,"invalid-policy");
});

test("M01 policy revocation fences direct starts, stale grants and in-flight writes",async t=>{
  const {s,y,callbacks,writes,run}=await fixture(t,[old]);
  s.boot();
  const user={uid:"local"};
  for(const grant of [undefined,true,{},fixturePolicy("other")])
    await y.startSync(user,grant);
  assert.deepEqual(callbacks,{});
  let send,fail,grant,started;
  const close=watchCompatibility({uid:user.uid,listen:(f,e)=>{send=f;fail=e;return ()=>{};},
    start:value=>{grant=value;started=y.startSync(user,value);},pause:y.stopSync,report:()=>{}});
  const policy=(data,exists=true)=>send({exists:()=>exists,data:()=>data,
    metadata:{fromCache:false,hasPendingWrites:false}});
  policy({},false);
  assert.equal(close.resume(),false);
  policy({});await started;
  const stale=grant;
  assert.ok(callbacks.nodes);
  s.save({...old,title:"keep pending"});
  lab.tx=async cb=>cb({get:async()=>{
    policy({blockedBuilds:[currentBuild.buildId]});
    return {exists:()=>false};
  },set:()=>writes.push("unexpected"),delete:()=>writes.push("unexpected")});
  await run();
  assert.deepEqual(writes,[]);
  assert.equal(s.get(old.id).title,"keep pending");
  assert.equal(close.resume(),false);
  assert.deepEqual(callbacks,{});
  policy({});await started;
  assert.notEqual(grant,stale);
  y.stopSync();
  await y.startSync(user,stale);
  assert.deepEqual(callbacks,{});
  policy(null);assert.equal(close.resume(),false);
  fail();policy({});assert.equal(close.resume(),false);
  close();
});

test("M01 policy loses authority on missing, cached, pending or unreadable evidence",()=>{
  let send,owned=true;
  const close=watchCompatibility({uid:"local",current:()=>owned,
    listen:next=>{send=next;return ()=>{};},start:()=>{},pause:()=>{},report:()=>{}});
  const fresh={exists:()=>true,data:()=>({}),metadata:{fromCache:false,hasPendingWrites:false}};
  for(const invalid of [{exists:()=>false},{metadata:{fromCache:true,hasPendingWrites:false}},
    {metadata:{fromCache:false,hasPendingWrites:true}},{data:()=>{throw Error("unreadable");}}]){
    send(fresh);
    assert.equal(close.authorized("local"),true);
    assert.equal(close.authorized("other"),false);
    send({...fresh,...invalid});
    assert.equal(close.authorized("local"),false);
    assert.equal(close.resume(),false);
  }
  send(fresh);owned=false;
  assert.equal(close.authorized("local"),false);
  owned=true;send(fresh);
  assert.equal(close.resume(),false);
  close();
});

test("M01 policy requires fresh authorization and revokes an active session",()=>{
  let send,fail;
  const events=[];
  const close=watchCompatibility({listen:(f,e)=>{send=f;fail=e;return ()=>events.push("unsubscribe");},
    start:()=>events.push("start"), pause:()=>events.push("pause"), report:()=>{}});
  const push=(p,cache=false,pending=false)=>send({exists:()=>!!p,data:()=>p,metadata:{fromCache:cache,hasPendingWrites:pending}});
  push({},true); assert.deepEqual(events,[]);
  push({},false,true); assert.deepEqual(events,[]);
  push(null); push({}); push({minClientVersion:currentBuild.clientVersion+1}); push({},true);
  assert.deepEqual(events,["start","pause"]);
  push({}); fail(); close(); push({});
  assert.deepEqual(events,["start","pause","start","pause","unsubscribe"]);
});

test("M01 boot preserves V3 metadata, unsent work, drafts, ratings and revision identity", async t=>{
  const {s,disk}=await fixture(t,[old]);
  const entries={
    deleted:["gone"],"deletion-ops":{gone:{opId:"operation",status:"pending",lifecycle:"create"}},
    restorations:{film:"2026-01-01T00:00:00.000Z"},"restoration-revisions":{film:{restoreId:"identity",opState:"new-import"}},
    "restoration-conflicts":{conflict:{at:"synthetic"}},"write-drafts":[{draftId:"d",id:"pending",input:{title:"draft"}}],
    "sync-acks":[["old",{revision:3}]],"restore-checks:local":[["film","digest"]],"rev-seq":50,settings:{theme:"dark"}
  };
  for(const [k,v] of Object.entries(entries))disk.set(key(k),JSON.stringify(v));
  s.boot(); s.boot();
  for(const [k,v] of Object.entries(entries)) assert.equal(disk.get(key(k)),JSON.stringify(v),k);
  assert.deepEqual(s.get("film").meta,old.meta);
  assert.equal(s.pendingDrafts()[0].id,"pending");
  assert.equal(s.deletionOperation("gone").opId,"operation");
  assert.equal(s.save({id:"new",title:"capture"}).rev,51);
});

test("M01 unknown types and schemas survive reboot in verified quarantine",async t=>{
  const {s,y,disk,start}=await fixture(t,[old,future,newer]);
  s.boot(); s.boot();
  assert.deepEqual(s.all().map(n=>n.id),["film"]);
  assert.deepEqual(JSON.parse(disk.get(key("quarantined-nodes"))).map(e=>e.raw),[future,newer]);
  assert.equal(s.save({id:future.id,type:"thought"}),null);
  assert.equal(s.remove(newer.id),false);
  assert.equal(s.clearAll(),false);
  await start();
  assert.equal(y.syncStatus(),"update-required");
});

test("M01 failed quarantine read-back leaves original nodes and journal intact",async t=>{
  const {s,disk}=await fixture(t,[old,future]);
  disk.set(key("restore-ids"),"[]");
  const before=new Map(disk);
  localStorage.setItem=()=>{};
  assert.throws(()=>s.boot(),/preserve/);
  assert.deepEqual(disk,before);
  assert.throws(()=>s.save(old),/ownership/);
});

test("M01 unsupported import is atomic and never coerces an unrecognized type",async t=>{
  const {s,disk}=await fixture(t,[old]);
  s.boot();
  const before=disk.get(key("nodes"));
  assert.throws(()=>s.importData([future,newer]),/Unsupported/);
  assert.equal(s.save(future),null);
  assert.equal(disk.get(key("nodes")),before);
  assert.deepEqual(s.pendingDeletes(),[]);
  assert.deepEqual(JSON.parse(disk.get(key("quarantined-nodes"))).map(e=>e.raw),[future,newer]);
});

for(const phase of ["firstMerge","listener","write","delete"]) {
  test("M01 unsupported server record blocks "+phase+" before mutation",async t=>{
    const {s,y,disk,start,run,writes,callbacks}=await fixture(t,[old],phase==="firstMerge"?"first":"local");
    s.boot();
    const collision={...future,id:old.id};
    if(phase==="firstMerge")lab.remote=[collision];
    await start();
    if(phase==="listener")callbacks.nodes({metadata:{fromCache:false},docChanges:()=>[
      {type:"modified",doc:{id:old.id,data:()=>collision}}]});
    if(phase==="write"||phase==="delete") {
      lab.target=collision;
      if(phase==="delete")s.remove(old.id);
      else s.save({...old,title:"pending"});
      await run();
    }
    assert.equal(y.syncStatus(),"update-required");
    assert.deepEqual(writes,[]);
    assert.deepEqual(JSON.parse(disk.get(key("quarantined-nodes")))[0].raw,collision);
    if(phase==="delete")assert.ok(s.deletionOperation(old.id).opId);
    else assert.equal(s.get(old.id).type,"movie");
  });
}

test("M01 unstamped v74 capture receives a valid revision on upload",async t=>{
  const {s,start,run,writes}=await fixture(t,[old]);
  s.boot(); await start(); await run();
  assert.equal(writes[0][1].rev,1);
  assert.deepEqual(writes[0][1].meta,old.meta);
});

test("M01 update defers staged and memory-only drafts, allows verified work",async t=>{
  const {s}=await fixture(t);
  s.boot();
  s.save(old,{silent:true});
  assert.equal(s.canReloadForUpdate(),false);
  assert.equal(s.flush(),true);
  assert.equal(s.canReloadForUpdate(),true);
  const set=localStorage.setItem;
  localStorage.setItem=()=>{};
  const failed=s.saveDetailed({title:"memory-only"});
  assert.equal(s.canReloadForUpdate(),false);
  localStorage.setItem=set;
  assert.equal(s.retrySave(failed.draftId).ok,true);
  assert.equal(s.canReloadForUpdate(),true);
});

const scope="https://app.invalid/brain/";
const workerCode=read("sw.js");
const cache="second-brain-v82-m03-policy",sdk="second-brain-firebase-13.4.0",legacy="second-brain-v74";
function worker() {
  const handlers={}, calls=[];
  const entries=new Map();
  const buckets=new Map();
  for(const name of [cache,sdk,legacy,"unrelated","second-brain-v79"]) {
    const data=new Map(); entries.set(name,data);
    buckets.set(name,{
      addAll:async requests=>{calls.push(requests);},
      match:async r=>data.get(r.url??r)?.clone(),
      put:async (r,v)=>data.set(r.url??r,v),
      keys:async()=>[...data.keys()].map(url=>({url})),
    });
  }
  const self={
    registration:{scope},addEventListener:(k,fn)=>handlers[k]=fn,
    clients:{claim:async()=>calls.push("claim"),matchAll:async()=>[{id:"a",url:scope}]},
    skipWaiting:async()=>calls.push("skip")
  };
  runInNewContext(workerCode,{self,URL,Request,Response,
    caches:{open:async name=>buckets.get(name),keys:async()=>[...buckets.keys()],delete:async k=>buckets.delete(k)},
    fetch:()=>{throw Error("network access");}});
  function fire(name,args={}) {
    let work;
    handlers[name]({...args,waitUntil:p=>work=p,respondWith:p=>work=p});
    return work;
  }
  return {entries,buckets,self,fire,calls};
}

test("M01 failed install cannot change the controller or remove the legacy cache",async()=>{
  const {fire,buckets,calls,entries}=worker();
  entries.get(cache).set("./index.html",new Response("wrong build"));
  await assert.rejects(fire("install"),/mismatch/);
  buckets.get(cache).addAll=async()=>{throw Error("partial download");};
  await assert.rejects(fire("install"),/partial/);
  assert.ok(buckets.has(legacy));
  assert.ok(!calls.includes("skip")&&!calls.includes("claim"));
});

test("M01 actual precache covers application module graph and local styles",async()=>{
  const {fire,calls,entries}=worker();
  const html=read("index.html");
  entries.get(cache).set("./index.html",new Response(html));
  await fire("install");
  assert.equal(calls[1].length,3);
  for (const url of calls[1]) assert.ok(url.startsWith("https://www.gstatic.com/firebasejs/13.4.0/"));
  const paths=new Set(calls[0].map(r=>r.url.slice(scope.length)));
  for(const path of paths)assert.ok(existsSync(new URL(path,root)),path);
  for(const [,path] of html.matchAll(/href="([^"]+\.css)"/g)) assert.ok(paths.has(path),path);
  const checked=new Set();
  function visit(path) {
    if(checked.has(path))return;
    checked.add(path);
    assert.ok(paths.has(path),path);
    if(path.includes("vendor/")||path.endsWith("firebase-config.js"))return;
    for(const [,spec] of read(path).matchAll(/(?:from\s*|import\s*\(?\s*)['"](\.\.?\/[^'"]+)['"]/g))
      visit(posix.join(posix.dirname(path),spec));
  }
  visit("js/upgrade-coordinator.js");
  assert.ok(checked.has("js/app.js"));
  assert.ok(checked.has("js/store.js"));
});

test("M01 activation preserves pinned SDK, other caches and future builds",async()=>{
  const {entries,buckets,fire,calls}=worker();
  const firebase="https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
  entries.get(legacy).set(firebase,new Response("sdk"));
  entries.get(legacy).set(scope+"js/app.js",new Response("old"));
  entries.get(cache).set(scope+"js/app.js",new Response("new"));
  entries.get(cache).set("./index.html",new Response(read("index.html")));
  await fire("install");
  assert.equal(calls[1].length,2);
  calls.length=0;
  await fire("activate");
  assert.deepEqual([...buckets.keys()],[cache,sdk,"unrelated","second-brain-v79"]);
  assert.deepEqual(calls,["claim"]);
  const get=(url,mode)=>fire("fetch",{request:{url,method:"GET",mode}});
  assert.equal(await (await get(firebase)).text(),"sdk");
  assert.equal(await (await get(scope+"js/app.js")).text(),"new");
  assert.equal(await (await get(scope,"navigate")).text(),read("index.html"));
  assert.equal(get(scope+"index.html?_=1"),undefined);
});

test("M01 manual activation waits for other tabs to close",async()=>{
  const {self,fire,calls}=worker();
  const message={data:{type:"SKIP_WAITING"},source:{id:"a",postMessage:m=>calls.push(m.type)}};
  await fire("message",message);
  self.clients.matchAll=async()=>[{id:"a",url:scope},{id:"b",url:scope}];
  await fire("message",message);
  assert.deepEqual(calls,["skip","OTHER_CLIENTS"]);
});

test("M01 policy shell rejects legacy v82 caches and mismatched worker versions",async()=>{
  let actual;
  worker().fire("message",{data:{type:"GET_VERSION"},ports:[{postMessage:value=>{actual=value;}}]});
  assert.equal(actual.buildId,currentBuild.buildId);
  assert.equal(actual.cacheName,cache);
  for(const info of [actual,{...actual,buildId:"m03-cinema-backup-v82"},
    {...actual,clientVersion:77},{...actual,cacheName:"second-brain-v82-m03-cinema-backup"}]){
    const events=[];
    const workers={controller:{postMessage:(_,ports)=>ports[0].postMessage(info)},
      addEventListener(){},register:async()=>null};
    await coordinateUpgrade({workers,build:currentBuild.buildId,start:()=>events.push("start"),
      pause:()=>events.push("pause"),notify:why=>events.push(why),reload:()=>assert.fail()});
    assert.deepEqual(events,info===actual?["start"]:["pause","mixed"]);
  }
});

test("M01 mixed home blocks boot and pauses before a single controller reload",async()=>{
  const handlers={}, calls=[];
  let apply;
  const workers={
    controller:{postMessage:(_,ports)=>ports[0].postMessage({buildId:"v74"})},
    addEventListener:(k,f)=>handlers[k]=f,
    register:async()=>({waiting:{postMessage:m=>calls.push(m.type)},addEventListener(){}})
  };
  await coordinateUpgrade({workers,build:currentBuild.buildId,start:()=>calls.push("boot"),
    pause:()=>calls.push("pause"),reload:()=>calls.push("reload"),
    notify:(why,action)=>{calls.push(why);apply=action;}});
  assert.ok(!calls.includes("boot"));
  await apply(); await apply();
  assert.deepEqual(calls.slice(-2),["pause","SKIP_WAITING"]);
  assert.ok(!calls.includes("reload"));
  await handlers.controllerchange(); await handlers.controllerchange();
  assert.deepEqual(calls.slice(-2),["pause","reload"]);
  assert.equal(calls.filter(v=>v==="reload").length,1);
});

test("M01 rules restrict updates and deletes of existing future records and preserve H04 marker rules",()=>{
  const rules=read("firestore.m01.rules");
  const baseline=read("security-corrections/firestore.rules");
  const marker="function markerIsActive";
  assert.equal(rules.slice(rules.indexOf(marker)),baseline.slice(baseline.indexOf(marker)));
  const types=rules.match(/d\.type in \[([^\]]+)\]/)[1];
  assert.deepEqual([...types.matchAll(/'([^']+)'/g)].map(m=>m[1]).sort(),[...ALL_TYPES].sort());
  assert.match(rules,/allow get: if request.auth != null/);
  assert.match(rules,/allow list, write: if false/);
  assert.equal((rules.match(/supportedRecord\(resource.data\)/g)||[]).length,2);
  assert.match(rules,/preservesTracking\(resource.data, request.resource.data\)/);
  assert.match(rules,/nodeDeleteMarkerAllowed\(uid, id\);/);
});
