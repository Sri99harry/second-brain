// Both isolated hosts use the same persist-before-dispatch and restart path.
import {randomUUID} from "node:crypto";
import {canonicalJSON} from "../backup-corrections/backup-format.mjs";
import {recoveryJournalKey} from "./recovery-journal.mjs";

const same=(a,b)=>canonicalJSON(a)===canonicalJSON(b);
function check(ok) {
  if (!ok) throw Error("Durable recovery journal required");
}

export async function driveRecoveryJournal({scope,suspension,storage,contracts,isLocallyClear,
  coordinator,prepareApproval,supportedTypes,guard,call,timestamp,settle}) {
  const {uid,operationId,sourceDigest}=scope;
  const backupInput=canonicalJSON(await call("getExport",{sourceDigest}));
  guard();
  const common=()=>({uid,storage,...contracts,at:timestamp()});
  let c=coordinator(), journal=await c.reloadJournal(common());
  if (!journal) {
    const signed=await call("source",{operationId,backupInput});
    guard();
    const {preview,approval}=await prepareApproval({scope,suspension,contracts,backupInput});
    guard();
    c=coordinator(signed.signature);
    const manifest=await c.createManifest({...common(),operationId,createdAt:timestamp(),
      backupInput,preview,approval,suspension,supportedTypes});
    journal=await c.createJournal({...common(),manifest});
  }
  const durable=()=>{
    guard();
    check(journal.operationId===operationId && journal.manifest.source.sourceDigest===sourceDigest &&
      same(journal.manifest.suspension,suspension) && storage.getItem(recoveryJournalKey(uid))===canonicalJSON(journal));
  };
  durable();
  if (journal.status==="approved") journal=await c.queueApproved({...common(),journal});
  const action=(item,attemptId)=>({operationId,id:item.id,contentDigest:item.contentDigest,attemptId});
  const receipt=attemptId=>call("receipt",{operationId,attemptId,backupInput});
  for (const item of journal.items.filter(i=>i.state==="unresolved")) {
    durable();
    const attemptId=item.inFlightAttempt.attemptId;
    // Cancellation returns any already committed outcome. Only a signed
    // closed non-commit can move this item back to pending.
    await call("cancel",action(item,attemptId));
    const {claim,signature}=await receipt(attemptId);
    durable();
    journal=await c.reconcileUnresolved({...common(),journal,id:item.id,
      observation:claim.observation,proof:signature});
    check(journal.items.find(i=>i.id===item.id).state!=="unresolved");
  }
  for (const item of journal.items.filter(i=>i.state==="pending")) {
    durable();
    await c.assertDispatchEligible({...common(),journal});
    const {id}=item, attemptId=randomUUID();
    check(isLocallyClear(uid,id));
    journal=await c.markInFlight({...common(),journal,id,attemptId});
    durable();
    check(isLocallyClear(uid,id));
    await call("create",action(item,attemptId));
    const {claim,signature}=await receipt(attemptId);
    durable();
    check(["creation-confirmed","skip-verified"].includes(claim.kind));
    journal=await c.recordOutcome({...common(),journal,id,attemptId,
      outcome:claim.kind==="creation-confirmed" ? "confirmed" : "skipped",
      observation:claim.observation,proof:signature});
  }
  durable();
  if (journal.status!=="complete") journal=await c.completeJournal({...common(),journal});
  durable();
  await settle(journal);
  durable();
  const verified=await c.loadJournal({...common(),liveContracts:contracts});
  check(same(verified,journal) && verified.status==="complete");
  return {verified,durable};
}
