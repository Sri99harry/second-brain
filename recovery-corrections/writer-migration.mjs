// Trusted local host only. No online route, issuer, or grant minting.
import {createHash,KeyObject,randomUUID,verify} from "node:crypto";
import {canonicalJSON} from "../backup-corrections/backup-format.mjs";

const hash=x=>createHash("sha256").update(canonicalJSON(x)).digest("hex");
const count=n=>Number.isSafeInteger(n) && n>=0;
const text=s=>typeof s==="string" && s.length>0 && s.trim()===s && !s.includes("\0");
function check(ok) {
  if (!ok) throw Error("Writer migration or retirement unverified");
}
function transaction(db,fn) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const value=fn();
    db.exec("COMMIT");
    return value;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
export function initializeMigration(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS v3_cutover (
    owner TEXT PRIMARY KEY, fence TEXT NOT NULL, evidence TEXT);
    CREATE TABLE IF NOT EXISTS v3_outbox (
      owner TEXT NOT NULL, operation TEXT NOT NULL, original TEXT NOT NULL,
      capturedBy TEXT, dispatched TEXT, committed TEXT, PRIMARY KEY(owner,operation));
    CREATE TRIGGER IF NOT EXISTS preserve_outbox BEFORE DELETE ON v3_outbox
      BEGIN SELECT RAISE(ABORT,'preserve pending write'); END;
    CREATE TRIGGER IF NOT EXISTS preserve_original BEFORE UPDATE ON v3_outbox
      WHEN OLD.owner!=NEW.owner OR OLD.operation!=NEW.operation OR OLD.original!=NEW.original
        OR OLD.capturedBy IS NOT NEW.capturedBy OR OLD.committed IS NOT NULL
      BEGIN SELECT RAISE(ABORT,'preserve original write'); END;`);
}
const state=(db,uid)=>db.prepare("SELECT * FROM v3_authority WHERE owner=?").get(uid);
const cutover=(db,uid)=>db.prepare("SELECT * FROM v3_cutover WHERE owner=?").get(uid);
const entry=(db,uid,id)=>db.prepare("SELECT * FROM v3_outbox WHERE owner=? AND operation=?").get(uid,id);

function matchesFence(row,fence) {
  check(row && fence.uid===row.owner && fence.origin===row.origin &&
    fence.policyVersion===row.policyVersion && fence.writerGeneration===row.writerGeneration &&
    fence.previousGeneration+1===fence.writerGeneration && text(fence.retirementId));
}

// Only a separately pinned retirement authority may attest these specific
// route guarantees. The random durable fence identifies one cutover.
function verifyEvidence(key,fence,writerDigest,evidence,time) {
  const {issuedAt,expiresAt,signature}=evidence;
  check(key?.type==="public" && key.algorithm?.name==="ECDSA" && key.algorithm.namedCurve==="P-256" &&
    count(time) && count(issuedAt) && count(expiresAt) && issuedAt>=fence.fencedAt &&
    issuedAt<=time && time<expiresAt && typeof signature==="string" && /^[0-9a-f]{128}$/.test(signature));
  const claim={domain:"second-brain/writer-retirement/v1",fence,writerDigest,issuedAt,expiresAt,
    directNodesDenied:true,directMarkersDenied:true,offlineReplayDenied:true,priorDispatchFenced:true};
  check(verify("sha256",Buffer.from(canonicalJSON(claim)),{key:KeyObject.from(key),dsaEncoding:"ieee-p1363"},
    Buffer.from(signature,"hex")));
}

export function requireRetirement({db,retirementKey,publicKey,historyKey},grant,time) {
  for (const other of [publicKey,historyKey]) if (other)
    check(!KeyObject.from(retirementKey).equals(KeyObject.from(other)));
  if (db.isTransaction) return verifyCurrent(db,retirementKey,grant,time);
  return transaction(db,()=>verifyCurrent(db,retirementKey,grant,time));
}
function verifyCurrent(db,retirementKey,grant,time) {
  const row=state(db,grant.uid), migration=cutover(db,grant.uid);
  check(migration?.evidence && row?.writerDigest);
  check(!db.prepare("SELECT 1 FROM v3_outbox WHERE owner=? AND committed IS NULL LIMIT 1").get(grant.uid));
  return verifyRetirementRecord(retirementKey,grant,time,row,
    JSON.parse(migration.fence),JSON.parse(migration.evidence));
}

export function verifyRetirementRecord(retirementKey,grant,time,row,fence,evidence) {
  check(row?.owner===grant.uid && row.writerDigest);
  matchesFence(row,fence);
  check(grant.retirementId===fence.retirementId && grant.writerGeneration===fence.writerGeneration &&
    grant.policyVersion===fence.policyVersion && grant.issuedAt>=fence.fencedAt);
  check(count(evidence.activatedAt) && grant.issuedAt>=evidence.activatedAt &&
    evidence.activatedAt>=evidence.issuedAt && evidence.activatedAt<=time);
  verifyEvidence(retirementKey,fence,row.writerDigest,evidence,time);
  return fence.origin;
}

// Called twice inside the existing writer transaction. After cutover every
// ordinary write must match a durable dispatch under the current grant.
export function checkDispatch(db,uid,operation,input,grant,legacy,result) {
  const migration=cutover(db,uid);
  if (migration) {
    matchesFence(state(db,uid),JSON.parse(migration.fence));
    check(!legacy && migration.evidence && text(operation));
  } else if (!legacy && operation===undefined) return;
  check(text(operation));
  const pending=entry(db,uid,operation);
  check(pending && pending.committed===null &&
    pending.dispatched===hash({input,writerDigest:hash(grant)}));
  if (result) {
    const committed=hash(result);
    check(db.prepare("UPDATE v3_outbox SET committed=? WHERE owner=? AND operation=? AND committed IS NULL")
      .run(committed,uid,operation).changes===1 && entry(db,uid,operation).committed===committed);
  }
}

export function bindWriterMigration({db,retirementKey,now}) {
  initializeMigration(db);
  // Administrative methods take trusted host arguments, never request data.
  function revoke(uid,expectedGeneration) {
    return transaction(db,()=>{
      const row=state(db,uid);
      check(text(uid) && count(expectedGeneration) && row?.writerGeneration===expectedGeneration &&
        count(expectedGeneration+1) && text(row.origin) && count(row.policyVersion));
      const fence={uid,origin:row.origin,previousGeneration:expectedGeneration,
        writerGeneration:expectedGeneration+1,policyVersion:row.policyVersion,
        retirementId:randomUUID(),fencedAt:now()};
      check(count(fence.fencedAt));
      db.prepare("UPDATE v3_authority SET writerGeneration=?,writerDigest=NULL WHERE owner=?")
        .run(fence.writerGeneration,uid);
      db.prepare(`INSERT INTO v3_cutover VALUES(?,?,NULL) ON CONFLICT(owner)
        DO UPDATE SET fence=excluded.fence,evidence=NULL`).run(uid,canonicalJSON(fence));
      check(resume(uid).phase==="fenced" && cutover(db,uid).fence===canonicalJSON(fence));
      return fence;
    });
  }
  function resume(uid) {
    const migration=cutover(db,uid);
    check(migration);
    const fence=JSON.parse(migration.fence), row=state(db,uid);
    matchesFence(row,fence);
    check(migration.evidence ? !!row.writerDigest : row.writerDigest===null);
    if (migration.evidence)
      verifyEvidence(retirementKey,fence,row.writerDigest,JSON.parse(migration.evidence),now());
    return {fence,phase:migration.evidence ? "active" : "fenced"};
  }
  function activate(uid,retirementId,grant,evidence) {
    return transaction(db,()=>{
      const {fence,phase}=resume(uid);
      const time=now(), writerDigest=hash(grant);
      check(phase==="fenced" && retirementId===fence.retirementId && grant.uid===uid &&
        grant.scope==="ordinary-v3" && grant.active===true && text(grant.writerId) &&
        grant.writerGeneration===fence.writerGeneration && grant.policyVersion===fence.policyVersion &&
        count(grant.issuedAt) && count(grant.expiresAt) &&
        grant.issuedAt>=fence.fencedAt && grant.issuedAt<=time && time<grant.expiresAt);
      verifyEvidence(retirementKey,fence,writerDigest,evidence,time);
      db.prepare("UPDATE v3_authority SET writerDigest=? WHERE owner=?").run(writerDigest,uid);
      db.prepare("UPDATE v3_cutover SET evidence=? WHERE owner=?")
        .run(canonicalJSON({...evidence,activatedAt:time}),uid);
      const active=resume(uid);
      check(active.phase==="active" && active.fence.retirementId===retirementId);
      return active;
    });
  }
  // Capture even a stale offline request. Capture confers no write authority.
  function queue({uid,writerGrant},operation,input) {
    check(text(uid) && text(operation) && count(input.writerGeneration));
    const original=canonicalJSON(input);
    return transaction(db,()=>{
      const pin=writerGrant?.uid===uid ? hash(writerGrant) : null;
      db.prepare("INSERT INTO v3_outbox(owner,operation,original,capturedBy) VALUES(?,?,?,?) ON CONFLICT DO NOTHING")
        .run(uid,operation,original,pin);
      check(entry(db,uid,operation).original===original);
    });
  }
  function dispatch({uid,writerGrant},operation,reviewedDigest=null) {
    return transaction(db,()=>{
      const pending=entry(db,uid,operation), row=state(db,uid);
      const time=now();
      check(pending && pending.committed===null && row?.writerDigest===hash(writerGrant) &&
        writerGrant.uid===uid && writerGrant.writerGeneration===row.writerGeneration &&
        writerGrant.policyVersion===row.policyVersion && writerGrant.active===true &&
        writerGrant.scope==="ordinary-v3" && count(time) && writerGrant.issuedAt<=time &&
        time<writerGrant.expiresAt);
      const input=JSON.parse(pending.original);
      if (input.writerGeneration!==row.writerGeneration || pending.capturedBy!==row.writerDigest) {
        // Explicit review binds the exact original and destination generation.
        check(reviewedDigest===hash({uid,operation,input,writerDigest:row.writerDigest}));
        input.writerGeneration=row.writerGeneration;
      }
      const pin=hash({input,writerDigest:row.writerDigest});
      db.prepare("UPDATE v3_outbox SET dispatched=? WHERE owner=? AND operation=?").run(pin,uid,operation);
      return {auth:{uid,writerGrant,dispatchId:operation},data:input};
    });
  }
  function inspect({uid}) {
    return db.prepare("SELECT * FROM v3_outbox WHERE owner=? ORDER BY operation").all(uid)
      .map(({operation,original,dispatched,committed})=>({operation,input:JSON.parse(original),
        status:committed ? "committed" : dispatched ? "dispatched" : "queued",committed}));
  }
  return Object.freeze({revoke,resume,activate,queue,dispatch,inspect});
}
