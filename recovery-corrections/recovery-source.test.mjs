import test from "node:test";
import assert from "node:assert/strict";
import {createBackup, emptyPending, sha256} from "../backup-corrections/backup-format.mjs";
import {bindSourceProvenance} from "./recovery-source.mjs";

const uid="owner", at="2026-12-01T00:00:00Z";
const makeFile=data=>createBackup({backupId:"archive",exportedAt:at,accountScope:uid,
  scope:"account",markerCoverage:"complete",syncState:"settled",data});

async function fixture(edit=()=>{}) {
  const nodes=["b","a","c"].map(id=>({id,type:"movie",title:id,meta:{},content:"",
    tags:[],links:[],createdAt:at,updatedAt:at,rev:1}));
  const data={nodes,deletionMarkers:[],revisionHighWater:1,pending:{...emptyPending(),pendingUpsertIds:[]}};
  edit(data);
  const file=await makeFile(data);
  const grant={uid,active:true,operationId:"op",policy:"additions-only",
    sourceDigest:file.integrity.digest,candidateIds:["b","a"]};
  const snapshot={uid,atomic:true,nodesComplete:true,durableMarkerCoverage:"complete",
    fromCache:false,hasPendingWrites:false,backupId:"archive",exportedAt:at,data};
  const evidence={uid,grant,snapshot};
  const prepare=bindSourceProvenance({issuer:"test",readServerEvidence:async(...args)=>{
    assert.deepEqual(args,["op"]);
    return evidence;
  }});
  return {file,grant,snapshot,evidence,prepare};
}

test("source claim uses only the exact server grant and detached server records",async()=>{
  const {prepare,file,grant,snapshot}=await fixture();
  const claim=await prepare("op",file);
  assert.deepEqual(grant.candidateIds,["b","a"]);
  grant.candidateIds.length=0;
  snapshot.data.nodes[0].title="changed";
  assert.deepEqual(claim.candidateIds,["a","b"]);
  assert.deepEqual({...claim.candidateDigests},{a:await sha256(file.data.nodes[1]),b:await sha256(file.data.nodes[0])});
  assert.ok(Object.isFrozen(claim.candidateDigests) && Object.isFrozen(claim.candidateIds));
});

test("even a matching grant digest cannot authenticate a rehashed file against a different archive",async()=>{
  for (const edit of [d=>d.nodes[0].title="changed",d=>d.nodes.pop(),d=>d.revisionHighWater++,
    d=>d.deletionMarkers.push({id:"other",deletedAt:at})]) {
    const {prepare,file,grant}=await fixture();
    edit(file.data);
    const forged=await makeFile(file.data);
    grant.sourceDigest=forged.integrity.digest;
    await assert.rejects(prepare("op",forged),/provenance/);
  }
});

test("owner, grant, operation and independent coverage are mandatory",async()=>{
  for (const [target,values] of [
    ["evidence",{uid:"other"}],
    ["grant",{uid:"other",operationId:"different",active:false,policy:"replace",sourceDigest:"0".repeat(64)}],
    ["snapshot",{uid:"other",atomic:false,nodesComplete:false,durableMarkerCoverage:"partial",
      fromCache:true,hasPendingWrites:true,backupId:"different"}]
  ]) for (const [key,value] of Object.entries(values)) {
    const f=await fixture();
    f[target][key]=value;
    await assert.rejects(f.prepare("op",f.file),/provenance/,key);
  }
});

test("no legacy, device, unsupported, secret, missing, repeated or deletion-linked approvals",async()=>{
  const {prepare,grant,file}=await fixture();
  await assert.rejects(prepare("op",file.data.nodes),/provenance/);
  await assert.rejects(prepare("op",await createBackup({backupId:"archive",exportedAt:at,data:file.data})),/provenance/);
  for (const ids of [[],["missing"],["a","a"]]) {
    grant.candidateIds=ids;
    await assert.rejects(prepare("op",file),/provenance/);
  }
  for (const edit of [d=>d.nodes[0].type="future",d=>d.nodes[2].meta.password="synthetic",
    d=>d.deletionMarkers.push({id:"a",deletedAt:at})]) {
    const f=await fixture(edit);
    await assert.rejects(f.prepare("op",f.file),/provenance/);
  }
});
