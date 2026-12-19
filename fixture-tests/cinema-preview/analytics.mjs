import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { calculateAnalytics } from "../../js/cinema/analytics/analytics.js";
import { adaptAnalyticsSessions } from "../../js/cinema/analytics-adapter.js";
import { preview } from "./server.mjs";
import { withChrome } from "../v02-a13/m01-chrome.mjs";

const title = {id:"series",type:"series",title:"Fixture",meta:{seasonDetails:[{seasonNumber:1,episodeCount:2}]}};
const sessions = adaptAnalyticsSessions(title, {sessions:[
  {id:"series",scope:"series",completed:true,durationMinutes:80},
  {id:"season",scope:"season",seasonNumber:1,completed:true,durationMinutes:80},
  {id:"episode",scope:"episode",seasonNumber:1,episodeNumber:1,completed:true,durationMinutes:40},
  {id:"special",scope:"episode",seasonNumber:0,episodeNumber:1,completed:true},
]});
const totals = calculateAnalytics({titles:[title],sessions,ratings:[
  {titleId:title.id,system:"75",criteria:{story:0},verdict:"Unfinished"},
]});
assert.equal(totals.watchedTitles,1);
assert.equal(totals.sessions,2);
assert.equal(totals.completedSeriesViewings,1);
assert.equal(totals.seasonViewings,1);
assert.equal(totals.episodeViewings,2);
assert.equal(totals.totalMinutes,80);
assert.equal(totals.unknownTime,1);
assert.deepEqual(Object.keys(totals.ratingsByScale["75"].criteria),[]);
assert.equal(calculateAnalytics({titles:[title],sessions:sessions.filter(s=>s.id==="special")}).completedSeriesViewings,0);
console.log("PASS Analytics calculations: overlapping scopes, specials, unknown time and unrated criteria");

const server = await preview(0);
const url = "http://127.0.0.1:"+server.address().port+"/#/cinema/analytics";
process.chdir(tmpdir());
try {
  await withChrome(async open => {
    const tab=await open(url);
    const ready=()=>tab.wait(()=>Boolean(document.querySelector(".cinema-analytics [data-output]")));
    await ready();
    const baseline=await tab.evaluate(async()=>{
      const store=await import("/js/store.js");
      const {createEmptyRatingData}=await import("/js/cinema/ratings/rating-engine.js");
      const {ALL_CRITERIA}=await import("/js/cinema/ratings/rating-rubric.js");
      const criteria=Object.fromEntries(ALL_CRITERIA.map(c=>[c.id,c.max]));
      const ratingData={...createEmptyRatingData(),seasons:{1:{seasonNumber:1,status:"Completed",
        viewings:[{id:"season-rating",criteria}]}},episodes:[{id:"episode-rating",seasonNumber:1,episodeNumber:8,status:"Completed",criteria}]};
      const nodes=store.exportData().nodes;
      store.openCinemaDetails("demo-8").save({ratingData,wantToRewatch:true,viewingData:{version:1,sessions:[
        {id:"episode-first",scope:"episode",seasonNumber:1,episodeNumber:8,completed:true,datePrecision:"exact",watchedOn:"2025-02-10",durationMinutes:42},
        {id:"episode-second",scope:"episode",seasonNumber:1,episodeNumber:8,completed:true,datePrecision:"year",watchedYear:2025},
      ]}});
      const book=store.openCinemaNotebook();
      book.saveEntry({id:"analytics-note",titleId:"demo-8",text:"Synthetic journal"});
      book.saveReference({id:"analytics-art",titleId:"demo-8",title:"Synthetic reference",techniqueIds:[],screenshots:[]});
      return JSON.stringify(nodes);
    });
    await tab.evaluate(()=>location.reload());
    await ready();
    const rendered=await tab.evaluate(async()=>{
      const store=await import("/js/store.js");
      const root=document.querySelector(".cinema-analytics");
      return {nodes:JSON.stringify(store.exportData().nodes),pending:store.pendingSyncIds(),
        metrics:Object.fromEntries([...root.querySelectorAll(".ca-metrics > div")].map(el=>[el.querySelector("span").textContent,el.querySelector("strong").textContent])),
        panels:Object.fromEntries([...root.querySelectorAll(".ca-panel")].map(el=>[el.querySelector("h2").textContent,el.innerText])),
        sections:root.innerText};
    });
    assert.equal(rendered.nodes,baseline);
    assert.deepEqual(rendered.pending,[]);
    for(const [key,value] of Object.entries({"Viewing sessions":"2","Completed series viewings":"0","Known viewing hours":"0.7","Episode rewatches":"1","Want to Rewatch":"1","Journal entries":"1","Art references":"1"}))
      assert.equal(rendered.metrics[key],value,key);
    assert.match(rendered.panels["Highest-rated seasons /75"],/Winter Radio.*Season 1/);
    assert.match(rendered.panels["Highest-rated episodes /75"],/Winter Radio.*S1E8/);
    assert.match(rendered.panels["Monthly sessions"],/2025-02\s+1/);
    assert.match(rendered.panels["Yearly sessions"],/2025\s+2/);
    for(const kind of ["Genre","Language","Country","Industry"]) assert.ok(rendered.panels[kind+" distribution"],kind);
    for(const role of ["actors","directors","writers","editors","cinematographers","composers","producers"]) assert.ok(rendered.panels["Most watched "+role],role);
    assert.match(rendered.sections,/Lifetime viewing/);
    assert.match(rendered.sections,/1 sessions with incomplete or unknown time/);
    await tab.evaluate(()=>{
      const from=document.querySelector('[name="from"]');
      from.value="2026-01-01";
      from.dispatchEvent(new Event("change",{bubbles:true}));
    });
    assert.equal(await tab.evaluate(()=>document.querySelector(".ca-metrics > div strong").textContent),"0");
    console.log("PASS integrated Analytics: saved data after reload, rankings, lifetime and period filters, unchanged library and empty sync queue");
  });
} finally {server.close();server.closeAllConnections();}
