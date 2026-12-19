// Run under firebase emulators:exec via run-a13.ps1. All requests are loopback only.
import { createServer } from "node:http";
import { readFileSync, readdirSync, mkdtempSync, existsSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";

const project = "demo-second-brain-h04";
const env = process.env;
assert.ok(!Object.hasOwn(env, "SB_A13_SENTINEL"), "Launcher did not isolate the environment");
assert.equal(env.GCLOUD_PROJECT, project);
assert.equal(env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
assert.equal(env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:9099");
function findChrome() {
  const candidates = [];
  if (env.CHROME_PATH) candidates.push(env.CHROME_PATH);
  if (process.platform === "win32") {
    for (const key of ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"]) {
      if (!env[key]) continue;
      candidates.push(join(env[key], "Google/Chrome/Application/chrome.exe"));
      candidates.push(join(env[key], "Chromium/Application/chrome.exe"));
    }
  } else if (process.platform === "darwin") {
    candidates.push("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
    candidates.push("/Applications/Chromium.app/Contents/MacOS/Chromium");
  } else {
    for (const name of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "chrome"]) {
      for (const dir of (env.PATH || "").split(delimiter)) {
        if (dir) candidates.push(join(dir, name));
      }
    }
    candidates.push("/snap/bin/chromium", "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser");
    for (const base of [join(homedir(), ".cache/ms-playwright"), "/opt/pw-browsers"]) {
      let entries = [];
      try { entries = readdirSync(base).filter((name) => name.startsWith("chromium-")); } catch {}
      for (const entry of entries.sort()) {
        for (const sub of ["chrome-linux/chrome", "chrome-linux64/chrome"]) {
          candidates.push(join(base, entry, sub));
        }
      }
    }
  }
  const found = candidates.find((path) => existsSync(path));
  assert.ok(found, "Google Chrome or Chromium required (set CHROME_PATH to override)");
  return found;
}
const chrome = findChrome();
function sandboxUnavailable(binary) {
  if (process.platform !== "linux") return false;
  if (typeof process.getuid === "function" && process.getuid() === 0) return true;
  const probe = spawnSync(binary, ["--headless", "--no-first-run", "--disable-gpu", "--dump-dom", "about:blank"],
    { timeout: 5000, encoding: "utf8" });
  return probe.status !== 0;
}
const chromeFlags = sandboxUnavailable(chrome) ? ["--no-sandbox"] : [];
const files = new Map();
for (const name of ["store", "sync", "sync-core", "version-check", "parser", "catalog", "util", "para", "storage-coordination", "sync-settlement"]) {
  files.set("/js/" + name + ".js", readFileSync(new URL("../../js/" + name + ".js", import.meta.url)));
}
files.set("/js/seed.js", "export function seedNodes(){throw Error('Unexpected seed')}");
files.set("/js/firebase.js", readFileSync(new URL("adapter.mjs", import.meta.url)));
files.set("/client.mjs", readFileSync(new URL("client.mjs", import.meta.url)));
files.set("/sync-policy.mjs", readFileSync(new URL("../sync-policy.mjs", import.meta.url)));
for (const mod of ["app", "auth", "firestore"]) {
  const path = "/sdk/firebase-" + mod + ".js";
  files.set(path, readFileSync(join(env.SB_TEST_TOOLS, path), "utf8")
    .replaceAll("https://www.gstatic.com/firebasejs/13.4.0/", "/sdk/"));
}

const browsers = [];
const clients = new Map();
const server = createServer(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Security-Policy", "default-src 'self'; connect-src 'self' http://127.0.0.1:8080 http://127.0.0.1:9099");
  if (files.has(req.url)) return res.writeHead(200, { "Content-Type": "text/javascript" }).end(files.get(req.url));
  const client = clients.get(req.url);
  if (!client) return res.writeHead(404).end();
  if (req.method === "GET") return res.writeHead(200, { "Content-Type": "text/html" })
    .end('<script type="module" src="/client.mjs"></script>');
  if (req.method !== "POST" || req.headers.origin !== origin) return res.writeHead(403).end();
  let input = "";
  for await (const chunk of req) input += chunk;
  client.socket = res;
  const reply = JSON.parse(input);
  if (reply.error) client.response.reject(Error(reply.error));
  else client.response.resolve(reply.value);
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = "http://127.0.0.1:" + server.address().port;
async function bounded(promise, label) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error("Timeout: " + label)), 20000);
    })]);
  } finally { clearTimeout(timer); }
}
async function launch(name) {
  const path = "/" + name;
  const client = { response: Promise.withResolvers() };
  clients.set(path, client);
  const proc = spawn(chrome, [...chromeFlags, "--headless", "--no-first-run", "--no-default-browser-check",
    "--disable-background-networking", "--disable-background-timer-throttling",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    "--user-data-dir=" + mkdtempSync(join(process.cwd(), "profile-" + name)), origin + path],
    { windowsHide: true, stdio: "ignore" });
  browsers.push(proc);
  await bounded(client.response.promise, name + " load");
  return async (op, ...args) => {
    client.response = Promise.withResolvers();
    client.socket.end(JSON.stringify({ op, args }));
    return bounded(client.response.promise, name + " " + op);
  };
}

let uid;
async function remote(id) {
  // Independent authoritative read. Never use this emulator-only shortcut for rule tests.
  const url = "http://127.0.0.1:8080/v1/projects/" + project +
    "/databases/(default)/documents/users/" + uid + "/nodes/" + id;
  const r = await fetch(url, { headers: { Authorization: "Bearer owner" }, redirect: "error" });
  if (r.status === 404) return null;
  assert.equal(r.status, 200);
  const fields = (await r.json()).fields.meta.mapValue.fields;
  return Object.fromEntries(Object.entries(fields).map(([k,v]) => [k, v.stringValue ?? Number(v.integerValue)]));
}
async function until(label, fn, limit = 15000) {
  const end = Date.now() + limit;
  do { if (await fn()) return; await delay(120); } while (Date.now() < end);
  throw Error("Timeout waiting for " + label);
}
const matches = (meta, expected) => expected === null ? meta === null :
  Object.entries(expected).every(([k,v]) => meta?.[k] === v);
let checks = 0;
let failures = 0;
function check(label, ok, detail = "") {
  checks++;
  const name = /^[A-Za-z0-9 ()_-]+$/.test(label) ? label : "unnamed check";
  // Details can contain records. Report only the predicate outcome.
  if (ok) console.log("PASS A13", name);
  else {
    failures++;
    console.log("FAIL A13", name, "expected=true actual=false");
  }
}
function safeValue(value) {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value)))
    return String(value);
  if (typeof value === "string" && ["permission-denied","synced","syncing","offline",
    "connecting","error","deleted","superseded"].includes(value)) return value;
  if (Array.isArray(value)) return "array-" + value.length;
  return typeof value;
}

try {
  const A = await launch("A");
  const B = await launch("B");
  const access = await A("access");
  assert.deepEqual(access, Array(4).fill("permission-denied"));
  check("anonymous and cross-uid access denied on H04 rules", true);
  uid = await A("start");
  assert.ok(uid && uid === await B("start"));
  async function observe(id) {
    return Promise.all([A("state", id), B("state", id), remote(id)]);
  }
  async function converge(id, expected) {
    await until(id + " convergence", async () => {
      const [a,b,r] = await observe(id);
      return [a,b].every(s => s.sync === "synced" && !s.queue.length && matches(s.meta, expected))
        && matches(r, expected);
    });
  }
  const focusedR03 = process.env.SB_TEST_R03 === "1";
  const focusedBarrier = process.env.SB_TEST_BARRIER === "1";
  const initial = { status: "Watching", rating: 4 };
  if (!focusedR03 && !focusedBarrier) {
  await A("edit", "base", initial);
  await converge("base", initial);
  check("two independent clients plus Firestore", true);
  await B("disconnect");
  await B("edit", "base", { rating: 8 });
  await delay(950);
  const offline = await B("state", "base");
  check("offline change retained without early success", offline.meta.rating === 8 &&
    offline.sync !== "synced" && (await remote("base")).rating === 4, offline.sync);
  await B("reconnect");
  await converge("base", { ...initial, rating: 8 });
  await B("reload");
  assert.equal(await B("start"), uid);
  await converge("base", { ...initial, rating: 8 });
  check("reconnect and browser reload", true);

  await A("edit", "offline-delete", initial);
  await converge("offline-delete", initial);
  await B("disconnect");
  await B("remove", "offline-delete");
  await delay(950);
  const pending = await B("state", "offline-delete");
  check("offline delete queued and status pending", pending.queue.includes("offline-delete")
    && pending.sync !== "synced" && !!(await remote("offline-delete")));
  await B("reconnect");
  await converge("offline-delete", null);
  check("offline deletion drains on reconnect", true);

  await A("remember");
  await A("edit", "base", { rating: 9 });
  await converge("base", { rating: 9 });
  const failed = await A("failRestore", "base");
  await A("reload");
  assert.equal(await A("start"), uid);
  await converge("base", { rating: 9 });
  check("quota error rejects restore, previous state survives reload",
    failed.rejected && failed.persisted.rating === 9 && failed.queue.length === 0);

  for (const phase of ["before", "during", "after"]) {
    const id = "restore-" + phase;
    await A("edit", id, initial);
    await converge(id, initial);
    await A("remember");
    const old = await A("state", id);
    if (phase === "before") {
      await A("beforeFlush", id);
      await delay(850);
      assert.equal((await A("state", id)).started, old.started);
    } else {
      await A("hold");
      if (phase === "during") await A("pauseDelete");
      await A("remove", id);
      await until("cloud delete", async () => (await A("state", id)).finished > old.finished && !(await remote(id)));
      await until("held removal", async () => (await A("state", id)).waiting > 0);
      if (phase === "after") await until("queue drained", async () => !(await A("state", id)).queue.length);
      await A("restore");
      if (phase === "during") {
        await delay(650);
        check("overlap never reports synced during held delete", (await A("state", id)).sync !== "synced");
        await A("releaseDelete");
      }
      await A("release");
    }
    await converge(id, initial);
    check("restore " + phase + " deletion", true);
    await B("remove", id);
    await converge(id, null);
    check("subsequent independent deletion " + phase, true);
  }
  await A("edit", "race", initial);
  await converge("race", initial);
  await B("disconnect");
  await B("edit", "race", { rating: 10 });
  await delay(950);
  await A("edit", "race", { status: "Done" });
  await until("online edit", async () => (await remote("race")).status === "Done");
  await B("reconnect");
  await until("both settled", async () => (await observe("race")).slice(0,2).every(s => s.sync === "synced"));
  await delay(1600);
  const [a,b,r] = await observe("race");
  check("independent concurrent fields retained", [a.meta,b.meta,r].every(m => matches(m,{ rating:10,status:"Done" })),
    JSON.stringify({A:a.meta,B:b.meta,server:r}));

  for (const scenario of ["warm", "cold", "delayed"]) {
    const id = "stale-" + scenario;
    await A("edit", id, initial);
    await converge(id, initial);
    await B("sleep");
    await A("remove", id);
    await until("server absence", async () => !(await remote(id)) && !(await A("state",id)).queue.length);
    assert.ok((await B("state", id)).meta);
    if (scenario === "cold") {
      await B("evict");
      assert.equal(await B("start"), uid);
    } else {
      if (scenario === "delayed") await B("hold");
      await B("wake");
      if (scenario === "delayed") {
        await until("delayed initial snapshot", async () => (await B("state", id)).waiting > 0);
        await delay(950);
        check("no stale upload ahead of listener", !(await remote(id)));
        await B("release");
      }
    }
    await delay(3000);
    const [x,y,z] = await observe(id);
    check("stale device respects deletion (" + scenario + ")", !x.meta && !y.meta && !z,
      JSON.stringify({A:x.meta,B:y.meta,server:z}));
  }

  const r01Id = "r01-equivalent";
  await A("edit", r01Id, initial);
  await converge(r01Id, initial);
  await until("confirmed live listener document", async () =>
    matches(await A("captureLive", r01Id), initial));
  assert.deepEqual(await B("reorderLiveMap", r01Id), initial);
  await A("remove", r01Id);
  await converge(r01Id, null);
  await until("probe control removal", async () => (await A("mapProbe")).removed > 0);
  const probe = await A("mapProbe");
  console.log("Map probe: modified=" + probe.modified + " removed=" + probe.removed);
  const r01Marker = await A("marker", r01Id);
  assert.equal(r01Marker?.state, "deleted");
  assert.ok(r01Marker.revisions[0].opId);
  await until("confirmed deletion listener document", () => A("markerReady", r01Id));
  const delivered = await A("replayMarker", r01Id);
  assert.deepEqual(delivered, r01Marker);
  // Replay the pre-delete SDK document through the node listener as well.
  const r01Resurrected = await A("injectLive", r01Id);
  await delay(400);
  const [r01A, r01B, r01Server] = await observe(r01Id);
  const r01After = await A("marker", r01Id);
  check("equivalent reordered marker stays authoritative over delayed live node",
    r01Resurrected === false && r01A.meta === null && r01B.meta === null && r01Server === null
      && !r01A.queue.includes(r01Id) && r01After?.state === "deleted"
      && JSON.stringify(r01After.revisions) === JSON.stringify(r01Marker.revisions),
    JSON.stringify({ resurrected: r01Resurrected, A: r01A.meta, B: r01B.meta, server: r01Server }));

  const r02Id = "r02-session";
  await A("edit", r02Id, initial);
  await converge(r02Id, initial);
  await B("evict");
  await B("forgetOwner");
  await B("pauseRead");
  assert.equal(await B("beginStart"), uid);
  await until("old first merge read held", async () => (await B("state", r02Id)).readWaiting);
  await B("stop");
  await A("remove", r02Id);
  await until(r02Id + " deletion on A", async () => {
    const a = await A("state", r02Id);
    return a.meta === null && a.sync === "synced" && !a.queue.length
      && matches(await remote(r02Id), null);
  });
  assert.ok(await A("marker", r02Id));
  assert.equal(await B("start"), uid);
  await until("new session reconciled deletion", async () => {
    const b = await B("state", r02Id);
    return b.meta === null && b.sync === "synced" && !b.queue.length;
  });
  await B("releaseRead");
  await delay(1200);
  const [r02A, r02B, r02Server] = await observe(r02Id);
  check("obsolete firstMerge cannot resurrect across session restart",
    r02A.meta === null && r02B.meta === null && r02Server === null && r02B.sync === "synced",
    JSON.stringify({ A: r02A.meta, B: r02B.meta, sync: r02B.sync, server: r02Server }));

  const markerId = "marker-probe";
  await A("edit", markerId, initial);
  await converge(markerId, initial);
  await A("remember");
  await A("remove", markerId);
  await converge(markerId, null);
  const deletedMarker = await A("marker", markerId);
  check("deletion marker retained with delete revision",
    deletedMarker?.state === "deleted" && deletedMarker?.revisions?.length === 1
      && deletedMarker.revisions[0].action === "deleted");
  const blockedWrite = await A("directWrite", markerId);
  check("ordinary node write denied under active marker", blockedWrite === "permission-denied", blockedWrite);
  const blockedMarkerDelete = await A("deleteMarker", markerId);
  check("durable deletion marker cannot be deleted", blockedMarkerDelete === "permission-denied", blockedMarkerDelete);
  await A("restore");
  await converge(markerId, initial);
  const restoredMarker = await A("marker", markerId);
  check("intentional restoration supersedes marker with history",
    restoredMarker?.state === "superseded" && Boolean(restoredMarker?.supersededAt)
      && restoredMarker?.revisions?.length === 2 && restoredMarker.revisions[1].action === "restored");
  await B("remove", markerId);
  await converge(markerId, null);
  const secondMarker = await A("marker", markerId);
  check("subsequent deletion appends revision to marker",
    secondMarker?.state === "deleted" && secondMarker?.revisions?.length === 3
      && secondMarker.revisions[2].action === "deleted");

  const txId = "tx-merge-probe";
  await A("edit", txId, initial);
  await converge(txId, initial);
  await B("hold");
  await B("pauseTx");
  await B("edit", txId, { rating: 8 });
  await until("paused B transaction", async () => (await B("state", txId)).txWaiting);
  await A("edit", txId, { status: "Done" });
  await until("A concurrent field committed", async () => (await remote(txId))?.status === "Done");
  await B("releaseTx");
  await until("B transactional merge committed",
    async () => matches(await remote(txId), { status: "Done", rating: 8 }));
  await B("release");
  await converge(txId, { status: "Done", rating: 8 });
  const [txA, txB, txServer] = await observe(txId);
  check("transaction merges concurrent server fields before write",
    [txA.meta, txB.meta, txServer].every(m => matches(m, { status: "Done", rating: 8 })),
    JSON.stringify({ A: txA.meta, B: txB.meta, server: txServer }));

  const revId = "rev-bound-probe";
  await A("edit", revId, initial);
  await converge(revId, initial);
  await A("remember");
  await B("remember");
  await A("remove", revId);
  await converge(revId, null);
  const firstRev = await A("marker", revId);
  await A("sleep");
  await A("restore");
  await B("restore");
  await until("B restores first revision", async () => {
    const b = await B("state", revId);
    return b.meta?.rating === 4 && b.sync === "synced" && matches(await remote(revId), initial);
  });
  await B("remove", revId);
  await until("B deletes second revision", async () => {
    const b = await B("state", revId);
    return b.meta === null && b.sync === "synced" && (await remote(revId)) === null;
  });
  const secondRev = await B("marker", revId);
  await A("wake");
  await until("A reconciles conflict", async () => {
    const a = await A("state", revId);
    // V3 reports unresolved restoration conflicts as requiring attention.
    return a.conflict && a.meta?.rating === 4 && a.sync === "error";
  });
  await delay(900);
  const revoked = await A("state", revId);
  const revokedServer = await remote(revId);
  const revokedMarker = await A("marker", revId);
  check("older restoration intent cannot supersede a later deletion revision",
    revoked.meta?.rating === 4 && revoked.conflict && revoked.sync === "error" && revokedServer === null
      && revokedMarker?.state === "deleted" && revokedMarker?.revisions?.length === 3
      && secondRev?.state === "deleted" && secondRev?.revisions?.length === 3
      && firstRev?.state === "deleted" && firstRev?.revisions?.length === 1,
    JSON.stringify({ local: revoked.meta, conflict: revoked.conflict, server: revokedServer,
      marker: revokedMarker?.state, revisions: revokedMarker?.revisions?.length }));
  await A("restore");
  await until("explicit restoration reconciles conflict", async () => {
    const a = await A("state", revId);
    return a.meta?.rating === 4 && !a.conflict && a.sync === "synced"
      && matches(await remote(revId), initial);
  });
  const reconciledMarker = await A("marker", revId);
  check("explicit restoration supersedes the current deletion revision",
    reconciledMarker?.state === "superseded" && reconciledMarker?.revisions?.length === 4,
    JSON.stringify({ state: reconciledMarker?.state, revisions: reconciledMarker?.revisions?.length }));

  }

  if (!focusedBarrier) {
  const r03Id = "r03-replay";
  await A("edit", r03Id, initial);
  await converge(r03Id, initial);
  assert.ok(await B("captureLive", r03Id));
  await B("remember");
  await A("hold");
  await A("pauseDelete");
  await A("remove", r03Id);
  await until("R03 deletion committed before acknowledgement", async () => {
    const marker = await A("marker", r03Id);
    return marker?.state === "deleted" && marker?.revisions?.length === 1
      && typeof marker.revisions[0].opId === "string" && !(await remote(r03Id));
  });
  const r03First = await A("marker", r03Id);
  await until("R03 pending operation remains while listener delivery is held", async () => {
    const a = await A("state", r03Id);
    const op = await A("deletionOp", r03Id);
    return a.queue.includes(r03Id) && op?.opId === r03First.revisions[0].opId;
  });
  const r03Pending = await A("deletionOp", r03Id);
  await A("stop");
  await A("release");
  await until("R03 pending operation survives stop and held listener release", async () => {
    const a = await A("state", r03Id);
    const op = await A("deletionOp", r03Id);
    return a.waiting === 0 && a.queue.includes(r03Id) && op?.opId === r03Pending.opId;
  });
  // Restore only after B has processed both real deletion streams. A server
  // commit alone does not establish that B has observed the removal.
  await until("B observes R03 deletion", async () => {
    const b = await B("state", r03Id);
    return b.meta === null && (await B("markerState", r03Id)) === "deleted"
      && (await B("mapProbe"))?.removed > 0;
  });
  await B("restore");
  await until("B restoration supersedes R03 deletion", async () => {
    const marker = await B("marker", r03Id);
    return marker?.state === "superseded" && marker?.revisions?.length === 2
      && matches(await remote(r03Id), initial);
  });
  const beforeRestart = await A("state", r03Id);
  assert.equal(await A("start"), uid);
  await until("restarted session executes the pending deletion transaction", async () => {
    const a = await A("state", r03Id);
    const op = await A("deletionOp", r03Id);
    return a.started > beforeRestart.started && a.finished > beforeRestart.finished
      && a.queue.includes(r03Id) && op?.opId === r03Pending.opId;
  });
  const r03Restart = await A("state", r03Id);
  await until("A receives restored marker", async () => (await A("markerState", r03Id)) === "superseded");
  await A("releaseDelete");
  await until("A settles old deletion without replay", async () => {
    const a = await A("state", r03Id);
    return a.meta?.status === initial.status && a.meta?.rating === initial.rating
      && !a.queue.length && a.sync === "synced";
  });
  await delay(700);
  const [r03A, r03B, r03Server] = await observe(r03Id);
  const r03Marker = await A("marker", r03Id);
  check("R03 delayed acknowledgement after restart cannot replay deletion over restoration",
    Boolean(r03A.meta) && Boolean(r03B.meta) && Boolean(r03Server)
      && r03Marker?.state === "superseded"
      && JSON.stringify(r03Marker.revisions.map(entry => entry.action)) === JSON.stringify(["deleted", "restored"])
      && r03Marker.revisions[0].opId === r03First.revisions[0].opId
      && r03A.sync === "synced" && !r03A.queue.length,
    JSON.stringify({ A: r03A.meta, B: r03B.meta, server: r03Server, state: r03Marker?.state,
      revisions: r03Marker?.revisions?.length, queue: r03A.queue }));
  check("R03 restarted session runs the deletion transaction and settles without a new revision",
    r03Pending?.opId === r03First.revisions[0].opId
      && r03Restart.queue.includes(r03Id)
      && r03Restart.started > beforeRestart.started
      && r03Restart.finished > beforeRestart.finished
      && r03Marker?.revisions?.length === 2
      && r03Marker.revisions[0].opId === r03Pending.opId
      && !r03A.queue.length,
    JSON.stringify({ pending: r03Pending?.opId, first: r03First.revisions[0].opId,
      before: { started: beforeRestart.started, finished: beforeRestart.finished },
      restarted: { started: r03Restart.started, finished: r03Restart.finished, queue: r03Restart.queue },
      revisions: r03Marker?.revisions?.length }));
  await A("remove", r03Id);
  await converge(r03Id, null);
  const r03Next = await A("marker", r03Id);
  check("R03 new intentional deletion after restoration appends a fresh revision",
    r03Next?.state === "deleted" && r03Next?.revisions?.length === 3
      && r03Next.revisions[2].action === "deleted"
      && typeof r03Next.revisions[2].opId === "string"
      && r03Next.revisions[2].opId !== r03First.revisions[0].opId,
    JSON.stringify({ state: r03Next?.state, revisions: r03Next?.revisions?.length }));

  }

  if (!focusedR03) {
  const timeoutId = "timeout-probe";
  await A("edit", timeoutId, initial);
  await converge(timeoutId, initial);
  await B("sleep");
  await A("remove", timeoutId);
  await until("timeout server absence", async () => !(await remote(timeoutId)) && !(await A("state", timeoutId)).queue.length);
  const beforeBarrier = focusedBarrier ? await B("state", timeoutId) : null;
  await B("hold");
  await B("wake");
  await until("timeout held snapshot", async () => (await B("state", timeoutId)).waiting > 0);
  await delay(10500);
  const timedOut = await B("state", timeoutId);
  if (focusedBarrier) {
    // Always read the server, even when the status predicate is false.
    const present = (await remote(timeoutId)) !== null;
    const marker = await B("marker", timeoutId);
    console.log("BARRIER status=" + timedOut.sync + " nodePresent=" + present
      + " markerState=" + (marker?.state === "deleted" ? "deleted" : "other")
      + " revisions=" + (marker?.revisions?.length ?? 0)
      + " queued=" + timedOut.queue.length + " restoring=" + timedOut.restoring
      + " operation=" + timedOut.operation + " pending=" + timedOut.pending
      + " txStarted=" + (timedOut.started - beforeBarrier.started)
      + " txFinished=" + (timedOut.finished - beforeBarrier.finished));
    check("held initialization preserves server deletion and pending state",
      !present && marker?.state === "deleted" && marker.revisions?.length === 1
      && !timedOut.queue.length && !timedOut.restoring && !timedOut.operation
      && timedOut.started === beforeBarrier.started && timedOut.finished === beforeBarrier.finished);
  }
  check("initialization timeout does not open upload barrier",
    timedOut.sync === "error" && !(await remote(timeoutId)), timedOut.sync);
  await B("release");
  await delay(2500);
  const [tA, tB, tServer] = await observe(timeoutId);
  check("delayed authoritative snapshot reconciles after timeout",
    !tA.meta && !tB.meta && !tServer && tB.sync === "synced",
    JSON.stringify({ A: tA.meta, B: tB.meta, server: tServer, sync: tB.sync }));
  if (!focusedBarrier) {
  const refusedId = "a13-refused-save";
  const refused = await A("refusedSave", refusedId);
  await B("sleep");
  await delay(1500);
  check("refused local persistence mutates nothing and dispatches nothing",
    refused.saved === null && refused.memory === null && !refused.pending.includes(refusedId)
      && !(await remote(refusedId)) && (await A("state", refusedId)).queue.length === 0,
    JSON.stringify(refused));
  }
  }
  console.log("Checks:", checks, "Passed:", checks - failures, "Failed:", failures);
  if (failures) process.exitCode = 1;
} catch (error) {
  const label = /^Timeout( waiting for|:) [\w -]+$/.test(error.message) ? error.message : error.name;
  const line = error.stack?.match(/suite\.mjs:(\d+)/)?.[1] ?? "?";
  if (error.code === "ERR_ASSERTION")
    console.log("FAIL A13 assertion at line " + line + " expected=" + safeValue(error.expected)
      + " actual=" + safeValue(error.actual));
  console.log("A13 stopped: " + label + " at suite.mjs line " + line);
  process.exitCode = 1;
} finally {
  for (const proc of browsers) proc.kill();
  server.closeAllConnections();
  server.close();
}
