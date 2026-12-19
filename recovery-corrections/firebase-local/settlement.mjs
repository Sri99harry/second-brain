// Emulator-only distributed recovery settlement. The client journal is
// untrusted until checked against the protected records in one transaction.
import {locks} from "node:worker_threads";
import {canonicalJSON} from "../../backup-corrections/backup-format.mjs";
import {backendFields,parseRecoveryRequest} from "../backend-contracts.mjs";
import {createVerifiedRecoveryCoordinator} from "../recovery-proofs.mjs";
import {digest,verifySignature} from "../registry-evidence.mjs";
import {decode,encode,optional,read} from "./firestore-records.mjs";

const {segment,exact,detach}=backendFields;
const same=(a,b)=>canonicalJSON(a)===canonicalJSON(b);
function check(ok) {
  if (!ok) throw Error("Matching recovery suspension and settlement required");
}

const uuid=value=>typeof value==="string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);

// Keep the local SQLite contracts unchanged. Strip the capability before
// parsing a mutation so it never appears in results or stored attempts.
export function parseFirebaseRequest(name,request) {
  const mutation=name==="create" || name==="cancel";
  if (!mutation && name!=="beginRecovery" && name!=="settleRecovery")
    return parseRecoveryRequest(name,request);
  const {suspensionId,token,grantDigest,...data}=detach(request.data);
  check(uuid(suspensionId) && uuid(token) && token!==suspensionId &&
    typeof grantDigest==="string" && /^[a-f0-9]{64}$/.test(grantDigest));
  let journalInput;
  if (name==="settleRecovery") {
    journalInput=data.journalInput;
    check(typeof journalInput==="string" && journalInput.length>0);
    delete data.journalInput;
  }
  const input=parseRecoveryRequest(mutation ? name : "inspectOperation",{auth:request.auth,data});
  return {input,grantDigest,suspension:{uid:input.uid,id:suspensionId,token},journalInput};
}

export function operationScope({a,grant}) {
  return {uid:a.uid,operationId:grant.operationId,sourceDigest:grant.sourceDigest,
    storageGeneration:grant.storageGeneration,grantDigest:a.owner.grantDigest};
}

async function suspensionState(context,request) {
  const {tx,a,op}=context, scope=operationScope(context);
  check(request.grantDigest===scope.grantDigest);
  const binding={...scope,suspensionId:request.suspension.id,suspensionDigest:digest(request.suspension)};
  const activeRef=a.root.collection("control").doc("suspension");
  const holdRef=op.collection("proofs").doc("suspension");
  const doneRef=op.collection("proofs").doc("settlement");
  const [slot,hold,done]=await Promise.all([activeRef,holdRef,doneRef].map(ref=>optional(tx,ref)));
  if (slot) exact(slot,["active"]);
  if (hold) check(same(hold,binding));
  if (done) check(hold && same(done.binding,binding) && slot?.active===null);
  else if (hold) check(slot?.active && same(slot.active,binding));
  else check(!slot || slot.active===null);
  return {binding,hold,done,activeRef,holdRef,doneRef};
}

export async function beginRecovery(context,request) {
  const {tx,op}=context;
  const {binding,hold,done,activeRef,holdRef}=await suspensionState(context,request);
  if (!hold) {
    check((await tx.get(op.collection("reservations").limit(1))).empty);
    tx.create(holdRef,encode(binding));
    tx.set(activeRef,encode({active:binding}));
  }
  return {binding,settlement:done};
}

export async function requireActive(context,request) {
  const {hold,done}=await suspensionState(context,request);
  check(hold && !done);
}

async function records(tx,op,name) {
  const rows=await tx.get(op.collection(name));
  return new Map(rows.docs.map(doc=>[doc.id,decode(doc)]));
}

// Reconstruct each v1 proof from protected observations, including earlier
// cancellations which are no longer the terminal evidence in the journal.
export async function settleRecovery(context,request,{issuer,publicKey,receiptClaim,checkClosed}) {
  const {tx,op,grant,file,source}=context;
  const {binding,hold,done,activeRef,doneRef}=await suspensionState(context,request);
  check(hold);
  const {uid,operationId,sourceDigest,storageGeneration,grantDigest}=binding;
  const coordinator=createVerifiedRecoveryCoordinator({uid,operationId,sourceDigest,issuer,publicKey,locks});
  const journal=await coordinator.loadJournal({uid,storage:{getItem:()=>request.journalInput}});
  check(journal?.status==="complete" && journal.operationId===operationId &&
    journal.storageGeneration===storageGeneration && same(journal.manifest.suspension,request.suspension) &&
    canonicalJSON(journal)===request.journalInput);
  const signed=await read(tx,op.collection("proofs").doc("source"));
  const expected=await source(file);
  verifySignature(publicKey,expected,signed.signature);
  check(same(signed.claim,expected) && journal.manifest.source.authorizationSignature===signed.signature &&
    same(journal.items.map(item=>item.id).sort(),[...grant.candidateIds].sort()));
  const [reservations,attempts,receipts,candidates]=await Promise.all(
    ["reservations","attempts","receipts","candidates"].map(name=>records(tx,op,name)));
  const ids=journal.usedAttemptIds;
  check(candidates.size===journal.items.length &&
    [reservations,attempts,receipts].every(rows=>rows.size===ids.length));
  const items=new Map(journal.items.map(item=>[item.id,item]));
  const counts=new Map(),final=new Set();
  for (const attemptId of ids) {
    const pin=reservations.get(attemptId),closed=attempts.get(attemptId),receipt=receipts.get(attemptId);
    check(segment(attemptId) && pin?.grantDigest===grantDigest && closed && receipt);
    checkClosed(closed,pin.input,grantDigest);
    const {id,contentDigest,result}=closed.attempt,item=items.get(id);
    check(item && !final.has(id) && item.contentDigest===contentDigest &&
      pin.input.uid===uid && pin.input.operationId===operationId && pin.input.attemptId===attemptId);
    const claim=await receiptClaim(context,closed,attemptId,file);
    verifySignature(publicKey,claim,receipt.signature);
    counts.set(id,(counts.get(id) ?? 0)+1);
    if (result==="cancelled") continue;
    check(item.attempts===counts.get(id) && candidates.get(id)?.attemptId===attemptId &&
      item.evidence.attemptId===attemptId && item.evidence.proof===receipt.signature &&
      item.state===(result==="created" ? "confirmed" : "skipped"));
    final.add(id);
  }
  check(final.size===items.size);
  const result={binding,journalDigest:journal.journalDigest,manifestDigest:journal.manifest.manifestDigest,
    attemptsDigest:digest(ids),settled:true};
  if (done) check(same(done,result));
  else {
    tx.create(doneRef,encode(result));
    tx.set(activeRef,encode({active:null}));
  }
  return result;
}
