// Stage 8J.5A — Version-2 Backup Export and Source Provenance (isolated candidate).
// Reuses the accepted M03.1 v2 envelope (`backup-format.mjs`: createBackup,
// snapshotData, canonicalJSON) and the shared 8J.4 compatibility/secret
// validators (`destination-capture.mjs`: classifyRecordCompatibility, inspectSecrets).
// Preview-only candidate: no direct store/DOM globals, no publication, no recovery commit.

import { canonicalJSON, createBackup, snapshotData } from
  "./backup-format.mjs";
import { classifyRecordCompatibility, inspectSecrets } from
  "./destination-capture.mjs";

const object = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const safeCount = (x) => Number.isSafeInteger(x) && x >= 0;

// The v2 envelope shape (backup-format.mjs validateEnvelope) is closed: header,
// manifest{scope,accountScope,markerCoverage,syncState,counts}, data, integrity.
// Any provenance field inside editable JSON is forgeable by anyone with file access,
// so SHA-256 integrity binds bytes only. Export-time provenance stays separate and
// non-serialized, and receiving devices keep treating backups as `unverified-source`.
export const PROVENANCE_NOTE =
  "Export-time evidence only. SHA-256 verifies byte integrity, not source authenticity. " +
  "Receiving devices must keep `unverified-source` until an approved trusted attestation " +
  "or user-managed cryptographic trust anchor is established.";

function fail(message) {
  throw new Error(message);
}

/**
 * Validate and extract a real Stage 8J.1/8J.2/8J.3 authority handle.
 * Rejects caller-supplied Boolean shortcuts (`{ writerLeaseCurrent: true }`,
 * `{ verified: true }`) and binds checks to live contract functions that
 * re-read persisted owner grant, storage generation, and writer lease state.
 */
function resolveAuthorityContract(uid, ownership = {}, coordination = {}, settlement = {}, authorityContext = {}) {
  if (typeof uid !== "string" || !uid.trim()) {
    fail("Verified local account ownership required");
  }

  // Stage 8J.1 contract: live ownership predicates + persisted owner grant reader
  if (typeof ownership?.hasLocalOwner !== "function") {
    fail("Account ownership contract (hasLocalOwner) required");
  }
  if (typeof ownership?.captureLocalOwner !== "function") {
    fail("Account ownership contract (captureLocalOwner) required");
  }
  if (typeof ownership?.readOwnerRaw !== "function") {
    fail("Account ownership contract (readOwnerRaw) required");
  }

  // Stage 8J.2 contract: live generation() reader + live writerLease.current()
  if (typeof coordination?.generation !== "function") {
    fail("Storage generation contract (generation()) required");
  }
  const lease = coordination?.writerLease;
  if (!object(lease) || typeof lease.current !== "function" || !safeCount(lease.generation)) {
    fail("Coordinated writer lease contract (writerLease.{generation, current()}) required");
  }

  // Stage 8J.3 contract: durable suspension / dispatch-flight readers
  if (typeof settlement?.suspensions !== "function") {
    fail("Synchronization settlement contract (suspensions(uid)) required");
  }
  if (typeof settlement?.unresolvedFlights !== "function") {
    fail("Synchronization settlement contract (unresolvedFlights(uid)) required");
  }

  const capturedOwnerLease = ownership.captureLocalOwner(uid);
  if (typeof capturedOwnerLease !== "function") {
    fail("Account ownership lease capture failed");
  }

  const initialGeneration = coordination.generation();
  if (!safeCount(initialGeneration) || lease.generation !== initialGeneration) {
    fail("Storage generation mismatch on writer lease");
  }

  const initialGrantRaw = ownership.readOwnerRaw();
  let parsedGrant;
  try {
    parsedGrant = JSON.parse(initialGrantRaw);
  } catch {
    parsedGrant = null;
  }
  if (!object(parsedGrant) || parsedGrant.version !== 1 || parsedGrant.state !== "owned" || parsedGrant.uid !== uid) {
    fail("Verified local account ownership required");
  }

  const isApplicationRuntime = authorityContext?.kind === "application-runtime"
    && authorityContext?.locksVerified === true
    && authorityContext?.persistedStorageVerified === true;

  function assertCurrent(expectedGeneration = initialGeneration) {
    if (ownership.hasLocalOwner(uid) !== true || capturedOwnerLease() !== true) {
      fail("Account ownership lost or revoked during export");
    }
    const currentGrantRaw = ownership.readOwnerRaw();
    if (currentGrantRaw !== initialGrantRaw) {
      fail("Account ownership grant changed during export");
    }
    const currentGeneration = coordination.generation();
    if (!safeCount(currentGeneration) || currentGeneration !== expectedGeneration) {
      fail("Storage generation changed during export");
    }
    if (lease.generation !== currentGeneration || lease.current() !== true) {
      fail("Coordinated writer lease expired or fenced during export");
    }
    return currentGeneration;
  }

  assertCurrent(initialGeneration);

  return {
    initialGeneration,
    initialGrantRaw,
    authorityKind: isApplicationRuntime ? "application-runtime" : "synthetic-test",
    applicationAuthorityVerified: isApplicationRuntime,
    syntheticEvidence: !isApplicationRuntime,
    assertCurrent,
    readSettlementState() {
      const suspensions = settlement.suspensions(uid);
      if (!Array.isArray(suspensions)) fail("Invalid synchronization suspension state");
      const flights = settlement.unresolvedFlights(uid);
      const unresolvedFlights = Array.isArray(flights) ? flights.length : Number(flights);
      if (!safeCount(unresolvedFlights)) fail("Uncertain synchronization flight state");
      const settledFlag = settlement.settled === undefined
        ? true
        : typeof settlement.settled === "function"
          ? Boolean(settlement.settled(uid))
          : Boolean(settlement.settled);
      return {
        suspensions: [...suspensions],
        unresolvedFlights,
        settled: suspensions.length === 0 && unresolvedFlights === 0 && settledFlag,
      };
    },
  };
}

/**
 * Helper adapter binding real Second Brain Stage 8J.1/8J.2/8J.3 modules
 * (`store.js`, `storage-coordination.js`, `sync-settlement.js`, `sync.js`)
 * to `exportVersion2Backup`. Keeps synthetic fixtures cleanly separated.
 */
export function createApplicationExportAdapter({
  uid,
  store,
  coordination,
  writerLease,
  settlement,
  localOwnerKey = "sb:v1:local-owner-v1",
  storage = globalThis.localStorage,
  hasWebLocks = Boolean(globalThis.navigator?.locks?.request),
} = {}) {
  return {
    uid,
    ownership: {
      hasLocalOwner: (u) => store.hasLocalOwner(u),
      captureLocalOwner: (u) => store.captureLocalOwner(u),
      readOwnerRaw: () => storage.getItem(localOwnerKey),
    },
    coordination: {
      generation: () => coordination.generation(),
      writerLease,
    },
    settlement: {
      suspensions: (u) => settlement.suspensions(u),
      unresolvedFlights: (u) => settlement.unresolvedFlights?.(u) ?? (settlement.hasEvidence?.(u) ? 1 : 0),
    },
    authorityContext: {
      kind: "application-runtime",
      locksVerified: Boolean(hasWebLocks && writerLease && typeof writerLease.current === "function"),
      persistedStorageVerified: Boolean(storage && typeof storage.getItem === "function"),
    },
  };
}

function pendingIsEmpty(p) {
  return Object.values(p).every(
    (v) =>
      v !== null &&
      (!object(v) || Object.keys(v).length === 0) &&
      (!Array.isArray(v) || v.length === 0),
  );
}

async function captureAndValidateSnapshot(captureLocalState, authority) {
  if (typeof captureLocalState !== "function") fail("Local snapshot capture required");
  authority.assertCurrent(authority.initialGeneration);
  const captured = await captureLocalState();
  const postGen = authority.assertCurrent(authority.initialGeneration);

  if (!object(captured)) fail("Local snapshot capture required");
  if (captured.storageGeneration !== undefined && captured.storageGeneration !== postGen) {
    fail("Captured storage generation does not match active lease");
  }
  const local = captured.localStore ?? captured.data;
  if (!object(local)) fail("Local snapshot store payload required");

  return {
    storageGeneration: postGen,
    snapshot: snapshotData(local),
    authoritativeEvidence: object(captured.authoritativeEvidence) ? { ...captured.authoritativeEvidence } : null,
  };
}

/**
 * Evaluate authoritative marker coverage & sync completeness strictly from
 * non-cache cloud + settlement + pending evidence.
 * NEVER infers `complete` coverage merely because pending queues are empty.
 */
function resolveCoverageAndSyncState({
  uid,
  settledPending,
  settlementState,
  snapshot,
  requestedCoverage,
  firstEvidence,
  secondEvidence,
}) {
  const ev = secondEvidence;
  const authoritativeNodes = ev?.authoritativeNodes === true && firstEvidence?.authoritativeNodes === true;
  const authoritativeMarkers = ev?.authoritativeMarkers === true && firstEvidence?.authoritativeMarkers === true;
  const evidenceAccountMatch = ev?.accountScope === uid && firstEvidence?.accountScope === uid;
  const unprunedHistory = ev?.unprunedMarkers === true || ev?.markerHistoryComplete === true;

  const authoritativeComplete = Boolean(
    authoritativeNodes &&
    authoritativeMarkers &&
    evidenceAccountMatch &&
    unprunedHistory && ev?.localMatchesRemote === true && firstEvidence?.localMatchesRemote === true &&
    settledPending &&
    settlementState.settled,
  );

  // Explicit claim of "complete" without authoritative evidence MUST fail closed.
  if (requestedCoverage === "complete" && !authoritativeComplete) {
    fail("Authoritative node, marker, and settlement evidence required for complete coverage");
  }

  let effectiveCoverage;
  if (requestedCoverage === "unknown") {
    effectiveCoverage = "unknown";
  } else if (requestedCoverage === "partial") {
    effectiveCoverage = "partial";
  } else if (authoritativeComplete) {
    effectiveCoverage = "complete";
  } else if (
    !settledPending ||
    !settlementState.settled ||
    snapshot.deletionMarkers.length > 0 ||
    authoritativeNodes !== authoritativeMarkers
  ) {
    effectiveCoverage = "partial";
  } else {
    // Empty local pending queues without authoritative server evidence -> explicitly unknown!
    effectiveCoverage = "unknown";
  }

  let effectiveSyncState;
  if (!settledPending || !settlementState.settled) {
    effectiveSyncState = "pending";
  } else if (authoritativeNodes && authoritativeMarkers && evidenceAccountMatch && ev?.localMatchesRemote === true && firstEvidence?.localMatchesRemote === true) {
    effectiveSyncState = "settled";
  } else {
    effectiveSyncState = "unknown";
  }

  return {
    authoritativeCoverageVerified: authoritativeComplete,
    authoritativeNodes,
    authoritativeMarkers,
    unprunedHistory,
    effectiveCoverage,
    effectiveSyncState,
  };
}

/**
 * Export a portable backup from an ownership-verified, lease-fenced,
 * coherent local (+ optional authoritative cloud) snapshot.
 *
 * Keep the existing entry point for v2 callers. A Cinema section requires
 * v3. Provenance is separate, non-serialized export-time evidence.
 */
export async function exportVersion2Backup({
  backupId,
  now = () => new Date().toISOString(),
  uid,
  ownership = {},
  coordination = {},
  settlement = {},
  authorityContext = {},
  captureLocalState,
  supportedTypes,
  markerCoverage,
  scope = "account",
} = {}) {
  if (typeof backupId !== "string" || !backupId.trim()) fail("Backup id required");
  if (!["device", "account"].includes(scope)) fail("Invalid export scope");
  if (markerCoverage !== undefined && !["partial", "complete", "unknown"].includes(markerCoverage)) {
    fail("Invalid marker coverage");
  }
  if (
    !Array.isArray(supportedTypes) ||
    supportedTypes.length === 0 ||
    !supportedTypes.every((t) => typeof t === "string" && t)
  ) {
    fail("Supported record types required");
  }

  const authority = resolveAuthorityContract(uid, ownership, coordination, settlement, authorityContext);

  // Double-capture across potential async boundaries, revalidating generation,
  // writer lease, and ownership grant before, between, and after captures.
  const first = await captureAndValidateSnapshot(captureLocalState, authority);
  const second = await captureAndValidateSnapshot(captureLocalState, authority);
  if (
    first.storageGeneration !== second.storageGeneration ||
    canonicalJSON(first.snapshot) !== canonicalJSON(second.snapshot) ||
    canonicalJSON(first.authoritativeEvidence) !== canonicalJSON(second.authoritativeEvidence)
  ) {
    fail("Local snapshot changed during export");
  }
  authority.assertCurrent(first.storageGeneration);
  const settlementState = authority.readSettlementState();

  const snapshot = second.snapshot;
  const unsupported = snapshot.nodes
    .map((n) => [n, classifyRecordCompatibility(n, { supportedTypes })])
    .filter(([, c]) => !c.supported);
  if (unsupported.length > 0) {
    fail("Backup export refused: unsupported records present");
  }
  if (inspectSecrets(snapshot, "$.backup").length > 0) {
    fail("Backup export refused: credentials detected");
  }

  const pending = snapshot.pending;
  if (pending.pendingUpsertIds === null) {
    fail("Backup export refused: incomplete pending write state");
  }
  if (snapshot.cinema && snapshot.cinema.uid !== uid) fail("Cinema account changed");
  const settledPending = !snapshot.cinema && pendingIsEmpty(pending);

  const {
    authoritativeCoverageVerified,
    authoritativeNodes,
    authoritativeMarkers,
    unprunedHistory,
    effectiveCoverage,
    effectiveSyncState,
  } = resolveCoverageAndSyncState({
    uid,
    settledPending,
    settlementState,
    snapshot,
    requestedCoverage: markerCoverage,
    firstEvidence: first.authoritativeEvidence,
    secondEvidence: second.authoritativeEvidence,
  });

  // Account-scoped v2 backups require verified complete coverage AND non-unknown syncState.
  const effectiveScope =
    scope === "account" && effectiveCoverage === "complete" && effectiveSyncState !== "unknown"
      ? "account"
      : "device";
  const accountScope = effectiveScope === "account" ? uid : null;

  const backup = await createBackup({
    backupId: backupId.trim(),
    exportedAt: now(),
    accountScope,
    scope: effectiveScope,
    markerCoverage: effectiveCoverage,
    syncState: effectiveSyncState,
    data: snapshot,
  });

  // Revalidate authority one final time after async digest calculation so a
  // lease loss or generation advance during WebCrypto hashing cannot slip through.
  const finalGeneration = authority.assertCurrent(first.storageGeneration);
  const final = await captureAndValidateSnapshot(captureLocalState, authority);
  if (canonicalJSON(final.snapshot) !== canonicalJSON(second.snapshot)
    || canonicalJSON(final.authoritativeEvidence) !== canonicalJSON(second.authoritativeEvidence))
    fail("Local snapshot changed during export");
  if (canonicalJSON(authority.readSettlementState()) !== canonicalJSON(settlementState))
    fail("Synchronization state changed during export");
  authority.assertCurrent(first.storageGeneration);

  const provenance = Object.freeze({
    backupId: backup.backupId,
    digest: backup.integrity.digest,
    integrityAlgorithm: backup.integrity.algorithm,
    integrityVerified: true,
    authenticityVerified: false,
    verdict: "unverified-source",
    authorityMode: authority.authorityKind,
    applicationAuthorityVerified: authority.applicationAuthorityVerified,
    syntheticEvidence: authority.syntheticEvidence,
    storageGeneration: finalGeneration,
    accountScopeClaimed: uid,
    accountScope: backup.manifest.accountScope,
    scope: backup.manifest.scope,
    markerCoverage: backup.manifest.markerCoverage,
    authoritativeCoverageVerified,
    coverageEvidence: Object.freeze({
      authoritativeNodes,
      authoritativeMarkers,
      unprunedHistory,
      settlementClean: settlementState.settled,
      suspensionsCount: settlementState.suspensions.length,
      unresolvedFlights: settlementState.unresolvedFlights,
    }),
    syncState: backup.manifest.syncState,
    counts: backup.manifest.counts,
    checks: Object.freeze([
      "ownership-contract-revalidated",
      "writer-lease-contract-revalidated",
      "storage-generation-stable-across-await",
      "settlement-contract-checked",
      "double-capture-coherent",
      "all-records-supported",
      "no-credentials",
      "pending-state-known",
    ]),
    note: PROVENANCE_NOTE,
  });

  return { backup, provenance };
}
