import assert from "node:assert/strict";
import {preview} from "./server.mjs";
import {withChrome} from "../v02-a13/m01-chrome.mjs";
import {CINEMA_ENTRANCE_CATEGORIES} from "../../js/cinema-entrance.js";

const server=await preview(0);
const origin="http://127.0.0.1:"+server.address().port;
try {
  await withChrome(async open=>{
    const tab=await open(origin+"/#/home");
    const visible=selector=>tab.wait(s=>!!document.querySelector(s)?.getClientRects().length,selector);
    const click=async selector=>{
      await visible(selector);
      await tab.evaluate(s=>document.querySelector(s).click(),selector);
    };
    const route=async hash=>{
      await tab.wait(h=>location.hash===h && !document.querySelector("#view .error-banner") &&
        !!document.querySelector("#view")?.children.length,hash);
    };
    try {
      await tab.wait(()=>window.__sbGate && !document.documentElement.classList.contains("is-locked"));
      await click('[data-brain-enter]');
      await click('[data-brain-node="cinema"]');
      await tab.wait(()=>document.querySelector(".ce-play span")?.textContent==="Start projection");
      await click(".ce-play");
      await visible(".ce-collection.show a");
      assert.equal(await tab.evaluate(()=>document.querySelectorAll(".ce-collection a").length),12);
      for (const {route:hash,name} of CINEMA_ENTRANCE_CATEGORIES) {
        await click('.ce-collection.show a[href="'+hash+'"]');
        await route(hash);
        await tab.wait(()=>!document.querySelector(".ce") && document.querySelector("#view").innerText.length>10);
        if (await tab.evaluate(()=>!!document.querySelector(".cat-grid"))) {
          await click(".cat-card:not(.is-missing)");
          await visible(".lib-card-inner, .lib-row-inner");
          await click('.cinema-back[href="'+hash+'"]');
          await visible(".cat-grid");
        }
        console.log("PASS",name);
        await click('#view .cinema-back[href="#/cinema"], #view [data-action="back"]');
        await visible(".ce-collection.show a");
      }
      await click('.ce-collection a[href="#/cinema/formats"]');
      await visible(".lib-format-card");
      const formats=await tab.evaluate(()=>Array.from(document.querySelectorAll(".lib-format-card"),a=>a.hash));
      assert.equal(formats.length,6);
      for (const hash of formats) {
        await click('.lib-format-card[href="'+hash+'"]');
        await visible("[data-lib-search]");
        const titles='.lib-card-inner, .lib-row-inner';
        await visible(titles);
        if (hash.endsWith("/movies")) {
          await click('[data-lib-tab="favorites"]');
          await tab.wait(s=>document.querySelectorAll(s).length===1,titles);
          await click('[data-lib-tab="all"]');
          await tab.wait(s=>document.querySelectorAll(s).length===6,titles);
          await tab.evaluate(()=>{
            const input=document.querySelector("[data-lib-search]");
            input.value="Blue Meridian";
            input.dispatchEvent(new Event("input",{bubbles:true}));
          });
          await tab.wait(s=>document.querySelectorAll(s).length===1,titles);
          await click("[data-lib-filters-btn]");
          await click('[data-lib-action="apply-drawer"]');
        }
        await click(titles);
        await visible(".cd-hero");
        await click('[aria-label="Title navigation"] a');
        await route(hash);
        await visible("[data-lib-search]");
        if(hash.endsWith("/movies")) {
          assert.equal(await tab.evaluate(()=>document.querySelector("[data-lib-search]").value),"Blue Meridian");
          await tab.evaluate(()=>{
            const select=document.querySelector('[data-title-format="demo-0"]');
            select.value="documentaries";
            select.dispatchEvent(new Event("change",{bubbles:true}));
          });
          await tab.wait(()=>!!document.querySelector(".lib-empty"));
        }
        await click('.cinema-back[href="#/cinema/formats"]');
        await visible(".lib-format-card");
        console.log("PASS",hash,"→ title → library → formats");
      }
      await click('[data-format-move="1"]:not([disabled])');
      await tab.wait(first=>document.querySelector(".lib-format-card").hash!==first,formats[0]);
      await tab.evaluate(()=>location.reload());
      await tab.wait(()=>performance.getEntriesByType("navigation")[0]?.type==="reload" &&
        !!document.querySelector(".lib-format-card"));
      assert.equal(await tab.evaluate(()=>document.querySelector(".lib-format-card").hash),formats[1]);
      await click('.lib-format-card[href="#/cinema/formats/documentaries"]');
      await visible('[data-title-format="demo-0"]');
      await click('.cinema-back[href="#/cinema/formats"]');
      await click('a[href="#/cinema/all"]');
      await visible("#cinema-q");
      await tab.evaluate(()=>{
        const input=document.querySelector("#cinema-q");
        input.value="Blue Meridian";
        input.dispatchEvent(new Event("input",{bubbles:true}));
      });
      await click('#cinema-body a[href="#/cinema/title/demo-0"]');
      await visible(".cd-hero");
      await click('[aria-label="Title navigation"] a');
      await visible("#cinema-q");
      assert.equal(await tab.evaluate(()=>document.querySelector("#cinema-q").value),"Blue Meridian");
      assert.equal(await tab.evaluate(()=>performance.getEntriesByType("resource")
        .filter(r=>r.name.startsWith("http") && new URL(r.name).origin!==location.origin).length),0);
      console.log("PASS local search, favorites, filter drawer, format reassignment and reorder after reload, all titles and isolation");
    } catch (error) {
      console.log(await tab.evaluate(()=>({hash:location.hash,gate:!!window.__sbGate,
        view:document.querySelector("#view")?.innerText.slice(0,200),
        classes:document.querySelector(".ce-collection")?.className})));
      throw error;
    }
  });
} finally {server.close(); server.closeAllConnections();}
