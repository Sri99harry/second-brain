import {createHash,KeyObject,verify} from "node:crypto";
import {canonicalJSON} from "../backup-corrections/backup-format.mjs";
import {backendFields} from "./backend-contracts.mjs";
import {recoveryDocumentIssue} from "./recovery-document.mjs";

export const digest=x=>createHash("sha256").update(canonicalJSON(x)).digest("hex");
function check(ok) {
  if (!ok) throw Error("Registered export evidence required");
}
export function verifySignature(key,claim,signature) {
  check(typeof signature==="string" && /^[a-f0-9]{128}$/.test(signature) &&
    verify("sha256",Buffer.from(canonicalJSON(claim)),{key:KeyObject.from(key),
      dsaEncoding:"ieee-p1363"},Buffer.from(signature,"hex")));
}
export function registration(uid,sourceDigest,origin,events) {
  return {domain:"second-brain/export-registration/v1",uid,sourceDigest,origin,
    coverage:"inception-through-read",nodesComplete:true,settled:true,
    count:events.length,eventsDigest:digest(events)};
}
export function verifyArchive(historyKey,uid,sourceDigest,account,{file,statement,signature}) {
  const {integrity,...body}=file;
  check(file.version===2 && file.manifest.accountScope===uid && integrity.algorithm==="SHA-256" &&
    integrity.digest===sourceDigest && digest(body)===sourceDigest && backendFields.count(statement.count) &&
    statement.count<=account.events.length && canonicalJSON(statement)===canonicalJSON(
      registration(uid,sourceDigest,account.state.origin,account.events.slice(0,statement.count))));
  verifySignature(historyKey,statement,signature);
  return {file,exportCount:statement.count};
}
export function approvedNode(publicKey,signed,expected,snapshot,{id,contentDigest}) {
  check(signed && digest(signed.claim)===digest(expected) && signed.claim.candidateIds.includes(id) &&
    signed.claim.candidateDigests[id]===contentDigest);
  verifySignature(publicKey,signed.claim,signed.signature);
  const node=snapshot.data.nodes.find(n=>n.id===id);
  check(node && !recoveryDocumentIssue(node) && digest(node)===contentDigest);
  return node;
}
