import assert from "node:assert/strict";
import {preview} from "./server.mjs";
import {withChrome} from "../v02-a13/m01-chrome.mjs";

const server = await preview(0);
const title = "http://127.0.0.1:" + server.address().port + "/#/cinema/title/demo-0";
try {
  await withChrome(async open => {
    let tab = await open(title);
    const wait = selector => tab.wait(s => !!document.querySelector(s), selector);
    const click = selector => tab.evaluate(s => document.querySelector(s).click(), selector);
    const read = () => tab.evaluate(async () => {
      const store = await import("/js/store.js");
      const {ratingData,viewingData} = store.openCinemaDetails("demo-0");
      return {ratingData, viewingData, nodes:localStorage.getItem("sb:v1:nodes"),
        queue:store.pendingSyncIds(), score:document.querySelector(".cd-score")?.textContent};
    });
    const log = async date => {
      await tab.evaluate(value => {
        const precision = document.querySelector('[data-vh-input="datePrecision"]');
        precision.value = value ? "exact" : "unknown";
        precision.dispatchEvent(new Event("input",{bubbles:true}));
        const input = document.querySelector('[data-vh-input="watchedOn"]');
        if (input) { input.value = value; input.dispatchEvent(new Event("input",{bubbles:true})); }
      },date);
      await click('[data-action="save-session"]');
    };
    const rate = async delta => {
      const count = await tab.evaluate(delta => {
        const fields = [...document.querySelectorAll("[data-slider-for]")];
        fields.forEach((input,index) => {
          input.value = Number(input.max) - (index === 0 ? delta : 0);
          input.dispatchEvent(new Event("input",{bubbles:true}));
        });
        return fields.length;
      },delta);
      assert.equal(count,10);
      await click('[data-action="save"]');
    };
    try {
      await wait(".cd-hero");
      const before = await read();
      await log("2025-02-01");
      await click("[data-edit-session]");
      await log("2025-02-02");
      await log("2025-04-03");
      const history = (await read()).viewingData.sessions;
      assert.deepEqual(history.map(s=>s.watchedOn).sort(),["2025-02-02","2025-04-03"]);
      console.log("PASS viewing date edit and rewatch");
      const linked = await tab.evaluate(()=>document.querySelector("[data-rate-session]").dataset.rateSession);
      await click("[data-rate-session]");
      await wait("[data-slider-for]");
      await rate(0);
      const initial = (await read()).ratingData.viewings[0];
      assert.equal(initial.viewingId,linked);
      assert.equal(Object.keys(initial.criteria).length,10);
      await click("[data-edit-entry]");
      await tab.evaluate(()=>{
        const write = Storage.prototype.setItem;
        Storage.prototype.setItem = function(key,value) {
          if (key.startsWith("sb:v1:cinema-local:")) throw new DOMException("Test refusal","QuotaExceededError");
          return write.call(this,key,value);
        };
        window.restoreWrites = () => { Storage.prototype.setItem = write; };
      });
      try {
        await rate(0.5);
        await wait(".sbr-feedback-error");
        assert.deepEqual((await read()).ratingData.viewings[0],initial);
      } finally {
        await tab.evaluate(()=>window.restoreWrites());
      }
      await click('[data-action="save"]');
      const saved = await read();
      assert.equal(saved.ratingData.viewings.length,1);
      assert.equal(saved.ratingData.viewings[0].id,initial.id);
      assert.notDeepEqual(saved.ratingData.viewings[0].criteria,initial.criteria);
      assert.equal(saved.nodes,before.nodes);
      assert.deepEqual(saved.queue,before.queue);
      console.log("PASS 10 scores, refused edit, retry, linked rating, original nodes and pending queue");
      await click(".stage2-back-row a");
      await wait(".cd-hero");
      await tab.evaluate(()=>location.reload());
      await tab.wait(()=>performance.getEntriesByType("navigation")[0]?.type==="reload" &&
        document.querySelectorAll("[data-edit-session]").length===2);
      const check = async () => {
        const current = await read();
        assert.deepEqual(current.viewingData,saved.viewingData);
        assert.deepEqual(current.ratingData,saved.ratingData);
        assert.match(current.score,/74\.5.*75/);
        assert.equal(current.nodes,before.nodes);
      };
      await check();
      await tab.close();
      tab = await open(title);
      await wait(".cd-hero");
      await check();
      console.log("PASS reload, close and reopen, title score and viewing history");
      await click('[data-delete-session="'+linked+'"]');
      await click('[data-confirm-delete][data-policy="unlink"]');
      const after = await read();
      assert.equal(after.viewingData.sessions.length,1);
      assert.equal(after.ratingData.viewings.length,1);
      assert.ok(!after.ratingData.viewings[0].viewingId);
      assert.deepEqual(after.ratingData.viewings[0].criteria,saved.ratingData.viewings[0].criteria);
      assert.equal(after.nodes,before.nodes);
      console.log("PASS delete viewing and retain unlinked rating");
    } catch (error) {
      console.log(await tab.evaluate(()=>({route:location.hash,alerts:[...document.querySelectorAll("#view [role=alert]")].map(x=>x.innerText.slice(0,140))})));
      throw error;
    }
  });
} finally { server.close(); server.closeAllConnections(); }
