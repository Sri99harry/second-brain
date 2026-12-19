import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {bindOrdinaryV3} from "./ordinary-v3.mjs";
import {bindWriterMigration} from "./writer-migration.mjs";
import {deletionContext,activeDeletionRevision} from "../js/sync-core.js";
import {bindExportRegistry} from "./export-registry.mjs";
import {canonicalJSON, createBackup, emptyPending, sha256} from "../backup-corrections/backup-format.mjs";
import {bindLocalEvidenceEndpoints} from "./backend-contracts.mjs";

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

async function registryFixture(t,database) {
  const f=await fixture(database), db=f.ports.db;
  t?.after(()=>{if(db.isOpen) db.close();});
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

export {uid, operationId, attemptId, id, at, keys, algorithm, authority, attest, fixture, registryFixture};
