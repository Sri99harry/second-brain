import test from "node:test";
import assert from "node:assert/strict";

import { canonicalJSON, decodeBackup, emptyPending } from
  "./backup-format.mjs";
import { captureTrustedDestination } from
  "./destination-capture.mjs";
import { approveRestorePreview, createRestorePreview } from
  "./restore-preview.mjs";
import {
  nextDeletionMarker,
  nextRestorationMarker,
} from "../js/sync-core.js";
import { createSettlement } from "../js/sync-settlement.js";
import {
  PROVENANCE_NOTE,
  createApplicationExportAdapter,
  exportVersion2Backup,
} from "./backup-export.mjs";

const SUPPORTED = ["thought", "note", "movie", "book"];
const t = (day) => new Date(Date.UTC(2026, 5, day, 12, 0, 0)).toISOString();

function stampedNode(id = "n1", rev = 2, title = "Movie " + id, extraMeta = {}) {
  return {
    id,
    type: "movie",
    title,
    content: "",
    createdAt: t(1),
    updatedAt: t(rev),
    tags: [],
    links: [],
    meta: { status: "Watched", ...extraMeta },
    rev,
    fm: {
      title: t(rev),
      type: t(1),
      content: t(1),
      tags: t(1),
      links: t(1),
      createdAt: t(1),
      "meta.status": t(1),
    },
    fr: {
      title: rev,
      type: 1,
      content: 1,
      tags: 1,
      links: 1,
      createdAt: 1,
      "meta.status": 1,
    },
  };
}

function makeHarness({
  uid = "uid-owner-1",
  generation = 4,
  writerCurrent = true,
  hasOwner = true,
  grantRaw,
  suspensions = [],
  unresolvedFlights = 0,
  settled = true,
  nodes = [stampedNode()],
  deletionMarkers = [],
  pending = { ...emptyPending(), pendingUpsertIds: [] },
  revisionHighWater = 10,
  authoritativeEvidence = {
    accountScope: "uid-owner-1",
    authoritativeNodes: true,
    authoritativeMarkers: true,
    unprunedMarkers: true,
    localMatchesRemote: true,
  },
  captureHook = null,
} = {}) {
  let gen = generation;
  let leaseCurrent = writerCurrent;
  let ownerOk = hasOwner;
  let ownerRaw = grantRaw ?? JSON.stringify({ version: 1, state: "owned", uid });
  let susp = [...suspensions];
  let flights = unresolvedFlights;
  let settledState = settled;
  let callCount = 0;

  return {
    setGeneration: (next) => { gen = next; },
    setLeaseCurrent: (next) => { leaseCurrent = next; },
    setOwnerOk: (next) => { ownerOk = next; },
    setOwnerRaw: (next) => { ownerRaw = next; },
    setSuspensions: (next) => { susp = next; },
    input: {
      backupId: "bk-8j5a",
      now: () => t(9),
      uid,
      ownership: {
        hasLocalOwner: (u) => ownerOk && u === uid,
        captureLocalOwner: (u) => () => ownerOk && u === uid,
        readOwnerRaw: () => ownerRaw,
      },
      coordination: {
        generation: () => gen,
        writerLease: {
          generation,
          current: () => leaseCurrent && gen === generation,
        },
      },
      settlement: {
        suspensions: () => susp,
        unresolvedFlights: () => flights,
        settled: () => settledState,
      },
      captureLocalState: async () => {
        callCount += 1;
        if (captureHook) await captureHook(callCount);
        return {
          storageGeneration: gen,
          localStore: { nodes, deletionMarkers, pending, revisionHighWater },
          authoritativeEvidence,
        };
      },
      supportedTypes: SUPPORTED,
    },
  };
}

test("rejects bare boolean flags and unverified ownership; distinguishes synthetic vs application authority", async () => {
  const h = makeHarness();

  // Bare booleans without contract predicates/methods must fail closed
  await assert.rejects(
    () => exportVersion2Backup({
      ...h.input,
      coordination: { writerLeaseCurrent: true },
    }),
    /Storage generation contract|Coordinated writer lease contract/,
  );
  await assert.rejects(
    () => exportVersion2Backup({
      ...h.input,
      ownership: { hasLocalOwner: () => true },
    }),
    /captureLocalOwner|readOwnerRaw/,
  );

  // Synthetic harness explicitly flags syntheticEvidence=true & applicationAuthorityVerified=false
  const syn = await exportVersion2Backup(h.input);
  assert.equal(syn.provenance.authorityMode, "synthetic-test");
  assert.equal(syn.provenance.syntheticEvidence, true);
  assert.equal(syn.provenance.applicationAuthorityVerified, false);
  assert.equal(syn.provenance.verdict, "unverified-source");
  assert.equal(syn.provenance.authenticityVerified, false);
  assert.equal(syn.provenance.integrityVerified, true);
  assert.equal(syn.provenance.note, PROVENANCE_NOTE);
  assert.equal("provenance" in syn.backup, false);

  // Real runtime adapter using Stage 8J.1/8J.2/8J.3 interfaces reports application-runtime
  const storeMem = new Map([["sb:v1:local-owner-v1", JSON.stringify({ version: 1, state: "owned", uid: "uid-owner-1" })]]);
  const storageStub = {
    get length() { return storeMem.size; },
    key: (i) => [...storeMem.keys()][i] ?? null,
    getItem: (k) => storeMem.get(k) ?? null,
  };
  const realSettlement = createSettlement({
    storage: storageStub,
    write: (k, v) => storeMem.set(k, v),
    remove: (k) => storeMem.delete(k),
    owns: (u) => u === "uid-owner-1",
    locks: {},
    fingerprint: async () => "fp",
    uuid: () => "id-1",
  });
  const appAdapter = createApplicationExportAdapter({
    uid: "uid-owner-1",
    store: {
      hasLocalOwner: (u) => u === "uid-owner-1",
      captureLocalOwner: (u) => () => u === "uid-owner-1",
    },
    coordination: { generation: () => 4 },
    writerLease: { generation: 4, current: () => true },
    settlement: realSettlement,
    storage: storageStub,
    hasWebLocks: true,
  });
  const appRes = await exportVersion2Backup({
    ...h.input,
    ...appAdapter,
  });
  assert.equal(appRes.provenance.authorityMode, "application-runtime");
  assert.equal(appRes.provenance.applicationAuthorityVerified, true);
  assert.equal(appRes.provenance.syntheticEvidence, false);
  assert.equal(appRes.provenance.verdict, "unverified-source", "even runtime exports remain unverified-source across devices");
});

test("aborts when authority is lost or storage generation advances across async snapshot capture", async () => {
  // 1. Writer lease expires between first and second async capture
  const hLease = makeHarness({
    captureHook: async (n) => {
      if (n === 1) hLease.setLeaseCurrent(false);
    },
  });
  await assert.rejects(() => exportVersion2Backup(hLease.input), /writer lease expired|fenced/);

  // 2. Storage generation changes across async snapshot capture
  const hGen = makeHarness({
    captureHook: async (n) => {
      if (n === 2) hGen.setGeneration(5);
    },
  });
  await assert.rejects(() => exportVersion2Backup(hGen.input), /generation|fenced/);

  // 3. Ownership grant revoked between first and second capture
  const hOwner = makeHarness({
    captureHook: async (n) => {
      if (n === 1) hOwner.setOwnerOk(false);
    },
  });
  await assert.rejects(() => exportVersion2Backup(hOwner.input), /ownership lost|revoked/);

  // 4. Snapshot content mutated between double captures
  let title = "Initial";
  const hMutate = makeHarness();
  hMutate.input.captureLocalState = async () => {
    const cur = title;
    title = "Changed";
    return {
      storageGeneration: 4,
      localStore: {
        nodes: [stampedNode("n1", 2, cur)],
        deletionMarkers: [],
        pending: { ...emptyPending(), pendingUpsertIds: [] },
        revisionHighWater: 10,
      },
      authoritativeEvidence: {
        accountScope: "uid-owner-1",
        authoritativeNodes: true,
        authoritativeMarkers: true,
        unprunedMarkers: true,
    localMatchesRemote: true,
      },
    };
  };
  await assert.rejects(() => exportVersion2Backup(hMutate.input), /Local snapshot changed/);
});

test("empty pending work alone never fabricates complete coverage or account scope", async () => {
  // Offline/local-only empty store with no authoritative cloud evidence -> explicitly unknown coverage + device scope
  const offlineHarness = makeHarness({
    authoritativeEvidence: null,
  });
  const res = await exportVersion2Backup(offlineHarness.input);
  assert.equal(res.backup.manifest.markerCoverage, "unknown");
  assert.equal(res.backup.manifest.syncState, "unknown");
  assert.equal(res.backup.manifest.scope, "device");
  assert.equal(res.backup.manifest.accountScope, null);
  assert.equal(res.provenance.authoritativeCoverageVerified, false);

  // Explicit claim of markerCoverage="complete" without authoritative evidence must FAIL closed
  await assert.rejects(
    () => exportVersion2Backup({ ...offlineHarness.input, markerCoverage: "complete" }),
    /Authoritative node, marker, and settlement evidence required/,
  );

  // Partial authoritative evidence (nodes authoritative, markers NOT authoritative) -> partial, device scope
  const partialHarness = makeHarness({
    authoritativeEvidence: {
      accountScope: "uid-owner-1",
      authoritativeNodes: true,
      authoritativeMarkers: false,
      unprunedMarkers: true,
    localMatchesRemote: true,
    },
  });
  const partialRes = await exportVersion2Backup(partialHarness.input);
  assert.equal(partialRes.backup.manifest.markerCoverage, "partial");
  assert.equal(partialRes.backup.manifest.scope, "device");
  assert.equal(partialRes.provenance.authoritativeCoverageVerified, false);
});

test("handles pending operations, suspensions, unsupported records, secrets and tampering strictly", async () => {
  // Unknown pending writes -> refused
  const unknownPending = makeHarness({ pending: { ...emptyPending(), pendingUpsertIds: null } });
  await assert.rejects(() => exportVersion2Backup(unknownPending.input), /incomplete pending write state/);

  // Known pending delete + suspension -> pending syncState, partial coverage, downgraded device scope
  const pendingHarness = makeHarness({
    pending: { ...emptyPending(), pendingUpsertIds: [], deletedIds: ["n_del"] },
    suspensions: ["susp-1"],
  });
  const pendingRes = await exportVersion2Backup(pendingHarness.input);
  assert.equal(pendingRes.backup.manifest.syncState, "pending");
  assert.equal(pendingRes.backup.manifest.markerCoverage, "partial");
  assert.equal(pendingRes.backup.manifest.scope, "device");
  assert.equal(pendingRes.provenance.coverageEvidence.settlementClean, false);

  // Unsupported record type or future schemaVersion -> refused
  const unsupportedType = makeHarness({ nodes: [{ ...stampedNode("c1"), type: "cinema_rating" }] });
  await assert.rejects(() => exportVersion2Backup(unsupportedType.input), /unsupported records present/);

  // Secret / API key inside node metadata -> refused
  const secretHarness = makeHarness({
    nodes: [stampedNode("n_sec", 2, "Leak", { apiKey: "AIzaSyFakeTestSecret1234567890" })],
  });
  await assert.rejects(() => exportVersion2Backup(secretHarness.input), /credentials detected/);

  // Tampered exported JSON fails SHA-256 verification on decode
  const valid = await exportVersion2Backup(makeHarness().input);
  const tampered = JSON.parse(JSON.stringify(valid.backup));
  tampered.data.nodes[0].title = "Tampered Title";
  await assert.rejects(() => decodeBackup(JSON.stringify(tampered)), /SHA-256 digest/);
});

test("version-2 export-to-preview round trip works cleanly through accepted 8J.4 capture and preview", async () => {
  const m1 = nextRestorationMarker("n_old_restored", nextDeletionMarker("n_old_restored", null, t(2), "op-1"), t(3));
  const exportHarness = makeHarness({
    nodes: [
      stampedNode("n_new_add", 4, "Missing Film"),
      stampedNode("n_old_restored", 4, "Restored Missing Film"),
    ],
    deletionMarkers: [m1],
    revisionHighWater: 10,
  });

  const { backup, provenance } = await exportVersion2Backup(exportHarness.input);
  assert.equal(backup.version, 2);
  assert.equal(backup.manifest.scope, "account");
  assert.equal(backup.manifest.accountScope, "uid-owner-1");
  assert.equal(backup.manifest.markerCoverage, "complete");
  assert.equal(backup.manifest.syncState, "settled");
  assert.equal(provenance.verdict, "unverified-source");

  const serialized = canonicalJSON(backup);
  const decoded = await decodeBackup(serialized);
  assert.equal(decoded.verified, true, "SHA-256 integrity passes");

  // Destination has no n_new_add yet, same account ownership, same marker m1, empty pending work
  const destCapture = await captureTrustedDestination({
    captureId: "cap-roundtrip",
    capturedAt: t(10),
    accountScope: "uid-owner-1",
    ownership: { hasLocalOwner: (u) => u === "uid-owner-1", grantRaw: JSON.stringify({ version: 1, state: "owned", uid: "uid-owner-1" }) },
    coordination: { generation: () => 5, writerCurrent: () => true },
    settlement: { suspensions: () => [], unresolvedFlights: 0, settled: true },
    localStore: { nodes: [], deletionMarkers: [m1], pendingUpsertIds: [], revSeq: 10 },
    remoteCloud: {
      accountScope: "uid-owner-1",
      authoritativeNodes: true,
      authoritativeMarkers: true,
      markerCoverage: "complete",
      nodes: [],
      deletionMarkers: [m1],
      revisionHighWater: 10,
    },
  });

  const preview = await createRestorePreview(serialized, destCapture);
  assert.equal(preview.trustedApprovalEligible, false);
  assert.deepEqual(preview.globalBlockers, []);
  assert.deepEqual(preview.publicationCandidates.map((c) => c.id), ["n_new_add"]);
  assert.deepEqual(preview.deletionRestrictions.map((r) => r.id), ["n_old_restored"]);

  const approval = await approveRestorePreview(preview, {
    accountScope: "uid-owner-1",
    ownershipGrantRaw: destCapture.ownershipGrantRaw,
    ownsAccount: (u) => u === "uid-owner-1",
    storageGeneration: 5,
    writerLeaseCurrent: true,
    settled: true,
    suspended: false,
    suspensions: [],
    unresolvedFlights: 0,
    syncState: "settled",
    destinationCapture: destCapture,
  });
  assert.equal(approval.approved, false);
  assert.equal(approval.publicationAllowedHere, false);
  assert.ok(approval.reasons.includes("unverified-source"));
});


test("a forged matching-account backup with a recomputed digest never receives trusted approval", async () => {
  const {sha256} = await import("./backup-format.mjs");
  const {backup} = await exportVersion2Backup(makeHarness().input);
  backup.data.nodes[0].title = "Forged synthetic title";
  const {integrity, ...body} = backup;
  backup.integrity.digest = await sha256(body);
  assert.equal((await decodeBackup(canonicalJSON(backup))).verified,true);
  const destination = await captureTrustedDestination({
    captureId:"forged-destination", capturedAt:t(10), accountScope:"uid-owner-1",
    ownership:{hasLocalOwner:u=>u==="uid-owner-1",grantRaw:JSON.stringify({version:1,state:"owned",uid:"uid-owner-1"})},
    coordination:{generation:()=>5,writerCurrent:()=>true},
    settlement:{suspensions:()=>[],unresolvedFlights:0,settled:true},
    localStore:{nodes:[],deletionMarkers:[],pendingUpsertIds:[],revSeq:10},
    remoteCloud:{accountScope:"uid-owner-1",authoritativeNodes:true,authoritativeMarkers:true,
      markerCoverage:"complete",nodes:[],deletionMarkers:[],revisionHighWater:10}
  });
  const preview = await createRestorePreview(canonicalJSON(backup),destination);
  assert.equal(preview.source.authenticity,"unverified-source");
  assert.equal(preview.trustedApprovalEligible,false);
  assert.equal(preview.publicationCandidates.length,1);
  const result = await approveRestorePreview(preview,{
    accountScope:"uid-owner-1", ownershipGrantRaw:destination.ownershipGrantRaw,
    ownsAccount:()=>true,storageGeneration:5,writerLeaseCurrent:true,settled:true,
    suspensions:[],unresolvedFlights:0,syncState:"settled",destinationCapture:destination
  });
  assert.equal(result.approved,false);
  assert.equal(result.publicationAllowedHere,false);
  assert.ok(result.reasons.includes("unverified-source"));
});

test("unmatched or unproven server observations cannot establish settled account coverage", async () => {
  for (const evidence of [
    {accountScope:"uid-owner-1",authoritativeNodes:true,authoritativeMarkers:true,unprunedMarkers:true},
    {accountScope:"uid-owner-1",authoritativeNodes:true,authoritativeMarkers:true,unprunedMarkers:true,localMatchesRemote:false},
    {accountScope:"other",authoritativeNodes:true,authoritativeMarkers:true,unprunedMarkers:true,localMatchesRemote:true}
  ]) {
    const h=makeHarness({authoritativeEvidence:evidence});
    const {backup}=await exportVersion2Backup(h.input);
    assert.equal(backup.manifest.scope,"device");
    assert.notEqual(backup.manifest.markerCoverage,"complete");
    assert.equal(backup.manifest.syncState,"unknown");
    await assert.rejects(()=>exportVersion2Backup({...h.input,markerCoverage:"complete"}),/Authoritative/);
  }
});

test("structured restoration and staged recovery evidence round-trip without execution", async () => {
  const h=makeHarness();
  const original=h.input.captureLocalState;
  const revision={version:1,restoreId:"restore-1",revision:null,opId:"op-1",opState:"pending-op",legacy:false};
  const staged={id:"staged-1",node:stampedNode("staged-1"),input:{title:"Draft"},opId:null};
  h.input.captureLocalState=async () => {
    const value=await original();
    value.localStore.pending.restorations.n1=t(2);
    value.localStore.pending.restorationRevisions.n1=revision;
    value.localStore.recovery={drafts:[],stagedIds:["staged-1"],stagedRecords:[staged],
      failures:[],quarantined:[],updateRequired:false,dispatches:[],suspensionIds:[],activeDispatches:0};
    return value;
  };
  const {backup}=await exportVersion2Backup(h.input);
  const decoded=await decodeBackup(canonicalJSON(backup));
  assert.deepEqual(decoded.data.pending.restorationRevisions.n1,revision);
  assert.deepEqual(decoded.data.recovery.stagedRecords,[staged]);
  assert.equal(decoded.data.recovery.activeDispatches,0);
});
