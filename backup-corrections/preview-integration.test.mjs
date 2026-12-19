import test from "node:test";
import assert from "node:assert/strict";
import {createBackup, emptyPending} from "./backup-format.mjs";
import {captureTrustedDestination} from "./destination-capture.mjs";
import {createRestorePreview, approveRestorePreview} from "./restore-preview.mjs";

const node = {id:"new", type:"movie", title:"Synthetic", content:"", createdAt:"2026-01-01T00:00:00Z",
  updatedAt:"2026-01-01T00:00:00Z", tags:[], links:[], rev:1, meta:{note:"Keep exactly"}};
const capture = suspensions => captureTrustedDestination({
  captureId:"test", capturedAt:new Date().toISOString(), accountScope:"uid",
  ownership:{hasLocalOwner:uid => uid === "uid", grantRaw:"grant"},
  coordination:{generation:() => 2, writerCurrent:() => true},
  settlement:{suspensions, previewSuspensionId:"preview", settled:suspensions.length === 1,
    unresolvedFlights:0},
  localStore:{nodes:[],deletionMarkers:[],pending:{...emptyPending(),pendingUpsertIds:[]}},
  remoteCloud:{accountScope:"uid",authoritativeNodes:true,authoritativeMarkers:true,
    markerCoverage:"complete",nodes:[],deletionMarkers:[]}
});
test("only the matching preview suspension permits a settled capture", async () => {
  assert.equal((await capture(["preview"])).settled,true);
  const blocked = await capture(["preview","other"]);
  assert.equal(blocked.settled,false);
  assert.ok(blocked.captureBlockers.includes("synchronization-suspended"));
});
test("candidate content is preserved and bound to preview integrity", async () => {
  const backup = await createBackup({backupId:"test",exportedAt:new Date().toISOString(),
    accountScope:"uid",scope:"account",markerCoverage:"complete",syncState:"settled",
    data:{nodes:[node],deletionMarkers:[],pending:{...emptyPending(),pendingUpsertIds:[]},
      revisionHighWater:1}});
  const destination = await capture(["preview"]);
  const preview = await createRestorePreview(backup,destination);
  assert.deepEqual(preview.publicationCandidates[0].node,node);
  const altered = JSON.parse(JSON.stringify(preview));
  altered.publicationCandidates[0].node.title = "Altered";
  const result = await approveRestorePreview(altered,{});
  assert.equal(result.approved,false);
  assert.deepEqual(result.reasons,["tampered-preview"]);
});
test("secret-bearing destination records are rejected without redaction", async () => {
  await assert.rejects(captureTrustedDestination({
    captureId:"test",capturedAt:new Date().toISOString(),accountScope:"uid",
    ownership:{hasLocalOwner:() => true},coordination:{generation:() => 0},
    remoteCloud:{nodes:[{...node,meta:{apiKey:"synthetic-secret"}}]}
  }),/restricted information/);
});

import {sameLiveRecord} from "./backup-plan.mjs";
test("live deletion flag representation is the only ignored difference", () => {
  assert.equal(sameLiveRecord(node,{...node,deleted:false}),true);
  assert.equal(sameLiveRecord(node,{...node,deleted:true}),false);
  assert.equal(sameLiveRecord(node,{...node,deleted:null}),false);
  assert.equal(sameLiveRecord(node,{...node,deleted:false,title:"Changed"}),false);
  assert.equal(sameLiveRecord(node,{...node,deleted:false,rev:2}),false);
});
