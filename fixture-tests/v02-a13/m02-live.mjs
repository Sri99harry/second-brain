// Run only inside the existing isolated emulator launcher.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {once} from "node:events";
import {site} from "./m01-site.mjs";
import {withChrome} from "./m01-chrome.mjs";

const focused = process.env.SB_TEST_SETTLEMENT === "1";
let phase = "setup";
function pass(next) { console.log("PASS " + (focused ? "SETTLEMENT " : "M02 ") + phase); phase = next; }
const fixtures = [], tabs = [];
try {
  assert.equal(process.env.GCLOUD_PROJECT, "demo-second-brain-h04");
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");
  const origins = [];
  // Separate origins provide independent local stores and SDK connections.
  for (let i = 0; i < 2; i++) {
    const fixture = site(name => readFileSync(join(process.env.SB_TEST_TOOLS, "sdk", name), "utf8"), true);
    fixtures.push(fixture);
    fixture.server.listen(0, "127.0.0.1");
    await once(fixture.server, "listening");
    fixture.upgrade();
    origins.push("http://127.0.0.1:" + fixture.server.address().port);
  }
  if (focused) await withChrome(async open => {
    const tab = await open(origins[0] + "/rules.html");
    const act = (name, ...args) => tab.evaluate(async (name, args) =>
      (await import("/m02-probe.mjs"))[name](...args), name, args);
    const wait = (name, ...args) => tab.wait(async (name, args) =>
      (await import("/m02-probe.mjs"))[name](...args), name, args);
    const synced = id => tab.wait(async id =>
      (await import("/m02-probe.mjs")).state(id).status === "synced", id);
    // Use the actual auth-gate handoff and page reload, with the existing
    // offline synthetic auth stub on a separate loopback origin.
    const handoff = site(name => readFileSync(join(process.env.SB_TEST_TOOLS, "sdk", name), "utf8"));
    fixtures.push(handoff);
    handoff.server.listen(0, "127.0.0.1");
    await once(handoff.server, "listening");
    const origin = "http://127.0.0.1:" + handoff.server.address().port;
    const writer = await open(origin + "/rules.html");
    const reader = await open(origin + "/rules.html");
    async function bootGate() {
      document.body.innerHTML = '<section id="lock"><h1 id="lock-title"></h1>' +
        '<p id="lock-sub"></p><form id="lock-setup"></form>' +
        '<button id="lock-signin"></button><button id="lock-retry"></button>' +
        '<p id="lock-note"></p></section>';
      window.confirm = () => true;
      const store = await import("/js/store.js");
      const {startGate} = await import("/js/auth-gate.js");
      startGate({onSignedIn: () => {
        localStorage.setItem("sb:v1:seeded", "1");
        store.boot();
        window.fixtureWriter = true;
      }});
    }
    try {
      await writer.evaluate(bootGate);
      await writer.wait(() => window.fixtureWriter === true);
      await reader.evaluate(bootGate);
      await reader.wait(() => !!document.querySelector("#writer-readonly"));
      assert.equal(await reader.evaluate(async () => {
        try { (await import("/js/store.js")).save({id:"bad",type:"note",title:"Bad"}); return false; }
        catch { return true; }
      }), true);
      assert.equal(await writer.evaluate(async () => {
        const store = await import("/js/store.js");
        store.save({id:"X",type:"note",title:"Offline X"});
        const set = Storage.prototype.setItem;
        try {
          Storage.prototype.setItem = function(k,v) {
            if (k === "sb:v1:nodes") throw new DOMException("Synthetic quota","QuotaExceededError");
            return set.call(this,k,v);
          };
          return store.saveDetailed({id:"draft",type:"note",title:"Synthetic draft"}).draftStored;
        } finally { Storage.prototype.setItem = set; }
      }), true);
      await reader.wait(() => document.querySelector("#writer-readonly")?.textContent.includes("Offline X"));
      const beforeWriter = await writer.evaluate(() => performance.timeOrigin);
      const beforeReader = await reader.evaluate(() => performance.timeOrigin);
      await reader.evaluate(() => document.querySelector("#writer-readonly button").click());
      await writer.wait(t => performance.timeOrigin !== t && document.readyState === "complete", beforeWriter);
      await reader.wait(t => performance.timeOrigin !== t && document.readyState === "complete", beforeReader);
      await writer.evaluate(bootGate);
      await reader.evaluate(bootGate);
      await writer.wait(() => !!document.querySelector("#writer-readonly"));
      await reader.wait(() => window.fixtureWriter === true);
      assert.equal(await reader.evaluate(async () => {
        const store = await import("/js/store.js");
        if (store.get("X")?.title !== "Offline X" || !store.pendingDrafts().some(d=>d.id==="draft"))
          return false;
        store.save({id:"Y",type:"note",title:"Offline Y"});
        return store.get("X")?.title === "Offline X" && store.get("Y")?.title === "Offline Y";
      }), true);
      assert.equal(await writer.evaluate(async () => {
        try { (await import("/js/store.js")).save({id:"stale",type:"note",title:"Stale"}); return false; }
        catch { return true; }
      }), true);
    } finally {
      await writer.close(); await reader.close();
      handoff.server.close(); handoff.server.closeAllConnections();
    }
    pass("writers");
    await act("start"); await synced("j3");
    const a=await act("requestSuspension"), b=await act("requestSuspension");
    assert.equal((await act("releaseSuspension",b,true)).reason,"stale-suspension");
    const beforeRelease = await act("state","j3");
    const partial=await act("releaseSuspension",a);
    assert.equal(partial.released,true); assert.equal(partial.remaining.length,1);
    const stillPaused = await act("state","j3");
    assert.notEqual(stillPaused.status,"synced");
    assert.equal(stillPaused.started,beforeRelease.started);
    assert.equal((await act("releaseSuspension",a)).reason,"stale-suspension");
    assert.equal((await act("releaseSuspension",b)).remaining.length,0);
    await synced("j3");
    pass("suspensions");
    pass("delayed");
    await act("pauseAck"); await act("save", "j3", "First");
    await wait("ackHeld");
    const busy = await act("suspend");
    assert.equal(busy.settled, false); assert.equal(busy.reason, "dispatch-active");
    await act("save", "j3", "Newer");
    await act("releaseAck");
    await tab.wait(async () => (await import("/m02-probe.mjs")).suspend().then(r => r.settled));
    assert.equal(await act("pending", "j3"), true);
    assert.equal((await act("remote", "j3")).title, "First");
    pass("ambiguous");
    assert.equal((await act("resumeSettlement")).settled, true);
    await synced("j3");
    assert.equal((await act("remote", "j3")).title, "Newer");
    await act("loseAck"); await act("remove", "j3");
    await wait("lostAck");
    const result = await act("suspend");
    assert.equal(result.settled, true);
    const remote = await act("remote", "j3");
    assert.equal(remote.title, null); assert.equal(remote.marker, "deleted");
    assert.equal(remote.revisions, 1);
    pass("complete");
    const released=await act("resumeSettlement");
    assert.equal(released.settled,true);
    if (released.remaining.length) assert.equal((await act("retryAutomatic")).remaining.length,0);
    await synced("j3");
    await act("stop"); await tab.close();
  }); else await withChrome(async open => {
    for (const origin of origins) tabs.push(await open(origin + "/rules.html"));
    const [a, b] = tabs;
    const act = (tab, name, ...args) => tab.evaluate(async (name, args) =>
      (await import("/m02-probe.mjs"))[name](...args), name, args);
    const wait = (tab, id, title, synced = true) => tab.wait(async (id, title, synced) => {
      const s = (await import("/m02-probe.mjs")).state(id);
      return s.title === title && (!synced || s.status === "synced");
    }, id, title, synced);
    const remote = (tab, id) => act(tab, "remote", id);
    await act(a, "start"); await act(b, "start");
    await act(a, "save", "m02-shared", "Before");
    await act(a, "save", "m02-delete", "Restore me");
    await act(a, "save", "m02-missed", "Remove remotely");
    await wait(a, "m02-delete", "Restore me");
    await wait(b, "m02-shared", "Before");
    await wait(b, "m02-delete", "Restore me");
    await wait(b, "m02-missed", "Remove remotely");
    pass("pending");

    await act(a, "disconnect");
    await act(a, "save", "m02-offline", "Offline edit");
    assert.notEqual((await act(a, "state", "m02-offline")).status, "synced");
    await act(b, "save", "m02-shared", "Changed remotely");
    await act(b, "remove", "m02-missed");
    await wait(b, "m02-shared", "Changed remotely");
    await wait(b, "m02-missed", null);
    assert.equal((await remote(b, "m02-offline")).title, null);
    await act(a, "reconnect");
    await wait(a, "m02-shared", "Changed remotely");
    await wait(a, "m02-missed", null);
    await wait(a, "m02-offline", "Offline edit");
    await wait(b, "m02-offline", "Offline edit");
    assert.equal((await remote(b, "m02-offline")).title, "Offline edit");
    pass("recovery");

    // Inject only the listener error and a stale callback. The reconnect
    // subscriptions and snapshots themselves still use the real SDK.
    const before = await act(a, "state", "m02-shared");
    const revision = (await remote(b, "m02-shared")).rev;
    await act(a, "fail", "nodes");
    await a.wait(async () => {
      const s = (await import("/m02-probe.mjs")).state("m02-shared");
      return s.held > 0 && s.subscriptions.every(([n]) => n === 1);
    });
    await act(a, "stale", "nodes");
    assert.notEqual((await act(a, "state", "m02-shared")).status, "synced");
    await act(a, "releaseSnapshots");
    await wait(a, "m02-shared", "Changed remotely");
    const after = await act(a, "state", "m02-shared");
    assert.deepEqual(after.subscriptions, [[1, 1], [1, 1]]);
    assert.equal(after.started, before.started);
    assert.equal((await remote(b, "m02-shared")).rev, revision);
    pass("deletion");

    // Delay the acknowledgement AFTER the real SDK transaction committed.
    await act(a, "remember");
    await act(a, "pauseAck"); await act(a, "remove", "m02-delete");
    await a.wait(async () => (await import("/m02-probe.mjs")).ackHeld());
    await act(a, "disconnect");
    await act(a, "releaseAck");
    assert.notEqual((await act(a, "state", "m02-delete")).status, "synced");
    await act(a, "reconnect");
    await wait(a, "m02-delete", null);
    const deleted = await remote(b, "m02-delete");
    assert.equal(deleted.title, null);
    assert.equal(deleted.marker, "deleted");
    assert.equal(deleted.revisions, 1);
    pass("restoration");

    await act(a, "pauseAck"); await act(a, "restore");
    await a.wait(async () => (await import("/m02-probe.mjs")).ackHeld());
    await act(a, "disconnect"); await act(a, "releaseAck");
    assert.notEqual((await act(a, "state", "m02-delete")).status, "synced");
    await act(a, "reconnect");
    await wait(a, "m02-delete", "Restore me");
    const restored = await remote(b, "m02-delete");
    assert.equal(restored.title, "Restore me");
    assert.equal(restored.marker, "superseded");
    assert.equal(restored.revisions, 2);
    pass("complete");
    await act(a, "stop"); await act(b, "stop");
  });
  console.log("PASS " + (focused ? "SETTLEMENT " : "M02 ") + phase);
} catch (error) {
  console.log("FAIL " + (focused ? "SETTLEMENT " : "M02 ") + phase);
  const line = error.stack?.match(/m02-live\.mjs:(\d+)/)?.[1];
  if (line) console.log("M02 stopped at line " + line);
  process.exitCode = 1;
} finally {
  for (const fixture of fixtures) {
    fixture.server.closeAllConnections();
    fixture.server.close();
  }
}
