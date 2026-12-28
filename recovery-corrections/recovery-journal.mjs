// Stage 8J.5B — Coordinator-Owned Trust Boundary & Durable Recovery Journal.
// No publication, no Firestore create-only transactions, no backend provenance.
// Enforces B01-R1/R2, B02-R1/R2, B03-R1/R2, B04-R1, B05, and bound cross-context locks.

import { canonicalJSON, sha256 } from
  "../backup-corrections/backup-format.mjs";
import { deepFreeze } from
  "../backup-corrections/destination-capture.mjs";
import {
  JOURNAL_VERSION,
  MANIFEST_VERSION,
  assertValidGeneration,
  bindManifestOperations,
  capturePinnedWriterSession,
} from "./recovery-manifest.mjs";

export const JOURNAL_KEY_PREFIX = "sb:v1:recovery-journal-v1:";
export const JOURNAL_STATUSES = Object.freeze(["approved", "pending", "in-flight", "unresolved", "complete"]);
export const ITEM_STATES = Object.freeze(["approved", "pending", "in-flight", "confirmed", "skipped", "unresolved"]);

const VALID_ITEM_TRANSITIONS = Object.freeze({
  approved: new Set(["pending"]),
  pending: new Set(["in-flight"]),
  "in-flight": new Set(["confirmed", "skipped", "unresolved"]),
  unresolved: new Set(["pending", "confirmed", "skipped"]),
  confirmed: new Set([]),
  skipped: new Set([]),
});

const own = Object.hasOwn;
const object = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const safeCount = (x) => Number.isSafeInteger(x) && x >= 0;
const clone = (x) => JSON.parse(canonicalJSON(x));

function fail(message) {
  throw new Error(message);
}

export function recoveryJournalKey(uid) {
  if (typeof uid !== "string" || !uid.trim()) fail("Valid uid required for recovery journal key");
  return JOURNAL_KEY_PREFIX + encodeURIComponent(uid);
}

// Reject any attempt by ordinary operational callers to override coordinator-bound verifiers.
function assertNoVerifierOverrides(options = {}) {
  for (const key of ["verifySourceAuthorization", "verifyAttemptEvidence", "sourceVerifier", "evidenceVerifier"]) {
    if (own(options, key)) {
      fail(`Caller-supplied ${key} override is forbidden; verifier boundary is coordinator-owned`);
    }
  }
}

// Serializes promises within the current JS runtime per UID. Cross-context safety
// strictly requires the coordinator-owned `locks` manager (never an in-process mutex
// or caller-supplied Boolean flag).
const inProcessMutexByUid = new Map();

async function withJournalLock(uid, locks, fn) {
  const hasLockManager = Boolean(locks && typeof locks.request === "function");
  if (!hasLockManager) {
    fail("Cross-context coordination required: coordinator-owned LockManager unavailable");
  }

  const prev = inProcessMutexByUid.get(uid) ?? Promise.resolve();
  let releaseNext;
  const currentDone = new Promise((resolve) => { releaseNext = resolve; });
  const tail = prev.catch(() => {}).then(() => currentDone);
  inProcessMutexByUid.set(uid, tail);

  await prev.catch(() => {});
  try {
    // Preserve exact LockManager method binding (`locks.request.bind(locks)`).
    const boundRequest = locks.request.bind(locks);
    return await boundRequest(`second-brain-recovery-journal-v1:${encodeURIComponent(uid)}`, { mode: "exclusive" }, async (lock) => {
      if (lock === null) fail("Could not acquire cross-context recovery journal lock");
      return fn();
    });
  } finally {
    releaseNext();
    if (inProcessMutexByUid.get(uid) === tail) inProcessMutexByUid.delete(uid);
  }
}

function deriveJournalStatus(items, completedAt = null) {
  if (items.some((e) => e.state === "unresolved")) return "unresolved";
  if (items.some((e) => e.state === "in-flight")) return "in-flight";
  if (items.every((e) => e.state === "confirmed" || e.state === "skipped")) {
    return completedAt ? "complete" : "pending";
  }
  if (items.every((e) => e.state === "approved")) return "approved";
  return "pending";
}

function assertCompleteAuthoritativeObservation(observation) {
  if (!object(observation) || observation.authoritative !== true) {
    fail("Authoritative non-cache server evidence required");
  }
  if (observation.nodeObserved !== true || !own(observation, "serverNode")) {
    fail("Incomplete observation: explicit nodeObserved and serverNode required");
  }
  if (observation.markerObserved !== true || !own(observation, "serverMarker")) {
    fail("Incomplete observation: explicit markerObserved and serverMarker required");
  }
  if (observation.serverNode !== null && !object(observation.serverNode)) {
    fail("Malformed observed serverNode");
  }
  if (observation.serverMarker !== null && !object(observation.serverMarker)) {
    fail("Malformed observed serverMarker");
  }
}

async function sealPrecheckAndPersist({
  uid,
  storage,
  writeStorage,
  body,
  expectedRawBefore,
  authority,
}) {
  const key = recoveryJournalKey(uid);
  const journalDigest = await sha256(body);
  const envelope = { ...body, journalDigest };
  const serialized = canonicalJSON(envelope);

  // Synchronous post-hash verification of BOTH exact pinned writer authority AND
  // exact durable disk predecessor right before persistence.
  authority.assertStillValid();
  const currentRaw = storage.getItem(key);
  if ((currentRaw ?? null) !== (expectedRawBefore ?? null)) {
    fail("Concurrent journal mutation detected before persistence");
  }

  try {
    writeStorage(key, serialized);
  } catch (err) {
    fail(`Recovery journal persistence failed: ${err?.message || "storage refused write"}`);
  }
  if (storage.getItem(key) !== serialized) {
    fail("Recovery journal persistence failed read-back verification");
  }
  return deepFreeze(envelope);
}

/**
 * Establish the trusted Stage 8J.5B coordinator boundary with fixed, caller-immutable
 * `sourceVerifier` and `evidenceVerifier` functions and optional bound `locks`.
 */
export function createRecoveryCoordinator({
  sourceVerifier,
  evidenceVerifier,
  locks = null,
} = {}) {
  if (typeof sourceVerifier !== "function") {
    fail("Coordinator initialization requires fixed sourceVerifier");
  }
  if (typeof evidenceVerifier !== "function") {
    fail("Coordinator initialization requires fixed evidenceVerifier");
  }
  if (locks !== null && (!object(locks) || typeof locks.request !== "function")) {
    fail("Invalid locks manager supplied to coordinator");
  }

  const manifestOps = bindManifestOperations(sourceVerifier);

  async function validateItemEntry({ entry, manifestCandidate, uid, operationId, usedAttemptSet }) {
    if (!object(entry) || !manifestCandidate || entry.id !== manifestCandidate.id) {
      fail("Malformed recovery journal entry");
    }
    if (!ITEM_STATES.includes(entry.state)) {
      fail(`Invalid recovery item state: ${entry.state}`);
    }
    if (entry.contentDigest !== manifestCandidate.contentDigest) {
      fail(`Journal entry content digest mismatch for ${entry.id}`);
    }
    if (!safeCount(entry.attempts)) {
      fail(`Invalid attempt count for ${entry.id}`);
    }

    // B02-R1: Unresolved AND in-flight entries MUST always carry valid preserved attempt identity.
    if (entry.state === "in-flight" || entry.state === "unresolved") {
      if (entry.attempts < 1) fail(`Missing attempt count for active/unresolved entry ${entry.id}`);
      const a = entry.inFlightAttempt;
      if (
        !object(a) ||
        a.operationId !== operationId ||
        typeof a.attemptId !== "string" ||
        !a.attemptId.trim() ||
        a.sequence !== entry.attempts ||
        typeof a.startedAt !== "string" ||
        !Number.isFinite(Date.parse(a.startedAt)) ||
        !usedAttemptSet.has(a.attemptId)
      ) {
        fail(`Missing or invalid inFlightAttempt metadata for ${entry.state} entry ${entry.id}`);
      }
    } else if (entry.inFlightAttempt !== null) {
      fail(`Unexpected inFlightAttempt for state ${entry.state} (${entry.id})`);
    }

    if (entry.state === "approved") {
      if (entry.attempts !== 0 || entry.evidence !== null) {
        fail(`Invalid attempts or evidence for approved entry ${entry.id}`);
      }
    }

    if (entry.state === "pending") {
      if (entry.attempts === 0) {
        if (entry.evidence !== null) fail(`Unexpected evidence for initial pending entry ${entry.id}`);
      } else {
        // Reconciled non-committed retry must preserve verified definitive-non-commit proof.
        const ev = entry.evidence;
        if (
          !object(ev) ||
          ev.operationId !== operationId ||
          typeof ev.lastNonCommittedAttemptId !== "string" ||
          !usedAttemptSet.has(ev.lastNonCommittedAttemptId) ||
          ev.sequence !== entry.attempts
        ) {
          fail(`Missing definitive non-commit evidence for retried pending entry ${entry.id}`);
        }
        assertCompleteAuthoritativeObservation(ev.observation);
        if (ev.observation.serverNode !== null || ev.observation.serverMarker !== null) {
          fail(`Invalid server observation for non-commit pending entry ${entry.id}`);
        }
        const ok = await evidenceVerifier({
          kind: "definitive-non-commit",
          uid,
          operationId,
          id: entry.id,
          attemptId: ev.lastNonCommittedAttemptId,
          contentDigest: entry.contentDigest,
          observation: ev.observation,
          proof: ev.proof,
        });
        if (ok !== true) fail(`Definitive non-commit evidence rejected on load for ${entry.id}`);
      }
    }

    // B02-R2: Validate terminal evidence, sequences, and verifier provenance for BOTH confirmed & skipped!
    if (entry.state === "confirmed") {
      if (entry.attempts < 1) fail(`Invalid attempt count for confirmed entry ${entry.id}`);
      const ev = entry.evidence;
      if (
        !object(ev) ||
        ev.operationId !== operationId ||
        typeof ev.attemptId !== "string" ||
        !usedAttemptSet.has(ev.attemptId) ||
        ev.sequence !== entry.attempts ||
        ev.contentDigest !== entry.contentDigest
      ) {
        fail(`Missing or invalid confirmed creation evidence for ${entry.id}`);
      }
      assertCompleteAuthoritativeObservation(ev.observation);
      if (!ev.observation.serverNode || ev.observation.serverMarker !== null) {
        fail(`Invalid creation observation for confirmed entry ${entry.id}`);
      }
      if ((await sha256(clone(ev.observation.serverNode))) !== entry.contentDigest) {
        fail(`Confirmed observation digest mismatch for ${entry.id}`);
      }
      const ok = await evidenceVerifier({
        kind: "creation-confirmed",
        uid,
        operationId,
        id: entry.id,
        attemptId: ev.attemptId,
        contentDigest: entry.contentDigest,
        observation: ev.observation,
        proof: ev.proof,
      });
      if (ok !== true) fail(`Confirmed creation evidence failed verifier on load for ${entry.id}`);
    }

    if (entry.state === "skipped") {
      if (entry.attempts < 1) fail(`Invalid attempt count for skipped entry ${entry.id}`);
      const ev = entry.evidence;
      if (
        !object(ev) ||
        ev.operationId !== operationId ||
        typeof ev.attemptId !== "string" ||
        !usedAttemptSet.has(ev.attemptId) ||
        ev.sequence !== entry.attempts ||
        ev.contentDigest !== entry.contentDigest ||
        !["deletion-marker-present", "already-exists-on-destination"].includes(ev.skipReason)
      ) {
        fail(`Missing or invalid skip evidence for ${entry.id}`);
      }
      assertCompleteAuthoritativeObservation(ev.observation);
      if (ev.skipReason === "deletion-marker-present") {
        if (ev.observation.serverMarker === null) {
          fail(`Skip observation missing deletion marker for ${entry.id}`);
        }
        if (own(ev.observation.serverMarker, "id") && ev.observation.serverMarker.id !== entry.id) {
          fail(`Skip observation deletion marker ID mismatch for ${entry.id}`);
        }
      }
      if (ev.skipReason === "already-exists-on-destination") {
        if (!ev.observation.serverNode || ev.observation.serverMarker !== null) {
          fail(`Skip observation missing pre-existing destination node for ${entry.id}`);
        }
        if (own(ev.observation.serverNode, "id") && ev.observation.serverNode.id !== entry.id) {
          fail(`Skip observation node ID mismatch for ${entry.id}`);
        }
      }
      const ok = await evidenceVerifier({
        kind: "skip-verified",
        uid,
        operationId,
        id: entry.id,
        attemptId: ev.attemptId,
        contentDigest: entry.contentDigest,
        skipReason: ev.skipReason,
        observation: ev.observation,
        proof: ev.proof,
      });
      if (ok !== true) fail(`Skipped destination evidence failed verifier on load for ${entry.id}`);
    }
  }

  async function parseAndValidateStoredJournal({ uid, storage, liveAuthority = null, liveContracts = null }) {
    const key = recoveryJournalKey(uid);
    const raw = storage?.getItem?.(key);
    if (raw === null || raw === undefined) return { parsed: null, raw: null };

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      fail("Malformed recovery journal JSON");
    }
    if (!object(parsed)) fail("Malformed recovery journal");
    if (parsed.journalVersion !== JOURNAL_VERSION || parsed.manifestVersion !== MANIFEST_VERSION) {
      fail("Incompatible recovery journal version");
    }
    if (parsed.accountScope !== uid || parsed.manifest?.accountScope !== uid) {
      fail("Recovery journal account mismatch");
    }
    assertValidGeneration(parsed.storageGeneration, "journal storageGeneration");
    if (parsed.operationId !== parsed.manifest?.operationId || parsed.storageGeneration !== parsed.manifest?.storageGeneration) {
      fail("Recovery journal and manifest identity mismatch");
    }
    if (!JOURNAL_STATUSES.includes(parsed.status)) {
      fail(`Invalid recovery journal status: ${parsed.status}`);
    }
    if ((parsed.status === "complete") !== (parsed.completedAt !== null && parsed.completedAt !== undefined)) {
      fail("Inconsistent recovery journal completion timestamp");
    }

    if (!Array.isArray(parsed.usedAttemptIds) || !parsed.usedAttemptIds.every((id) => typeof id === "string" && id.trim())) {
      fail("Malformed usedAttemptIds in recovery journal");
    }
    const usedAttemptSet = new Set(parsed.usedAttemptIds);
    if (usedAttemptSet.size !== parsed.usedAttemptIds.length) {
      fail("Duplicate attempt IDs in persisted recovery journal");
    }

    const { journalDigest, ...body } = parsed;
    if (typeof journalDigest !== "string" || (await sha256(body)) !== journalDigest) {
      fail("Recovery journal integrity verification failed");
    }
    deepFreeze(parsed);

    await manifestOps.verifyRecoveryManifest(parsed.manifest, { liveAuthority, liveContracts });

    if (!Array.isArray(parsed.items) || parsed.items.length !== parsed.manifest.candidates.length) {
      fail("Recovery journal item count mismatch");
    }

    let totalAttempts = 0;
    const latestAttemptIdsSeen = new Set();
    for (let i = 0; i < parsed.items.length; i++) {
      const entry = parsed.items[i];
      await validateItemEntry({
        entry,
        manifestCandidate: parsed.manifest.candidates[i],
        uid,
        operationId: parsed.operationId,
        usedAttemptSet,
      });
      totalAttempts += entry.attempts;
      const latestId = entry.inFlightAttempt?.attemptId ?? entry.evidence?.attemptId ?? entry.evidence?.lastNonCommittedAttemptId ?? null;
      if (latestId) {
        if (latestAttemptIdsSeen.has(latestId)) fail(`Duplicate attempt reference across entries: ${latestId}`);
        latestAttemptIdsSeen.add(latestId);
      }
    }

    if (totalAttempts !== parsed.usedAttemptIds.length) {
      fail("Inconsistent attempt total vs usedAttemptIds in persisted recovery journal");
    }

    const derived = deriveJournalStatus(parsed.items, parsed.completedAt);
    if (parsed.status !== derived) {
      fail(`Inconsistent recovery journal status: stored=${parsed.status}, derived=${derived}`);
    }

    return { parsed: deepFreeze(parsed), raw };
  }

  async function loadJournal(options = {}) {
    assertNoVerifierOverrides(options);
    const { uid, storage, liveContracts = null } = options;
    const { parsed } = await parseAndValidateStoredJournal({ uid, storage, liveContracts });
    return parsed;
  }

  async function createJournal(options = {}) {
    assertNoVerifierOverrides(options);
    const {
      manifest,
      uid,
      at,
      storage,
      writeStorage = (k, v) => storage.setItem(k, v),
      ownership = {},
      coordination = {},
      settlement = {},
    } = options;
    if (typeof at !== "string" || !Number.isFinite(Date.parse(at))) fail("Valid ISO timestamp required");
    if (!object(manifest)) fail("Malformed recovery manifest");
    if (manifest.accountScope !== uid) fail("Recovery journal account mismatch");

    // Pin exact active writer authority synchronously at entry, BEFORE lock/async work,
    // without trusting caller-supplied manifest fields until verified under lock.
    const authority = capturePinnedWriterSession(uid, { ownership, coordination, settlement });

    return withJournalLock(uid, locks, async () => {
      await manifestOps.verifyRecoveryManifest(manifest, { liveAuthority: authority });
      const gen = authority.storageGeneration;

      const key = recoveryJournalKey(uid);
      const existingRaw = storage?.getItem?.(key) ?? null;
      if (existingRaw !== null) {
        fail("Competing recovery journal already exists; resolve existing journal first");
      }

      const items = manifest.candidates.map((c) => ({
        id: c.id,
        contentDigest: c.contentDigest,
        state: "approved",
        reason: "manifest-approved",
        attempts: 0,
        inFlightAttempt: null,
        evidence: null,
        updatedAt: at,
      }));

      const body = {
        journalVersion: JOURNAL_VERSION,
        manifestVersion: MANIFEST_VERSION,
        operationId: manifest.operationId,
        accountScope: uid,
        storageGeneration: gen,
        status: "approved",
        createdAt: at,
        updatedAt: at,
        completedAt: null,
        usedAttemptIds: [],
        manifest: clone(manifest),
        items,
      };

      return sealPrecheckAndPersist({
        uid,
        storage,
        writeStorage,
        body,
        expectedRawBefore: null,
        authority,
      });
    });
  }

  async function reloadJournal(options = {}) {
    assertNoVerifierOverrides(options);
    const {
      uid,
      at,
      storage,
      writeStorage = (k, v) => storage.setItem(k, v),
      ownership = {},
      coordination = {},
      settlement = {},
    } = options;
    if (typeof at !== "string" || !Number.isFinite(Date.parse(at))) fail("Valid ISO timestamp required");

    // Pin exact writer authority at entry WITHOUT parsing unverified raw disk snapshots or
    // trusting caller-supplied snapshots; required generation & suspension derive strictly
    // from the independently validated durable manifest & journal inside the lock.
    const authority = capturePinnedWriterSession(uid, { ownership, coordination, settlement });

    return withJournalLock(uid, locks, async () => {
      const { parsed: loaded, raw } = await parseAndValidateStoredJournal({
        uid,
        storage,
        liveAuthority: authority,
      });
      if (!loaded) return null;

      let changed = false;
      const nextItems = loaded.items.map((item) => {
        if (item.state !== "in-flight") return clone(item);
        changed = true;
        return {
          ...clone(item),
          state: "unresolved",
          reason: "interrupted-in-flight-on-reload",
          updatedAt: at,
        };
      });

      if (!changed) {
        authority.assertStillValid();
        return loaded;
      }

      const { journalDigest: _discarded, ...loadedWithoutDigest } = loaded;
      const body = {
        ...clone(loadedWithoutDigest),
        items: nextItems,
        status: deriveJournalStatus(nextItems, loaded.completedAt),
        updatedAt: at,
      };

      return sealPrecheckAndPersist({
        uid,
        storage,
        writeStorage,
        body,
        expectedRawBefore: raw,
        authority,
      });
    });
  }

function assertCallerJournalMetadataMatches(persisted, callerJournal) {
  if (
    persisted.operationId !== callerJournal.operationId ||
    persisted.accountScope !== callerJournal.accountScope ||
    persisted.storageGeneration !== callerJournal.storageGeneration ||
    persisted.manifest.storageGeneration !== callerJournal.manifest?.storageGeneration ||
    canonicalJSON(persisted.manifest.suspension) !== canonicalJSON(callerJournal.manifest?.suspension)
  ) {
    fail("Caller journal snapshot disagrees with persisted authority metadata");
  }
}

function freezeVerificationInputs(observation, proof) {
  const capturedObservation = object(observation) ? deepFreeze(clone(observation)) : observation;
  const capturedProof = proof === undefined || proof === null
    ? null
    : (object(proof) ? deepFreeze(clone(proof)) : proof);
  return { capturedObservation, capturedProof };
}

  async function assertDispatchEligible(options = {}) {
    assertNoVerifierOverrides(options);
    const { uid, journal, storage, ownership = {}, coordination = {}, settlement = {} } = options;
    if (!object(journal)) fail("Valid recovery journal required");

    // Derive required generation & suspension ONLY from validated durable state inside lock!
    const authority = capturePinnedWriterSession(uid, { ownership, coordination, settlement });

    return withJournalLock(uid, locks, async () => {
      const { parsed: persisted } = await parseAndValidateStoredJournal({
        uid,
        storage,
        liveAuthority: authority,
      });
      if (!persisted || persisted.journalDigest !== journal.journalDigest) {
        fail("Recovery journal is not durably synchronized with storage");
      }
      assertCallerJournalMetadataMatches(persisted, journal);
      if (persisted.status === "complete") fail("Recovery journal is complete and immutable");
      if (persisted.items.some((i) => i.state === "unresolved" || i.state === "in-flight")) {
        fail("Unresolved or interrupted operations must be reconciled before resuming dispatch");
      }
      authority.assertStillValid();
      return persisted;
    });
  }

  async function runSerializedMutation({
    journal,
    uid,
    at,
    storage,
    writeStorage,
    ownership,
    coordination,
    settlement,
    completedAt = null,
    transform,
  }) {
    if (!object(journal)) fail("Valid recovery journal required");
    if (typeof at !== "string" || !Number.isFinite(Date.parse(at))) fail("Valid ISO timestamp required");

    // B03-R1 + Persisted authority binding: capture exact writer synchronously at entry,
    // then bind required generation & suspension strictly from validated durable state inside lock.
    const authority = capturePinnedWriterSession(uid, { ownership, coordination, settlement });

    return withJournalLock(uid, locks, async () => {
      const { parsed: verified, raw } = await parseAndValidateStoredJournal({
        uid,
        storage,
        liveAuthority: authority,
      });
      if (!verified || verified.journalDigest !== journal.journalDigest) {
        fail("Stale or superseded recovery journal predecessor");
      }
      assertCallerJournalMetadataMatches(verified, journal);
      if (verified.status === "complete") {
        fail("Recovery journal is complete and immutable");
      }

      const nextItems = clone(verified.items);
      const nextUsedAttempts = [...verified.usedAttemptIds];
      const nextCompletedAt = completedAt ?? verified.completedAt ?? null;

      await transform({
        verified,
        items: nextItems,
        usedAttemptIds: nextUsedAttempts,
      });

      const body = {
        journalVersion: JOURNAL_VERSION,
        manifestVersion: MANIFEST_VERSION,
        operationId: verified.operationId,
        accountScope: verified.accountScope,
        storageGeneration: verified.storageGeneration,
        status: deriveJournalStatus(nextItems, nextCompletedAt),
        createdAt: verified.createdAt,
        updatedAt: at,
        completedAt: nextCompletedAt,
        usedAttemptIds: nextUsedAttempts,
        manifest: clone(verified.manifest),
        items: nextItems,
      };

      return sealPrecheckAndPersist({
        uid,
        storage,
        writeStorage,
        body,
        expectedRawBefore: raw,
        authority,
      });
    });
  }

  function applyTransition(
    entry,
    toState,
    { at, reason, inFlightAttempt = entry.inFlightAttempt, evidence = entry.evidence, incrementAttempts = false },
  ) {
    const allowed = VALID_ITEM_TRANSITIONS[entry.state];
    if (!allowed || !allowed.has(toState)) {
      fail(`Invalid recovery state transition: ${entry.state} -> ${toState} (${entry.id})`);
    }
    return {
      ...entry,
      state: toState,
      reason,
      attempts: incrementAttempts ? entry.attempts + 1 : entry.attempts,
      inFlightAttempt,
      evidence,
      updatedAt: at,
    };
  }

  async function queueApproved(options = {}) {
    assertNoVerifierOverrides(options);
    const { journal, uid, at, storage, writeStorage = (k, v) => storage.setItem(k, v), ownership, coordination, settlement } = options;
    return runSerializedMutation({
      journal, uid, at, storage, writeStorage, ownership, coordination, settlement,
      transform: async ({ verified, items }) => {
        if (verified.items.some((e) => e.state === "unresolved" || e.state === "in-flight")) {
          fail("Reconcile uncertain operations before queuing dispatch");
        }
        for (let i = 0; i < items.length; i++) {
          if (items[i].state === "approved") {
            items[i] = applyTransition(items[i], "pending", { at, reason: "queued-for-dispatch" });
          }
        }
      },
    });
  }

  async function markInFlight(options = {}) {
    assertNoVerifierOverrides(options);
    const { journal, id, attemptId, uid, at, storage, writeStorage = (k, v) => storage.setItem(k, v), ownership, coordination, settlement } = options;
    if (typeof attemptId !== "string" || !attemptId.trim()) fail("Unique attemptId required for in-flight transition");
    const cleanAttempt = attemptId.trim();

    return runSerializedMutation({
      journal, uid, at, storage, writeStorage, ownership, coordination, settlement,
      transform: async ({ verified, items, usedAttemptIds }) => {
        if (verified.items.some((e) => e.state === "unresolved" || e.state === "in-flight")) {
          fail("Reconcile unresolved or active in-flight operations before starting another attempt");
        }
        if (usedAttemptIds.includes(cleanAttempt)) {
          fail(`Attempt ID already used: ${cleanAttempt}`);
        }
        const idx = items.findIndex((i) => i.id === id);
        if (idx < 0) fail(`Unknown candidate id: ${id}`);
        const cur = items[idx];
        const nextAttempt = {
          operationId: verified.operationId,
          attemptId: cleanAttempt,
          sequence: cur.attempts + 1,
          startedAt: at,
        };
        usedAttemptIds.push(cleanAttempt);
        items[idx] = applyTransition(cur, "in-flight", {
          at,
          reason: "dispatch-in-flight",
          incrementAttempts: true,
          inFlightAttempt: nextAttempt,
        });
      },
    });
  }

  async function recordOutcome(options = {}) {
    assertNoVerifierOverrides(options);
    const {
      journal,
      id,
      outcome,
      reason = "",
      attemptId,
      observation,
      proof,
      uid,
      at,
      storage,
      writeStorage = (k, v) => storage.setItem(k, v),
      ownership,
      coordination,
      settlement,
    } = options;

    const { capturedObservation, capturedProof } = freezeVerificationInputs(observation, proof);

    return runSerializedMutation({
      journal, uid, at, storage, writeStorage, ownership, coordination, settlement,
      transform: async ({ verified, items }) => {
        const idx = items.findIndex((i) => i.id === id);
        if (idx < 0) fail(`Unknown candidate id: ${id}`);
        const cur = items[idx];
        if (cur.state !== "in-flight") {
          fail(`Direct outcome recording requires in-flight state (found ${cur.state}); reconcile unresolved entries via reconciliation`);
        }
        if (!cur.inFlightAttempt || cur.inFlightAttempt.attemptId !== attemptId) {
          fail(`Attempt identity mismatch for ${id}`);
        }

        if (outcome === "confirmed") {
          assertCompleteAuthoritativeObservation(capturedObservation);
          if (!capturedObservation.serverNode || capturedObservation.serverMarker !== null) {
            fail("Creation confirmation requires observed destination node and absence of deletion markers");
          }
          const observedDigest = await sha256(clone(capturedObservation.serverNode));
          if (observedDigest !== cur.contentDigest) {
            fail("Observed server node digest does not match manifest candidate");
          }
          const ok = await evidenceVerifier({
            kind: "creation-confirmed",
            uid,
            operationId: verified.operationId,
            id,
            attemptId,
            contentDigest: cur.contentDigest,
            observation: capturedObservation,
            proof: capturedProof,
          });
          if (ok !== true) fail("Creation attestation verification rejected");

          items[idx] = applyTransition(cur, "confirmed", {
            at,
            reason: reason || "created-and-confirmed",
            inFlightAttempt: null,
            evidence: {
              operationId: verified.operationId,
              attemptId,
              sequence: cur.attempts,
              contentDigest: cur.contentDigest,
              confirmedAt: at,
              observation: clone(capturedObservation),
              proof: capturedProof === null ? null : clone(capturedProof),
            },
          });
        } else if (outcome === "skipped") {
          assertCompleteAuthoritativeObservation(capturedObservation);
          if (!capturedObservation.serverMarker && !capturedObservation.serverNode) {
            fail("Skipping an in-flight addition requires observed pre-existing node or deletion marker");
          }
          if (capturedObservation.serverMarker !== null && own(capturedObservation.serverMarker, "id") && capturedObservation.serverMarker.id !== id) {
            fail("Skip observation deletion marker ID mismatch");
          }
          if (capturedObservation.serverMarker === null && capturedObservation.serverNode !== null && own(capturedObservation.serverNode, "id") && capturedObservation.serverNode.id !== id) {
            fail("Skip observation node ID mismatch");
          }
          const skipReason = capturedObservation.serverMarker ? "deletion-marker-present" : "already-exists-on-destination";
          const ok = await evidenceVerifier({
            kind: "skip-verified",
            uid,
            operationId: verified.operationId,
            id,
            attemptId,
            contentDigest: cur.contentDigest,
            skipReason,
            observation: capturedObservation,
            proof: capturedProof,
          });
          if (ok !== true) fail("Skip destination evidence verification rejected");

          items[idx] = applyTransition(cur, "skipped", {
            at,
            reason: reason || skipReason,
            inFlightAttempt: null,
            evidence: {
              operationId: verified.operationId,
              attemptId,
              sequence: cur.attempts,
              contentDigest: cur.contentDigest,
              skipReason,
              observation: clone(capturedObservation),
              proof: capturedProof === null ? null : clone(capturedProof),
              skippedAt: at,
            },
          });
        } else if (outcome === "unresolved") {
          items[idx] = applyTransition(cur, "unresolved", {
            at,
            reason: reason || "uncertain-outcome",
          });
        } else {
          fail(`Invalid candidate outcome: ${outcome}`);
        }
      },
    });
  }

  async function reconcileUnresolved(options = {}) {
    assertNoVerifierOverrides(options);
    const {
      journal,
      id,
      observation,
      proof,
      uid,
      at,
      storage,
      writeStorage = (k, v) => storage.setItem(k, v),
      ownership,
      coordination,
      settlement,
    } = options;

    const { capturedObservation, capturedProof } = freezeVerificationInputs(observation, proof);
    assertCompleteAuthoritativeObservation(capturedObservation);

    return runSerializedMutation({
      journal, uid, at, storage, writeStorage, ownership, coordination, settlement,
      transform: async ({ verified, items }) => {
        const idx = items.findIndex((i) => i.id === id);
        if (idx < 0) fail(`Unknown candidate id: ${id}`);
        const cur = items[idx];
        if (cur.state !== "unresolved") {
          fail(`Invalid state for reconciliation: ${cur.state}`);
        }
        const attempt = cur.inFlightAttempt;
        if (!attempt) fail(`Missing attempt metadata for unresolved item ${id}`);

        if (capturedObservation.serverMarker !== null) {
          const skipReason = "deletion-marker-present";
          const markerMatches = !own(capturedObservation.serverMarker, "id") || capturedObservation.serverMarker.id === id;
          const skipVerified =
            markerMatches &&
            (await evidenceVerifier({
              kind: "skip-verified",
              uid,
              operationId: verified.operationId,
              id,
              attemptId: attempt.attemptId,
              contentDigest: cur.contentDigest,
              skipReason,
              observation: capturedObservation,
              proof: capturedProof,
            })) === true;

          if (skipVerified) {
            items[idx] = applyTransition(cur, "skipped", {
              at,
              reason: skipReason,
              inFlightAttempt: null,
              evidence: {
                operationId: verified.operationId,
                attemptId: attempt.attemptId,
                sequence: cur.attempts,
                contentDigest: cur.contentDigest,
                skipReason,
                observation: clone(capturedObservation),
                proof: capturedProof === null ? null : clone(capturedProof),
                skippedAt: at,
              },
            });
            return;
          }

          items[idx] = {
            ...cur,
            reason: markerMatches ? "deletion-marker-unproven-cannot-skip" : "unsupported-deletion-marker-observation",
            evidence: {
              reconciledAt: at,
              skipReason,
              skipVerified: false,
            },
            updatedAt: at,
          };
          return;
        }

        if (capturedObservation.serverNode === null) {
          const nonCommitOk =
            (await evidenceVerifier({
              kind: "definitive-non-commit",
              uid,
              operationId: verified.operationId,
              id,
              attemptId: attempt.attemptId,
              contentDigest: cur.contentDigest,
              observation: capturedObservation,
              proof: capturedProof,
            })) === true;

          if (nonCommitOk) {
            items[idx] = applyTransition(cur, "pending", {
              at,
              reason: "reconciled-definitive-non-commit",
              inFlightAttempt: null,
              evidence: {
                operationId: verified.operationId,
                lastNonCommittedAttemptId: attempt.attemptId,
                sequence: cur.attempts,
                observation: clone(capturedObservation),
                proof: capturedProof === null ? null : clone(capturedProof),
              },
            });
            return;
          }

          items[idx] = {
            ...cur,
            reason: "server-absence-unproven-cannot-retry",
            evidence: { reconciledAt: at, serverAbsent: true, nonCommitVerified: false },
            updatedAt: at,
          };
          return;
        }

        const computedDigest = await sha256(clone(capturedObservation.serverNode));
        const digestMatches = computedDigest === cur.contentDigest;
        const creationVerified =
          digestMatches &&
          (await evidenceVerifier({
            kind: "creation-confirmed",
            uid,
            operationId: verified.operationId,
            id,
            attemptId: attempt.attemptId,
            contentDigest: cur.contentDigest,
            observation: capturedObservation,
            proof: capturedProof,
          })) === true;

        if (creationVerified) {
          items[idx] = applyTransition(cur, "confirmed", {
            at,
            reason: "reconciled-proven-creation",
            inFlightAttempt: null,
            evidence: {
              operationId: verified.operationId,
              attemptId: attempt.attemptId,
              sequence: cur.attempts,
              contentDigest: cur.contentDigest,
              confirmedAt: at,
              observation: clone(capturedObservation),
              proof: capturedProof === null ? null : clone(capturedProof),
            },
          });
          return;
        }

        const skipReason = "already-exists-on-destination";
        const nodeMatches = !own(capturedObservation.serverNode, "id") || capturedObservation.serverNode.id === id;
        const skipVerified =
          nodeMatches &&
          (await evidenceVerifier({
            kind: "skip-verified",
            uid,
            operationId: verified.operationId,
            id,
            attemptId: attempt.attemptId,
            contentDigest: cur.contentDigest,
            skipReason,
            observation: capturedObservation,
            proof: capturedProof,
          })) === true;

        if (skipVerified) {
          items[idx] = applyTransition(cur, "skipped", {
            at,
            reason: skipReason,
            inFlightAttempt: null,
            evidence: {
              operationId: verified.operationId,
              attemptId: attempt.attemptId,
              sequence: cur.attempts,
              contentDigest: cur.contentDigest,
              skipReason,
              observation: clone(capturedObservation),
              proof: capturedProof === null ? null : clone(capturedProof),
              skippedAt: at,
            },
          });
          return;
        }

        items[idx] = {
          ...cur,
          reason: digestMatches ? "identical-server-content-unproven" : "existing-server-content-conflict",
          evidence: {
            reconciledAt: at,
            observedServerDigest: computedDigest,
            expectedDigest: cur.contentDigest,
          },
          updatedAt: at,
        };
      },
    });
  }

  async function completeJournal(options = {}) {
    assertNoVerifierOverrides(options);
    const { journal, uid, at, storage, writeStorage = (k, v) => storage.setItem(k, v), ownership, coordination, settlement } = options;
    return runSerializedMutation({
      journal, uid, at, storage, writeStorage, ownership, coordination, settlement,
      completedAt: at,
      transform: async ({ verified }) => {
        if (verified.items.some((i) => i.state !== "confirmed" && i.state !== "skipped")) {
          fail("Cannot complete recovery journal while pending, in-flight, or unresolved items remain");
        }
      },
    });
  }

  return Object.freeze({
    createManifest: manifestOps.createRecoveryManifest,
    verifyManifest: manifestOps.verifyRecoveryManifest,
    loadJournal,
    createJournal,
    reloadJournal,
    assertDispatchEligible,
    queueApproved,
    markInFlight,
    recordOutcome,
    reconcileUnresolved,
    completeJournal,
  });
}
