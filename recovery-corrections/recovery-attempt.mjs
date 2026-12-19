// Isolated claim preparation only. The trusted reader must return the grant,
// export and write-once transaction result together, never a later target read.
import {canonicalJSON, sha256, snapshotData} from "../backup-corrections/backup-format.mjs";
import {deepFreeze, inspectSecrets} from "../backup-corrections/destination-capture.mjs";
import {recoveryDocumentIssue} from "./recovery-document.mjs";
import {bindSourceProvenance} from "./recovery-source.mjs";
import {verifyMarkerLedger} from "./deletion-history.mjs";

const text = s => typeof s === "string" && s.length > 0 && s.trim() === s;
function check(ok) {
  if (!ok) throw Error("Immutable recovery attempt evidence required");
}

// One instance per pinned host operation. The in-memory pins detect inconsistent
// reads within this instance. Durable uniqueness must be enforced by the backend.
export function bindAttemptProvenance({issuer, uid, operationId, sourceDigest,
  storageGeneration, backupInput, readServerEvidence}) {
  check([issuer,uid,operationId].every(text) && typeof readServerEvidence === "function" &&
    Number.isSafeInteger(storageGeneration) && storageGeneration >= 0);
  const backup = typeof backupInput === "string" ? backupInput : canonicalJSON(backupInput);
  const pins = new Map();
  let pinnedSource;
  return async function prepareAttemptClaim(attemptId) {
    check(text(attemptId));
    const evidence = JSON.parse(canonicalJSON(await readServerEvidence(operationId,attemptId)));
    const {grant,attempt} = evidence ?? {};
    check(grant?.storageGeneration === storageGeneration && attempt?.storageGeneration === storageGeneration &&
      attempt.uid === uid && attempt.operationId === operationId && attempt.attemptId === attemptId &&
      attempt.sourceDigest === sourceDigest && attempt.atomic === true && attempt.closed === true &&
      attempt.immutable === true && attempt.fromCache === false && attempt.hasPendingWrites === false &&
      attempt.durableMarkerCoverage === "complete" && attempt.lateCommitFenced === true);
    const prepare = bindSourceProvenance({issuer,readServerEvidence:async()=>evidence});
    const source = await prepare(operationId,backup);
    const {id,contentDigest,before,after,result} = attempt;
    check(source.uid === uid && source.sourceDigest === sourceDigest &&
      source.candidateIds.includes(id) && source.candidateDigests[id] === contentDigest);

    // Both images come from the same closed transaction. Explicit nulls
    // distinguish observed absence from an omitted node or marker.
    for (const image of [before,after]) {
      check(image && canonicalJSON(Object.keys(image).sort()) === '["marker","node"]' &&
        !inspectSecrets(image,"$.attempt").length);
      if (image.node !== null) check(image.node?.id === id && !recoveryDocumentIssue(image.node));
      if (image.marker !== null) {
        check(image.marker?.id === id);
        const revisions=image.marker.revisions;
        if (revisions?.[0]?.action==="deleted" && revisions?.[1]?.action==="deleted") {
          // M01 omits the legacy restoration when materializing revisions.
          // Require the exact marker at the attempt cut in the retained ledger.
          // The backend independently verifies the signed full log before signing.
          const {events,attemptCount}=evidence.history ?? {};
          check(Array.isArray(events) && Number.isSafeInteger(attemptCount) &&
            attemptCount>0 && attemptCount<=events.length);
          verifyMarkerLedger(events.slice(0,attemptCount).filter(m=>m.id===id),[image.marker]);
        } else {
          snapshotData({...evidence.snapshot.data,nodes:[],deletionMarkers:[image.marker]});
        }
      }
    }
    const {node,marker} = after;
    const observation = {authoritative:true,nodeObserved:true,markerObserved:true,
      serverNode:node,serverMarker:marker};
    const claim = {domain:source.domain,policy:source.policy,issuer,uid,operationId,sourceDigest,
      id,attemptId,contentDigest,observation,attemptClosed:true};
    if (result === "created") {
      check(!before.node && !before.marker && node && !marker && await sha256(node) === contentDigest);
      claim.kind = "creation-confirmed";
    } else {
      check(canonicalJSON(before) === canonicalJSON(after));
      if (result === "skipped") {
        check(node || marker);
        claim.kind = "skip-verified";
        claim.skipReason = marker ? "deletion-marker-present" : "already-exists-on-destination";
      } else {
        check(result === "cancelled" && !node && !marker);
        claim.kind = "definitive-non-commit";
      }
    }
    const scope = await sha256(source);
    const fingerprint = await sha256(attempt);
    check(!pinnedSource || pinnedSource === scope);
    check(!pins.has(attemptId) || pins.get(attemptId) === fingerprint);
    pinnedSource = scope;
    pins.set(attemptId,fingerprint);
    return deepFreeze(claim);
  };
}
