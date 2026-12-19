// Use --import with the original V02 or V3 test entry. Only change the
// fixture's module root. Preserve all mock hooks, per-boot queries and assertions.
import {registerHooks} from "node:module";
import assert from "node:assert/strict";
const app=new URL("../js/",import.meta.url);
const seen=new Set();
registerHooks({
  load(url,ctx,next) {
    if (url.includes("/sync-v02-corrections-v3/candidate/")) throw Error("Unexpected candidate import");
    const result=next(url,ctx);
    if (/\/(v02-acceptance|v3-regression)\.test\.mjs$/.test(url)) {
      const original=Buffer.from(result.source).toString();
      const source=original.replace('new URL("./candidate", import.meta.url)','new URL("'+app.href.slice(0,-1)+'")')
        .replace("new URL('candidate/',dir)",'new URL("'+app.href+'")');
      assert.notEqual(source,original,"unexpected fixture paths");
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
