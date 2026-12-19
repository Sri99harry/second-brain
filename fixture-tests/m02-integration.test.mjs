import {installTestLocks} from "./storage-lock-fixture.mjs";
import {fixturePolicy} from "./sync-policy.mjs";
// Synthetic SDK boundary. No Firebase or network imports.
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const root = new URL("../", import.meta.url);
const disk = new Map();
const timers = new Map();
let seq = 0, serial = 0, streams, cloud, pause, writes, online = true;
globalThis.window = new EventTarget();
Object.defineProperty(globalThis, "navigator", { configurable: true,
  value: { get onLine() { return online; } } });
globalThis.localStorage = {
  get length(){return disk.size;}, key:i=>[...disk.keys()][i]??null,
  getItem: k => disk.get(k) ?? null,
  setItem: (k, v) => disk.set(k, v),
  removeItem: k => disk.delete(k)
};
globalThis.setTimeout = (fn, ms) => { const id = ++serial; timers.set(id, {fn, ms}); return id; };
globalThis.clearTimeout = id => timers.delete(id);
const tick = async ms => {
  const entry = [...timers].find(([, t]) => t.ms === ms);
  assert.ok(entry, "expected scheduled timer");
  timers.delete(entry[0]);
  await entry[1].fn();
};
const entry = (id, data) => ({ id, data: () => structuredClone(data),
  metadata: {hasPendingWrites: false} });
const snapshot = kind => ({
  docs: [...cloud[kind]].map(([id, d]) => entry(id, d)),
  metadata: {fromCache: false, hasPendingWrites: false}, docChanges: () => []
});
globalThis.m02lab = {
  listen(kind, next, fail) {
    const h = { next, fail, stopped: false };
    streams[kind].push(h);
    return () => { h.stopped = true; };
  },
  read: async kind => snapshot(kind),
  async tx(cb) {
    const pending = [];
    const result = await cb({
      async get(ref) {
        const [kind, id] = ref.split(":");
        const data = cloud[kind].get(id);
        if (pause) { const p = pause; pause = null; p.arrive.resolve(); await p.release.promise; }
        return { exists: () => !!data, data: () => structuredClone(data) };
      },
      set: (ref, data) => pending.push([ref, data]),
      delete: ref => pending.push([ref, null])
    });
    for (const [ref, data] of pending) {
      const [kind, id] = ref.split(":");
      if (data) cloud[kind].set(id, structuredClone(data));
      else cloud[kind].delete(id);
      writes.push(ref);
    }
    return result;
  }
};
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "./firebase.js") return {shortCircuit: true, url: "mock:m02"};
    if (ctx.parentURL?.includes("?m02=") && spec === "./store.js") {
      const p = new URL(ctx.parentURL);
      return {shortCircuit: true, url: new URL(spec + p.search, p).href};
    }
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (url === "mock:m02") return {shortCircuit: true, format: "module", source:
      'export const configured=true,db={},nodesCollection=()=>"nodes",deletionsCollection=()=>"markers",' +
      'nodeDocument=(_,id)=>"nodes:"+id,deletionDocument=(_,id)=>"markers:"+id,' +
      'onSnapshot=(k,o,n,f)=>globalThis.m02lab.listen(k,n,f),getDocsFromServer=k=>globalThis.m02lab.read(k),' +
      'runTransaction=(_,cb)=>globalThis.m02lab.tx(cb);'};
    if (url.endsWith("/firebase.js")) throw Error("SDK blocked");
    return next(url, ctx);
  }
});
async function fixture(t) {
  installTestLocks();
  disk.clear(); timers.clear(); online = true; pause = null; writes = [];
  disk.set("sb:v1:seeded", "1"); disk.set("sb:v1:sync-owner", "test");
  streams = {nodes: [], markers: []};
  cloud = {nodes: new Map(), markers: new Map()};
  const suffix = "?m02=" + (++seq);
  disk.set("sb:v1:local-owner-v1", JSON.stringify({version:1,state:"owned",uid:"test"}));
  const store = await import(new URL("js/store.js" + suffix, root));
  assert.ok((await store.authorizeLocalOwner({uid:"test"})).ok);
  const sync = await import(new URL("js/sync.js" + suffix, root));
  store.boot();
  t.after(() => sync.stopSync());
  await sync.startSync({uid: "test"},fixturePolicy("test"));
  const send = kind => streams[kind].at(-1).next(snapshot(kind));
  const ready = () => { send("nodes"); send("markers"); };
  const drain = async () => {
    if ([...timers.values()].some(t => t.ms === 400)) await tick(400);
  };
  return {store, sync, send, ready, drain};
}

test("paired recovery rejects stale callbacks and duplicate starts", async t => {
  const f = await fixture(t);
  await f.sync.startSync({uid: "test"},fixturePolicy("test"));
  assert.equal(streams.nodes.length, 1);
  const old = streams.nodes[0];
  f.ready();
  old.fail({code: "unavailable"});
  assert.equal(old.stopped, true);
  assert.notEqual(f.sync.syncStatus(), "synced");
  old.next(snapshot("nodes"));
  const retry = [...timers.values()].find(x => x.ms >= 500 && x.ms <= 1000);
  assert.ok(retry);
  await tick(retry.ms);
  f.send("nodes");
  assert.notEqual(f.sync.syncStatus(), "synced");
  f.send("markers");
  await f.drain();
  assert.equal(f.sync.syncStatus(), "synced");
  assert.equal(streams.nodes.length, 2);
});

test("offline and pending SDK views cannot reopen the barrier", async t => {
  const f = await fixture(t);
  f.ready(); await f.drain();
  online = false; window.dispatchEvent(new Event("offline"));
  assert.equal(f.sync.syncStatus(), "offline");
  online = true; window.dispatchEvent(new Event("online"));
  streams.nodes.at(-1).next({...snapshot("nodes"), metadata: {hasPendingWrites: true}});
  f.send("markers");
  assert.notEqual(f.sync.syncStatus(), "synced");
  f.send("nodes"); await f.drain();
  assert.equal(f.sync.syncStatus(), "synced");
});

test("listener loss during transaction leaves local work pending", async t => {
  const f = await fixture(t);
  f.ready(); await f.drain();
  f.store.save({id: "book", type: "book", title: "Synthetic", meta: {}});
  pause = {arrive: Promise.withResolvers(), release: Promise.withResolvers()};
  const gate = pause;
  const flush = f.drain();
  await gate.arrive.promise;
  streams.markers.at(-1).fail({code: "unavailable"});
  gate.release.resolve();
  await flush;
  assert.equal(writes.length, 0);
  assert.ok(f.store.get("book"));
  assert.notEqual(f.sync.syncStatus(), "synced");
});

test("a removal missed while offline is verified after reconnect", async t => {
  const f = await fixture(t);
  cloud.nodes.set("book", {id: "book", type: "book", title: "Synthetic", meta: {}, rev: 1});
  f.ready(); await f.drain();
  assert.ok(f.store.get("book"));
  online = false; window.dispatchEvent(new Event("offline"));
  cloud.nodes.delete("book");
  online = true; window.dispatchEvent(new Event("online"));
  f.ready(); await f.drain();
  assert.equal(f.store.get("book"), null);
  assert.equal(cloud.nodes.has("book"), false);
});

test("terminal listener errors keep the barrier closed", async t => {
  const f = await fixture(t);
  f.ready(); await f.drain();
  streams.nodes.at(-1).fail({code: "permission-denied"});
  assert.equal(f.sync.syncStatus(), "error");
  window.dispatchEvent(new Event("online"));
  assert.equal(streams.nodes.length, 1);
  assert.equal(streams.markers[0].stopped, true);
});
