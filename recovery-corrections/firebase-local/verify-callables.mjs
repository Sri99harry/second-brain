import test,{before,after} from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {initializeApp,getApps,deleteApp} from "firebase-admin/app";
import {getAuth} from "firebase-admin/auth";
import {bindLocalCallables} from "./callables.mjs";
import {projectId,syntheticPorts} from "./local-ports.mjs";
import {bindFirestoreRegistry} from "./firestore-registry.mjs";
import {canonicalJSON} from "../../backup-corrections/backup-format.mjs";
import {digest} from "../registry-evidence.mjs";
import {nextDeletionMarker,nextRestorationMarker} from "../../js/sync-core.js";

const authUrl="http://127.0.0.1:19099/identitytoolkit.googleapis.com/v1/accounts:";
const functionUrl="http://127.0.0.1:15001/"+projectId+"/us-central1/";
const restUrl="http://127.0.0.1:18080/v1/projects/"+projectId+"/databases/(default)/documents/";
const uid="owner",id="film-007",operationId="op",attemptId="try-1";
const at="2026-12-01T00:00:00Z";
const node={id,type:"movie",title:"Local",content:"",tags:[],links:[],meta:{},createdAt:at,updatedAt:at,rev:1};
const body=value=>({body:canonicalJSON(value)});
const denied={code:"PERMISSION_DENIED",message:"Operation unavailable."};
let admin,owner,other,anonymous,ports,db;
async function post(url,data,token) {
  const headers={"content-type":"application/json"};
  if (token) headers.authorization="Bearer "+token;
  const response=await fetch(url,{method:"POST",headers,body:JSON.stringify(data),
    redirect:"error",signal:AbortSignal.timeout(45000)});
  return response.json();
}
async function call(name,data,auth=owner) {
  const {result,error}=await post(functionUrl+name,{data},auth?.rawToken);
  if (error) throw Object.assign(new Error(error.message),{code:error.status});
  return result;
}
async function account(uid) {
  const email=uid+"@example.invalid",password=randomUUID();
  await admin.createUser({uid,email,emailVerified:true,password});
  const {idToken}=await post(authUrl+"signInWithPassword?key=demo",{email,password,returnSecureToken:true});
  assert.ok(idToken);
  return {uid,rawToken:idToken};
}
before(async()=>{
  ports=syntheticPorts();
  db=ports.db;
  admin=getAuth(initializeApp({projectId}));
  owner=await account(uid);
  other=await account("second");
  const {idToken}=await post(authUrl+"signUp?key=demo",{returnSecureToken:true});
  assert.ok(idToken);
  anonymous={rawToken:idToken};
});
after(async()=>{await Promise.all(getApps().map(deleteApp));});

// Only this trusted synthetic fixture can seed approval, retirement and
// otherwise impossible unmarked loss. No callable can perform these writes.
async function seed(uid) {
  const root=db.collection("recoveryOwners").doc(uid), control=root.collection("control");
  const user=db.collection("users").doc(uid),target=user.collection("nodes").doc(id);
  const marker=user.collection("deletions").doc(id);
  const scope={uid,writerGeneration:7,policyVersion:2,retirementId:randomUUID()};
  const issuedAt=Date.now()-1000,expiresAt=issuedAt+600000;
  const origin="synthetic-"+uid,writerDigest=digest({uid,writerId:"current"});
  const state={owner:uid,origin,writerGeneration:7,policyVersion:2,writerDigest,eventsDigest:digest([])};
  const fence={...scope,previousGeneration:6,origin,fencedAt:issuedAt};
  const statement={domain:"second-brain/writer-retirement/v1",fence,writerDigest,issuedAt,expiresAt,
    directNodesDenied:true,directMarkersDenied:true,offlineReplayDenied:true,priorDispatchFenced:true};
  const evidence={issuedAt,expiresAt,activatedAt:issuedAt,signature:ports.attestRetirement(statement)};
  const batch=db.batch();
  batch.create(root,body({...scope,grantDigest:null}));
  batch.create(control.doc("authority"),body(state));
  batch.create(control.doc("retirement"),body({fence,evidence}));
  batch.create(root.collection("history").doc("0"),body(origin));
  batch.create(target,node);
  await batch.commit();
  const request=data=>({auth:{uid},data});
  const action=(attemptId="try-1")=>({operationId,attemptId,id,contentDigest:digest(node)});
  async function approve(file) {
    const sourceDigest=file.integrity.digest;
    const input={sourceDigest,candidateIds:[id],storageGeneration:4};
    const grant={...scope,...input,operationId,active:true,policy:"additions-only",issuedAt,expiresAt};
    const owner={...scope,grantDigest:digest(grant)};
    const batch=db.batch();
    batch.create(control.doc("approval"),body(grant));
    batch.set(root,body(owner));
    await batch.commit();
    return {input,owner};
  }
  return {root,control,user,target,marker,state,request,action,approve,
    op:root.collection("operations").doc(operationId)};
}
async function prepared(uid) {
  const f=await seed(uid), api=bindFirestoreRegistry(ports);
  const file=await api.registerExport(f.request({}));
  const {input,owner}=await f.approve(file);
  await api.requestGrant(f.request(input));
  const source={operationId,backupInput:canonicalJSON(file)};
  await api.source(f.request(source));
  await f.target.delete();
  return {...f,api,source,owner};
}

test("all eight Functions workers share Firestore and enforce owner, approval and replay",async()=>{
  const f=await seed(uid);
  for (const auth of [null,anonymous,{rawToken:"invalid"}])
    await assert.rejects(call("registerExport",{},auth),{code:"UNAUTHENTICATED"});
  await assert.rejects(call("registerExport",{auth:{uid}}),{code:"INVALID_ARGUMENT"});
  const file=await call("registerExport",{});
  assert.equal(file.manifest.accountScope,uid);
  assert.deepEqual(file.data.nodes,[node]);
  const sourceDigest=file.integrity.digest;
  assert.deepEqual(await call("getExport",{sourceDigest}),file);
  const grant={sourceDigest,candidateIds:[id],storageGeneration:4};
  await assert.rejects(call("requestGrant",grant),denied);
  const {owner:pin}=await f.approve(file);
  await assert.rejects(call("requestGrant",{...grant,candidateIds:["other"]}),denied);
  assert.deepEqual(await call("requestGrant",grant),{operationId,sourceDigest});
  await assert.rejects(call("requestGrant",grant),denied);
  const source={operationId,backupInput:canonicalJSON(file)},action=f.action(),receipt={...source,attemptId};
  await assert.rejects(call("create",action),denied);
  assert.equal((await call("inspectOperation",{operationId})).uid,uid);
  assert.deepEqual((await call("source",source)).claim.candidateIds,[id]);
  await f.target.delete();
  const requests={registerExport:{},getExport:{sourceDigest},requestGrant:grant,inspectOperation:{operationId},
    source,create:action,cancel:action,receipt};
  for (const [name,data] of Object.entries(requests)) {
    await assert.rejects(call(name,{...data,uid}),{code:"INVALID_ARGUMENT"});
    await assert.rejects(call(name,data,other),denied);
  }
  assert.equal((await call("cancel",action)).result,"cancelled");
  assert.equal((await call("create",action)).result,"cancelled");
  assert.equal((await call("receipt",receipt)).claim.kind,"definitive-non-commit");
  const fresh=f.action("fresh");
  const created=await call("create",fresh);
  assert.equal(created.result,"created");
  assert.deepEqual(await call("create",fresh),created);
  const proof=await call("receipt",{...receipt,attemptId:"fresh"});
  assert.equal(proof.claim.id,id);
  assert.match(proof.signature,/^[a-f0-9]{128}$/);
  assert.deepEqual(await bindFirestoreRegistry(ports).receipt(f.request({...receipt,attemptId:"fresh"})),proof);
  assert.deepEqual((await f.target.get()).data(),node);
  await f.root.set(body({...pin,grantDigest:null}));
  await assert.rejects(call("receipt",{...receipt,attemptId:"fresh"}),denied);
  await f.root.set(body(pin));
  const pending=f.root.collection("outbox").doc("offline");
  await pending.create(body({committed:null,original:action}));
  await assert.rejects(call("registerExport",{}),denied);
  await assert.rejects(call("inspectOperation",{operationId}),denied);
  assert.deepEqual((await pending.get()).data(),body({committed:null,original:action}));
});

test("unverified, mismatched and disabled identities fail before registry access",async()=>{
  let loads=0;
  const {registerExport}=bindLocalCallables(()=>{loads++;return ports;});
  const run=auth=>registerExport.run({auth,data:{}});
  const rejected={code:"unauthenticated"};
  for (const auth of [undefined,{uid},{uid,rawToken:other.rawToken},{uid,rawToken:"invalid"}])
    await assert.rejects(run(auth),rejected);
  await admin.updateUser(other.uid,{disabled:true});
  await assert.rejects(run(other),rejected);
  for (const name of ["FIREBASE_AUTH_EMULATOR_HOST","FIRESTORE_EMULATOR_HOST"]) {
    const host=process.env[name];
    try {
      delete process.env[name];
      await assert.rejects(run(owner),{code:"failed-precondition"});
    } finally { process.env[name]=host; }
  }
  assert.equal(loads,0);
});

test("concurrent calls serialize one winner and replay the immutable result",async()=>{
  const f=await prepared("races"),req=f.request(f.action());
  const another=bindFirestoreRegistry(ports);
  const [first,second]=await Promise.all([f.api.create(req),another.create(req)]);
  assert.deepEqual(first,second);
  assert.equal(first.result,"created");
  const outcome=f.op.collection("attempts").doc(attemptId);
  const original=await outcome.get();
  assert.deepEqual((await f.target.get()).data(),node);
  assert.deepEqual(await another.cancel(req),first);
  await assert.rejects(f.api.create(f.request(f.action("replacement"))));
  await assert.rejects(f.api.create(f.request({...f.action(),contentDigest:"0".repeat(64)})));
  assert.ok(original.updateTime.isEqual((await outcome.get()).updateTime));
  assert.equal((await f.op.collection("attempts").get()).size,1);
  const g=await prepared("competing");
  const race=await Promise.allSettled(["first","second"].map(key=>g.api.create(g.request(g.action(key)))));
  assert.equal(race.filter(x=>x.status==="fulfilled" && x.value.result==="created").length,1);
  assert.equal((await g.op.collection("reservations").get()).size,1);
  assert.equal((await g.op.collection("attempts").get()).size,1);
});

test("post-staging expiry rolls back both writes and generation fencing survives interruption",async()=>{
  const f=await prepared("rollback"),req=f.request(f.action());
  let expired=false;
  const interrupted=bindFirestoreRegistry({...ports,
    readAttestation:statement=>{expired=true;return ports.readAttestation(statement);},
    now:()=>expired ? Number.MAX_SAFE_INTEGER : Date.now()});
  await assert.rejects(interrupted.create(req));
  assert.ok(expired);
  const reservation=f.op.collection("reservations").doc(attemptId);
  const attempt=f.op.collection("attempts").doc(attemptId);
  assert.ok((await reservation.get()).exists);
  assert.equal((await f.target.get()).exists,false);
  assert.equal((await attempt.get()).exists,false);
  await assert.rejects(f.api.create(f.request(f.action("late"))));
  // Exercise a server-side atomic commit failure as well as callback rollback.
  const batch=db.batch();
  batch.create(f.target,node);
  batch.create(reservation,body({duplicate:true}));
  await assert.rejects(batch.commit(),{code:6});
  assert.equal((await f.target.get()).exists,false);
  const fence=db.batch();
  fence.set(f.control.doc("authority"),body({...f.state,writerGeneration:8}));
  fence.set(f.root,body({...f.owner,writerGeneration:8}));
  await fence.commit();
  await assert.rejects(f.api.create(req));
  await assert.rejects(f.api.cancel(req));
  await assert.rejects(f.api.receipt(f.request({...f.source,attemptId})));
  assert.equal((await f.target.get()).exists,false);
  assert.equal((await attempt.get()).exists,false);
  assert.ok((await reservation.get()).exists);
});

test("retained active and superseded markers exclude recovery and preserve exact skip evidence",async()=>{
  for (const restored of [false,true]) {
    const f=await prepared(restored ? "restored" : "deleted");
    const deleted=nextDeletionMarker(id,null,at,"delete-007");
    const events=restored ? [deleted,nextRestorationMarker(id,deleted,at)] : [deleted];
    const marker=events.at(-1),live={...node,rev:2,deleted:false};
    const batch=db.batch();
    if (restored) batch.create(f.target,live);
    events.forEach((event,i)=>batch.create(f.root.collection("history").doc(String(i+1)),body(event)));
    batch.set(f.control.doc("authority"),body({...f.state,eventsDigest:digest(events)}));
    batch.create(f.marker,marker);
    await batch.commit();
    await assert.rejects(f.api.source(f.request(f.source)));
    assert.equal((await f.api.create(f.request(f.action()))).result,"skipped");
    const {claim}=await f.api.receipt(f.request({...f.source,attemptId}));
    assert.equal(claim.kind,"skip-verified");
    assert.deepEqual(claim.observation.serverMarker,marker);
    assert.deepEqual((await f.marker.get()).data(),marker);
    assert.deepEqual((await f.target.get()).data(),restored ? live : undefined);
    await f.root.collection("history").doc("1").delete();
    await assert.rejects(f.api.receipt(f.request({...f.source,attemptId})));
  }
});

test("missing or malformed M01 records and stale protected authority fail closed",async()=>{
  const f=await seed("unsupported"),api=bindFirestoreRegistry(ports);
  for (const patch of [{type:"unsupported"},{schemaVersion:2},{id:"renamed"},{rev:0}]) {
    await f.target.set({...node,...patch});
    await assert.rejects(api.registerExport(f.request({})));
  }
  assert.equal((await f.root.collection("exports").get()).size,0);
  const g=await prepared("stale");
  await g.control.doc("authority").set(body({...g.state,writerDigest:"0".repeat(64)}));
  await assert.rejects(g.api.create(g.request(g.action())));
  assert.equal((await g.op.collection("reservations").get()).size,0);
});

// REST with Firebase ID tokens evaluates rules. The Admin SDK bypasses them.
function wire(value) {
  if (value===null) return {nullValue:null};
  if (typeof value==="boolean") return {booleanValue:value};
  if (Array.isArray(value)) return {arrayValue:{values:value.map(wire)}};
  if (typeof value==="number") return {integerValue:String(value)};
  if (typeof value==="object")
    return {mapValue:{fields:Object.fromEntries(Object.entries(value).map(([k,v])=>[k,wire(v)]))}};
  return {stringValue:value};
}
test("candidate rules fence owner and foreign direct writes including atomic legacy deletion",async()=>{
  const reader=await account("reader"),f=await seed(reader.uid);
  async function status(auth,path,method="GET",value) {
    const headers={"content-type":"application/json"};
    if (auth) headers.authorization="Bearer "+auth.rawToken;
    const response=await fetch(restUrl+path,{method,headers,redirect:"error",
      body:value ? JSON.stringify(wire(value).mapValue) : undefined});
    await response.text();
    return response.status;
  }
  assert.equal(await status(reader,f.target.path),200);
  for (const auth of [owner,anonymous,null]) assert.equal(await status(auth,f.target.path),403);
  for (const auth of [reader,owner]) {
    for (const path of [f.root.path,f.control.doc("approval").path,f.op.path,
      f.op.collection("attempts").doc("foreign").path,f.root.collection("history").doc("0").path]) {
      assert.equal(await status(auth,path),403);
      assert.equal(await status(auth,path,"PATCH",body(node)),403);
      assert.equal(await status(auth,path,"DELETE"),403);
    }
    assert.equal(await status(auth,f.target.path,"PATCH",{...node,rev:2}),403);
    assert.equal(await status(auth,f.target.path,"DELETE"),403);
    assert.equal(await status(auth,f.user.collection("nodes").doc("new").path,"PATCH",{...node,id:"new"}),403);
  }
  const marker=nextDeletionMarker(id,null,at,"delete-007");
  const name=ref=>"projects/"+projectId+"/databases/(default)/documents/"+ref.path;
  const result=await post(restUrl.slice(0,-1)+":commit",{writes:[
    {delete:name(f.target)},{update:{name:name(f.marker),...wire(marker).mapValue}}
  ]},reader.rawToken);
  assert.equal(result.error.status,"PERMISSION_DENIED");
  assert.deepEqual((await f.target.get()).data(),node);
  assert.equal((await f.marker.get()).exists,false);
  await db.batch().delete(f.target).create(f.marker,marker).commit();
  assert.equal(await status(reader,f.marker.path),200);
  assert.equal(await status(owner,f.marker.path),403);
  assert.equal(await status(reader,f.marker.path,"PATCH",nextRestorationMarker(id,marker,at)),403);
  assert.equal(await status(reader,f.marker.path,"DELETE"),403);
  assert.deepEqual((await f.marker.get()).data(),marker);
});
