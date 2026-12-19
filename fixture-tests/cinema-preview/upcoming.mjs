import assert from "node:assert/strict";
import {tmpdir} from "node:os";
import {preview} from "./server.mjs";
import {withChrome} from "../v02-a13/m01-chrome.mjs";

const server=await preview(0);
const url="http://127.0.0.1:"+server.address().port+"/#/cinema/upcoming";
process.chdir(tmpdir());
try {
  await withChrome(async open=>{
    const tab=await open(url);
    const wait=s=>tab.wait(sel=>!!document.querySelector(sel),s);
    const click=s=>tab.evaluate(sel=>document.querySelector(sel).click(),s);
    const text=()=>tab.evaluate(()=>document.querySelector(".cinema-upcoming").innerText);
    const region=code=>tab.evaluate(value=>{
      const input=document.querySelector("[data-region]");
      input.value=value;
      input.dispatchEvent(new Event("change",{bubbles:true}));
    },code);
    const base=()=>tab.evaluate(async()=>{
      const store=await import("/js/store.js");
      return {nodes:localStorage.getItem("sb:v1:nodes"),queue:store.pendingSyncIds()};
    });
    const action=async (act,title)=>assert.ok(await tab.evaluate((key,name)=>{
      const btn=[...document.querySelectorAll("[data-act="+key+"]")].find(b=>b.closest("article").querySelector("b").textContent===name);
      btn?.click();
      return !!btn;
    },act,title),act+" "+title);
    const refresh=async title=>{
      await action("refresh",title);
      await wait("[data-region]:enabled");
      return text();
    };
    await wait("[data-region]");
    const initial=await base();
    assert.ok(initial.nodes);
    assert.match(await text(),/Estimated year/);
    await click("[data-alerts]");
    assert.match(await refresh("Last Train North"),/No offers listed/);
    assert.doesNotMatch(await text(),/is now available/);
    const offers=await refresh("Last Train North");
    for(const term of ["Subscription","Free Screen","Ad Screen","Demo Rentals","Demo Shop","Previously","is now available in IN"])
      assert.ok(offers.includes(term),term);
    await click("[data-act=notify]");
    assert.doesNotMatch(await text(),/is now available/);
    await action("follow","City of Kites");
    assert.match(await refresh("City of Kites"),/S1 E2[^]*?Confirmed by TMDB/);
    await click("[data-watchlist]");
    assert.doesNotMatch(await text(),/City of Kites/);
    await click("[data-watchlist]");
    assert.match(await refresh("Last Train North"),/Stale/);
    assert.match(await refresh("Last Train North"),/Provider lookup failed/);
    await region("US");
    assert.doesNotMatch(await text(),/Demo Shop/);
    assert.match(await refresh("Last Train North"),/US Rentals/);
    await tab.evaluate(()=>location.reload());
    await tab.wait(()=>performance.getEntriesByType("navigation")[0]?.type==="reload" && !!document.querySelector("[data-region]"));
    assert.match(await text(),/US Rentals/);
    assert.match(await text(),/S1 E2/);
    assert.equal(await tab.evaluate(()=>document.querySelector("[data-alerts]").checked),true);
    await region("IN");
    assert.match(await text(),/Demo Shop/);
    assert.doesNotMatch(await text(),/is now available/);
    await action("availability","Last Train North");
    await wait(".cd-hero");
    assert.match(await tab.evaluate(()=>document.body.innerText),/Demo Shop/);
    assert.deepEqual(await base(),initial);
    console.log("PASS calendar, region, five offer modes, changes, alerts, stale/failure, follows, watchlist, reload, title, records and sync");
  });
} finally {server.close();server.closeAllConnections();}
