import test from "node:test";
import assert from "node:assert/strict";
import {canonicalJSON,createBackup,decodeBackup,emptyPending,sha256} from "./backup-format.mjs";
import {planRecovery} from "./backup-plan.mjs";
import {nextDeletionMarker,nextRestorationMarker,deletionContext,mergeNodes} from "../js/sync-core.js";

const t = i => new Date(Date.UTC(2025,0,i)).toISOString();
function node(id="x", r=2, title="Title "+r) {
  return {id,title,meta:{rating:5},rev:r,updatedAt:t(r),
    fm:{title:t(r),"meta.rating":t(1)},fr:{title:r,"meta.rating":1}};
}
const del = nextDeletionMarker("x",null,t(1),"op1");
const restored = nextRestorationMarker("x",del,t(2));
const again = nextDeletionMarker("x",restored,t(3),"op2");
const operation = {opId:"op1",legacy:false,lifecycle:"create",at:t(1),status:"pending",context:deletionContext(null)};
const data = (nodes=[],deletionMarkers=[],pending={}) => ({nodes,deletionMarkers,
  pending:{...emptyPending(),pendingUpsertIds:[],...pending},revisionHighWater:10});
const encode = (data, options={}) => createBackup({backupId:"b1",exportedAt:t(9),accountScope:"demo",
  markerCoverage:"complete",data,...options});
const dest = (data, opts={}) => ({data,authoritative:true,accountScope:"demo",...opts});
const plan = async (source,current,opts={},header={}) =>
  planRecovery(await encode(source,header),dest(current,opts));
const first = async (...args) => (await plan(...args)).decisions[0];
const lineage = {comparableIds:["x"]};

test("canonical UTF-8 JSON, numeric keys, array order and standard digest",async()=>{
  assert.equal(canonicalJSON({"2":1,"10":2,n:{z:1,a:"\u2603"}}),'{"10":2,"2":1,"n":{"a":"\u2603","z":1}}');
  assert.equal(await sha256({}),"44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a");
  assert.notEqual(await sha256([1,2]),await sha256([2,1]));
  assert.throws(()=>canonicalJSON({bad:NaN}));
  assert.throws(()=>canonicalJSON({bad:undefined}));
});
test("v2 preserves stamps, cleared fields, opId, conflicts and bound intent",async()=>{
  const n = node(); delete n.meta.rating;
  const d = data([n],[restored],{deletedIds:["y"],deletionOps:{x:operation},
    restorations:{x:t(3)},restorationRevisions:{x:"0:"+t(1)},conflicts:{z:{at:t(5)}}});
  const b = await encode(d);
  const decoded = await decodeBackup(JSON.stringify(b));
  assert.deepEqual(decoded.data,d);
  assert.equal(decoded.verified,true);
  assert.equal(b.nodes,undefined);
  const reordered = {...b,data:{...b.data,nodes:[Object.fromEntries(Object.entries(n).reverse())]}};
  assert.deepEqual((await decodeBackup(reordered)).data,d);
});
test("tampering blocks planning for records, markers, work, manifest and identity",async()=>{
  for (const mutate of [b=>b.data.nodes[0].title="bad", b=>b.data.deletionMarkers[0].revisions.reverse(),
    b=>b.data.pending.deletedIds.push("z"), b=>b.manifest.accountScope="other", b=>b.backupId="bad"]) {
    const b = await encode(data([node()],[restored]));
    mutate(b);
    await assert.rejects(planRecovery(b,dest(data())),/digest/);
  }
});
test("independently reject rehashed count mismatch, unsupported schema and unknown app",async()=>{
  const b = await encode(data());
  b.manifest.counts.nodes++;
  const {integrity,...body} = b;
  integrity.digest = await sha256(body);
  await assert.rejects(decodeBackup(b),/counts/);
  await assert.rejects(decodeBackup({version:3,nodes:[]}),/unsupported/);
  await assert.rejects(decodeBackup({version:1,app:"other",nodes:[]}),/app/);
  await assert.rejects(decodeBackup('{"nodes":[{"id":"x","__proto__":{}}]}'),/unsafe/);
});
test("duplicates, malformed operations, counters and false completeness rejected",async()=>{
  await assert.rejects(encode(data([node(),node()])),/duplicate/);
  await assert.rejects(encode(data([],[del,del])),/duplicate/);
  await assert.rejects(encode(data([],[],{deletionOps:{x:{}}})),/operation/);
  await assert.rejects(encode(data([{...node(),rev:11}])),/HighWater/);
  await assert.rejects(encode(data(),{scope:"account",markerCoverage:"partial"}),/incomplete/);
  await assert.rejects(encode(data([],[],{pendingUpsertIds:null}),{syncState:"settled"}),/unsettled/);
});
test("legacy arrays, v1 objects and unversioned nodes stay unverified without invented dates",async()=>{
  const nodes = [{id:"x",title:"legacy"}];
  for(const raw of [nodes,{nodes},{version:1,app:"second-brain",nodes,settings:{example:"excluded"}}]) {
    const b = await decodeBackup(raw);
    assert.deepEqual(b.data.nodes,nodes);
    assert.equal(b.verified,false);
    assert.equal(b.settings,undefined);
    assert.equal(b.data.pending.pendingUpsertIds,null);
    assert.equal((await planRecovery(raw,dest(data()))).decisions[0].reason,"legacy-unverified");
    assert.equal((await planRecovery(raw,dest(data([],[del])))).decisions[0].reason,"destination-deleted");
  }
});
test("empty library and marker-only backups are valid and never delete by omission",async()=>{
  assert.equal((await first(data(),data([node()]))).reason,"absent-from-backup");
  assert.equal((await first(data([],[del]),data([node()]))).reason,"source-deleted");
  assert.equal((await decodeBackup(await encode(data([],[again])))).data.nodes.length,0);
});
test("old live copy cannot restore active, superseded or re-deleted records",async()=>{
  for(const marker of [del,restored,again,{id:"x",deletedAt:t(1)}]) {
    const decision = await first(data([node("x",8)]),data([],[marker]),lineage);
    assert.ok(["keep","review"].includes(decision.action));
    assert.equal(decision.node,undefined);
  }
  assert.equal((await first(data([node()],[restored]),data([],[del]))).reason,"destination-deleted");
});
test("history requires exact prefix even with longer revisions and same timestamps",async()=>{
  const fork = structuredClone(again);
  fork.revisions[0].opId="different";
  assert.equal((await first(data([],[fork]),data([],[restored]))).reason,"history-fork");
  assert.equal((await first(data([],[del]),data([node()],[restored]))).reason,"destination-history-newer");
  assert.equal((await first(data([node()],[restored]),data())).reason,"history-extension");
  assert.equal((await first(data([],[{...del,extra:1}]),data([],[del]))).reason,"history-envelope-mismatch");
});
test("malformed marker state, action, operation replay and dates rejected",async()=>{
  for(const m of [{...del,state:"superseded"},{...del,revisions:[]},
    {...del,deletedAt:t(2)},{...del,revisions:[{action:"restored",at:t(1)}]},
    {...again,revisions:[...restored.revisions,{...again.revisions[2],opId:"op1"}]}])
    await assert.rejects(encode(data([],[m])),/marker|revision/);
});
test("pending deletes, orphan ambiguity, intents, conflicts and pending writes never replay",async()=>{
  for(const p of [{deletedIds:["x"]},{deletionOps:{x:operation}},
    {deletionOps:{x:{...operation,status:"ambiguous"}}},{restorations:{x:t(2)}},
    {conflicts:{x:{at:t(2)}}},{pendingUpsertIds:["x"]}]) {
    const busy = data([node()],[],p), other = data([node("x",3)]);
    for (const [a,b] of [[busy,other],[other,busy]]) {
      const d = await first(a,b,lineage);
      assert.equal(d.action,"review"); assert.equal(d.node,undefined);
    }
  }
  assert.equal((await first(data([],[restored],{deletionOps:{x:operation}}),
    data([node()],[restored]))).reason,"source-pending-delete");
});
test("only a verified same-account absence can propose an addition",async()=>{
  const b = data([node()]);
  assert.equal((await first(b,data())).action,"add");
  for (const [opts,header] of [[{authoritative:false},{}],[{accountScope:"other"},{}],
    [{},{accountScope:null}],[{},{markerCoverage:"partial"}]]) {
    assert.equal((await first(b,data(),opts,header)).action,"review");
  }
  const unknown = data([],[],{pendingUpsertIds:null});
  assert.equal((await first(b,unknown)).action,"review");
  assert.equal((await first({...b,pending:emptyPending()},data())).action,"review");
});
test("stale fields cannot overwrite current state, even with a newer export date",async()=>{
  const old = data([node()]), fresh = data([node("x",4)]);
  assert.equal((await first(old,fresh,lineage)).action,"keep");
  assert.equal((await first(fresh,old)).reason,"unproven-lineage");
  assert.equal((await first(fresh,old,lineage)).action,"merge");
});
test("ties, missing history and contradictory clocks are quarantined",async()=>{
  for(const other of [node("x",2,"different"),{id:"x",title:"legacy"},
    {...node("x",3),fm:{...node().fm,title:t(1)}},{...node("x",3),fr:{}}])
    assert.equal((await first(data([other]),data([node()]),lineage)).action,"review");
});
test("independent edits preserve stamped clear using real sync-core and replan idempotently",async()=>{
  const a = node(), b = node("x",3);
  delete a.meta.rating; a.fr["meta.rating"]=4; a.fm["meta.rating"]=t(4); a.rev=4; a.updatedAt=t(4);
  const result = await first(data([b]),data([a]),lineage);
  assert.deepEqual(result.node,mergeNodes(a,b));
  assert.equal(result.node.title,b.title);
  assert.deepEqual(result.node.meta,{});
  assert.equal((await first(data([b]),data([result.node]),lineage)).action,"keep");
});
test("same millisecond revision advance requires trusted lineage",async()=>{
  const b = node("x",3); b.fm.title=t(2); b.updatedAt=t(2);
  assert.equal((await first(data([b]),data([node()]),lineage)).node.title,b.title);
});
test("stable decisions, immutable inputs and changed baseline detection",async()=>{
  const b = await encode(data([node("z"),node("a")]));
  const d = dest(data([node("m")]));
  const original = structuredClone([b,d]);
  const p = await planRecovery(b,d);
  assert.deepEqual([b,d],original);
  assert.deepEqual(p,await planRecovery(JSON.stringify(b),d));
  assert.deepEqual(p.decisions.map(x=>x.id),["a","m","z"]);
  assert.deepEqual(p.counts,{keep:1,review:0,merge:0,add:2});
  d.data.nodes[0].title="edited";
  assert.notEqual((await planRecovery(b,d)).baselineDigest,p.baselineDigest);
});

test("incomplete node and partial history cannot change a live library",async()=>{
  assert.equal((await first(data([{id:"x"}]),data())).reason,"incomplete-node");
  assert.equal((await first(data([node("x",4)]),data([node()]),lineage,
    {markerCoverage:"partial"})).reason,"unknown-source-history");
});
