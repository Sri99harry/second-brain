// Local verification only. The authenticated host supplies the pinned issuer
// key and operation scope. Neither is selected by a backup or a journal.
import {canonicalJSON, sha256} from "../backup-corrections/backup-format.mjs";
import {createRecoveryCoordinator} from "./recovery-journal.mjs";

const text = value => typeof value === "string" && value.length > 0 && value === value.trim();
const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const copy = value => JSON.parse(canonicalJSON(value));
const algorithm = {name:"ECDSA", hash:"SHA-256"};

// One coordinator per operation. Reload verifies the persisted signature
// against the same pinned public key without asking for a new authorization.
export function createVerifiedRecoveryCoordinator({
  uid, operationId, sourceDigest, issuer, publicKey, sourceSignature, locks
} = {}) {
  if (![uid, operationId, issuer].every(text) || !digest(sourceDigest) ||
      publicKey?.type !== "public" || publicKey.algorithm?.name !== "ECDSA" ||
      publicKey.algorithm.namedCurve !== "P-256" || !publicKey.usages.includes("verify") ||
      typeof locks?.request !== "function") {
    throw Error("Trusted recovery scope, verification key and locks required");
  }
  const scope = {domain:"second-brain/recovery/v1", policy:"additions-only",
    issuer, uid, operationId, sourceDigest};

  async function verify(claim, signature) {
    // Web Crypto P-256 signatures are 64 raw bytes, encoded as lowercase hex.
    if (typeof signature !== "string" || !/^[a-f0-9]{128}$/.test(signature)) return false;
    const bytes = Uint8Array.from(signature.match(/../g), pair => parseInt(pair,16));
    const message = new TextEncoder().encode(canonicalJSON({...scope,...claim}));
    return crypto.subtle.verify(algorithm,publicKey,bytes,message);
  }

  async function sourceVerifier(request) {
    if (request.uid !== uid || request.operationId !== operationId ||
        request.sourceDigest !== sourceDigest) return null;
    const {manifestAuth} = request;
    const signature = manifestAuth ? manifestAuth.authorizationSignature : sourceSignature;
    if (manifestAuth && manifestAuth.authorizationIssuer !== issuer) return null;
    const candidateIds = copy(request.candidateIds);
    const candidateDigests = copy(request.candidateDigests);
    if (!candidateIds.length || !candidateIds.every(text) ||
        canonicalJSON(candidateIds) !== canonicalJSON(Object.keys(candidateDigests).sort()) ||
        !Object.values(candidateDigests).every(digest)) return null;
    const claim = {kind:"verified-source",candidateIds,candidateDigests};
    if (!await verify(claim,signature)) return null;
    return {...claim,issuer,uid,operationId,sourceDigest,signature};
  }

  async function evidenceVerifier(request) {
    const {kind,id,attemptId,contentDigest,skipReason,proof} = request;
    if (request.uid !== uid || request.operationId !== operationId ||
        !text(id) || !text(attemptId) || !digest(contentDigest) ||
        typeof proof !== "string") return false;
    const observation = copy(request.observation);
    const {serverNode:node,serverMarker:marker} = observation;
    if (observation.authoritative !== true || observation.nodeObserved !== true ||
        observation.markerObserved !== true || (node !== null && node?.id !== id) ||
        (marker !== null && marker?.id !== id)) return false;

    // A missing record alone never authorizes retry. The signer must have
    // closed this exact attempt against any later commit, including on skip.
    const claim = {kind,id,attemptId,contentDigest,observation,attemptClosed:true};
    switch (kind) {
      case "creation-confirmed":
        if (!node || marker || await sha256(node) !== contentDigest) return false;
        break;
      case "definitive-non-commit":
        if (node || marker) return false;
        break;
      case "skip-verified":
        if (!node && !marker) return false;
        claim.skipReason = marker ? "deletion-marker-present" : "already-exists-on-destination";
        if (skipReason !== claim.skipReason) return false;
        break;
      default: return false;
    }
    return verify(claim,proof);
  }

  return createRecoveryCoordinator({sourceVerifier,evidenceVerifier,locks});
}
