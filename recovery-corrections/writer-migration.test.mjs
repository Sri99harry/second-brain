import test from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {mkdtempSync,unlinkSync,rmdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {canonicalJSON,sha256} from "../backup-corrections/backup-format.mjs";
import {deletionContext} from "../js/sync-core.js";
import {bindOrdinaryV3} from "./ordinary-v3.mjs";
import {bindWriterMigration,requireRetirement} from "./writer-migration.mjs";

const issuer=await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},false,["sign","verify"]);
const uid="fixture",id="movie-007",at="2026-12-01T00:00:00Z";
const old={uid,writerGrant:{uid,scope:"ordinary-v3",active:true,writerGeneration:1,writerId:"old",
  policyVersion:7,issuedAt:1,expiresAt:100}};
const current={uid,writerGrant:{...old.writerGrant,writerGeneration:2,writerId:"new",issuedAt:10}};
const input={id,kind:"upsert",baseRev:null,baseMarker:null,writerGeneration:1,intent:null,
  node:{id,type:"movie",title:"Synthetic",content:"Pending change",tags:[],links:[],meta:{},
    rev:1,createdAt:at,updatedAt:at}};
const next={...input,writerGeneration:2};
async function proof(fence,overrides={}) {
  const claim={domain:"second-brain/writer-retirement/v1",fence,writerDigest:await sha256(current.writerGrant),
    issuedAt:10,expiresAt:80,directNodesDenied:true,directMarkersDenied:true,offlineReplayDenied:true,
    priorDispatchFenced:true,...overrides};
  const signature=Buffer.from(await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},issuer.privateKey,
    new TextEncoder().encode(canonicalJSON(claim)))).toString("hex");
  return {signature,issuedAt:claim.issuedAt,expiresAt:claim.expiresAt};
}
function open(path) {
  const db=new DatabaseSync(path);
  const ports={db,now:()=>10,retirementKey:issuer.publicKey};
  const write=bindOrdinaryV3(ports);
  const legacy=bindOrdinaryV3({...ports,legacy:true});
  const control=bindWriterMigration(ports);
  return {db,ports,write,legacy,...control};
}
async function fixture(t,path=":memory:") {
  const f=open(path);
  t.after(()=>{if (f.db.isOpen) f.db.close();});
  f.db.prepare("INSERT INTO v3_authority VALUES(?,?,?,?,?,?)")
    .run(uid,1,7,await sha256(old.writerGrant),"origin",await sha256([]));
  f.db.prepare("INSERT INTO recovery_history VALUES(?,?,?)").run(uid,0,canonicalJSON("origin"));
  return f;
}
const activate=async(f,fence)=>f.activate(uid,fence.retirementId,current.writerGrant,await proof(fence));
const recovery=fence=>({uid,writerGeneration:2,policyVersion:7,retirementId:fence.retirementId,issuedAt:11});

test("restart while fenced preserves queued and dispatched changes and denies delayed legacy writes",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"migration-fixture-")), path=join(dir,"local.sqlite");
  const f=await fixture(t,path);
  f.queue(old,"flight",input);
  const delayed=f.dispatch(old,"flight");
  const offline={...input,id:"other",node:{...input.node,id:"other"}};
  f.queue(old,"offline",offline);
  const fence=f.revoke(uid,1);
  assert.throws(()=>f.write(delayed));
  assert.throws(()=>f.revoke(uid,1));
  f.db.close();
  const resumed=open(path);
  try {
    assert.deepEqual(resumed.resume(uid),{fence,phase:"fenced"});
    assert.throws(()=>resumed.dispatch(old,"offline"));
    assert.throws(()=>requireRetirement(resumed.ports,recovery(fence),12));
    await activate(resumed,fence);
    assert.equal(resumed.resume(uid).phase,"active");
    assert.throws(()=>resumed.legacy(delayed));
    assert.throws(()=>resumed.write(delayed));
    assert.throws(()=>resumed.dispatch(current,"offline"));
    assert.throws(()=>resumed.dispatch(current,"flight","fake-review"));
    assert.throws(()=>resumed.queue(old,"offline",input));
    assert.deepEqual(resumed.inspect(old).map(x=>[x.input,x.status]),[[input,"dispatched"],[offline,"queued"]]);
    assert.deepEqual(resumed.inspect({uid:"other"}),[]);
    assert.throws(()=>requireRetirement(resumed.ports,recovery(fence),12));
    for (const {operation,input:original} of resumed.inspect(current)) {
      const review=await sha256({uid,operation,input:original,writerDigest:await sha256(current.writerGrant)});
      const request=resumed.dispatch(current,operation,review);
      assert.throws(()=>resumed.legacy(request));
      assert.equal(resumed.write(request).node.id,original.id);
    }
    assert.equal(requireRetirement(resumed.ports,recovery(fence),12),"origin");
    assert.deepEqual(resumed.inspect(old).map(x=>x.input),[input,offline]);
  } finally {resumed.db.close();unlinkSync(path);rmdirSync(dir);}
});

test("pre-fence commit and lost acknowledgement settle once, even after writer rotation",async t=>{
  const f=await fixture(t);
  f.queue(old,"once",input);
  const request=f.dispatch(old,"once");
  const result=f.legacy(request);
  const fence=f.revoke(uid,1);
  await activate(f,fence);
  assert.equal(f.inspect(old)[0].committed,await sha256(result));
  assert.throws(()=>f.dispatch(current,"once"));
  assert.throws(()=>f.write(request));
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM v3_records").get().n,1);
  const deletion={...next,kind:"delete",node:null,baseRev:1,intent:{status:"pending",
    opId:"delete-001",at,legacy:false,lifecycle:"create",context:deletionContext(null)}};
  f.queue(current,"delete",deletion);
  const dispatched=f.dispatch(current,"delete");
  assert.throws(()=>f.legacy(dispatched));
  assert.throws(()=>f.write({auth:current,data:deletion}));
  assert.throws(()=>f.write({...dispatched,data:{...deletion,intent:{...deletion.intent,opId:"different"}}}));
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM v3_markers").get().n,0);
  assert.equal(f.write(dispatched).marker.state,"deleted");
  assert.throws(()=>f.write(dispatched));
});

test("partial, expired, mismatched and replayed attestations never authorize recovery",async t=>{
  const f=await fixture(t);
  const fence=f.revoke(uid,1);
  for (const change of [{directNodesDenied:false},{directMarkersDenied:false},{priorDispatchFenced:false},
    {offlineReplayDenied:false},{expiresAt:10},{writerDigest:"other"},{fence:{...fence,uid:"other"}}]) {
    const invalid=await proof(fence,change);
    assert.throws(()=>f.activate(uid,fence.retirementId,current.writerGrant,invalid));
    assert.equal(f.resume(uid).phase,"fenced");
  }
  await activate(f,fence);
  const grant=recovery(fence);
  assert.throws(()=>requireRetirement(f.ports,grant,80));
  assert.throws(()=>requireRetirement(f.ports,{...grant,retirementId:"other"},12));
  f.revoke(uid,2);
  assert.throws(()=>requireRetirement(f.ports,grant,12));
  await assert.rejects(activate(f,fence));
  assert.equal(f.resume(uid).phase,"fenced");
});

test("offline reconnect cannot relabel old work or overwrite a newer record after review",async t=>{
  const f=await fixture(t);
  assert.throws(()=>f.legacy({auth:old,data:input}));
  const fence=f.revoke(uid,1);
  await activate(f,fence);
  f.queue(current,"fresh",next);
  f.write(f.dispatch(current,"fresh"));
  const stale={...next,node:{...next.node,content:"Unresolved offline edit"}};
  f.queue(old,"stale",stale);
  assert.throws(()=>f.dispatch(old,"stale"));
  assert.throws(()=>f.dispatch(current,"stale"));
  const review=await sha256({uid,operation:"stale",input:stale,writerDigest:await sha256(current.writerGrant)});
  const request=f.dispatch(current,"stale",review);
  assert.throws(()=>f.write(request));
  assert.deepEqual(f.inspect(current).find(x=>x.operation==="stale"),
    {input:stale,operation:"stale",status:"dispatched",committed:null});
  assert.equal(JSON.parse(f.db.prepare("SELECT body FROM v3_records").get().body).content,input.node.content);
  assert.throws(()=>requireRetirement(f.ports,recovery(fence),12));
});

test("interrupted activation and settlement roll back without losing pending changes",async t=>{
  const f=await fixture(t), fence=f.revoke(uid,1);
  f.db.exec("CREATE TRIGGER interrupt BEFORE UPDATE ON v3_cutover BEGIN SELECT RAISE(ABORT,'fault'); END");
  await assert.rejects(activate(f,fence),/fault/);
  assert.equal(f.resume(uid).phase,"fenced");
  f.db.exec("DROP TRIGGER interrupt");
  await activate(f,fence);
  f.queue(current,"pending",next);
  const request=f.dispatch(current,"pending");
  f.db.exec("CREATE TRIGGER interrupt BEFORE UPDATE ON v3_outbox BEGIN SELECT RAISE(ABORT,'fault'); END");
  assert.throws(()=>f.write(request),/fault/);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM v3_records").get().n,0);
  assert.equal(f.inspect(current)[0].status,"dispatched");
  f.db.exec("DROP TRIGGER interrupt");
  f.revoke(uid,2);
  assert.throws(()=>f.write(request));
  assert.deepEqual(f.inspect(current)[0].input,next);
});
