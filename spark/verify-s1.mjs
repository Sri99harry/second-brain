import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {currentBuild,evaluateClientCompatibility} from "../js/version-check.js";
import {nextDeletionMarker,nextRestorationMarker} from "../js/sync-core.js";

const project="demo-second-brain-s1";
assert.equal(process.env.GCLOUD_PROJECT,project);
assert.equal(process.env.FIRESTORE_EMULATOR_HOST,"127.0.0.1:18081");
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST,"127.0.0.1:19100");
const db="projects/"+project+"/databases/(default)/documents";
const root="http://127.0.0.1:18081/v1/"+db;
const read=file=>readFileSync(new URL(file,import.meta.url),"utf8").replaceAll("\r","").trimEnd();
const policy=JSON.parse(read("compatibility.json"));

async function google(sub) {
  const identity={sub,email:sub+"@example.invalid",email_verified:true};
  const postBody=new URLSearchParams({providerId:"google.com",id_token:JSON.stringify(identity)});
  const res=await fetch("http://127.0.0.1:19100/identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=demo",{
    method:"POST",redirect:"error",headers:{"content-type":"application/json"},
    body:JSON.stringify({postBody:String(postBody),requestUri:"http://localhost",returnSecureToken:true})});
  const {idToken,localId,error}=await res.json();
  assert.ok(res.ok && idToken && localId,error?.message);
  return {token:idToken,uid:localId};
}

// Synthetic claim variants for the local rules emulator only.
function mock(uid,provider,verified,extra={}) {
  const encode=value=>Buffer.from(JSON.stringify(value)).toString("base64url");
  const now=Math.floor(Date.now()/1000);
  return encode({alg:"none",typ:"JWT"})+"."+encode({aud:project,iss:"https://securetoken.google.com/"+project,
    sub:uid,user_id:uid,iat:now,auth_time:now,exp:now+3600,email_verified:verified,
    firebase:{sign_in_provider:provider,...extra}})+".";
}
function wire(x) {
  if (x===null) return {nullValue:null};
  if (Array.isArray(x)) return {arrayValue:x.length ? {values:x.map(wire)} : {}};
  if (typeof x==="object") return {mapValue:{fields:Object.fromEntries(Object.entries(x).map(([k,v])=>[k,wire(v)]))}};
  if (typeof x==="number") return {integerValue:String(x)};
  return typeof x==="boolean" ? {booleanValue:x} : {stringValue:x};
}
async function request(token,path,status=200,method="GET",body) {
  const headers={"content-type":"application/json"};
  if (token) headers.authorization="Bearer "+token;
  const response=await fetch(root+path,{headers,method,redirect:"error",body:JSON.stringify(body)});
  const data=await response.json();
  assert.equal(response.status,status,method+" "+path+" returned "+response.status+" "+(data.error?.message ?? ""));
  return data;
}
const put=(token,path,value,status)=>request(token,path,status,"PATCH",wire(value).mapValue);
const write=(path,value)=>({update:{name:db+path,...wire(value).mapValue}});
const commit=(token,writes,status)=>request(token,":commit",status,"POST",{writes});

test("M01 node and marker protections and default deny remain identical",()=>{
  const candidate=read("firestore.rules"), baseline=read("../firestore.m01.rules");
  const tail=text=>text.slice(text.indexOf("    function nodePath("));
  assert.equal(tail(candidate),tail(baseline).replace("allow get: if request.auth != null;","allow get: if verifiedOwner();"));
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
  for (const path of [base+"/cinemaRecords/test","/recoveryOwners/"+uid,"/recoveryAttestations/"+uid]) {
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
