import {KeyObject,randomUUID} from "node:crypto";
import {canonicalJSON,createBackup,emptyPending} from "../../backup-corrections/backup-format.mjs";
import {inspectSecrets} from "../../backup-corrections/destination-capture.mjs";
import {backendFields,parseRecoveryRequest,verifyGrantFields} from "../backend-contracts.mjs";
import {historyStatement,verifyMarkerLedger,verifyMigrationHistory} from "../deletion-history.mjs";
import {verifyRetirementRecord} from "../writer-migration.mjs";
import {recoveryDocumentIssue} from "../recovery-document.mjs";
import {bindSourceProvenance} from "../recovery-source.mjs";
import {bindAttemptProvenance} from "../recovery-attempt.mjs";
import {digest,registration,verifyArchive,verifySignature,approvedNode} from "../registry-evidence.mjs";
import {projectId,requireEmulators} from "./local-ports.mjs";

const {bounded,exact,recordId,segment,count,detach}=backendFields;
const settled={atomic:true,fromCache:false,hasPendingWrites:false};
const same=(a,b)=>canonicalJSON(a)===canonicalJSON(b);
function check(ok) {
  if (!ok) throw Error("Firestore recovery evidence required");
}

// Only protected records use the canonical envelope. User records stay at
// their original paths, in their original Firestore shape.
function encode(value) {
  bounded(value);
  return {body:canonicalJSON(value)};
}
function decode(doc) {
  check(doc.exists);
  const data=doc.data();
  exact(data,["body"]);
  const value=JSON.parse(data.body);
  check(encode(value).body===data.body);
  return value;
}
const read=async(tx,ref)=>decode(await tx.get(ref));
const optional=async(tx,ref)=>{
  const doc=await tx.get(ref);
  return doc.exists ? decode(doc) : null;
};
function image(doc) {
  const value=doc.data();
  check(recordId(doc.id) && value.id===doc.id);
  bounded(value);
  return value;
}
function validNode(node) {
  check(!recoveryDocumentIssue(node));
  return node;
}

// The origin is sequence zero. Never construct missing history from a current
// marker. All reads, including pending work, participate in the transaction.
async function account(tx,db,uid) {
  const root=db.collection("recoveryOwners").doc(uid), user=db.collection("users").doc(uid);
  const [owner,state,rows,markers,outbox]=await Promise.all([
    read(tx,root),read(tx,root.collection("control").doc("authority")),
    tx.get(root.collection("history")),tx.get(user.collection("deletions")),tx.get(root.collection("outbox"))
  ]);
  check(owner.uid===uid && state.owner===uid && segment(state.origin) && count(state.writerGeneration) &&
    state.writerGeneration===owner.writerGeneration && state.policyVersion===owner.policyVersion &&
    outbox.docs.every(doc=>/^[a-f0-9]{64}$/.test(decode(doc).committed)));
  const ordered=rows.docs.sort((a,b)=>Number(a.id)-Number(b.id));
  check(ordered.length && ordered.every((doc,i)=>doc.id===String(i)) && decode(ordered[0])===state.origin);
  const events=ordered.slice(1).map(decode), current=markers.docs.map(image);
  check(digest(events)===state.eventsDigest);
  const latest=verifyMarkerLedger(events,current);
  return {uid,root,user,owner,state,events,current,latest};
}

async function snapshotData(tx,{user,latest}) {
  const rows=await tx.get(user.collection("nodes"));
  const nodes=rows.docs.map(doc=>validNode(image(doc)));
  const ids=new Set(nodes.map(n=>n.id));
  for (const [id,marker] of latest) check(ids.has(id)===(marker.state==="superseded"));
  let revisionHighWater=0;
  for (const node of nodes) {
    for (const rev of [node.rev,...Object.values(node.fr ?? {})]) {
      check(count(rev));
      revisionHighWater=Math.max(revisionHighWater,rev);
    }
  }
  return {nodes,deletionMarkers:[...latest.values()],revisionHighWater,
    pending:{...emptyPending(),pendingUpsertIds:[]}};
}

export function bindFirestoreRegistry({db,issuer,publicKey,historyKey,retirementKey,
  signMessage,readAttestation,now}) {
  requireEmulators();
  check(db.projectId===projectId && segment(issuer));
  const pins=[publicKey,historyKey,retirementKey].map(key=>{
    check(key.type==="public" && key.algorithm.name==="ECDSA" && key.algorithm.namedCurve==="P-256");
    return KeyObject.from(key).export({type:"spki",format:"der"}).toString("hex");
  });
  check(new Set(pins).size===3);

  function run(uid,fn) {
    requireEmulators();
    return db.runTransaction(async tx=>fn(tx,await account(tx,db,uid)));
  }
  async function load(tx,a,sourceDigest) {
    const archive=await read(tx,a.root.collection("exports").doc(sourceDigest));
    return verifyArchive(historyKey,a.uid,sourceDigest,a,archive);
  }
  function registerExport(request) {
    const {uid}=parseRecoveryRequest("registerExport",request);
    return run(uid,async(tx,a)=>{
      const file=await createBackup({backupId:randomUUID(),exportedAt:new Date(now()).toISOString(),
        scope:"account",accountScope:uid,markerCoverage:"complete",syncState:"settled",
        data:await snapshotData(tx,a)});
      check(!inspectSecrets(file,"$.backup").length);
      const sourceDigest=file.integrity.digest;
      const statement=registration(uid,sourceDigest,a.state.origin,a.events);
      const signature=await readAttestation(detach(statement),{backupId:file.backupId,exportedAt:file.exportedAt});
      verifySignature(historyKey,statement,signature);
      tx.create(a.root.collection("exports").doc(sourceDigest),encode({file,statement,signature}));
      return file;
    });
  }
  function getExport(request) {
    const {uid,sourceDigest}=parseRecoveryRequest("getExport",request);
    return run(uid,async(tx,a)=>(await load(tx,a,sourceDigest)).file);
  }

  // Firestore retries this entire callback on a conflict. Re-read the grant,
  // fence, retained history and current account even on a replay.
  function authorized(input,fn) {
    return run(input.uid,async(tx,a)=>{
      const {root,uid,owner,state,events,current}=a;
      const [grant,{fence,evidence}]=await Promise.all(["approval","retirement"].map(
        name=>read(tx,root.collection("control").doc(name))));
      const operationId=input.operationId ?? grant.operationId;
      await verifyGrantFields(owner,grant,uid,operationId,now());
      function currentAuthority() {
        const time=now();
        check(grant.issuedAt<=time && time<grant.expiresAt &&
          verifyRetirementRecord(retirementKey,grant,time,state,fence,evidence)===state.origin);
      }
      currentAuthority();
      const op=root.collection("operations").doc(operationId);
      if (input.operationId) check(same(await read(tx,op),grant));
      const {file,exportCount}=await load(tx,a,grant.sourceDigest);
      const snapshot={uid,...settled,nodesComplete:true,durableMarkerCoverage:"complete",
        backupId:file.backupId,exportedAt:file.exportedAt,data:file.data};
      bounded(snapshot);
      const history={...settled,complete:true,origin:state.origin,events,current,exportCount};
      const view={uid,owner,grant,snapshot};
      async function attest(closed) {
        const challenge=randomUUID(),attempt=closed?.attempt;
        const cut={...history,attemptCount:closed?.attemptCount ?? null};
        const statement=await historyStatement({challenge,uid,grant,attempt,...cut});
        const signature=await readAttestation(detach(statement));
        const proof={...view,history:{...cut,signature},...(attempt ? {attempt} : {})};
        const migration=await verifyMigrationHistory({historyKey,challenge,evidence:proof});
        return {proof,migration};
      }
      const source=backup=>bindSourceProvenance({issuer,readServerEvidence:async()=>view})(operationId,backup);
      const result=await fn({tx,a,op,view,grant,file,attest,source,currentAuthority});
      currentAuthority();
      return result;
    });
  }
  function requestGrant(request) {
    const input=parseRecoveryRequest("requestGrant",request);
    return authorized(input,async({tx,op,grant,file,source,attest})=>{
      check(input.sourceDigest===grant.sourceDigest && input.storageGeneration===grant.storageGeneration &&
        same([...input.candidateIds].sort(),[...grant.candidateIds].sort()));
      await source(file);
      check((await attest()).migration.eligible);
      tx.create(op,encode(grant));
      return {operationId:grant.operationId,sourceDigest:grant.sourceDigest};
    });
  }
  function inspectOperation(request) {
    const input=parseRecoveryRequest("inspectOperation",request);
    return authorized(input,({grant,a})=>({...input,sourceDigest:grant.sourceDigest,
      storageGeneration:grant.storageGeneration,grantDigest:a.owner.grantDigest}));
  }

  function checkClosed(closed,input,grantDigest) {
    const {attempt}=closed;
    const {uid,operationId,attemptId,id,contentDigest}=attempt;
    check(same(input,{uid,operationId,attemptId,id,contentDigest}) &&
      attempt.grantDigest===grantDigest && attempt.closed===true && attempt.immutable===true &&
      attempt.lateCommitFenced===true && ["created","skipped","cancelled"].includes(attempt.result));
  }
  function signed(kind,request) {
    const input=parseRecoveryRequest(kind,request);
    const {uid,operationId,attemptId,backupInput}=input;
    return authorized(input,async({tx,op,grant,a,attest,source,currentAuthority})=>{
      const receipt=kind==="receipt";
      const ref=receipt ? op.collection("receipts").doc(attemptId) : op.collection("proofs").doc("source");
      const prior=await optional(tx,ref);
      let claim;
      if (receipt) {
        const closed=await read(tx,op.collection("attempts").doc(attemptId));
        const pin=await read(tx,op.collection("reservations").doc(attemptId));
        check(pin.grantDigest===a.owner.grantDigest);
        checkClosed(closed,pin.input,pin.grantDigest);
        const {proof}=await attest(closed);
        claim=await bindAttemptProvenance({issuer,uid,operationId,sourceDigest:grant.sourceDigest,
          storageGeneration:grant.storageGeneration,backupInput,readServerEvidence:async()=>proof})(attemptId);
      } else {
        check((await attest()).migration.eligible);
        claim=await source(backupInput);
      }
      currentAuthority();
      const signature=prior ? prior.signature :
        Buffer.from(await signMessage(Buffer.from(canonicalJSON(claim)))).toString("hex");
      verifySignature(publicKey,claim,signature);
      if (!prior) tx.create(ref,encode(receipt ? {signature} : {claim,signature}));
      else if (!receipt) check(same(prior.claim,claim));
      return {claim,signature};
    });
  }

  // Reservation and closure are separate durable phases. The candidate
  // pointer serializes competing IDs. Only a closed cancellation frees it.
  async function settle(kind,request) {
    const input=parseRecoveryRequest(kind,request);
    const {id,attemptId}=input;
    const phase=closing=>authorized(input,async({tx,a,op,view,grant,file,source,attest})=>{
      const reservation=op.collection("reservations").doc(attemptId);
      const outcome=op.collection("attempts").doc(attemptId);
      const candidate=op.collection("candidates").doc(id);
      const [signed,pin,prior,holder]=await Promise.all([
        read(tx,op.collection("proofs").doc("source")),optional(tx,reservation),
        optional(tx,outcome),optional(tx,candidate)
      ]);
      const node=approvedNode(publicKey,signed,await source(file),view.snapshot,input);
      const grantDigest=a.owner.grantDigest;
      const binding={input,grantDigest};
      if (pin) {
        check(same(pin,binding));
        if (prior) {
          checkClosed(prior,input,grantDigest);
          return {...input,result:prior.attempt.result};
        }
        check(holder?.attemptId===attemptId);
        if (!closing) return null;
      } else {
        check(!closing && !prior);
        if (holder) {
          const previous=await read(tx,op.collection("attempts").doc(holder.attemptId));
          check(previous.attempt.id===id && previous.attempt.result==="cancelled" &&
            previous.attempt.closed && previous.attempt.grantDigest===grantDigest);
        }
        tx.create(reservation,encode(binding));
        tx.set(candidate,encode({attemptId}));
        return null;
      }
      const target=a.user.collection("nodes").doc(id), markerRef=a.user.collection("deletions").doc(id);
      const [record,markerDoc]=await tx.getAll(target,markerRef);
      const marker=markerDoc.exists ? image(markerDoc) : null;
      const before={node:record.exists ? validNode(image(record)) : null,marker};
      check(same(marker,a.latest.get(id) ?? null) && (!marker || record.exists===(marker.state==="superseded")));
      const {migration}=await attest();
      check(migration.excludedIds.includes(id)===!!marker);
      const result=record.exists || marker ? "skipped" : kind==="cancel" ? "cancelled" : "created";
      const after=result==="created" ? {node,marker:null} : before;
      check(!inspectSecrets(after,"$.attempt").length);
      const attempt={...input,...settled,sourceDigest:grant.sourceDigest,
        storageGeneration:grant.storageGeneration,grantDigest,closed:true,immutable:true,
        lateCommitFenced:true,durableMarkerCoverage:"complete",before,after,result};
      if (result==="created") tx.create(target,node);
      tx.create(outcome,encode({attempt,attemptCount:a.events.length}));
      return {...input,result};
    });
    return await phase(false) ?? phase(true);
  }
  return Object.freeze({registerExport,getExport,requestGrant,inspectOperation,
    source:req=>signed("source",req),receipt:req=>signed("receipt",req),
    create:req=>settle("create",req),cancel:req=>settle("cancel",req)});
}
