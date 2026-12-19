import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {once} from "node:events";
import {site} from "./m01-site.mjs";
import {withChrome} from "./m01-chrome.mjs";

assert.equal(process.env.GCLOUD_PROJECT,"demo-second-brain-h04");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST,"127.0.0.1:8080");
assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST,"127.0.0.1:9099");
const sites=[];
let count=0;
try {
  await withChrome(async open => {
    async function device() {
      const fixture=site(name=>readFileSync(join(process.env.SB_TEST_TOOLS,"sdk",name),"utf8"),true);
      sites.push(fixture.server);
      fixture.server.listen(0,"127.0.0.1");
      await once(fixture.server,"listening");
      fixture.upgrade();
      const url="http://127.0.0.1:"+fixture.server.address().port+"/rules.html";
      const tab=await open(url);
      return async (name,...args)=>{
        if(name==="reload") return tab.navigate(url);
        const result=await tab.evaluate(async (name,args)=>{
          try { return {value:await (await import("/cinema-probe.mjs"))[name](...args)}; }
          catch(e) { return {error:e.code || e.name, line:e.stack?.match(/cinema-probe.mjs:(\d+)/)?.[1] || "unknown"}; }
        },name,args);
        if(result.error) {
          console.log("FAIL CINEMA "+name+" "+result.error+" line "+result.line);
          throw Error("Cinema check failed");
        }
        console.log("PASS CINEMA "+name);
        count++;
        return result.value;
      };
    }
    const a=await device(), b=await device();
    const uid=await a("setup",true);
    await b("unauthorized",uid);
    assert.equal(await b("setup",false),uid);
    await a("first");
    await b("second");
    await a("backup");
    const old=await a("security");
    await b("otherAccount",uid,old);
    await b("offline");
    await b("reload");
    assert.equal(await b("setup",false),uid);
    await a("edit");
    await b("conflict");
    await a("erase");
    await b("deletionConflict");
    await a("backup");
    await a("interrupted");
    await a("reload");
    assert.equal(await a("setup",false),uid);
    await a("restart");
  });
  console.log("Checks: "+count+" Passed: "+count+" Failed: 0");
} finally { for (const server of sites) server.close(); }
