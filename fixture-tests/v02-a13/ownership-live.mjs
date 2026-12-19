// Focused Stage 8J.1 probe. Uses the existing loopback browser and emulator fixtures.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { once } from "node:events";
import { site } from "./m01-site.mjs";
import { withChrome } from "./m01-chrome.mjs";

let phase = "setup";
function pass(next) { console.log("PASS OWNERSHIP " + phase); phase = next; }
async function fixture() {
  const server = site(name => readFileSync(join(process.env.SB_TEST_TOOLS, "sdk", name), "utf8"), true).server;
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { server, origin: "http://127.0.0.1:" + server.address().port };
}
try {
  assert.equal(process.env.GCLOUD_PROJECT, "demo-second-brain-h04");
  assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
  assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");
  const primary = await fixture();
  try {
    await withChrome(async open => {
      const tab = await open(primary.origin + "/rules.html");
      const invoke = name => tab.evaluate(async name => (await import("/ownership-probe.mjs"))[name](), name);
      const wait = name => tab.wait(async name => (await import("/ownership-probe.mjs"))[name](), name);
      if (await invoke("start") === false) throw Error("Start");
      await invoke("seed");
      await wait("settled");
      await wait("seededOnServer");
      pass("locks");
      const coordination = await fixture();
      try {
        const first = await open(coordination.origin + "/rules.html");
        const peer = await open(coordination.origin + "/rules.html");
        const act = (target, name) => target.evaluate(async name =>
          (await import("/ownership-probe.mjs"))[name](), name);
        try {
          if (!await act(first, "lockStart") || await act(peer, "lockStart")
              || !await act(peer, "lockBlocked")) throw Error("Competing writers");
          await act(first, "lockEnd");
          await peer.wait(async () => (await import("/ownership-probe.mjs")).lockStart());
          if (!await act(first, "lockBlocked"))
            throw Error("Writer transfer");
          pass("release");
          // Close the peer without explicitly releasing its lease.
          await peer.close();
          await first.wait(async () => (await import("/ownership-probe.mjs")).lockAvailable());
          pass("fence");
          if (!await act(first, "fenceStart") || !await act(first, "fenceInvalidate"))
            throw Error("Stale generation");
          pass("pending");
        } finally { await peer.close().catch(() => {}); await first.close(); }
      } finally { coordination.server.close(); coordination.server.closeAllConnections(); }
      if (!await invoke("queueOffline")) throw Error("Pending");
      pass("mismatch");
      if (!await invoke("mismatch")) throw Error("Mismatch");
      if (!await invoke("prepareReturn")) throw Error("Identity");
      pass("offline");
      await tab.setOffline(true);
      if (!await invoke("offlineBoot")) throw Error("Offline");
      pass("resume");
      await tab.setOffline(false);
      await invoke("resume");
      await wait("reconciled");
      await invoke("stop");
      await tab.close();
      pass("legacy");
      const legacy = await fixture();
      try {
        const other = await open(legacy.origin + "/rules.html");
        try {
          if (!await other.evaluate(async () => (await import("/ownership-probe.mjs")).legacy()))
            throw Error("Legacy");
        } finally { await other.close(); }
      } finally { legacy.server.close(); legacy.server.closeAllConnections(); }
      pass("complete");
      console.log("PASS OWNERSHIP complete");
    });
  } finally { primary.server.close(); primary.server.closeAllConnections(); }
} catch (error) {
  console.log("FAIL OWNERSHIP " + phase);
  const line = error.stack?.match(/ownership-live\.mjs:(\d+)/)?.[1];
  if (line) console.log("OWNERSHIP stopped at line " + line);
  process.exitCode = 1;
}
if (!process.exitCode) await import("./m01-live.mjs");
