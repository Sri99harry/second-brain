// Isolated Node host. Never imported by the application or service worker.
import {randomUUID} from "node:crypto";
import {canonicalJSON} from "../backup-corrections/backup-format.mjs";
import {bindExportRegistry} from "./export-registry.mjs";
import {createVerifiedRecoveryCoordinator} from "./recovery-proofs.mjs";
import {recoveryJournalKey} from "./recovery-journal.mjs";
import {withRecoveryAuthority} from "./recovery-authority.mjs";
import {assertRecoveryReady,withControlledRecoveryHandoff} from "./recovery-handoff.mjs";

const same=(a,b)=>canonicalJSON(a)===canonicalJSON(b);
function check(ok) {
  if (!ok) throw Error("Local recovery authority or settlement unverified");
}

export function bindLocalRecoveryHost({ports,host,locks,prepareApproval,supportedTypes}) {
  const {db,issuer,publicKey,now}=ports, {uid,coordination}=host;
  const registry=bindExportRegistry(ports);
  db.exec(`CREATE TABLE IF NOT EXISTS local_recovery (
    owner TEXT NOT NULL, operation TEXT NOT NULL, binding TEXT NOT NULL,
    journal TEXT, released TEXT, PRIMARY KEY(owner,operation));
    CREATE UNIQUE INDEX IF NOT EXISTS one_suspension ON local_recovery(owner) WHERE released IS NULL;
    CREATE TRIGGER IF NOT EXISTS pin_local_recovery BEFORE UPDATE ON local_recovery
      WHEN OLD.owner!=NEW.owner OR OLD.operation!=NEW.operation OR OLD.binding!=NEW.binding
        OR OLD.released IS NOT NULL OR (OLD.journal IS NOT NULL AND NEW.journal IS NULL)
      BEGIN SELECT RAISE(ABORT,'recovery binding immutable'); END;
    CREATE TRIGGER IF NOT EXISTS retain_local_recovery BEFORE DELETE ON local_recovery
      BEGIN SELECT RAISE(ABORT,'retain recovery journal'); END;`);
  const read=db.prepare("SELECT * FROM local_recovery WHERE owner=? AND operation=?");
  const held=db.prepare("SELECT binding FROM local_recovery WHERE owner=? AND released IS NULL");
  const request=data=>({auth:{uid},data});
  const timestamp=()=>new Date(now()).toISOString();

  async function run(operationId) {
    check(host.current()===true);
    const query=request({operationId}), scope=registry.inspectOperation(query);
    const {sourceDigest,storageGeneration}=scope;
    const ownerRaw=host.readOwnerRaw();
    const existing=read.get(uid,operationId);
    const suspension=Object.freeze(existing ? JSON.parse(existing.binding).suspension :
      {uid,id:randomUUID(),token:randomUUID()});
    const binding=canonicalJSON({scope,ownerRaw,suspension});
    const row=()=>read.get(uid,operationId);
    const current=()=>host.current()===true && host.readOwnerRaw()===ownerRaw &&
      coordination.generation()===storageGeneration;
    check(current() && (!existing || existing.binding===binding));
    const verifyLegacyRetirement=()=>current() && same(registry.inspectOperation(query),scope);
    const independent=host.captureSettlement();
    const owns=()=>held.get(uid)?.binding===binding;
    const settlement={
      ownsSuspension:(u,s)=>u===uid && owns() && same(s,suspension),
      suspensions:u=>{
        check(u===uid);
        const active=held.get(uid);
        return [...independent.suspensions(uid),...(active ? [JSON.parse(active.binding).suspension.id] : [])];
      },
      active:u=>independent.active(u),hasEvidence:u=>independent.hasEvidence(u)
    };
    const clear=()=>{
      check(current() && owns() && same(settlement.suspensions(uid),[suspension.id]) &&
        settlement.active(uid)===0 && settlement.hasEvidence(uid)===false);
    };
    const settle=async()=>{
      clear();
      const result=await host.settle({uid,operationId,suspension});
      check(result?.settled===true && result.uid===uid && result.operationId===operationId &&
        same(result.suspension,suspension) && host.canRelease()===true);
      clear();
      check(snapshot.matches() && snapshot.inspect().markerCoverage==="verified");
      return result;
    };
    const storage={
      getItem:key=>{check(key===recoveryJournalKey(uid));return row()?.journal ?? null;},
      setItem:(key,value)=>{
        clear();
        check(key===recoveryJournalKey(uid) && db.prepare(`UPDATE local_recovery SET journal=?
          WHERE owner=? AND operation=? AND binding=? AND released IS NULL`)
          .run(value,uid,operationId,binding).changes===1);
      }
    };
    const coordinator=sourceSignature=>createVerifiedRecoveryCoordinator({
      uid,operationId,issuer,publicKey,sourceDigest,sourceSignature,locks});
    if (existing?.released) {
      const done=await coordinator().loadJournal({uid,storage});
      check(done?.status==="complete" && done.journalDigest===existing.released &&
        same(done.manifest.suspension,suspension) && current());
      return done;
    }

    let snapshot;
    const captureSnapshot=()=>{
      snapshot=host.captureSnapshot();
      check(snapshot.inspect().markerCoverage==="verified");
      return snapshot;
    };
    async function execute({contracts,isLocallyClear}) {
      const guard=()=>{
        clear();
        check(contracts.coordination.exclusiveWriter.current() && snapshot.matches() &&
          snapshot.inspect().markerCoverage==="verified");
        assertRecoveryReady(snapshot);
      };
      guard();
      // Recheck the session inside backend transactions, including continuations
      // after asynchronous history attestation and receipt signing.
      const backend=bindExportRegistry({...ports,readApproval:u=>{guard();return ports.readApproval(u);}});
      const backupInput=canonicalJSON(backend.getExport(request({sourceDigest})));
      const common=()=>({uid,storage,...contracts,at:timestamp()});
      let c=coordinator(), journal=await c.reloadJournal(common());
      if (!journal) {
        const signed=await backend.source(request({operationId,backupInput}));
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
          same(journal.manifest.suspension,suspension) && row().journal===canonicalJSON(journal));
      };
      durable();
      if (journal.status==="approved") journal=await c.queueApproved({...common(),journal});
      const action=(item,attemptId)=>request({operationId,id:item.id,contentDigest:item.contentDigest,attemptId});
      const receipt=attemptId=>backend.receipt(request({operationId,attemptId,backupInput}));
      for (const item of journal.items.filter(i=>i.state==="unresolved")) {
        durable();
        const attemptId=item.inFlightAttempt.attemptId;
        // Cancellation returns any already committed outcome. Only a signed
        // closed non-commit can move this item back to pending.
        await backend.cancel(action(item,attemptId));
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
        await backend.create(action(item,attemptId));
        const {claim,signature}=await receipt(attemptId);
        durable();
        check(["creation-confirmed","skip-verified"].includes(claim.kind));
        journal=await c.recordOutcome({...common(),journal,id,attemptId,
          outcome:claim.kind==="creation-confirmed" ? "confirmed" : "skipped",
          observation:claim.observation,proof:signature});
      }
      durable();
      if (journal.status!=="complete") journal=await c.completeJournal({...common(),journal});
      await settle();
      durable();
      const verified=await c.loadJournal({...common(),liveContracts:contracts});
      check(same(verified,journal) && verified.status==="complete");
      db.exec("BEGIN IMMEDIATE");
      try {
        durable();
        check(host.canRelease()===true && same(backend.inspectOperation(query,verified),scope));
        durable();
        check(db.prepare(`UPDATE local_recovery SET released=? WHERE owner=? AND operation=?
          AND binding=? AND journal=? AND released IS NULL`)
          .run(verified.journalDigest,uid,operationId,binding,canonicalJSON(verified)).changes===1);
        check(row().released===verified.journalDigest && !held.get(uid));
        db.exec("COMMIT");
      } catch (error) {db.exec("ROLLBACK");throw error;}
      return verified;
    }

    if (!existing) return withControlledRecoveryHandoff({...host,current,verifyLegacyRetirement,
      captureSnapshot,captureSettlement:()=>settlement,settle,
      suspend:()=>{
        check(current());
        db.prepare("INSERT INTO local_recovery(owner,operation,binding) VALUES(?,?,?)").run(uid,operationId,binding);
        return suspension;
      },
      // Even an interrupted initial handoff retains its matching durable hold.
      abortSuspension:()=>{}
    },execute);

    clear();
    assertRecoveryReady(captureSnapshot());
    await settle();
    host.releaseWriter();
    await host.waitForRelease();
    clear();
    check(verifyLegacyRetirement());
    return withRecoveryAuthority({uid,ownershipSession:{uid,current,readOwnerRaw:host.readOwnerRaw},
      coordination,settlement,suspension,verifyLegacyRetirement,inspectLocalState:()=>snapshot.inspect()},execute);
  }
  return Object.freeze({run:operationId=>locks.request("local-recovery:"+uid,
    {mode:"exclusive",ifAvailable:true},lock=>{check(lock);return run(operationId);})});
}
