import test from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {mkdtempSync,unlinkSync,rmdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {assessMigration} from "./deletion-history.mjs";
import {bindOrdinaryV3} from "./ordinary-v3.mjs";
import {bindWriterMigration} from "./writer-migration.mjs";
import {nextDeletionMarker,nextRestorationMarker} from "../js/sync-core.js";
import {canonicalJSON, createBackup, emptyPending, sha256} from "../backup-corrections/backup-format.mjs";
import {bindLocalEvidenceEndpoints, parseRecoveryRequest, protectedPaths,
  validateOperationGrant} from "./backend-contracts.mjs";

const uid="owner", operationId="op", attemptId="try-1", id="film-007";
const at="2026-12-01T00:00:00Z";
const keys=await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},false,["sign","verify"]);
const algorithm={name:"ECDSA",hash:"SHA-256"};
// Independent synthetic authority. No account evidence or keys outside tests.
const authority=await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},false,["sign","verify"]);
async function attest(evidence,challenge,{events=[],current=[],exportCount=0,
  attemptCount=evidence.attempt ? 0 : null,origin="synthetic-origin"}={}) {
  const proof={domain:"second-brain/deletion-history/v1",coverage:"inception-through-read",
    challenge,uid:evidence.uid,origin,grantDigest:await sha256(evidence.grant),
    attemptDigest:evidence.attempt ? await sha256(evidence.attempt) : null,
    count:events.length,eventsDigest:await sha256(events),exportCount,attemptCount};
  const signature=Buffer.from(await crypto.subtle.sign(algorithm,authority.privateKey,
    new TextEncoder().encode(canonicalJSON(proof)))).toString("hex");
  return {...evidence,history:{events,current,origin,exportCount,attemptCount,signature,
    complete:true,atomic:true,fromCache:false,hasPendingWrites:false}};
}
const retirementIssuer=await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},false,["sign","verify"]);
async function fixture(db=new DatabaseSync(":memory:")) {
  const retirementKey=retirementIssuer.publicKey;
  bindOrdinaryV3({db,now:()=>10});
  db.prepare("INSERT INTO v3_authority VALUES(?,?,?,?,?,?)").run(uid,6,2,null,"synthetic-origin",await sha256([]));
  const control=bindWriterMigration({db,retirementKey,now:()=>10});
  const fence=control.revoke(uid,6);
  const writer={uid,writerId:"current",active:true,writerGeneration:7,policyVersion:2,
    issuedAt:10,expiresAt:30,scope:"ordinary-v3"};
  const statement={domain:"second-brain/writer-retirement/v1",fence,writerDigest:await sha256(writer),
    issuedAt:10,expiresAt:30,directNodesDenied:true,directMarkersDenied:true,
    offlineReplayDenied:true,priorDispatchFenced:true};
  const signature=Buffer.from(await crypto.subtle.sign(algorithm,retirementIssuer.privateKey,
    new TextEncoder().encode(canonicalJSON(statement)))).toString("hex");
  control.activate(uid,fence.retirementId,writer,{issuedAt:10,expiresAt:30,signature});
  const node={id,type:"movie",title:"Local",content:"",tags:[],links:[],meta:{},
    createdAt:at,updatedAt:at,rev:1};
  const data={nodes:[node],deletionMarkers:[],revisionHighWater:1,
    pending:{...emptyPending(),pendingUpsertIds:[]}};
  const file=await createBackup({backupId:"export",exportedAt:at,accountScope:uid,
    scope:"account",markerCoverage:"complete",syncState:"settled",data});
  const sourceDigest=file.integrity.digest;
  const scope={uid,writerGeneration:7,policyVersion:2,retirementId:fence.retirementId};
  const grant={...scope,operationId,sourceDigest,storageGeneration:4,active:true,
    policy:"additions-only",candidateIds:[id],issuedAt:10,expiresAt:20};
  const owner={...scope,grantDigest:await sha256(grant)};
  const flags={atomic:true,durableMarkerCoverage:"complete",fromCache:false,hasPendingWrites:false};
  const snapshot={uid,...flags,backupId:"export",exportedAt:at,nodesComplete:true,data};
  const attempt={uid,...flags,operationId,attemptId,id,contentDigest:await sha256(node),
    sourceDigest,storageGeneration:4,grantDigest:owner.grantDigest,closed:true,immutable:true,
    lateCommitFenced:true,result:"created",before:{node:null,marker:null},after:{node,marker:null}};
  const evidence={uid,owner,grant,snapshot};
  const reads=[],signed=[],log={};
  const ports={issuer:"local",publicKey:keys.publicKey,now:()=>15,
    db,retirementKey,historyKey:authority.publicKey,
    readAtomic:async(...args)=>{
      reads.push(args.slice(0,3));
      return attest(args[2] ? {...evidence,attempt} : evidence,args[3],log);
    },
    signMessage:async bytes=>{
      signed.push(bytes);
      return new Uint8Array(await crypto.subtle.sign(algorithm,keys.privateKey,bytes));
    }};
  const source={auth:{uid},data:{operationId,backupInput:canonicalJSON(file)}};
  const receipt={auth:{uid},data:{...source.data,attemptId}};
  return {owner,grant,snapshot,attempt,ports,reads,signed,source,receipt,log,evidence,control,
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
  const {owner,grant,ports}=await fixture();
  const validate=(o,g,t=15)=>validateOperationGrant(o,g,uid,operationId,t,ports);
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
  const times=[15,15,20];
  await assert.rejects(bindLocalEvidenceEndpoints({...ports,now:()=>times.shift()}).source(source));
});

test("unverified retirement, pending work and mid-signing revocation block evidence release",async()=>{
  const f=await fixture();
  for (const retirementKey of [undefined,keys.publicKey,authority.publicKey]) {
    const api=bindLocalEvidenceEndpoints({...f.ports,retirementKey});
    await assert.rejects(api.source(f.source));
    await assert.rejects(api.receipt(f.receipt));
  }
  f.control.queue({uid},"offline",{writerGeneration:6,id});
  await assert.rejects(f.api.source(f.source));
  assert.equal(f.signed.length,0);
  const g=await fixture();
  const revoked=bindLocalEvidenceEndpoints({...g.ports,signMessage:async bytes=>{
    g.control.revoke(uid,7);
    return g.ports.signMessage(bytes);
  }});
  await assert.rejects(revoked.source(g.source),/retirement/);
  await assert.rejects(g.api.receipt(g.receipt),/retirement/);
  assert.equal(g.signed.length,1);
});

const deleted=nextDeletionMarker(id,null,at,"delete-0001");
const restored=nextRestorationMarker(id,deleted,"2026-12-02T00:00:00Z");
const again=nextDeletionMarker(id,restored,"2026-12-03T00:00:00Z","delete-0002");
const inspect=(f,evidence,challenge="read")=>assessMigration({...f.ports,challenge,evidence});

test("no markers and complete flags cannot replace fresh independent owner-bound proof",async()=>{
  const f=await fixture();
  const signed=await attest(f.evidence,"read");
  for (const history of [null,{},...[
    {signature:"0".repeat(128)},{complete:false},{fromCache:true},{atomic:false},
    {hasPendingWrites:true},{origin:"other"},{events:[deleted],current:[deleted]}
  ].map(change=>({...signed.history,...change}))]) {
    const api=bindLocalEvidenceEndpoints({...f.ports,readAtomic:async(...args)=>{
      const fresh=await attest(f.evidence,args[3]);
      return {...fresh,history:history?.signature === signed.history.signature ?
        {...history,signature:fresh.history.signature} : history};
    }});
    await assert.rejects(api.source(f.source));
  }
  await assert.rejects(inspect(f,signed,"different"));
  await assert.rejects(inspect(f,{...signed,uid:"other",grant:{...signed.grant,uid:"other"},
    snapshot:{...signed.snapshot,uid:"other"}}));
  await assert.rejects(assessMigration({...f.ports,historyKey:keys.publicKey,challenge:"read",evidence:signed}));
  const replay=bindLocalEvidenceEndpoints({...f.ports,readAtomic:async()=>signed});
  await assert.rejects(replay.source(f.source));
  await assert.rejects(replay.receipt(f.receipt));
  assert.equal(f.signed.length,0);
  assert.equal((await inspect(f,signed)).eligible,true);
});

test("a reopened local database rejects a freshly signed empty rollback and isolates owners",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"synthetic-history-"));
  const path=join(dir,"history.sqlite");
  const db=new DatabaseSync(path);
  try {
    const f=await fixture(db);
    Object.assign(f.log,{events:[deleted],current:[deleted]});
    await assert.rejects(bindLocalEvidenceEndpoints({...f.ports,db}).source(f.source));
    db.close();
    const reopened=new DatabaseSync(path);
    try {
      const empty=await attest(f.evidence,"read");
      await assert.rejects(assessMigration({...f.ports,db:reopened,challenge:"read",evidence:empty}));
      const other=await attest({...f.evidence,uid:"second",grant:{...f.grant,uid:"second"},
        snapshot:{...f.snapshot,uid:"second"}},"read");
      assert.equal((await assessMigration({...f.ports,db:reopened,challenge:"read",evidence:other})).eligible,true);
      assert.equal(reopened.prepare("SELECT COUNT(*) AS n FROM recovery_history WHERE owner=?").get(uid).n,2);
    } finally { reopened.close(); }
  } finally {
    if (db.isOpen) db.close();
    unlinkSync(path);
    rmdirSync(dir);
  }
});

test("append-only owner history survives endpoint recreation and blocks rollback or replacement",async()=>{
  const f=await fixture(), db=f.ports.db;
  const events=[deleted,restored,again];
  for (let i=1;i<=3;i++) {
    Object.assign(f.log,{events:events.slice(0,i),current:[events[i-1]]});
    await assert.rejects(bindLocalEvidenceEndpoints(f.ports).source(f.source));
    const result=await inspect(f,await attest(f.evidence,"read",f.log));
    assert.equal(result.eligible,false);
    assert.deepEqual(result.excludedIds,[id]);
  }
  for (const log of [{},{events:[deleted],current:[deleted]},{...f.log,origin:"replaced"},
    {events:[nextDeletionMarker(id,null,at,"alternate")],current:[nextDeletionMarker(id,null,at,"alternate")]}])
    await assert.rejects(inspect(f,await attest(f.evidence,"read",log)));
  for (const sql of ["DELETE FROM recovery_history","UPDATE recovery_history SET image='x'",
    "INSERT OR REPLACE INTO recovery_history VALUES('owner',1,'x')"])
    assert.throws(()=>db.exec(sql),/immutable/);
  assert.deepEqual(db.prepare("SELECT image FROM recovery_history WHERE seq>0 ORDER BY seq")
    .all().map(row=>JSON.parse(row.image)),events);
  assert.equal(f.signed.length,0);
});

test("incomplete views, illegal M01 transitions and unsupported revision lengths block migration",async()=>{
  const f=await fixture();
  const long=[deleted];
  for (let i=1;i<18;i++) long.push(i%2 ? nextRestorationMarker(id,long.at(-1),at) :
    nextDeletionMarker(id,long.at(-1),at,"operation-"+i));
  const altered=structuredClone(restored);
  altered.revisions[0].opId="replaced";
  for (const events of [[restored],[deleted,again],[deleted,altered],[deleted,restored,
    nextDeletionMarker(id,restored,at,"delete-0001")],[nextDeletionMarker(id,null,at,"short")],
    [{...deleted,id:"bad/id"}],[{...deleted,extra:true}],long])
    await assert.rejects(inspect(f,await attest(f.evidence,"read",{events,current:[events.at(-1)]})));
  for (const current of [[],[restored],[deleted,deleted]])
    await assert.rejects(inspect(f,await attest(f.evidence,"read",{events:[deleted],current})));
  await assert.rejects(inspect(f,await attest(f.evidence,"read",{
    events:[deleted],current:[deleted],exportCount:1})));
  assert.equal((await inspect(f,await attest(f.evidence,"read",{
    events:long.slice(0,17),current:[long[16]]}))).count,17);
});

test("legacy supersession remains archived even when M01 materializes only the first deletion",async()=>{
  const f=await fixture();
  const first={id:"old-007",state:"deleted",deletedAt:at};
  const second={...first,state:"superseded",supersededAt:restored.updatedAt};
  const third=nextDeletionMarker(first.id,second,again.updatedAt,"legacy-001");
  const log={events:[first,second,third,deleted],current:[deleted,third],exportCount:2};
  f.snapshot.data.deletionMarkers=[second];
  const result=await inspect(f,await attest(f.evidence,"read",log));
  assert.deepEqual(result.excludedIds,[id,first.id]);
  assert.deepEqual(JSON.parse(f.ports.db.prepare("SELECT image FROM recovery_history WHERE seq=2")
    .get().image),second);
  assert.equal(third.revisions.length,2);
});

test("receipt uses the attested attempt cut and a later deletion still blocks approval",async()=>{
  const f=await fixture();
  Object.assign(f.log,{events:[deleted,restored],current:[restored],attemptCount:2});
  await assert.rejects(f.api.receipt(f.receipt));
  f.log.attemptCount=0;
  assert.equal((await f.api.receipt(f.receipt)).claim.kind,"creation-confirmed");
  f.log.attemptCount=null;
  await assert.rejects(f.api.source(f.source));
  assert.equal(f.signed.length,1);
  const skip=await fixture();
  Object.assign(skip.log,{events:[deleted],current:[deleted],attemptCount:1});
  skip.attempt.result="skipped";
  skip.attempt.before=skip.attempt.after={node:null,marker:deleted};
  assert.equal((await skip.api.receipt(skip.receipt)).claim.skipReason,"deletion-marker-present");
});
