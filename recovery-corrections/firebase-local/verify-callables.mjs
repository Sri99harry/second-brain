import test,{before,after} from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {once} from "node:events";
import express from "express";
import {initializeApp,getApps,deleteApp} from "firebase-admin/app";
import {getAuth} from "firebase-admin/auth";
import {bindLocalCallables,requireLocalAuth} from "./callables.mjs";
import {registryFixture,uid,id,operationId,attemptId} from "../synthetic-registry.mjs";
import {sha256} from "../../backup-corrections/backup-format.mjs";

const projectId="demo-second-brain-f1";
const authUrl="http://127.0.0.1:19099/identitytoolkit.googleapis.com/v1/accounts:";
const functionUrl="http://127.0.0.1:15001/"+projectId+"/us-central1/";
let admin,owner,other,anonymous;
async function post(url,body,token) {
  const headers={"content-type":"application/json"};
  if (token) headers.authorization="Bearer "+token;
  const response=await fetch(url,{method:"POST",headers,body:JSON.stringify(body),
    redirect:"error",signal:AbortSignal.timeout(15000)});
  return response.json();
}
async function account(uid) {
  const email=uid+"@example.invalid",password=randomUUID();
  await admin.createUser({uid,email,emailVerified:true,password});
  const {idToken}=await post(authUrl+"signInWithPassword?key=demo",
    {email,password,returnSecureToken:true});
  assert.ok(idToken);
  return {uid,rawToken:idToken};
}
before(async()=>{
  requireLocalAuth();
  admin=getAuth(initializeApp({projectId}));
  owner=await account(uid);
  other=await account("second");
  const {idToken}=await post(authUrl+"signUp?key=demo",{returnSecureToken:true});
  assert.ok(idToken);
  anonymous=idToken;
});
after(async()=>{await Promise.all(getApps().map(deleteApp));});

test("Functions and Auth emulators enforce the callable envelope and owner",async()=>{
  const call=(token,data={})=>post(functionUrl+"registerExport",{data},token);
  for (const token of [undefined,anonymous,"invalid",other.rawToken]) {
    const {error}=await call(token);
    assert.equal(error.status,token===other.rawToken ? "PERMISSION_DENIED" : "UNAUTHENTICATED");
  }
  const spoof=await call(owner.rawToken,{auth:{uid}});
  assert.equal(spoof.error.status,"INVALID_ARGUMENT");
  const {result}=await call(owner.rawToken);
  assert.equal(result.manifest.accountScope,uid);
  assert.deepEqual(result.data.nodes.map(n=>n.id),[id,"other"]);
});

// Serve the same onCall functions together on loopback for the stateful flow.
// Separate Functions workers do not share SQLite memory or synthetic keys.
test("all eight handlers retain server approval, owner isolation and replay semantics",async t=>{
  const f=await registryFixture(t), api=bindLocalCallables(()=>f.ports);
  const app=express();
  app.use(express.json({limit:"2mb"}));
  for (const [name,handler] of Object.entries(api)) app.post("/"+name,handler);
  const server=app.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const url="http://127.0.0.1:"+server.address().port+"/";
  async function call(name,data,auth=owner) {
    const {result,error}=await post(url+name,{data},auth.rawToken);
    if (error) throw Object.assign(new Error(error.message),{code:error.status});
    return result;
  }
  const denied={code:"PERMISSION_DENIED",message:"Operation unavailable."};
  const file=await call("registerExport",{});
  const sourceDigest=file.integrity.digest;
  assert.deepEqual(await call("getExport",{sourceDigest}),file);
  const grant={sourceDigest,candidateIds:[id],storageGeneration:4};
  await assert.rejects(call("requestGrant",grant),denied);
  await f.approve(file);
  await assert.rejects(call("requestGrant",{...grant,candidateIds:["other"]}),denied);
  assert.deepEqual(await call("requestGrant",grant),{operationId,sourceDigest});
  const source=f.source(file).data;
  const action={operationId,attemptId,id,contentDigest:await sha256(file.data.nodes[0])};
  const receipt={...source,attemptId};
  await assert.rejects(call("create",action),denied);
  assert.equal((await call("inspectOperation",{operationId})).uid,uid);
  assert.deepEqual((await call("source",source)).claim.candidateIds,[id]);
  // Only simulate absence in this disposable fixture.
  f.db.prepare("DELETE FROM v3_records WHERE owner=? AND id=?").run(uid,id);
  const requests={registerExport:{},getExport:{sourceDigest},requestGrant:grant,inspectOperation:{operationId},
    source,create:action,cancel:action,receipt};
  assert.deepEqual(Object.keys(api).sort(),Object.keys(requests).sort());
  for (const [name,data] of Object.entries(requests)) {
    await assert.rejects(call(name,{...data,uid}),{code:"INVALID_ARGUMENT"});
    await assert.rejects(call(name,data,other),denied);
  }
  assert.equal((await call("cancel",action)).result,"cancelled");
  assert.equal((await call("create",action)).result,"cancelled");
  assert.equal((await call("receipt",receipt)).claim.kind,"definitive-non-commit");
  const fresh={...action,attemptId:"fresh"};
  const created=await call("create",fresh);
  assert.equal(created.result,"created");
  assert.deepEqual(await call("create",fresh),created);
  const proof=await call("receipt",{...receipt,attemptId:"fresh"});
  assert.equal(proof.claim.id,id);
  assert.match(proof.signature,/^[a-f0-9]{128}$/);
  const pin=f.owner.grantDigest;
  f.owner.grantDigest=null;
  await assert.rejects(call("receipt",{...receipt,attemptId:"fresh"}),denied);
  f.owner.grantDigest=pin;
  f.control.queue({uid},"offline",{writerGeneration:6,id});
  await assert.rejects(call("registerExport",{}),denied);
  await assert.rejects(call("inspectOperation",{operationId}),denied);
});

test("unverified, mismatched and disabled identities fail before registry access",async t=>{
  const f=await registryFixture(t);
  const {registerExport}=bindLocalCallables(()=>f.ports);
  const run=auth=>registerExport.run({auth,data:{}});
  const rejected={code:"unauthenticated"};
  for (const auth of [undefined,{uid},{uid,rawToken:other.rawToken},{uid,rawToken:"invalid"}])
    await assert.rejects(run(auth),rejected);
  await admin.updateUser(other.uid,{disabled:true});
  await assert.rejects(run(other),rejected);
  const host=process.env.FIREBASE_AUTH_EMULATOR_HOST;
  try {
    delete process.env.FIREBASE_AUTH_EMULATOR_HOST;
    await assert.rejects(run(owner),{code:"failed-precondition"});
  } finally {
    process.env.FIREBASE_AUTH_EMULATOR_HOST=host;
  }
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM registered_exports").get().n,0);
});
