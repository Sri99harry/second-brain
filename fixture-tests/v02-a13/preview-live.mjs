// Existing loopback emulator/browser infrastructure only.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {once} from "node:events";
import {site} from "./m01-site.mjs";
import {withChrome} from "./m01-chrome.mjs";
let phase = "setup";
const pass = next => { console.log("PASS PREVIEW " + phase); phase = next; };
let fixture, exportFixture;
try {
  assert.equal(process.env.GCLOUD_PROJECT, "demo-second-brain-h04");
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");
  fixture = site(name => readFileSync(join(process.env.SB_TEST_TOOLS,"sdk",name),"utf8"),true);
  fixture.server.listen(0,"127.0.0.1");
  await once(fixture.server,"listening");
  fixture.upgrade();
  await withChrome(async open => {
    let tab = await open("http://127.0.0.1:" + fixture.server.address().port + "/rules.html");
    const act = async (name,...args) => {
      const response = await tab.evaluate(async (name,args) => {
        try { return {ok:true, value:await (await import("/preview-probe.mjs"))[name](...args)}; }
        catch (error) {
          const messages = {
            "Verified account and writer access required":"account-writer",
            "Other suspensions or unresolved synchronization prevent preview":"settlement",
            "Destination changed during capture; retry preview":"local-or-remote-change",
            "Remote state changed during capture":"remote-change",
            "Local state changed during capture":"local-change",
            "Local and server state differ; synchronize before preview":"local-server-mismatch",
            "Server coverage is not authoritative":"server-coverage",
            "Preview suspension remains unresolved":"release",
            "Preview suspension authority lost":"suspension-authority",
            "Destination contains restricted information":"destination-restricted",
            "Authoritative backup preview read timed out":"server-timeout", "settings-module":"settings-module", "settings-render":"settings-render", "settings-timeout":"settings-timeout", "settings-storage":"settings-storage", "settings-snapshot":"settings-snapshot", "settings-server":"settings-server", "settings-authority":"settings-authority", "settings-secrets":"settings-secrets", "settings-unsupported":"settings-unsupported", "settings-validation":"settings-validation", "settings-download":"settings-download"
          };
          return {ok:false, code:messages[error?.message] || "browser-error"};
        }
      },name,args);
      if (!response?.ok) throw Error("probe-"+name+"-"+(response?.code || "evaluation"));
      return response.value;
    };
    await act("start");
    await tab.wait(async () => (await import("/preview-probe.mjs")).ready());
    pass("settings-export");
    const exported = await act("settingsRoundTrip");
    assert.equal(exported.version,2);
    assert.equal(exported.scope,"device");
    assert.notEqual(exported.coverage,"complete");
    assert.ok(exported.unchanged >= 1);
    assert.equal(exported.additions,0);
    assert.equal(exported.publication,false);
    assert.equal(exported.approved,false);
    pass("capture");
    const result = await act("checkPreview");
    if (!result?.additions || result.additions.length !== 1 || result.additions[0] !== "Record 1") throw Error("assert-additions");
    if (result.blockers.length) throw Error("assert-blockers");
    if (!(result.unchanged >= 1)) throw Error("assert-unchanged");
    pass("secrets");
    const restricted = await act("checkPreview",true);
    assert.ok(restricted.blockers.includes("secrets-detected"));
    assert.deepEqual(restricted.additions,[]);
    pass("stale");
    const initial = await act("recheck");
    assert.equal(initial.approved,false);
    assert.equal(initial.stale,false);
    assert.ok(initial.reasons.includes("unverified-source"));
    assert.equal(initial.publicationAllowedHere,false);
    await act("change");
    await tab.wait(async () => (await import("/preview-probe.mjs")).ready());
    const stale = await act("recheck");
    assert.equal(stale.approved,false);
    assert.equal(stale.stale,true);
    assert.equal(await act("revokedPreview"),true);
    pass("refusal");
    assert.equal(await act("refusal"),true);
    // A separate loopback origin isolates these destructive synthetic scenarios
    // from the preceding revoked-policy and refused-write fixtures.
    exportFixture=site(name => readFileSync(join(process.env.SB_TEST_TOOLS,"sdk",name),"utf8"),true);
    exportFixture.server.listen(0,"127.0.0.1");
    await once(exportFixture.server,"listening");
    exportFixture.upgrade();
    tab=await open("http://127.0.0.1:"+exportFixture.server.address().port+"/rules.html");
    await act("start","stage8j5a-export");
    await tab.wait(async () => (await import("/preview-probe.mjs")).ready());
    pass("pending-export");
    await act("seedExportDeletion");
    await tab.wait(async () => (await import("/preview-probe.mjs")).serverSeedReady("export-delete"));
    assert.equal(await act("offlineDeletionExport"),true);
    await tab.wait(async () => (await import("/preview-probe.mjs")).deletionSettled());
    pass("revision-export");
    await act("seedExportRevision");
    await tab.wait(async () => (await import("/preview-probe.mjs")).serverSeedReady("export-revision"));
    await act("sendHighRevision");
    await tab.wait(async () => (await import("/preview-probe.mjs")).highRevisionReceived());
    assert.equal(await act("offlineRevisionExport"),true);


    pass("complete");
  });
  console.log("PASS PREVIEW " + phase);
} catch (error) {
  console.log("FAIL PREVIEW " + phase);
  if (/^(probe-(?:start|settingsRoundTrip|checkPreview|recheck|change|refusal)-[a-z-]+|assert-(?:additions|blockers|unchanged))$/.test(error.message)) console.log("PREVIEW diagnostic " + error.message);
  else console.log("PREVIEW diagnostic assertion-or-setup");
  const line = error.stack?.match(/preview-live\.mjs:(\d+)/)?.[1];
  if (line) console.log("PREVIEW stopped at line " + line);
  process.exitCode = 1;
} finally {
  exportFixture?.server.closeAllConnections();
  exportFixture?.server.close();
  fixture?.server.closeAllConnections();
  fixture?.server.close();
}
