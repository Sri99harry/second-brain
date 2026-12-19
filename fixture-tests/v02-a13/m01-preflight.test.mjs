// node --experimental-vm-modules --test --test-isolation=none fixture-tests/v02-a13/m01-preflight.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { SourceTextModule } from "node:vm";
import { createHash } from "node:crypto";
import { site } from "./m01-site.mjs";
import { film, note, future, records, pending } from "./m01-data.mjs";

test("bounded fixture switches from historical worker to current shell", () => {
  const server = site(() => "synthetic SDK");
  const old = server.serve("/sw.js");
  const hash = createHash("sha1").update("blob " + old.length + "\0").update(old).digest("hex");
  assert.equal(hash, "83939a16b562e9ea6a03b434b39f1bacc52a1688");
  assert.match(server.serve("/js/app.js"), /Stale app/);
  server.upgrade();
  assert.match(server.serve("/index.html").toString(), /name="sb-build" content="m03-cinema-backup-v82"/);
  assert.match(server.serve("/sw.js").toString(), /second-brain-v82-m03-cinema-backup/);
  assert.equal(server.serve("/DEVELOPMENT_LOG.md"), undefined);
  assert.equal(server.serve("/../index.html"), undefined);
  assert.match(server.serve("/js/firebase.js"), /Offline fixture/);
});

test("v75 precache links the real app with the offline identity fixture", async () => {
  const server = site(() => "synthetic SDK");
  server.upgrade();
  const origin = "http://127.0.0.1";
  const precache = new Set([...server.serve("/sw.js").toString().matchAll(/^\s*"(\.\/[^"]+)",/gm)]
    .map(([,path]) => path.slice(1)));
  const modules = new Map();
  function load(spec, parent) {
    const url = new URL(spec, parent?.identifier || origin);
    assert.equal(url.origin, origin);
    assert.ok(precache.has(url.pathname), url.pathname);
    if (!modules.has(url.href)) modules.set(url.href,
      new SourceTextModule(server.serve(url.pathname).toString(), {identifier:url.href}));
    return modules.get(url.href);
  }
  await load("/js/app.js").link(load);
  assert.ok(modules.has(origin + "/js/store.js"));
  assert.ok(modules.has(origin + "/js/auth-gate.js"));
});

test("live fixture retains durable work, identity and quarantine across two store boots", async () => {
  const disk = new Map(Object.entries({nodes:records,...pending}).map(([key,value]) =>
    ["sb:v1:" + key, JSON.stringify(value)]));
  const held = new Set();
  const locks = {async request(name, options, callback) {
    if (typeof options === "function") { callback = options; options = {}; }
    if (held.has(name) && options.ifAvailable) return callback(null);
    if (held.has(name)) throw Error("Fixture lock busy");
    held.add(name);
    try { return await callback({name}); } finally { held.delete(name); }
  }};
  Object.defineProperty(globalThis, "navigator", {value:{locks}, configurable:true});
  globalThis.window = new EventTarget();
  globalThis.localStorage = {
    getItem: key => disk.get(key) ?? null,
    setItem: (key,value) => disk.set(key,value),
    removeItem: key => disk.delete(key)
  };
  disk.set("sb:v1:local-owner-v1", JSON.stringify({version:1,state:"owned",uid:"fixture"}));
  for (let n=0; n<2; n++) {
    const store = await import("../../js/store.js?preflight=" + n);
    assert.ok((await store.authorizeLocalOwner({uid:"fixture"})).ok);
    store.boot();
    assert.deepEqual(JSON.parse(disk.get("sb:v1:nodes")), [film,note]);
    assert.deepEqual(JSON.parse(disk.get("sb:v1:quarantined-nodes")).map(x=>x.raw), [future]);
    assert.ok(store.updateRequired() && !store.get("future"));
    assert.equal(store.pendingDrafts()[0].id, "draft");
    assert.equal(store.restorationAuthRecord("film")?.restoreId, "restore-01");
    assert.equal(store.deletionOperation("gone")?.opId, "pending-delete-01");
    assert.equal(store.recordState("note"), "pending-sync");
    for (const [key,value] of Object.entries(pending))
      assert.equal(disk.get("sb:v1:" + key), JSON.stringify(value), key);
    store.closeStore();
    await store.waitForWriterRelease();
  }
});
