// Isolated Stage 8J.5C coordinator. No Firebase initialization or production
// evidence provider is installed here. The host must own all capabilities.
import {canonicalJSON, sha256} from "../backup-corrections/backup-format.mjs";
import {capturePinnedWriterSession} from "./recovery-manifest.mjs";
import {recoveryJournalKey} from "./recovery-journal.mjs";
import {recoveryDocumentIssue} from "./recovery-document.mjs";

const clone = value => JSON.parse(canonicalJSON(value));
const equal = (a,b) => canonicalJSON(a) === canonicalJSON(b);
const requireThat = (condition, message) => { if (!condition) throw Error(message); };
const validId = value => typeof value === "string" && value.trim().length > 0;

function readSnapshot(snap, id) {
  requireThat(snap && typeof snap.exists === "function" &&
    snap.metadata?.fromCache === false && snap.metadata?.hasPendingWrites === false,
    "Authoritative transaction snapshot required");
  if (!snap.exists()) return null;
  const value = snap.data();
  requireThat(snap.id === id && value?.id === id, "Destination identity mismatch");
  return clone(value);
}

/**
 * Bind trusted host capabilities once. There is deliberately no default
 * transport, proof issuer, source verifier or publication UI.
 *
 * transport.runTransaction(uid, callback) must have Firestore SDK retry and
 * commit semantics; nodeRef/markerRef must address the same user's documents.
 * collectEvidence must obtain independently verifiable, attempt-bound proof.
 */
function buildRecoveryPublication({coordinator, contracts, storage, locks,
  transport, collectEvidence, isLocallyClear, supportedTypes} = {}) {
  requireThat(Array.isArray(supportedTypes) && supportedTypes.length > 0 &&
    supportedTypes.every(validId), "Live supported record types required");
  const types = Object.freeze([...supportedTypes]);
  requireThat(coordinator && ["loadJournal","reloadJournal","assertDispatchEligible",
    "markInFlight","recordOutcome","reconcileUnresolved"].every(k => typeof coordinator[k] === "function"),
    "Recovery coordinator required");
  requireThat(contracts?.ownership && contracts?.coordination && contracts?.settlement &&
    typeof contracts.settlement.suspensions === "function" &&
    typeof contracts.settlement.active === "function" &&
    typeof contracts.settlement.hasEvidence === "function", "Live recovery contracts required");
  requireThat(typeof storage?.getItem === "function" && typeof locks?.request === "function",
    "Durable storage and cross-context lock required");
  requireThat(transport && ["runTransaction","nodeRef","markerRef"].every(k => typeof transport[k] === "function")
    && typeof collectEvidence === "function" && typeof isLocallyClear === "function",
    "Trusted transaction, evidence and local-state capabilities required");

  const {ownership,coordination,settlement} = contracts;
  const common = {storage,ownership,coordination,settlement};
  const liveContracts = {ownership,coordination,settlement};

  function checkSuspension(uid, authority) {
    authority.assertStillValid();
    const ids = settlement.suspensions(uid);
    requireThat(Array.isArray(ids) && ids.length === 1 && ids[0] === authority.suspension.id &&
      settlement.active(uid) === 0 && settlement.hasEvidence(uid) === false,
      "Independent settlement or unresolved synchronization blocks recovery");
  }

  async function bindJournal(uid, authority) {
    const journal = await coordinator.loadJournal({uid,storage});
    requireThat(journal && journal.accountScope === uid, "Verified recovery journal required");
    authority.bindToPersisted({storageGeneration:journal.storageGeneration,
      suspension:journal.manifest.suspension});
    checkSuspension(uid,authority);
    return journal;
  }

  function assertDisk(uid, journal, authority) {
    checkSuspension(uid,authority);
    requireThat(storage.getItem(recoveryJournalKey(uid)) === canonicalJSON(journal),
      "Recovery journal changed");
  }

  async function exclusive(uid, fn) {
    requireThat(validId(uid), "Account identity required");
    // Pin before waiting for the lock or any asynchronous work.
    const authority = capturePinnedWriterSession(uid,liveContracts);
    return locks.request("second-brain-recovery-publication-v1:" + encodeURIComponent(uid),
      {mode:"exclusive",ifAvailable:true}, async lock => {
        requireThat(lock, "Recovery publication already active");
        return fn(authority);
      });
  }

  async function publish({uid,id,attemptId,at} = {}) {
    requireThat(validId(id) && validId(attemptId) && attemptId === attemptId.trim() && Number.isFinite(Date.parse(at)),
      "Candidate, attempt and timestamp required");
    return exclusive(uid,async authority => {
      const loaded = await bindJournal(uid,authority);
      const journal = await coordinator.assertDispatchEligible({...common,uid,journal:loaded});
      const item = journal.items.find(x => x.id === id);
      const candidate = journal.manifest.candidates.find(x => x.id === id);
      requireThat(item?.state === "pending" && candidate && item.contentDigest === candidate.contentDigest,
        "Pending manifest candidate required");
      const node = clone(candidate.node);
      requireThat(node.id === id && await sha256(node) === item.contentDigest, "Candidate digest mismatch");
      // Preview validation can supply defaults for legacy records. Publication
      // must validate the exact authorized bytes without those defaults.
      requireThat(types.includes(node.type) && !recoveryDocumentIssue(node), "Authorized publication document is invalid");
      assertDisk(uid,journal,authority);
      requireThat(isLocallyClear(uid,id) === true, "Local record or pending operation blocks recovery");
      // This durable transition must precede even the first SDK transaction.
      const flight = await coordinator.markInFlight({...common,uid,journal,id,attemptId,at});
      assertDisk(uid,flight,authority);
      const active = flight.items.find(x => x.id === id)?.inFlightAttempt;
      requireThat(active?.operationId === flight.operationId && active.attemptId === attemptId,
        "Durable attempt identity mismatch");

      try {
        const dispatchIdentity = Object.freeze({uid,operationId:flight.operationId,id,attemptId,
          sequence:active.sequence,storageGeneration:authority.storageGeneration,
          suspension:Object.freeze(authority.suspension),writer:authority.pinnedWriter});
        const decision = await transport.runTransaction(uid,async tx => {
          // The SDK may invoke this callback repeatedly. Every attempt rereads
          // BOTH documents and rechecks authority before proposing a write.
          assertDisk(uid,flight,authority);
          requireThat(isLocallyClear(uid,id) === true, "Local state changed");
          const markerRef = transport.markerRef(uid,id);
          const nodeRef = transport.nodeRef(uid,id);
          const marker = readSnapshot(await tx.get(markerRef),id);
          assertDisk(uid,flight,authority);
          const existing = readSnapshot(await tx.get(nodeRef),id);
          assertDisk(uid,flight,authority);
          requireThat(isLocallyClear(uid,id) === true, "Local state changed");
          if (marker !== null || existing !== null) return "skipped";
          // No marker is written, including for superseded history.
          tx.set(nodeRef,clone(node));
          return "confirmed";
        },dispatchIdentity);
        assertDisk(uid,flight,authority);
        requireThat(decision === "confirmed" || decision === "skipped", "Invalid transaction result");
        const evidence = await collectEvidence({kind:decision === "confirmed" ? "creation-confirmed" : "skip-verified",
          uid,operationId:flight.operationId,id,attemptId,contentDigest:item.contentDigest,
          storageGeneration:authority.storageGeneration,suspension:authority.suspension,writer:authority.pinnedWriter});
        assertDisk(uid,flight,authority);
        requireThat(evidence && evidence.proof != null, "Independent outcome proof unavailable");
        const updated = await coordinator.recordOutcome({...common,uid,journal:flight,id,attemptId,at,
          outcome:decision,observation:evidence.observation,proof:evidence.proof});
        return {state:updated.items.find(x => x.id === id).state,journal:updated};
      } catch {
        // A rejected SDK promise can follow a commit. Never infer non-commit.
        // If authority or durable storage was lost, leave in-flight for reload.
        assertDisk(uid,flight,authority);
        const updated = await coordinator.recordOutcome({...common,uid,journal:flight,id,attemptId,at,
          outcome:"unresolved",reason:"transaction-outcome-unproven"});
        return {state:"unresolved",journal:updated};
      }
    });
  }

  async function reconcile({uid,id,at} = {}) {
    requireThat(validId(id) && Number.isFinite(Date.parse(at)), "Candidate and timestamp required");
    return exclusive(uid,async authority => {
      await bindJournal(uid,authority);
      const journal = await coordinator.reloadJournal({...common,uid,at});
      assertDisk(uid,journal,authority);
      const item = journal.items.find(x => x.id === id);
      requireThat(item?.state === "unresolved" && item.inFlightAttempt, "Unresolved attempt required");
      const evidence = await collectEvidence({kind:"reconcile",uid,operationId:journal.operationId,
        id,attemptId:item.inFlightAttempt.attemptId,contentDigest:item.contentDigest,
        storageGeneration:authority.storageGeneration,suspension:authority.suspension,writer:authority.pinnedWriter});
      assertDisk(uid,journal,authority);
      if (!evidence || !evidence.observation) return {state:"unresolved",journal};
      const updated = await coordinator.reconcileUnresolved({...common,uid,journal,id,at,
        observation:evidence.observation,proof:evidence.proof ?? null});
      return {state:updated.items.find(x => x.id === id).state,journal:updated};
    });
  }

  return Object.freeze({publish,reconcile});
}

// Stage 8J.5D: publication is deliberately unavailable until separately approved.
export function createRecoveryPublication() { throw Error("Recovery publication disabled"); }
