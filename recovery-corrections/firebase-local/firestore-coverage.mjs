// Host-only evidence intake. No issuer, client route, node or marker writes.
import {KeyObject} from "node:crypto";
import {canonicalJSON} from "../../backup-corrections/backup-format.mjs";
import {backendFields} from "../backend-contracts.mjs";
import {verifyMarkerLedger} from "../deletion-history.mjs";
import {verifyRetirementRecord} from "../writer-migration.mjs";
import {digest,verifySignature} from "../registry-evidence.mjs";
import {encode,decode,read,optional,image} from "./firestore-records.mjs";
import {projectId,requireEmulators} from "./local-ports.mjs";

const {exact,segment,count,detach}=backendFields;
const hash=s=>typeof s==="string" && /^[0-9a-f]{64}$/.test(s);
const same=(a,b)=>canonicalJSON(a)===canonicalJSON(b);
function check(ok) {
  if (!ok) throw Error("Current independent coverage and retirement evidence required");
}
function sequence(rows,start) {
  const docs=rows.docs.sort((a,b)=>Number(a.id)-Number(b.id));
  check(docs.every((doc,i)=>doc.id===String(i+start)));
  return docs.map(decode);
}

export function requireSeparateKeys(keys) {
  const pins=keys.map(key=>{
    check(key?.type==="public" && key.algorithm.name==="ECDSA" && key.algorithm.namedCurve==="P-256");
    return KeyObject.from(key).export({type:"spki",format:"der"}).toString("hex");
  });
  check(new Set(pins).size===keys.length);
}

// The independent issuer commits the digest first, then signs the exact
// Firestore version. Rewriting a prior head cannot restore its updateTime.
function verifyHead(head,checkpoint) {
  const {statement:{anchorVersion,...claim}}=checkpoint;
  check(same(decode(head),{uid:claim.uid,version:claim.version,checkpointDigest:digest(claim)}));
  check(same(anchorVersion,[head.updateTime.seconds,head.updateTime.nanoseconds]));
}

function verifyCheckpoint(keys,uid,origin,events,prior,record,time) {
  exact(record,["statement","signature","retirement"]);
  const {statement:s,signature,retirement}=record;
  exact(s,["domain","uid","origin","coverage","version","previousDigest","anchorVersion",
    "count","eventsDigest","writerDigest","writerGeneration","policyVersion","retirementId",
    "retirementDigest","issuedAt","expiresAt"]);
  verifySignature(keys.coverageKey,s,signature);
  const prev=prior?.statement;
  check(s.domain==="second-brain/firestore-coverage/v1" && s.coverage==="inception-through-read" &&
    s.uid===uid && s.origin===origin && s.version===(prev?.version ?? 0)+1 &&
    s.previousDigest===(prior ? digest(prior) : null) &&
    count(s.count) && s.count<=events.length && s.count>=(prev?.count ?? 0) &&
    s.eventsDigest===digest(events.slice(0,s.count)) && s.retirementDigest===digest(retirement) &&
    count(s.issuedAt) && count(s.expiresAt) && s.issuedAt<s.expiresAt && s.issuedAt<=time &&
    count(s.writerGeneration) && count(s.policyVersion) && hash(s.writerDigest) && segment(s.retirementId));
  exact(retirement,["fence","evidence"]);
  const {fence,evidence}=retirement;
  exact(fence,["uid","origin","previousGeneration","writerGeneration","policyVersion","retirementId","fencedAt"]);
  exact(evidence,["issuedAt","activatedAt","expiresAt","signature"]);
  check(count(fence.fencedAt) && count(fence.previousGeneration) && s.expiresAt<=evidence.expiresAt);
  // Historical proofs must have been valid at issuance. The terminal proof
  // is also checked against the live writer and clock on every transaction.
  const state={owner:uid,origin,writerDigest:s.writerDigest,
    writerGeneration:s.writerGeneration,policyVersion:s.policyVersion};
  verifyRetirementRecord(keys.retirementKey,s,s.issuedAt,state,fence,evidence);
  if (prev) {
    check(s.issuedAt>=prev.issuedAt && s.writerGeneration>=prev.writerGeneration &&
      s.policyVersion>=prev.policyVersion && evidence.issuedAt>=prior.retirement.evidence.issuedAt);
    if (s.writerGeneration===prev.writerGeneration)
      check(same(fence,prior.retirement.fence) && s.writerDigest===prev.writerDigest &&
        evidence.activatedAt===prior.retirement.evidence.activatedAt);
    else check(s.retirementId!==prev.retirementId && fence.fencedAt>=prev.issuedAt);
  }
}

async function load(tx,db,uid) {
  const root=db.collection("recoveryOwners").doc(uid), user=db.collection("users").doc(uid);
  const control=root.collection("control");
  const [owner,state,retirement,head,log,rows,markers,outbox]=await Promise.all([
    read(tx,root),read(tx,control.doc("authority")),optional(tx,control.doc("retirement")),
    tx.get(db.collection("recoveryAttestations").doc(uid)),tx.get(root.collection("checkpoints")),
    tx.get(root.collection("history")),tx.get(user.collection("deletions")),tx.get(root.collection("outbox"))
  ]);
  check(owner.uid===uid && state.owner===uid && segment(state.origin) &&
    state.writerGeneration===owner.writerGeneration && state.policyVersion===owner.policyVersion);
  const records=sequence(log,1), retained=sequence(rows,0);
  check(!retained.length || retained[0]===state.origin);
  const events=retained.slice(1);
  check(digest(events)===state.eventsDigest);
  return {uid,root,user,owner,state,retirement,head,records,retained,events,
    current:markers.docs.map(image),outbox};
}

function verifyPrefix(keys,a,time) {
  const {records,uid,state,events,retained,retirement}=a;
  check(retained.length && records.length && retirement);
  let prior=null;
  for (const record of records) {
    verifyCheckpoint(keys,uid,state.origin,events,prior,record,time);
    prior=record;
  }
  check(prior.statement.count===events.length && same(prior.retirement,retirement));
  return prior;
}

function verifyLive(keys,a,checkpoint,time) {
  const {statement:s,retirement:{fence,evidence}}=checkpoint;
  check(count(time) && s.issuedAt<=time && time<s.expiresAt &&
    a.owner.retirementId===s.retirementId && a.state.writerDigest===s.writerDigest);
  verifyRetirementRecord(keys.retirementKey,s,time,a.state,fence,evidence);
}

// F2 readers and mutations call this inside their own transaction. An empty
// marker collection still requires a signed origin, explicit zero count and fence.
export async function requireCoverage(tx,db,uid,keys,now) {
  const a=await load(tx,db,uid);
  const checkpoint=verifyPrefix(keys,a,now());
  verifyHead(a.head,checkpoint);
  check(a.outbox.docs.every(doc=>hash(decode(doc).committed)));
  const latest=verifyMarkerLedger(a.events,a.current);
  const assertCurrent=()=>verifyLive(keys,a,checkpoint,now());
  assertCurrent();
  return {...a,latest,assertCurrent};
}

// Only a separately signed complete sequence may extend the retained prefix.
// A newer authority head immediately blocks use of older evidence, even when
// intake is interrupted. Retrying the same checkpoint is idempotent.
export function retainCoverage({db,coverageKey,retirementKey,historyKey,publicKey,now},uid,bundle) {
  requireEmulators();
  check(db.projectId===projectId && segment(uid));
  requireSeparateKeys([coverageKey,retirementKey,historyKey,publicKey]);
  const keys={coverageKey,retirementKey};
  const {checkpoint,events}=detach(bundle);
  check(Array.isArray(events));
  return db.runTransaction(async tx=>{
    const a=await load(tx,db,uid);
    const {root,state,records,retained}=a;
    verifyHead(a.head,checkpoint);
    const prior=records.length ? verifyPrefix(keys,a,now()) : null;
    // A populated F2 baseline can only be pinned exactly as found. Never
    // rebuild a missing origin, retirement record or suffix by assumption.
    if (!prior && (a.retirement || retained.length))
      check(retained.length && same(a.retirement,checkpoint.retirement) && same(a.events,events));
    check(events.length>=a.events.length && same(events.slice(0,a.events.length),a.events));
    check(checkpoint.statement.count===events.length);
    verifyMarkerLedger(events,a.current);
    if (prior && same(prior,checkpoint)) {
      verifyLive(keys,a,prior,now());
      return prior.statement.version;
    }
    verifyCheckpoint(keys,uid,state.origin,events,prior,checkpoint,now());
    verifyLive(keys,a,checkpoint,now());
    const history=root.collection("history"),control=root.collection("control");
    if (!retained.length) tx.create(history.doc("0"),encode(state.origin));
    for (let i=a.events.length;i<events.length;i++)
      tx.create(history.doc(String(i+1)),encode(events[i]));
    tx.create(root.collection("checkpoints").doc(String(checkpoint.statement.version)),encode(checkpoint));
    if (state.eventsDigest!==checkpoint.statement.eventsDigest)
      tx.set(control.doc("authority"),encode({...state,eventsDigest:checkpoint.statement.eventsDigest}));
    if (!same(a.retirement,checkpoint.retirement))
      tx.set(control.doc("retirement"),encode(checkpoint.retirement));
    return checkpoint.statement.version;
  });
}
