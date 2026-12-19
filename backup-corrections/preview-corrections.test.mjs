import test from "node:test";
import assert from "node:assert/strict";
import {watchCompatibility, recordIssue} from "../js/version-check.js";
import {classifyProposedRecord, captureTrustedDestination} from "./destination-capture.mjs";
import {createBackup, emptyPending} from "./backup-format.mjs";
import {createRestorePreview, previewDisplay, safePreviewError, safePreviewReasons} from "./restore-preview.mjs";

const at = "2026-01-01T00:00:00Z";
const node = {id:"ordinary",type:"movie",title:"Private title",content:"Private body",
  createdAt:at,updatedAt:at,tags:[],links:[],meta:{},rev:1};

test("P01 resume requires a live, unrevoked policy and an open coordinator", () => {
  let next, starts=0, pauses=0;
  const watch = watchCompatibility({listen:cb => { next=cb; return ()=>{}; },
    start:()=>starts++, pause:()=>pauses++, report:()=>{}});
  const policy = (data, metadata={fromCache:false,hasPendingWrites:false}) =>
    next({exists:()=>true,data:()=>data,metadata});
  assert.equal(watch.resume(),false);
  policy({});
  assert.equal(starts,1);
  assert.equal(watch.resume(),true);
  assert.equal(starts,2);
  policy({minClientVersion:9999});
  assert.equal(pauses,1);
  assert.equal(watch.resume(),false);
  policy({}, {fromCache:true,hasPendingWrites:false});
  assert.equal(watch.resume(),false);
  policy({});
  watch();
  assert.equal(watch.resume(),false);
  assert.equal(starts,3);
});

test("P02 the proposed complete record uses strict application compatibility", () => {
  assert.equal(classifyProposedRecord(node).supported,true);
  for (const change of [{schemaVersion:2},{meta:{schemaVersion:2}},
    {schemaVersion:"1"},{meta:{schemaVersion:"1"}},{content:undefined},{tags:null},{deleted:true},{rev:0}]) {
    assert.equal(classifyProposedRecord({...node,...change}).supported,false);
  }
  assert.equal(recordIssue({...node,schemaVersion:2},["movie"],{firestore:true}),"unsupported-schema-version");
  assert.equal(recordIssue({...node,meta:{schemaVersion:2}},["movie"],{firestore:true}),"unsupported-schema-version");
  assert.equal(classifyProposedRecord({...node,rev:1,createdAt:undefined}).supported,false);
});

test("P03 restricted IDs, values, field names and errors never reach display", async () => {
  const secret = "AIzaSySyntheticSensitive1234567890";
  const destination = await captureTrustedDestination({captureId:"test",capturedAt:at,accountScope:"uid",
    ownership:{hasLocalOwner:()=>true},coordination:{generation:()=>0,writerCurrent:()=>true},
    settlement:{suspensions:[],settled:true,unresolvedFlights:0},
    localStore:{nodes:[],deletionMarkers:[],pending:{...emptyPending(),pendingUpsertIds:[]}},
    remoteCloud:{accountScope:"uid",authoritativeNodes:true,authoritativeMarkers:true,
      markerCoverage:"complete",nodes:[],deletionMarkers:[]}});
  const backup = await createBackup({backupId:"test",exportedAt:at,accountScope:"uid",scope:"account",
    markerCoverage:"complete",syncState:"settled",data:{nodes:[
      {...node,id:secret,title:"Secret title",meta:{[secret]:{apiKey:secret}}},node],
      deletionMarkers:[],pending:{...emptyPending(),pendingUpsertIds:[]},revisionHighWater:1}});
  const artifact = await createRestorePreview(backup,destination);
  const display = JSON.stringify(previewDisplay(artifact));
  for (const value of [secret,"Secret title","Private title","Private body","ordinary","apiKey"]) {
    assert.equal(display.includes(value),false);
    if (value !== "ordinary") assert.equal(JSON.stringify(artifact).includes(value),false);
  }
  assert.equal(artifact.publicationCandidates.length,0);
  assert.equal(safePreviewError(Error(secret)),"Backup preview could not be completed safely.");
  assert.deepEqual(safePreviewReasons([secret]),["review-required"]);
  // The original validated input remains intact.
  assert.equal(backup.data.nodes[0].meta[secret].apiKey,secret);
});
