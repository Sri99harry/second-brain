import test from "node:test";
import assert from "node:assert/strict";
import {createSettlement} from "../js/sync-settlement.js";
import {testLocks} from "./storage-lock-fixture.mjs";
let serial=0;
function fixture() {
  const disk=new Map(), locks=testLocks();
  let owner="A";
  const storage={get length(){return disk.size;},key:i=>[...disk.keys()][i]??null,getItem:k=>disk.get(k)??null};
  const make=route=>createSettlement({storage,locks,route,owns:uid=>uid===owner,
    write:(k,v)=>disk.set(k,v),remove:k=>disk.delete(k),fingerprint:async v=>JSON.stringify(v),
    uuid:()=>String(++serial)});
  return {api:make(),make,disk,switchTo:uid=>{owner=uid;}};
}
test("ordinary node settlement never consumes a Cinema flight",async()=>{
  const {api,make}=fixture(), cinema=make("cinema-v1");
  await assert.rejects(cinema.dispatch("A",{kind:"upsert",id:"film"},async arm=>{
    await arm(null,null,{id:"film"},null);
    throw Error("Lost response");
  }));
  let reads=0;
  const pair=async()=>{reads++;return [{id:"film"},null];};
  assert.equal((await api.reconcile("A",pair)).settled,false);
  assert.equal(reads,0);
  assert.ok(api.hasEvidence("A"));
  assert.equal((await cinema.reconcile("A",pair)).settled,true);
  assert.equal(reads,1);
  assert.ok(api.suspended("A"));
});
test("Cinema restart requires the exact armed images, a current session and its own pause",async()=>{
  const {api,make}=fixture();
  const target=[{id:"film",rev:2},null], prior=[{id:"film",rev:1},null];
  await assert.rejects(api.dispatch("A",{route:"cinema-v1",localId:"local",kind:"upsert",id:"film",opId:"op"},async arm=>{
    await arm(...prior,...target);
    throw Error("lost");
  }));
  const restart=make();
  assert.ok(restart.hasCinemaFlight("A"));
  const run=(resolve,current=()=>true)=>restart.resumeCinema("A",current,resolve);
  assert.equal(await run(async()=>true),false);
  assert.equal(await run(async(_,guard,matches)=>matches([null,null])),false);
  assert.equal(await run(async(_,guard,matches)=>matches(target,[null,null])),false);
  let current=true;
  await assert.rejects(run(async(_,guard,matches)=>{
    assert.ok(await matches(target,prior));
    current=false;
    return true;
  },()=>current),/changed/);
  assert.ok(api.suspended("A") && api.hasEvidence("A"));
  const concurrent=make();
  await assert.rejects(run(async(_,guard,matches)=>{
    assert.ok(await matches(target));
    concurrent.pause("A");
    return true;
  }),/changed/);
  assert.equal(restart.suspensions("A").length,2);
  assert.ok(restart.hasEvidence("A"));
  assert.equal(await run(async(_,guard,matches)=>matches(target)),false);
});
test("Cinema restart preserves unbound pauses and mixed journals",async()=>{
  const {api,make,disk}=fixture();
  const details={route:"cinema-v1",localId:"local",kind:"upsert",id:"film",opId:"op"};
  const interrupt=async arm=>{
    await arm(null,null,{id:"film"},null);
    throw Error("lost");
  };
  await assert.rejects(api.dispatch("A",details,interrupt));
  const restart=make();
  const evidence=restart.exportEvidence("A");
  const keep=async()=>{
    assert.ok(restart.hasCinemaEvidence("A"));
    assert.equal(restart.hasCinemaFlight("A"),false);
    assert.equal(await restart.resumeCinema("A",()=>true,()=>assert.fail("Unexpected resolution")),false);
  };
  const pauseKey="sb:v1:sync-suspension:A:"+evidence.suspensionIds[0];
  disk.delete(pauseKey);
  const legacy="sb:v1:sync-paused:A";
  disk.set(legacy,"true");
  await keep();
  assert.equal(disk.get(legacy),"true");
  disk.delete(legacy);
  await assert.rejects(restart.dispatch("A",{kind:"upsert",id:"node"},interrupt));
  const mixed=restart.exportEvidence("A");
  disk.delete("sb:v1:sync-suspension:A:"+mixed.suspensionIds[0]);
  await keep();
  assert.deepEqual(restart.exportEvidence("A").dispatches,mixed.dispatches);
});
test("overlapping requests require their own authority and stale releases cannot clear another",async()=>{
  const {api,make}=fixture(), other=make();
  const a=api.pause("A"), b=other.pause("A");
  assert.notEqual(a.id,b.id);
  assert.equal((await api.reconcile("A",async()=>[],{id:b.id,token:a.token})).reason,"stale-suspension");
  const first=await api.reconcile("A",async()=>[],a);
  assert.deepEqual(first.remaining,[b.id]);
  assert.equal(api.suspended("A"),true);
  assert.equal((await api.reconcile("A",async()=>[],a)).reason,"stale-suspension");
  assert.equal((await other.reconcile("A",async()=>[],b)).remaining.length,0);
});
test("a suspension arriving during final validation survives release",async()=>{
  const {api,make}=fixture(), other=make();
  await assert.rejects(api.dispatch("A",{kind:"delete",id:"n",opId:"op"},async arm=>{
    await arm({id:"n"},null,null,{revisions:[{opId:"op"}]}); throw Error("lost");
  }));
  const a=api.pause("A"), entered=Promise.withResolvers(), finish=Promise.withResolvers();
  const releasing=api.reconcile("A",async()=>{entered.resolve(); await finish.promise;
    return [null,{revisions:[{opId:"op"}]}];},a);
  await entered.promise;
  const b=other.pause("A");
  finish.resolve();
  const result=await releasing;
  assert.equal(result.released,true);
  assert.ok(result.remaining.includes(b.id));
  assert.equal(api.suspended("A"),true);
});
test("interruption, account changes and startup inspection preserve independent requests",async()=>{
  const {api,make,switchTo}=fixture();
  const a=api.pause("A"), restarted=make();
  assert.equal((await restarted.reconcile("A",async()=>[])).released,false);
  assert.equal(restarted.suspended("A"),true);
  switchTo("B");
  await assert.rejects(restarted.reconcile("A",async()=>[],a),/ownership/);
  switchTo("A");
  assert.equal((await restarted.reconcile("A",async()=>[],a)).released,true);
});
test("active and ambiguous dispatches cannot be released before authoritative settlement",async()=>{
  const {api}=fixture(), entered=Promise.withResolvers(), finish=Promise.withResolvers();
  const flight=api.dispatch("A",{kind:"upsert",id:"n"},async arm=>{
    await arm(null,null,{id:"n"},null); entered.resolve(); await finish.promise; return "ack";
  });
  await entered.promise;
  const a=api.pause("A");
  assert.equal((await api.reconcile("A",async()=>[],a)).reason,"dispatch-active");
  finish.resolve(); await flight;
  assert.equal((await api.reconcile("A",async()=>[],a)).released,true);
  await assert.rejects(api.dispatch("A",{kind:"delete",id:"n",opId:"op"},async arm=>{
    await arm({id:"n"},null,null,{revisions:[{opId:"op"}]}); throw Error("lost");
  }));
  const b=api.pause("A");
  assert.equal((await api.reconcile("A",async()=>[{id:"n"},null],b)).settled,false);
  assert.equal((await api.reconcile("A",async()=>[null,{revisions:[{opId:"op"}]}],b)).released,true);
  assert.equal(api.suspended("A"),true); // Independent automatic ambiguity request remains.
});
