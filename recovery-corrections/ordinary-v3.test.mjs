import test from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {canonicalJSON,sha256} from "../backup-corrections/backup-format.mjs";
import {activeDeletionRevision,deletionContext} from "../js/sync-core.js";
import {bindOrdinaryV3} from "./ordinary-v3.mjs";

const uid="local-owner",id="film-007",at="2026-12-01T00:00:00Z",later="2026-12-02T00:00:00Z";
const node={id,type:"movie",title:"One",content:"Synthetic",tags:[],links:[],meta:{},
  createdAt:at,updatedAt:at,rev:1};
const create={kind:"upsert",id,writerGeneration:7,baseRev:null,baseMarker:null,node,intent:null};
const update={...create,baseRev:1,node:{...node,rev:2,title:"Two",updatedAt:later}};
function remove(baseRev=1,baseMarker=null,opId="delete-0001") {
  return {...create,kind:"delete",node:null,baseRev,baseMarker,intent:{opId,at,legacy:false,
    status:"pending",lifecycle:"create",context:deletionContext(baseMarker)}};
}
function restore(marker,rev=2) {
  return {...create,kind:"restore",baseMarker:marker,node:{...node,rev,updatedAt:later},
    intent:{at:later,restoreId:"restore-001",revision:activeDeletionRevision(marker),
      opId:marker.revisions.at(-1).opId,opState:"bound-revision",legacy:false,cancelled:false}};
}
async function fixture(t) {
  const db=new DatabaseSync(":memory:");
  t.after(()=>db.close());
  let time=Date.parse(later);
  const write=bindOrdinaryV3({db,now:()=>time++});
  const writerGrant={uid,writerId:"local-session",scope:"ordinary-v3",active:true,
    writerGeneration:7,policyVersion:2,issuedAt:time-1,expiresAt:time+10000};
  const auth={uid,writerGrant};
  // Explicit synthetic baseline only. This does not issue a recovery proof.
  db.prepare("INSERT INTO recovery_history VALUES(?,?,?)").run(uid,0,canonicalJSON("fixture"));
  db.prepare("INSERT INTO v3_authority VALUES(?,?,?,?,?,?)").run(uid,7,2,
    await sha256(writerGrant),"fixture",await sha256([]));
  const save=data=>write({auth,data});
  const snapshot=()=>["v3_authority","v3_records","v3_markers","recovery_history"]
    .map(table=>db.prepare("SELECT * FROM "+table).all());
  function refuses(data) {
    const before=snapshot();
    assert.throws(()=>save(data));
    assert.deepEqual(snapshot(),before);
  }
  return {db,auth,save,write,snapshot,refuses,expire:()=>{time=writerGrant.expiresAt-1;}};
}

test("only a current protected owner grant can write, including delayed dispatch",async t=>{
  const {db,auth,write,refuses,snapshot}=await fixture(t);
  for (const forged of [null,{}, {...auth,uid:"other"}, ...[
    {uid:"other"},{writerId:"another"},{active:false},{scope:"additions-only"},
    {writerGeneration:8},{policyVersion:1}
  ].map(change=>({uid,writerGrant:{...auth.writerGrant,...change}}))])
    assert.throws(()=>write({auth:forged,data:create}));
  refuses({...create,uid});
  refuses({...create,writerGeneration:6});
  db.exec("UPDATE v3_authority SET writerGeneration=8");
  refuses(create);
  refuses({...create,writerGeneration:8});
  db.exec("UPDATE v3_authority SET writerGeneration=7,policyVersion=3");
  refuses(create);
  db.exec("UPDATE v3_authority SET policyVersion=2,writerDigest=NULL");
  refuses(create);
  assert.equal(snapshot()[1].length,0);
});

test("compare revisions and validate exact M01 identity, schemas and tracking",async t=>{
  const {save,refuses}=await fixture(t);
  for (const change of [{rev:0},{type:"future"},{schemaVersion:2},{meta:{schemaVersion:2}},
    {id:"another"},{deleted:true},{title:"a".repeat(513)}])
    refuses({...create,node:{...node,...change}});
  const tracked={...node,schemaVersion:1,meta:{schemaVersion:1},fm:{title:at},fr:{title:1}};
  assert.equal(save({...create,node:tracked}).node.id,id);
  refuses(create);
  refuses(update);
  const next={...tracked,rev:2,updatedAt:later,title:"Two",fm:{title:later},fr:{title:2}};
  for (const change of [{createdAt:later},{rev:1},{fm:{}},{fr:{}},{meta:{}}])
    refuses({...update,node:{...next,...change}});
  assert.equal(save({...update,node:next}).node.title,"Two");
  refuses({...update,node:{...next,rev:3}});
});

test("V3 merge preserves newer remote fields and rejects a competing stale base",async t=>{
  const {save,refuses}=await fixture(t);
  const original={...node,content:"Current",fm:{content:later,title:at},fr:{content:1,title:1}};
  save({...create,node:original});
  const edit={...update,node:{...update.node,content:"Older",fm:{title:later,content:at},
    fr:{title:2,content:1}}};
  const merged=save(edit).node;
  assert.equal(merged.content,"Current");
  assert.equal(merged.title,"Two");
  assert.deepEqual(merged.fm,{title:later,content:later});
  assert.equal(merged.rev,2);
  refuses({...edit,node:{...edit.node,rev:3}});
  refuses(remove(1));
});

test("a missing origin never authorizes a new node from an apparently empty ledger",async t=>{
  const {db,refuses}=await fixture(t);
  db.exec("UPDATE v3_authority SET origin='other'");
  refuses(create);
});

test("delete, explicit restore and re-delete preserve IDs, pending input and every image",async t=>{
  const {save,refuses,snapshot}=await fixture(t);
  save(create);
  const pending=remove(), original=structuredClone(pending);
  const first=save(pending);
  assert.deepEqual(pending,original);
  assert.equal(first.node,null);
  assert.equal(snapshot()[1][0].body,null);
  assert.equal(first.marker.revisions[0].opId,pending.intent.opId);
  refuses(pending);
  refuses({...create,baseMarker:first.marker,node:update.node});
  const request=restore(first.marker);
  for (const change of [{cancelled:true},{legacy:true},{revision:"wrong"},{opId:"wrong"},
    {opState:"new-import"},{opState:"legacy-ambiguous"}])
    refuses({...request,intent:{...request.intent,...change}});
  refuses({...request,node});
  const second=save(request);
  assert.equal(second.marker.state,"superseded");
  assert.equal(second.node.deleted,false);
  assert.equal(second.node.id,id);
  refuses(request);
  refuses(remove(2,second.marker));
  refuses(remove(2,null,"delete-0002"));
  const third=save(remove(2,second.marker,"delete-0002"));
  assert.deepEqual(third.marker.revisions.map(r=>r.action),["deleted","restored","deleted"]);
  assert.deepEqual(snapshot()[3].slice(1).map(row=>JSON.parse(row.image)),
    [first.marker,second.marker,third.marker]);
  refuses({...restore(third.marker,3),intent:request.intent});
});

test("missing or corrupt ledger, marker and stale deletion context fail closed",async t=>{
  const {db,save,refuses}=await fixture(t);
  save(create);
  refuses(remove(2));
  const op=remove();
  for (const change of [{context:null},{legacy:true},{status:"ambiguous"},{lifecycle:"retire"},{opId:"short"}])
    refuses({...op,intent:{...op.intent,...change}});
  const {marker}=save(op);
  const request=restore(marker);
  db.exec("DELETE FROM v3_markers");
  refuses(request);
  db.prepare("INSERT INTO v3_markers VALUES(?,?,?)").run(uid,id,canonicalJSON(marker));
  db.exec("UPDATE v3_authority SET eventsDigest='invalid'");
  refuses(request);
});

test("expiry and failures after staging roll back node, marker and ledger together",async t=>{
  for (const sql of [
    "CREATE TRIGGER fail BEFORE INSERT ON v3_markers BEGIN SELECT RAISE(ABORT,'fault'); END",
    "CREATE TRIGGER fail AFTER INSERT ON v3_markers BEGIN UPDATE v3_authority SET writerGeneration=9; END",
    "CREATE TRIGGER fail AFTER INSERT ON v3_markers BEGIN UPDATE v3_records SET rev=99; END",
    "CREATE TRIGGER fail AFTER INSERT ON v3_markers BEGIN DELETE FROM v3_markers; END",
    null
  ]) {
    const {save,db,expire,refuses}=await fixture(t);
    save(create);
    if (sql) db.exec(sql);
    else expire();
    refuses(remove());
  }
});

test("M01 revision capacity never truncates prior deletions",async t=>{
  const {save,refuses}=await fixture(t);
  save(create);
  let marker=null;
  for (let i=1;i<=9;i++) {
    marker=save(remove(i,marker,"delete-op-"+i)).marker;
    if (i<9) marker=save(restore(marker,i+1)).marker;
  }
  assert.equal(marker.revisions.length,17);
  refuses(restore(marker,10));
});
