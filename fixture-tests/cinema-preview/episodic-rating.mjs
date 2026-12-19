import assert from "node:assert/strict";
import {preview} from "./server.mjs";
import {withChrome} from "../v02-a13/m01-chrome.mjs";
const server=await preview(0);
const url="http://127.0.0.1:"+server.address().port+"/#/cinema/title/demo-8";
try {
  await withChrome(async open=>{
    const tab=await open(url);
    const wait=selector=>tab.wait(s=>!!document.querySelector(s),selector);
    const click=selector=>tab.evaluate(s=>document.querySelector(s)?.click(),selector);
    const read=()=>tab.evaluate(async()=>{
      const store=await import("/js/store.js");
      const local=store.openCinemaDetails("demo-8");
      return {history:local.viewingData?.sessions||[],ratings:local.ratingData?.episodes||[],want:local.wantToRewatch,
        text:document.querySelector("#view")?.innerText||""};
    });
    await wait("[data-quick-ep='1:8']");
    assert.match((await tab.evaluate(()=>document.querySelector("#view").innerText)),/0 \/ 10 distinct regular episodes/);
    await click('[data-action="rewatch-intent"]');
    assert.equal((await read()).want,true);
    await tab.evaluate(()=>{
      const input=document.querySelector('[data-vh-input="episodeNumber"]');
      input.value="8"; input.dispatchEvent(new Event("input",{bubbles:true}));
      document.querySelector('[data-action="save-session"]')?.click();
    });
    await tab.wait(()=>document.querySelectorAll("[data-edit-session]").length===1).catch(async error=>{
      console.log(await tab.evaluate(()=>({alerts:[...document.querySelectorAll('[role="alert"]')].map(e=>e.textContent),
        status:[...document.querySelectorAll('[role="status"]')].map(e=>e.textContent),
        form:document.querySelector('[data-viewing-form]')?.innerText,
        inputs:[...document.querySelectorAll('[data-vh-input]')].map(e=>[e.dataset.vhInput,e.value])}))); throw error;
    });
    const logged=await read();
    assert.equal(logged.history.length,1,logged.text.slice(-500));
    assert.equal(logged.history[0].episodeNumber,8);
    assert.equal(logged.want,true);
    assert.match(logged.text,/1 \/ 10 distinct regular episodes \(10%\)/);
    assert.match(logged.text,/TIMES WATCHED\s+0/i);
    await click('[data-rate-ep="1:8"]');
    await wait("[data-slider-for]");
    const scope=await tab.evaluate(()=>document.querySelector('[data-slider-for]')?.closest(".sbr-root")?.innerText||document.querySelector("#view").innerText);
    assert.match(scope,/Rate Episode/);
    assert.equal(await tab.evaluate(()=>document.querySelectorAll("[data-slider-for]").length),10);
    await tab.evaluate(()=>{
      const fields=[...document.querySelectorAll("[data-slider-for]")];
      fields.forEach(input=>{input.value=input.max;input.dispatchEvent(new Event("input",{bubbles:true}));});
      document.querySelector('[data-action="save"]')?.click();
    });

    const saved=await read();
    assert.equal(saved.ratings.length,1);
    assert.equal(saved.ratings[0].seasonNumber,1);
    assert.equal(saved.ratings[0].episodeNumber,8);
    assert.equal(saved.want,true);
    await tab.evaluate(()=>location.reload());
    await wait("[data-quick-ep='1:8']").catch(async error=>{
      console.log(await tab.evaluate(()=>({hash:location.hash,lock:document.querySelector("#lock")?.innerText,
        alerts:[...document.querySelectorAll('[role="alert"]')].map(e=>e.textContent),
        view:document.querySelector("#view")?.innerText?.slice(0,500)}))); throw error;
    });
    const reopened=await read();
    assert.equal(reopened.ratings.length,1);
    assert.equal(reopened.history.length,1);
    assert.equal(reopened.want,true);
    assert.match(reopened.text,/1 \/ 10 distinct regular episodes \(10%\)/);
    console.log("PASS episode 8 rate eligibility/save/reload; progress 1/10; series count 0; rewatch intention preserved");
  });
} finally {server.close();server.closeAllConnections();}
