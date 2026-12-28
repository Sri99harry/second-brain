// Stage 8J.4 — Deterministic Restore Preview, Stale Check & Trusted Approval Gate.
// Preview-only: reuses `backup-format.mjs` (`decodeBackup`, `sha256`, `canonicalJSON`)
// and `backup-plan.mjs` (`planRecovery`). Never performs publication, replacement
// imports, queue mutations, or automatic transaction recovery.

import {
  canonicalJSON,
  decodeBackup,
  sha256,
} from "./backup-format.mjs";
import { planRecovery } from "./backup-plan.mjs";
import {
  classifyRecordCompatibility,
  classifyProposedRecord,
  deepFreeze,
  inspectSecrets,
  redactSecrets,
} from "./destination-capture.mjs";

const DELETION_RESTRICTION_REASONS = new Set([
  "destination-deleted",
  "source-deleted",
  "missing-restored-record",
  "history-fork",
  "history-extension",
  "history-envelope-mismatch",
]);

function isMissingDestinationContext(row, destinationNodesById) {
  return !destinationNodesById.has(row.id);
}

/**
 * Produce a deterministic, immutable restore preview binding verified source
 * backup data to a trusted destination capture.
 * - Permits ONLY verified additions as `publicationCandidates` when zero
 *   unresolved blockers exist.
 * - Keeps all conflicting, ambiguous, merge-candidate, or uncertain-lineage
 *   items strictly review-only.
 */
export async function createRestorePreview(
  backupInput,
  destinationCapture,
  {
    comparableIds = [],
    supportedTypes,
    maxSchemaVersion = 1,
  } = {},
) {
  if (!destinationCapture || destinationCapture.captureVersion !== 1 || !destinationCapture.destinationDigest) {
    throw new Error("Trusted destination capture required");
  }

  // Re-verify capture digest before trusting capture metadata.
  const expectedDestDigest = await sha256({
    accountScope: destinationCapture.accountScope,
    storageGeneration: destinationCapture.storageGeneration,
    authoritative: destinationCapture.authoritative,
    markerCoverage: destinationCapture.markerCoverage,
    syncState: destinationCapture.syncState,
    data: destinationCapture.data,
  });
  if (expectedDestDigest !== destinationCapture.destinationDigest) {
    throw new Error("Destination capture digest mismatch");
  }

  // Scan raw input JSON (even before decodeBackup strips legacy settings) for credential checks,
  // and validate backup version, schema, counts, and SHA-256 via existing M03.1 decoder.
  const rawEnvelope = typeof backupInput === "string" ? JSON.parse(backupInput) : backupInput;
  const rawSecretFindings = inspectSecrets(
    Array.isArray(rawEnvelope) ? rawEnvelope : rawEnvelope?.data ?? rawEnvelope,
    "$.backup",
  );
  const decoded = await decodeBackup(backupInput);
  const decodedSecretFindings = inspectSecrets(decoded.data, "$.decoded.data");
  const allSecretFindings = [
    ...(destinationCapture.secretFindings ?? []),
    ...rawSecretFindings,
    ...decodedSecretFindings,
  ];

  // Call existing M03.2 planner (preserving deterministic ordering & baselineDigest).
  // In Stage 8J.4, comparableIds defaults empty so conflicting/existing records stay review-only.
  const normalizedComparable = [...new Set(comparableIds)].sort();
  const basePlan = await planRecovery(backupInput, {
    data: destinationCapture.data,
    accountScope: destinationCapture.accountScope,
    authoritative: destinationCapture.authoritative && destinationCapture.markerCoverage === "complete",
    comparableIds: normalizedComparable,
  });

  const destNodesById = new Map(destinationCapture.data.nodes.map((n) => [n.id, n]));
  const srcNodesById = new Map(decoded.data.nodes.map((n) => [n.id, n]));
  const srcMarkersById = new Map(decoded.data.deletionMarkers.map((m) => [m.id, m]));
  const destMarkersById = new Map(destinationCapture.data.deletionMarkers.map((m) => [m.id, m]));

  // Detect source unsupported/incompatible records before publishing any additions.
  const sourceUnsupportedMap = new Map();
  for (const node of decoded.data.nodes) {
    const compat = classifyProposedRecord(node, { supportedTypes });
    if (!compat.supported) {
      sourceUnsupportedMap.set(node.id, {
        id: inspectSecrets(node).length ? "restricted-" + (decoded.data.nodes.indexOf(node) + 1) : node.id,
        location: "source",
        reason: compat.reason,
      });
    }
  }

  const secretRecordIds = new Set();
  for (const finding of allSecretFindings) {
    const m = /^(\$\.(?:backup\.data|decoded\.data|destination))\.nodes\[(\d+)\]/.exec(finding.path);
    if (m) {
      const idx = Number(m[2]);
      const list = m[1].endsWith("destination") ? destinationCapture.data.nodes : decoded.data.nodes;
      if (list[idx]?.id) secretRecordIds.add(list[idx].id);
    }
  }

  const globalBlockers = new Set(destinationCapture.captureBlockers ?? []);
  if (decoded.data.cinema) {
    globalBlockers.add("cinema-review-only");
    if (decoded.data.cinema.uid !== destinationCapture.accountScope) globalBlockers.add("account-mismatch");
  }
  if (!decoded.verified) globalBlockers.add("unverified-source-backup");
  if (!decoded.manifest.accountScope) globalBlockers.add("unknown-source-account");
  else if (decoded.manifest.accountScope !== destinationCapture.accountScope) {
    globalBlockers.add("account-mismatch");
  }
  if (decoded.manifest.markerCoverage !== "complete") globalBlockers.add("incomplete-source-marker-coverage");
  if (decoded.data.pending.pendingUpsertIds === null) globalBlockers.add("unknown-source-pending-work");
  if (sourceUnsupportedMap.size > 0 || (destinationCapture.unsupportedRecords?.length ?? 0) > 0) {
    globalBlockers.add("unsupported-records-present");
  }
  if (allSecretFindings.length > 0) globalBlockers.add("secrets-detected");

  if (Object.values(decoded.data.pending).some(v => v !== null && Object.keys(v).length > 0))
    globalBlockers.add("pending-source-operations");
  const blockerList = [...globalBlockers].sort();

  const publicationCandidates = [];
  const missingRecords = [];
  const conflicts = [];
  const unsupportedRecords = [...(destinationCapture.unsupportedRecords ?? []), ...sourceUnsupportedMap.values()];
  const deletionRestrictions = [];
  const reviewOnly = [];
  const unchanged = [];

  for (const row of basePlan.decisions) {
    const unsupportedSource = sourceUnsupportedMap.get(row.id);
    const missingOnDest = isMissingDestinationContext(row, destNodesById) && srcNodesById.has(row.id);
    const hasSecret = secretRecordIds.has(row.id) || inspectSecrets(srcNodesById.get(row.id)).length > 0;

    if (hasSecret) {

      const item = {
        id: "restricted-" + (decoded.data.nodes.findIndex(n => n.id === row.id) + 1),
        category: "secret-excluded",
        disposition: "review-only",
        reason: "secrets-detected",
        history: row.history,
        
      };
      conflicts.push(item);
      reviewOnly.push(item);
      continue;
    }

    if (unsupportedSource) {
      const item = {
        id: row.id,
        category: "unsupported-record",
        disposition: "review-only",
        reason: unsupportedSource.reason,
        history: row.history,
      };
      if (missingOnDest) missingRecords.push({ id: row.id, verifiedCandidate: false, reason: unsupportedSource.reason });
      reviewOnly.push(item);
      continue;
    }

    // Verified addition candidate rule (8J.4):
    // ONLY `action === "add"` with zero global/unresolved blockers qualifies as a publication candidate.
    if (row.action === "add") {
      if (blockerList.length === 0) {
        const cleanNode = JSON.parse(canonicalJSON(row.node));
        const item = {
          id: row.id,
          category: "potential-addition",
          disposition: "review-only",
          reason: row.reason,
          history: row.history,
          node: cleanNode,
        };
        missingRecords.push({ id: row.id, verifiedCandidate: false, reason: row.reason });
        publicationCandidates.push(item);
      } else {
        const held = {
          id: row.id,
          category: "blocked-addition",
          disposition: "review-only",
          reason: blockerList[0],
          blockerReasons: blockerList,
          history: row.history,
        };
        missingRecords.push({ id: row.id, verifiedCandidate: false, reason: blockerList[0] });
        reviewOnly.push(held);
      }
      continue;
    }

    if (row.action === "review" && missingOnDest && decoded.verified &&
        destinationCapture.authoritative && destinationCapture.markerCoverage === "complete" &&
        !destMarkersById.has(row.id) && !srcMarkersById.has(row.id) &&
        !Object.hasOwn(decoded.data.pending.deletionOps, row.id) &&
        !decoded.data.pending.deletedIds.includes(row.id) &&
        !Object.hasOwn(decoded.data.pending.restorations, row.id) &&
        !Object.hasOwn(decoded.data.pending.conflicts, row.id) &&
        !(decoded.data.pending.pendingUpsertIds ?? []).includes(row.id) &&
        ["unverified-destination","unknown-account","unknown-source-history"].includes(row.reason)) {
      const item = {id:row.id, category:"potential-addition", disposition:"review-only",
        reason:"source-authenticity-unverified", history:row.history};
      missingRecords.push({id:row.id, verifiedCandidate:false, reason:item.reason});
      publicationCandidates.push(item);
      reviewOnly.push(item);
      continue;
    }
    if (row.action === "keep") {
      unchanged.push({
        id: row.id,
        category: "unchanged",
        disposition: "keep",
        reason: row.reason,
        history: row.history,
      });
      continue;
    }

    // Any existing-record `merge` returned by planRecovery (even with comparableIds) stays review-only in 8J.4
    // because 8J.4 permits ONLY verified additions as potential publication candidates.
    if (row.action === "merge") {
      const item = {
        id: row.id,
        category: "existing-record-merge-deferred",
        disposition: "review-only",
        reason: "merge-requires-review",
        history: row.history,

      };
      conflicts.push(item);
      reviewOnly.push(item);
      continue;
    }

    // Classify remaining `review` rows into missing / deletion-history / conflicts / uncertain lineage
    if (DELETION_RESTRICTION_REASONS.has(row.reason) || destMarkersById.has(row.id) || srcMarkersById.has(row.id)) {
      if (missingOnDest) {
        missingRecords.push({ id: row.id, verifiedCandidate: false, reason: row.reason });
      }
      const item = {
        id: row.id,
        category: "deletion-history-restriction",
        disposition: "review-only",
        reason: row.reason,
        history: row.history,
      };
      deletionRestrictions.push(item);
      reviewOnly.push(item);
      continue;
    }

    if (missingOnDest) {
      missingRecords.push({ id: row.id, verifiedCandidate: false, reason: row.reason });
    }
    const conflictItem = {
      id: row.id,
      category: "conflict-or-uncertain-lineage",
      disposition: "review-only",
      reason: row.reason,
      history: row.history,

    };
    conflicts.push(conflictItem);
    reviewOnly.push(conflictItem);
  }

  const counts = {
    ...(decoded.data.cinema ? {cinemaRecords:decoded.manifest.counts.cinemaRecords,
      cinemaDeletes:decoded.manifest.counts.cinemaDeletes, cinemaLegacy:decoded.manifest.counts.cinemaLegacy,
      cinemaUnresolved:decoded.manifest.counts.cinemaUnresolved ?? 0} : {}),
    publicationCandidates: publicationCandidates.length,
    missingRecords: missingRecords.length,
    conflicts: conflicts.length,
    unsupportedRecords: unsupportedRecords.length,
    deletionRestrictions: deletionRestrictions.length,
    reviewOnly: reviewOnly.length,
    unchanged: unchanged.length,
  };

  const previewDigest = await sha256({
    accountScope: destinationCapture.accountScope,
    storageGeneration: destinationCapture.storageGeneration,
    destinationDigest: destinationCapture.destinationDigest,
    sourceDigest: basePlan.sourceDigest,
    plannerBaselineDigest: basePlan.baselineDigest,
    globalBlockers: blockerList,
    counts,
    publicationCandidateIds: publicationCandidates.map((c) => c.id),
    candidateContent: publicationCandidates,
    reviewOnlyIds: reviewOnly.map((r) => r.id),
    unsupportedRecords,
  });

  return deepFreeze({
    stage: "8J.4-restore-preview",
    previewDigest,
    plannerBaselineDigest: basePlan.baselineDigest,
    sourceDigest: basePlan.sourceDigest,
    accountScope: destinationCapture.accountScope,
    source: {
      authenticity: "unverified-source",
      integrityVerified: decoded.verified,
      version: decoded.version,
      verified: decoded.verified,
      backupId: decoded.backupId ?? null,
      exportedAt: decoded.exportedAt ?? null,
      scope: decoded.manifest.scope,
      accountScope: decoded.manifest.accountScope,
      markerCoverage: decoded.manifest.markerCoverage,
      syncState: decoded.manifest.syncState,
      warnings: [...(decoded.warnings ?? [])],
    },
    destination: {
      captureId: destinationCapture.captureId,
      capturedAt: destinationCapture.capturedAt,
      accountScope: destinationCapture.accountScope,
      ownershipGrantRaw: destinationCapture.ownershipGrantRaw,
      storageGeneration: destinationCapture.storageGeneration,
      writerLeaseCurrent: destinationCapture.writerLeaseCurrent,
      authoritative: destinationCapture.authoritative,
      markerCoverage: destinationCapture.markerCoverage,
      syncState: destinationCapture.syncState,
      settled: destinationCapture.settled,
      destinationDigest: destinationCapture.destinationDigest,
      counts: destinationCapture.counts,
    },
    globalBlockers: blockerList,
    trustedApprovalEligible: false,
    publicationCandidates,
    missingRecords,
    conflicts,
    unsupportedRecords,
    deletionRestrictions,
    reviewOnly,
    unchanged,
    secretFindings: allSecretFindings.map(({reason}) => ({reason})),
    counts,
  });
}

/**
 * Evaluate whether a captured preview remains fresh against current live state
 * and satisfies every requirement for trusted candidate approval (Stage 8J.4).
 * Produces an approval artifact ONLY — never publishes, mutates store, or clears queues.
 */
export async function approveRestorePreview(preview, liveContext = {}, { requireZeroReviewItems = false } = {}) {
  if (!preview || preview.stage !== "8J.4-restore-preview") {
    throw new Error("Invalid restore preview artifact");
  }

  // Recompute preview digest to ensure preview payload was not altered.
  const expectedPreviewDigest = await sha256({
    accountScope: preview.accountScope,
    storageGeneration: preview.destination.storageGeneration,
    destinationDigest: preview.destination.destinationDigest,
    sourceDigest: preview.sourceDigest,
    plannerBaselineDigest: preview.plannerBaselineDigest,
    globalBlockers: preview.globalBlockers,
    counts: preview.counts,
    publicationCandidateIds: preview.publicationCandidates.map((c) => c.id),
    candidateContent: preview.publicationCandidates,
    reviewOnlyIds: preview.reviewOnly.map((r) => r.id),
    unsupportedRecords: preview.unsupportedRecords,
  });
  if (expectedPreviewDigest !== preview.previewDigest) {
    return deepFreeze({
      approved: false,
      stale: true,
      reasons: ["tampered-preview"],
      publicationAllowedHere: false,
    });
  }

  const staleReasons = [];
  const blockerReasons = [...(preview.globalBlockers ?? []), "unverified-source"];

  // Live freshness checks (account ownership, generation, writer lease, sync state, destination snapshot).
  const liveOwnerOk =
    typeof liveContext.ownsAccount === "function"
      ? Boolean(liveContext.ownsAccount(preview.accountScope))
      : liveContext.accountScope === preview.accountScope;
  if (!liveOwnerOk || liveContext.accountScope !== preview.accountScope) {
    staleReasons.push("stale-account-ownership");
  }
  if (
    preview.destination.ownershipGrantRaw !== null &&
    liveContext.ownershipGrantRaw !== undefined &&
    liveContext.ownershipGrantRaw !== preview.destination.ownershipGrantRaw
  ) {
    staleReasons.push("stale-ownership-grant");
  }
  if (liveContext.storageGeneration !== preview.destination.storageGeneration) {
    staleReasons.push("stale-storage-generation");
  }
  if (liveContext.writerLeaseCurrent === false) {
    staleReasons.push("stale-writer-lease");
  }
  if (
    liveContext.settled !== true ||
    liveContext.suspended === true ||
    (Array.isArray(liveContext.suspensions) && liveContext.suspensions.some(id => id !== liveContext.previewSuspensionId)) ||
    (liveContext.unresolvedFlights ?? 0) > 0 ||
    (liveContext.syncState && liveContext.syncState !== preview.destination.syncState)
  ) {
    staleReasons.push("stale-synchronization-state");
  }

  const liveCapture = liveContext.destinationCapture ?? null;
  if (!liveCapture || !liveCapture.destinationDigest) {
    staleReasons.push("missing-live-destination-capture");
  } else {
    if (liveCapture.accountScope !== preview.accountScope) staleReasons.push("stale-destination-account");
    if (liveCapture.storageGeneration !== preview.destination.storageGeneration) {
      staleReasons.push("stale-destination-generation");
    }
    if (liveCapture.destinationDigest !== preview.destination.destinationDigest) {
      staleReasons.push("stale-destination-data");
    }
  }

  if (
    liveContext.sourceDigest !== undefined &&
    liveContext.sourceDigest !== preview.sourceDigest
  ) {
    staleReasons.push("stale-source-backup");
  }

  if (preview.publicationCandidates.length === 0) {
    blockerReasons.push("no-verified-publication-candidates");
  }
  if (requireZeroReviewItems && preview.reviewOnly.length > 0) {
    blockerReasons.push("unacknowledged-review-items");
  }

  const uniqueStale = [...new Set(staleReasons)];
  const uniqueBlockers = [...new Set(blockerReasons)];
  if (uniqueStale.length > 0 || uniqueBlockers.length > 0) {
    return deepFreeze({
      approved: false,
      stale: uniqueStale.length > 0,
      reasons: [...uniqueStale, ...uniqueBlockers],
      staleReasons: uniqueStale,
      blockerReasons: uniqueBlockers,
      publicationAllowedHere: false,
    });
  }

  const approvedCandidateIds = preview.publicationCandidates.map((c) => c.id);
  const excludedReviewIds = preview.reviewOnly.map((r) => r.id);
  const approvalDigest = await sha256({
    stage: "8J.4-preview-approval-only",
    previewDigest: preview.previewDigest,
    baselineDigest: preview.plannerBaselineDigest,
    destinationDigest: preview.destination.destinationDigest,
    sourceDigest: preview.sourceDigest,
    accountScope: preview.accountScope,
    storageGeneration: preview.destination.storageGeneration,
    approvedCandidateIds,
    excludedReviewIds,
  });

  return deepFreeze({
    approved: true,
    stale: false,
    stage: "8J.4-preview-approval-only",
    approvalDigest,
    previewDigest: preview.previewDigest,
    baselineDigest: preview.plannerBaselineDigest,
    sourceDigest: preview.sourceDigest,
    destinationDigest: preview.destination.destinationDigest,
    accountScope: preview.accountScope,
    storageGeneration: preview.destination.storageGeneration,
    approvedCandidateIds,
    excludedReviewIds,
    // Explicitly marks that Stage 8J.4 stops at trusted preview & approval;
    // actual publication requires Stage 8J.5+ exclusive writer execution.
    publicationAllowedHere: false,
  });
}

export { canonicalJSON };

const SAFE_ERRORS = new Set(["Verified account and writer access required", "Server connection required",
  "Release the previous preview suspension first", "Other suspensions or unresolved synchronization prevent preview",
  "Storage authority changed", "Server coverage is not authoritative", "Remote record identity mismatch",
  "Destination changed during capture; retry preview", "Local and server state differ; synchronize before preview",
  "Remote state changed during capture", "Local state changed during capture",
  "Preview suspension remains unresolved", "Verified preview release authority required",
  "Authoritative backup preview read timed out", "Destination contains restricted information"]);
export function safePreviewError(error) {
  return SAFE_ERRORS.has(error?.message) ? error.message : "Backup preview could not be completed safely.";
}
// Public UI projection. No source IDs, titles, field values or raw errors.
const DISPLAY_REASONS = new Set(["unverified-source","source-authenticity-unverified","ok","identical","verified-absence","unsupported-type",
  "unsupported-schema-version","invalid-record","invalid-firestore-record","secrets-detected",
  "merge-requires-review","quarantined","history-fork","history-extension","history-envelope-mismatch",
  "destination-deleted","source-deleted","missing-restored-record","insufficient-field-history",
  "unverified-source-backup","unknown-source-account","account-mismatch","incomplete-source-marker-coverage",
  "unknown-source-pending-work","unsupported-records-present","pending-source-operations",
  "remote-account-mismatch","incomplete-authoritative-coverage","inactive-writer-lease",
  "synchronization-suspended","unsettled-dispatches","unknown-pending-upserts","pending-local-operations",
  "storage-error","unsupported-destination-records","destination-secrets-detected",
  "atomic-destination-coverage-unavailable","tampered-preview","stale-account-ownership",
  "stale-ownership-grant","stale-storage-generation","stale-writer-lease","stale-synchronization-state",
  "missing-live-destination-capture","stale-destination-account","stale-destination-generation",
  "stale-destination-data","stale-source-backup","no-verified-publication-candidates","unacknowledged-review-items"]);
export const safePreviewReasons = reasons => [...new Set(reasons.map(r => DISPLAY_REASONS.has(r) ? r : "review-required"))];
export function previewDisplay(artifact) {
  const labels = new Map();
  const rows = list => list.map(row => {
    if (!labels.has(row.id)) labels.set(row.id, "Record " + (labels.size + 1));
    return {id:labels.get(row.id), reason:safePreviewReasons([row.reason])[0]};
  });
  return deepFreeze({publicationCandidates:rows(artifact.publicationCandidates), unchanged:rows(artifact.unchanged),
    ...(artifact.source.version === 3 ? {cinema:{reviewOnly:true,records:artifact.counts.cinemaRecords,
      deletions:artifact.counts.cinemaDeletes,legacy:artifact.counts.cinemaLegacy,
      unresolved:artifact.counts.cinemaUnresolved}} : {}),
    conflicts:rows(artifact.conflicts), unsupportedRecords:rows(artifact.unsupportedRecords),
    deletionRestrictions:rows(artifact.deletionRestrictions), globalBlockers:safePreviewReasons(artifact.globalBlockers)});
}
