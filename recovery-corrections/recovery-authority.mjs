// Proposed Stage D host adapter. The current store does not yet expose the
// ownership handoff or exclusive read-only snapshot contracts required here.
const requireThat = (ok, message) => { if (!ok) throw Error(message); };

export async function withRecoveryAuthority({uid, ownershipSession, coordination, settlement,
  suspension, verifyLegacyRetirement, inspectLocalState} = {}, task) {
  requireThat(typeof uid === "string" && uid && ownershipSession?.uid === uid &&
    typeof ownershipSession.current === "function" && typeof ownershipSession.readOwnerRaw === "function" &&
    typeof coordination?.generation === "function" && typeof coordination.withExclusiveStorageAccess === "function" &&
    typeof settlement?.ownsSuspension === "function" && typeof settlement.suspensions === "function" &&
    typeof settlement.active === "function" && typeof settlement.hasEvidence === "function" &&
    typeof verifyLegacyRetirement === "function" && typeof inspectLocalState === "function" &&
    typeof task === "function", "Verified recovery host contracts required");
  const raw = ownershipSession.readOwnerRaw();
  let grant;
  try { grant = JSON.parse(raw); } catch { grant = null; }
  requireThat(grant?.version === 1 && grant.state === "owned" && grant.uid === uid &&
    ownershipSession.current() === true, "Verified recovery ownership required");
  const pinnedSuspension = JSON.parse(JSON.stringify(suspension));
  const ownerCurrent = () => {
    try { return ownershipSession.current() === true && ownershipSession.readOwnerRaw() === raw; }
    catch { return false; }
  };
  return coordination.withExclusiveStorageAccess(verifyLegacyRetirement, async exclusive => {
    let active = true;
    const generation = exclusive.generation;
    const current = () => {
      try {
        const ids = settlement.suspensions(uid);
        return active && ownerCurrent() && Number.isSafeInteger(generation) && generation >= 0 &&
          coordination.generation() === generation && settlement.ownsSuspension(uid,pinnedSuspension) === true &&
          Array.isArray(ids) && ids.length === 1 && ids[0] === pinnedSuspension.id &&
          settlement.active(uid) === 0 && settlement.hasEvidence(uid) === false;
      } catch { return false; }
    };
    const check = () => requireThat(current(), "Recovery authority expired");
    try {
      check();
      const ownership = {hasLocalOwner:u=>u===uid && current(),
        captureLocalOwner:u=>{ check(); requireThat(u===uid,"Account mismatch"); return current; },
        readOwnerRaw:()=>{ check(); return raw; }};
      const writer = Object.freeze({generation,current});
      const scopedCoordination = {generation:()=>coordination.generation(),exclusiveWriter:writer};
      const scopedSettlement = {
        ownsSuspension:(u,s)=>u===uid && current() && settlement.ownsSuspension(u,s),
        suspensions:u=>{ check(); requireThat(u===uid,"Account mismatch"); return settlement.suspensions(u); },
        active:u=>{ check(); requireThat(u===uid,"Account mismatch"); return settlement.active(u); },
        hasEvidence:u=>{ check(); requireThat(u===uid,"Account mismatch"); return settlement.hasEvidence(u); }
      };
      const isLocallyClear = (u,id) => {
        if (u !== uid || !current()) return false;
        const s = inspectLocalState(uid);
        const p = s?.pending;
        const empty = v => v && typeof v === "object" && Object.keys(v).length === 0;
        // Conservative until the host supplies finer-grained verified evidence.
        const clear = s?.markerCoverage === "verified" && s?.storageError === false && s.updateRequired === false &&
          Array.isArray(s.nodes) && !s.nodes.some(n=>n.id===id) &&
          Array.isArray(s.deletionMarkers) && !s.deletionMarkers.some(m=>m.id===id) &&
          Array.isArray(s.stagedIds) && !s.stagedIds.length &&
          Array.isArray(s.drafts) && !s.drafts.length &&
          s.restorationReceipts && Object.keys(s.restorationReceipts).length === 0 &&
          Array.isArray(s.failures) && !s.failures.length &&
          Array.isArray(s.quarantined) && !s.quarantined.length &&
          Array.isArray(p?.deletedIds) && !p.deletedIds.length &&
          Array.isArray(p?.pendingUpsertIds) && !p.pendingUpsertIds.length &&
          [p.deletionOps,p.restorations,p.restorationRevisions,p.conflicts].every(empty);
        return clear && current();
      };
      return await task({contracts:{ownership,coordination:scopedCoordination,settlement:scopedSettlement},
        isLocallyClear});
    } finally { active = false; }
  });
}
