// Isolated host only. The host supplies its authenticated callable transport,
// durable synchronous storage, shared LockManager and independent sync observer.
import {randomUUID} from "node:crypto";
import {canonicalJSON} from "../../backup-corrections/backup-format.mjs";
import {digest} from "../registry-evidence.mjs";
import {driveRecoveryJournal} from "../drive-recovery-journal.mjs";
import {createVerifiedRecoveryCoordinator} from "../recovery-proofs.mjs";
import {recoveryJournalKey} from "../recovery-journal.mjs";
import {withRecoveryAuthority} from "../recovery-authority.mjs";
import {assertRecoveryReady,withControlledRecoveryHandoff} from "../recovery-handoff.mjs";
import {requireEmulators} from "./local-ports.mjs";

const same=(a,b)=>canonicalJSON(a)===canonicalJSON(b);
function check(ok) {
  if (!ok) throw Error("Firebase recovery handoff or settlement unverified");
}

export function bindFirebaseRecoveryHost({host,locks,store,call,issuer,publicKey,
  prepareApproval,supportedTypes,now=Date.now}) {
  requireEmulators();
  const {uid,coordination}=host;
  const key="sb:firebase-recovery:v1:"+encodeURIComponent(uid);
  const timestamp=()=>new Date(now()).toISOString();
  async function run(operationId) {
    requireEmulators();
    check(host.current()===true);
    const ownerRaw=host.readOwnerRaw();
    const scope=await call("inspectOperation",{operationId});
    const {sourceDigest,storageGeneration,grantDigest}=scope;
    const current=()=>host.current()===true && host.readOwnerRaw()===ownerRaw &&
      coordination.generation()===storageGeneration;
    check(scope.uid===uid && scope.operationId===operationId && current());

    // Binding, journal and local release share one atomic storage item. Keep
    // previous completions intact. Never overwrite a competing local hold.
    let raw=store.getItem(key);
    const rows=raw===null ? [] : JSON.parse(raw);
    check(Array.isArray(rows) && rows.every(r=>r.scope.uid===uid) &&
      new Set(rows.map(r=>r.scope.operationId)).size===rows.length);
    const existing=rows.find(r=>r.scope.operationId===operationId);
    check(rows.every(r=>r===existing || r.released?.settled===true));
    const row=existing ?? {scope,ownerRaw,suspension:{uid,id:randomUUID(),token:randomUUID()},
      journal:null,released:null};
    check(same(scope,row.scope) && ownerRaw===row.ownerRaw);
    const {suspension}=row;
    const capability={operationId,grantDigest,suspensionId:suspension.id,token:suspension.token};
    const binding={...scope,suspensionId:suspension.id,suspensionDigest:digest(suspension)};
    const unchanged=()=>current() && store.getItem(key)===raw;
    const persist=()=>{
      check(unchanged());
      const value=canonicalJSON(rows);
      store.setItem(key,value);
      check(store.getItem(key)===value);
      raw=value;
    };
    const owns=()=>unchanged() && rows.includes(row) && row.released===null;
    const independent=host.captureSettlement();
    const settlement={
      ownsSuspension:(u,s)=>u===uid && owns() && same(s,suspension),
      suspensions:u=>{
        check(u===uid);
        return [...independent.suspensions(uid),...(owns() ? [suspension.id] : [])];
      },
      active:u=>independent.active(u),hasEvidence:u=>independent.hasEvidence(u)
    };
    let snapshot;
    const captureSnapshot=()=>{
      snapshot=host.captureSnapshot();
      check(snapshot.inspect().markerCoverage==="verified");
      return snapshot;
    };
    const clear=()=>{
      check(owns() && same(settlement.suspensions(uid),[suspension.id]) &&
        settlement.active(uid)===0 && settlement.hasEvidence(uid)===false &&
        snapshot.inspect().markerCoverage==="verified");
      assertRecoveryReady(snapshot);
    };
    const storage={
      getItem:k=>{check(k===recoveryJournalKey(uid) && unchanged());return row.journal;},
      setItem:(k,value)=>{
        clear();
        check(k===recoveryJournalKey(uid));
        row.journal=value;
        persist();
      }
    };
    const coordinator=sourceSignature=>createVerifiedRecoveryCoordinator({
      uid,operationId,issuer,publicKey,sourceDigest,sourceSignature,locks});
    const expected=journal=>({binding,journalDigest:journal.journalDigest,
      manifestDigest:journal.manifest.manifestDigest,attemptsDigest:digest(journal.usedAttemptIds),settled:true});
    const finish=async journal=>{
      check(journal?.status==="complete" && same(journal.manifest.suspension,suspension) &&
        row.journal===canonicalJSON(journal) && unchanged());
      const result=await call("settleRecovery",{...capability,journalInput:row.journal});
      check(unchanged() && same(result,expected(journal)));
      return result;
    };
    if (row.released) {
      const journal=await coordinator().loadJournal({uid,storage});
      check(same(row.released,expected(journal)) && same(await finish(journal),row.released));
      return journal;
    }
    const verifyLegacyRetirement=async()=>unchanged() &&
      same(await call("inspectOperation",{operationId}),scope) && unchanged();

    async function settle(journal) {
      clear();
      const request={uid,operationId,suspension,grantDigest,storageGeneration,sourceDigest,
        journalDigest:journal?.journalDigest ?? null};
      const result=await host.settle(structuredClone(request));
      check(result?.settled===true && host.canRelease()===true &&
        Object.keys(request).every(k=>same(result[k],request[k])));
      clear();
      if (!journal) {
        const remote=await call("beginRecovery",capability);
        check(same(remote.binding,binding));
        if (remote.settlement) {
          const done=await coordinator().loadJournal({uid,storage});
          check(done?.status==="complete" && same(remote.settlement,expected(done)));
        }
        clear();
        check(host.canRelease()===true);
      }
      return result;
    }

    async function execute({contracts,isLocallyClear}) {
      const guard=()=>{
        clear();
        check(contracts.coordination.exclusiveWriter.current());
      };
      guard();
      const {verified,durable}=await driveRecoveryJournal({scope,suspension,storage,contracts,isLocallyClear,
        coordinator,prepareApproval,supportedTypes,guard,timestamp,settle,
        call:async(name,data)=>{
          guard();
          const result=await call(name,name==="create" || name==="cancel" ? {...data,...capability} : data);
          guard();
          return result;
        }});
      durable();
      check(host.canRelease()===true);
      const result=await finish(verified);
      // The remote commit cannot release local storage. Interruption here
      // leaves the local hold intact and the same terminal result replayable.
      durable();
      await settle(verified);
      check(await verifyLegacyRetirement());
      durable();
      check(host.canRelease()===true);
      row.released=result;
      persist();
      return verified;
    }

    if (!existing) return withControlledRecoveryHandoff({...host,current,verifyLegacyRetirement,
      captureSnapshot,captureSettlement:()=>settlement,settle,
      suspend:()=>{rows.push(row);persist();return suspension;},
      abortSuspension:()=>{}
    },execute);

    captureSnapshot();
    clear();
    await settle();
    host.releaseWriter();
    await host.waitForRelease();
    clear();
    check(await verifyLegacyRetirement());
    return withRecoveryAuthority({uid,ownershipSession:{uid,current,readOwnerRaw:host.readOwnerRaw},
      coordination,settlement,suspension,verifyLegacyRetirement,inspectLocalState:()=>snapshot.inspect()},execute);
  }

  return Object.freeze({run:operationId=>locks.request(key,{mode:"exclusive",ifAvailable:true},
    lock=>{check(lock);return run(operationId);})});
}
