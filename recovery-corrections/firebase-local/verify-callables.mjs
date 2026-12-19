import test,{before,after} from "node:test";
import assert from "node:assert/strict";
import {generateKeyPairSync,randomUUID,sign} from "node:crypto";
import {writeFileSync,unlinkSync} from "node:fs";
import {initializeApp,getApps,deleteApp} from "firebase-admin/app";
import {getAuth} from "firebase-admin/auth";
import {bindLocalCallables} from "./callables.mjs";
import {projectId} from "./local-ports.mjs";
import {syntheticPorts} from "./test-ports.mjs";
import {bindFirestoreRegistry} from "./firestore-registry.mjs";
import {retainCoverage} from "./firestore-coverage.mjs";
import {canonicalJSON} from "../../backup-corrections/backup-format.mjs";
import {digest} from "../registry-evidence.mjs";
import {nextDeletionMarker,nextRestorationMarker} from "../../js/sync-core.js";
import {verifyHostIntegration} from "./verify-host.mjs";

const authUrl="http://127.0.0.1:19099/identitytoolkit.googleapis.com/v1/accounts:";
const functionUrl="http://127.0.0.1:15001/"+projectId+"/us-central1/";
const restUrl="http://127.0.0.1:18080/v1/projects/"+projectId+"/databases/(default)/documents/";
const uid="owner",id="film-007",operationId="op",attemptId="try-1";
const at="2026-12-01T00:00:00Z";
const node={id,type:"movie",title:"Local",content:"",tags:[],links:[],meta:{},createdAt:at,updatedAt:at,rev:1};
const body=value=>({body:canonicalJSON(value)});
const denied={code:"PERMISSION_DENIED",message:"Operation unavailable."};
let admin,owner,other,anonymous,ports,db;
const issuers=Array.from({length:2},()=>generateKeyPairSync("ec",{namedCurve:"P-256"}));
const [signCoverage,signRetirement]=issuers.map(({privateKey})=>statement=>
  sign("sha256",Buffer.from(canonicalJSON(statement)),{key:privateKey,dsaEncoding:"ieee-p1363"}).toString("hex"));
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
  writeFileSync(process.env.SB_F3_PUBLIC_PINS,JSON.stringify(issuers.map(({publicKey})=>
    publicKey.export({type:"spki",format:"pem"}))),{flag:"wx"});
  ports=syntheticPorts();
  db=ports.db;
  admin=getAuth(initializeApp({projectId}));
  owner=await account(uid);
  other=await account("second");
  const {idToken}=await post(authUrl+"signUp?key=demo",{returnSecureToken:true});
  assert.ok(idToken);
  anonymous={rawToken:idToken};
});
after(async()=>{
  await Promise.all(getApps().map(deleteApp));
  if (ports) unlinkSync(process.env.SB_F3_PUBLIC_PINS);
});

// Only this trusted synthetic fixture can seed approval, retirement and
// otherwise impossible unmarked loss. No callable can perform these writes.
async function seed(uid,{retain=true}={}) {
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
  const evidence={issuedAt,expiresAt,activatedAt:issuedAt,signature:signRetirement(statement)};
  const retirement={fence,evidence};
  const batch=db.batch();
  batch.create(root,body({...scope,grantDigest:null}));
  batch.create(control.doc("authority"),body(state));
  batch.create(target,node);
  await batch.commit();
  // The issuer is given a complete synthetic sequence. It never reads the
  // recovery ledger or derives coverage from the current user collection.
  const head=db.collection("recoveryAttestations").doc(uid);
  async function issue(events,prior,overrides={},proof=retirement) {
    const claim={domain:"second-brain/firestore-coverage/v1",coverage:"inception-through-read",
      ...scope,origin,version:(prior?.statement.version ?? 0)+1,previousDigest:prior ? digest(prior) : null,
      writerDigest,retirementDigest:digest(proof),count:events.length,eventsDigest:digest(events),
      issuedAt,expiresAt,...overrides};
    const value=body({uid,version:claim.version,checkpointDigest:digest(claim)});
    const write=prior ? await head.set(value) : await head.create(value);
    const statement={...claim,anchorVersion:[write.writeTime.seconds,write.writeTime.nanoseconds]};
    return {events,checkpoint:{statement,retirement:proof,signature:signCoverage(statement)}};
  }
  let initial;
  if (retain) {
    initial=await issue([],null);
    await retainCoverage(ports,uid,initial);
  }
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
  return {uid,root,control,user,target,marker,state,request,action,approve,head,issue,initial,retirement,statement,
    op:root.collection("operations").doc(operationId)};
}
async function prepared(uid) {
  const f=await seed(uid), api=bindFirestoreRegistry(ports);
  const file=await api.registerExport(f.request({}));
  const {input,owner}=await f.approve(file);
  await api.requestGrant(f.request(input));
  const hold={operationId,grantDigest:owner.grantDigest,suspensionId:randomUUID(),token:randomUUID()};
  await api.beginRecovery(f.request(hold));
  const source={operationId,backupInput:canonicalJSON(file)};
  await api.source(f.request(source));
  await f.target.delete();
  return {...f,api,source,owner,action:key=>({...f.action(key),...hold})};
}

verifyHostIntegration({account,seed,call,ports:()=>ports});

test("F5 Functions workers share Firestore and enforce owner, approval and replay",async()=>{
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
  const hold={operationId,grantDigest:pin.grantDigest,suspensionId:randomUUID(),token:randomUUID()};
  await assert.rejects(call("create",f.action()),{code:"INVALID_ARGUMENT"});
  await call("beginRecovery",hold);
  const source={operationId,backupInput:canonicalJSON(file)},action={...f.action(),...hold},receipt={...source,attemptId};
  await assert.rejects(call("create",action),denied);
  assert.equal((await call("inspectOperation",{operationId})).uid,uid);
  assert.deepEqual((await call("source",source)).claim.candidateIds,[id]);
  await f.target.delete();
  const requests={registerExport:{},getExport:{sourceDigest},requestGrant:grant,inspectOperation:{operationId},
    source,create:action,cancel:action,receipt,beginRecovery:hold,settleRecovery:{...hold,journalInput:"{}"}};
  for (const [name,data] of Object.entries(requests)) {
    await assert.rejects(call(name,{...data,uid}),{code:"INVALID_ARGUMENT"});
    await assert.rejects(call(name,data,other),denied);
  }
  assert.equal((await call("cancel",action)).result,"cancelled");
  assert.equal((await call("create",action)).result,"cancelled");
  assert.equal((await call("receipt",receipt)).claim.kind,"definitive-non-commit");
  const fresh={...f.action("fresh"),...hold};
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
  await pending.create(body({committed:null,original:f.action()}));
  await assert.rejects(call("registerExport",{}),denied);
  await assert.rejects(call("inspectOperation",{operationId}),denied);
  assert.deepEqual((await pending.get()).data(),body({committed:null,original:f.action()}));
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

test("F5 concurrent calls serialize one winner and replay the immutable result",async()=>{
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

test("F5 post-staging expiry rolls back both writes and generation fencing survives interruption",async()=>{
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
    batch.create(f.marker,marker);
    await batch.commit();
    await retainCoverage(ports,f.uid,await f.issue(events,f.initial.checkpoint));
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
    for (const path of [f.root.path,f.head.path,f.root.collection("checkpoints").doc("1").path,
      f.control.doc("approval").path,f.op.path,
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

test("explicit empty inception and valid retirement are mandatory before even an export",async()=>{
  const f=await seed("unproven",{retain:false}),api=bindFirestoreRegistry(ports);
  const capture=()=>api.registerExport(f.request({}));
  await assert.rejects(capture());
  const bundle=await f.issue([],null);
  await assert.rejects(capture());
  const forged=structuredClone(bundle);
  forged.checkpoint.signature="0".repeat(128);
  await assert.rejects(retainCoverage(ports,f.uid,forged));
  await assert.rejects(retainCoverage(ports,"different",bundle));
  assert.equal((await f.root.collection("history").get()).size,0);
  assert.equal((await f.control.doc("retirement").get()).exists,false);
  assert.equal(await retainCoverage(ports,f.uid,bundle),1);
  assert.equal((await capture()).manifest.accountScope,f.uid);
  await f.control.doc("retirement").delete();
  await assert.rejects(capture());
  await assert.rejects(retainCoverage(ports,f.uid,bundle));
});

test("an existing F2 ledger requires exact independent evidence and is never rewritten",async()=>{
  const f=await seed("baseline",{retain:false}),api=bindFirestoreRegistry(ports);
  const marker=nextDeletionMarker(id,null,at,"delete-007");
  const history=f.root.collection("history"),retirement=f.control.doc("retirement");
  await db.batch().delete(f.target).create(f.marker,marker)
    .create(history.doc("0"),body(f.state.origin)).create(history.doc("1"),body(marker))
    .set(f.control.doc("authority"),body({...f.state,eventsDigest:digest([marker])})).commit();
  const bundle=await f.issue([marker],null);
  await assert.rejects(retainCoverage(ports,f.uid,bundle));
  await retirement.create(body(f.retirement));
  await assert.rejects(api.registerExport(f.request({})));
  const refs=[history.doc("0"),history.doc("1"),retirement,f.control.doc("authority"),f.marker];
  const before=await db.getAll(...refs);
  await retainCoverage(ports,f.uid,bundle);
  const after=await db.getAll(...refs);
  for (const [i,doc] of before.entries()) assert.ok(doc.updateTime.isEqual(after[i].updateTime));
  const file=await api.registerExport(f.request({}));
  assert.deepEqual(file.data.deletionMarkers,[marker]);
});

test("coverage and each retirement guarantee need independent, current signatures",async()=>{
  for (const route of ["directNodesDenied","directMarkersDenied","offlineReplayDenied","priorDispatchFenced"]) {
    const f=await seed("route-"+route,{retain:false});
    const proof=structuredClone(f.retirement);
    proof.evidence.signature=signRetirement({...f.statement,[route]:false});
    const bundle=await f.issue([],null,{},proof);
    await assert.rejects(retainCoverage(ports,f.uid,bundle));
    assert.equal((await f.root.collection("checkpoints").get()).size,0);
  }
  const invalid=[{coverage:"partial"},{origin:"other"},{count:1},{writerGeneration:6},
    {writerDigest:"0".repeat(64)},{policyVersion:1},{retirementId:"previous"},
    {issuedAt:Date.now()+60000},{expiresAt:Date.now()-1}];
  for (const [i,patch] of invalid.entries()) {
    const f=await seed("stale-"+i,{retain:false});
    await assert.rejects(retainCoverage(ports,f.uid,await f.issue([],null,patch)));
  }
  const g=await seed("retired");
  const deadline=g.retirement.evidence.expiresAt;
  await assert.rejects(bindFirestoreRegistry({...ports,now:()=>deadline}).registerExport(g.request({})));
  assert.throws(()=>bindFirestoreRegistry({...ports,coverageKey:ports.historyKey}));
});

test("append original images once, reject omissions, stale heads and mismatched prefixes",async()=>{
  const f=await seed("append"),api=bindFirestoreRegistry(ports);
  const capture=()=>api.registerExport(f.request({}));
  const history=f.root.collection("history");
  const first=nextDeletionMarker(id,null,at,"delete-007");
  const restored=nextRestorationMarker(id,first,at);
  const again=nextDeletionMarker(id,restored,at,"delete-008");
  const pending=f.root.collection("outbox").doc("queued"),original=body({committed:null,original:f.action()});
  await db.batch().delete(f.target).create(f.marker,first).commit();
  const second=await f.issue([first],f.initial.checkpoint);
  await assert.rejects(capture());
  await assert.rejects(retainCoverage(ports,f.uid,{...second,events:[]}));
  const [one,two]=await Promise.all([retainCoverage(ports,f.uid,second),retainCoverage(ports,f.uid,second)]);
  assert.deepEqual([one,two],[2,2]);
  const retained=await history.doc("1").get();
  assert.deepEqual(retained.data(),body(first));
  await assert.rejects(retainCoverage(ports,f.uid,f.initial));
  await f.marker.set(again);
  const third=await f.issue([first,restored,again],second.checkpoint);
  await assert.rejects(retainCoverage(ports,f.uid,{...third,events:[first,again]}));
  assert.equal((await history.doc("2").get()).exists,false);
  await pending.create(original);
  await retainCoverage(ports,f.uid,third);
  assert.deepEqual((await pending.get()).data(),original);
  await assert.rejects(capture());
  assert.ok(retained.updateTime.isEqual((await history.doc("1").get()).updateTime));
  assert.deepEqual((await history.doc("2").get()).data(),body(restored));
  assert.deepEqual((await history.doc("3").get()).data(),body(again));
  const substitute=nextDeletionMarker(id,null,at,"alternate-007");
  await f.marker.set(substitute);
  const replacement=await f.issue([substitute],third.checkpoint);
  await assert.rejects(retainCoverage(ports,f.uid,replacement));
  assert.equal((await history.get()).size,4);
});

test("rolling back markers, ledger, controls and a once-valid signed head cannot reopen creation",async()=>{
  const f=await prepared("rollback-proof");
  const old=(await f.head.get()).data(),request=f.request(f.action());
  const marker=nextDeletionMarker(id,null,at,"delete-007");
  await f.marker.create(marker);
  await retainCoverage(ports,f.uid,await f.issue([marker],f.initial.checkpoint));
  const batch=db.batch();
  batch.delete(f.marker);
  batch.delete(f.root.collection("history").doc("1"));
  batch.delete(f.root.collection("checkpoints").doc("2"));
  batch.set(f.control.doc("authority"),body(f.state));
  await batch.commit();
  await assert.rejects(f.api.create(request));
  await f.head.set(old);
  await assert.rejects(bindFirestoreRegistry(ports).create(request));
  await assert.rejects(retainCoverage(ports,f.uid,f.initial));
  assert.equal((await f.target.get()).exists,false);
  assert.equal((await f.op.collection("reservations").get()).size,0);
});

test("a later checkpoint invalidates stale reads and expiry during signing blocks release",async()=>{
  const f=await prepared("expired-proof");
  const deadline=Date.now()+30000;
  const newer=await f.issue([],f.initial.checkpoint,{expiresAt:deadline});
  await assert.rejects(f.api.inspectOperation(f.request({operationId})));
  await retainCoverage(ports,f.uid,newer);
  const result=await f.api.create(f.request(f.action()));
  assert.equal(result.result,"created");
  let time=deadline-1;
  const slow=bindFirestoreRegistry({...ports,now:()=>time,signMessage:bytes=>{
    time=deadline;
    return ports.signMessage(bytes);
  }});
  const receipt=f.request({...f.source,attemptId});
  await assert.rejects(slow.receipt(receipt));
  assert.equal(time,deadline);
  assert.equal((await f.op.collection("receipts").get()).size,0);
  await assert.rejects(slow.create(f.request(f.action())));
  await assert.rejects(slow.inspectOperation(f.request({operationId})));
  assert.deepEqual((await f.target.get()).data(),node);
  assert.equal((await f.api.receipt(receipt)).claim.kind,"creation-confirmed");
});
