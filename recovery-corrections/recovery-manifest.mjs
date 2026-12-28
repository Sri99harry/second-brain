// Stage 8J.5B — Immutable Recovery Manifest (Additions-Only, Preview & Journal Contract).
// Reuses existing M03.1 (`backup-format.mjs`) & Stage 8J.4 (`destination-capture.mjs`,
// `restore-preview.mjs`) validators plus Stage 8J.1/8J.2/8J.3 authority & suspension contracts.
// B01-R1/R2, B03-R1/R2 compliant: exact candidate sets, bound writer identity, strict
// nonnegative generations (no optional sentinels), fixed coordinator-bound verification.

import {
  canonicalJSON,
  decodeBackup,
  sha256,
} from "../backup-corrections/backup-format.mjs";
import {
  classifyProposedRecord,
  deepFreeze,
  inspectSecrets,
} from "../backup-corrections/destination-capture.mjs";

export const MANIFEST_VERSION = 1;
export const JOURNAL_VERSION = 1;
export const RECOVERY_POLICY = "additions-only";

const own = Object.hasOwn;
const object = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const safeCount = (x) => Number.isSafeInteger(x) && x >= 0;
const clone = (x) => JSON.parse(canonicalJSON(x));

function fail(message) {
  throw new Error(message);
}

export function assertValidGeneration(value, label = "storageGeneration") {
  if (!Number.isSafeInteger(value) || value < 0) {
    fail(`Invalid ${label}: nonnegative safe integer required`);
  }
  return value;
}

export function assertValidSuspension(suspension, uid, label = "suspension identity") {
  if (
    !object(suspension) ||
    typeof suspension.id !== "string" ||
    !suspension.id ||
    typeof suspension.token !== "string" ||
    !suspension.token ||
    suspension.id === "legacy"
  ) {
    fail(`Valid independent ${label} required`);
  }
  if (own(suspension, "uid") && suspension.uid !== uid) {
    fail(`Account mismatch in ${label}`);
  }
  return clone(suspension);
}

/**
 * Synchronously pin the SPECIFIC exclusive writer object at operation entry WITHOUT trusting
 * any caller-provided generation or suspension snapshot. Call `bindToPersisted(...)` once
 * the durable manifest and journal have been independently validated.
 */
export function capturePinnedWriterSession(
  uid,
  { ownership = {}, coordination = {}, settlement = {} } = {},
) {
  if (typeof uid !== "string" || !uid.trim()) fail("Verified account ownership (uid) required");
  if (
    typeof ownership?.hasLocalOwner !== "function" ||
    typeof ownership?.captureLocalOwner !== "function" ||
    typeof ownership?.readOwnerRaw !== "function"
  ) {
    fail("Account ownership contracts (hasLocalOwner, captureLocalOwner, readOwnerRaw) required");
  }
  const ownerLease = ownership.captureLocalOwner(uid);
  if (typeof ownerLease !== "function") fail("Account ownership lease capture failed");

  if (typeof coordination?.generation !== "function") fail("Storage generation contract required");
  const pinnedWriter = coordination?.exclusiveWriter ?? coordination?.writerLease;
  if (!object(pinnedWriter) || typeof pinnedWriter.current !== "function") {
    fail("Exclusive writer authority contract required");
  }
  const initialWriterGen = assertValidGeneration(pinnedWriter.generation, "writer authority generation");

  if (typeof settlement?.ownsSuspension !== "function") {
    fail("Independent suspension ownership contract (ownsSuspension) required");
  }

  const initialGrantRaw = ownership.readOwnerRaw();
  let parsedGrant;
  try {
    parsedGrant = JSON.parse(initialGrantRaw);
  } catch {
    parsedGrant = null;
  }
  if (!object(parsedGrant) || parsedGrant.version !== 1 || parsedGrant.state !== "owned" || parsedGrant.uid !== uid) {
    fail("Account ownership grant invalid or mismatched");
  }

  if (ownership.hasLocalOwner(uid) !== true || ownerLease() !== true) {
    fail("Account ownership not verified");
  }
  const initialLiveGen = assertValidGeneration(coordination.generation(), "storageGeneration");
  if (initialLiveGen !== initialWriterGen) {
    fail("Storage generation changed or disagrees with writer lease generation at entry");
  }
  if (
    (coordination?.exclusiveWriter ?? coordination?.writerLease) !== pinnedWriter ||
    pinnedWriter.current() !== true
  ) {
    fail("Exclusive writer authority expired, superseded, or fenced");
  }

  let boundGeneration = null;
  let boundSuspension = null;
  let boundSuspensionCanonical = null;

  function assertStillValid() {
    if (boundGeneration === null || boundSuspension === null) {
      fail("Writer authority has not been bound to persisted manifest and journal identity");
    }
    if (ownership.hasLocalOwner(uid) !== true || ownerLease() !== true) {
      fail("Account ownership not verified");
    }
    if (ownership.readOwnerRaw() !== initialGrantRaw) {
      fail("Account ownership grant changed during operation");
    }
    const gen = assertValidGeneration(coordination.generation(), "storageGeneration");
    if (gen !== boundGeneration) {
      fail("Storage generation changed or disagrees with persisted generation; automatic resumption blocked");
    }
    const liveSlot = coordination?.exclusiveWriter ?? coordination?.writerLease;
    if (liveSlot !== pinnedWriter || pinnedWriter.generation !== boundGeneration || pinnedWriter.current() !== true) {
      fail("Exclusive writer authority expired, superseded, or fenced");
    }
    if (settlement.ownsSuspension(uid, boundSuspension) !== true) {
      fail("Independent suspension ownership rejected");
    }
    return {
      storageGeneration: gen,
      grantRaw: initialGrantRaw,
      suspension: clone(boundSuspension),
    };
  }

  function bindToPersisted({ storageGeneration, suspension }) {
    const reqGen = assertValidGeneration(storageGeneration, "persisted storageGeneration");
    const validSusp = assertValidSuspension(suspension, uid, "persisted suspension identity");
    if (validSusp.uid !== uid) {
      fail("Persisted suspension identity missing explicit matching account uid");
    }
    const suspCanon = canonicalJSON(validSusp);
    if (boundGeneration !== null) {
      if (boundGeneration !== reqGen || boundSuspensionCanonical !== suspCanon) {
        fail("Writer authority rebinding to differing persisted generation or suspension forbidden");
      }
      return assertStillValid();
    }
    boundGeneration = reqGen;
    boundSuspension = validSusp;
    boundSuspensionCanonical = suspCanon;
    return assertStillValid();
  }

  return {
    pinnedWriter,
    get storageGeneration() { return boundGeneration; },
    get suspension() { return boundSuspension ? clone(boundSuspension) : null; },
    bindToPersisted,
    assertStillValid,
  };
}

/**
 * Resolve and immediately bind the specific exclusive writer authority object to a known
 * `storageGeneration` and `suspension` identity (used on initial manifest creation and
 * standalone verified manifest reload checks).
 */
export function captureAuthoritySession(
  uid,
  { ownership = {}, coordination = {}, settlement = {}, suspension } = {},
  expectedGeneration = undefined,
) {
  const session = capturePinnedWriterSession(uid, { ownership, coordination, settlement });
  const targetGen = expectedGeneration !== undefined
    ? assertValidGeneration(expectedGeneration, "expectedGeneration")
    : assertValidGeneration(coordination.generation(), "storageGeneration");
  const validSusp = assertValidSuspension(suspension, uid, "suspension identity");
  const normalizedSusp = own(validSusp, "uid") ? validSusp : { ...validSusp, uid };
  const bound = session.bindToPersisted({
    storageGeneration: targetGen,
    suspension: normalizedSusp,
  });
  return {
    storageGeneration: bound.storageGeneration,
    grantRaw: bound.grantRaw,
    suspension: bound.suspension,
    pinnedWriter: session.pinnedWriter,
    bindToPersisted: session.bindToPersisted,
    assertStillValid: session.assertStillValid,
  };
}

function pendingQueuesAreEmpty(pending) {
  if (!object(pending) || pending.pendingUpsertIds === null) return false;
  return Object.values(pending).every(
    (v) => v !== null && (!object(v) || Object.keys(v).length === 0) && (!Array.isArray(v) || v.length === 0),
  );
}

function assertValidStage8J4Approval(approval, { uid, preview, sourceDigest, storageGeneration }) {
  if (!object(approval)) fail("Valid Stage 8J.4 approval evidence required");
  if (typeof approval.approved !== "boolean" || typeof approval.stale !== "boolean") {
    fail("Incomplete or malformed Stage 8J.4 approval evidence");
  }
  if (!Array.isArray(approval.staleReasons) || !Array.isArray(approval.blockerReasons) || !Array.isArray(approval.reasons)) {
    fail("Incomplete Stage 8J.4 approval evidence arrays");
  }
  if (approval.stale === true || approval.staleReasons.length > 0) {
    fail("Stale restore preview rejected");
  }
  if (approval.publicationAllowedHere !== false) {
    fail("Invalid Stage 8J.4 approval publication boundary flag");
  }

  if (approval.approved === true) {
    if (approval.stage !== "8J.4-preview-approval-only") fail("Invalid Stage 8J.4 preview approval stage");
    if (approval.blockerReasons.length > 0 || approval.reasons.length > 0) {
      fail("Restore approval retains unresolved blockers");
    }
    if (approval.accountScope !== uid || approval.sourceDigest !== sourceDigest) {
      fail("Account or source digest mismatch across approval");
    }
    if (
      approval.previewDigest !== preview.previewDigest ||
      approval.baselineDigest !== preview.plannerBaselineDigest ||
      approval.destinationDigest !== preview.destination?.destinationDigest
    ) {
      fail("Preview and approval binding mismatch");
    }
    assertValidGeneration(approval.storageGeneration, "approval storageGeneration");
    if (approval.storageGeneration !== storageGeneration) {
      fail("Storage generation mismatch between approval and active lease");
    }
    if (!Array.isArray(approval.approvedCandidateIds) || approval.approvedCandidateIds.length === 0) {
      fail("Approved candidate IDs missing from approval");
    }
    return;
  }

  const validUnverifiedPortableBlock =
    approval.blockerReasons.length === 1 &&
    approval.blockerReasons[0] === "unverified-source" &&
    approval.reasons.length === 1 &&
    approval.reasons[0] === "unverified-source";
  if (!validUnverifiedPortableBlock) {
    fail(
      `Restore preview retains blockers: ${(approval.blockerReasons.length ? approval.blockerReasons : ["missing-approval-evidence"]).join(", ")}`,
    );
  }
}

/**
 * Trusted manifest boundary: binds a fixed `sourceVerifier` at coordinator setup
 * so ordinary callers can never override or bypass source verification.
 */
export function bindManifestOperations(fixedSourceVerifier) {
  if (typeof fixedSourceVerifier !== "function") {
    fail("Trusted initialization requires a fixed source authorization verifier");
  }

  async function createRecoveryManifest(options = {}) {
    if (own(options, "verifySourceAuthorization")) {
      fail("Caller-supplied source verifiers are forbidden; use coordinator-bound boundary");
    }
    const {
      operationId,
      createdAt,
      uid,
      backupInput,
      preview,
      approval,
      policy = RECOVERY_POLICY,
      ownership = {},
      coordination = {},
      settlement = {},
      suspension,
      supportedTypes,
    } = options;

    if (typeof operationId !== "string" || !operationId.trim()) fail("Unique recovery operationId required");
    if (typeof createdAt !== "string" || !Number.isFinite(Date.parse(createdAt))) {
      fail("Valid ISO createdAt timestamp required");
    }
    if (policy !== RECOVERY_POLICY) {
      fail("Only additions-only recovery policy is permitted in Stage 8J.5B");
    }

    const authority = captureAuthoritySession(uid, { ownership, coordination, settlement, suspension });

    // 1. Validate backup envelope, SHA-256 integrity, absence of secrets, and empty pending queues.
    const rawEnvelope = typeof backupInput === "string" ? JSON.parse(backupInput) : backupInput;
    if (inspectSecrets(rawEnvelope, "$.backup").length > 0) {
      fail("Recovery manifest refused: backup contains secrets or credentials");
    }
    const decoded = await decodeBackup(backupInput);
    if (!decoded.verified || decoded.version !== 2) {
      fail("Verified v2 backup envelope required");
    }
    if (decoded.manifest.scope !== "account" || decoded.manifest.markerCoverage !== "complete" || decoded.manifest.accountScope !== uid) {
      fail("Backup account scope and complete marker coverage mismatch");
    }
    if (!pendingQueuesAreEmpty(decoded.data.pending)) {
      fail("Backup contains pending operations; archived pending operations cannot be executed");
    }
    const sourceNodesById = new Map(decoded.data.nodes.map((n) => [n.id, n]));

    // 2. Validate Stage 8J.4 restore preview & approval.
    if (!object(preview) || preview.stage !== "8J.4-restore-preview") {
      fail("Valid Stage 8J.4 restore preview required");
    }
    const expectedPreviewDigest = await sha256({
      accountScope: preview.accountScope,
      storageGeneration: preview.destination?.storageGeneration,
      destinationDigest: preview.destination?.destinationDigest,
      sourceDigest: preview.sourceDigest,
      plannerBaselineDigest: preview.plannerBaselineDigest,
      globalBlockers: preview.globalBlockers,
      counts: preview.counts,
      publicationCandidateIds: (preview.publicationCandidates ?? []).map((c) => c.id),
      candidateContent: preview.publicationCandidates ?? [],
      reviewOnlyIds: (preview.reviewOnly ?? []).map((r) => r.id),
      unsupportedRecords: preview.unsupportedRecords ?? [],
    });
    if (expectedPreviewDigest !== preview.previewDigest) {
      fail("Stage 8J.4 restore preview digest verification failed");
    }
    if (preview.accountScope !== uid || preview.destination?.accountScope !== uid) {
      fail("Account scope mismatch across preview and owner");
    }
    if (preview.sourceDigest !== decoded.integrity.digest) {
      fail("Source digest mismatch across backup and preview");
    }
    assertValidGeneration(preview.destination?.storageGeneration, "preview storageGeneration");
    if (preview.destination.storageGeneration !== authority.storageGeneration) {
      fail("Storage generation mismatch between preview and active lease");
    }
    if (Array.isArray(preview.globalBlockers) && preview.globalBlockers.length > 0) {
      fail("Preview retains unresolved global blockers");
    }

    assertValidStage8J4Approval(approval, {
      uid,
      preview,
      sourceDigest: decoded.integrity.digest,
      storageGeneration: authority.storageGeneration,
    });

    // 3. Unique candidate IDs + exact source correspondence + content digests.
    const previewCandidates = preview.publicationCandidates ?? [];
    const candidateById = new Map();
    for (const c of previewCandidates) {
      if (!c || typeof c.id !== "string" || !c.id || candidateById.has(c.id)) {
        fail("Duplicate or invalid candidate ID in preview");
      }
      candidateById.set(c.id, c);
    }
    const approvedIds = approval.approved === true ? [...approval.approvedCandidateIds] : [...candidateById.keys()];
    if (approvedIds.length === 0 || new Set(approvedIds).size !== approvedIds.length || approvedIds.length !== candidateById.size) {
      fail("Approved candidate IDs must be unique and match preview additions");
    }

    const ALLOWED_MANIFEST_CATEGORIES = new Set(["potential-addition", "verified-addition"]);
    const candidates = [];
    const candidateDigests = {};
    for (const id of [...approvedIds].sort()) {
      const entry = candidateById.get(id);
      if (!entry || !ALLOWED_MANIFEST_CATEGORIES.has(entry.category) || !object(entry.node)) {
        fail(`Candidate ${id} is not an eligible verified addition`);
      }
      const sourceNode = sourceNodesById.get(id);
      if (!sourceNode || canonicalJSON(sourceNode) !== canonicalJSON(entry.node)) {
        fail(`Candidate ${id} does not correspond to decoded source backup record`);
      }
      const compat = classifyProposedRecord(entry.node, { supportedTypes });
      if (!compat.supported) fail(`Unsupported candidate record: ${id}`);
      if (inspectSecrets(entry.node, `$.candidates.${id}`).length > 0) {
        fail(`Candidate contains credentials: ${id}`);
      }
      if (own(entry.node, "deleted") && entry.node.deleted !== false) {
        fail(`Deleted candidate not permitted in additions-only recovery: ${id}`);
      }
      const canonicalNode = clone(entry.node);
      const contentDigest = await sha256(canonicalNode);
      candidateDigests[id] = contentDigest;
      candidates.push({ id, contentDigest, node: canonicalNode });
    }

    // 4. Independent fixed source verifier check (B01-R1: exact cardinality, unique IDs, exact digest map).
    const candidateIds = candidates.map((c) => c.id);
    const sourceAuth = await fixedSourceVerifier({
      operationId: operationId.trim(),
      uid,
      backup: decoded,
      sourceDigest: decoded.integrity.digest,
      candidateIds,
      candidateDigests,
    });
    if (
      !object(sourceAuth) ||
      sourceAuth.kind !== "verified-source" ||
      sourceAuth.operationId !== operationId.trim() ||
      sourceAuth.uid !== uid ||
      sourceAuth.sourceDigest !== decoded.integrity.digest ||
      typeof sourceAuth.signature !== "string" ||
      !sourceAuth.signature ||
      typeof sourceAuth.issuer !== "string" ||
      !sourceAuth.issuer ||
      canonicalJSON(sourceAuth.candidateDigests) !== canonicalJSON(candidateDigests) ||
      canonicalJSON([...(sourceAuth.candidateIds ?? [])].sort()) !== canonicalJSON(candidateIds)
    ) {
      fail("Source authorization rejected: exact candidate set or provenance unverified");
    }

    // 5. Build manifest and revalidate EXACT pinned writer authority after async hashing!
    const manifestBody = {
      manifestVersion: MANIFEST_VERSION,
      journalVersion: JOURNAL_VERSION,
      operationId: operationId.trim(),
      createdAt,
      policy: RECOVERY_POLICY,
      accountScope: uid,
      storageGeneration: authority.storageGeneration,
      suspension: {
        uid,
        id: suspension.id,
        token: suspension.token,
      },
      source: {
        backupId: decoded.backupId,
        exportedAt: decoded.exportedAt,
        sourceDigest: decoded.integrity.digest,
        authorizationKind: sourceAuth.kind,
        authorizationIssuer: sourceAuth.issuer,
        authorizationSignature: sourceAuth.signature,
      },
      destination: {
        captureId: preview.destination.captureId,
        destinationDigest: preview.destination.destinationDigest,
        previewDigest: preview.previewDigest,
        plannerBaselineDigest: preview.plannerBaselineDigest,
        approvalDigest: approval.approvalDigest ?? null,
      },
      candidateIds,
      excludedReviewIds: [...(approval.excludedReviewIds ?? (preview.reviewOnly ?? []).map((r) => r.id))].sort(),
      candidates,
    };

    const manifestDigest = await sha256(manifestBody);
    authority.assertStillValid();
    return deepFreeze({
      ...manifestBody,
      manifestDigest,
    });
  }

  async function verifyRecoveryManifest(manifest, { liveAuthority = null, liveContracts = null } = {}) {
    if (!object(manifest)) fail("Malformed recovery manifest");
    if (manifest.manifestVersion !== MANIFEST_VERSION || manifest.journalVersion !== JOURNAL_VERSION) {
      fail("Incompatible recovery manifest or journal version");
    }
    if (manifest.policy !== RECOVERY_POLICY) {
      fail("Invalid recovery policy: only additions-only permitted");
    }
    if (typeof manifest.operationId !== "string" || !manifest.operationId || typeof manifest.accountScope !== "string" || !manifest.accountScope) {
      fail("Missing recovery operationId or accountScope");
    }
    assertValidGeneration(manifest.storageGeneration, "manifest storageGeneration");
    const validManifestSusp = assertValidSuspension(manifest.suspension, manifest.accountScope, "manifest suspension");
    if (validManifestSusp.uid !== manifest.accountScope) {
      fail("Manifest suspension identity missing matching account uid");
    }
    if (manifest.source?.authorizationKind !== "verified-source" || !manifest.source?.authorizationSignature || !manifest.source?.sourceDigest) {
      fail("Missing independently verified source authorization in manifest");
    }
    if (!Array.isArray(manifest.candidates) || !Array.isArray(manifest.candidateIds) || manifest.candidates.length === 0) {
      fail("Recovery manifest has no candidates");
    }

    const seenIds = new Set();
    const candidateDigests = {};
    for (const c of manifest.candidates) {
      if (!object(c) || typeof c.id !== "string" || !c.id || seenIds.has(c.id) || !object(c.node) || c.node.id !== c.id) {
        fail("Malformed or duplicate candidate entry in manifest");
      }
      seenIds.add(c.id);
      const recomputed = await sha256(c.node);
      if (recomputed !== c.contentDigest) {
        fail(`Candidate content digest mismatch for ${c.id}`);
      }
      candidateDigests[c.id] = recomputed;
    }
    const candidateIds = manifest.candidates.map((c) => c.id);
    if (canonicalJSON(manifest.candidateIds) !== canonicalJSON(candidateIds)) {
      fail("Manifest candidateIds mismatch");
    }

    const { manifestDigest, ...body } = manifest;
    if (typeof manifestDigest !== "string" || (await sha256(body)) !== manifestDigest) {
      fail("Manifest integrity verification failed");
    }

    // Re-verify exact candidate set & source authorization via FIXED coordinator verifier!
    const authOk = await fixedSourceVerifier({
      operationId: manifest.operationId,
      uid: manifest.accountScope,
      sourceDigest: manifest.source.sourceDigest,
      candidateIds,
      candidateDigests,
      manifestAuth: manifest.source,
    });
    if (
      !object(authOk) ||
      authOk.kind !== "verified-source" ||
      authOk.uid !== manifest.accountScope || authOk.operationId !== manifest.operationId ||
      authOk.sourceDigest !== manifest.source.sourceDigest || authOk.issuer !== manifest.source.authorizationIssuer ||
      authOk.signature !== manifest.source.authorizationSignature ||
      canonicalJSON(authOk.candidateDigests) !== canonicalJSON(candidateDigests) ||
      canonicalJSON([...(authOk.candidateIds ?? [])].sort()) !== canonicalJSON([...candidateIds].sort())
    ) {
      fail("Manifest source authorization failed independent verification");
    }

    if (liveAuthority) {
      if (typeof liveAuthority.bindToPersisted === "function") {
        liveAuthority.bindToPersisted({
          storageGeneration: manifest.storageGeneration,
          suspension: manifest.suspension,
        });
      } else {
        if (
          liveAuthority.storageGeneration !== manifest.storageGeneration ||
          canonicalJSON(liveAuthority.suspension) !== canonicalJSON(manifest.suspension)
        ) {
          fail("Live authority generation or suspension identity does not match manifest");
        }
        liveAuthority.assertStillValid();
      }
    } else if (liveContracts) {
      captureAuthoritySession(
        manifest.accountScope,
        {
          ownership: liveContracts.ownership,
          coordination: liveContracts.coordination,
          settlement: liveContracts.settlement,
          suspension: manifest.suspension,
        },
        manifest.storageGeneration,
      );
    }

    return true;
  }

  return {
    createRecoveryManifest,
    verifyRecoveryManifest,
  };
}
