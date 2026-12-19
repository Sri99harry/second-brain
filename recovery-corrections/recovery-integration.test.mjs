import test from "node:test";
import assert from "node:assert/strict";
import {withControlledRecoveryHandoff} from "./recovery-handoff.mjs";
import {createRecoveryPublication} from "./recovery-publication.mjs";
import {createVerifiedRecoveryCoordinator} from "./recovery-proofs.mjs";
import {bindSourceProvenance} from "./recovery-source.mjs";
import {bindAttemptProvenance} from "./recovery-attempt.mjs";
import {bindManifestOperations} from "./recovery-manifest.mjs";
import {createRecoveryCoordinator} from "./recovery-journal.mjs";
import {authorizeLocalOwner,boot,closeStore,waitForWriterRelease,captureRecoveryDurableSnapshot,applyDeletionMarkers,saveDetailed,markSynced,pendingSyncIds} from "../js/store.js";

function fixture() {
  let live=true, raw=JSON.stringify({version:1,state:"owned",uid:"test-owner"}), generation=4;
  let pauses=[], closed=false, aborted=0, matches=true;
  const suspension={id:"pause-1",token:"test-token"};
  const host={uid:"test-owner",current:()=>live,readOwnerRaw:()=>raw,
    verifyLegacyRetirement:async()=>true,
    suspend:()=>{pauses.push(suspension.id);return suspension;},
    settle:async()=>({settled:true}),canRelease:()=>true,
    captureSnapshot:()=>({matches:()=>matches,inspect:()=>({markerCoverage:"memory-only",
      storageError:false,updateRequired:false,nodes:[],deletionMarkers:[],restorationReceipts:{},stagedIds:[],drafts:[],
      failures:[],quarantined:[],pending:{deletedIds:[],pendingUpsertIds:[],deletionOps:{},
      restorations:{},restorationRevisions:{},conflicts:{}}})}),
    captureSettlement:()=>({ownsSuspension:(uid,s)=>uid==="test-owner" && s.id===suspension.id && s.token===suspension.token,
      suspensions:()=>[...pauses],active:()=>0,hasEvidence:()=>false}),
    releaseWriter:()=>{closed=true;},waitForRelease:async()=>{},
    coordination:{generation:()=>generation,withExclusiveStorageAccess:async(verify,task)=>{
      assert.equal(closed,true);if (!await verify()) throw Error("Legacy retirement unverified");
      return task({generation});
    }},
    abortSuspension:async authority=>{aborted++;pauses=pauses.filter(id=>id!==authority.id);}
  };
  return {host,revoke:()=>{live=false;},changeGeneration:()=>{generation++;},
    changeRaw:()=>{raw="{}";},changeSnapshot:()=>{matches=false;},
    addPause:()=>pauses.push("independent"),pauses:()=>[...pauses],aborted:()=>aborted,closed:()=>closed};
}
test("publication is disabled and verifiers are mandatory",()=>{
  assert.throws(()=>createRecoveryPublication({}),/disabled/);
  assert.throws(()=>bindManifestOperations(),/verifier/i);
  assert.throws(()=>createRecoveryCoordinator({}),/verifier/i);
});

// Only the synthetic test issuer has a signing key. Exercise the actual
// manifest, journal, reload and settlement paths without enabling transport.
async function signedFixture(run) {
  const uid="test-owner", operationId="op-42", issuer="synthetic-only";
  const at="2026-12-01T00:00:00.000Z", id="film-42";
  const node={id,title:"Synthetic",type:"movie",content:"",tags:[],links:[],meta:{},
    createdAt:at,updatedAt:at,rev:2};
  const pending={...emptyPending(),pendingUpsertIds:[]};
  const backupInput=await createBackup({backupId:"file-42",exportedAt:at,accountScope:uid,
    scope:"account",markerCoverage:"complete",syncState:"settled",
    data:{nodes:[node],deletionMarkers:[],pending,revisionHighWater:2}});
  const sourceDigest=backupInput.integrity.digest, contentDigest=await sha256(node);
  const keys=await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},false,["sign","verify"]);
  async function sign(fields) {
    const bytes=new TextEncoder().encode(canonicalJSON({domain:"second-brain/recovery/v1",
      policy:"additions-only",issuer,uid,operationId,sourceDigest,...fields}));
    return Buffer.from(await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},keys.privateKey,bytes)).toString("hex");
  }
  const server={
    uid,grant:{uid,operationId,storageGeneration:4,active:true,policy:"additions-only",sourceDigest,candidateIds:[id]},
    snapshot:{uid,atomic:true,nodesComplete:true,durableMarkerCoverage:"complete",fromCache:false,
      hasPendingWrites:false,backupId:"file-42",exportedAt:at,
      data:{nodes:[node],deletionMarkers:[],pending,revisionHighWater:2}}
  };
  const prepare=bindSourceProvenance({issuer,readServerEvidence:async()=>server});
  const sourceSignature=await sign(await prepare(operationId,backupInput));
  const attempt={uid,operationId,sourceDigest,storageGeneration:4,id,contentDigest,attemptId:"first",
    atomic:true,closed:true,immutable:true,lateCommitFenced:true,durableMarkerCoverage:"complete",
    fromCache:false,hasPendingWrites:false,result:"created",before:{node:null,marker:null},after:{node,marker:null}};
  const prepareAttempt=bindAttemptProvenance({issuer,uid,operationId,sourceDigest,storageGeneration:4,
    backupInput,readServerEvidence:async(...args)=>{
      assert.deepEqual(args,[operationId,"first"]);
      return {...server,attempt};
    }});
  const serverProof=async()=>sign(await prepareAttempt("first"));
  const locks={request:async(name,options,fn)=>fn({name})};
  const bind=options=>createVerifiedRecoveryCoordinator({uid,operationId,issuer,sourceDigest,
    publicKey:keys.publicKey,locks,...options});
  const disk=new Map();
  const storage={getItem:k=>disk.get(k)??null,setItem:(k,v)=>disk.set(k,String(v)),removeItem:k=>disk.delete(k)};
  await withControlledRecoveryHandoff(fixture().host,async({contracts})=>{
    const {ownership,coordination,settlement}=contracts;
    const suspension={uid,id:"pause-1",token:"test-token"};
    const cap=await captureTrustedDestination({captureId:"capture",capturedAt:at,accountScope:uid,
      ownership,coordination,settlement:{suspensions:settlement.suspensions,previewSuspensionId:suspension.id,
        settled:true,unresolvedFlights:0},
      localStore:{nodes:[],deletionMarkers:[],pending,revSeq:2},
      remoteCloud:{accountScope:uid,authoritativeNodes:true,authoritativeMarkers:true,markerCoverage:"complete",
        nodes:[],deletionMarkers:[],revisionHighWater:2}});
    const preview=await createRestorePreview(backupInput,cap,{supportedTypes:["movie"]});
    const approval=await approveRestorePreview(preview,{accountScope:uid,ownershipGrantRaw:cap.ownershipGrantRaw,
      ownsAccount:ownership.hasLocalOwner,storageGeneration:coordination.generation(),
      writerLeaseCurrent:coordination.exclusiveWriter.current(),settled:true,suspended:false,
      suspensions:[suspension.id],previewSuspensionId:suspension.id,unresolvedFlights:0,
      syncState:"settled",destinationCapture:cap});
    const common={uid,storage,ownership,coordination,settlement,at};
    const input={...common,operationId,createdAt:at,backupInput,preview,approval,suspension,supportedTypes:["movie"]};
    const start=async()=>{
      const c=bind({sourceSignature});
      const manifest=await c.createManifest(input);
      const approved=await c.createJournal({...common,manifest});
      const journal=await c.queueApproved({...common,journal:approved});
      return c.markInFlight({...common,journal,id,attemptId:"first"});
    };
    const receipt=fields=>sign({id,attemptId:"first",contentDigest,attemptClosed:true,...fields});
    await run({bind,start,receipt,common,input,id,node,disk,sourceSignature,server,attempt,prepareAttempt,serverProof});
  });
}

const observed=(serverNode=null,serverMarker=null)=>({authoritative:true,nodeObserved:true,
  markerObserved:true,serverNode,serverMarker});

test("signed additions require independent authorization for this exact source and account",async()=>{
  await signedFixture(async({bind,input,disk,sourceSignature,start,common})=>{
    for(const options of [{},{sourceSignature:"00".repeat(64)},{sourceSignature,uid:"other"},
      {sourceSignature,operationId:"other"},{sourceSignature,issuer:"other"},
      {sourceSignature,sourceDigest:"0".repeat(64)}]) {
      await assert.rejects(bind(options).createManifest(input),/source authorization/i);
    }
    assert.equal(disk.size,0);
    await start();
    await assert.rejects(bind({issuer:"other"}).loadJournal(common),/source authorization/i);
  });
});

test("recomputing the journal digest cannot authenticate a replaced receipt",async()=>{
  await signedFixture(async({bind,start,common,receipt,id,node,disk})=>{
    const journal=await start(), observation=observed(node);
    const proof=await receipt({kind:"creation-confirmed",observation});
    await bind().recordOutcome({...common,journal,id,attemptId:"first",outcome:"confirmed",observation,proof});
    const [[key,raw]]=disk;
    const {journalDigest,...body}=JSON.parse(raw);
    body.items[0].evidence.proof="00".repeat(64);
    disk.set(key,canonicalJSON({...body,journalDigest:await sha256(body)}));
    await assert.rejects(bind().loadJournal(common),/evidence failed verifier/i);
  });
});

test("interrupted create stays unresolved until the exact closed attempt is proven",async()=>{
  await signedFixture(async({bind,start,common,receipt,id,node,serverProof})=>{
    await start();
    const c=bind();
    let journal=await c.reloadJournal(common);
    assert.equal(journal.status,"unresolved");
    const observation=observed(node);
    const claim={kind:"creation-confirmed",observation};
    for(const proof of [null,await receipt({...claim,attemptId:"other"}),
      await receipt({...claim,attemptClosed:false}),await receipt({...claim,operationId:"other"}),
      await receipt({...claim,observation:observed({...node,title:"Different"})})]){
      journal=await c.reconcileUnresolved({...common,journal,id,observation,proof});
      assert.equal(journal.items[0].state,"unresolved");
    }
    journal=await c.reconcileUnresolved({...common,journal,id,observation,proof:await serverProof()});
    assert.equal(journal.items[0].state,"confirmed");
    await c.completeJournal({...common,journal});
    assert.equal((await bind().loadJournal(common)).status,"complete");
  });
});

test("absence cannot unlock retry without a closed non-commit and a fresh attempt ID",async()=>{
  await signedFixture(async({bind,start,common,attempt,serverProof,id})=>{
    await start();
    const c=bind(), observation=observed();
    let journal=await c.reloadJournal(common);
    journal=await c.reconcileUnresolved({...common,journal,id,observation,proof:null});
    assert.equal(journal.status,"unresolved");
    attempt.result="cancelled";
    attempt.after={node:null,marker:null};
    const proof=await serverProof();
    journal=await c.reconcileUnresolved({...common,journal,id,observation,proof});
    assert.equal(journal.items[0].state,"pending");
    await assert.rejects(c.markInFlight({...common,journal,id,attemptId:"first"}));
    journal=await c.markInFlight({...common,journal,id,attemptId:"second"});
    assert.equal(journal.items[0].attempts,2);
  });
});

test("a signed skip cannot be transferred between a marker and a live record",async()=>{
  await signedFixture(async({bind,start,common,attempt,serverProof,id,node})=>{
    const journal=await start(), c=bind();
    const marker={id,state:"superseded",deletedAt:node.createdAt,supersededAt:node.updatedAt};
    const observation=observed(null,marker);
    attempt.result="skipped";
    attempt.before=attempt.after={node:null,marker};
    const proof=await serverProof();
    const input={...common,journal,id,attemptId:"first",outcome:"skipped",observation,proof};
    await assert.rejects(c.recordOutcome({...input,observation:observed(node)}),/verification rejected/i);
    await c.recordOutcome(input);
    assert.equal((await bind().loadJournal(common)).items[0].state,"skipped");
  });
});
test("attempt evidence rejects scope substitution, incomplete reads and stale provenance",async()=>{
  await signedFixture(async({server,attempt,prepareAttempt,disk})=>{
    const prepare=()=>prepareAttempt("first");
    for (const [target,changes] of [
      [attempt,{uid:"other",operationId:"other",attemptId:"other",sourceDigest:"0".repeat(64),
        storageGeneration:5,id:"other",contentDigest:"0".repeat(64),atomic:false,immutable:false,
        closed:false,fromCache:true,hasPendingWrites:true,durableMarkerCoverage:"partial",
        before:{node:null},after:{node:null,marker:null},result:"observed"}],
      [server.grant,{storageGeneration:5,active:false,candidateIds:["other"]}],
      [server.snapshot,{atomic:false,backupId:"forged"}]
    ]) for (const [key,value] of Object.entries(changes)) {
      const saved=target[key];
      target[key]=value;
      await assert.rejects(prepare,/evidence|provenance/i,key);
      target[key]=saved;
    }
    assert.equal(disk.size,0);
  });
});

test("attempt evidence requires an exact create or a fenced cancellation, never absence alone",async()=>{
  await signedFixture(async({attempt,prepareAttempt,node,id})=>{
    const prepare=()=>prepareAttempt("first");
    const empty={node:null,marker:null};
    for (const before of [{node,marker:null},{node:null,marker:{id,deletedAt:node.createdAt}}]) {
      attempt.before=before;
      await assert.rejects(prepare,/evidence/);
    }
    attempt.before=empty;
    attempt.after={node:{...node,title:"different"},marker:null};
    await assert.rejects(prepare,/evidence/);
    attempt.after=empty;
    for (const result of ["skipped","absent","pending"]) {
      attempt.result=result;
      await assert.rejects(prepare,/evidence/);
    }
    attempt.result="cancelled";
    attempt.lateCommitFenced=false;
    await assert.rejects(prepare,/evidence/);
  });
});

test("attempt evidence is detached, repeatable and refuses contradictory terminal results",async()=>{
  await signedFixture(async({attempt,prepareAttempt,node})=>{
    const prepare=()=>prepareAttempt("first");
    const first=await prepare();
    assert.deepEqual(await prepare(),first);
    assert.ok(Object.isFrozen(first.observation.serverNode.meta));
    attempt.after.node={...node,title:"changed"};
    assert.deepEqual(first.observation.serverNode,node);
    attempt.result="cancelled";
    attempt.after={node:null,marker:null};
    await assert.rejects(prepare,/evidence/);
  });
});

test("attempt evidence allows only an unchanged live-record skip",async()=>{
  await signedFixture(async({attempt,prepareAttempt,node})=>{
    attempt.result="skipped";
    attempt.before={node:{...node,title:"existing"},marker:null};
    await assert.rejects(prepareAttempt("first"),/evidence/);
    attempt.after=attempt.before;
    assert.equal((await prepareAttempt("first")).skipReason,"already-exists-on-destination");
  });
});

test("retirement refusal leaves ordinary writer untouched",async()=>{
  const f=fixture();f.host.verifyLegacyRetirement=async()=>false;
  await assert.rejects(withControlledRecoveryHandoff(f.host,()=>{}),/retirement/i);
  assert.equal(f.closed(),false);assert.equal(f.aborted(),0);
});
test("handoff expires writer and refuses memory-only marker coverage",async()=>{
  const f=fixture();let writer;
  await withControlledRecoveryHandoff(f.host,async scope=>{
    writer=scope.contracts.coordination.exclusiveWriter;
    assert.equal(writer.current(),true);assert.equal(scope.isLocallyClear("test-owner","new"),false);
  });
  assert.equal(writer.current(),false);assert.equal(f.aborted(),0);
});
test("unsettled handoff releases its own request before closure",async()=>{
  const f=fixture();f.host.settle=async()=>({settled:false});
  await assert.rejects(withControlledRecoveryHandoff(f.host,()=>{}),/not settled/);
  assert.equal(f.closed(),false);assert.equal(f.aborted(),1);
});
test("account, generation, grant and snapshot changes fence handoff",async()=>{
  for (const change of ["revoke","changeGeneration","changeRaw","changeSnapshot"]) {
    const f=fixture();f.host.waitForRelease=async()=>f[change]();
    await assert.rejects(withControlledRecoveryHandoff(f.host,()=>assert.fail("entered")));
    assert.equal(f.closed(),true);assert.equal(f.aborted(),0);
  }
});
test("independent suspension prevents entry",async()=>{
  const f=fixture();f.host.waitForRelease=async()=>f.addPause();
  await assert.rejects(withControlledRecoveryHandoff(f.host,()=>assert.fail("entered")),/expired/);
  assert.equal(f.aborted(),0);
});
async function withMarkerStore(run) {
  const data=new Map([["sb:v1:local-owner-v1",JSON.stringify({version:1,state:"owned",uid:"test-owner"})],
    ["sb:v1:nodes","[]"],["sb:v1:seeded","1"]]);
  const storage={get length(){return data.size;},key:i=>[...data.keys()][i]??null,
    getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,String(v)),removeItem:k=>data.delete(k)};
  const held=new Set();
  const locks={async request(name,options,callback){
    if (typeof options==="function") {callback=options;options={};}
    if (held.has(name) && options.ifAvailable) return callback(null);
    if (held.has(name)) throw Error("test lock busy");
    held.add(name);try{return await callback({name});}finally{held.delete(name);}
  }};
  Object.defineProperty(globalThis,"localStorage",{value:storage,configurable:true});
  Object.defineProperty(globalThis,"navigator",{value:{locks},configurable:true});
  try {
    assert.equal((await authorizeLocalOwner({uid:"test-owner"})).ok,true);
    boot();
    await run(data,storage);
  } finally {closeStore();await waitForWriterRelease();}
}

const markerOwner="test-owner", indexKey="sb:v1:recovery-deletions:"+markerOwner;
const deleted={id:"gone",state:"deleted",deletedAt:"2026-01-01"};
const restored={...deleted,id:"back",state:"superseded",supersededAt:"2026-01-02"};
const capture=()=>captureRecoveryDurableSnapshot(markerOwner);
function observe(list,change=()=>{}) {
  const view={uid:markerOwner,current:()=>true,snapshot:{
    metadata:{fromCache:false,hasPendingWrites:false},size:list.length,
    docs:list.map(m=>({id:m.id,ref:{parent:{path:"users/test-owner/deletions"}},data:()=>m}))
  }};
  change(view);
  return applyDeletionMarkers(list,{authoritative:true,preserveLocal:true,recoveryView:view});
}
async function restart() {
  closeStore();await waitForWriterRelease();
  assert.ok((await authorizeLocalOwner({uid:markerOwner})).ok);boot();
}

test("real store inspection detects durable changes without rewriting data",()=>withMarkerStore(async(data,storage)=>{
    const snapshot=capture();
    const before=[...data];assert.equal(snapshot.inspect().markerCoverage,"memory-only");
    assert.deepEqual([...data],before);
    storage.setItem("sb:v1:write-drafts",JSON.stringify([{draftId:"external"}]));
    assert.equal(snapshot.matches(),false);assert.throws(()=>snapshot.inspect(),/changed/);
}));

test("marker exclusions survive restart, omissions and explicit V3 restoration",()=>withMarkerStore(async data=>{
  let ready=false;
  observe([deleted,restored],v=>v.current=()=>ready);
  assert.equal(capture().inspect().markerCoverage,"memory-only");
  ready=true;
  const pinned=capture();
  assert.equal(pinned.inspect().markerCoverage,"verified");
  const original=data.get(indexKey);
  assert.deepEqual(JSON.parse(original).ids,["back","gone"]);
  await restart();
  assert.equal(capture().inspect().markerCoverage,"memory-only");
  observe([]);
  assert.equal(capture().inspect().markerCoverage,"memory-only");
  assert.equal(data.get(indexKey),original);
  assert.equal(pinned.matches(),false);
  observe([deleted,restored]);
  const f=fixture();f.host.captureSnapshot=capture;
  await withControlledRecoveryHandoff(f.host,async scope=>{
    for (const id of ["gone","back"]) assert.equal(scope.isLocallyClear(markerOwner,id),false);
    assert.equal(scope.isLocallyClear(markerOwner,"fresh"),true);
    data.delete(indexKey);
    assert.throws(()=>scope.isLocallyClear(markerOwner,"fresh"),/changed/);
  });
}));

test("only complete settled owner snapshots can clear local marker coverage",()=>withMarkerStore(async()=>{
  observe([]);
  assert.equal(capture().inspect().markerCoverage,"verified");
  applyDeletionMarkers([],{authoritative:true});
  assert.equal(capture().inspect().markerCoverage,"memory-only");
  applyDeletionMarkers([deleted],{authoritative:false});
  observe([]);
  assert.equal(capture().inspect().markerCoverage,"memory-only");
  for(const change of [v=>v.uid="other",v=>v.current=()=>false,v=>v.snapshot.size++,
    v=>v.snapshot.metadata.fromCache=true,v=>v.snapshot.metadata.hasPendingWrites=true,
    v=>v.snapshot.docs[0].ref.parent.path="users/other/deletions",
    v=>v.snapshot.docs[0].data=()=>({...deleted,id:"other"})]){
    observe([deleted],change);
    assert.equal(capture().inspect().markerCoverage,"memory-only");
  }
  observe([deleted,deleted]);
  assert.equal(capture().inspect().markerCoverage,"memory-only");
  observe([deleted]);
  const before=capture();
  assert.equal(before.inspect().markerCoverage,"verified");
  applyDeletionMarkers([restored],{authoritative:false});
  assert.equal(before.matches(),false);
}));

test("damaged or unwritable exclusion storage never authorizes clearance",()=>withMarkerStore(async(data,storage)=>{
  for(const bad of ["{",JSON.stringify({version:1,uid:"other",ids:[]}),
      JSON.stringify({version:1,uid:markerOwner,ids:["gone","gone"]})]){
    data.set(indexKey,bad);await restart();
    observe([deleted]);
    assert.equal(capture().inspect().markerCoverage,"memory-only");
    assert.equal(data.get(indexKey),bad);
  }
  data.delete(indexKey);
  const write=storage.setItem;
  for(const fail of [()=>{},()=>{throw Error("quota");}]){
    await restart();
    storage.setItem=(k,v)=>k===indexKey?fail():write(k,v);
    assert.ok(observe([deleted]).active.has("gone"));
    assert.equal(capture().inspect().markerCoverage,"memory-only");
  }
}));

test("V3 listener needs both server snapshots and loses coverage on disconnect",()=>withMarkerStore(async data=>{
  const {registerHooks}=await import("node:module");
  const firebase=new URL("../js/firebase.js",import.meta.url).href;
  const hooks=registerHooks({load(url,context,next){
    if(url!==firebase)return next(url,context);
    return {shortCircuit:true,format:"module",source:`
      export const configured=true,db={},listeners={};
      export const nodesCollection=()=>"nodes",deletionsCollection=()=>"deletions";
      export const nodeDocument=null,deletionDocument=null,getDocsFromServer=null,runTransaction=null;
      export const onSnapshot=(kind,opts,next)=>{listeners[kind]=next;return ()=>{};};
    `};
  }});
  const previous=globalThis.window;
  globalThis.window=new EventTarget();
  let sync;
  try {
    data.set("sb:v1:sync-owner",markerOwner);
    sync=await import("../js/sync.js");
    const {listeners}=await import(firebase);
    const {fixturePolicy}=await import("../fixture-tests/sync-policy.mjs");
    await sync.startSync({uid:markerOwner},fixturePolicy(markerOwner));
    const metadata={fromCache:false,hasPendingWrites:false};
    listeners.deletions({metadata,size:1,docs:[{id:deleted.id,data:()=>deleted,
      ref:{parent:{path:"users/test-owner/deletions"}}}]});
    assert.equal(capture().inspect().markerCoverage,"memory-only");
    listeners.nodes({metadata,size:0,docs:[],docChanges:()=>[]});
    assert.equal(capture().inspect().markerCoverage,"verified");
    window.dispatchEvent(new Event("offline"));
    assert.equal(capture().inspect().markerCoverage,"memory-only");
  } finally {
    sync?.stopSync();hooks.deregister();globalThis.window=previous;
  }
}));

import {recoveryDocumentIssue} from "./recovery-document.mjs";
test("exact publication documents must satisfy application and reviewed rule constraints",()=>{
  const node={id:"test",title:"Synthetic",type:"movie",content:"",createdAt:"2026-01-01T00:00:00.000Z",
    updatedAt:"2026-01-01T00:00:00.000Z",tags:[],links:[],meta:{},rev:1};
  const before=JSON.stringify(node);
  assert.equal(recoveryDocumentIssue(node),null);
  assert.equal(JSON.stringify(node),before);
  for(const invalid of [{...node,rev:undefined},{...node,meta:{schemaVersion:2}},
    {...node,schemaVersion:2},{...node,type:"unsupported"},{...node,deleted:true}])
    assert.ok(recoveryDocumentIssue(invalid));
});

import {createBackup,emptyPending,canonicalJSON,sha256} from "../backup-corrections/backup-format.mjs";
import {captureTrustedDestination} from "../backup-corrections/destination-capture.mjs";
import {createRestorePreview,approveRestorePreview} from "../backup-corrections/restore-preview.mjs";
test("integrated manifest and journal preserve exact source binding on reload",async()=>{
  const f=fixture(), uid="test-owner", operationId="test-operation", at="2026-07-01T12:00:00.000Z";
  const node={id:"film-1",title:"Synthetic",type:"movie",content:"",createdAt:at,updatedAt:at,
    tags:[],links:[],meta:{},rev:2};
  const backup=await createBackup({backupId:"test-backup",exportedAt:at,accountScope:uid,scope:"account",
    markerCoverage:"complete",syncState:"settled",
    data:{nodes:[node],deletionMarkers:[],pending:{...emptyPending(),pendingUpsertIds:[]},revisionHighWater:2}});
  const digest=await sha256(node);
  // Test-only fixed fixture verifier. Never imported by application code.
  const sourceVerifier=async request=>{
    if(request.uid!==uid || request.operationId!==operationId || request.sourceDigest!==backup.integrity.digest ||
      canonicalJSON(request.candidateIds)!==canonicalJSON([node.id]) ||
      canonicalJSON(request.candidateDigests)!==canonicalJSON({[node.id]:digest})) return null;
    return {kind:"verified-source",uid,operationId,sourceDigest:backup.integrity.digest,
      candidateIds:[node.id],candidateDigests:{[node.id]:digest},issuer:"test-only",signature:"test-only"};
  };
  const disk=new Map();
  const storage={getItem:k=>disk.get(k)??null,setItem:(k,v)=>disk.set(k,String(v)),removeItem:k=>disk.delete(k)};
  const locks={request:async(name,options,callback)=>callback({name})};
  const coordinator=createRecoveryCoordinator({sourceVerifier,evidenceVerifier:async()=>false,locks});
  await withControlledRecoveryHandoff(f.host,async({contracts})=>{
    const {ownership,coordination,settlement}=contracts;
    const suspension={uid,id:"pause-1",token:"test-token"};
    const cap=await captureTrustedDestination({captureId:"test-capture",capturedAt:at,accountScope:uid,
      ownership,coordination,settlement:{suspensions:settlement.suspensions,previewSuspensionId:suspension.id,
      settled:true,unresolvedFlights:0},
      localStore:{nodes:[],deletionMarkers:[],pending:{...emptyPending(),pendingUpsertIds:[]},revSeq:2},
      remoteCloud:{accountScope:uid,authoritativeNodes:true,authoritativeMarkers:true,markerCoverage:"complete",
        nodes:[],deletionMarkers:[],revisionHighWater:2}});
    const preview=await createRestorePreview(backup,cap,{supportedTypes:["movie"]});
    const approval=await approveRestorePreview(preview,{accountScope:uid,ownershipGrantRaw:cap.ownershipGrantRaw,
      ownsAccount:ownership.hasLocalOwner,storageGeneration:coordination.generation(),
      writerLeaseCurrent:coordination.exclusiveWriter.current(),settled:true,suspended:false,
      suspensions:[suspension.id],previewSuspensionId:suspension.id,unresolvedFlights:0,
      syncState:"settled",destinationCapture:cap});
    const common={uid,ownership,coordination,settlement,storage};
    const manifest=await coordinator.createManifest({...common,operationId,createdAt:at,backupInput:backup,
      preview,approval,suspension,supportedTypes:["movie"]});
    const journal=await coordinator.createJournal({...common,manifest,at});
    const queued=await coordinator.queueApproved({...common,journal,at});
    assert.equal((await coordinator.loadJournal({uid,storage})).status,queued.status);
    const forged=JSON.parse(canonicalJSON(manifest));
    forged.candidates[0].node.title="Changed";
    forged.candidates[0].contentDigest=await sha256(forged.candidates[0].node);
    const {manifestDigest,...body}=forged;forged.manifestDigest=await sha256(body);
    await assert.rejects(coordinator.verifyManifest(forged),/source authorization/i);
  });
});

test("pre-existing independent suspension leaves ordinary writer available",async()=>{
  const f=fixture(); f.addPause();
  let suspended=false;const suspend=f.host.suspend;
  f.host.suspend=()=>{suspended=true;return suspend();};
  await assert.rejects(withControlledRecoveryHandoff(f.host,()=>assert.fail("entered")),/independent/i);
  assert.equal(suspended,false);assert.equal(f.closed(),false);assert.equal(f.aborted(),0);
});
test("independent suspension during settlement releases only the matching request",async()=>{
  const f=fixture();f.host.settle=async()=>{f.addPause();return {settled:true};};
  await assert.rejects(withControlledRecoveryHandoff(f.host,()=>assert.fail("entered")),/independent/i);
  assert.equal(f.closed(),false);assert.equal(f.aborted(),1);
  assert.deepEqual(f.pauses(),["independent"]);
});
test("durable pending revisions survive restart and receipt changes fence handoff",async()=>{
  const data=new Map([["sb:v1:local-owner-v1",JSON.stringify({version:1,state:"owned",uid:"test-owner"})],
    ["sb:v1:nodes","[]"],["sb:v1:seeded","1"]]);
  const storage={get length(){return data.size;},key:i=>[...data.keys()][i]??null,
    getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,String(v)),removeItem:k=>data.delete(k)};
  const held=new Set(), locks={async request(name,options,callback){
    if(typeof options==="function"){callback=options;options={};}
    if(held.has(name)&&options.ifAvailable)return callback(null);
    if(held.has(name))throw Error("test lock busy");
    held.add(name);try{return await callback({name});}finally{held.delete(name);}
  }};
  Object.defineProperty(globalThis,"localStorage",{value:storage,configurable:true});
  Object.defineProperty(globalThis,"navigator",{value:{locks},configurable:true});
  try{
    assert.ok((await authorizeLocalOwner({uid:"test-owner"})).ok);boot();
    const saved=saveDetailed({id:"film",title:"First",type:"movie"});assert.ok(saved.ok);
    assert.ok(markSynced("film",saved.node.rev));
    assert.ok(saveDetailed({id:"film",title:"Edited",type:"movie"}).ok);
    closeStore();await waitForWriterRelease();
    assert.ok((await authorizeLocalOwner({uid:"test-owner"})).ok);boot();
    assert.deepEqual(pendingSyncIds(),[]);
    const snapshot=captureRecoveryDurableSnapshot("test-owner");
    assert.deepEqual(snapshot.inspect().pending.pendingUpsertIds,["film"]);
    const f=fixture();f.host.captureSnapshot=()=>snapshot;
    await assert.rejects(withControlledRecoveryHandoff(f.host,()=>assert.fail("entered")),/unresolved local/i);
    assert.equal(f.closed(),false);assert.equal(f.aborted(),0);
    closeStore();await waitForWriterRelease();
    data.set("sb:v1:sync-acks",JSON.stringify([["film",{revision:JSON.parse(data.get("sb:v1:nodes"))[0].rev}]]));
    assert.ok((await authorizeLocalOwner({uid:"test-owner"})).ok);boot();
    const ready=captureRecoveryDurableSnapshot("test-owner");
    const g=fixture();g.host.captureSnapshot=()=>ready;
    g.host.settle=async()=>{storage.setItem("sb:v1:restore-checks:test-owner",JSON.stringify([["film","prior-version"]]));return {settled:true};};
    await assert.rejects(withControlledRecoveryHandoff(g.host,()=>assert.fail("entered")),/changed/i);
    assert.equal(g.closed(),false);assert.equal(g.aborted(),1);
    const after=captureRecoveryDurableSnapshot("test-owner").inspect();
    assert.equal(after.restorationReceipts.film,"prior-version");
  } finally{closeStore();await waitForWriterRelease();}
});
