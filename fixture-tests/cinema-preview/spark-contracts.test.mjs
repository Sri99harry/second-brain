import test from "node:test";
import assert from "node:assert/strict";
import {canonicalJSON} from "../../js/sync-core.js";
import {stageCinemaRecords, inspectCinemaRecords, stampRecord} from "../../js/cinema/sync-records.js";
import {cloudPair,readCinemaPair,planCinemaPair} from "../../js/cinema/cloud-contract.js";
import {mergeCinemaScope} from "../../js/cinema/merge-candidate.js";

const uid="synthetic-owner", title={titleId:"legacy:/%🎬",titleCreatedAt:"2021-01-01T00:00:00Z"};
const details={uid,store:"details",...title}, notebook={uid,store:"notebook"};
const empty={version:1,ratingData:null,viewingData:null}, book={version:1,entries:[],references:[],techniques:[]};
const long="人/%2F:".repeat(80);
const inspect=(scope,data)=>inspectCinemaRecords(scope,data,canonicalJSON);
const merge=(scope,data,ops)=>mergeCinemaScope(scope,data,ops,canonicalJSON);
function edit(scope,before,changes) {
  const after={...before,...changes};
  after.cinemaSync=stageCinemaRecords(scope,before,after,n=>n+1,canonicalJSON);
  return after;
}
async function roundTrip(op) {
  const pair=await cloudPair(op,uid), id=(pair[0]??pair[1]).id;
  assert.ok(id.length<=200 && !id.includes("/"));
  const result=await readCinemaPair(uid,id,JSON.parse(JSON.stringify(pair)));
  assert.deepEqual(result,op);
  return result;
}

test("all personal kinds round-trip, merge out of order and replay without duplicates",async()=>{
  const rating={id:"r",criteria:{story:4},viewingId:"v",ratedAt:"legacy-date"};
  const cases=[
    [details,empty,{
      ratingData:{version:1,viewings:[rating],episodes:[{...rating,seasonNumber:0,episodeNumber:1}],
        seasons:{0:{seasonNumber:0,status:"Completed",viewings:[rating]}},unfinished:{active:true,note:"later"}},
      viewingData:{version:1,sessions:[{id:"v",createdAt:"original",note:"first"}]},
      relationships:[{id:"r",sourceId:title.titleId,targetId:"other",type:"related"}],
      wantToRewatch:true,metadata:{version:1,provider:{},manual:{year:1999},base:{year:1998},tmdbId:42,mediaType:"tv"}
    }],
    [notebook,book,{
      entries:[{...title,id:"j",referenceId:"art",createdAt:"original",text:"private"}],
      references:[{...title,id:"art",screenshots:[],techniqueIds:["t"]}],techniques:[{id:"t",name:"Light"}],
      people:[{id:long,favorite:true,notes:"notes"}],
      assessments:[{...title,id:long,key:long,personKey:long,value:"great"}],
      characters:[{id:"actor",portrayals:[{...title,key:"part"}]}],
      upcoming:[{...title,id:JSON.stringify([title.titleId,title.titleCreatedAt])},
        {id:"preferences",region:"IN",enabledSince:null,deliveredKeys:["read"]}]
    }],
    [{uid,store:"library"},{prefs:{},saved:[]},{prefs:{film:{q:"search"}},
      saved:[{id:"s",formatId:"film",name:"Saved",filters:{q:"search"}}]}],
    [{uid,store:"formats"},{assignments:{legacy:"film"}},{formats:[{id:"film",icon:"Film",name:"Film",episodic:false}]}]
  ];
  const kinds=new Set();
  for (const [scope,start,changes] of cases) {
    const local=edit(scope,start,changes);
    const ops=await Promise.all(inspect(scope,local).operations.map(roundTrip));
    for (const op of ops) kinds.add(op.record.type);
    const result=merge(scope,start,ops.reverse());
    assert.deepEqual(result.conflicts,[]);
    assert.deepEqual(merge(scope,result.data,ops).data,result.data);
    const removed={...start,cinemaSync:stageCinemaRecords(scope,result.data,start,n=>n+1,canonicalJSON)};
    const deletes=await Promise.all(inspect(scope,removed).operations.map(roundTrip));
    assert.ok(deletes.every(op=>op.kind==="delete"));
    const received=merge(scope,result.data,deletes);
    assert.deepEqual(received.conflicts,[]);
    assert.ok(inspect(scope,received.data).operations.every(op=>op.kind==="delete" && op.base.opId===op.opId));
    assert.equal(merge(scope,local,deletes).data,local);
    const {cinemaSync,...body}=result.data;
    // Follows and preferences share one unordered list.
    const byId=value=>value.upcoming ? {...value,upcoming:new Map(value.upcoming.map(r=>[r.id,r]))} : value;
    assert.deepEqual(byId(body),byId({...start,...changes}));
  }
  assert.equal(kinds.size,20);
});

test("a normalized name collision cannot hide a legacy format or change assignments",()=>{
  const scope={uid,store:"formats"};
  const format={id:"old",name:"Cinema",icon:"Film",episodic:false};
  const legacy={formats:[format],assignments:{title:"old"}};
  const remote=edit(scope,{}, {formats:[{...format,id:"new",name:"ＣＩＮＥＭＡ"}]});
  const [op]=inspect(scope,remote).operations;
  const result=merge(scope,legacy,[op]);
  assert.deepEqual(result.conflicts,[op.id]);
  assert.equal(result.data,legacy);
});

test("full inverse rejects swapped keys and owner changes, even on long deletes",async()=>{
  const people=[long+"a",long+"b","a/b","a%2Fb"].map(id=>({id,favorite:false,notes:""}));
  const first=edit(notebook,book,{people});
  const ops=inspect(notebook,first).operations;
  const pairs=await Promise.all(ops.map(op=>cloudPair(op,uid)));
  const ids=pairs.map(([live])=>live.id);
  assert.equal(new Set(ids).size,4);
  assert.equal(ids[2],"cinema_person_pref:a%2Fb");
  const swapped=[{...pairs[0][0],id:ids[1]},null];
  await assert.rejects(readCinemaPair(uid,ids[1],swapped));
  await assert.rejects(readCinemaPair("someone-else",ids[0],pairs[0]));
  assert.throws(()=>planCinemaPair(uid,ops[0],ops[1]));
  const deleted=inspect(notebook,edit(notebook,first,{people:people.slice(1)})).operations[0];
  assert.equal(deleted.createdRev,ops[0].rev);
  assert.ok(deleted.createdRev<deleted.rev);
  await roundTrip(deleted);
  const pair=await cloudPair(deleted,uid);
  assert.equal(pair[1].id,ids[0]);
  delete pair[1].createdAt;
  await assert.rejects(readCinemaPair(uid,ids[0],pair));
});

test("legacy equality stays unversioned, divergence and deletion block the whole candidate",()=>{
  const viewingData={version:1,sessions:[{id:"one",note:"original"}]};
  const legacy={...empty,viewingData,metadata:{version:1,provider:{year:2000},base:{},manual:{},legacy:"keep"}};
  const pending=edit(details,legacy,{wantToRewatch:true});
  const source=edit(details,empty,{viewingData});
  const [op]=inspect(details,source).operations;
  assert.equal(merge(details,legacy,[op]).data,legacy);
  const extra=edit(details,source,{relationships:[{id:"link",sourceId:title.titleId,targetId:"two",type:"related"}]});
  const incoming=inspect(details,extra).operations;
  const result=merge(details,pending,incoming).data;
  assert.deepEqual(result.metadata,legacy.metadata);
  assert.deepEqual(inspect(details,result).legacy,inspect(details,legacy).legacy);
  assert.deepEqual(result.cinemaSync.pending[0],pending.cinemaSync.pending[0]);
  for(const sessions of [[],[{id:"one",note:"different"}]]) {
    const changed=edit(details,extra,{viewingData:{version:1,sessions}});
    const blocked=merge(details,pending,inspect(details,changed).operations);
    assert.equal(blocked.data,pending);
    assert.deepEqual(blocked.conflicts,[op.id]);
  }
});

test("matching CAS cannot replace creation clocks, title incarnation or personal creation date",()=>{
  const entry={id:"j",...title,createdAt:"original",text:"first"};
  const [first]=inspect(notebook,edit(notebook,book,{entries:[entry]})).operations;
  const base=merge(notebook,book,[first]).data;
  const update=changes=>inspect(notebook,edit(notebook,base,{entries:[{...entry,text:"next",...changes}]})).operations[0];
  assert.equal(merge(notebook,base,[update({})]).data.entries[0].text,"next");
  const forged=update({});
  forged.createdAt="2010-01-01T00:00:00.000Z";
  forged.record=stampRecord(inspect(notebook,{...book,entries:[forged.record.meta.value]}).legacy[0],forged);
  for (const op of [forged,update({createdAt:"changed"}),update({titleCreatedAt:"replacement"})])
    assert.deepEqual(merge(notebook,base,[op]).conflicts,[first.id]);
  assert.throws(()=>merge(notebook,base,[first,first]),/duplicate/);
});
