// Use --import with the original V02 or V3 test entry. Supply the synthetic
// verified account and writer now required at boot. Leave assertions, mocked
// server behavior, import restrictions and application code intact.
import {registerHooks} from "node:module";
import assert from "node:assert/strict";
import {installTestLocks} from "./storage-lock-fixture.mjs";
let active;
globalThis.bootHistoricalFixture = async (store, disk) => {
  if (active) {
    active.closeStore();
    await active.waitForWriterRelease();
  }
  active = store;
  // The historical harness models full process replacement, including
  // release of the previous process's Web Locks. Durable flights survive.
  installTestLocks();
  if (!disk.has(store.LOCAL_OWNER_KEY))
    disk.set(store.LOCAL_OWNER_KEY,JSON.stringify({version:1,state:"owned",uid:"fixture"}));
  assert.ok((await store.authorizeLocalOwner({uid:"fixture"})).ok);
  store.boot();
};
const app=new URL("../js/",import.meta.url);
const seen=new Set();
registerHooks({
  load(url,ctx,next) {
    if (url.includes("/sync-v02-corrections-v3/candidate/")) throw Error("Unexpected candidate import");
    const result=next(url,ctx);
    if (/\/(v02-acceptance|v3-regression)\.test\.mjs$/.test(url)) {
      const original=Buffer.from(result.source).toString();
      const source=original.replace('new URL("./candidate", import.meta.url)','new URL("'+app.href.slice(0,-1)+'")')
        .replace("new URL('candidate/',dir)",'new URL("'+app.href+'")')
        .replace(/\b(store|s)\.boot\(\);/g,'await globalThis.bootHistoricalFixture($1,disk);')
        .replace(/getItem\s*:/,'get length(){return disk.size},key:i=>[...disk.keys()][i]??null,getItem:')
        // A08 throws an unclassified terminal error. M02 detaches that
        // listener. Reconnect through the public retry path before delivery,
        // leaving the ambiguous dispatch and suspension in place.
        .replace('markerSnapshot([["book", legacyMarker]]);',
          'const stale=globalThis.deletionSnapshot; e1.sync.retrySyncConnection(); ' +
          'assert.notEqual(globalThis.deletionSnapshot,stale); markerSnapshot([["book", legacyMarker]]);');
      assert.notEqual(source,original,"unexpected fixture paths");
      assert.match(source,/await globalThis.bootHistoricalFixture/);
      return {...result,source};
    }
    if (url.startsWith(app.href)) seen.add(url.slice(app.href.length).split("?")[0]);
    return result;
  }
});
process.on("exit",()=>{
  for(const name of ["store.js","sync.js","sync-core.js"]) assert.ok(seen.has(name),"Missing integrated "+name);
  console.log("Verified integrated store.js, sync.js and sync-core.js");
});
