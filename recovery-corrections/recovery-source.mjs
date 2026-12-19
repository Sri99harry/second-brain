// Isolated server contract. No client route, signing key or publication authority.
import {canonicalJSON, createBackup, decodeBackup, sha256} from "../backup-corrections/backup-format.mjs";
import {deepFreeze, inspectSecrets} from "../backup-corrections/destination-capture.mjs";
import {recoveryDocumentIssue} from "./recovery-document.mjs";
import {RECOVERY_POLICY} from "./recovery-manifest.mjs";

const text = s => typeof s === "string" && s.length > 0 && s.trim() === s;
function requireEvidence(ok) {
  if (!ok) throw Error("Independent source provenance required");
}

// Bind only in a trusted host. The reader must resolve the authenticated
// principal, current operation grant and immutable export in one server read.
// Neither the file nor a client-selected digest is passed to the reader.
export function bindSourceProvenance({issuer, readServerEvidence}) {
  requireEvidence(text(issuer) && typeof readServerEvidence === "function");
  return async function prepareSourceClaim(operationId, backupInput) {
    requireEvidence(text(operationId));
    const file = await decodeBackup(backupInput);
    requireEvidence(file.version === 2 && file.verified && file.manifest.scope === "account" &&
      file.manifest.syncState === "settled" && !Object.hasOwn(file.data,"recovery"));

    const evidence = await readServerEvidence(operationId);
    requireEvidence(evidence);
    const {uid, grant, snapshot} = JSON.parse(canonicalJSON(evidence));
    requireEvidence(text(uid) && grant?.uid === uid && grant.operationId === operationId &&
      grant.active === true && grant.policy === RECOVERY_POLICY &&
      snapshot?.uid === uid && snapshot.atomic === true && snapshot.nodesComplete === true &&
      snapshot.durableMarkerCoverage === "complete" && snapshot.fromCache === false &&
      snapshot.hasPendingWrites === false && grant.sourceDigest === file.integrity.digest);

    // Reconstruct the entire envelope, including non-candidates, marker history,
    // export identity, ordering and high-water. Never attest a client projection.
    const source = await createBackup({backupId:snapshot.backupId, exportedAt:snapshot.exportedAt,
      accountScope:uid, scope:"account", markerCoverage:"complete", syncState:"settled",
      data:snapshot.data});
    requireEvidence(source.integrity.digest === grant.sourceDigest &&
      inspectSecrets(source, "$.backup").length === 0);

    const ids = grant.candidateIds;
    requireEvidence(Array.isArray(ids) && ids.length && ids.every(text) && new Set(ids).size === ids.length);
    const nodes = new Map(source.data.nodes.map(node => [node.id, node]));
    const marked = new Set(source.data.deletionMarkers.map(marker => marker.id));
    const candidateDigests = Object.create(null);
    for (const id of ids.sort()) {
      const node = nodes.get(id);
      requireEvidence(node && !marked.has(id) && !recoveryDocumentIssue(node));
      candidateDigests[id] = await sha256(node);
    }
    return deepFreeze({domain:"second-brain/recovery/v1", policy:RECOVERY_POLICY,
      issuer, uid, operationId, sourceDigest:source.integrity.digest,
      kind:"verified-source", candidateIds:ids, candidateDigests});
  };
}
