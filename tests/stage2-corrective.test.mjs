// node --test tests/*.test.mjs. Stage 2B corrective regressions, no Firebase SDK.
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const prefix = "sb:v1:";
const realSetTimeout = globalThis.setTimeout.bind(globalThis);
const sleep = (ms) => new Promise((resolve) => realSetTimeout(resolve, ms));
const disk = new Map();
Object.defineProperty(globalThis, "localStorage", { value: {
  getItem: key => disk.get(key) ?? null,
  setItem: (key, value) => disk.set(key, value),
  removeItem: key => disk.delete(key),
} });
globalThis.window = new EventTarget();
globalThis.__serverNodes = new Map();
globalThis.__markers = new Map();
globalThis.__autoSnapshot = true;
globalThis.__txGate = null;

function entry(id, data) {
  return { id, data: () => data, metadata: { hasPendingWrites: false } };
}

function snapshotFor(ref) {
  const source = ref?.kind === "deletions" ? globalThis.__markers : globalThis.__serverNodes;
  const docs = [...source.entries()].map(([id, data]) => entry(id, data));
  return { metadata: { fromCache: false, hasPendingWrites: false }, docs, docChanges: () => [] };
}

registerHooks({
  load(url, context, next) {
    if (url !== new URL("../js/firebase.js", import.meta.url).href) return next(url, context);
    return { shortCircuit: true, format: "module", source: `
      export const configured=true, db={}, getDocs=null, writeBatch=null;
      export const nodesCollection=u=>({ kind:"nodes", uid:u });
      export const nodeDocument=(u,id)=>({ kind:"node", id });
      export const deletionsCollection=u=>({ kind:"deletions", uid:u });
      export const deletionDocument=(u,id)=>({ kind:"deletion", id });
      const entry=(id,data)=>({ id, data:()=>data, metadata:{ hasPendingWrites:false } });
      export const getDocsFromServer=async ref=>{
        const source = ref && ref.kind === "deletions" ? globalThis.__markers : globalThis.__serverNodes;
        return { docs:[...source.entries()].map(([id,data])=>entry(id,data)) };
      };
      export const onSnapshot=(ref,opts,fn)=>{
        const snapshot=()=>{
          const source = ref && ref.kind === "deletions" ? globalThis.__markers : globalThis.__serverNodes;
          return { metadata:{ fromCache:false, hasPendingWrites:false },
            docs:[...source.entries()].map(([id,data])=>entry(id,data)), docChanges:()=>[] };
        };
        if(ref && ref.kind === "deletions") globalThis.deletionSnapshot=fn;
        else globalThis.snapshot=fn;
        if(globalThis.__autoSnapshot !== false) fn(snapshot());
        return ()=>{};
      };
      export const setDoc=(ref,data)=>{ if(ref && ref.kind==="node") globalThis.__serverNodes.set(ref.id,data); };
      export const deleteDoc=(ref)=>{ if(ref && ref.kind==="node") globalThis.__serverNodes.delete(ref.id); };
      const snapOf=(value)=>({ exists:()=>Boolean(value), data:()=>value });
      export const runTransaction=async (_db, fn)=>{
        const ops=[];
        const tx={
          async get(ref){
            const gate=globalThis.__txGate;
            if(gate){ globalThis.__txReached?.resolve(ref); await gate.promise; }
            if(ref && ref.kind==="deletion") return snapOf(globalThis.__markers.get(ref.id));
            if(ref && ref.kind==="node") return snapOf(globalThis.__serverNodes.get(ref.id));
            return snapOf(undefined);
          },
          set(ref,data){ ops.push({ type:"set", ref, data }); },
          delete(ref){ ops.push({ type:"delete", ref }); },
        };
        const result=await fn(tx);
        for(const op of ops){
          if(!op.ref) continue;
          const store = op.ref.kind === "deletion" ? globalThis.__markers : globalThis.__serverNodes;
          if(op.type === "set") store.set(op.ref.id, JSON.parse(JSON.stringify(op.data)));
          else store.delete(op.ref.id);
        }
        return result;
      };
    ` };
  },
});

const store = await import("../js/store.js");
const sync = await import("../js/sync.js");
const core = await import("../js/sync-core.js");

const item = type => ({ id: type, type, title: type, meta: { status: "Done" } });
let sequence = 0;
const reloadStore = async () => {
  const fresh = await import("../js/store.js?corrective=" + ++sequence);
  fresh.boot();
  return fresh;
};

function notifyChange(type, id, data = {}) {
  globalThis.snapshot({ metadata: { fromCache: false, hasPendingWrites: false },
    docChanges: () => [{ type, doc: { id, data: () => data } }] });
}

function markerSnapshot(pairs) {
  globalThis.deletionSnapshot({ metadata: { fromCache: false },
    docs: pairs.map(([id, marker]) => ({ id, data: () => marker })),
    docChanges: () => [] });
}

async function startSyncTest(t, { autoSnapshot = true } = {}) {
  sync.stopSync();
  store.clearAll();
  for (const id of store.pendingDeletes()) store.dropTombstone(id);
  store.applyDeletionMarkers([]);
  disk.clear();
  disk.set(prefix + "seeded", "1");
  disk.set(prefix + "sync-owner", "fixture");
  globalThis.__serverNodes = new Map();
  globalThis.__markers = new Map();
  globalThis.__autoSnapshot = autoSnapshot;
  globalThis.__txGate = null;
  globalThis.__txReached = null;
  store.boot();
  let flush = null;
  t.mock.method(globalThis, "setTimeout", fn => { flush = fn; return 1; });
  t.after(() => { sync.stopSync(); globalThis.__txGate?.resolve?.(); });
  await sync.startSync({ uid: "fixture" });
  return { run: async () => { if (flush) await flush(); } };
}

const baseDoc = (id, at) => core.stampFields(null, {
  id, type: "movie", title: "Movie", content: "", createdAt: at, updatedAt: at,
  tags: [], links: [], meta: { status: "Watching", rating: 4 },
}, at);

test("C01 transactional write merges against the latest server fields before writing", async t => {
  const { run } = await startSyncTest(t);
  store.save({ id: "movie", type: "movie", title: "Movie", content: "", meta: { status: "Watching", rating: 4 } });
  await run();
  assert.ok(globalThis.__serverNodes.get("movie"));

  await sleep(8);
  store.save({ id: "movie", type: "movie", title: "Movie", content: "", meta: { status: "Watching", rating: 8 } });
  await sleep(8);
  const serverBase = globalThis.__serverNodes.get("movie");
  const at = new Date().toISOString();
  const serverNext = core.stampFields(serverBase, {
    ...serverBase, meta: { ...serverBase.meta, status: "Done" }, updatedAt: at,
  }, at);
  globalThis.__serverNodes.set("movie", serverNext);

  await run();
  const committed = globalThis.__serverNodes.get("movie");
  assert.equal(committed.meta.status, "Done");
  assert.equal(committed.meta.rating, 8);
  const local = store.get("movie");
  assert.equal(local.meta.status, "Done");
  assert.equal(local.meta.rating, 8);
});

test("C01 reconcile keeps a local edit made while the transaction was pending", async t => {
  const { run } = await startSyncTest(t);
  store.save({ id: "movie", type: "movie", title: "Movie", content: "", meta: { status: "Watching", rating: 4 } });
  await run();

  await sleep(8);
  store.save({ id: "movie", type: "movie", title: "Movie", content: "", meta: { status: "Watching", rating: 8 } });
  await sleep(8);
  const serverBase = globalThis.__serverNodes.get("movie");
  const at = new Date().toISOString();
  globalThis.__serverNodes.set("movie", core.stampFields(serverBase, {
    ...serverBase, meta: { ...serverBase.meta, status: "Done" }, updatedAt: at,
  }, at));

  const gate = Promise.withResolvers();
  globalThis.__txGate = gate;
  globalThis.__txReached = Promise.withResolvers();
  const pending = run();
  await globalThis.__txReached.promise;

  await sleep(8);
  store.save({ id: "movie", type: "movie", title: "Movie", content: "", meta: { status: "Watching", rating: 9 } });
  gate.resolve();
  globalThis.__txGate = null;
  await pending;

  const local = store.get("movie");
  assert.equal(local.meta.status, "Done");
  assert.equal(local.meta.rating, 9);
  await run();
  const committed = globalThis.__serverNodes.get("movie");
  assert.equal(committed.meta.status, "Done");
  assert.equal(committed.meta.rating, 9);
});

test("C02 interrupted replacement removal does not manufacture restoration intent", async t => {
  disk.clear();
  disk.set(prefix + "seeded", "1");
  const s = await reloadStore();
  s.save(item("project"));
  for (const id of ["movie", "note"]) { s.save(item(id)); s.remove(id); }
  const before = new Set(s.pendingDeletes());
  const write = localStorage.setItem;
  let blocked = false;
  const mock = t.mock.method(localStorage, "setItem", (key, value) => {
    if (key === prefix + "nodes") blocked = true;
    if (blocked) throw Error("storage unavailable");
    write(key, value);
  });
  assert.throws(() => s.importData([item("movie")]), /rollback incomplete/);
  assert.ok(disk.has(prefix + "restore-ids"));
  mock.mock.restore();

  const fresh = await reloadStore();
  assert.ok(fresh.get("project"));
  assert.equal(fresh.isRestoring("project"), false);
  assert.equal(JSON.parse(disk.get(prefix + "restorations") || "{}").project, undefined);
  assert.equal(fresh.isPendingDelete("project"), false);
  assert.equal(fresh.isPendingDelete("movie"), true);
  assert.equal(fresh.isPendingDelete("note"), true);
  assert.deepEqual(new Set(fresh.pendingDeletes()), before);
  assert.equal(disk.has(prefix + "restore-ids"), false);
});

test("C02 direction-aware journal keeps intentional restorations distinct from removals", async t => {
  disk.clear();
  disk.set(prefix + "seeded", "1");
  disk.set(prefix + "nodes", JSON.stringify([{
    id: "movie", type: "movie", title: "Movie", content: "",
    createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
    tags: [], links: [], meta: { status: "Done" },
  }]));
  disk.set(prefix + "deleted", JSON.stringify(["movie"]));
  disk.set(prefix + "restore-ids", JSON.stringify({ version: 2, restored: ["movie"], removed: ["old"] }));
  const fresh = await reloadStore();
  assert.ok(fresh.get("movie"));
  assert.equal(fresh.isPendingDelete("movie"), false);
  assert.equal(fresh.isRestoring("movie"), true);
  assert.equal(fresh.isPendingDelete("old"), true);
  assert.equal(fresh.isRestoring("old"), false);
  assert.equal(disk.has(prefix + "restore-ids"), false);
});

test("H01 stale removal notification preserves a pending restoration", async t => {
  const { run } = await startSyncTest(t);
  store.save(item("book"));
  await run();
  assert.ok(globalThis.__serverNodes.get("book"));
  const backup = JSON.parse(JSON.stringify(store.exportData()));

  const marker = core.nextDeletionMarker("book", null, "2026-01-01T00:00:00.000Z");
  globalThis.__markers.set("book", marker);
  globalThis.__serverNodes.delete("book");
  markerSnapshot([["book", marker]]);
  assert.equal(store.get("book"), null);

  store.importData({ nodes: backup.nodes }, { mode: "merge" });
  assert.ok(store.get("book"));
  assert.equal(store.isRestoring("book"), true);

  notifyChange("removed", "book");
  assert.ok(store.get("book"));
  assert.equal(store.isRestoring("book"), true);

  await run();
  assert.equal(globalThis.__serverNodes.has("book"), true);
  assert.equal(globalThis.__markers.get("book").state, "superseded");
});

test("H02 older restoration intent cannot supersede a later deletion revision", async t => {
  const { run } = await startSyncTest(t);
  store.save(item("book"));
  await run();
  const backup = JSON.parse(JSON.stringify(store.exportData()));

  const r1 = core.nextDeletionMarker("book", null, "2026-01-01T00:00:00.000Z");
  globalThis.__markers.set("book", r1);
  globalThis.__serverNodes.delete("book");
  markerSnapshot([["book", r1]]);
  store.importData({ nodes: backup.nodes }, { mode: "merge" });
  assert.equal(store.isRestoring("book"), true);
  const restoredLocal = store.get("book");
  store.save({ ...restoredLocal, meta: { ...restoredLocal.meta, rating: 9 } });
  assert.equal(store.get("book").meta.rating, 9);

  const r1s = core.nextRestorationMarker("book", r1, "2026-01-02T00:00:00.000Z");
  const r2 = core.nextDeletionMarker("book", r1s, "2026-01-03T00:00:00.000Z");
  globalThis.__markers.set("book", r2);
  globalThis.__serverNodes.delete("book");

  await run();
  const serverMarker = globalThis.__markers.get("book");
  assert.equal(serverMarker.state, "deleted");
  assert.deepEqual(serverMarker.revisions.map(r => r.action), ["deleted", "restored", "deleted"]);
  assert.equal(globalThis.__serverNodes.has("book"), false);
  assert.equal(store.get("book").meta.rating, 9);
  assert.ok(store.restorationConflict("book"));

  store.importData({ nodes: [store.get("book")] }, { mode: "merge" });
  assert.equal(store.restorationConflict("book"), null);
  assert.equal(store.isRestoring("book"), true);
  await run();
  assert.equal(globalThis.__serverNodes.has("book"), true);
  assert.equal(globalThis.__markers.get("book").state, "superseded");
});

test("H03 active markers apply consistently in either node and marker callback order", async t => {
  await startSyncTest(t);
  const at = "2026-01-01T00:00:00.000Z";
  const doc = baseDoc("book", at);
  notifyChange("added", "book", doc);
  assert.ok(store.get("book"));

  const r1 = core.nextDeletionMarker("book", null, "2026-01-01T01:00:00.000Z");
  markerSnapshot([["book", r1]]);
  assert.equal(store.get("book"), null);

  notifyChange("modified", "book", doc);
  assert.equal(store.get("book"), null);

  const r1s = core.nextRestorationMarker("book", r1, "2026-01-01T02:00:00.000Z");
  markerSnapshot([["book", r1s]]);
  assert.ok(store.get("book"));
});
