// Trusted host port only. No SDK initialization, credentials or fallback signer.
import {createHash,KeyObject} from "node:crypto";
import {canonicalJSON} from "../backup-corrections/backup-format.mjs";
import {backendFields} from "./backend-contracts.mjs";
import {RECOVERY_POLICY} from "./recovery-manifest.mjs";
import {verifySignature} from "./registry-evidence.mjs";

const {count,segment,recordId,detach,exact}=backendFields;
const versionPath=/^projects\/(?:[a-z][a-z0-9-]{4,28}[a-z0-9]|[1-9][0-9]*)\/locations\/[a-z0-9-]+\/keyRings\/[a-zA-Z0-9_-]{1,63}\/cryptoKeys\/[a-zA-Z0-9_-]{1,63}\/cryptoKeyVersions\/[1-9][0-9]*$/;
const isDigest=value=>typeof value==="string" && /^[0-9a-f]{64}$/.test(value);
const hash=bytes=>createHash("sha256").update(bytes).digest();
function check(ok) {
  if (!ok) throw Error("Approved Cloud KMS signing configuration required");
}

// The existing provenance readers authorize claims. Restrict this port to
// their exact v1 envelopes so it cannot sign unrelated domains or extra fields.
function claimFor(message,issuer) {
  const claim=JSON.parse(message.toString("utf8"));
  const scope=["domain","policy","issuer","uid","operationId","sourceDigest","kind"];
  check(message.equals(Buffer.from(canonicalJSON(claim))) && claim.issuer===issuer &&
    claim.domain==="second-brain/recovery/v1" && claim.policy===RECOVERY_POLICY &&
    segment(claim.uid) && segment(claim.operationId) && isDigest(claim.sourceDigest));
  if (claim.kind==="verified-source") {
    exact(claim,[...scope,"candidateIds","candidateDigests"]);
    const {candidateIds:ids,candidateDigests:digests}=claim;
    check(Array.isArray(ids) && ids.length && ids.every(id=>recordId(id) && isDigest(digests[id])) &&
      canonicalJSON(ids)===canonicalJSON(Object.keys(digests).sort()));
  } else {
    check(["creation-confirmed","skip-verified","definitive-non-commit"].includes(claim.kind));
    exact(claim,[...scope,"attemptId","id","contentDigest","observation","attemptClosed",
      ...(claim.kind==="skip-verified" ? ["skipReason"] : [])]);
    check(claim.attemptClosed===true && recordId(claim.id) && segment(claim.attemptId) &&
      isDigest(claim.contentDigest) && claim.observation.authoritative===true &&
      claim.observation.nodeObserved===true && claim.observation.markerObserved===true);
  }
  return claim;
}

// Cloud KMS uses CRC32C (Castagnoli) over the digest and returned DER bytes.
function crc32c(bytes) {
  let crc=-1;
  for (const byte of bytes) {
    crc^=byte;
    for (let i=0;i<8;i++) crc=(crc>>>1)^((crc&1) ? 0x82f63b78 : 0);
  }
  return (~crc)>>>0;
}

// P-256 has two positive, minimally encoded DER INTEGERs, each at most
// 32 magnitude bytes plus a possible leading sign byte. All lengths are short.
function rawSignature(der) {
  check(der.length>=8 && der.length<=72 && der[0]===0x30 && der[1]===der.length-2);
  let offset=2;
  const raw=Buffer.alloc(64);
  for (const end of [32,64]) {
    check(der[offset++]===2);
    const length=der[offset++];
    check(length>=1 && length<=33 && offset+length<=der.length && der[offset]<128);
    const start=offset;
    offset+=length;
    if (der[start]===0) check(length>1 && der[start+1]>=128);
    const magnitude=der.subarray(start+(der[start]===0 ? 1 : 0),offset);
    check(magnitude.length<=32);
    raw.set(magnitude,end-magnitude.length);
  }
  check(offset===der.length);
  return raw;
}

// readSigningApproval is a synchronous, protected host lookup, independent
// of operation grants. Rotate by constructing a new binding with new pins.
export function bindKmsSigning({client,issuer,publicKey,keyVersion,readSigningApproval,now=Date.now}={}) {
  check(typeof client?.asymmetricSign==="function" && typeof readSigningApproval==="function" &&
    typeof now==="function" && segment(issuer) && typeof keyVersion==="string" && versionPath.test(keyVersion) &&
    publicKey?.type==="public" && publicKey.algorithm?.name==="ECDSA" &&
    publicKey.algorithm.namedCurve==="P-256" && publicKey.usages.includes("verify"));
  const spki=KeyObject.from(publicKey).export({format:"der",type:"spki"});
  const fingerprint=hash(spki).toString("hex");
  function approval() {
    const record=detach(readSigningApproval());
    exact(record,["approved","issuer","keyVersion","algorithm","publicKeySha256","protectionLevel",
      "issuedAt","expiresAt"]);
    const time=now();
    check(record.approved===true && record.issuer===issuer && record.keyVersion===keyVersion &&
      record.algorithm==="EC_SIGN_P256_SHA256" && record.publicKeySha256===fingerprint &&
      ["HSM","SOFTWARE"].includes(record.protectionLevel) && count(time) &&
      count(record.issuedAt) && count(record.expiresAt) && record.issuedAt<=time && time<record.expiresAt);
    return record;
  }
  const pinned=approval();
  const current=()=>check(canonicalJSON(approval())===canonicalJSON(pinned));

  async function signMessage(input) {
    try {
      current();
      check(input instanceof Uint8Array);
      const message=Buffer.from(input);
      const claim=claimFor(message,issuer);
      const sha256=hash(message);
      const [result]=await client.asymmetricSign({name:keyVersion,digest:{sha256},
        digestCrc32c:{value:crc32c(sha256)}});
      check(result.name===keyVersion && result.protectionLevel===pinned.protectionLevel &&
        result.verifiedDigestCrc32c===true && result.signature instanceof Uint8Array);
      const der=Buffer.from(result.signature);
      // Protobuf Int64Value may carry a decimal string, number or Long.
      check(result.signatureCrc32c?.value?.toString()===String(crc32c(der)));
      const raw=rawSignature(der);
      verifySignature(publicKey,claim,raw.toString("hex"));
      current();
      return raw;
    } catch {
      throw Error("Cloud KMS signature unavailable");
    }
  }
  return Object.freeze({issuer,publicKey,signMessage});
}
