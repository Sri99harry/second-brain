import {recordIssue} from "../js/version-check.js";
// Stage 8J.4 — Trusted Destination Capture (Preview Only, No Publication).
// Reuses existing M03 validation/hashing (`backup-format.mjs`) and binds
// directly to Stage 8J.1 ownership, Stage 8J.2 storage generation/coordination,
// and Stage 8J.3 synchronization settlement contracts.

import {
  canonicalJSON,
  emptyPending,
  sha256,
  snapshotData,
} from "./backup-format.mjs";

const own = Object.hasOwn;

const CORE_SUPPORTED_TYPES = Object.freeze([
  "thought",
  "note",
  "task",
  "project",
  "area",
  "resource",
  "book",
  "movie",
  "series",
  "cinema",
  "playlist",
  "link",
]);

const SECRET_KEY_RE =
  /^(?:geminiKey|tmdbKey|youtubeKey|firebaseKey|apiKey|apikey|accessToken|refreshToken|idToken|authToken|sessionToken|token|secret|clientSecret|privateKey|password|passphrase|authorization|cookie|credentials|settings)$/i;

const SECRET_VALUE_RES = [
  /\bAIza[0-9A-Za-z\-_]{20,}\b/,
  /\bya29\.[0-9A-Za-z\-_]+\b/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/,
  /^Bearer\s+\S{12,}$/i,
  /^-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

function clone(value) {
  return JSON.parse(canonicalJSON(value));
}

export function deepFreeze(value) {
  if (!value || typeof value !== "object") return value;
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return Object.freeze(value);
}

/**
 * Scan any JSON structure for credential keys or token/API-key patterns so
 * neither captures nor restore previews can leak or carry secrets.
 */
export function inspectSecrets(value, basePath = "$") {
  const findings = [];
  const visit = (cur, path) => {
    if (cur === null || cur === undefined) return;
    if (typeof cur === "string") {
      if (SECRET_VALUE_RES.some((re) => re.test(cur))) {
        findings.push({ path, reason: "secret-value-pattern" });
      }
      return;
    }
    if (typeof cur !== "object") return;
    if (Array.isArray(cur)) {
      cur.forEach((item, idx) => visit(item, `${path}[${idx}]`));
      return;
    }
    for (const key of Object.keys(cur)) {
      const nextPath = `${path}.${key}`;
      if (SECRET_KEY_RE.test(key)) {
        const rawVal = cur[key];
        const empty = rawVal === "" || rawVal === null || rawVal === undefined;
        if (!empty) findings.push({ path: nextPath, reason: "secret-key-name" });
        continue;
      }
      visit(cur[key], nextPath);
    }
  };
  visit(value, basePath);
  return findings;
}

/**
 * Return a deep clone with any credential keys or secret values replaced by
 * `"[REDACTED]"` (or dropped for top-level settings/credentials).
 */
export function redactSecrets(value, { isRoot = true } = {}) {
  if (value === null || value === undefined || typeof value !== "object") {
    if (typeof value === "string" && SECRET_VALUE_RES.some((re) => re.test(value))) {
      return "[REDACTED]";
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSecrets(item, { isRoot: false }));
  }
  const out = {};
  for (const key of Object.keys(value)) {
    if (isRoot && (key === "settings" || key === "credentials" || key === "secrets" || key === "auth")) {
      continue;
    }
    if (SECRET_KEY_RE.test(key)) {
      continue;
    }
    out[key] = redactSecrets(value[key], { isRoot: false });
  }
  return out;
}

export function classifyRecordCompatibility(record, {supportedTypes = CORE_SUPPORTED_TYPES} = {}) {
  const types = [...supportedTypes];
  const issue = recordIssue(record, types);
  if (issue) return {supported:false, reason:issue === "unknown-type" ? "unsupported-type" : issue};
  if (typeof record.type !== "string" || !record.type) return {supported:false, reason:"unsupported-type"};
  return {supported:true, reason:"ok"};
}
// Check the complete proposed live document with the shared application validator.
export function classifyProposedRecord(record, options = {}) {
  if (!record || typeof record !== "object") return {supported:false, reason:"invalid-record"};
  const proposed = {...record, deleted:Object.hasOwn(record,"deleted") ? record.deleted : false,
    rev:Object.hasOwn(record,"rev") ? record.rev : 1};
  const types = [...(options.supportedTypes ?? CORE_SUPPORTED_TYPES)];
  const issue = recordIssue(proposed, types, {firestore:true});
  return issue ? {supported:false, reason:issue === "unknown-type" ? "unsupported-type" : issue}
    : {supported:true, reason:"ok"};
}

function computeRevisionHighWater(nodesList = [], baseHighWater = 0) {
  let highWater = Number.isSafeInteger(baseHighWater) && baseHighWater >= 0 ? baseHighWater : 0;
  for (const node of nodesList) {
    if (Number.isSafeInteger(node?.rev) && node.rev > highWater) highWater = node.rev;
    for (const r of Object.values(node?.fr ?? {})) {
      if (Number.isSafeInteger(r) && r > highWater) highWater = r;
    }
  }
  return highWater;
}

function buildPendingSummary(localState = {}) {
  const empty = emptyPending();
  const pendingUpsertIds =
    localState.pendingUpsertIds === null || localState.pendingUpsertIds === undefined
      ? null
      : [...new Set(localState.pendingUpsertIds)].sort();

  const pending = {
    ...empty,
    deletedIds: [...new Set(localState.deletedIds ?? [])].sort(),
    deletionOps: clone(localState.deletionOps ?? {}),
    restorations: clone(localState.restorations ?? {}),
    restorationRevisions: clone(localState.restorationRevisions ?? {}),
    conflicts: clone(localState.conflicts ?? {}),
    pendingUpsertIds,
  };

  const failuresCount = Array.isArray(localState.failures)
    ? localState.failures.length
    : localState.failures && typeof localState.failures === "object"
      ? Object.keys(localState.failures).length
      : 0;
  const stagedCount = Array.isArray(localState.stagedIds) ? localState.stagedIds.length : 0;
  const draftsCount = Array.isArray(localState.drafts)
    ? localState.drafts.length
    : Number(localState.dirtyDraftCount ?? 0) || 0;

  const hasPendingOperations =
    pending.pendingUpsertIds === null ||
    pending.pendingUpsertIds.length > 0 ||
    pending.deletedIds.length > 0 ||
    Object.keys(pending.deletionOps).length > 0 ||
    Object.keys(pending.restorations).length > 0 ||
    Object.keys(pending.restorationRevisions).length > 0 ||
    Object.keys(pending.conflicts).length > 0 ||
    failuresCount > 0 ||
    stagedCount > 0 ||
    draftsCount > 0;

  return {
    pending,
    failuresCount,
    stagedCount,
    draftsCount,
    hasPendingOperations,
  };
}

/**
 * Capture an immutable, account-bound snapshot of the destination state.
 * Fails closed cleanly by embedding explicit blocker/authoritative flags (or
 * throwing when ownership/generation invariants themselves cannot be established
 * safely). Performs zero writes and excludes all secrets.
 */
export async function captureTrustedDestination({
  captureId,
  capturedAt,
  accountScope,
  ownership = {},
  coordination = {},
  settlement = {},
  localStore = {},
  remoteCloud = {},
  supportedTypes = CORE_SUPPORTED_TYPES,
  maxSchemaVersion = 1,
} = {}) {
  if (typeof captureId !== "string" || !captureId.trim()) {
    throw new Error("Trusted capture requires an explicit captureId");
  }
  if (typeof capturedAt !== "string" || !Number.isFinite(Date.parse(capturedAt))) {
    throw new Error("Trusted capture requires a valid ISO capturedAt timestamp");
  }

  // Stage 8J.1: Verified account ownership gate (never trust legacy sync-owner alone).
  if (typeof accountScope !== "string" || !accountScope.trim()) {
    throw new Error("Verified accountScope (uid) is required");
  }
  const hasOwner =
    typeof ownership.hasLocalOwner === "function"
      ? Boolean(ownership.hasLocalOwner(accountScope))
      : Boolean(ownership.verified && ownership.uid === accountScope);
  if (!hasOwner) {
    throw new Error("Account ownership not verified for destination capture");
  }
  const ownershipGrantRaw = ownership.grantRaw == null ? null : String(ownership.grantRaw);

  // Stage 8J.2: Verified storage generation & writer coordination state.
  let storageGeneration;
  if (typeof coordination.generation === "function") {
    storageGeneration = coordination.generation();
  } else {
    storageGeneration = coordination.storageGeneration;
  }
  if (!Number.isSafeInteger(storageGeneration) || storageGeneration < 0) {
    throw new Error("Uncertain storage generation");
  }
  const writerLeaseCurrent =
    typeof coordination.writerCurrent === "function"
      ? Boolean(coordination.writerCurrent())
      : coordination.writerLeaseCurrent !== false;

  // Stage 8J.3 + J01/J02: Explicit settlement & suspension inspection.
  let suspensions = [];
  let suspensionCheckError = null;
  try {
    suspensions =
      typeof settlement.suspensions === "function"
        ? [...(settlement.suspensions(accountScope) ?? [])]
        : [...(settlement.suspensions ?? [])];
  } catch (err) {
    suspensionCheckError = "suspension-check-failed";
  }

  let unresolvedFlights = 0;
  if (typeof settlement.unresolvedFlights === "number") {
    unresolvedFlights = settlement.unresolvedFlights;
  } else if (Array.isArray(settlement.unresolvedFlights)) {
    unresolvedFlights = settlement.unresolvedFlights.length;
  }
  const settlementExplicitlySettled = settlement.settled !== false;
  const suspended = suspensions.some(id => id !== settlement.previewSuspensionId) || Boolean(settlement.suspended) || Boolean(suspensionCheckError);

  // Destination data & completeness checks (live nodes + deletion markers + pending state).
  const remoteAccountMatch =
    remoteCloud.accountScope === undefined || remoteCloud.accountScope === accountScope;
  const authoritativeNodes = Boolean(remoteCloud.authoritativeNodes);
  const authoritativeMarkers = Boolean(remoteCloud.authoritativeMarkers);
  const authoritative = authoritativeNodes && authoritativeMarkers && remoteAccountMatch;

  const markerCoverage = authoritative
    ? remoteCloud.markerCoverage ?? "complete"
    : remoteCloud.markerCoverage === "complete"
      ? "partial"
      : remoteCloud.markerCoverage ?? "unknown";

  const rawNodes = Array.isArray(remoteCloud.nodes)
    ? remoteCloud.nodes
    : Array.isArray(localStore.nodes)
      ? localStore.nodes
      : [];
  const rawMarkers = Array.isArray(remoteCloud.deletionMarkers)
    ? remoteCloud.deletionMarkers
    : Array.isArray(localStore.deletionMarkers)
      ? localStore.deletionMarkers
      : [];

  // Exclude any credentials/settings accidentally attached before digesting.
  if (inspectSecrets(rawNodes).length || inspectSecrets(rawMarkers).length) throw Error("Destination contains restricted information");
  const sanitizedNodes = rawNodes.map(clone);
  const sanitizedMarkers = rawMarkers.map((m) => clone(m));
  const pendingSummary = buildPendingSummary({...localStore, ...localStore.pending});
  const revisionHighWater = computeRevisionHighWater(
    sanitizedNodes,
    remoteCloud.revisionHighWater ?? localStore.revisionHighWater ?? 0,
  );

  const normalizedData = snapshotData({
    nodes: sanitizedNodes,
    deletionMarkers: sanitizedMarkers,
    pending: pendingSummary.pending,
    revisionHighWater,
  });

  // Scan original input for secrets so callers can block approval if leakage existed.
  const secretFindings = [
    ...inspectSecrets(rawNodes, "$.destination.nodes"),
    ...inspectSecrets(localStore.settings ?? null, "$.destination.settings"),
  ];

  // Unsupported / quarantined destination records (`updateRequired`).
  const unsupportedRecords = [];
  for (const node of normalizedData.nodes) {
    const compat = classifyRecordCompatibility(node, { supportedTypes, maxSchemaVersion });
    if (!compat.supported) {
      unsupportedRecords.push({
        id: String(node.id ?? ""),
        location: "destination",
        reason: compat.reason,
      });
    }
  }
  const quarantinedList = Array.isArray(localStore.quarantined) ? localStore.quarantined : [];
  for (const entry of quarantinedList) {
    unsupportedRecords.push({
      id: String(entry?.id ?? entry?.raw?.id ?? ""),
      location: "quarantine",
      reason: "quarantined",
    });
  }
  const updateRequired = Boolean(localStore.updateRequired) || unsupportedRecords.length > 0;

  const settled =
    !suspended &&
    unresolvedFlights === 0 &&
    settlementExplicitlySettled &&
    !pendingSummary.hasPendingOperations &&
    writerLeaseCurrent &&
    !localStore.storageError;

  const syncState = !authoritative || pendingSummary.pending.pendingUpsertIds === null
    ? "unknown"
    : settled
      ? "settled"
      : "pending";

  const captureBlockers = [];
  if (!remoteAccountMatch) captureBlockers.push("remote-account-mismatch");
  if (!authoritative || markerCoverage !== "complete") captureBlockers.push("incomplete-authoritative-coverage");
  if (!writerLeaseCurrent) captureBlockers.push("inactive-writer-lease");
  if (suspended) captureBlockers.push("synchronization-suspended");
  if (unresolvedFlights > 0 || !settlementExplicitlySettled) captureBlockers.push("unsettled-dispatches");
  if (pendingSummary.pending.pendingUpsertIds === null) captureBlockers.push("unknown-pending-upserts");
  else if (pendingSummary.hasPendingOperations) captureBlockers.push("pending-local-operations");
  if (localStore.storageError) captureBlockers.push("storage-error");
  if (updateRequired) captureBlockers.push("unsupported-destination-records");
  if (secretFindings.length > 0) captureBlockers.push("destination-secrets-detected");

  const destinationDigest = await sha256({
    accountScope,
    storageGeneration,
    authoritative,
    markerCoverage,
    syncState,
    data: normalizedData,
  });

  return deepFreeze({
    captureVersion: 1,
    captureId: captureId.trim(),
    capturedAt,
    accountScope,
    ownershipGrantRaw,
    storageGeneration,
    writerLeaseCurrent,
    authoritative,
    markerCoverage,
    syncState,
    settled,
    settlementDetails: {
      suspended,
      suspensions,
      suspensionCheckError,
      unresolvedFlights,
      settlementExplicitlySettled,
    },
    pendingDetails: {
      hasPendingOperations: pendingSummary.hasPendingOperations,
      failuresCount: pendingSummary.failuresCount,
      stagedCount: pendingSummary.stagedCount,
      draftsCount: pendingSummary.draftsCount,
    },
    unsupportedRecords,
    updateRequired,
    secretFindings,
    captureBlockers,
    counts: {
      nodes: normalizedData.nodes.length,
      deletionMarkers: normalizedData.deletionMarkers.length,
      pendingDeletes: normalizedData.pending.deletedIds.length,
    },
    data: normalizedData,
    destinationDigest,
  });
}
