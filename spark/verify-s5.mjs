import test from "node:test";
import assert from "node:assert/strict";
import {device,servers,policy,configure,withChrome,put,request} from "./s4-browser-fixture.mjs";

test("S5 preserves local, synchronized and unresolved Cinema across restart and export",async()=>{
  try {
    await withChrome(async open=>{
      const a=await device(open), b=await device(open);
      const uid=await a.boot();
      assert.equal(await b.boot(),uid);
      await put("owner","/appMeta/owner",{uid});
      await configure(policy);
      const list=async name=>(await request("owner","/users/"+uid+"/"+name)).documents??[];
      const titles=await b.evaluate(()=>store.all().filter(n=>["film","series"].includes(n.id))
        .map(({id,type,createdAt,meta})=>({id,type,createdAt,meta})));

      await a.evaluate(()=>{
        const book=store.openCinemaNotebook();
        book.savePerson("same",{notes:"identical"});
        book.savePerson("different",{notes:"server first"});
        book.saveEntry({id:"retired",titleId:"film",text:"old journal"});
        book.saveEntry({id:"received",titleId:"series",text:"synchronized journal"});
        return begin();
      });
      await a.settled(4);
      await a.evaluate(()=>store.openCinemaNotebook().deleteEntry("retired"));
      await a.wait(()=>state().operations.some(o=>o.kind==="delete" && o.base?.opId===o.opId));
      await a.settled(4);

      await b.evaluate(()=>{
        localStorage.setItem("sb:v1:cinema-notebook:"+encodeURIComponent(uid),JSON.stringify({
          version:1, entries:[], references:[], techniques:[], people:[
            {id:"same",notes:"identical",favorite:false},
            {id:"different",notes:"device",favorite:false},
            {id:"unmatched",notes:"device only",favorite:false}
          ]
        }));
        return begin();
      });
      await b.wait(()=>sync.syncStatus()==="error" && state().operations.length===2 &&
        store.captureCinemaBackupState(uid).unresolved?.length===1);
      assert.equal((await list("cinemaUsed")).length,5);

      await a.evaluate(()=>store.openCinemaNotebook().savePerson("different",{notes:"server second"}));
      await a.settled(4);
      await b.wait(()=>store.captureCinemaBackupState(uid).unresolved?.length===2);
      assert.equal(await b.reload(),uid);
      const exported=await b.evaluate(async()=>{
        await fb.disableNetwork(fb.db);
        const book=store.openCinemaNotebook();
        let blocked=false;
        try { book.saveEntry({id:"retired",titleId:"film",text:"reappeared"}); }
        catch { blocked=true; }
        book.saveEntry({id:"pending",titleId:"film",text:"local edit"});
        const {exportSettingsBackup}=await import("/js/backup-export.js");
        const {decodeBackup}=await import("/backup-corrections/backup-format.mjs");
        const {json}=await exportSettingsBackup();
        const {data,manifest,version}=await decodeBackup(json);
        await fb.enableNetwork(fb.db);
        const {previewBackup}=await import("/js/backup-preview.js");
        const preview=await previewBackup(json);
        return {blocked,version,cinema:data.cinema,manifest,preview,
          titles:data.nodes.filter(n=>["film","series"].includes(n.id)).map(({id,type,createdAt,meta})=>({id,type,createdAt,meta})),
          entries:store.openCinemaNotebook().entries.map(e=>e.id)};
      });
      assert.ok(exported.blocked);
      assert.equal(exported.version,3);
      assert.deepEqual(exported.titles,titles);
      assert.deepEqual(exported.entries.sort(),["pending","received"]);
      assert.deepEqual(exported.cinema.legacy.map(r=>r.meta.value.notes),["identical","device","device only"]);
      assert.deepEqual(exported.cinema.unresolved.map(o=>o.record.meta.value.notes),["server first","server second"]);
      const operations=exported.cinema.operations;
      assert.equal(operations.filter(o=>o.kind==="delete").length,1);
      assert.equal(operations.find(o=>o.record?.meta.sourceId==="pending").base,undefined);
      const received=operations.find(o=>o.record?.meta.sourceId==="received");
      assert.equal(received.opId,received.base.opId);
      assert.equal(exported.manifest.scope,"device");
      assert.equal(exported.manifest.counts.cinemaUnresolved,2);
      assert.equal(exported.cinema.publicationEnabled,false);
      assert.equal(exported.preview.cinema.reviewOnly,true);
      assert.equal(exported.preview.cinema.unresolved,2);
      assert.deepEqual(exported.preview.publicationCandidates,[]);
      assert.equal((await list("cinemaRecords")).length,3);
      assert.equal((await list("cinemaMarkers")).length,1);
      assert.equal((await list("cinemaUsed")).length,6);
    });
  } finally { for (const server of servers) server.close(); }
});
