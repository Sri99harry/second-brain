// Local callable contracts only. No Firebase initialization or live routes.
import {canonicalJSON, sha256} from "../backup-corrections/backup-format.mjs";
import {deepFreeze} from "../backup-corrections/destination-capture.mjs";
import {RECOVERY_POLICY} from "./recovery-manifest.mjs";
import {bindSourceProvenance} from "./recovery-source.mjs";
import {bindAttemptProvenance} from "./recovery-attempt.mjs";
import {assessMigration} from "./deletion-history.mjs";
import {requireRetirement} from "./writer-migration.mjs";

const utf8 = new TextEncoder();
const text = s => typeof s === "string" && s.length > 0 && s === s.trim();
const segment = s => text(s) && s.isWellFormed() && !s.includes("/") &&
  s !== "." && s !== ".." && !/^__[\s\S]*__$/.test(s) && utf8.encode(s).length <= 1500;
const recordId = s => segment(s) && [...s].length <= 200;
const digest = s => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
const count = n => Number.isSafeInteger(n) && n >= 0;
const candidates = ids => Array.isArray(ids) && ids.length > 0 &&
  ids.every(recordId) && new Set(ids).size === ids.length;
const detach = x => deepFreeze(JSON.parse(canonicalJSON(x)));
function check(ok) {
  if (!ok) throw Error("Invalid recovery backend contract");
}
function exact(obj, fields) {
  check(obj && typeof obj === "object" && !Array.isArray(obj) &&
    Object.keys(obj).length === fields.length && fields.every(k => Object.hasOwn(obj,k)));
}

// Logical records are stored as a single unindexed canonical JSON string.
// Leave headroom for document names, field names and Firestore overhead.
function bounded(record) {
  check(utf8.encode(canonicalJSON(record)).length <= 900 * 1024);
}

export const backendFields = Object.freeze({segment,recordId,count,detach,exact,bounded});

export function protectedPaths(uid, operationId, sourceDigest, attemptId) {
  check(segment(uid) && segment(operationId) && digest(sourceDigest) &&
    (attemptId === undefined || segment(attemptId)));
  const owner = "recoveryOwners/" + uid;
  const grant = owner + "/operations/" + operationId;
  return Object.freeze({owner, grant, snapshot:owner + "/exports/" + sourceDigest,
    ...(attemptId === undefined ? {} : {attempt:grant + "/attempts/" + attemptId})});
}

// The host supplies Firebase callable context. Never deserialize auth from data.
const requests = new Map([
  ["registerExport", {}],
  ["getExport", {sourceDigest:digest}],
  ["requestGrant", {sourceDigest:digest,candidateIds:candidates,storageGeneration:count}],
  ["source", {operationId:segment,backupInput:text}],
  ["inspectOperation", {operationId:segment}],
  ["receipt", {operationId:segment,attemptId:segment,backupInput:text}],
  ...["create","cancel"].map(name => [name, {operationId:segment,attemptId:segment,
    id:recordId,contentDigest:digest}])
]);
export function parseRecoveryRequest(name, {auth,data} = {}) {
  const schema = requests.get(name);
  const uid = auth?.uid;
  check(schema && segment(uid));
  const input = detach(data);
  exact(input,Object.keys(schema));
  for (const [field,valid] of Object.entries(schema)) check(valid(input[field]));
  return Object.freeze({uid,...input});
}

// The trusted reader must resolve the current policy and retirement evidence
// independently and return one consistent view, including the active grant pin.
export async function validateOperationGrant(owner, grant, uid, operationId, now, retirement) {
  const verified=await verifyGrantFields(owner,grant,uid,operationId,now);
  requireRetirement(retirement,verified,now);
  return verified;
}

// Storage-independent portion only. Both stores must also verify retirement
// and the outbox in the transaction that authorizes the operation.
export async function verifyGrantFields(owner, grant, uid, operationId, now) {
  owner = detach(owner);
  grant = detach(grant);
  exact(owner,["uid","writerGeneration","policyVersion","retirementId","grantDigest"]);
  exact(grant,["uid","operationId","sourceDigest","candidateIds","storageGeneration",
    "writerGeneration","policy","policyVersion","retirementId","active","issuedAt","expiresAt"]);
  check(segment(uid) && segment(operationId) && owner.uid === uid && grant.uid === uid &&
    grant.operationId === operationId && grant.active === true && grant.policy === RECOVERY_POLICY &&
    count(grant.storageGeneration) && count(grant.writerGeneration) &&
    grant.writerGeneration === owner.writerGeneration && count(grant.policyVersion) &&
    grant.policyVersion === owner.policyVersion && segment(grant.retirementId) &&
    grant.retirementId === owner.retirementId && digest(grant.sourceDigest) &&
    candidates(grant.candidateIds) && count(now) && count(grant.issuedAt) &&
    count(grant.expiresAt) && grant.issuedAt <= now && now < grant.expiresAt);
  bounded(owner);
  bounded(grant);
  check(owner.grantDigest === await sha256(grant));
  return grant;
}

// signMessage receives canonical UTF-8 bytes and returns raw P-256 r || s.
// Only claims derived by the existing trusted readers can reach this port.
export function bindLocalEvidenceEndpoints({issuer,publicKey,signMessage,readAtomic,now,db,historyKey,retirementKey}) {
  const retirement={db,retirementKey,publicKey,historyKey};
  check(text(issuer) && publicKey?.type === "public" && publicKey.algorithm?.name === "ECDSA" &&
    publicKey.algorithm.namedCurve === "P-256" && publicKey.usages.includes("verify") &&
    [signMessage,readAtomic,now].every(fn => typeof fn === "function"));
  async function resolve(name, request) {
    const {uid,operationId,attemptId,backupInput} = parseRecoveryRequest(name,request);
    const receipt = name === "receipt";
    const challenge = crypto.randomUUID();
    const evidence = detach(await readAtomic(uid,operationId,attemptId,challenge));
    exact(evidence,receipt ? ["uid","owner","grant","snapshot","attempt","history"] :
      ["uid","owner","grant","snapshot","history"]);
    const {owner,grant,snapshot,attempt} = evidence;
    check(evidence.uid === uid);
    await validateOperationGrant(owner,grant,uid,operationId,now(),retirement);
    exact(snapshot,["uid","atomic","nodesComplete","durableMarkerCoverage","fromCache",
      "hasPendingWrites","backupId","exportedAt","data"]);
    bounded(snapshot);
    const readServerEvidence = async () => evidence;
    let claim;
    if (receipt) {
      exact(attempt,["uid","operationId","sourceDigest","storageGeneration","grantDigest",
        "attemptId","id","contentDigest","atomic","closed","immutable","lateCommitFenced",
        "durableMarkerCoverage","fromCache","hasPendingWrites","result","before","after"]);
      check(attempt.grantDigest === owner.grantDigest);
      bounded(attempt);
      claim = await bindAttemptProvenance({issuer,uid,operationId,sourceDigest:grant.sourceDigest,
        storageGeneration:grant.storageGeneration,backupInput,readServerEvidence})(attemptId);
    } else {
      claim = await bindSourceProvenance({issuer,readServerEvidence})(operationId,backupInput);
    }
    const migration = await assessMigration({db,historyKey,challenge,evidence});
    // A newly marked ID blocks source approval. Preserve truthful receipts
    // for prior outcomes, including marker skips, at their own historical cut.
    check(receipt || migration.eligible);
    const bytes = utf8.encode(canonicalJSON(claim));
    check(requireRetirement(retirement,grant,now())===migration.origin);
    const raw = await signMessage(bytes.slice());
    check(raw instanceof Uint8Array && raw.length === 64);
    const signature = new Uint8Array(raw);
    check(await crypto.subtle.verify({name:"ECDSA",hash:"SHA-256"},publicKey,signature,bytes));
    const finished = now();
    check(count(finished) && grant.issuedAt <= finished && finished < grant.expiresAt);
    check(requireRetirement(retirement,grant,finished)===migration.origin);
    return Object.freeze({claim,signature:Array.from(signature,b=>b.toString(16).padStart(2,"0")).join("")});
  }
  return Object.freeze({source:req=>resolve("source",req),receipt:req=>resolve("receipt",req)});
}
