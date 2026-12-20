import test from "node:test";
import assert from "node:assert/strict";
import {once} from "node:events";
import {readFileSync,mkdtempSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {site} from "../fixture-tests/v02-a13/m01-site.mjs";
import {withChrome} from "../fixture-tests/v02-a13/m01-chrome.mjs";
import {read,put,request} from "./emulator-fixture.mjs";

const policy=JSON.parse(read("compatibility.json"));
const configure=value=>put("owner","/appMeta/compatibility",value);
const servers=[];
process.chdir(mkdtempSync(join(tmpdir(),"sb-spark-s4a-")));
async function device(open) {
  const host=site(name=>readFileSync(join(process.env.SB_TEST_TOOLS,"sdk",name),"utf8"),true);
  servers.push(host.server);
  host.server.listen(0,"127.0.0.1");
  await once(host.server,"listening");
  host.upgrade();
  const url="http://127.0.0.1:"+host.server.address().port+"/rules.html?spark";
  const tab=await open(url);
  async function boot() {
    const result=await tab.evaluate(async()=>{
      try {
        window.fb=await import("/adapter.mjs");
        window.store=await import("/js/store.js");
        window.sync=await import("/js/sync.js");
        window.seed=await import("/cinema-probe.mjs");
        window.uid=await seed.setup(false);
        window.state=()=>store.captureCinemaSyncState(uid);
        window.pending=()=>state().operations.filter(o=>o.base?.opId!==o.opId);
        window.longId="人/%2F".repeat(60);
        window.begin=async()=>{
          const {watchCompatibility}=await import("/js/version-check.js");
          window.closePolicy=watchCompatibility({
            uid,current:()=>fb.auth.currentUser?.uid===uid && store.hasLocalOwner(uid),
            listen:(next,error)=>fb.onSnapshot(fb.doc(fb.db,"appMeta","compatibility"),
              {includeMetadataChanges:true},next,error),
            start:grant=>sync.startSync(fb.auth.currentUser,grant).catch(e=>window.failure=e.message),
            pause:sync.stopSync,report:status=>window.policyStatus=status
          });
        };
        return {uid};
      } catch(e) { return {error:e.message,stack:e.stack}; }
    });
    assert.ok(result.uid,JSON.stringify(result));
    return result.uid;
  }
  async function settled(count) {
    try {
      await tab.wait(n=>sync.syncStatus()==="synced" && state().operations.length===n &&
        !pending().length && sync.previewSettlementReady({uid}),count);
    } catch {
      assert.fail(JSON.stringify(await tab.evaluate(()=>({status:sync.syncStatus(),policy:window.policyStatus,
        failure:window.failure,total:state().operations.length,pending:pending().map(o=>o.record?.type??o.kind),
        streams:["nodes","deletions","cinemaRecords","cinemaMarkers"].map(k=>!!fb.confirmedDoc(k,"film")),
        transactions:fb.gate.started,evidence:sync.exportSettlementEvidence(uid).unresolvedFlights}))));
    }
  }
  return {...tab,boot,settled,reload:async()=>{await tab.navigate(url);return boot();}};
}

test("S4A authenticated V3 lifecycle on two isolated browser origins",async t=>{
  try {
    await withChrome(async open=>{
      const a=await device(open), uid=await a.boot();
      await put("owner","/appMeta/owner",{uid});
      const collection=name=>request("owner","/users/"+uid+"/"+name).then(r=>r.documents??[]);
      await t.test("durable edits survive restart and ordinary V3 policy grants no Cinema access",async()=>{
        await configure({...policy,cinemaProtocol:0});
        const before=await a.evaluate(()=>{
          seed.seedPersonalRecords();
          store.openCinemaNotebook().savePerson(longId,{notes:"long",favorite:false});
          store.setSettings({cinemaFormats:{formats:[{id:"film",name:"Film",icon:"Film",episodic:false}]}});
          return pending().map(o=>o.opId);
        });
        assert.equal(before.length,22);
        assert.equal(await a.reload(),uid);
        await a.evaluate(()=>begin());
        await a.wait(()=>sync.syncStatus()==="synced");
        assert.deepEqual(await a.evaluate(()=>pending().map(o=>o.opId)),before);
        assert.equal((await collection("cinemaRecords")).length,0);
      });
      await t.test("fresh Spark policy drains exact heads through S3 and persists all 20 kinds",async()=>{
        await configure(policy);
        await a.settled(22);
        const live=await collection("cinemaRecords");
        assert.equal(live.length,22);
        assert.equal(new Set(live.map(d=>d.fields.type.stringValue)).size,20);
        assert.ok(live.some(d=>d.fields.id.stringValue.startsWith("s2-")));
        assert.equal((await collection("cinemaUsed")).length,22);
      });
      const b=await device(open);
      assert.equal(await b.boot(),uid);
      await t.test("authoritative listeners receive without republishing",async()=>{
        await b.evaluate(()=>begin());
        await b.settled(22);
        assert.deepEqual(await b.evaluate(()=>[
          store.openCinemaNotebook().people[longId].notes,store.openCinemaDetails("film").viewingData.sessions[0].note,
          store.getSettings().cinemaFormats.formats[0].id,JSON.parse(store.openCinemaLibrarySettings().getItem()).saved[0].id,
          store.openCinemaNotebook().entries[0].referenceId]),["long","first","film","preset","ref"]);
        assert.equal((await collection("cinemaUsed")).length,22);
      });
      await t.test("open editor survives its acknowledgement and sends the next exact base",async()=>{
        const expected=await a.evaluate(()=>{
          fb.gate.ack={promise:new Promise(resolve=>window.releaseAck=resolve)};
          window.book=store.openCinemaNotebook();
          book.savePerson(longId,{notes:"second"});
          return pending()[0].opId;
        });
        // A confirmed listener echo must not settle an in-flight transaction.
        await a.wait(async id=>{
          const op=pending()[0];
          if (op?.opId!==id) return false;
          const {cloudPair}=await import("/js/cinema/cloud-contract.js");
          const [doc]=await cloudPair(op,uid);
          return fb.confirmedDoc("cinemaRecords",doc.id)?.data().meta.opId===id;
        },expected);
        assert.deepEqual(await a.evaluate(()=>{
          const held=[pending()[0].opId,sync.previewSettlementReady({uid})];
          fb.gate.ack=null;
          releaseAck();
          return held;
        }),[expected,false]);
        await a.settled(22);
        await b.wait(()=>store.openCinemaNotebook().people[longId].notes==="second");
        await a.evaluate(()=>book.savePerson(longId,{notes:"third"}));
        await a.settled(22);
        await b.wait(()=>store.openCinemaNotebook().people[longId].notes==="third");
        await b.evaluate(()=>closePolicy());
        assert.equal((await collection("cinemaUsed")).length,24);
      });
      await t.test("policy revocation holds a pending delete until reauthorized",async()=>{
        await configure({...policy,blockedVersions:[policy.minClientVersion]});
        await a.wait(()=>sync.syncStatus()==="idle");
        const op=await a.evaluate(()=>{book.deleteEntry("journal");return pending()[0].opId;});
        assert.equal((await collection("cinemaMarkers")).length,0);
        await configure(policy);
        await a.settled(22);
        const [marker]=await collection("cinemaMarkers");
        assert.equal(marker.fields.revisions.arrayValue.values[0].mapValue.fields.opId.stringValue,op);
        assert.equal((await collection("cinemaRecords")).length,21);
        await b.evaluate(()=>begin());
        await b.settled(22);
        assert.deepEqual(await b.evaluate(()=>[store.openCinemaNotebook().entries.length,
          state().operations.find(o=>o.kind==="delete")?.opId]),[0,op]);
        await b.evaluate(()=>closePolicy());
        assert.equal(await a.reload(),uid);
        await a.evaluate(()=>begin());
        await a.settled(22);
        assert.equal((await collection("cinemaUsed")).length,25);
      });
      await t.test("legacy rows and an unbased deletion remain local while independent edits upload",async()=>{
        await a.evaluate(()=>{
          const key="sb:v1:cinema-local:"+[uid,"partial",store.get("partial").createdAt].map(encodeURIComponent).join(":");
          // Use a previously empty scope so no existing snapshot is rewritten.
          const legacy=key.replace(":partial:",":retired:");
          localStorage.setItem(legacy,JSON.stringify({version:1,viewingData:{version:1,sessions:[{id:"original"}]},ratingData:null}));
          const editor=store.openCinemaNotebook();
          editor.saveEntry({id:"never",titleId:"film",text:"local"});
          editor.deleteEntry("never");
          editor.savePerson("extra",{notes:"new"});
        });
        await a.wait(()=>pending().length===1 && sync.syncStatus()==="error");
        assert.deepEqual(await a.evaluate(()=>[state().legacy[0].meta.sourceId,pending()[0].kind]),["original","delete"]);
        assert.equal((await collection("cinemaMarkers")).length,1);
        assert.equal((await collection("cinemaUsed")).length,26);
      });
    });
  } finally { for(const server of servers) server.close(); }
});
