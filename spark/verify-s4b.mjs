import test from "node:test";
import assert from "node:assert/strict";
import {device,servers,policy,configure,withChrome,put,request} from "./s4-browser-fixture.mjs";

test("S4B Cinema dispatch recovery and conflicting devices",async t=>{
  try {
    await withChrome(async open=>{
      const a=await device(open), b=await device(open);
      const uid=await a.boot();
      assert.equal(await b.boot(),uid);
      await put("owner","/appMeta/owner",{uid});
      await configure(policy);
      const list=async name=>(await request("owner","/users/"+uid+"/"+name)).documents??[];
      const used=async()=> (await list("cinemaUsed")).map(d=>d.name.split("/").at(-1));
      const ready=async tab=>{
        await tab.evaluate(()=>begin());
        await tab.settled(3);
      };
      await a.evaluate(()=>{
        const book=store.openCinemaNotebook();
        book.savePerson(longId,{notes:"original"});
        book.saveEntry({id:"journal",titleId:"film",text:"original"});
        book.saveTechnique({id:"tech",name:"Light"});
      });
      await ready(a);
      await ready(b);
      await t.test("lost reply reconciles the original operation without a second write",async()=>{
        const opId=await a.evaluate(async()=>{
          window.sdk=await import("/js/firebase.js");
          sdk.loseNextWriteAck();
          store.openCinemaNotebook().savePerson(longId,{notes:"committed"});
          return pending()[0].opId;
        });
        await a.wait(()=>sdk.ackLost());
        await a.settled(3);
        await b.wait(()=>store.openCinemaNotebook().people[longId].notes==="committed");
        assert.ok((await used()).includes(opId));
        assert.equal((await used()).length,4);
      });
      await t.test("interruption before commit retries only the armed operation",async()=>{
        const opId=await a.evaluate(()=>{
          sdk.interruptNextCommit();
          store.openCinemaNotebook().saveTechnique({id:"tech",name:"Shadow"});
          return pending()[0].opId;
        });
        await a.wait(()=>sync.exportSettlementEvidence(uid).suspensions.length===1);
        assert.ok(!(await used()).includes(opId));
        await a.settled(3);
        assert.ok((await used()).includes(opId));
        assert.equal((await used()).length,5);
      });
      await t.test("closed browser after delete commit retains its flight offline and verifies the marker on reconnect",async()=>{
        const id=await a.evaluate(()=>{
          fb.gate.ack={promise:new Promise(()=>{})};
          store.openCinemaNotebook().deleteEntry("journal");
          return pending()[0].opId;
        });
        await a.wait(()=>!!fb.confirmedDoc("cinemaMarkers","cinema_journal:journal"));
        assert.ok((await used()).includes(id));
        assert.equal(await a.reload(),uid);
        await a.evaluate(async()=>{await fb.disableNetwork(fb.db); await begin();});
        await a.wait(()=>window.policyStatus==="waiting-for-policy");
        assert.deepEqual(await a.evaluate(()=>[pending()[0].opId,sync.exportSettlementEvidence(uid).unresolvedFlights]),[id,1]);
        await a.evaluate(()=>fb.enableNetwork(fb.db));
        await a.settled(3);
        await b.wait(()=>!store.openCinemaNotebook().entries.length);
        assert.equal((await list("cinemaMarkers")).length,1);
        assert.equal((await used()).length,6);
      });
      await t.test("two clients race one revision, preserving the losing edit and the winning server body",async()=>{
        const tabs=[a,b];
        const ids=await Promise.all(tabs.map((tab,i)=>tab.evaluate(index=>{
          fb.gate.txPause=Promise.withResolvers();
          store.openCinemaNotebook().savePerson(longId,{notes:"client "+index});
          return pending()[0].opId;
        },i)));
        await Promise.all(tabs.map(tab=>tab.wait(()=>fb.gate.txWaiting)));
        await Promise.all(tabs.map(tab=>tab.evaluate(()=>fb.gate.txPause.resolve())));
        await Promise.all(tabs.map(tab=>tab.wait(()=>sync.previewSettlementReady({uid}) &&
          (store.cinemaConflicts(uid).size===1 || !pending().length))));
        const loser=await a.evaluate(()=>store.cinemaConflicts(uid).size===1) ? 0 : 1;
        const offline=tabs[loser], writer=tabs[1-loser];
        await writer.settled(3);
        const versions=()=>[
          pending().find(o=>o.record?.type==="cinema_person_pref").opId,store.openCinemaNotebook().people[longId].notes,
          [...store.cinemaConflicts(uid).values()][0].remote.record.meta.value.notes
        ];
        const expected=[ids[loser],"client "+loser,"client "+(1-loser)];
        assert.deepEqual(await offline.evaluate(versions),expected);
        assert.equal((await used()).length,7);
        assert.ok(!(await used()).includes(ids[loser]));
        await offline.evaluate(()=>fb.disableNetwork(fb.db));
        await offline.wait(()=>sync.syncStatus()==="idle");
        const independent=await offline.evaluate(()=>{
          const book=store.openCinemaNotebook();
          let blocked=false;
          try { book.savePerson(longId,{notes:"replace pending"}); } catch { blocked=true; }
          if (!blocked) throw Error("Conflict pin missing");
          book.saveTechnique({id:"tech",name:"Offline"});
          return pending().find(o=>o.record.type==="cinema_technique").opId;
        });
        assert.equal(await offline.reload(),uid);
        await offline.evaluate(async()=>{await fb.disableNetwork(fb.db);await begin();});
        await offline.wait(()=>window.policyStatus==="waiting-for-policy");
        assert.deepEqual(await offline.evaluate(versions),expected);
        await offline.evaluate(()=>fb.enableNetwork(fb.db));
        await offline.wait(()=>pending().length===1 && sync.syncStatus()==="error");
        assert.deepEqual(await offline.evaluate(versions),expected);
        await writer.wait(()=>store.openCinemaNotebook().techniques[0].name==="Offline");
        assert.ok((await used()).includes(independent));
        assert.equal((await list("cinemaRecords")).length,2);
        assert.equal((await used()).length,8);

        await offline.evaluate(()=>fb.disableNetwork(fb.db));
        await offline.wait(()=>sync.syncStatus()==="idle");
        await writer.evaluate(()=>store.openCinemaNotebook().saveEntry({id:"other",titleId:"film",text:"server"}));
        await writer.settled(4);
        await offline.evaluate(()=>fb.enableNetwork(fb.db));
        await offline.wait(()=>store.openCinemaNotebook().entries.length===1);
        await offline.evaluate(()=>fb.disableNetwork(fb.db));
        await offline.wait(()=>sync.syncStatus()==="idle");
        await offline.evaluate(()=>store.openCinemaNotebook().saveEntry({id:"other",titleId:"film",text:"unsent"}));
        await writer.evaluate(()=>store.openCinemaNotebook().deleteEntry("other"));
        await writer.settled(4);
        await offline.evaluate(()=>fb.enableNetwork(fb.db));
        await offline.wait(()=>store.cinemaConflicts(uid).size===2);
        assert.deepEqual(await offline.evaluate(()=>[pending().length,store.openCinemaNotebook().entries[0].text,
          [...store.cinemaConflicts(uid).values()].some(c=>c.remote.kind==="delete")]),[2,"unsent",true]);
        assert.equal((await list("cinemaRecords")).length,2);
        assert.equal((await list("cinemaMarkers")).length,2);
      });
      await t.test("restart preserves an armed edit when the server has advanced beyond it",async()=>{
        const opId=await a.evaluate(()=>{
          fb.gate.ack={promise:new Promise(()=>{})};
          store.openCinemaNotebook().saveTechnique({id:"tech",name:"Interrupted"});
          return pending().find(o=>o.record?.type==="cinema_technique").opId;
        });
        await b.wait(()=>store.openCinemaNotebook().techniques[0].name==="Interrupted");
        await b.evaluate(()=>store.openCinemaNotebook().saveTechnique({id:"tech",name:"Later"}));
        await b.wait(()=>!pending().some(o=>o.record?.type==="cinema_technique"));
        const operations=await used();
        assert.ok(operations.includes(opId));

        assert.equal(await a.reload(),uid);
        const evidence=await a.evaluate(()=>sync.exportSettlementEvidence(uid));
        assert.equal(evidence.unresolvedFlights,1);
        await a.evaluate(()=>begin());
        await a.wait(()=>sync.syncStatus()==="error" && fb.gate.finished>0);
        assert.deepEqual(await a.evaluate(()=>sync.exportSettlementEvidence(uid)),evidence);
        assert.deepEqual(await a.evaluate(()=>[
          pending().find(o=>o.record?.type==="cinema_technique").opId,
          store.openCinemaNotebook().techniques[0].name
        ]),[opId,"Interrupted"]);
        assert.deepEqual((await used()).sort(),operations.sort());
      });
    });
  } finally { for(const server of servers) server.close(); }
});
