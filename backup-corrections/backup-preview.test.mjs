import test from "node:test";
import assert from "node:assert/strict";

import {
  createBackup,
  emptyPending,
} from "./backup-format.mjs";
import {
  nextDeletionMarker,
  nextRestorationMarker,
} from "../js/sync-core.js";
import { createSettlement } from "../js/sync-settlement.js";
import { captureTrustedDestination } from "./destination-capture.mjs";
import {
  approveRestorePreview,
  createRestorePreview,
} from "./restore-preview.mjs";

const t = (day) => new Date(Date.UTC(2026, 5, day, 12, 0, 0)).toISOString();

function stampedNode(id, r = 2, title = `Title ${id}`, extraMeta = {}) {
  return {
    id,
    type: "movie",
    title,
    content: "",
    createdAt: t(1),
    updatedAt: t(r),
    tags: [],
    links: [],
    meta: { status: "Watched", ...extraMeta },
    rev: r,
    fm: {
      title: t(r),
      type: t(1),
      content: t(1),
      tags: t(1),
      links: t(1),
      createdAt: t(1),
      "meta.status": t(1),
    },
    fr: {
      title: r,
      type: 1,
      content: 1,
      tags: 1,
      links: 1,
      createdAt: 1,
      "meta.status": 1,
    },
  };
}

function makeCleanCaptureInput(overrides = {}) {
  return {
    captureId: "cap-1",
    capturedAt: t(10),
    accountScope: "uid-owner-1",
    ownership: {
      hasLocalOwner: (uid) => uid === "uid-owner-1",
      grantRaw: '{"version":1,"state":"owned","uid":"uid-owner-1"}',
    },
    coordination: {
      storageGeneration: 4,
      writerLeaseCurrent: true,
    },
    settlement: {
      suspensions: () => [],
      unresolvedFlights: 0,
      settled: true,
    },
    localStore: {
      nodes: [],
      deletionMarkers: [],
      pendingUpsertIds: [],
      revSeq: 10,
    },
    remoteCloud: {
      accountScope: "uid-owner-1",
      authoritativeNodes: true,
      authoritativeMarkers: true,
      markerCoverage: "complete",
      nodes: [],
      deletionMarkers: [],
      revisionHighWater: 10,
    },
    ...overrides,
  };
}

function liveFromCapture(cap, overrides = {}) {
  return {
    accountScope: cap.accountScope,
    ownershipGrantRaw: cap.ownershipGrantRaw,
    ownsAccount: (uid) => uid === cap.accountScope,
    storageGeneration: cap.storageGeneration,
    writerLeaseCurrent: cap.writerLeaseCurrent,
    settled: cap.settled,
    suspended: cap.settlementDetails.suspended,
    suspensions: cap.settlementDetails.suspensions,
    unresolvedFlights: cap.settlementDetails.unresolvedFlights,
    syncState: cap.syncState,
    destinationCapture: cap,
    ...overrides,
  };
}

test("validates backup version, schema and SHA-256 integrity and blocks legacy unverified backups", async () => {
  const backupData = {
    nodes: [stampedNode("n_add", 3)],
    deletionMarkers: [],
    pending: { ...emptyPending(), pendingUpsertIds: [] },
    revisionHighWater: 10,
  };
  const backup = await createBackup({
    backupId: "bk-integrity",
    exportedAt: t(9),
    accountScope: "uid-owner-1",
    scope: "account",
    markerCoverage: "complete",
    syncState: "settled",
    data: backupData,
  });

  const cap = await captureTrustedDestination(makeCleanCaptureInput());
  const preview = await createRestorePreview(JSON.stringify(backup), cap);
  assert.equal(preview.trustedApprovalEligible, false);
  assert.deepEqual(preview.publicationCandidates.map((c) => c.id), ["n_add"]);

  // Tampered SHA-256 payload must reject fail-closed
  const tampered = JSON.parse(JSON.stringify(backup));
  tampered.data.nodes[0].title = "Tampered";
  await assert.rejects(() => createRestorePreview(tampered, cap), /SHA-256 digest/);

  // Legacy v1 backup decodes with verified=false and cannot qualify publication candidates
  const legacyV1 = { app: "second-brain", version: 1, nodes: [stampedNode("n_add", 3)], settings: { geminiKey: "AIzaSecret123456789012345" } };
  const legacyPreview = await createRestorePreview(legacyV1, cap);
  assert.equal(legacyPreview.source.verified, false);
  assert.equal(legacyPreview.trustedApprovalEligible, false);
  assert.equal(legacyPreview.publicationCandidates.length, 0);
  assert.ok(legacyPreview.globalBlockers.includes("unverified-source-backup"));
  assert.ok(legacyPreview.source.warnings.includes("settings-excluded"));

  const legacyApproval = await approveRestorePreview(legacyPreview, liveFromCapture(cap));
  assert.equal(legacyApproval.approved, false);
  assert.ok(legacyApproval.blockerReasons.includes("unverified-source-backup"));
});

test("binds capture & preview to verified account ownership and rejects account mismatch", async () => {
  await assert.rejects(
    () => captureTrustedDestination(makeCleanCaptureInput({ ownership: { hasLocalOwner: () => false } })),
    /Account ownership not verified/,
  );
  await assert.rejects(
    () => captureTrustedDestination(makeCleanCaptureInput({ coordination: { storageGeneration: -1 } })),
    /Uncertain storage generation/,
  );

  const foreignBackup = await createBackup({
    backupId: "bk-other",
    exportedAt: t(9),
    accountScope: "uid-other-device",
    scope: "account",
    markerCoverage: "complete",
    syncState: "settled",
    data: {
      nodes: [stampedNode("n_foreign", 2)],
      deletionMarkers: [],
      pending: { ...emptyPending(), pendingUpsertIds: [] },
      revisionHighWater: 5,
    },
  });
  const cap = await captureTrustedDestination(makeCleanCaptureInput());
  const preview = await createRestorePreview(foreignBackup, cap);
  assert.equal(preview.trustedApprovalEligible, false);
  assert.equal(preview.publicationCandidates.length, 0);
  assert.ok(preview.globalBlockers.includes("account-mismatch"));

  const approval = await approveRestorePreview(preview, liveFromCapture(cap));
  assert.equal(approval.approved, false);
  assert.ok(approval.blockerReasons.includes("account-mismatch"));
});

test("classifies verified additions, conflicts/uncertain lineage, unsupported records and deletion restrictions strictly", async () => {
  const existingConflictDest = stampedNode("n_conflict", 2, "Dest Title");
  const existingConflictSrc = stampedNode("n_conflict", 2, "Source Title");
  // Even at identical rev=2 and equal timestamp, values differ -> field conflict
  existingConflictSrc.fm.title = existingConflictDest.fm.title;

  const mergeableDest = stampedNode("n_merge", 2, "Old Dest");
  const mergeableSrc = stampedNode("n_merge", 5, "New Source"); // higher rev + newer stamp

  const identicalNode = stampedNode("n_same", 2, "Same");
  const deletedOnDestMarker = nextDeletionMarker("n_dest_del", null, t(4), "op-dest-1");
  const restoredMarkerOnDest = nextRestorationMarker("n_missing_restored", nextDeletionMarker("n_missing_restored", null, t(2), "op-r1"), t(3));
  const forkedDestMarker = nextDeletionMarker("n_fork", null, t(4), "op-fork-dest");
  const forkedSrcMarker = nextDeletionMarker("n_fork", null, t(5), "op-fork-src");

  const destNodes = [existingConflictDest, mergeableDest, identicalNode];
  const destMarkers = [deletedOnDestMarker, restoredMarkerOnDest, forkedDestMarker];

  const srcNodes = [
    stampedNode("n_verified_add", 4, "Missing Valid Addition"),
    existingConflictSrc,
    mergeableSrc,
    identicalNode,
    stampedNode("n_dest_del", 3, "Deleted On Dest"),
    stampedNode("n_missing_restored", 4, "Was Restored On Dest Then Missing"),
    stampedNode("n_fork", 5, "Forked History"),
    { ...stampedNode("n_unsupported_type", 2, "Future"), type: "cinema_rating", meta: { schemaVersion: 1 } },
    stampedNode("n_future_schema", 2, "Future Schema", { schemaVersion: 99 }),
  ];

  // Test clean classification first with ONLY supported source records vs isolated unsupported case
  const cap = await captureTrustedDestination(
    makeCleanCaptureInput({
      localStore: { nodes: destNodes, deletionMarkers: destMarkers, pendingUpsertIds: [], revSeq: 10 },
      remoteCloud: {
        accountScope: "uid-owner-1",
        authoritativeNodes: true,
        authoritativeMarkers: true,
        markerCoverage: "complete",
        nodes: destNodes,
        deletionMarkers: destMarkers,
        revisionHighWater: 10,
      },
    }),
  );

  // 1) With supported-only backup containing verified add + conflicts + merge + deletion restrictions:
  const cleanSrcNodes = srcNodes.slice(0, 7);
  const backupClean = await createBackup({
    backupId: "bk-classify",
    exportedAt: t(9),
    accountScope: "uid-owner-1",
    scope: "account",
    markerCoverage: "complete",
    syncState: "settled",
    data: {
      nodes: cleanSrcNodes,
      deletionMarkers: [restoredMarkerOnDest, forkedSrcMarker],
      pending: { ...emptyPending(), pendingUpsertIds: [] },
      revisionHighWater: 10,
    },
  });

  // Pass comparableIds: ["n_merge"] explicitly to verify Stage 8J.4 STILL keeps merges review-only!
  const preview = await createRestorePreview(backupClean, cap, { comparableIds: ["n_merge"] });

  assert.deepEqual(preview.publicationCandidates.map((x) => x.id), ["n_verified_add"]);
  assert.ok(preview.reviewOnly.some((x) => x.id === "n_conflict" && x.category === "conflict-or-uncertain-lineage"));
  assert.ok(preview.reviewOnly.some((x) => x.id === "n_merge" && x.reason === "merge-requires-review"));
  assert.ok(preview.deletionRestrictions.some((x) => x.id === "n_dest_del" && x.reason === "destination-deleted"));
  assert.ok(preview.deletionRestrictions.some((x) => x.id === "n_missing_restored" && x.reason === "missing-restored-record"));
  assert.ok(preview.deletionRestrictions.some((x) => x.id === "n_fork" && x.reason === "history-fork"));
  assert.deepEqual(preview.unchanged.map((x) => x.id), ["n_same"]);

  // Immutability & no publication on Stage 8J.4 approval token
  assert.equal(Object.isFrozen(cap), true);
  assert.equal(Object.isFrozen(preview), true);
  const approval = await approveRestorePreview(preview, liveFromCapture(cap));
  assert.equal(approval.approved, false);
  assert.equal(approval.publicationAllowedHere, false);
  assert.ok(approval.reasons.includes("unverified-source"));
  assert.ok(preview.reviewOnly.some(row => row.id === "n_merge"));
  assert.ok(preview.reviewOnly.some(row => row.id === "n_conflict"));
  assert.ok(preview.reviewOnly.some(row => row.id === "n_dest_del"));

  // Determinism: repeating capture + preview produces byte-identical digests
  const cap2 = await captureTrustedDestination(
    makeCleanCaptureInput({
      captureId: "cap-different-id",
      capturedAt: t(11),
      localStore: { nodes: destNodes, deletionMarkers: destMarkers, pendingUpsertIds: [], revSeq: 10 },
      remoteCloud: {
        accountScope: "uid-owner-1",
        authoritativeNodes: true,
        authoritativeMarkers: true,
        markerCoverage: "complete",
        nodes: destNodes,
        deletionMarkers: destMarkers,
        revisionHighWater: 10,
      },
    }),
  );
  const preview2 = await createRestorePreview(backupClean, cap2, { comparableIds: ["n_merge"] });
  assert.equal(cap2.destinationDigest, cap.destinationDigest);
  assert.equal(preview2.plannerBaselineDigest, preview.plannerBaselineDigest);
  assert.equal(preview2.previewDigest, preview.previewDigest);

  // 2) Unsupported source type / future schemaVersion surfaced explicitly and blocks trusted approval
  const unsupportedBackup = await createBackup({
    backupId: "bk-unsup",
    exportedAt: t(9),
    accountScope: "uid-owner-1",
    scope: "account",
    markerCoverage: "complete",
    syncState: "settled",
    data: {
      nodes: [srcNodes[0], srcNodes[7], srcNodes[8]],
      deletionMarkers: [],
      pending: { ...emptyPending(), pendingUpsertIds: [] },
      revisionHighWater: 10,
    },
  });
  const unsupPreview = await createRestorePreview(unsupportedBackup, cap);
  assert.equal(unsupPreview.publicationCandidates.length, 0);
  assert.equal(unsupPreview.unsupportedRecords.length, 2);
  assert.ok(unsupPreview.globalBlockers.includes("unsupported-records-present"));
  const unsupApproval = await approveRestorePreview(unsupPreview, liveFromCapture(cap));
  assert.equal(unsupApproval.approved, false);
  assert.ok(unsupApproval.blockerReasons.includes("unsupported-records-present"));
});

test("refuses trusted approval when unresolved operations, Stage 8J.3 suspensions, or incomplete coverage exist", async () => {
  const backup = await createBackup({
    backupId: "bk-add",
    exportedAt: t(9),
    accountScope: "uid-owner-1",
    scope: "account",
    markerCoverage: "complete",
    syncState: "settled",
    data: {
      nodes: [stampedNode("n_add", 2)],
      deletionMarkers: [],
      pending: { ...emptyPending(), pendingUpsertIds: [] },
      revisionHighWater: 5,
    },
  });

  // Wire real Stage 8J.3 `createSettlement` to confirm real suspension state blocks capture/approval
  const storeMem = new Map();
  const settlement = createSettlement({
    storage: {
      get length() { return storeMem.size; },
      key: (i) => [...storeMem.keys()][i] ?? null,
      getItem: (k) => storeMem.get(k) ?? null,
    },
    write: (k, v) => storeMem.set(k, v),
    remove: (k) => storeMem.delete(k),
    owns: (uid) => uid === "uid-owner-1",
    locks: {},
    fingerprint: async () => "fp",
    uuid: () => "u-1",
  });
  settlement.pause("uid-owner-1", "requested");

  const scenarios = [
    ["suspended settlement", { settlement: { suspensions: settlement.suspensions, unresolvedFlights: 0, settled: true } }, "synchronization-suspended"],
    ["unknown pending upserts", { localStore: { nodes: [], deletionMarkers: [], pendingUpsertIds: null, revSeq: 0 } }, "unknown-pending-upserts"],
    ["incomplete authoritative markers", { remoteCloud: { accountScope: "uid-owner-1", authoritativeNodes: true, authoritativeMarkers: false, nodes: [], deletionMarkers: [] } }, "incomplete-authoritative-coverage"],
    ["dirty drafts / pending deletes", { localStore: { nodes: [], deletionMarkers: [], pendingUpsertIds: [], deletedIds: ["x"], revSeq: 1 } }, "pending-local-operations"],
    ["quarantined updateRequired", { localStore: { nodes: [], deletionMarkers: [], pendingUpsertIds: [], quarantined: [{ id: "q1", reason: "unknown-type" }], updateRequired: true, revSeq: 1 } }, "unsupported-destination-records"],
  ];

  for (const [label, override, expectedBlocker] of scenarios) {
    const cap = await captureTrustedDestination(makeCleanCaptureInput(override));
    const preview = await createRestorePreview(backup, cap);
    assert.equal(preview.publicationCandidates.length, 0, `${label}: must not emit publication candidates`);
    assert.ok(preview.globalBlockers.includes(expectedBlocker), `${label}: expected blocker ${expectedBlocker}`);
    const approval = await approveRestorePreview(preview, liveFromCapture(cap));
    assert.equal(approval.approved, false, `${label}: must refuse approval`);
  }
});

test("rejects stale previews on account, ownership grant, generation, destination data, or sync state changes", async () => {
  const backup = await createBackup({
    backupId: "bk-stale",
    exportedAt: t(9),
    accountScope: "uid-owner-1",
    scope: "account",
    markerCoverage: "complete",
    syncState: "settled",
    data: {
      nodes: [stampedNode("n_add", 2)],
      deletionMarkers: [],
      pending: { ...emptyPending(), pendingUpsertIds: [] },
      revisionHighWater: 5,
    },
  });
  const cap = await captureTrustedDestination(makeCleanCaptureInput());
  const preview = await createRestorePreview(backup, cap);

  const mutatedCap = await captureTrustedDestination(
    makeCleanCaptureInput({
      localStore: { nodes: [stampedNode("n_extra", 3)], deletionMarkers: [], pendingUpsertIds: [], revSeq: 10 },
      remoteCloud: {
        accountScope: "uid-owner-1",
        authoritativeNodes: true,
        authoritativeMarkers: true,
        markerCoverage: "complete",
        nodes: [stampedNode("n_extra", 3)],
        deletionMarkers: [],
        revisionHighWater: 10,
      },
    }),
  );

  const staleChecks = [
    ["account changed", liveFromCapture(cap, { accountScope: "uid-other" }), "stale-account-ownership"],
    ["grant changed", liveFromCapture(cap, { ownershipGrantRaw: '{"version":1,"state":"owned","uid":"uid-owner-1","gen":2}' }), "stale-ownership-grant"],
    ["generation advanced", liveFromCapture(cap, { storageGeneration: 5 }), "stale-storage-generation"],
    ["writer lease lost", liveFromCapture(cap, { writerLeaseCurrent: false }), "stale-writer-lease"],
    ["sync became suspended", liveFromCapture(cap, { suspended: true }), "stale-synchronization-state"],
    ["destination mutated", liveFromCapture(cap, { destinationCapture: mutatedCap }), "stale-destination-data"],
  ];

  for (const [label, liveCtx, expectedReason] of staleChecks) {
    const res = await approveRestorePreview(preview, liveCtx);
    assert.equal(res.approved, false, label);
    assert.equal(res.stale, true, label);
    assert.ok(res.staleReasons.includes(expectedReason), `${label}: expected ${expectedReason}`);
  }
});

test("excludes secrets, credentials and tokens from captures and blocks secret-bearing backups", async () => {
  const backupWithSecret = await createBackup({
    backupId: "bk-sec",
    exportedAt: t(9),
    accountScope: "uid-owner-1",
    scope: "account",
    markerCoverage: "complete",
    syncState: "settled",
    data: {
      nodes: [stampedNode("n_sec", 2, "Note With Leak", { tmdbKey: "tmdb-secret-value", authNote: "AIzaSyFakeKeyValue1234567890123" })],
      deletionMarkers: [],
      pending: { ...emptyPending(), pendingUpsertIds: [] },
      revisionHighWater: 5,
    },
  });

  const capWithDestSettings = await captureTrustedDestination(
    makeCleanCaptureInput({
      localStore: {
        nodes: [],
        deletionMarkers: [],
        pendingUpsertIds: [],
        revSeq: 1,
        settings: { geminiKey: "AIzaSyFakeGeminiKey1234567890123", youtubeKey: "yt-secret" },
      },
    }),
  );
  // Capture must never persist settings into normalized capture data
  assert.equal("settings" in capWithDestSettings.data, false);
  assert.ok(capWithDestSettings.captureBlockers.includes("destination-secrets-detected"));

  const cleanCap = await captureTrustedDestination(makeCleanCaptureInput());
  const preview = await createRestorePreview(backupWithSecret, cleanCap);
  assert.equal(preview.publicationCandidates.length, 0);
  assert.ok(preview.globalBlockers.includes("secrets-detected"));
  const serialized = JSON.stringify(preview.conflicts);
  assert.equal(serialized.includes("tmdb-secret-value"), false);
  assert.equal(serialized.includes("AIzaSyFakeKeyValue"), false);
  const approval = await approveRestorePreview(preview, liveFromCapture(cleanCap));
  assert.equal(approval.approved, false);
  assert.ok(approval.blockerReasons.includes("secrets-detected"));
});
