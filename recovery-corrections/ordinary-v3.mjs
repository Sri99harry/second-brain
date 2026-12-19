// Local server adapter only. No transport, client storage or grant issuance.
import {createHash} from "node:crypto";
import {canonicalJSON} from "../backup-corrections/backup-format.mjs";
import {backendFields} from "./backend-contracts.mjs";
import {initializeMigration,checkDispatch} from "./writer-migration.mjs";
import {initializeHistorySchema,verifyMarkerLedger} from "./deletion-history.mjs";
import {recoveryDocumentIssue} from "./recovery-document.mjs";
import {deletionContext,deletionOperationDecision,mergeNodes,nextDeletionMarker,
  nextRestorationMarker,restorationAuthorized} from "../js/sync-core.js";

const {segment,recordId,count,detach,exact,bounded}=backendFields;
const hash=value=>createHash("sha256").update(canonicalJSON(value)).digest("hex");
const same=(a,b)=>canonicalJSON(a)===canonicalJSON(b);
function requireWrite(ok) {
  if (!ok) throw Error("Ordinary V3 write refused");
}

// The host seeds protected authority and a matching ledger head separately.
// A null body retains only revision and identity for an explicitly deleted ID.
function initialize(db) {
  initializeMigration(db);
  initializeHistorySchema(db);
  db.exec(`CREATE TABLE IF NOT EXISTS v3_authority (
    owner TEXT PRIMARY KEY, writerGeneration INTEGER NOT NULL, policyVersion INTEGER NOT NULL,
    writerDigest TEXT, origin TEXT NOT NULL, eventsDigest TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS v3_records (
      owner TEXT, id TEXT, rev INTEGER NOT NULL, createdAt TEXT NOT NULL, body TEXT,
      PRIMARY KEY(owner,id));
    CREATE TABLE IF NOT EXISTS v3_markers (
      owner TEXT, id TEXT, image TEXT NOT NULL, PRIMARY KEY(owner,id));`);
}

function authorize(db,uid,grant,generation,time) {
  const state=db.prepare("SELECT * FROM v3_authority WHERE owner=?").get(uid);
  requireWrite(state && segment(uid) && grant.uid===uid && grant.scope==="ordinary-v3" &&
    grant.active===true && segment(grant.writerId) && count(generation) &&
    grant.writerGeneration===generation && generation===state.writerGeneration &&
    count(grant.policyVersion) && grant.policyVersion===state.policyVersion &&
    count(time) && count(grant.issuedAt) && count(grant.expiresAt) &&
    grant.issuedAt<=time && time<grant.expiresAt && state.writerDigest===hash(grant));
  return state;
}

export function readLedger(db,uid,state) {
  const rows=db.prepare("SELECT seq,image FROM recovery_history WHERE owner=? ORDER BY seq").all(uid);
  requireWrite(segment(state.origin) && rows[0]?.image===canonicalJSON(state.origin) &&
    rows.every((row,i)=>row.seq===i));
  const events=rows.slice(1).map(row=>JSON.parse(row.image));
  requireWrite(hash(events)===state.eventsDigest);
  const markers=db.prepare("SELECT id,image FROM v3_markers WHERE owner=?").all(uid).map(row=>{
    const marker=JSON.parse(row.image);
    requireWrite(row.id===marker.id);
    return marker;
  });
  return {events,latest:verifyMarkerLedger(events,markers)};
}

function validNode(node,id) {
  requireWrite(node?.id===id && !recoveryDocumentIssue(node));
  bounded(node);
}

function preserves(old,node) {
  for (const key of ["fm","fr"]) if (Object.hasOwn(old,key))
    requireWrite(Object.hasOwn(node,key) && Object.keys(old[key]).every(k=>Object.hasOwn(node[key],k)));
  for (const key of [null,"meta"])
    requireWrite(!Object.hasOwn(key ? old.meta : old,"schemaVersion") ||
      Object.hasOwn(key ? node.meta : node,"schemaVersion"));
}

function propose(input,row,marker,at) {
  const {kind,id,baseRev,baseMarker,node,intent}=input;
  const old=row?.body == null ? null : JSON.parse(row.body);
  if (old) {
    validNode(old,id);
    requireWrite(row.rev===old.rev && row.createdAt===old.createdAt);
  }
  const active=marker?.state==="deleted";
  requireWrite((active ? row && !old : marker ? old : !row || old) &&
    baseRev===(old?.rev ?? null) && same(baseMarker,marker));
  if (kind==="delete") {
    requireWrite(old && node===null && intent?.legacy===false && intent.status==="pending" &&
      [null,"create"].includes(intent.lifecycle) && same(intent.context,deletionContext(marker)) &&
      deletionOperationDecision(marker,intent).action==="apply");
    return {node:null,marker:nextDeletionMarker(id,marker,at,intent.opId)};
  }
  validNode(node,id);
  if (row) requireWrite(count(row.rev) && row.rev>0 && node.createdAt===row.createdAt &&
    node.rev>row.rev);
  if (kind==="restore") {
    requireWrite(active && segment(intent?.restoreId) && intent.legacy===false &&
      (intent.opState==="bound-revision" ? typeof intent.revision==="string" && intent.revision :
        ["committed-op","pending-op"].includes(intent.opState) && typeof intent.opId==="string" && intent.opId) &&
      restorationAuthorized(intent,marker));
    return {node:{...node,deleted:false},marker:nextRestorationMarker(id,marker,at)};
  }
  requireWrite(kind==="upsert" && !active && intent===null);
  if (old) preserves(old,node);
  const committed={...mergeNodes(node,old),deleted:false};
  // With two partially stamped records the V3 merge emits undefined for
  // fields stamped by neither side. Only omit these generated placeholders.
  if (committed.fm) {
    committed.fm=Object.fromEntries(Object.entries(committed.fm).filter(([,v])=>v!==undefined));
  }
  if (old) {
    preserves(old,committed);
    requireWrite(committed.rev===node.rev && committed.createdAt===old.createdAt);
  }
  return {node:committed,marker};
}

// auth is verified host context, never supplied inside request data. SQLite's
// writer lock spans all reads and writes. No awaited work inside the transaction.
export function bindOrdinaryV3({db,now,legacy=false}) {
  initialize(db);
  return function write({auth,data}) {
    const uid=auth?.uid;
    const operation=auth?.dispatchId;
    const grant=detach(auth?.writerGrant);
    const input=detach(data);
    exact(input,["kind","id","writerGeneration","baseRev","baseMarker","node","intent"]);
    const {id,writerGeneration}=input;
    requireWrite(recordId(id));
    db.exec("BEGIN IMMEDIATE");
    try {
      const time=now();
      const state=authorize(db,uid,grant,writerGeneration,time);
      checkDispatch(db,uid,operation,input,grant,legacy);
      const {events,latest}=readLedger(db,uid,state);
      const marker=latest.get(id) ?? null;
      const read=db.prepare("SELECT rev,createdAt,body FROM v3_records WHERE owner=? AND id=?");
      const row=read.get(uid,id);
      const result=propose(input,row,marker,new Date(time).toISOString());
      const {node}=result;
      if (node) validNode(node,id);
      const rev=node?.rev ?? row.rev, createdAt=node?.createdAt ?? row.createdAt;
      const body=node ? canonicalJSON(node) : null;
      db.prepare(`INSERT INTO v3_records VALUES(?,?,?,?,?) ON CONFLICT(owner,id)
        DO UPDATE SET rev=excluded.rev,body=excluded.body`).run(uid,id,rev,createdAt,body);
      if (result.marker!==marker) {
        const image=canonicalJSON(result.marker);
        events.push(result.marker);
        db.prepare("INSERT INTO recovery_history VALUES(?,?,?)").run(uid,events.length,image);
        db.prepare(`INSERT INTO v3_markers VALUES(?,?,?) ON CONFLICT(owner,id)
          DO UPDATE SET image=excluded.image`).run(uid,id,image);
        db.prepare("UPDATE v3_authority SET eventsDigest=? WHERE owner=?").run(hash(events),uid);
      }
      const final=db.prepare("SELECT * FROM v3_authority WHERE owner=?").get(uid);
      requireWrite(final.origin===state.origin && final.eventsDigest===hash(events) &&
        same(read.get(uid,id),{rev,createdAt,body}) &&
        same(readLedger(db,uid,final).latest.get(id) ?? null,result.marker));
      const response=detach(result);
      checkDispatch(db,uid,operation,input,grant,legacy,response);
      authorize(db,uid,grant,writerGeneration,now());
      db.exec("COMMIT");
      return response;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };
}
