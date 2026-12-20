import assert from "node:assert/strict";
import {once} from "node:events";
import {readFileSync,mkdtempSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {site} from "../fixture-tests/v02-a13/m01-site.mjs";
import {withChrome} from "../fixture-tests/v02-a13/m01-chrome.mjs";
import {read,put,request} from "./emulator-fixture.mjs";

const policy=JSON.parse(read("compatibility.json"));
const configure=value=>put("owner","/appMeta/compatibility",value);
const servers=[];
process.chdir(mkdtempSync(join(tmpdir(),"sb-spark-s4-")));
async function device(open) {
  const host=site(name=>readFileSync(join(process.env.SB_TEST_TOOLS,"sdk",name),"utf8"),true);
  servers.push(host.server);
  host.server.listen(0,"127.0.0.1");
  await once(host.server,"listening");
  host.upgrade();
  const url="http://127.0.0.1:"+host.server.address().port+"/rules.html?spark";
  const tab=await open(url);
  async function boot() {
    const result=await tab.evaluate(async()=>{
      try {
        window.fb=await import("/adapter.mjs");
        window.store=await import("/js/store.js");
        window.sync=await import("/js/sync.js");
        window.seed=await import("/cinema-probe.mjs");
        window.uid=await seed.setup(false);
        window.state=()=>store.captureCinemaSyncState(uid);
        window.pending=()=>state().operations.filter(o=>o.base?.opId!==o.opId);
        window.longId="人/%2F".repeat(60);
        window.begin=async()=>{
          const {watchCompatibility}=await import("/js/version-check.js");
          window.closePolicy=watchCompatibility({
            uid,current:()=>fb.auth.currentUser?.uid===uid && store.hasLocalOwner(uid),
            listen:(next,error)=>fb.onSnapshot(fb.doc(fb.db,"appMeta","compatibility"),
              {includeMetadataChanges:true},next,error),
            start:grant=>sync.startSync(fb.auth.currentUser,grant).catch(e=>window.failure=e.message),
            pause:sync.stopSync,report:status=>window.policyStatus=status
          });
        };
        return {uid};
      } catch(e) { return {error:e.message,stack:e.stack}; }
    });
    assert.ok(result.uid,JSON.stringify(result));
    return result.uid;
  }
  async function settled(count) {
    try {
      await tab.wait(n=>sync.syncStatus()==="synced" && state().operations.length===n &&
        !pending().length && sync.previewSettlementReady({uid}),count);
    } catch {
      assert.fail(JSON.stringify(await tab.evaluate(()=>({status:sync.syncStatus(),policy:window.policyStatus,
        failure:window.failure,total:state().operations.length,pending:pending().map(o=>o.record?.type??o.kind),
        streams:["nodes","deletions","cinemaRecords","cinemaMarkers"].map(k=>!!fb.confirmedDoc(k,"film")),
        transactions:fb.gate.started,evidence:sync.exportSettlementEvidence(uid).unresolvedFlights}))));
    }
  }
  return {...tab,boot,settled,reload:async()=>{await tab.navigate(url);return boot();}};
}
export {device,servers,policy,configure,withChrome,put,request};
