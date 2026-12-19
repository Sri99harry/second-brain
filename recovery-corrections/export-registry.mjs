// Isolated trusted host. No network, private keys, publication or receipt route.
import {createHash,KeyObject,randomUUID,verify} from "node:crypto";
import {canonicalJSON,createBackup,emptyPending} from "../backup-corrections/backup-format.mjs";
import {inspectSecrets} from "../backup-corrections/destination-capture.mjs";
import {backendFields,bindLocalEvidenceEndpoints,parseRecoveryRequest,
  validateOperationGrant} from "./backend-contracts.mjs";
import {assessMigration,historyStatement} from "./deletion-history.mjs";
import {readLedger} from "./ordinary-v3.mjs";
import {recoveryDocumentIssue} from "./recovery-document.mjs";
import {bindSourceProvenance} from "./recovery-source.mjs";
import {requireRetirement} from "./writer-migration.mjs";

const {bounded,detach,recordId,count}=backendFields;
const digest=x=>createHash("sha256").update(canonicalJSON(x)).digest("hex");
const settled={atomic:true,fromCache:false,hasPendingWrites:false};
function check(ok) {
  if (!ok) throw Error("Registered export evidence required");
}
function transaction(db,fn) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result=fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function initialize(db) {
  for (const table of ["registered_exports","registered_grants"]) {
    db.exec(`CREATE TABLE IF NOT EXISTS ${table} (
      owner TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(owner,id));
      CREATE TRIGGER IF NOT EXISTS ${table}_once BEFORE INSERT ON ${table}
        WHEN EXISTS(SELECT 1 FROM ${table} WHERE owner=NEW.owner AND id=NEW.id)
        BEGIN SELECT RAISE(ABORT,'immutable registration'); END;
      CREATE TRIGGER IF NOT EXISTS ${table}_keep BEFORE DELETE ON ${table}
        BEGIN SELECT RAISE(ABORT,'immutable registration'); END;
      CREATE TRIGGER IF NOT EXISTS ${table}_fixed BEFORE UPDATE ON ${table}
        BEGIN SELECT RAISE(ABORT,'immutable registration'); END;`);
  }
}

function readAccount(db,uid) {
  const state=db.prepare("SELECT * FROM v3_authority WHERE owner=?").get(uid);
  check(state && !db.prepare("SELECT 1 FROM v3_outbox WHERE owner=? AND committed IS NULL LIMIT 1").get(uid));
  const {events,latest}=readLedger(db,uid,state);
  const nodes=[], seen=new Set();
  let revisionHighWater=0;
  for (const row of db.prepare("SELECT * FROM v3_records WHERE owner=? ORDER BY id").all(uid)) {
    check(recordId(row.id) && count(row.rev) && row.rev>0);
    seen.add(row.id);
    revisionHighWater=Math.max(revisionHighWater,row.rev);
    const active=latest.get(row.id)?.state==="deleted";
    check(active===(row.body===null));
    if (active) continue;
    const node=JSON.parse(row.body);
    check(node.id===row.id && node.rev===row.rev && node.createdAt===row.createdAt &&
      !recoveryDocumentIssue(node));
    for (const rev of Object.values(node.fr ?? {})) {
      check(count(rev));
      revisionHighWater=Math.max(revisionHighWater,rev);
    }
    nodes.push(node);
  }
  for (const id of latest.keys()) check(seen.has(id));
  const data={nodes,deletionMarkers:[...latest.values()],revisionHighWater,
    pending:{...emptyPending(),pendingUpsertIds:[]}};
  return {state,events,data};
}

function registration(uid,sourceDigest,origin,events) {
  return {domain:"second-brain/export-registration/v1",uid,sourceDigest,origin,
    coverage:"inception-through-read",nodesComplete:true,settled:true,
    count:events.length,eventsDigest:digest(events)};
}

// readApproval is a synchronous protected owner/grant lookup. readAttestation
// must independently validate the statement against authoritative records.
export function bindExportRegistry({db,issuer,publicKey,historyKey,retirementKey,signMessage,
  readApproval,readAttestation,now}) {
  check(historyKey?.type==="public" && historyKey.algorithm?.name==="ECDSA" &&
    historyKey.algorithm.namedCurve==="P-256" && historyKey.usages.includes("verify") &&
    !KeyObject.from(historyKey).equals(KeyObject.from(publicKey)) &&
    !KeyObject.from(historyKey).equals(KeyObject.from(retirementKey)));
  initialize(db);
  const ports={db,issuer,publicKey,historyKey,retirementKey,now};
  function verifyRegistration(statement,signature) {
    check(typeof signature==="string" && /^[a-f0-9]{128}$/.test(signature) &&
      verify("sha256",Buffer.from(canonicalJSON(statement)),
        {key:KeyObject.from(historyKey),dsaEncoding:"ieee-p1363"},Buffer.from(signature,"hex")));
  }
  async function registerExport(request) {
    const {uid}=parseRecoveryRequest("registerExport",request);
    const account=transaction(db,()=>readAccount(db,uid));
    const file=await createBackup({backupId:randomUUID(),exportedAt:new Date(now()).toISOString(),
      scope:"account",accountScope:uid,markerCoverage:"complete",syncState:"settled",data:account.data});
    check(!inspectSecrets(file,"$.backup").length);
    bounded(file);
    const sourceDigest=file.integrity.digest;
    const statement=registration(uid,sourceDigest,account.state.origin,account.events);
    const signature=await readAttestation(detach(statement),{backupId:file.backupId,exportedAt:file.exportedAt});
    verifyRegistration(statement,signature);
    const archive={file,statement,signature};
    bounded(archive);
    return transaction(db,()=>{
      check(digest(readAccount(db,uid))===digest(account));
      db.prepare("INSERT INTO registered_exports VALUES(?,?,?)").run(uid,sourceDigest,canonicalJSON(archive));
      return detach(file);
    });
  }

  function load(uid,sourceDigest,account) {
    const row=db.prepare("SELECT body FROM registered_exports WHERE owner=? AND id=?").get(uid,sourceDigest);
    check(row);
    const {file,statement,signature}=JSON.parse(row.body);
    const {integrity,...body}=file;
    check(file.version===2 && file.manifest.accountScope===uid && integrity.algorithm==="SHA-256" &&
      integrity.digest===sourceDigest && digest(body)===sourceDigest && count(statement.count) &&
      statement.count<=account.events.length && canonicalJSON(statement)===canonicalJSON(
        registration(uid,sourceDigest,account.state.origin,account.events.slice(0,statement.count))));
    verifyRegistration(statement,signature);
    return {file,exportCount:statement.count};
  }
  function getExport(request) {
    const {uid,sourceDigest}=parseRecoveryRequest("getExport",request);
    return transaction(db,()=>detach(load(uid,sourceDigest,readAccount(db,uid)).file));
  }

  function capture(uid,operationId,registered) {
    const {owner,grant}=detach(readApproval(uid));
    check(grant.uid===uid && (!registered || grant.operationId===operationId));
    if (registered) {
      const row=db.prepare("SELECT body FROM registered_grants WHERE owner=? AND id=?").get(uid,operationId);
      check(row?.body===canonicalJSON(grant));
    }
    const account=readAccount(db,uid);
    const {file,exportCount}=load(uid,grant.sourceDigest,account);
    const {backupId,exportedAt,data}=file;
    const snapshot={uid,...settled,nodesComplete:true,durableMarkerCoverage:"complete",backupId,exportedAt,data};
    bounded(snapshot);
    const history={...settled,complete:true,origin:account.state.origin,events:account.events,
      current:account.data.deletionMarkers,exportCount,attemptCount:null};
    return {uid,owner,grant,snapshot,history,file};
  }
  async function evidenceFor(view,challenge) {
    const {uid,owner,grant,snapshot,history}=view;
    await validateOperationGrant(owner,grant,uid,grant.operationId,now(),ports);
    const statement=await historyStatement({challenge,uid,grant,...history});
    const signature=await readAttestation(detach(statement));
    return {uid,owner,grant,snapshot,history:{...history,signature}};
  }
  function unchanged(view,registered) {
    const {uid,grant,history}=view;
    return transaction(db,()=>{
      check(digest(capture(uid,grant.operationId,registered))===digest(view));
      const time=now();
      check(time>=grant.issuedAt && time<grant.expiresAt &&
        requireRetirement(ports,grant,time)===history.origin);
      if (!registered) {
        db.prepare("INSERT INTO registered_grants VALUES(?,?,?)")
          .run(uid,grant.operationId,canonicalJSON(grant));
      }
    });
  }
  async function requestGrant(request) {
    const {uid,sourceDigest,candidateIds,storageGeneration}=parseRecoveryRequest("requestGrant",request);
    const view=transaction(db,()=>capture(uid,null,false));
    const {grant,file}=view;
    check(grant.sourceDigest===sourceDigest && grant.storageGeneration===storageGeneration &&
      digest([...grant.candidateIds].sort())===digest([...candidateIds].sort()));
    const challenge=randomUUID(), evidence=await evidenceFor(view,challenge);
    await bindSourceProvenance({issuer,readServerEvidence:async()=>evidence})(grant.operationId,file);
    check((await assessMigration({db,historyKey,challenge,evidence})).eligible);
    unchanged(view,false);
    return Object.freeze({operationId:grant.operationId,sourceDigest});
  }
  async function source(request) {
    const {uid,operationId}=parseRecoveryRequest("source",request);
    const view=transaction(db,()=>capture(uid,operationId,true));
    const endpoint=bindLocalEvidenceEndpoints({...ports,
      readAtomic:async(owner,id,attempt,challenge)=>{
        check(owner===uid && id===operationId && attempt===undefined);
        return evidenceFor(view,challenge);
      },
      signMessage:bytes=>{
        unchanged(view,true);
        return signMessage(bytes);
      }});
    const result=await endpoint.source(request);
    unchanged(view,true);
    return result;
  }
  return Object.freeze({registerExport,getExport,requestGrant,source});
}
