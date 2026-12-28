import {withRecoveryAuthority} from "./recovery-authority.mjs";

export function assertRecoveryReady(snapshot) {
  const s = snapshot.inspect(), p = s?.pending;
  const emptyList = v => Array.isArray(v) && v.length === 0;
  const emptyMap = v => !!v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 0;
  if (s?.storageError !== false || s.updateRequired !== false ||
      !Array.isArray(s.nodes) || !Array.isArray(s.deletionMarkers) ||
      ![s.stagedIds,s.drafts,s.failures,s.quarantined,p?.deletedIds,p?.pendingUpsertIds].every(emptyList) ||
      ![s.restorationReceipts,p?.deletionOps,p?.restorations,p?.restorationRevisions,p?.conflicts].every(emptyMap))
    throw Error("Unresolved local recovery state");
  if (!snapshot.matches()) throw Error("Local state changed");
}

// The host owns these capabilities. No caller-provided flags establish
// ownership, retirement or settlement. No publication is performed here.
export async function withControlledRecoveryHandoff(host, task) {
  const {uid, current, readOwnerRaw, verifyLegacyRetirement, suspend, settle,
    captureSnapshot, captureSettlement, canRelease, releaseWriter, waitForRelease,
    coordination, abortSuspension} = host;
  if (!uid || typeof current !== "function" || current() !== true ||
      typeof task !== "function" || typeof verifyLegacyRetirement !== "function")
    throw Error("Verified recovery host required");
  // Check before disturbing the ordinary session and again under the lock.
  if (await verifyLegacyRetirement() !== true || current() !== true)
    throw Error("Legacy retirement unverified");
  let suspension, released = false;
  try {
    const generation = coordination.generation();
    if (!Number.isSafeInteger(generation) || generation < 0) throw Error("Uncertain storage generation");
    const raw = readOwnerRaw();
    const grant = JSON.parse(raw);
    if (grant?.version !== 1 || grant.state !== "owned" || grant.uid !== uid)
      throw Error("Verified recovery ownership required");
    const assertCurrent = () => {
      if (current() !== true || readOwnerRaw() !== raw || coordination.generation() !== generation) throw Error("Recovery ownership expired");
    };
    assertCurrent();
    // Reject known blockers before creating a suspension or closing the writer.
    const settlement = captureSettlement();
    if (settlement.suspensions(uid).length !== 0 || settlement.active(uid) !== 0 || settlement.hasEvidence(uid) !== false)
      throw Error("Independent suspension or unresolved synchronization");
    const snapshot = captureSnapshot();
    assertRecoveryReady(snapshot);
    assertCurrent();
    suspension = {...suspend(), uid};
    const result = await settle();
    assertCurrent();
    if (result?.settled !== true || !canRelease()) throw Error("Recovery handoff not settled");
    const ids = settlement.suspensions(uid);
    if (!settlement.ownsSuspension(uid,suspension) || ids.length !== 1 || ids[0] !== suspension.id ||
        settlement.active(uid) !== 0 || settlement.hasEvidence(uid) !== false)
      throw Error("Independent suspension or unresolved synchronization");
    assertRecoveryReady(snapshot);
    assertCurrent();
    // Closing the ordinary writer is synchronous. Never wait for the
    // exclusive lock while holding the ordinary writer lease.
    releaseWriter();
    released = true;
    await waitForRelease();
    assertCurrent();
    return await withRecoveryAuthority({uid,
      ownershipSession:{uid,current:()=>{ try { assertCurrent(); return true; } catch { return false; } },readOwnerRaw},
      coordination,settlement,suspension,verifyLegacyRetirement,
      inspectLocalState:()=>{ assertCurrent(); return snapshot.inspect(); }
    }, async scope => {
      assertCurrent();
      if (!snapshot.matches()) throw Error("Local state changed");
      return await task(scope);
    });
  } finally {
    // Only the matching request may be released while ordinary ownership
    // still exists. After handoff, leave it durable for reviewed recovery.
    if (suspension && !released && current() === true) await abortSuspension(suspension);
  }
}
