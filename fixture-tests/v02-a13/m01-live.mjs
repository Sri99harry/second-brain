// Invoked only by run-a13.ps1 -M01. Never print browser, REST or SDK payloads.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { once } from "node:events";
import { site, cdn, sdkNames } from "./m01-site.mjs";
import { film, note, future, records, pending } from "./m01-data.mjs";
import { withChrome } from "./m01-chrome.mjs";

const focusedOwnership = process.env.SB_TEST_OWNERSHIP === "1";
let phase = "setup";
function pass(next) {
  console.log("PASS M01 " + phase);
  phase = next;
}
const project = "demo-second-brain-h04";
async function admin(path, fields) {
  const url = "http://127.0.0.1:8080/v1/projects/" + project + "/databases/(default)/documents/" + path;
  const response = await fetch(url, {
    method: fields ? "PATCH" : "GET", redirect: "error", signal: AbortSignal.timeout(8000),
    headers: { Authorization: "Bearer owner", "Content-Type": "application/json" },
    body: fields && JSON.stringify({ fields })
  });
  assert.ok(response.ok);
  return (await response.json()).fields;
}
const floor = n => admin("appMeta/compatibility", { minClientVersion: { integerValue: String(n) } });

async function rules(tab) {
  await floor(75);
  const probe = (name, ...args) => tab.evaluate(async (name, args) =>
    (await import("/m01-probe.mjs"))[name](...args), name, args);
  const observed = (status, history) => tab.wait(async (status, history) =>
    (await import("/m01-probe.mjs")).observed(status, history), status, history);
  const uid = await probe("access");
  assert.match(uid, /^[a-zA-Z0-9_-]+$/);
  await observed("compatible", "start");
  pass("revocation");
  await floor(83);
  await observed("update-required", "start,pause");
  await floor(75);
  await observed("compatible", "start,pause,start");
  pass("legacy-writes");
  await probe("writes");
  pass("future-records");
  const base = "users/" + uid + "/nodes/";
  const tracked = await admin(base + "tracked");
  const { rev, fm, fr, ...unstamped } = tracked;
  await admin(base + "old", { ...unstamped, id: { stringValue: "old" } });
  await probe("upgradeLegacy");
  await admin(base + "future", { ...tracked, id: { stringValue: "future" },
    type: { stringValue: "cinema_rating" } });
  await admin(base + "newSchema", { ...tracked, id: { stringValue: "newSchema" },
    meta: { mapValue: { fields: { schemaVersion: { integerValue: "2" } } } } });
  await probe("protectFuture");
  pass("v74");
}

async function checkApp(tab, offline) {
  await tab.wait(() => !!window.__sbGate && !document.documentElement.classList.contains("is-locked")
    && !!document.getElementById("sync-pill"));
  const result = await tab.evaluate(async (keys, urls, requireOffline) => {
    const store = await import("/js/store.js");
    const { queryControllerVersion } = await import("/js/upgrade-coordinator.js");
    const read = key => JSON.parse(localStorage.getItem("sb:v1:" + key));
    const cachesNow = await caches.keys();
    const sdk = await caches.open("second-brain-firebase-13.4.0");
    return {
      offline: requireOffline && !navigator.onLine,
      version: await queryControllerVersion(navigator.serviceWorker.controller),
      isolated: !cachesNow.includes("second-brain-v74") && cachesNow.includes("unrelated")
        && cachesNow.includes("second-brain-v82-m03-cinema-backup"),
      pinned: (await Promise.all(urls.map(url => sdk.match(url)))).every(r => r?.ok),
      disk: read("nodes"), quarantine: read("quarantined-nodes").map(x => x.raw),
      pending: Object.fromEntries(keys.map(key => [key, read(key)])),
      draft: store.pendingDrafts()[0]?.id, deletion: store.deletionOperation("gone")?.opId,
      restoration: store.restorationAuthRecord("film")?.restoreId, state: store.recordState("note"),
      guarded: store.updateRequired() && !store.get("future") && store.get("film").meta.rating === 7
    };
  }, Object.keys(pending), sdkNames.map(name => cdn + name), offline);
  assert.deepEqual(result, {
    offline, version: { buildId: "m03-cinema-backup-v82", clientVersion: 82, cacheName: "second-brain-v82-m03-cinema-backup" },
    isolated: true, pinned: true, disk: [film, note], quarantine: [future], pending,
    draft: "draft", deletion: "pending-delete-01", restoration: "restore-01",
    state: "pending-sync", guarded: true
  });
}

async function upgrade(open, origin, fixture) {
  const first = await open(origin + "/");
  const controlled = () => navigator.serviceWorker.controller?.state === "activated";
  await first.wait(controlled);
  const other = await open(origin + "/");
  await other.wait(controlled);
  assert.ok(await first.evaluate(async (records, pending, names, cdn) => {
    if (!(await caches.keys()).includes("second-brain-v74")) return false;
    const cache = await caches.open("second-brain-v74");
    if (!(await cache.match("/js/app.js"))) return false;
    await caches.open("unrelated");
    for (const name of names) {
      const response = await fetch("/sdk/" + name);
      if (!response.ok) return false;
      await cache.put(cdn + name, new Response(await response.text(), {
        headers: { "Content-Type": "text/javascript" }
      }));
    }
    for (const [key, value] of Object.entries({ nodes: records, ...pending, "local-owner-v1": {version:1,state:"owned",uid:"local"} }))
      localStorage.setItem("sb:v1:" + key, JSON.stringify(value));
    return true;
  }, records, pending, sdkNames, cdn));
  pass("two-tabs");
  fixture.upgrade();
  await first.navigate(origin + "/index.html#/settings");
  await first.wait(async () => window.mixedWarning && !window.__sbGate &&
    !!(await navigator.serviceWorker.getRegistration())?.waiting &&
    document.querySelector("body > button:not([id]):not([hidden])")?.textContent.includes("Update"));
  const click = () => {
    window.confirm = () => true;
    document.querySelector("body > button:not([id]):not([hidden])").click();
  };
  await first.evaluate(click);
  await first.wait(() => document.body.textContent.includes("Close other Second Brain tabs"));
  assert.ok(await first.evaluate(async () => !window.__sbGate &&
    !!(await navigator.serviceWorker.getRegistration())?.waiting));
  assert.deepEqual(await other.evaluate(() => JSON.parse(localStorage.getItem("sb:v1:nodes"))), records);
  await other.close();
  pass("upgrade");
  const before = await first.evaluate(() => performance.timeOrigin);
  await first.evaluate(click);
  await first.wait(before => performance.timeOrigin !== before && !!window.__sbGate, before);
  await checkApp(first, false);
  pass("offline");
  await first.close();
  fixture.server.close();
  fixture.server.closeAllConnections();
  const cold = await open(origin + "/#/settings", true);
  await checkApp(cold, true);
  await cold.close();
  pass(focusedOwnership ? "complete" : "a13");
}

function fail(error) {
  console.log("FAIL M01 " + phase);
  const line = error.stack?.match(/m01-live\.mjs:(\d+)/)?.[1];
  if (line) console.log("M01 stopped at line " + line);
  process.exitCode = 1;
}

try {
  assert.equal(process.env.GCLOUD_PROJECT, project);
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");
  const fixture = site(name => readFileSync(join(process.env.SB_TEST_TOOLS, "sdk", name), "utf8"));
  fixture.server.listen(0, "127.0.0.1");
  await once(fixture.server, "listening");
  const origin = "http://127.0.0.1:" + fixture.server.address().port;
  try {
    await withChrome(async open => {
      if (!focusedOwnership) {
      pass("policy-access");
      const tab = await open(origin + "/rules.html");
      try { await rules(tab); }
      catch (error) { fail(error); phase = "v74"; }
      finally { await tab.close(); }
      } else pass("v74");
      await upgrade(open, origin, fixture);
      if (focusedOwnership) console.log("PASS M01 complete");
    });
  } finally {
    if (fixture.server.listening) {
      fixture.server.close();
      fixture.server.closeAllConnections();
    }
  }
} catch (error) { fail(error); }
// A failed M01 phase must not suppress evidence from the unchanged acceptance suite.
if (!focusedOwnership) await import("./suite.mjs");
