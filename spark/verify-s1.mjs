import test from "node:test";
import assert from "node:assert/strict";
import {db,read,google,mock,wire,request,put,write,commit} from "./emulator-fixture.mjs";
import {currentBuild,evaluateClientCompatibility} from "../js/version-check.js";
import {nextDeletionMarker,nextRestorationMarker} from "../js/sync-core.js";

const policy=JSON.parse(read("compatibility.json"));

test("M01 node and marker protections and default deny remain identical",()=>{
  const candidate=read("firestore.rules"), baseline=read("../firestore.m01.rules");
  const tail=text=>text.slice(text.indexOf("    function nodePath("));
  const withoutCinema=candidate.replace(/    \/\/ Begin Spark Cinema[\s\S]*?    \/\/ End Spark Cinema\n\n/,"");
  assert.equal(tail(withoutCinema),tail(baseline).replace("allow get: if request.auth != null;","allow get: if verifiedOwner();"));
});

test("policy matches the current build and rejects retired clients and protocols",()=>{
  assert.equal(policy.latestBuildId,currentBuild.buildId);
  assert.equal(policy.minClientVersion,currentBuild.clientVersion);
  assert.equal(policy.minProtocolVersion,currentBuild.protocolVersion);
  assert.equal(evaluateClientCompatibility(currentBuild,policy).status,"compatible");
  for(const override of [{clientVersion:81},{protocolVersion:1}])
    assert.equal(evaluateClientCompatibility({...currentBuild,...override},policy).uploadAllowed,false);
});

const at="2026-12-01T00:00:00Z",id="film-007";
const node={id,type:"movie",title:"Local",content:"",tags:[],links:[],meta:{},createdAt:at,updatedAt:at,rev:1};
const ownerPath="/appMeta/owner",policyPath="/appMeta/compatibility";
const admin="owner"; // Firestore emulator fixture setup only.
const {token,uid}=await google("synthetic-owner");
const other=await google("synthetic-other");
const base="/users/"+uid,record=base+"/nodes/"+id,marker=base+"/deletions/"+id;

test("missing, empty and ambiguous owner pins fail closed and clients cannot self-enroll",async()=>{
  await put(admin,policyPath,policy);
  await put(token,ownerPath,{uid},403);
  for (const pin of [null,{uid:""},{uid,extra:true},{uid:[uid]}]) {
    if (pin) await put(admin,ownerPath,pin);
    await request(token,policyPath,403);
    await put(token,record,node,403);
  }
});

test("only the pinned verified Google account can read policy and its own collections",async()=>{
  await put(admin,ownerPath,{uid});
  assert.deepEqual((await request(token,policyPath)).fields,wire(policy).mapValue.fields);
  await request(token,ownerPath,403);
  await request(token,"/appMeta",403);
  for (const path of [policyPath,ownerPath]) {
    await put(token,path,{uid},403);
    await request(token,path,403,"DELETE");
  }
  await put(token,record,node);
  await request(token,base+"/nodes");
  await request(token,base+"/deletions");
  for (const actor of [null,other.token,mock(uid,"google.com",false),mock(uid,"google.com",undefined),
    mock(uid,"google.com",true,{tenant:"other"}),mock(uid,"password",true),mock(uid,"anonymous",true)]) {
    for (const path of [policyPath,record,marker]) await request(actor,path,403);
    await put(actor,record,{...node,rev:2},403);
  }
  const foreign="/users/"+other.uid+"/nodes/"+id;
  for (const actor of [token,other.token]) await put(actor,foreign,node,403);
  for (const path of [base+"/cinemaUsed/test","/recoveryOwners/"+uid,"/recoveryAttestations/"+uid]) {
    await request(token,path,403);
    await put(token,path,{uid},403);
  }
});

test("supported edits, atomic deletion and explicit restoration preserve identity and marker history",async()=>{
  await put(admin,ownerPath,{uid});
  await put(token,record,node);
  for (const invalid of [{id:"renamed"},{type:"cinema_rating"},{schemaVersion:2},{createdAt:"2025-01-01T00:00:00Z"}])
    await put(token,record,{...node,...invalid},403);
  await put(token,record,{...node,rev:2});
  await put(token,record,node,403);
  const deleted=nextDeletionMarker(id,null,at,"delete-007");
  const remove=[{delete:db+record},write(marker,deleted)];
  await request(token,record,403,"DELETE");
  await put(token,marker,deleted,403);
  await commit(other.token,remove,403);
  await commit(token,remove);
  await request(token,marker,403,"DELETE");
  const restored=nextRestorationMarker(id,deleted,"2026-12-02T00:00:00Z");
  const live={...node,rev:3,deleted:false};
  await put(token,record,live,403);
  await put(token,marker,restored,403);
  const altered=structuredClone(restored);
  altered.revisions[0].opId="changed-007";
  await commit(token,[write(record,live),write(marker,altered)],403);
  await commit(token,[write(record,live),write(marker,restored)]);
  assert.deepEqual((await request(token,marker)).fields,wire(restored).mapValue.fields);
  assert.equal((await request(token,record)).fields.id.stringValue,id);
});
