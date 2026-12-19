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
