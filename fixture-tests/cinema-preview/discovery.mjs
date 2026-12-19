import assert from "node:assert/strict";
import {tmpdir} from "node:os";
import {preview} from "./server.mjs";
import {withChrome} from "../v02-a13/m01-chrome.mjs";

const server=await preview(0);
const url="http://127.0.0.1:"+server.address().port+"/#/cinema/formats/movies";
process.chdir(tmpdir());
try {
  await withChrome(async open=>{
    const tab=await open(url);
    const wait=s=>tab.wait(sel=>!!document.querySelector(sel),s);
    const click=s=>tab.evaluate(sel=>document.querySelector(sel).click(),s);
    const field=(s,v,event="change")=>tab.evaluate((sel,value,type)=>{
      const el=document.querySelector(sel);
      if(!el) throw Error("Missing field "+sel);
      el.value=value;
      el.dispatchEvent(new Event(type,{bubbles:true}));
    },s,v,event);
    const ids=()=>tab.evaluate(()=>[...document.querySelectorAll("[data-title-format]")].map(e=>e.dataset.titleFormat));
    const reload=async selector=>{
      await tab.evaluate(()=>{window.beforeReload=true;location.reload();});
      await tab.wait(sel=>!window.beforeReload && !!document.querySelector(sel),selector);
    };
    const baseline=()=>tab.evaluate(async()=>{
      const store=await import("/js/store.js");
      return {nodes:localStorage.getItem("sb:v1:nodes"),memory:JSON.stringify(store.exportData().nodes),
        queue:store.pendingSyncIds(),drafts:store.pendingDrafts()};
    });
    const rel=".cinema-rel ";
    const add=()=>click(rel+'[data-act="add"]');
    const submit=async(id,type)=>{
      await field(rel+"[data-target]",id);
      await field(rel+"[name=type]",type);
      await click(rel+"[type=submit]");
    };
    const go=async(hash,sel)=>{
      await tab.evaluate(h=>{location.hash=h;},hash);
      await wait(sel);
    };
    const openLink=async(id,back)=>{
      await click(rel+'[data-act=open][data-id="'+id+'"]');
      await wait(rel+'[data-act=open][data-id="'+back+'"]');
    };
    const remove=async()=>{
      await tab.evaluate(()=>{window.confirm=()=>true;});
      await click(rel+'[data-act=remove]');
      await tab.wait(()=>!document.querySelector(".cinema-rel article"));
    };
    try {
      await wait("[data-library]");
      const before=await baseline();
      assert.ok(before.nodes);
      assert.deepEqual(before.queue,[]);
      assert.equal((await ids()).length,6);
      // One older movie has no meta.formatId. Browsing its settings override
      // must neither stamp a format onto the node nor enqueue an upsert.
      await tab.evaluate(async()=>{
        const store=await import("/js/store.js");
        store.setSettings({cinemaFormats:{assignments:{"demo-5":"documentaries"}}});
      });
      await reload("[data-library]");
      assert.equal((await ids()).length,5);
      assert.ok(!(await ids()).includes("demo-5"));
      assert.deepEqual(await baseline(),before);
      await tab.evaluate(async()=>{
        const store=await import("/js/store.js");
        store.setSettings({cinemaFormats:{assignments:{"demo-5":"movies"}}});
      });
      await reload("[data-library]");
      assert.equal((await ids()).length,6);
      assert.deepEqual(await baseline(),before);
      console.log("PASS legacy assignment and unchanged existing titles, no upsert");
      await field("#libSearch","last train","input");
      assert.deepEqual(await ids(),["demo-2"]);
      await field("#libSearch","","input");
      await click("[data-lib-filters-btn]");
      await click('.lib-ms-trigger[data-group=genre]');
      await click('[data-lib-group=genre][value=Adventure]');
      await click('[data-lib-group=genre][value=Mystery]');
      assert.equal((await ids()).length,4);
      await field("[data-lib-mode=genre]","all");
      assert.deepEqual(await ids(),["demo-2"]);
      await field("[data-lib-mode=genre]","any");
      await field("#lib-runtimeMax","84");
      await field("#lib-addedFrom","2025-02-01");
      await click("[data-lib-action=apply-drawer]");
      await field("#libSort","title-asc");
      await click("[data-lib-view=list]");
      assert.deepEqual(await ids(),["demo-4","demo-2","demo-1"]);
      await click("[data-lib-action=random]");
      assert.match(await tab.evaluate(()=>document.querySelector(".lib-pick").textContent),/Last Train North/);
      await click('[data-lib-tab="to-watch"]');
      assert.deepEqual(await ids(),["demo-2"]);
      await click("[data-lib-presets] summary");
      await field("#libPresetName","Adventure picks","input");
      await tab.evaluate(()=>document.querySelector("[data-lib-preset-form]").requestSubmit());
      await wait("[data-lib-action=apply-preset]");
      await click(".lib-chipbar [data-lib-clear]");
      assert.equal((await ids()).length,2);
      await reload("[data-library]");
      await click("[data-lib-presets] summary");
      await click("[data-lib-action=apply-preset]");
      assert.deepEqual(await ids(),["demo-2"]);
      await click(".lib-row-inner");
      await wait(".cd-hero");
      await click('.cinema-back[href="#/cinema/formats/movies"]');
      await wait(".lib-row-inner");
      assert.deepEqual(await ids(),["demo-2"]);
      assert.equal(await tab.evaluate(()=>document.querySelector("#libSort").value),"title-asc");
      await click("[data-lib-action=delete-preset]");
      await click(".lib-chipbar [data-lib-clear]");
      await click("[data-lib-tab=all]");
      console.log("PASS search, any/all, date, runtime, sort, filtered random, named query reload, back and delete");
      await go("#/cinema/title/demo-0",".cinema-rel");
      await add();
      await submit("demo-1","sequel-to");
      await wait(rel+"article");
      await reload(".cinema-rel article");
      await openLink("demo-1","demo-0");
      await add();
      await submit("demo-0","prequel-to");
      assert.match(await tab.evaluate(()=>document.querySelector(".cinema-rel [role=status]").textContent),/already exists/);
      await click(rel+"[data-act=cancel]");
      await click(rel+"[data-act=edit]");
      assert.equal(await tab.evaluate(()=>document.querySelector(".cinema-rel [data-source]").disabled),true);
      await submit("demo-1","remake-of");
      await wait(rel+"article");
      await openLink("demo-0","demo-1");
      await reload(".cinema-rel article");
      assert.equal(await tab.evaluate(()=>document.querySelector(".cinema-rel article b").textContent),"Remake of");
      await remove();
      await reload(".cinema-rel");
      assert.equal(await tab.evaluate(()=>document.querySelectorAll(".cinema-rel article").length),0);
      await add();
      await submit("demo-book","adapted-from");
      await wait(rel+"article");
      await openLink("demo-book","demo-0");
      await remove();
      await add();
      await submit("demo-0","adapted-into");
      await wait(rel+"article");
      await openLink("demo-0","demo-book");
      await reload(".cinema-rel article");
      assert.equal(await tab.evaluate(()=>document.querySelector(".cinema-rel article b").textContent),"Adapted from");
      await remove();
      console.log("PASS relationship create, reverse duplicate rejection, edit, both directions, Literature, delete, reload");
      await tab.evaluate(async()=>{
        const store=await import("/js/store.js");
        const {createEmptyRatingData}=await import("/js/cinema/ratings/rating-engine.js");
        const {ALL_CRITERIA}=await import("/js/cinema/ratings/rating-rubric.js");
        const criteria=Object.fromEntries(ALL_CRITERIA.map(c=>[c.id,c.max]));
        store.openCinemaDetails("demo-0").save({ratingData:{...createEmptyRatingData(),viewings:[{id:"max",criteria}]}});
      });
      await go("#/cinema/formats/movies","[data-library]");
      await click("[data-lib-filters-btn]");
      await field("#lib-score75Min","74");
      assert.deepEqual(await ids(),["demo-0"]);
      for(const group of ["verdict","excellence","sourceType"]){
        await click('.lib-ms-trigger[data-group="'+group+'"]');
        await click('[data-lib-group="'+group+'"]');
        assert.deepEqual(await ids(),["demo-0"]);
      }
      await reload("[data-library]");
      assert.deepEqual(await ids(),["demo-0"]);
      assert.equal(await tab.evaluate(()=>document.querySelectorAll("[data-lib-action=apply-preset]").length),0);
      assert.deepEqual(await baseline(),before);
      console.log("PASS advanced score, verdict, criterion excellence, source and unchanged titles, drafts and empty sync queue");
    } catch(error) {
      console.log(await tab.evaluate(()=>[location.hash,document.querySelector("h1")?.textContent,
        document.querySelector(".lib-chipbar")?.textContent.trim().slice(-100),
        document.querySelector(".cinema-rel [role=status]")?.textContent]));
      throw error;
    }
  });
} finally {server.close();server.closeAllConnections();}
