import test from "node:test";
import assert from "node:assert/strict";
import {canonicalJSON, createBackup, emptyPending, sha256} from "../backup-corrections/backup-format.mjs";
import {bindLocalEvidenceEndpoints, parseRecoveryRequest, protectedPaths,
  validateOperationGrant} from "./backend-contracts.mjs";

const uid="owner", operationId="op", attemptId="try-1", id="film-007";
const at="2026-12-01T00:00:00Z";
const keys=await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},false,["sign","verify"]);
const algorithm={name:"ECDSA",hash:"SHA-256"};
async function fixture() {
  const node={id,type:"movie",title:"Local",content:"",tags:[],links:[],meta:{},
    createdAt:at,updatedAt:at,rev:1};
  const data={nodes:[node],deletionMarkers:[],revisionHighWater:1,
    pending:{...emptyPending(),pendingUpsertIds:[]}};
  const file=await createBackup({backupId:"export",exportedAt:at,accountScope:uid,
    scope:"account",markerCoverage:"complete",syncState:"settled",data});
  const sourceDigest=file.integrity.digest;
  const scope={uid,writerGeneration:7,policyVersion:2,retirementId:"synthetic"};
  const grant={...scope,operationId,sourceDigest,storageGeneration:4,active:true,
    policy:"additions-only",candidateIds:[id],issuedAt:10,expiresAt:20};
  const owner={...scope,grantDigest:await sha256(grant)};
  const flags={atomic:true,durableMarkerCoverage:"complete",fromCache:false,hasPendingWrites:false};
  const snapshot={uid,...flags,backupId:"export",exportedAt:at,nodesComplete:true,data};
  const attempt={uid,...flags,operationId,attemptId,id,contentDigest:await sha256(node),
    sourceDigest,storageGeneration:4,grantDigest:owner.grantDigest,closed:true,immutable:true,
    lateCommitFenced:true,result:"created",before:{node:null,marker:null},after:{node,marker:null}};
  const evidence={uid,owner,grant,snapshot};
  const reads=[],signed=[];
  const ports={issuer:"local",publicKey:keys.publicKey,now:()=>15,
    readAtomic:async(...args)=>{
      reads.push(args);
      return args[2] ? {...evidence,attempt} : evidence;
    },
    signMessage:async bytes=>{
      signed.push(bytes);
      return new Uint8Array(await crypto.subtle.sign(algorithm,keys.privateKey,bytes));
    }};
  const source={auth:{uid},data:{operationId,backupInput:canonicalJSON(file)}};
  const receipt={auth:{uid},data:{...source.data,attemptId}};
  return {owner,grant,snapshot,attempt,ports,reads,signed,source,receipt,
    api:bindLocalEvidenceEndpoints(ports)};
}

test("strict authenticated intents have no mutation endpoints or caller-selected authority",async()=>{
  const {api,source,reads,grant,attempt}=await fixture();
  assert.deepEqual(Object.keys(api),["source","receipt"]);
  const intent={operationId,attemptId,id,contentDigest:attempt.contentDigest};
  for (const [name,data] of Object.entries({registerExport:{},requestGrant:{sourceDigest:grant.sourceDigest,
    candidateIds:[id],storageGeneration:4},create:intent,cancel:intent})) {
    assert.deepEqual(parseRecoveryRequest(name,{auth:{uid},data}),{uid,...data});
    assert.throws(()=>parseRecoveryRequest(name,{data}));
    assert.throws(()=>parseRecoveryRequest(name,{auth:{uid},data:{...data,uid}}));
  }
  for (const extra of [{uid},{grant},{issuer:"local"},{operationId:"a/b"},{attemptId}])
    await assert.rejects(api.source({...source,data:{...source.data,...extra}}));
  assert.equal(reads.length,0);
  await assert.rejects(api.source({...source,auth:{uid:"other"}}));
  assert.deepEqual(reads,[["other",operationId,undefined]]);
  assert.equal(protectedPaths(uid,operationId,grant.sourceDigest,attemptId).attempt,
    "recoveryOwners/owner/operations/op/attempts/try-1");
  for (const bad of ["..","a/b","__reserved__","界".repeat(501)])
    assert.throws(()=>protectedPaths(uid,operationId,grant.sourceDigest,bad));
});

test("current owner pin, policy, retirement, lifetime and both generations are mandatory",async()=>{
  const {owner,grant}=await fixture();
  const validate=(o,g,t=15)=>validateOperationGrant(o,g,uid,operationId,t);
  assert.ok(Object.isFrozen(await validate(owner,grant,10)));
  for (const t of [9,20,NaN]) await assert.rejects(validate(owner,grant,t));
  for (const change of [{grantDigest:null},{writerGeneration:8},{retirementId:"new"},{policyVersion:3}])
    await assert.rejects(validate({...owner,...change},grant));
  await assert.rejects(validate(owner,{...grant,storageGeneration:5}));
  for (const change of [{uid:"other"},{active:false},{policy:"replace"},{candidateIds:[id,id]},
    {candidateIds:["a/b"]},{storageGeneration:-1},{operationId:"other"}]) {
    const altered={...grant,...change};
    await assert.rejects(validate({...owner,grantDigest:await sha256(altered)},altered));
  }
});

test("source and terminal claims retain canonical v1 signatures and original IDs",async()=>{
  const {api,source,receipt,attempt,reads}=await fixture();
  const approval=await api.source(source);
  assert.deepEqual(approval.claim.candidateIds,[id]);
  assert.equal(approval.claim.candidateDigests[id],attempt.contentDigest);
  const created=await api.receipt(receipt);
  assert.equal(created.claim.kind,"creation-confirmed");
  assert.equal(created.claim.observation.serverNode.id,id);
  assert.deepEqual(reads,[[uid,operationId,undefined],[uid,operationId,attemptId]]);
  for (const {claim,signature} of [approval,created]) {
    assert.match(signature,/^[0-9a-f]{128}$/);
    assert.ok(await crypto.subtle.verify(algorithm,keys.publicKey,Buffer.from(signature,"hex"),
      new TextEncoder().encode(canonicalJSON(claim))));
  }
  const skip=await fixture();
  skip.attempt.result="skipped";
  skip.attempt.before=skip.attempt.after;
  assert.equal((await skip.api.receipt(skip.receipt)).claim.skipReason,"already-exists-on-destination");
  const cancel=await fixture();
  cancel.attempt.result="cancelled";
  cancel.attempt.after=cancel.attempt.before;
  assert.equal((await cancel.api.receipt(cancel.receipt)).claim.kind,"definitive-non-commit");
});

test("untrusted, incomplete or oversized evidence never reaches signing",async()=>{
  for (const change of [{grantDigest:"0".repeat(64)},{attemptId:"other"},{storageGeneration:5},
    {immutable:false},{closed:false},{lateCommitFenced:false},{result:"cancelled"},{extra:true}]) {
    const f=await fixture();
    Object.assign(f.attempt,change);
    await assert.rejects(f.api.receipt(f.receipt));
    assert.equal(f.signed.length,0);
  }
  const f=await fixture();
  f.snapshot.data.nodes[0].title="changed";
  await assert.rejects(f.api.source(f.source),/provenance/);
  f.snapshot.data.nodes[0].title="界".repeat(310000);
  await assert.rejects(f.api.source(f.source),/backend contract/);
  assert.equal(f.signed.length,0);
});

test("invalid signer output fails closed",async()=>{
  const {ports,source}=await fixture();
  for (const size of [64,71]) await assert.rejects(bindLocalEvidenceEndpoints({
    ...ports,signMessage:async()=>new Uint8Array(size)}).source(source));
  const times=[15,20];
  await assert.rejects(bindLocalEvidenceEndpoints({...ports,now:()=>times.shift()}).source(source));
});
