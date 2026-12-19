import assert from "node:assert/strict";
import {tmpdir} from "node:os";
import {preview} from "./server.mjs";
import {withChrome} from "../v02-a13/m01-chrome.mjs";

const server=await preview(0);
const url="http://127.0.0.1:"+server.address().port+"/#/cinema/actors";
process.chdir(tmpdir());
try {
  await withChrome(async open=>{
    const tab=await open(url);
    const wait=s=>tab.wait(sel=>!!document.querySelector(sel),s);
    const click=async s=>{
      const ok=await tab.evaluate(sel=>{const b=document.querySelector(sel);if(!b)return false;b.click();return true;},s);
      assert.ok(ok,"Missing "+s);
    };
    const set=(s,v)=>tab.evaluate((sel,value)=>{
      const el=document.querySelector(sel);el.value=value;
      el.dispatchEvent(new Event("input",{bubbles:true}));
    },s,v);
    const text=s=>tab.evaluate(sel=>document.querySelector(sel)?.textContent,s);
    const route=async(hash,s)=>{
      await tab.evaluate(h=>{location.hash=h;},hash);
      await wait(s);
    };
    const reload=async s=>{
      await tab.evaluate(()=>{window.oldPage=true;location.reload();});
      await tab.wait(sel=>!window.oldPage && !!document.querySelector(sel),s);
    };
    const snapshot=()=>tab.evaluate(async()=>{
      const store=await import("/js/store.js");
      const {entries,references}=store.openCinemaNotebook();
      return {nodes:localStorage.getItem("sb:v1:nodes"),live:JSON.stringify(store.exportData().nodes),
        pending:store.pendingSyncIds(),drafts:store.pendingDrafts(),entries,references};
    });
    const rating=async update=>tab.evaluate(async update=>{
      const store=await import("/js/store.js");
      const {createEmptyRatingData}=await import("/js/cinema/ratings/rating-engine.js");
      const {ALL_CRITERIA}=await import("/js/cinema/ratings/rating-rubric.js");
      const score=(id,ratio)=>({id,criteria:Object.fromEntries(ALL_CRITERIA.map(c=>[c.id,c.max*ratio]))});
      store.openCinemaDetails("demo-0").save({ratingData:{...createEmptyRatingData(),
        viewings:update?[score("first",1)]:[score("first",1),score("rewatch",0)]}});
      if(!update){
        store.openCinemaDetails("demo-4").save({viewingData:{version:1,sessions:[
          {id:"watch",scope:"movie",completed:true,watchedOn:"2025-01-01",datePrecision:"exact"}]}});
        store.openCinemaDetails("demo-8").save({ratingData:{...createEmptyRatingData(),
          seasons:{1:{seasonNumber:1,status:"Completed",viewings:[score("s1",1)]}},
          episodes:[{...score("e1",1),seasonNumber:1,episodeNumber:1,status:"Completed"}]}});
      }
      return true;
    },update);
    const cw=".character-world ";
    try {
      await wait(".people-world");
      const before=await snapshot();
      assert.deepEqual(before.pending,[]);
      assert.ok(await rating(false));
      await reload(".people-world");
      for(const role of ["actor","director","writer","editor","cinematographer","composer","producer"]){
        await click('[data-action=world][data-key="'+role+'"]');
        await click(".pw-list [data-action=person]");
        await wait(".pw-list [data-action=title]");
        await click(".people-world [data-action=back]");
      }
      await click("[data-action=world][data-key=actor]");
      await click('[data-action=person][data-key="tmdb:101"]');
      assert.match(await text(".people-world"),/37.5.*75/);
      assert.match(await text('.pw-list [data-key="demo-4"] + p'),/watched/);
      await click(".people-world [data-action=favorite]");
      await click("[data-action=achievements]");
      await wait("[data-person-form]");
      assert.equal(await text(".artist-contributions h2"),"Ira West");
      assert.ok(await tab.evaluate(()=>document.querySelector("[name=favorite]").checked));
      await set("[name=notes]","Close reading");
      await click("[data-person-form] button");
      await click("[data-act=assess]");
      await set("[name=value]","Natural performance");
      await click("[data-assessment] button");
      await tab.wait(()=>!document.querySelector("[data-assessment]"));
      assert.match(await text(".artist-contributions"),/Natural performance/);
      await reload("[data-person-form]");
      assert.match(await text(".artist-contributions"),/Natural performance/);
      assert.match(await text(".artist-contributions"),/56.3\/75 over 2 evaluated/);
      const count=await text("[data-evaluated]");
      assert.ok(await rating(true));
      await reload("[data-evaluated]");
      assert.equal(await text("[data-evaluated]"),count);
      assert.match(await text(".artist-contributions"),/75.0\/75 over 2 evaluated/);
      console.log("PASS seven roles, filmographies, watch state, favorites, assessment reload and rating recalculation");
      await route("#/cinema/characters-world",cw+"[data-act=add]");
      await click(cw+"[data-act=add]");
      await set(cw+"[name=name]","Ash");
      const selected=await tab.evaluate(()=>{
        const inputs=[...document.querySelectorAll(".character-world [name=portrayal]")];
        const hits=inputs.filter(i=>/Blue Meridian|The Atlas Room|Ferry at Dawn/.test(i.parentElement.textContent) && i.parentElement.textContent.includes("Ash"));
        hits.forEach(i=>i.click());return hits.length;
      });
      assert.equal(selected,3);
      await set(cw+"[name=personality]","Curious");
      await set(cw+"[name=quotes]","First line");
      await click(cw+"[data-form] button[type=submit]");
      await wait(cw+"[data-act=edit]");
      await click(cw+"[data-act=edit]");
      await set(cw+"[name=arc]","New direction");
      await click(cw+"[data-form] button[type=submit]");
      await wait(cw+"[data-act=edit]");
      await reload(cw+"[data-act=open]");
      await click(cw+"[data-act=open]");
      for(const value of ["Curious","Favorite","First line","New direction","Ira West","Kai Sol"])
        assert.ok((await text(cw.trim())).includes(value),value);
      await click(cw+'[data-act=actor][data-id="tmdb:101"]');
      await wait(".people-world [data-action=character]");
      assert.match(await text(".people-world"),/Close reading/);
      await click(".people-world [data-action=character]");
      await wait(cw+'[data-act=title][data-id="demo-0"]');
      await click(cw+'[data-act=title][data-id="demo-0"]');
      await wait(".cd-cast-card small button");
      await click(".cd-cast-card small button");
      await wait(cw+"[data-act=edit]");
      assert.deepEqual(await snapshot(),before);
      console.log("PASS recurring character creation, edit, three portrayals, reload, performer and title links");
      console.log("PASS unchanged stored and live nodes, existing journal/art, drafts and empty sync queue");
    } catch(error){
      console.log(await tab.evaluate(()=>[location.hash,document.querySelector("#view h1")?.textContent,
        document.querySelector("#view [role=status]")?.textContent?.slice(0,140)]));
      throw error;
    }
  });
} finally {server.close();server.closeAllConnections();}
