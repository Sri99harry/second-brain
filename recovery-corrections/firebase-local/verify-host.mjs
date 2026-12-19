import test from "node:test";
import assert from "node:assert/strict";
import {locks} from "node:worker_threads";
import {randomUUID} from "node:crypto";
import {existsSync,readFileSync,writeFileSync,renameSync,unlinkSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {canonicalJSON,emptyPending} from "../../backup-corrections/backup-format.mjs";
import {captureTrustedDestination} from "../../backup-corrections/destination-capture.mjs";
import {approveRestorePreview,createRestorePreview} from "../../backup-corrections/restore-preview.mjs";
import {digest} from "../registry-evidence.mjs";
import {bindFirebaseRecoveryHost} from "./recovery-host.mjs";

const operationId="op",supportedTypes=["movie"];
const denied={code:"PERMISSION_DENIED"};
const read=async ref=>JSON.parse((await ref.get()).data().body);

export function verifyHostIntegration({account,seed,call,ports}) {
  async function fixture(t,uid) {
    const auth=await account(uid),f=await seed(uid);
    const invoke=(name,data)=>call(name,data,auth);
    const file=await invoke("registerExport",{});
    const {input,owner}=await f.approve(file);
    await invoke("requestGrant",input);
    await f.target.delete(); // Synthetic loss only, after the immutable export.
    const slot=f.control.doc("suspension"),proof=f.op.collection("proofs").doc("settlement");
    const node=file.data.nodes[0];

    function client() {
      const path=join(tmpdir(),"sb-f5-"+randomUUID()+".json");
      t.after(()=>{if (existsSync(path)) unlinkSync(path);});
      const pending={...emptyPending(),pendingUpsertIds:[]};
      const local={markerCoverage:"verified",storageError:false,updateRequired:false,nodes:[],
        deletionMarkers:[],stagedIds:[],drafts:[],failures:[],quarantined:[],restorationReceipts:{},pending};
      const state={other:[],generation:4,current:true,active:0,closed:0,approvals:0};
      const host={uid,current:()=>state.current,readOwnerRaw:()=>canonicalJSON({uid,state:"owned",version:1}),
        captureSnapshot:()=>({matches:()=>true,inspect:()=>local}),
        captureSettlement:()=>({suspensions:()=>state.other,active:()=>state.active,hasEvidence:()=>false}),
        settle:async scope=>({...scope,settled:true}),canRelease:()=>true,
        releaseWriter:()=>{state.closed++;},waitForRelease:async()=>{},
        coordination:{generation:()=>state.generation,withExclusiveStorageAccess:async(verify,task)=>{
          assert.equal(await verify(),true);
          return task({generation:state.generation});
        }}};
      async function prepareApproval({backupInput,contracts,suspension}) {
        state.approvals++;
        const {ownership,coordination,settlement}=contracts;
        const [nodes,markers]=await Promise.all(["nodes","deletions"].map(async name=>
          (await f.user.collection(name).get()).docs.map(doc=>doc.data())));
        const cap=await captureTrustedDestination({captureId:"destination",capturedAt:new Date().toISOString(),
          accountScope:uid,ownership,coordination,settlement:{suspensions:settlement.suspensions,
            previewSuspensionId:suspension.id,settled:true,unresolvedFlights:0},localStore:{...local,revSeq:3},
          remoteCloud:{accountScope:uid,authoritativeNodes:true,authoritativeMarkers:true,
            markerCoverage:"complete",nodes,deletionMarkers:markers,revisionHighWater:3}});
        const preview=await createRestorePreview(backupInput,cap,{supportedTypes});
        const approval=await approveRestorePreview(preview,{accountScope:uid,ownershipGrantRaw:cap.ownershipGrantRaw,
          ownsAccount:ownership.hasLocalOwner,storageGeneration:coordination.generation(),
          writerLeaseCurrent:coordination.exclusiveWriter.current(),settled:true,suspended:false,
          suspensions:[suspension.id],previewSuspensionId:suspension.id,unresolvedFlights:0,
          syncState:"settled",destinationCapture:cap});
        return {preview,approval};
      }
      const row=()=>existsSync(path) ? JSON.parse(readFileSync(path,"utf8")).rows[0] : null;
      // Each invocation reopens the local journal from disk with fresh adapters.
      const run=(transport=invoke)=>{
        const store={
          getItem:key=>{
            if (!existsSync(path)) return null;
            const disk=JSON.parse(readFileSync(path,"utf8"));
            assert.equal(key,disk.key);
            return canonicalJSON(disk.rows);
          },
          setItem:(key,value)=>{
            const temp=path+".next";
            writeFileSync(temp,canonicalJSON({key,rows:JSON.parse(value)}),{flush:true});
            renameSync(temp,path);
          }
        };
        const {issuer,publicKey}=ports();
        const manager={request:(name,options,task)=>locks.request(path+name,options,task)};
        return bindFirebaseRecoveryHost({issuer,publicKey,host,store,locks:manager,call:transport,
          prepareApproval,supportedTypes}).run(operationId);
      };
      return {host,state,pending,row,run};
    }
    return {...f,owner,node,invoke,slot,proof,client};
  }

  test("F5 restart after creation and lost settlement response releases exactly once",async t=>{
    const f=await fixture(t,"restart"),c=f.client();
    await assert.rejects(c.run(async(name,data)=>{
      const result=await f.invoke(name,data);
      if (name==="create") throw Error("lost create response");
      return result;
    }),/lost create response/);
    const first=c.row(),journal=JSON.parse(first.journal);
    assert.equal(journal.status,"in-flight");
    assert.equal((await read(f.slot)).active.suspensionId,first.suspension.id);
    assert.deepEqual((await f.target.get()).data(),f.node);
    c.state.generation++;
    await assert.rejects(c.run());
    c.state.generation--;
    await assert.rejects(c.run(async(name,data)=>{
      const result=await f.invoke(name,data);
      if (name==="settleRecovery") throw Error("lost settlement response");
      return result;
    }),/lost settlement response/);
    assert.equal(c.row().released,null);
    assert.equal((await read(f.slot)).active,null);
    const committed=await f.proof.get();
    const done=await c.run();
    assert.equal(done.status,"complete");
    assert.deepEqual(done.usedAttemptIds,journal.usedAttemptIds);
    assert.deepEqual(done.manifest.suspension,first.suspension);
    assert.deepEqual(c.row().released,await read(f.proof));
    assert.equal(c.row().released.journalDigest,done.journalDigest);
    assert.deepEqual(await c.run(),done);
    assert.ok((await f.proof.get()).updateTime.isEqual(committed.updateTime));
    assert.equal((await f.op.collection("attempts").get()).size,1);
    assert.equal(c.state.approvals,1);
  });

  test("F5 separate clients cannot borrow an active hold or mutate after closure",async t=>{
    const f=await fixture(t,"concurrent"),a=f.client(),b=f.client();
    let resume,entered;
    const gate=new Promise(resolve=>{resume=resolve;}),ready=new Promise(resolve=>{entered=resolve;});
    const first=a.run(async(name,data)=>{
      if (name==="create") {entered(data);await gate;}
      return f.invoke(name,data);
    });
    const data=await Promise.race([ready,first]);
    try {
      await assert.rejects(b.run(),denied);
      assert.equal(b.state.closed,0);
      await assert.rejects(f.invoke("cancel",{...data,token:randomUUID()}),denied);
      assert.equal((await f.op.collection("reservations").get()).size,0);
      assert.equal((await read(f.slot)).active.suspensionId,a.row().suspension.id);
    } finally {resume();}
    const done=await first;
    assert.equal(done.items[0].state,"confirmed");
    await assert.rejects(f.invoke("create",data),denied);
    await assert.rejects(b.run(),denied);
    assert.equal((await f.op.collection("attempts").get()).size,1);
  });

  test("F5 cancelled dispatch and mismatched settlement preserve the original suspension",async t=>{
    const f=await fixture(t,"matching"),c=f.client();
    await assert.rejects(c.run(async(name,data)=>{
      if (name==="create") throw Error("interrupted before send");
      return f.invoke(name,data);
    }),/interrupted before send/);
    const hold=c.row().suspension,settle=c.host.settle;
    c.host.settle=async scope=>({...await settle(scope),operationId:scope.journalDigest ? "wrong" : operationId});
    await assert.rejects(c.run(),/unverified/);
    assert.equal((await read(f.slot)).active.suspensionId,hold.id);
    assert.equal(c.row().released,null);
    c.host.settle=settle;
    const journal=JSON.parse(c.row().journal);
    assert.equal(journal.status,"complete");
    assert.equal(journal.usedAttemptIds.length,2);
    const data={operationId,suspensionId:hold.id,token:hold.token,grantDigest:f.owner.grantDigest,
      journalInput:c.row().journal};
    const {journalDigest,...forged}=journal;
    forged.usedAttemptIds[0]="unregistered";
    await assert.rejects(f.invoke("settleRecovery",{...data,
      journalInput:canonicalJSON({...forged,journalDigest:digest(forged)})}),denied);
    await assert.rejects(f.invoke("settleRecovery",{...data,token:randomUUID()}),denied);
    assert.equal((await f.proof.get()).exists,false);
    assert.equal((await c.run()).journalDigest,journalDigest);
    assert.equal((await read(f.slot)).active,null);
  });

  test("F5 a valid complete journal cannot replace missing server receipt evidence",async t=>{
    const f=await fixture(t,"missing-proof"),c=f.client();
    await assert.rejects(c.run(async(name,data)=>{
      if (name==="settleRecovery") {
        const journal=JSON.parse(data.journalInput);
        assert.equal(journal.status,"complete");
        // Simulate loss only in the disposable emulator account.
        await f.op.collection("receipts").doc(journal.usedAttemptIds[0]).delete();
      }
      return f.invoke(name,data);
    }),denied);
    assert.equal((await f.proof.get()).exists,false);
    assert.equal((await read(f.slot)).active.suspensionId,c.row().suspension.id);
    assert.equal(c.row().released,null);
    assert.deepEqual((await f.target.get()).data(),f.node);
  });

  test("F5 racing destination is skipped and a substituted acknowledgement cannot release locally",async t=>{
    const f=await fixture(t,"matching-skip"),c=f.client();
    const live={...f.node,title:"Already here",rev:2};
    await assert.rejects(c.run(async(name,data)=>{
      if (name==="create") await f.target.create(live);
      const result=await f.invoke(name,data);
      if (name==="settleRecovery") return {...result,journalDigest:"0".repeat(64)};
      return result;
    }),/unverified/);
    assert.equal(c.row().released,null);
    const persisted=JSON.parse(c.row().journal);
    assert.equal(persisted.items[0].state,"skipped");
    assert.equal((await read(f.proof)).journalDigest,persisted.journalDigest);
    assert.deepEqual(await c.run(),persisted);
    assert.deepEqual((await f.target.get()).data(),live);
    assert.deepEqual(c.row().released,await read(f.proof));
  });

  test("F5 late local work and unrelated suspension survive remote settlement",async t=>{
    const f=await fixture(t,"late"),c=f.client();
    c.pending.pendingUpsertIds.push("before");
    await assert.rejects(c.run());
    assert.deepEqual(c.pending.pendingUpsertIds,["before"]);
    assert.equal(c.row(),null);
    c.pending.pendingUpsertIds.pop();
    await assert.rejects(c.run(async(name,data)=>{
      const result=await f.invoke(name,data);
      if (name==="settleRecovery") {
        c.pending.pendingUpsertIds.push("offline");
        c.state.other.push("independent");
      }
      return result;
    }));
    assert.equal((await f.proof.get()).exists,true);
    assert.equal(c.row().released,null);
    await assert.rejects(c.run());
    assert.deepEqual(c.state.other,["independent"]);
    assert.deepEqual(c.pending.pendingUpsertIds,["offline"]);
    c.state.other.pop();
    await assert.rejects(c.run());
    assert.deepEqual(c.pending.pendingUpsertIds,["offline"]);
    assert.equal(c.row().released,null);
  });

  test("F5 pending backend work prevents distributed settlement without consuming the queue",async t=>{
    const f=await fixture(t,"queue"),c=f.client();
    const queued=f.root.collection("outbox").doc("queued");
    const original={body:canonicalJSON({committed:null,original:{id:"pending",operation:"untouched"}})};
    await assert.rejects(c.run(async(name,data)=>{
      if (name==="settleRecovery") await queued.create(original);
      return f.invoke(name,data);
    }),denied);
    assert.deepEqual((await queued.get()).data(),original);
    assert.equal((await f.proof.get()).exists,false);
    assert.equal((await read(f.slot)).active.suspensionId,c.row().suspension.id);
    assert.equal(c.row().released,null);
  });
}
