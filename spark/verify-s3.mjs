import test from "node:test";
import assert from "node:assert/strict";
import {db,google,mock,wire,request,put,write,commit} from "./emulator-fixture.mjs";
import {canonicalJSON,nextDeletionMarker} from "../js/sync-core.js";
import {inspectCinemaRecords,stageCinemaRecords} from "../js/cinema/sync-records.js";
import {cloudPair} from "../js/cinema/cloud-contract.js";
import {fingerprint} from "../js/sync-settlement.js";

const {uid,token}=await google("synthetic-owner");
const other=await google("synthetic-other");
const base="/users/"+uid;
const at="2026-12-01T00:00:00.000Z";
const title={titleId:"parent",titleCreatedAt:at};
const parent=id=>({id,type:"series",title:"Synthetic",content:"",tags:[],links:[],meta:{},createdAt:at,updatedAt:at,rev:1});
await put("owner","/appMeta/owner",{uid});
for (const id of ["parent","second","third","legacy:film"]) await put(token,base+"/nodes/"+id,parent(id));
const book={version:1,entries:[],references:[],techniques:[]};
const empty={version:1,ratingData:null,viewingData:null};
const long=JSON.stringify(["人/%2F".repeat(60),'a"b',String.raw`c\d`]);
const rating={id:"score",criteria:{story:4},ratedAt:at};
const profile={id:"cast",name:"Test",favorite:true,notes:"",personality:"",arc:"",portrayalKeys:["parent","second","third"],
  portrayals:["parent","second","third"].map(titleId=>({titleId,titleCreatedAt:at,key:titleId,
    actor:"Test",personKey:"cast",actorId:42,creditId:"id",character:"Role",castIndex:0}))};
const cases=[
  [{uid,store:"details",...title},empty,{
    ratingData:{version:1,viewings:[rating],episodes:[{...rating,seasonNumber:0,episodeNumber:1}],
      seasons:{0:{seasonNumber:0,status:"Completed",viewings:[rating]}},unfinished:{active:true,note:"later"}},
    viewingData:{version:1,sessions:[{id:"v",createdAt:at,episodeNumbers:null,note:"first"}]},
    relationships:[{id:"rel",sourceId:title.titleId,targetId:"second",type:"related"}],
    wantToRewatch:true,metadata:{version:1,provider:{},manual:{year:1999},base:{year:1998},tmdbId:42,mediaType:"tv"}
  }],
  [{uid,store:"notebook"},book,{
    entries:[{...title,id:"j",referenceId:"art",createdAt:at,text:"private"}],
    references:[{...title,id:"art",screenshots:[],techniqueIds:["t"]}],techniques:[{id:"t",name:"Light"}],
    people:[{id:long,favorite:true,notes:"notes"}],
    assessments:[{...title,id:long,key:long,personKey:long,value:"great"}],
    characters:[profile],
    upcoming:[{...title,id:JSON.stringify([title.titleId,at])},
      {id:"preferences",region:"IN",enabledSince:null,deliveredKeys:["read"]}]
  }],
  [{uid,store:"library"},{prefs:{},saved:[]},{prefs:{film:{q:"search"}},
    saved:[{id:"s",formatId:"film",name:"Saved",filters:{q:"search"}}]}],
  [{uid,store:"formats"},{},{formats:[{id:"film",icon:"Film",name:"Film",episodic:false}]}],
  [{uid,store:"details",...title,titleId:"legacy:film"},empty,{wantToRewatch:true}]
];
const docs=[];
for (const [scope,before,changes] of cases) {
  const data={...before,...changes};
  data.cinemaSync=stageCinemaRecords(scope,before,data,n=>n+1,canonicalJSON);
  for (const op of inspectCinemaRecords(scope,data,canonicalJSON).operations)
    docs.push((await cloudPair(op,uid))[0]);
}
const live=id=>base+"/cinemaRecords/"+id;
const marker=id=>base+"/cinemaMarkers/"+id;
const used=op=>base+"/cinemaUsed/"+op;
const use=(id,kind,rev,op)=>write(used(op),{id,kind,rev});
const writes=d=>[write(live(d.id),d),use(d.id,"upsert",d.rev,d.meta.opId)];
const find=kind=>docs.find(d=>d.type==="cinema_"+kind);
function update(d) {
  const next=structuredClone(d);
  next.baseRev=d.rev;
  next.baseOpId=d.meta.opId;
  next.meta.opId=crypto.randomUUID();
  next.fr["meta.value"]=next.fr["meta.opId"]=++next.rev;
  return next;
}
function tomb(d) {
  const {id,type,rev,createdAt,meta:{scope,sourceId,opId}}=d;
  return {...nextDeletionMarker(id,null,at,crypto.randomUUID()),type,scope,sourceId,schemaVersion:1,
    createdAt,createdRev:d.fr["meta.sourceId"],rev:rev+1,baseRev:rev,baseOpId:opId};
}
function erase(m) {
  return [{delete:db+live(m.id)},write(marker(m.id),m),use(m.id,"delete",m.rev,m.revisions[0].opId)];
}
async function transaction(id,changes) {
  const {transaction}=await request(token,":beginTransaction",200,"POST",{});
  const rows=await request(token,":batchGet",200,"POST",{transaction,documents:[db+live(id),db+marker(id)]});
  assert.ok(rows.some(x=>x.found?.name===db+live(id)));
  assert.ok(rows.some(x=>x.missing===db+marker(id)));
  await request(token,":commit",200,"POST",{transaction,writes:changes});
}

test("S1 owner checks cover Cinema reads, writes, foreign paths and private operation IDs",async()=>{
  const d=find("format");
  for (const actor of [null,other.token,mock(uid,"google.com",false),mock(uid,"password",true),
      mock(uid,"google.com",true,{tenant:"other"})]) {
    await request(actor,live(d.id),403);
    await request(actor,marker(d.id),403);
    await commit(actor,writes(d),403);
  }
  await request(token,"/users/"+other.uid+"/cinemaRecords",403);
  await request(token,used(d.meta.opId),403);
  await commit(token,[writes(d)[1]],403);
  await commit(token,[writes(d)[0]],403);
  const orphan=tomb(d);
  orphan.baseRev=0;
  orphan.baseOpId=null;
  await commit(token,erase(orphan).slice(1),403);
  await request(token,live(d.id),404);
});

test("S2 fixtures cover all 20 kinds",()=>assert.equal(new Set(docs.map(d=>d.type)).size,20));
for (const d of docs) test(d.type+" "+d.id.slice(0,8)+" validates create and rejects unknown fields",async()=>{
  const bad=structuredClone(d);
  if (typeof bad.meta.value==="object") bad.meta.value.hidden=true;
  else bad.meta.value=false;
  await commit(token,writes(bad),403);
  await commit(token,writes(d));
  assert.deepEqual((await request(token,live(encodeURIComponent(d.id)))).fields,wire(d).mapValue.fields);
});

test("reject alternate addresses and mismatched nested identities",async()=>{
  const person=find("person_pref"), format=find("format");
  const alias="s2-"+await fingerprint([format.type,format.meta.scope,format.meta.sourceId],canonicalJSON);
  for (const [doc,id] of [[person,"s2-"+"a".repeat(64)],[format,alias]]) {
    const bad=structuredClone(doc);
    bad.id=id;
    bad.meta.opId=crypto.randomUUID();
    await commit(token,writes(bad),403);
  }
  for (const [kind,change] of [
    ["format",v=>v.episodic="yes"],["format",v=>v.name=" "],["format",v=>v.icon="unknown"],
    ["preset",v=>v.filters.hidden=true],["rating",v=>v.criteria="bad"],
    ["season_rating",v=>v.entry.id="wrong"],["journal",v=>v.titleId="second"],
    ["journal",v=>v.createdAt="changed"],["assessment",v=>v.personKey="other"],
    ["character",v=>v.portrayals[1].titleId="absent"],["character",v=>v.portrayals[2].titleId="parent"],
    ["character",v=>v.portrayals[2].titleCreatedAt="2024-01-01T00:00:00.000Z"],
    ["character",v=>{v.portrayals[1]=v.portrayals[0]; delete v.portrayalKeys;}],
    ["character",v=>v.portrayals[2].missing=false],["character",v=>v.portrayals.push(v.portrayals[0])],
    ["viewing",v=>v.createdAt="changed"],["episode_rating",v=>v.episodeNumber=0],
    ["art_ref",v=>v.titleCreatedAt="2025-01-01T00:00:00.000Z"]
  ]) {
    const bad=update(find(kind));
    change(bad.meta.value);
    await commit(token,writes(bad),403);
  }
});

test("compare and set, atomic rollback, one-time operation IDs and competing clients",async()=>{
  const d=find("technique");
  for (const change of [
    x=>x.baseOpId=crypto.randomUUID(), x=>x.baseRev=0, x=>x.fr["meta.value"]=1,
    x=>x.meta.opId=find("format").meta.opId, x=>x.meta.opId="invalid",
    x=>x.meta.scope.uid=other.uid,x=>x.meta.sourceId="other", x=>x.createdAt="2020-01-01T00:00:00.000Z",
    x=>x.rev=1,x=>x.meta.schemaVersion=2,x=>x.meta.hidden=true
  ]) {
    const bad=update(d);
    change(bad);
    await commit(token,writes(bad),403);
  }
  const a=update(d), b=update(d);
  a.meta.value.name="A"; b.meta.value.name="B";
  const invalid=update(find("format"));
  invalid.baseRev=0;
  await commit(token,[...writes(a),...writes(invalid)],403);
  assert.deepEqual((await request(token,live(d.id))).fields,wire(d).mapValue.fields);
  await transaction(d.id,writes(a));
  await commit(token,writes(b),403);
  await commit(token,writes(a),403);
  const reused=update(a);
  reused.meta.opId=d.meta.opId;
  await commit(token,writes(reused),403);
  await request(token,used(a.meta.opId),403,"DELETE");
  await put(token,used(a.meta.opId),{id:d.id,kind:"upsert",rev:9},403);
  assert.deepEqual((await request(token,live(d.id))).fields,wire(a).mapValue.fields);
});

test("extended deletion requires the complete pair and rejects replay, restoration and resurrection",async()=>{
  const d=find("person_pref"), m=tomb(d);
  const [remove,mark,proof]=erase(m);
  for(const batch of [[remove],[mark,proof],[remove,mark],[remove,proof]]) await commit(token,batch,403);
  for(const change of [x=>x.baseRev=0,x=>x.baseOpId=crypto.randomUUID(),x=>x.createdRev++,
    x=>x.sourceId+="extra",x=>x.revisions[0].opId=d.meta.opId,x=>x.extra=true]) {
    const bad=structuredClone(m);
    change(bad);
    await commit(token,erase(bad),403);
  }
  await transaction(d.id,erase(m));
  await request(token,live(d.id),404);
  await commit(token,erase(m),403);
  await request(token,marker(d.id),403,"DELETE");
  await put(token,marker(d.id),{...m,state:"superseded"},403);
  const retry=structuredClone(d);
  retry.meta.opId=crypto.randomUUID();
  await commit(token,writes(retry),403);
  await commit(token,[{delete:db+marker(d.id)},...writes(retry)],403);
  assert.deepEqual((await request(token,marker(d.id))).fields,wire(m).mapValue.fields);
});

test("valid updates and terminal deletes fit the rules budget across stores",async t=>{
  for (const d of docs) {
    if (["cinema_person_pref","cinema_technique","cinema_viewing"].includes(d.type)) continue;
    await t.test(d.type+" "+d.id.slice(0,8),async()=>{
      let next=update(d);
      await commit(token,writes(next));
      if (d.type==="cinema_character") {
        next=update(next);
        next.meta.value.portrayals.reverse();
        next.meta.value.portrayalKeys.reverse();
        await commit(token,writes(next));
      }
      await commit(token,erase(tomb(next)));
    });
  }
});

test("post-commit title checks include deletion markers and all character parents",async()=>{
  const id="parent", d=find("viewing");
  const deletion=[{delete:db+base+"/nodes/"+id},write(base+"/deletions/"+id,nextDeletionMarker(id,null,at,"title-delete"))];
  await commit(token,[...deletion,...writes(update(d))],403);
  const next=update(d);
  await commit(token,writes(next));
  await commit(token,deletion);
  await commit(token,writes(update(next)),403);
  await commit(token,erase(tomb(next)),403);
  await request(token,live(d.id));
});
