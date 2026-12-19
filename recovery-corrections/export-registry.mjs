// Isolated local server. No network, private keys or live publication route.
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
  for (const table of ["registered_exports","registered_grants","registered_sources",
    "registered_reservations","registered_attempts","registered_receipts"]) {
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
  db.exec(`CREATE INDEX IF NOT EXISTS reserved_recovery_candidate ON registered_reservations
    (owner,json_extract(body,'$.input.operationId'),json_extract(body,'$.input.id'));
    CREATE UNIQUE INDEX IF NOT EXISTS final_recovery_candidate ON registered_attempts
    (owner,json_extract(body,'$.attempt.operationId'),json_extract(body,'$.attempt.id'))
    WHERE json_extract(body,'$.attempt.result') IN ('created','skipped')`);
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
  async function evidenceFor(view,challenge,closed) {
    const {uid,owner,grant,snapshot,history}=view;
    await validateOperationGrant(owner,grant,uid,grant.operationId,now(),ports);
    const cut={...history,attemptCount:closed?.attemptCount ?? null};
    const statement=await historyStatement({challenge,uid,grant,...cut,attempt:closed?.attempt});
    const signature=await readAttestation(detach(statement));
    return {uid,owner,grant,snapshot,history:{...cut,signature},
      ...(closed ? {attempt:closed.attempt} : {})};
  }
  function checkCurrent(view,registered) {
    const {uid,grant,history}=view;
    check(digest(capture(uid,grant.operationId,registered))===digest(view));
    const time=now();
    check(time>=grant.issuedAt && time<grant.expiresAt &&
      requireRetirement(ports,grant,time)===history.origin);
  }
  function unchanged(view,registered,commit) {
    return transaction(db,()=>{
      checkCurrent(view,registered);
      if (!registered) {
        db.prepare("INSERT INTO registered_grants VALUES(?,?,?)")
          .run(view.uid,view.grant.operationId,canonicalJSON(view.grant));
      }
      if (!commit) return;
      const result=commit();
      checkCurrent(view,registered);
      return result;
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
  function readClosed(uid,key) {
    const row=db.prepare("SELECT body FROM registered_attempts WHERE owner=? AND id=?").get(uid,key);
    if (!row) return null;
    const closed=JSON.parse(row.body);
    const {operationId,attemptId,id,contentDigest,grantDigest}=closed.attempt;
    const reservation=db.prepare("SELECT body FROM registered_reservations WHERE owner=? AND id=?").get(uid,key);
    check(closed.attempt.uid===uid && key===canonicalJSON([operationId,attemptId]) &&
      reservation?.body===canonicalJSON({input:{uid,operationId,attemptId,id,contentDigest},grantDigest}));
    return closed;
  }
  function readSource(uid,operationId) {
    const row=db.prepare("SELECT body FROM registered_sources WHERE owner=? AND id=?").get(uid,operationId);
    return row ? JSON.parse(row.body) : null;
  }
  function approved(view,input,expected) {
    const {uid,operationId,id,contentDigest}=input;
    const signed=readSource(uid,operationId);
    check(signed && signed.claim.issuer===issuer && digest(signed.claim)===digest(expected) &&
      signed.claim.candidateIds.includes(id) && signed.claim.candidateDigests[id]===contentDigest &&
      verify("sha256",Buffer.from(canonicalJSON(signed.claim)),{key:KeyObject.from(publicKey),
        dsaEncoding:"ieee-p1363"},Buffer.from(signed.signature,"hex")));
    const node=view.snapshot.data.nodes.find(n=>n.id===id);
    check(node && !recoveryDocumentIssue(node) && digest(node)===contentDigest);
    return node;
  }

  // An interrupted request owns this candidate until the same attempt closes.
  // Retain old reservations so an ID can never be rebound to another payload.
  function reserve(view,input,key,expected) {
    const {uid,operationId,id}=input;
    approved(view,input,expected);
    const pin=canonicalJSON({input,grantDigest:view.owner.grantDigest});
    const existing=db.prepare("SELECT body FROM registered_reservations WHERE owner=? AND id=?").get(uid,key);
    if (existing) {
      check(existing.body===pin);
      return readClosed(uid,key);
    }
    check(!db.prepare(`SELECT 1 FROM registered_reservations r
      LEFT JOIN registered_attempts a ON a.owner=r.owner AND a.id=r.id
      WHERE r.owner=? AND json_extract(r.body,'$.input.operationId')=?
      AND json_extract(r.body,'$.input.id')=?
      AND (a.id IS NULL OR json_extract(a.body,'$.attempt.result') IS NOT 'cancelled')`)
      .get(uid,operationId,id));
    db.prepare("INSERT INTO registered_reservations VALUES(?,?,?)").run(uid,key,pin);
    return null;
  }

  // Close exactly once under the same writer lock as the conditional insert.
  // An absence observation outside this transaction never authorizes retry.
  async function settle(kind,request) {
    const input=parseRecoveryRequest(kind,request);
    const {uid,operationId,attemptId,id}=input;
    const key=canonicalJSON([operationId,attemptId]);
    const view=transaction(db,()=>capture(uid,operationId,true));
    await validateOperationGrant(view.owner,view.grant,uid,operationId,now(),ports);
    const expected=await bindSourceProvenance({issuer,readServerEvidence:async()=>view})(operationId,view.file);
    const replay=closed=>detach({...input,result:closed.attempt.result});
    const prior=unchanged(view,true,()=>reserve(view,input,key,expected));
    if (prior) return replay(prior);
    const challenge=randomUUID(), evidence=await evidenceFor(view,challenge);
    const history=await assessMigration({db,historyKey,challenge,evidence});
    return unchanged(view,true,()=>{
      const raced=readClosed(uid,key);
      if (raced) return replay(raced);
      const node=approved(view,input,expected);
      const target=db.prepare("SELECT body FROM v3_records WHERE owner=? AND id=?");
      const row=target.get(uid,id);
      const marker=view.history.current.find(m=>m.id===id) ?? null;
      check(history.excludedIds.includes(id)===!!marker);
      const before={node:row?.body ? JSON.parse(row.body) : null,marker};
      const result=row || marker ? "skipped" : kind==="cancel" ? "cancelled" : "created";
      const after=result==="created" ? {node,marker:null} : before;
      check(!inspectSecrets(after,"$.attempt").length);
      const attempt={...input,...settled,sourceDigest:view.grant.sourceDigest,
        storageGeneration:view.grant.storageGeneration,grantDigest:view.owner.grantDigest,
        closed:true,immutable:true,lateCommitFenced:true,durableMarkerCoverage:"complete",
        before,after,result};
      const closed={attempt,attemptCount:history.count};
      bounded(closed);
      if (result==="created") {
        db.prepare("INSERT INTO v3_records(owner,id,rev,createdAt,body) VALUES(?,?,?,?,?)")
          .run(uid,id,node.rev,node.createdAt,canonicalJSON(node));
      }
      db.prepare("INSERT INTO registered_attempts VALUES(?,?,?)").run(uid,key,canonicalJSON(closed));
      check(digest(readClosed(uid,key))===digest(closed) &&
        target.get(uid,id)?.body===(result==="created" ? canonicalJSON(node) : row?.body));
      return replay(closed);
    });
  }

  async function signedEvidence(kind,request) {
    const {uid,operationId,attemptId}=parseRecoveryRequest(kind,request);
    const view=transaction(db,()=>capture(uid,operationId,true));
    const receipt=kind==="receipt";
    const key=receipt ? canonicalJSON([operationId,attemptId]) : operationId;
    const closed=receipt ? readClosed(uid,key) : null;
    check(!receipt || closed);
    const cached=()=>receipt ?
      db.prepare("SELECT body FROM registered_receipts WHERE owner=? AND id=?").get(uid,key)?.body :
      readSource(uid,key)?.signature;
    const endpoint=bindLocalEvidenceEndpoints({...ports,
      readAtomic:async(owner,id,attempt,challenge)=>{
        check(owner===uid && id===operationId && attempt===attemptId);
        return evidenceFor(view,challenge,closed);
      },
      signMessage:bytes=>{
        unchanged(view,true);
        const signature=cached();
        return signature ? Buffer.from(signature,"hex") : signMessage(bytes);
      }});
    const result=await endpoint[kind](request);
    return unchanged(view,true,()=>{
      if (receipt) check(digest(readClosed(uid,key))===digest(closed));
      const prior=cached();
      if (prior) {
        check(verify("sha256",Buffer.from(canonicalJSON(result.claim)),
          {key:KeyObject.from(publicKey),dsaEncoding:"ieee-p1363"},Buffer.from(prior,"hex")));
        return Object.freeze({claim:result.claim,signature:prior});
      }
      if (receipt) db.prepare("INSERT INTO registered_receipts VALUES(?,?,?)").run(uid,key,result.signature);
      else {
        bounded(result);
        db.prepare("INSERT INTO registered_sources VALUES(?,?,?)").run(uid,key,canonicalJSON(result));
      }
      return result;
    });
  }
  // Synchronous local host inspection. At release, share the caller's SQLite
  // writer lock so no reservation, outbox write or revocation can interleave.
  function inspectOperation(request,journal=null) {
    const {uid,operationId}=parseRecoveryRequest("inspectOperation",request);
    function inspect() {
      const view=capture(uid,operationId,true);
      const {grant,owner}=view;
      check(owner.uid===uid && owner.grantDigest===digest(grant) && grant.active===true &&
        owner.writerGeneration===grant.writerGeneration && owner.policyVersion===grant.policyVersion &&
        owner.retirementId===grant.retirementId);
      checkCurrent(view,true);
      if (journal) {
        check(journal.status==="complete" && journal.operationId===operationId &&
          journal.accountScope===uid && journal.storageGeneration===grant.storageGeneration &&
          journal.manifest.source.sourceDigest===grant.sourceDigest &&
          journal.manifest.source.authorizationSignature===readSource(uid,operationId)?.signature &&
          digest(journal.items.map(i=>i.id).sort())===digest([...grant.candidateIds].sort()));
        const rows=db.prepare(`SELECT id FROM registered_reservations WHERE owner=?
          AND json_extract(body,'$.input.operationId')=?`).all(uid,operationId);
        const remaining=new Set(journal.usedAttemptIds), final=new Set();
        check(rows.length===remaining.size);
        for (const row of rows) {
          const attempt=readClosed(uid,row.id)?.attempt;
          check(attempt && remaining.delete(attempt.attemptId) &&
            attempt.grantDigest===owner.grantDigest && attempt.closed && attempt.lateCommitFenced);
          const item=journal.items.find(i=>i.id===attempt.id);
          const proof=db.prepare("SELECT body FROM registered_receipts WHERE owner=? AND id=?").get(uid,row.id);
          check(item && proof && item.contentDigest===attempt.contentDigest);
          if (attempt.result==="cancelled") continue;
          check(!final.has(item.id) && item.evidence.attemptId===attempt.attemptId &&
            item.evidence.proof===proof.body &&
            ((attempt.result==="created" && item.state==="confirmed") ||
             (attempt.result==="skipped" && item.state==="skipped")));
          final.add(item.id);
        }
        check(!remaining.size && final.size===journal.items.length);
      }
      return detach({uid,operationId,sourceDigest:grant.sourceDigest,
        storageGeneration:grant.storageGeneration,grantDigest:owner.grantDigest});
    }
    return db.isTransaction ? inspect() : transaction(db,inspect);
  }
  return Object.freeze({registerExport,getExport,requestGrant,inspectOperation,
    source:req=>signedEvidence("source",req),receipt:req=>signedEvidence("receipt",req),
    create:req=>settle("create",req),cancel:req=>settle("cancel",req)});
}
