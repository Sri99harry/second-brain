import test from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {mkdtempSync,unlinkSync,rmdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {assessMigration} from "./deletion-history.mjs";
import {bindOrdinaryV3} from "./ordinary-v3.mjs";
import {bindWriterMigration} from "./writer-migration.mjs";
import {nextDeletionMarker,nextRestorationMarker,deletionContext,activeDeletionRevision} from "../js/sync-core.js";
import {bindExportRegistry} from "./export-registry.mjs";
import {bindLocalRecoveryHost} from "./local-recovery-host.mjs";
import {captureTrustedDestination} from "../backup-corrections/destination-capture.mjs";
import {createRestorePreview,approveRestorePreview} from "../backup-corrections/restore-preview.mjs";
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
  return {owner,grant,snapshot,attempt,ports,reads,signed,source,receipt,log,evidence,control,writer,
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

async function registryFixture(t,database) {
  const f=await fixture(database), db=f.ports.db;
  t.after(()=>{if(db.isOpen) db.close();});
  db.prepare("INSERT INTO recovery_history VALUES(?,?,?)").run(uid,0,canonicalJSON("synthetic-origin"));
  const write=bindOrdinaryV3(f.ports), auth={uid,writerGrant:f.writer};
  let seq=0;
  function commit(data) {
    const key="ordinary-"+(++seq);
    f.control.queue(auth,key,{writerGeneration:7,baseRev:null,baseMarker:null,intent:null,...data});
    return write(f.control.dispatch(auth,key));
  }
  const node=f.snapshot.data.nodes[0];
  commit({kind:"upsert",id,node});
  commit({kind:"upsert",id:"other",node:{...node,id:"other",rev:3}});
  const remove=()=>commit({kind:"delete",id,node:null,baseRev:1,
    intent:{opId:"delete-007",status:"pending",lifecycle:"create",at,legacy:false,context:deletionContext(null)}}).marker;
  const restore=marker=>commit({kind:"restore",id,node:{...node,rev:2},baseMarker:marker,
    intent:{restoreId:"restore-007",opState:"bound-revision",revision:activeDeletionRevision(marker),
      opId:"delete-007",legacy:false,cancelled:false}});
  const ports={...f.ports,readApproval:owner=>{
    assert.equal(owner,uid);
    return {owner:f.owner,grant:f.grant};
  },readAttestation:async statement=>Buffer.from(await crypto.subtle.sign(algorithm,authority.privateKey,
    new TextEncoder().encode(canonicalJSON(statement)))).toString("hex")};
  const registry=bindExportRegistry(ports);
  const request=data=>({auth:{uid},data});
  async function approve(file,ids=[id]) {
    const sourceDigest=file.integrity.digest;
    Object.assign(f.grant,{candidateIds:ids,sourceDigest});
    f.owner.grantDigest=await sha256(f.grant);
    return request({sourceDigest,candidateIds:ids,storageGeneration:4});
  }
  const source=file=>request({operationId,backupInput:canonicalJSON(file)});
  return {...f,db,ports,registry,request,approve,source,remove,restore,commit,node};
}

async function publicationFixture(t,{database,missing=true,authorize=true}={}) {
  const f=await registryFixture(t,database);
  const file=await f.registry.registerExport(f.request({}));
  await f.registry.requestGrant(await f.approve(file));
  if (authorize) await f.registry.source(f.source(file));
  // Model a missing synthetic destination record after the original export.
  // Only this disposable fixture can remove a row without a deletion marker.
  if (missing) f.db.prepare("DELETE FROM v3_records WHERE owner=? AND id=?").run(uid,id);
  const contentDigest=await sha256(file.data.nodes.find(n=>n.id===id));
  const action=(attemptId="try-1")=>f.request({operationId,attemptId,id,contentDigest});
  const receipt=(attemptId="try-1")=>f.request({operationId,attemptId,backupInput:canonicalJSON(file)});
  const target=()=>f.db.prepare("SELECT body FROM v3_records WHERE owner=? AND id=?").get(uid,id)?.body;
  const outcomes=()=>f.db.prepare("SELECT count(*) AS n FROM registered_attempts").get().n;
  return {...f,file,action,receipt,target,outcomes};
}

function localSession(f,db=f.db) {
  const pending={...emptyPending(),pendingUpsertIds:[]};
  const local={markerCoverage:"verified",storageError:false,updateRequired:false,nodes:[],
    deletionMarkers:[],stagedIds:[],drafts:[],failures:[],quarantined:[],restorationReceipts:{},pending};
  const state={current:true,generation:4,other:[],active:0,evidence:false,settles:0,stable:true};
  const host={uid,current:()=>state.current,readOwnerRaw:()=>canonicalJSON({uid,state:"owned",version:1}),
    captureSnapshot:()=>({matches:()=>state.stable,inspect:()=>local}),
    captureSettlement:()=>({suspensions:()=>state.other,active:()=>state.active,hasEvidence:()=>state.evidence}),
    settle:async scope=>{state.settles++;return {...scope,settled:true};},
    canRelease:()=>true,releaseWriter:()=>{},waitForRelease:async()=>{},
    coordination:{generation:()=>state.generation,withExclusiveStorageAccess:async(verify,task)=>{
      assert.equal(await verify(),true);
      return task({generation:state.generation});
    }}};
  const locks={request:async(name,options,fn)=>fn({name})};
  const supportedTypes=["movie"];
  const prepareApproval=async({backupInput,contracts,suspension})=>{
    const {ownership,coordination,settlement}=contracts;
    const nodes=db.prepare("SELECT body FROM v3_records WHERE owner=? AND body IS NOT NULL")
      .all(uid).map(r=>JSON.parse(r.body));
    const cap=await captureTrustedDestination({captureId:"destination",capturedAt:at,accountScope:uid,
      ownership,coordination,settlement:{suspensions:settlement.suspensions,previewSuspensionId:suspension.id,
        settled:true,unresolvedFlights:0},localStore:{...local,revSeq:3},
      remoteCloud:{accountScope:uid,authoritativeNodes:true,authoritativeMarkers:true,markerCoverage:"complete",
        nodes,deletionMarkers:[],revisionHighWater:3}});
    const preview=await createRestorePreview(backupInput,cap,{supportedTypes});
    const approval=await approveRestorePreview(preview,{accountScope:uid,ownershipGrantRaw:cap.ownershipGrantRaw,
      ownsAccount:ownership.hasLocalOwner,storageGeneration:coordination.generation(),
      writerLeaseCurrent:coordination.exclusiveWriter.current(),settled:true,suspended:false,
      suspensions:[suspension.id],previewSuspensionId:suspension.id,unresolvedFlights:0,
      syncState:"settled",destinationCapture:cap});
    return {preview,approval};
  };
  const ports={...f.ports,db};
  const run=()=>bindLocalRecoveryHost({ports,host,locks,supportedTypes,prepareApproval}).run(operationId);
  const row=()=>db.prepare("SELECT * FROM local_recovery WHERE owner=? AND operation=?").get(uid,operationId);
  return {state,local,host,ports,run,row};
}

test("unverified marker coverage blocks handoff before suspension or writer release",async t=>{
  const f=await publicationFixture(t), s=localSession(f);
  s.local.markerCoverage="memory-only";
  let released=false;
  s.host.releaseWriter=()=>{released=true;};
  await assert.rejects(s.run());
  assert.equal(released,false);
  assert.equal(s.row(),undefined);
  assert.equal(f.outcomes(),0);
});

test("local coordinator verifies signed creation, completes journal and releases only its own hold",async t=>{
  const f=await publicationFixture(t,{authorize:false});
  const session=localSession(f);
  const done=await session.run();
  assert.equal(done.status,"complete");
  assert.equal(done.items[0].state,"confirmed");
  assert.equal(session.row().released,done.journalDigest);
  assert.equal(session.state.settles,2);
  assert.deepEqual(await session.run(),done);
  assert.equal(f.outcomes(),1);
});

test("local coordinator reopens disk after a lost commit response and never republishes",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"host-recovery-")),path=join(dir,"local.sqlite");
  const f=await publicationFixture(t,{database:new DatabaseSync(path)});
  const before=localSession(f);
  before.ports.signMessage=async()=>{throw Error("receipt signing interrupted");};
  await assert.rejects(before.run(),/signing interrupted/);
  const held=before.row();
  assert.equal(held.released,null);
  assert.equal(JSON.parse(held.journal).status,"in-flight");
  assert.equal(f.outcomes(),1);
  f.db.close();
  const db=new DatabaseSync(path);
  try {
    const resumed=localSession(f,db);
    const done=await resumed.run();
    assert.equal(done.items[0].state,"confirmed");
    assert.equal(done.items[0].attempts,1);
    assert.equal(resumed.row().binding,held.binding);
    assert.equal(resumed.row().released,done.journalDigest);
    assert.equal(db.prepare("SELECT count(*) AS n FROM registered_attempts").get().n,1);
  } finally {db.close();unlinkSync(path);rmdirSync(dir);}
});

test("local coordinator closes an interrupted reservation before a fresh attempt",async t=>{
  const f=await publicationFixture(t);
  const s=localSession(f);
  s.ports.readAttestation=async statement=>{
    if (s.row()?.journal && JSON.parse(s.row().journal).status==="in-flight") throw Error("network lost");
    return f.ports.readAttestation(statement);
  };
  await assert.rejects(s.run(),/network lost/);
  assert.equal(f.target(),undefined);
  assert.equal(s.row().released,null);
  const journal=await localSession(f).run();
  assert.equal(journal.items[0].attempts,2);
  assert.equal(new Set(journal.usedAttemptIds).size,2);
  assert.deepEqual(f.db.prepare("SELECT body FROM registered_attempts ORDER BY rowid").all()
    .map(r=>JSON.parse(r.body).attempt.result),["cancelled","created"]);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM registered_receipts").get().n,2);
});

test("local coordinator leaves matching suspension intact on wrong settlement, pending work or stale owner",async t=>{
  const f=await publicationFixture(t);
  const s=localSession(f), settle=s.host.settle;
  s.host.settle=async scope=>{
    const value=await settle(scope);
    return s.state.settles===2 ? {...value,operationId:"another"} : value;
  };
  await assert.rejects(s.run());
  const held=s.row();
  assert.equal(held.released,null);
  assert.equal(JSON.parse(held.journal).status,"complete");
  for (const change of [{active:1},{evidence:true},{generation:5},{current:false},{other:["independent"]},
    {stable:false}]) {
    const blocked=localSession(f);
    Object.assign(blocked.state,change);
    await assert.rejects(blocked.run());
    assert.deepEqual(blocked.row(),held);
  }
  const pending=localSession(f);
  pending.local.pending.pendingUpsertIds.push("local-draft");
  await assert.rejects(pending.run());
  assert.deepEqual(pending.local.pending.pendingUpsertIds,["local-draft"]);
  const wrong=localSession(f);
  wrong.host.settle=async scope=>({...scope,settled:true,suspension:{...scope.suspension,token:"wrong"}});
  await assert.rejects(wrong.run());
  assert.deepEqual(wrong.row(),held);
  const done=await localSession(f).run();
  assert.equal(s.row().released,done.journalDigest);
  assert.equal(f.outcomes(),1);
});

test("local coordinator refuses a forged journal even with a recomputed digest",async t=>{
  const f=await publicationFixture(t);
  const s=localSession(f);
  s.host.settle=async scope=>({...scope,settled:++s.state.settles===1});
  await assert.rejects(s.run());
  const {journalDigest,...body}=JSON.parse(s.row().journal);
  body.items[0].evidence.proof="00".repeat(64);
  f.db.prepare("UPDATE local_recovery SET journal=?").run(canonicalJSON({...body,journalDigest:await sha256(body)}));
  await assert.rejects(localSession(f).run(),/verifier/i);
  assert.equal(s.row().released,null);
});

test("local coordinator keeps an interrupted handoff suspended and verifies a racing skip",async t=>{
  const f=await publicationFixture(t);
  const s=localSession(f);
  s.host.waitForRelease=async()=>{throw Error("reload");};
  await assert.rejects(s.run(),/reload/);
  assert.equal(s.row().journal,null);
  assert.equal(s.row().released,null);
  const resumed=localSession(f);
  resumed.ports.readAttestation=async statement=>{
    if (resumed.row()?.journal && !f.target())
      f.commit({kind:"upsert",id,node:{...f.node,title:"Ordinary concurrent edit"}});
    return f.ports.readAttestation(statement);
  };
  const done=await resumed.run();
  assert.equal(done.items[0].state,"skipped");
  assert.equal(JSON.parse(f.target()).title,"Ordinary concurrent edit");
  assert.equal(resumed.row().released,done.journalDigest);
});

test("local coordinator resumes a partial batch after journal persistence fails on the second outcome",async t=>{
  const f=await registryFixture(t);
  const file=await f.registry.registerExport(f.request({}));
  await f.registry.requestGrant(await f.approve(file,[id,"other"]));
  f.db.prepare("DELETE FROM v3_records WHERE owner=?").run(uid);
  const s=localSession(f);
  const settle=s.host.settle;
  s.host.settle=async scope=>{
    if (!s.state.settles) f.db.exec(`CREATE TRIGGER journal_fault BEFORE UPDATE ON local_recovery
      WHEN json_extract(NEW.journal,'$.items[1].state')='confirmed'
      BEGIN SELECT RAISE(ABORT,'interrupted'); END`);
    return settle(scope);
  };
  await assert.rejects(s.run(),/persistence failed/);
  assert.equal(s.row().released,null);
  const partial=JSON.parse(s.row().journal);
  assert.deepEqual(partial.items.map(i=>i.state),["confirmed","in-flight"]);
  f.db.exec("DROP TRIGGER journal_fault");
  const done=await localSession(f).run();
  assert.deepEqual(done.usedAttemptIds,partial.usedAttemptIds);
  assert.deepEqual(done.items.map(i=>i.state),["confirmed","confirmed"]);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM registered_attempts").get().n,2);
  assert.equal(s.row().released,done.journalDigest);
});

test("local coordinator requires fresh settlement after an interrupted release",async t=>{
  const f=await publicationFixture(t);
  const s=localSession(f), settle=s.host.settle;
  s.host.settle=async scope=>{
    const result=await settle(scope);
    if (s.state.settles===2) f.db.exec(`CREATE TRIGGER release_fault BEFORE UPDATE ON local_recovery
      WHEN NEW.released IS NOT NULL BEGIN SELECT RAISE(ABORT,'release fault'); END`);
    return result;
  };
  await assert.rejects(s.run(),/release fault/);
  f.db.exec("DROP TRIGGER release_fault");
  assert.equal(s.row().released,null);
  assert.equal(JSON.parse(s.row().journal).status,"complete");
  const retry=localSession(f);
  const inspect=retry.host.settle;
  retry.host.settle=async scope=>{
    const result=await inspect(scope);
    if (retry.state.settles===2) f.control.queue({uid},"late-edit",{id,writerGeneration:7});
    return result;
  };
  await assert.rejects(retry.run());
  assert.equal(s.row().released,null);
  assert.equal(f.control.inspect({uid}).find(x=>x.operation==="late-edit").status,"queued");
  assert.equal(f.outcomes(),1);
});

test("create once, survive restart before signing and retrieve the original signed observation",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"synthetic-publication-")),path=join(dir,"local.sqlite");
  t.after(()=>{unlinkSync(path);rmdirSync(dir);});
  const f=await publicationFixture(t,{database:new DatabaseSync(path)});
  const result=await f.registry.create(f.action());
  assert.equal(result.result,"created");
  const original=f.file.data.nodes.find(n=>n.id===id);
  assert.deepEqual(JSON.parse(f.target()),original);
  f.db.close();
  const db=new DatabaseSync(path);
  try {
    const ports={...f.ports,db};
    const registry=bindExportRegistry(ports);
    assert.deepEqual(await registry.create(f.action()),result);
    assert.deepEqual(await registry.cancel(f.action()),result);
    await assert.rejects(registry.create(f.action("new-id")));
    await assert.rejects(bindExportRegistry({...ports,signMessage:async()=>{throw Error("offline");}})
      .receipt(f.receipt()),/offline/);
    const proof=await registry.receipt(f.receipt());
    assert.equal(proof.claim.kind,"creation-confirmed");
    assert.deepEqual(proof.claim.observation.serverNode,original);
    assert.ok(await crypto.subtle.verify(algorithm,keys.publicKey,Buffer.from(proof.signature,"hex"),
      new TextEncoder().encode(canonicalJSON(proof.claim))));
    const offline=bindExportRegistry({...ports,signMessage:async()=>{throw Error("unexpected signing");}});
    assert.deepEqual(await offline.receipt(f.receipt()),proof);
    for (const table of ["registered_attempts","registered_reservations","registered_sources","registered_receipts"])
      for (const sql of ["DELETE FROM "+table,"UPDATE "+table+" SET body='x'",
        "INSERT OR REPLACE INTO "+table+" SELECT * FROM "+table])
        assert.throws(()=>db.exec(sql),/immutable/);
    assert.equal(db.prepare("SELECT count(*) AS n FROM registered_attempts").get().n,1);
  } finally {db.close();}
});

test("cancel closes a dispatched attempt before a late create, only a new attempt can succeed",async t=>{
  const f=await publicationFixture(t);
  let signal,release;
  const started=new Promise(r=>{signal=r;}), wait=new Promise(r=>{release=r;});
  const delayed=bindExportRegistry({...f.ports,readAttestation:async statement=>{
    signal();await wait;return f.ports.readAttestation(statement);
  }});
  const flight=delayed.create(f.action());
  await started;
  await assert.rejects(f.registry.receipt(f.receipt()));
  await assert.rejects(f.registry.create(f.action("competing")));
  await assert.rejects(f.registry.cancel(f.action("competing")));
  const cancelled=await f.registry.cancel(f.action());
  assert.equal(cancelled.result,"cancelled");
  release();
  assert.deepEqual(await flight,cancelled);
  assert.equal(f.target(),undefined);
  const proof=await f.registry.receipt(f.receipt());
  assert.equal(proof.claim.kind,"definitive-non-commit");
  assert.equal((await f.registry.create(f.action("fresh"))).result,"created");
  assert.deepEqual(await f.registry.create(f.action()),cancelled);
  assert.deepEqual(await f.registry.receipt(f.receipt()),proof);
  assert.equal(f.outcomes(),2);
});

test("interrupted reservation persists and cannot move to another approved candidate",async t=>{
  const f=await registryFixture(t);
  const file=await f.registry.registerExport(f.request({}));
  await f.registry.requestGrant(await f.approve(file,[id,"other"]));
  await f.registry.source(f.source(file));
  const action=async (which,attemptId)=>f.request({operationId,attemptId,id:which,
    contentDigest:await sha256(file.data.nodes.find(n=>n.id===which))});
  const original=await action(id,"first");
  const interrupted=bindExportRegistry({...f.ports,readAttestation:async()=>{throw Error("interrupted");}});
  await assert.rejects(interrupted.create(original),/interrupted/);
  const resumed=bindExportRegistry(f.ports);
  await assert.rejects(resumed.create(await action(id,"second")));
  await assert.rejects(resumed.cancel(await action("other","first")));
  assert.equal((await resumed.create(await action("other","second"))).result,"skipped");
  assert.equal((await resumed.cancel(original)).result,"skipped");
  assert.equal((await resumed.create(original)).result,"skipped");
});

test("concurrent retries settle once and a later V3 deletion never permits recreation",async t=>{
  const f=await publicationFixture(t);
  const [a,b]=await Promise.all([f.registry.create(f.action()),f.registry.create(f.action())]);
  assert.deepEqual(a,b);
  assert.equal(a.result,"created");
  const marker=f.remove();
  assert.equal(f.target(),null);
  assert.deepEqual(await f.registry.cancel(f.action()),a);
  await assert.rejects(f.registry.create(f.action("again")));
  const receipt=await f.registry.receipt(f.receipt());
  assert.equal(receipt.claim.kind,"creation-confirmed");
  assert.equal(receipt.claim.observation.serverMarker,null);
  assert.equal(f.target(),null);
  assert.equal(f.outcomes(),1);
  assert.deepEqual(JSON.parse(f.db.prepare("SELECT image FROM v3_markers").get().image),marker);
});

test("existing nodes and active or superseded markers skip without any mutation",async t=>{
  for (const mode of ["live","active","superseded"]) {
    const f=await publicationFixture(t,{missing:false});
    if (mode==="live") f.commit({kind:"upsert",id,baseRev:1,
      node:{...f.node,rev:2,title:"Destination edit",updatedAt:"2026-12-02T00:00:00Z"}});
    else {
      const marker=f.remove();
      if (mode==="superseded") f.restore(marker);
    }
    const state=()=>["v3_records","v3_markers","recovery_history","v3_outbox"].map(table=>
      f.db.prepare("SELECT * FROM "+table).all());
    const before=state();
    const result=await f.registry.create(f.action());
    assert.equal(result.result,"skipped");
    assert.deepEqual(await f.registry.cancel(f.action()),result);
    const {claim}=await f.registry.receipt(f.receipt());
    assert.equal(claim.kind,"skip-verified");
    assert.equal(claim.skipReason,mode==="live" ? "already-exists-on-destination" : "deletion-marker-present");
    assert.deepEqual(state(),before);
  }
});

test("marker changes during attestation require a fresh decision and revocation blocks receipt release",async t=>{
  const f=await publicationFixture(t,{missing:false});
  const race=bindExportRegistry({...f.ports,readAttestation:async statement=>{
    f.remove();
    return f.ports.readAttestation(statement);
  }});
  await assert.rejects(race.create(f.action()));
  assert.equal(f.outcomes(),0);
  assert.equal((await f.registry.create(f.action())).result,"skipped");
  const revoked=bindExportRegistry({...f.ports,signMessage:async bytes=>{
    f.control.revoke(uid,7);
    return f.ports.signMessage(bytes);
  }});
  await assert.rejects(revoked.receipt(f.receipt()));
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM registered_receipts").get().n,0);
  assert.equal(f.target(),null);
  assert.equal(f.outcomes(),1);
});

test("attempt or owner substitution, unsigned sources, altered history and expired grants fail closed",async t=>{
  const f=await publicationFixture(t,{authorize:false});
  await assert.rejects(f.registry.create(f.action()));
  await f.registry.source(f.source(f.file));
  for (const change of [{id:"other"},{operationId:"other"},{contentDigest:"0".repeat(64)},{node:f.node}])
    await assert.rejects(f.registry.create(f.request({...f.action().data,...change})));
  await assert.rejects(f.registry.cancel({...f.action(),auth:{uid:"other"}}));
  await assert.rejects(bindExportRegistry({...f.ports,now:()=>20}).create(f.action()));
  await assert.rejects(bindExportRegistry({...f.ports,readAttestation:async()=>"0".repeat(128)}).create(f.action()));
  assert.equal(f.target(),undefined);
  assert.equal(f.outcomes(),0);
  await f.registry.cancel(f.action());
  await assert.rejects(f.registry.receipt(f.request({...f.receipt().data,backupInput:"{}"})));
  await assert.rejects(f.registry.receipt({...f.receipt(),auth:{uid:"other"}}));
  f.control.revoke(uid,7);
  await assert.rejects(f.registry.receipt(f.receipt()));
  await assert.rejects(f.registry.create(f.action("later")));
});

test("late revocation, competing ordinary writes and persistence faults cannot leave a partial create",async t=>{
  for (const sql of [
    "BEFORE INSERT ON registered_attempts BEGIN SELECT RAISE(ABORT,'fault'); END",
    "AFTER INSERT ON registered_attempts BEGIN UPDATE v3_authority SET writerGeneration=8; END",
    "AFTER INSERT ON registered_attempts BEGIN UPDATE v3_records SET rev=99; END"
  ]) {
    const f=await publicationFixture(t);
    f.db.exec("CREATE TRIGGER interrupt "+sql);
    await assert.rejects(f.registry.create(f.action()));
    assert.equal(f.target(),undefined);
    assert.equal(f.outcomes(),0);
  }
  const f=await publicationFixture(t);
  const competing=bindExportRegistry({...f.ports,readAttestation:async statement=>{
    f.commit({kind:"upsert",id,node:{...f.node,title:"Competing writer"}});
    return f.ports.readAttestation(statement);
  }});
  assert.equal((await competing.create(f.action())).result,"skipped");
  assert.equal(JSON.parse(f.target()).title,"Competing writer");
});

test("server export, owner retrieval, approved subset and pinned canonical v1 signature",async t=>{
  const f=await registryFixture(t), {registry,request}=f;
  const file=await registry.registerExport(request({}));
  assert.deepEqual(file.data.nodes.map(x=>x.id),[id,"other"]);
  assert.equal(file.data.revisionHighWater,3);
  assert.equal(file.manifest.syncState,"settled");
  assert.ok(Object.isFrozen(file.data.nodes[0]));
  const retrieval=request({sourceDigest:file.integrity.digest});
  assert.deepEqual(registry.getExport(retrieval),file);
  assert.throws(()=>registry.getExport({...retrieval,auth:{uid:"wrong"}}));
  const approved=await f.approve(file);
  await assert.rejects(registry.source(f.source(file)));
  assert.equal((await registry.requestGrant(approved)).operationId,operationId);
  const {claim,signature}=await registry.source(f.source(file));
  assert.deepEqual(claim.candidateIds,[id]);
  assert.equal(claim.candidateDigests[id],await sha256(file.data.nodes[0]));
  assert.ok(await crypto.subtle.verify(algorithm,keys.publicKey,Buffer.from(signature,"hex"),
    new TextEncoder().encode(canonicalJSON(claim))));
  assert.deepEqual((await bindExportRegistry(f.ports).source(f.source(file))).claim,claim);
  await assert.rejects(registry.requestGrant(approved),/immutable/);
  for (const table of ["registered_exports","registered_grants"]) {
    for (const sql of ["DELETE FROM "+table,"UPDATE "+table+" SET body='x'",
      "INSERT OR REPLACE INTO "+table+" SELECT * FROM "+table])
      assert.throws(()=>f.db.exec(sql),/immutable/);
  }
  f.remove();
  assert.deepEqual(registry.getExport(retrieval),file);
  await assert.rejects(registry.source(f.source(file)));
});

test("forged files, caller evidence, unapproved subsets and lost authority cannot reach signer",async t=>{
  const f=await registryFixture(t), {registry,request}=f;
  await assert.rejects(registry.registerExport({data:{}}));
  await assert.rejects(registry.registerExport(request({nodes:[f.node]})));
  const file=await registry.registerExport(request({}));
  const approved=await f.approve(file,[id,"other"]);
  for (const patch of [{candidateIds:[id]},{candidateIds:["another",id]},{candidateIds:[id,id]},
    {storageGeneration:5},{uid},{sourceDigest:"0".repeat(64)}])
    await assert.rejects(registry.requestGrant(request({...approved.data,...patch})));
  await assert.rejects(registry.requestGrant(await f.approve(file,["absent"])));
  await registry.requestGrant(await f.approve(file,[id,"other"]));
  for (const edit of [data=>data.nodes.pop(),data=>data.nodes[0].title="forged",data=>data.revisionHighWater++]) {
    const {integrity,...body}=structuredClone(file);
    edit(body.data);
    await assert.rejects(registry.source(f.source({...body,integrity})));
    integrity.digest=await sha256(body);
    await assert.rejects(registry.source(f.source({...body,integrity})));
  }
  await assert.rejects(registry.source({...f.source(file),auth:{uid:"other"}}));
  f.owner.grantDigest=null;
  await assert.rejects(registry.source(f.source(file)));
  assert.equal(f.signed.length,0);
});

test("active and superseded markers are immutable exclusions, including after export",async t=>{
  const f=await registryFixture(t), {registry,request}=f;
  const original=await registry.registerExport(request({}));
  const marker=f.remove();
  const deletedFile=await registry.registerExport(request({}));
  assert.deepEqual(deletedFile.data.deletionMarkers,[marker]);
  await assert.rejects(registry.requestGrant(await f.approve(original)));
  await assert.rejects(registry.requestGrant(await f.approve(deletedFile)));
  f.restore(marker);
  const restoredFile=await registry.registerExport(request({}));
  assert.equal(restoredFile.data.deletionMarkers[0].state,"superseded");
  await assert.rejects(registry.requestGrant(await f.approve(restoredFile,[id,"other"])));
  await assert.rejects(registry.requestGrant(await f.approve(original)));
  await registry.requestGrant(await f.approve(restoredFile,["other"]));
  assert.deepEqual((await registry.source(f.source(restoredFile))).claim.candidateIds,["other"]);
});

test("incomplete, unverified, changing and unsettled captures never register",async t=>{
  const f=await registryFixture(t), {ports,request,registry}=f;
  const capture=readAttestation=>bindExportRegistry({...ports,readAttestation}).registerExport(request({}));
  await assert.rejects(capture(async()=>null));
  await assert.rejects(capture(s=>ports.readAttestation({...s,nodesComplete:false})));
  await assert.rejects(capture(s=>{f.remove();return ports.readAttestation(s);}));
  f.db.exec("DELETE FROM v3_markers");
  await assert.rejects(registry.registerExport(request({})));
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM registered_exports").get().n,0);
  const g=await registryFixture(t);
  g.control.queue({uid},"unresolved",{writerGeneration:6,id});
  await assert.rejects(g.registry.registerExport(request({})));
});

test("signature substitution and changes during protected signing suppress release",async t=>{
  const f=await registryFixture(t), {ports,registry,request}=f;
  const file=await registry.registerExport(request({}));
  await registry.requestGrant(await f.approve(file));
  const sign=signMessage=>bindExportRegistry({...ports,signMessage}).source(f.source(file));
  await assert.rejects(sign(async()=>new Uint8Array(64)));
  const pin=f.owner.grantDigest;
  await assert.rejects(sign(async bytes=>{f.owner.grantDigest=null;return ports.signMessage(bytes);}));
  f.owner.grantDigest=pin;
  await assert.rejects(sign(async bytes=>{f.remove();return ports.signMessage(bytes);}));
  assert.equal(f.signed.length,2);
});

test("a rehashed registry substitution cannot borrow an existing independent attestation",async t=>{
  const f=await registryFixture(t), {registry,request}=f;
  await registry.registerExport(request({}));
  const archive=JSON.parse(f.db.prepare("SELECT body FROM registered_exports").get().body);
  const {integrity,...body}=archive.file;
  body.data.nodes[0].title="Substitute";
  const sourceDigest=await sha256(body);
  archive.statement.sourceDigest=integrity.digest=sourceDigest;
  f.db.prepare("INSERT INTO registered_exports VALUES(?,?,?)").run(uid,sourceDigest,canonicalJSON(archive));
  assert.throws(()=>registry.getExport(request({sourceDigest})));
  await assert.rejects(registry.requestGrant(await f.approve(archive.file)));
  assert.equal(f.signed.length,0);
});

test("secret-bearing and over-budget snapshots are rejected without partial registration",async t=>{
  for (const change of [{meta:{password:"synthetic"}},{content:"x".repeat(470000)}]) {
    const f=await registryFixture(t);
    for (const key of ["extra-1","extra-2"])
      f.commit({kind:"upsert",id:key,node:{...f.node,...change,id:key}});
    await assert.rejects(f.registry.registerExport(f.request({})));
    assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM registered_exports").get().n,0);
  }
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

test("legacy re-deletion skip requires the actual intervening supersession in the signed history",async()=>{
  const f=await fixture();
  const first={id,state:"deleted",deletedAt:at};
  const second={...first,state:"superseded",supersededAt:restored.updatedAt};
  const third=nextDeletionMarker(id,second,again.updatedAt,"legacy-001");
  f.attempt.result="skipped";
  f.attempt.before=f.attempt.after={node:null,marker:third};
  Object.assign(f.log,{events:[first,third],current:[third],attemptCount:2});
  await assert.rejects(f.api.receipt(f.receipt));
  assert.equal(f.signed.length,0);
  Object.assign(f.log,{events:[first,second,third],attemptCount:3});
  const {claim}=await f.api.receipt(f.receipt);
  assert.equal(claim.skipReason,"deletion-marker-present");
  assert.deepEqual(claim.observation.serverMarker,third);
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
