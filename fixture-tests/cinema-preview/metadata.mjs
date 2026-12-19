import assert from "node:assert/strict";
import {tmpdir} from "node:os";
import {preview} from "./server.mjs";
import {withChrome} from "../v02-a13/m01-chrome.mjs";

const server=await preview(0);
const url="http://127.0.0.1:"+server.address().port+"/#/cinema/title/demo-0";
process.chdir(tmpdir());
try {
  await withChrome(async open=>{
    const tab=await open(url);
    const wait=s=>tab.wait(sel=>!!document.querySelector(sel),s);
    const click=s=>tab.evaluate(sel=>document.querySelector(sel).click(),s);
    const set=(s,v)=>tab.evaluate((sel,value)=>{
      const input=document.querySelector(sel);
      input.value=value;
      input.dispatchEvent(new Event("input",{bubbles:true}));
    },s,v);
    const lookup=()=>click("[data-lookup] button[type=submit]");
    const openPanel=()=>click("[data-action=metadata]");
    const status=text=>tab.wait(t=>document.querySelector("#cinema-metadata [role=status]")?.textContent.includes(t),text);
    const read=()=>tab.evaluate(async()=>{
      const store=await import("/js/store.js");
      const {cinemaRecords}=await import("/js/cinema/metadata.js");
      const {metadata,...personal}=store.openCinemaDetails("demo-0");
      const {entries,references}=store.openCinemaNotebook();
      return {base:{nodes:localStorage.getItem("sb:v1:nodes"),personal,entries,references,queue:store.pendingSyncIds()},
        movie:cinemaRecords().find(n=>n.id==="demo-0"),metadata};
    });
    try {
      await wait(".cd-hero");
      await tab.evaluate(async()=>{
        const store=await import("/js/store.js");
        const {createEmptyRatingData}=await import("/js/cinema/ratings/rating-engine.js");
        store.openCinemaDetails("demo-0").save({wantToRewatch:true,
          ratingData:{...createEmptyRatingData(),viewings:[{id:"r",criteria:{story:8}}]},
          viewingData:{version:1,sessions:[{id:"v",scope:"movie",completed:true,watchedOn:"2025-01-01"}]},
          relationships:[{id:"link",sourceId:"demo-0",targetId:"demo-book",type:"adapted-from"}]});
        const book=store.openCinemaNotebook();
        book.saveReference({id:"art",titleId:"demo-0",title:"Scene",techniqueIds:[],screenshots:[]});
        book.saveEntry({id:"journal",titleId:"demo-0",referenceId:"art",text:"Comment"});
      });
      const before=await read();
      assert.deepEqual(before.base.queue,[]);
      await openPanel();
      await lookup();
      await wait("[data-matches] button");
      await click("[data-matches] button");
      await status("TMDB details saved");
      const first=await read();
      assert.equal(first.movie.meta.tmdbId,9001);
      assert.equal(first.movie.meta.tmdbRating,7.1);
      assert.equal(first.movie.meta.overview,before.movie.meta.overview);
      assert.equal(first.movie.meta.watchProviders.flatrate[0].name,"Demo Stream");
      await click("[data-corrections] summary");
      await set("[data-overrides] [name=originalTitle]","My alternate name");
      await set("[data-overrides] [name=overview]","Personal synopsis");
      await click("[data-overrides] button");
      await status("Manual corrections saved");
      await lookup();
      await status("Availability lookup incomplete");
      await tab.evaluate(()=>location.reload());
      await tab.wait(()=>performance.getEntriesByType("navigation")[0]?.type==="reload" && !!document.querySelector(".cd-hero"));
      const after=await read();
      assert.equal(after.movie.meta.tmdbRating,7.2);
      assert.equal(after.movie.meta.originalTitle,"My alternate name");
      assert.equal(after.movie.meta.overview,"Personal synopsis");
      assert.equal(after.movie.meta.watchProviders.flatrate[0].name,"Demo Stream");
      assert.deepEqual(after.base,before.base);
      assert.match(await tab.evaluate(()=>document.querySelector(".cd-synopsis").textContent),/Personal synopsis/);
      console.log("PASS title match, manual protection, refresh, missing listings, reload and personal data");
      await tab.evaluate(()=>{location.hash="#/cinema/title/demo-6";});
      await tab.wait(()=>document.querySelector(".cd-hero h1")?.textContent==="Signal House");
      await openPanel();
      await lookup();
      await wait("[data-matches] button");
      await click("[data-matches] button");
      await status("TMDB details saved");
      await wait(".cd-episode");
      assert.equal(await tab.evaluate(()=>document.querySelectorAll(".cd-episode").length),2);
      console.log("PASS TV match and episode rendering");
      await tab.evaluate(()=>{location.hash="#/cinema/title/demo-1";});
      await tab.wait(()=>document.querySelector(".cd-hero h1")?.textContent==="The Glass Tide");
      await openPanel();
      await set("[data-lookup] [name=query]","Blue Meridian");
      await lookup();
      await wait("[data-matches] button");
      await click("[data-matches] button");
      await status("already exists");
      await tab.evaluate(()=>{location.hash="#/cinema/formats/movies";});
      await wait("[data-library]");
      await click(".cinema-library-page [data-open-media]");
      await wait("#media-q");
      await set("#media-q","Blue Meridian");
      await wait("[data-pick]");
      await click("[data-pick]");
      await tab.wait(()=>document.querySelector(".cd-hero h1")?.textContent==="Blue Meridian");
      assert.deepEqual((await read()).base,before.base);
      console.log("PASS duplicate rejection on link and add, unchanged title records and empty pending queue");
      const add=async()=>{
        await tab.evaluate(()=>{location.hash="#/cinema/formats/movies";});
        await wait("[data-library]");
        await click(".cinema-library-page [data-open-media]");
        await wait("#media-q");
      };
      for (const format of ["movies","web-series","sitcoms","miniseries","documentaries","documentary-series"]) {
        await add();
        await click("[data-media-manual]");
        const title="Manual "+format;
        await set("#media-manual-title",title);
        await set("#media-manual-format",format);
        await set("#media-manual-year","2024");
        await click("#media-manual-form button");
        await tab.wait(name=>document.querySelector(".cd-hero h1")?.textContent===name,title);
        await openPanel();
        await click("[data-corrections] summary");
        await set("[data-overrides] [name=overview]","Manual "+format);
        await click("[data-overrides] button");
        await status("Manual corrections saved");
        const stored=await tab.evaluate(async name=>{
          const {cinemaRecords}=await import("/js/cinema/metadata.js");
          return cinemaRecords().find(n=>n.title===name);
        },title);
        assert.equal(stored.meta.formatId,format);
        assert.equal(stored.meta.overview,title);
        assert.equal(stored.type,["movies","documentaries"].includes(format)?"movie":"series");
      }
      await add();
      await set("#media-q","Synthetic Horizon");
      await wait("[data-pick]");
      await click("[data-pick]");
      await tab.wait(()=>document.querySelector(".cd-hero h1")?.textContent==="Synthetic Horizon");
      await openPanel();
      await lookup();
      await status("Availability lookup incomplete");
      const last=await tab.evaluate(async()=>{
        const {cinemaRecords}=await import("/js/cinema/metadata.js");
        return cinemaRecords().filter(n=>n.meta?.tmdbId===9900);
      });
      assert.equal(last.length,1);
      assert.equal(last[0].meta.tmdbRating,7.2);
      console.log("PASS manual creation and editing in all six formats, new TMDB title and refresh");
    } catch(error) {
      console.log(await tab.evaluate(()=>[location.hash,document.querySelector("h1")?.textContent,
        document.querySelector("#cinema-metadata [role=status]")?.textContent,document.querySelector("#media-results")?.textContent?.slice(0,90)]));
      throw error;
    }
  });
} finally {server.close();server.closeAllConnections();}
