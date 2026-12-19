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
        const docs=[...source.entries()].map(([id,data])=>entry(id,data));
        const gate=globalThis.__readGate;
        if(gate && ref && ref.kind === "nodes"){
          globalThis.__readReached?.resolve();
          await gate.promise;
        }
        return { docs };
      };
      export const onSnapshot=(ref,opts,fn,error)=>{
        const snapshot=()=>{
          const source = ref && ref.kind === "deletions" ? globalThis.__markers : globalThis.__serverNodes;
          return { metadata:{ fromCache:false, hasPendingWrites:false },
            docs:[...source.entries()].map(([id,data])=>entry(id,data)), docChanges:()=>[] };
        };
        if(ref && ref.kind === "deletions"){ globalThis.deletionSnapshot=fn; globalThis.deletionError=error; }
        else { globalThis.snapshot=fn; globalThis.nodeError=error; }
        globalThis.__subscriptions?.push(ref && ref.kind === "deletions" ? "deletions" : "nodes");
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
        const ackGate=globalThis.__ackGate;
        if(ackGate){ globalThis.__ackReached?.resolve(); await ackGate.promise; }
        return result;
      };
    ` };
  },
});

const store = await import("../js/store.js");
const sync = await import("../js/sync.js");
const core = await import("../js/sync-core.js");

// Some fixtures use arbitrary IDs such as "z" and "later". Give those
// records a real type so M01 does not correctly quarantine them.
const item = id => ({ id, type: store.TYPES.includes(id) ? id : "thought", title: id, meta: { status: "Done" } });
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

async function resetSyncHarness(t, { owner = "fixture", autoSnapshot = true } = {}) {
  sync.stopSync();
  store.clearAll();
  for (const id of store.pendingDeletes()) store.dropTombstone(id);
  store.applyDeletionMarkers([]);
  disk.clear();
  disk.set(prefix + "seeded", "1");
  if (owner) disk.set(prefix + "sync-owner", owner);
  globalThis.__serverNodes = new Map();
  globalThis.__markers = new Map();
  globalThis.__autoSnapshot = autoSnapshot;
  globalThis.__txGate = null;
  globalThis.__txReached = null;
  globalThis.__ackGate = null;
  globalThis.__ackReached = null;
  globalThis.__readGate = null;
  globalThis.__readReached = null;
  globalThis.__subscriptions = [];
  store.boot();
  let flush = null;
  const timers = [];
  t.mock.method(globalThis, "setTimeout", fn => { flush = fn; timers.push(fn); return timers.length; });
  t.after(() => {
    sync.stopSync();
    globalThis.__txGate?.resolve?.();
    globalThis.__ackGate?.resolve?.();
    globalThis.__readGate?.resolve?.();
  });
  return { timers, run: async () => { if (flush) await flush(); } };
}

async function startSyncTest(t, { autoSnapshot = true } = {}) {
  const harness = await resetSyncHarness(t, { autoSnapshot });
  await sync.startSync({ uid: "fixture" });
  return harness;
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

function delayAck() {
  const gate = Promise.withResolvers();
  globalThis.__ackGate = gate;
  globalThis.__ackReached = Promise.withResolvers();
  return gate;
}

function releaseAck(gate) {
  globalThis.__ackGate = null;
  gate.resolve();
}

const conflictInfo = {
  at: "2026-01-04T00:00:00.000Z",
  intentAt: "2026-01-02T00:00:00.000Z",
  boundRevision: "0:2026-01-01T00:00:00.000Z",
  markerRevision: "2:2026-01-03T00:00:00.000Z",
};

async function interruptedImport(action, stopAfterWrites, { crashOnJournalRemove = false } = {}) {
  const setItem = localStorage.setItem;
  const removeItem = localStorage.removeItem;
  let writes = 0;
  let crashed = false;
  localStorage.setItem = (key, value) => {
    if (crashed) return;
    if (writes >= stopAfterWrites) {
      crashed = true;
      throw new Error("power lost");
    }
    disk.set(key, value);
    writes += 1;
  };
  localStorage.removeItem = (key) => {
    if (crashed) return;
    if (crashOnJournalRemove && key === prefix + "restore-ids") {
      crashed = true;
      throw new Error("power lost");
    }
    disk.delete(key);
  };
  try {
    action();
  } catch (error) {
    if (!crashed && !/rollback incomplete/.test(error.message)) throw error;
  } finally {
    localStorage.setItem = setItem;
    localStorage.removeItem = removeItem;
  }
  return writes;
}

const restoredDoc = (id, title) => ({
  id, type: "book", title, content: "",
  createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
  tags: [], links: [], meta: {},
});

async function seedPriorState() {
  disk.clear();
  disk.set(prefix + "seeded", "1");
  const first = core.nextDeletionMarker("x", null, "2026-01-01T00:00:00.000Z");
  const second = core.nextDeletionMarker("y", null, "2026-01-01T00:00:00.000Z");
  const yRestored = core.nextRestorationMarker("y", second, "2026-01-02T00:00:00.000Z");
  const yDeleted = core.nextDeletionMarker("y", yRestored, "2026-01-03T00:00:00.000Z");
  disk.set(prefix + "nodes", JSON.stringify([restoredDoc("x", "X"), restoredDoc("y", "Y")]));
  disk.set(prefix + "restorations", JSON.stringify({ x: "2026-01-02T00:00:00.000Z" }));
  disk.set(prefix + "restoration-revisions", JSON.stringify({ x: core.activeDeletionRevision(first) }));
  disk.set(prefix + "restoration-conflicts", JSON.stringify({ y: conflictInfo }));
  const s = await reloadStore();
  s.applyDeletionMarkers([first, yDeleted]);
  return { store: s, first, yDeleted };
}

test("H03 stale write acknowledgment cannot override a newer authoritative deletion revision", async t => {
  const { run } = await startSyncTest(t);
  store.save(item("book"));
  await run();
  const backup = JSON.parse(JSON.stringify(store.exportData()));

  const r1 = core.nextDeletionMarker("book", null, "2026-01-01T00:00:00.000Z");
  globalThis.__markers.set("book", r1);
  globalThis.__serverNodes.delete("book");
  markerSnapshot([["book", r1]]);
  notifyChange("removed", "book");
  assert.equal(store.get("book"), null);

  store.importData({ nodes: backup.nodes }, { mode: "merge" });
  assert.equal(store.isRestoring("book"), true);

  const gate = delayAck();
  const pending = run();
  await globalThis.__ackReached.promise;

  const r1s = core.nextRestorationMarker("book", r1, "2026-01-02T00:00:00.000Z");
  const r2 = core.nextDeletionMarker("book", r1s, "2026-01-03T00:00:00.000Z");
  globalThis.__markers.set("book", r2);
  globalThis.__serverNodes.delete("book");
  markerSnapshot([["book", r2]]);
  releaseAck(gate);
  await pending;

  const known = store.knownMarker("book");
  assert.equal(known.state, "deleted");
  assert.deepEqual(known.revisions.map(r => r.action), ["deleted", "restored", "deleted"]);
  assert.equal(store.isRestoring("book"), false);
  assert.ok(store.restorationConflict("book"));
  assert.equal(store.restorationConflict("book").markerRevision, core.activeDeletionRevision(r2));
  assert.ok(store.get("book"));
});

test("H03 stale write acknowledgment cannot clear a newer restoration intent", async t => {
  const { run } = await startSyncTest(t);
  store.save(item("book"));
  await run();
  const backup = JSON.parse(JSON.stringify(store.exportData()));

  const r1 = core.nextDeletionMarker("book", null, "2026-01-01T00:00:00.000Z");
  globalThis.__markers.set("book", r1);
  globalThis.__serverNodes.delete("book");
  markerSnapshot([["book", r1]]);
  notifyChange("removed", "book");
  store.importData({ nodes: backup.nodes }, { mode: "merge" });
  assert.equal(store.isRestoring("book"), true);

  const gate = delayAck();
  const pending = run();
  await globalThis.__ackReached.promise;

  const r1s = core.nextRestorationMarker("book", r1, "2026-01-02T00:00:00.000Z");
  const r2 = core.nextDeletionMarker("book", r1s, "2026-01-03T00:00:00.000Z");
  globalThis.__markers.set("book", r2);
  globalThis.__serverNodes.delete("book");
  markerSnapshot([["book", r2]]);
  assert.ok(store.restorationConflict("book"));

  store.importData({ nodes: [store.get("book")] }, { mode: "merge" });
  assert.equal(store.restorationConflict("book"), null);
  assert.equal(store.isRestoring("book"), true);
  const newerIntent = store.restorationIntentRecord("book");
  const newerRevision = store.restorationRevision("book");

  releaseAck(gate);
  await pending;

  assert.deepEqual(store.restorationIntentRecord("book"), newerIntent);
  assert.equal(store.restorationRevision("book"), newerRevision);
  assert.equal(store.isRestoring("book"), true);
  assert.equal(store.restorationConflict("book"), null);
  assert.ok(store.get("book"));
});

test("H03 stale delete acknowledgment cannot override a newer restoration revision", async t => {
  const { run } = await startSyncTest(t);
  store.save(item("book"));
  await run();

  store.remove("book");
  const gate = delayAck();
  const pending = run();
  await globalThis.__ackReached.promise;

  const r1 = globalThis.__markers.get("book");
  assert.equal(r1.state, "deleted");
  const r1s = core.nextRestorationMarker("book", r1, "2026-01-02T00:00:00.000Z");
  globalThis.__markers.set("book", r1s);
  markerSnapshot([["book", r1s]]);
  releaseAck(gate);
  await pending;

  const known = store.knownMarker("book");
  assert.equal(known.state, "superseded");
  assert.deepEqual(known.revisions.map(r => r.action), ["deleted", "restored"]);
  assert.equal(store.isPendingDelete("book"), false);
});

test("H02 unrelated merge import preserves an older conflict and grants no restoration", async t => {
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

  const r1s = core.nextRestorationMarker("book", r1, "2026-01-02T00:00:00.000Z");
  const r2 = core.nextDeletionMarker("book", r1s, "2026-01-03T00:00:00.000Z");
  globalThis.__markers.set("book", r2);
  globalThis.__serverNodes.delete("book");
  markerSnapshot([["book", r2]]);
  const conflict = store.restorationConflict("book");
  assert.ok(conflict);
  assert.equal(store.isRestoring("book"), false);

  store.importData({ nodes: [item("other")] }, { mode: "merge" });
  assert.ok(store.get("other"));
  assert.ok(store.get("book"));
  assert.deepEqual(store.restorationConflict("book"), conflict);
  assert.equal(store.isRestoring("book"), false);
  assert.equal(store.restorationIntent("book"), null);
  assert.equal(store.restorationRevision("book"), null);
});

test("H03 session start resets reconciled markers from a previous session", async t => {
  const { run } = await startSyncTest(t);
  store.save(item("book"));
  await run();
  store.remove("book");
  await run();
  assert.ok(store.knownMarker("book"));

  sync.stopSync();
  globalThis.__serverNodes = new Map();
  globalThis.__markers = new Map();
  await sync.startSync({ uid: "fixture" });

  assert.equal(store.knownMarker("book"), null);
  assert.equal(store.isPendingDelete("book"), false);
});

test("C02 interrupted replacement preserves prior restoration intent, bound revision and conflict state", async t => {
  const { store: s, first } = await seedPriorState();
  await interruptedImport(
    () => s.importData({ nodes: [item("z")] }, { mode: "replace" }),
    2,
  );
  const fresh = await reloadStore();
  assert.equal(disk.has(prefix + "restore-ids"), false);
  assert.ok(fresh.get("x"));
  assert.equal(fresh.isPendingDelete("x"), false);
  assert.equal(fresh.restorationIntent("x"), "2026-01-02T00:00:00.000Z");
  assert.equal(fresh.restorationRevision("x"), core.activeDeletionRevision(first));
  assert.deepEqual(fresh.restorationConflict("y"), conflictInfo);
  assert.equal(fresh.isPendingDelete("y"), false);
});

test("C02 interruption at every persistence boundary converges on load", async t => {
  for (let boundary = 0; boundary <= 8; boundary += 1) {
    await t.test("boundary " + boundary, async () => {
      const { store: s, first } = await seedPriorState();
      const initialNodes = JSON.parse(disk.get(prefix + "nodes"));
      s.applyDeletionMarkers([first]);
      await interruptedImport(
        () => s.importData({ nodes: [item("z")] }, { mode: "replace" }),
        boundary,
        { crashOnJournalRemove: boundary === 8 },
      );
      const fresh = await reloadStore();
      assert.equal(disk.has(prefix + "restore-ids"), false);
      if (boundary < 8) {
        assert.deepEqual(
          fresh.exportData().nodes.map(node => node.id).sort(),
          initialNodes.map(node => node.id).sort(),
        );
        assert.ok(fresh.get("x"));
        assert.equal(fresh.isPendingDelete("x"), false);
        assert.equal(fresh.restorationIntent("x"), "2026-01-02T00:00:00.000Z");
        assert.equal(fresh.restorationRevision("x"), core.activeDeletionRevision(first));
        assert.deepEqual(fresh.restorationConflict("y"), conflictInfo);
        assert.equal(fresh.isPendingDelete("y"), false);
      } else {
        assert.deepEqual(fresh.exportData().nodes.map(node => node.id), ["z"]);
        assert.equal(fresh.get("x"), null);
        assert.equal(fresh.get("y"), null);
        assert.equal(fresh.isPendingDelete("x"), true);
        assert.equal(fresh.isPendingDelete("y"), true);
        assert.equal(fresh.isRestoring("x"), false);
        assert.equal(fresh.restorationRevision("x"), null);
        assert.equal(fresh.restorationConflict("y"), null);
      }
    });
  }
});

test("C02 repeated recovery after a failed recovery write is idempotent", async t => {
  const { store: s, first } = await seedPriorState();
  await interruptedImport(
    () => s.importData({ nodes: [item("z")] }, { mode: "replace" }),
    7,
  );
  assert.ok(disk.has(prefix + "restore-ids"));

  const setItem = localStorage.setItem;
  let failed = false;
  localStorage.setItem = (key, value) => {
    if (!failed && key === prefix + "restoration-conflicts") {
      failed = true;
      throw new Error("quota");
    }
    disk.set(key, value);
  };
  try {
    await reloadStore();
  } finally {
    localStorage.setItem = setItem;
  }
  assert.ok(disk.has(prefix + "restore-ids"));
  assert.equal(JSON.parse(disk.get(prefix + "restoration-conflicts") || "{}").y, undefined);

  const firstRecovery = await reloadStore();
  assert.equal(disk.has(prefix + "restore-ids"), false);
  const recovered = await reloadStore();
  assert.equal(disk.has(prefix + "restore-ids"), false);
  for (const fresh of [firstRecovery, recovered]) {
    assert.ok(fresh.get("x"));
    assert.equal(fresh.restorationIntent("x"), "2026-01-02T00:00:00.000Z");
    assert.equal(fresh.restorationRevision("x"), core.activeDeletionRevision(first));
    assert.deepEqual(fresh.restorationConflict("y"), conflictInfo);
    assert.equal(fresh.isPendingDelete("x"), false);
    assert.equal(fresh.isPendingDelete("y"), false);
  }
  assert.deepEqual(firstRecovery.restorationConflict("y"), recovered.restorationConflict("y"));
});

function reorderMarker(marker) {
  return {
    deletedAt: marker.deletedAt,
    revisions: marker.revisions.map((revision) => ({ at: revision.at, action: revision.action })),
    state: marker.state,
    supersededAt: marker.supersededAt,
    updatedAt: marker.updatedAt,
    id: marker.id,
  };
}

test("R01 equivalent authoritative marker with reordered properties blocks delayed live resurrection", async t => {
  const { run } = await startSyncTest(t);
  store.save(item("book"));
  await run();
  store.remove("book");
  await run();
  const local = store.knownMarker("book");
  assert.equal(local.state, "deleted");

  const reordered = reorderMarker(local);
  assert.notEqual(JSON.stringify(reordered), JSON.stringify(local));
  markerSnapshot([["book", reordered]]);

  notifyChange("added", "book", baseDoc("book", "2026-01-01T00:00:00.000Z"));

  assert.equal(store.get("book"), null);
  assert.equal(store.knownMarker("book").state, "deleted");
  assert.equal(store.isPendingDelete("book"), false);
});

test("R01 compareMarkers is semantic, order-independent and distinguishes real revisions", () => {
  const t0 = "2026-01-01T00:00:00.000Z";
  const t1 = "2026-01-02T00:00:00.000Z";
  const t2 = "2026-01-03T00:00:00.000Z";
  const first = core.nextDeletionMarker("book", null, t0);
  const restored = core.nextRestorationMarker("book", first, t1);
  const second = core.nextDeletionMarker("book", restored, t2);

  for (const marker of [first, restored, second]) {
    assert.equal(core.compareMarkers(marker, reorderMarker(marker)), 0);
    assert.equal(core.compareMarkers(reorderMarker(marker), marker), 0);
  }
  assert.equal(core.compareMarkers(first, second), -1);
  assert.equal(core.compareMarkers(second, first), 1);
  assert.ok(core.compareMarkers(second, restored) > 0);

  const earlierA = core.nextDeletionMarker("book",
    core.nextRestorationMarker("book", core.nextDeletionMarker("book", null, t0), t1), t2);
  const earlierB = core.nextDeletionMarker("book",
    core.nextRestorationMarker("book", core.nextDeletionMarker("book", null, "2025-12-31T00:00:00.000Z"), t1), t2);
  assert.notEqual(core.compareMarkers(earlierA, earlierB), 0);
  assert.equal(core.compareMarkers(earlierA, earlierB), -core.compareMarkers(earlierB, earlierA));
  assert.equal(core.compareMarkers(earlierA, reorderMarker(earlierA)), 0);

  const typed = { ...first, revisions: [{ action: "deleted", at: t0, note: 1 }] };
  const typedString = { ...first, revisions: [{ action: "deleted", at: t0, note: "1" }] };
  assert.notEqual(core.compareMarkers(first, typed), 0);
  assert.notEqual(core.compareMarkers(typed, typedString), 0);
});

test("R02 obsolete firstMerge cannot clear a newer session's marker or resurrect a deleted record", async t => {
  await resetSyncHarness(t, { owner: null, autoSnapshot: false });
  const live = baseDoc("book", "2026-01-01T00:00:00.000Z");
  globalThis.__serverNodes.set("book", live);
  const readGate = Promise.withResolvers();
  globalThis.__readGate = readGate;
  globalThis.__readReached = Promise.withResolvers();

  const oldStart = sync.startSync({ uid: "fixture" });
  await globalThis.__readReached.promise;
  sync.stopSync();

  const marker = core.nextDeletionMarker("book", null, "2026-01-02T00:00:00.000Z");
  globalThis.__markers.set("book", marker);
  globalThis.__serverNodes.delete("book");
  globalThis.__readGate = null;
  globalThis.__readReached = null;
  await sync.startSync({ uid: "fixture" });
  const newSnapshot = globalThis.snapshot;
  const newDeletion = globalThis.deletionSnapshot;
  newSnapshot({ metadata: { fromCache: false, hasPendingWrites: false }, docs: [], docChanges: () => [] });
  newDeletion({ metadata: { fromCache: false }, docs: [entry("book", marker)], docChanges: () => [] });
  const subscriptions = globalThis.__subscriptions.length;
  assert.equal(store.knownMarker("book").state, "deleted");
  assert.equal(store.get("book"), null);
  const status = sync.syncStatus();

  readGate.resolve();
  await oldStart;
  await sleep(0);

  assert.equal(store.knownMarker("book").state, "deleted");
  assert.equal(store.get("book"), null);
  assert.equal(globalThis.snapshot, newSnapshot);
  assert.equal(globalThis.deletionSnapshot, newDeletion);
  assert.equal(globalThis.__subscriptions.length, subscriptions);
  assert.equal(sync.syncStatus(), status);
  assert.notEqual(sync.syncStatus(), "idle");
});

test("R02 obsolete session callbacks cannot mutate markers or publish status", async t => {
  const { run } = await startSyncTest(t);
  store.save(item("book"));
  await run();
  store.remove("book");
  await run();
  markerSnapshot([["book", store.knownMarker("book")]]);
  assert.equal(store.knownMarker("book").state, "deleted");

  const oldSnapshot = globalThis.snapshot;
  const oldDeletion = globalThis.deletionSnapshot;
  const oldError = globalThis.nodeError;
  sync.stopSync();

  const marker = globalThis.__markers.get("book");
  globalThis.__serverNodes = new Map();
  globalThis.__markers = new Map([["book", marker]]);
  await sync.startSync({ uid: "fixture" });
  const status = sync.syncStatus();
  assert.equal(store.knownMarker("book").state, "deleted");

  oldDeletion({ metadata: { fromCache: false }, docs: [], docChanges: () => [] });
  oldSnapshot({
    metadata: { fromCache: false, hasPendingWrites: false },
    docs: [entry("book", baseDoc("book", "2026-01-01T00:00:00.000Z"))],
    docChanges: () => [{ type: "added", doc: entry("book", baseDoc("book", "2026-01-01T00:00:00.000Z")) }],
  });
  if (oldError) oldError({ code: "permission-denied", message: "obsolete" });
  await sleep(0);

  assert.equal(store.knownMarker("book").state, "deleted");
  assert.equal(store.get("book"), null);
  assert.equal(sync.syncStatus(), status);
});

test("R02 obsolete transaction cannot commit stale deletion over a newer session", async t => {
  const { run } = await startSyncTest(t);
  store.save(item("book"));
  await run();
  store.remove("book");
  const txGate = Promise.withResolvers();
  globalThis.__txGate = txGate;
  globalThis.__txReached = Promise.withResolvers();
  const pending = run();
  await globalThis.__txReached.promise;

  sync.stopSync();
  const r1 = core.nextDeletionMarker("book", null, "2026-01-02T00:00:00.000Z");
  const r1s = core.nextRestorationMarker("book", r1, "2026-01-03T00:00:00.000Z");
  globalThis.__markers.set("book", r1s);
  globalThis.__serverNodes.set("book", baseDoc("book", "2026-01-03T00:00:00.000Z"));
  globalThis.__txGate = null;
  globalThis.__txReached = null;
  await sync.startSync({ uid: "fixture" });
  assert.equal(store.knownMarker("book").state, "superseded");

  txGate.resolve();
  await pending;
  await sleep(0);

  assert.equal(globalThis.__markers.get("book").state, "superseded");
  assert.ok(globalThis.__serverNodes.get("book"));
  assert.equal(store.knownMarker("book").state, "superseded");
});

test("R02 obsolete scheduled work cannot flush a newer session", async t => {
  const { run, timers } = await startSyncTest(t);
  const oldTimer = timers[0];
  sync.stopSync();
  globalThis.__serverNodes = new Map();
  globalThis.__markers = new Map();
  await sync.startSync({ uid: "fixture" });
  store.save(item("later"));

  oldTimer();
  await sleep(0);
  assert.equal(globalThis.__serverNodes.has("later"), false);

  await run();
  assert.ok(globalThis.__serverNodes.get("later"));
});

test("R02 legitimate pending local changes survive synchronization restart", async t => {
  const { run } = await startSyncTest(t);
  store.save(item("book"));
  await run();
  store.remove("book");
  sync.stopSync();
  await sync.startSync({ uid: "fixture" });
  assert.equal(store.isPendingDelete("book"), true);
  assert.equal(store.get("book"), null);
  await run();
  assert.equal(globalThis.__serverNodes.has("book"), false);
  assert.equal(store.isPendingDelete("book"), false);
});


test("R03 restart after an unacknowledged deletion does not replay it over a later restoration", async t => {
  const { run } = await startSyncTest(t);
  store.save(item("book"));
  await run();
  assert.ok(globalThis.__serverNodes.get("book"));

  const gate = Promise.withResolvers();
  globalThis.__ackGate = gate;
  globalThis.__ackReached = Promise.withResolvers();
  store.remove("book");
  const pending = run();
  await globalThis.__ackReached.promise;
  const first = globalThis.__markers.get("book");
  assert.equal(first.state, "deleted");

  const restoredAt = new Date(Date.parse(first.deletedAt) + 10).toISOString();
  const restored = core.nextRestorationMarker("book", first, restoredAt);
  const live = core.stampFields(null, {
    ...item("book"), createdAt: restoredAt, updatedAt: restoredAt,
  }, restoredAt);
  globalThis.__markers.set("book", restored);
  globalThis.__serverNodes.set("book", live);

  sync.stopSync();
  globalThis.__ackGate = null;
  globalThis.__ackReached = null;
  gate.resolve();
  await pending;

  await sync.startSync({ uid: "fixture" });
  await run();

  const final = globalThis.__markers.get("book");
  assert.equal(final.state, "superseded");
  assert.deepEqual(final.revisions.map(entry => entry.action), ["deleted", "restored"]);
  assert.ok(globalThis.__serverNodes.get("book"), "replayed deletion removed the restored server record");
  assert.equal(store.isPendingDelete("book"), false);
  assert.ok(store.get("book"), "restored record did not return locally");
  assert.equal(store.deletionOperation("book"), null);
});

test("R03 lost acknowledgement after restart settles an already applied deletion without a duplicate revision", async t => {
  const { run } = await startSyncTest(t);
  store.save(item("book"));
  await run();

  const gate = Promise.withResolvers();
  globalThis.__ackGate = gate;
  globalThis.__ackReached = Promise.withResolvers();
  store.remove("book");
  const pending = run();
  await globalThis.__ackReached.promise;
  const first = globalThis.__markers.get("book");
  const op = store.deletionOperation("book");
  assert.ok(op?.opId);
  assert.equal(first.revisions.length, 1);
  assert.equal(first.revisions[0].opId, op.opId);

  sync.stopSync();
  globalThis.__ackGate = null;
  globalThis.__ackReached = null;
  gate.resolve();
  await pending;

  await sync.startSync({ uid: "fixture" });
  await run();

  const final = globalThis.__markers.get("book");
  assert.equal(final.state, "deleted");
  assert.equal(final.revisions.length, 1);
  assert.equal(globalThis.__serverNodes.has("book"), false);
  assert.equal(store.isPendingDelete("book"), false);
  assert.equal(store.deletionOperation("book"), null);
});

test("R03 legacy pending deletion meeting a restored history is held ambiguous, not replayed or dropped", async t => {
  const harness = await resetSyncHarness(t);
  const r1 = core.nextDeletionMarker("book", null, "2026-01-01T00:00:00.000Z");
  const restored = core.nextRestorationMarker("book", r1, "2026-01-02T00:00:00.000Z");
  const live = core.stampFields(null, {
    ...item("book"), createdAt: "2026-01-02T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z",
  }, "2026-01-02T00:00:00.000Z");
  globalThis.__markers.set("book", restored);
  globalThis.__serverNodes.set("book", live);
  disk.set(prefix + "deleted", JSON.stringify(["book"]));
  store.boot();

  await sync.startSync({ uid: "fixture" });
  await harness.run();

  const final = globalThis.__markers.get("book");
  assert.equal(final.state, "superseded");
  assert.deepEqual(final.revisions.map(entry => entry.action), ["deleted", "restored"]);
  assert.ok(globalThis.__serverNodes.get("book"), "legacy deletion replay deleted the restored server record");
  assert.equal(store.isPendingDelete("book"), true);
  const op = store.deletionOperation("book");
  assert.equal(op?.status, "ambiguous");
  assert.equal(op?.legacy, true);
  assert.equal(sync.syncStatus(), "error");
  assert.equal(store.flushableDeletes().includes("book"), false);
});

test("R03 stale deletion acknowledgement cannot clear a newer deletion intent", async t => {
  const { run } = await startSyncTest(t);
  store.save(item("book"));
  await run();

  const gate = Promise.withResolvers();
  globalThis.__ackGate = gate;
  globalThis.__ackReached = Promise.withResolvers();
  store.remove("book");
  const pending = run();
  await globalThis.__ackReached.promise;

  const restoredAt = new Date().toISOString();
  const restored = core.nextRestorationMarker("book", globalThis.__markers.get("book"), restoredAt);
  const live = core.stampFields(null, {
    ...item("book"), createdAt: restoredAt, updatedAt: restoredAt,
  }, restoredAt);
  globalThis.__markers.set("book", restored);
  globalThis.__serverNodes.set("book", live);
  markerSnapshot([["book", restored]]);
  store.dropTombstone("book");
  notifyChange("modified", "book", live);
  assert.ok(store.get("book"));

  store.remove("book");
  const newerOp = store.deletionOperation("book");
  assert.ok(newerOp?.opId);

  globalThis.__ackGate = null;
  globalThis.__ackReached = null;
  gate.resolve();
  await pending;

  assert.equal(store.isPendingDelete("book"), true);
  assert.equal(store.deletionOperation("book")?.opId, newerOp.opId);

  await run();
  const final = globalThis.__markers.get("book");
  assert.equal(final.state, "deleted");
  assert.deepEqual(final.revisions.map(entry => entry.action), ["deleted", "restored", "deleted"]);
  assert.equal(final.revisions[2].opId, newerOp.opId);
  assert.equal(globalThis.__serverNodes.has("book"), false);
  assert.equal(store.isPendingDelete("book"), false);
});

test("R03 deletion metadata persistence failure blocks server dispatch", async t => {
  const { run } = await startSyncTest(t);
  store.save(item("book"));
  await run();
  const original = localStorage.setItem;
  const mock = t.mock.method(localStorage, "setItem", (key, value) => {
    if (key === prefix + "deletion-ops") throw new Error("quota");
    return original(key, value);
  });

  store.remove("book");
  await run();

  assert.ok(globalThis.__serverNodes.get("book"), "server was mutated before deletion metadata became durable");
  assert.equal(globalThis.__markers.has("book"), false);
  assert.equal(store.isPendingDelete("book"), true);
  assert.equal(sync.syncStatus(), "error");

  mock.mock.restore();
  await run();
  assert.equal(globalThis.__serverNodes.has("book"), false);
  assert.equal(globalThis.__markers.get("book").state, "deleted");
  assert.equal(store.isPendingDelete("book"), false);
});

test("R03 backup restoration clears deletion metadata and recovery preserves it before the node write", async t => {
  disk.clear();
  disk.set(prefix + "seeded", "1");
  const s = await reloadStore();
  s.save(item("book"));
  s.remove("book");
  const before = s.deletionOperation("book");
  assert.ok(before?.opId);
  assert.equal(JSON.parse(disk.get(prefix + "deletion-ops") || "{}").book?.opId, before.opId);

  const setItem = localStorage.setItem;
  const removeItem = localStorage.removeItem;
  const current = s;
  const diskView = disk;
  let crashed = false;
  localStorage.setItem = (key, value) => {
    if (key === prefix + "nodes") {
      crashed = true;
      throw new Error("power lost");
    }
    diskView.set(key, value);
  };
  localStorage.removeItem = (key) => {
    if (crashed) return;
    diskView.delete(key);
  };
  try {
    current.importData([item("book")]);
  } catch (error) {
    assert.match(error.message, /Backup import cancelled/);
  } finally {
    localStorage.setItem = setItem;
    localStorage.removeItem = removeItem;
  }

  const recovered = await reloadStore();
  assert.equal(recovered.isPendingDelete("book"), true);
  assert.equal(recovered.deletionOperation("book")?.opId, before.opId);
  const second = await reloadStore();
  assert.equal(second.isPendingDelete("book"), true);
  assert.equal(second.deletionOperation("book")?.opId, before.opId);

  second.importData([item("book")]);
  assert.equal(second.isPendingDelete("book"), false);
  assert.equal(second.deletionOperation("book"), null);
  assert.ok(second.get("book"));
  second.remove("book");
  const after = second.deletionOperation("book");
  assert.ok(after?.opId);
  assert.notEqual(after.opId, before.opId);
});

test("R03 a genuinely new deletion after a restoration is still applied", async t => {
  const { run } = await startSyncTest(t);
  store.save(item("book"));
  await run();
  store.remove("book");
  await run();
  assert.equal(store.isPendingDelete("book"), false);

  const restoredAt = new Date().toISOString();
  const restored = core.nextRestorationMarker("book", globalThis.__markers.get("book"), restoredAt);
  const live = core.stampFields(null, {
    ...item("book"), createdAt: restoredAt, updatedAt: restoredAt,
  }, restoredAt);
  globalThis.__markers.set("book", restored);
  globalThis.__serverNodes.set("book", live);
  markerSnapshot([["book", restored]]);
  notifyChange("modified", "book", live);
  assert.ok(store.get("book"));

  store.remove("book");
  await run();

  const final = globalThis.__markers.get("book");
  assert.equal(final.state, "deleted");
  assert.deepEqual(final.revisions.map(entry => entry.action), ["deleted", "restored", "deleted"]);
  assert.ok(final.revisions[2].opId);
  assert.equal(globalThis.__serverNodes.has("book"), false);
  assert.equal(store.isPendingDelete("book"), false);
});


test("R03 full reload retains persisted pending deletion metadata and applies an uncommitted deletion once", async t => {
  const { run } = await startSyncTest(t);
  store.save(item("book"));
  await run();
  store.remove("book");
  const op = store.deletionOperation("book");
  assert.ok(op?.opId);
  assert.equal(JSON.parse(disk.get(prefix + "deletion-ops") || "{}").book?.opId, op.opId);

  sync.stopSync();
  store.boot();
  assert.equal(store.isPendingDelete("book"), true);
  assert.equal(store.deletionOperation("book")?.opId, op.opId);

  await sync.startSync({ uid: "fixture" });
  await run();

  const marker = globalThis.__markers.get("book");
  assert.equal(marker.state, "deleted");
  assert.equal(marker.revisions.length, 1);
  assert.equal(marker.revisions[0].opId, op.opId);
  assert.equal(globalThis.__serverNodes.has("book"), false);
  assert.equal(store.isPendingDelete("book"), false);
  assert.equal(store.deletionOperation("book"), null);
});

test("R03 deletion operation decisions are deterministic across retries and concurrent restoration", () => {
  const t1 = "2026-01-01T00:00:00.000Z";
  const t2 = "2026-01-02T00:00:00.000Z";
  const fresh = { opId: "op-fresh", at: t1, legacy: false, status: "pending", context: core.deletionContext(null) };
  assert.equal(core.deletionOperationDecision(null, fresh).action, "apply");

  const applied = core.nextDeletionMarker("x", null, t1, "op-fresh");
  assert.equal(core.deletionOperationDecision(applied, fresh).outcome, "applied-active");
  assert.equal(core.deletionOperationDecision(applied, fresh).outcome, "applied-active");

  const reordered = {
    state: applied.state,
    revisions: applied.revisions.map(revision => ({ opId: revision.opId, at: revision.at, action: revision.action })),
    updatedAt: applied.updatedAt,
    supersededAt: applied.supersededAt,
    deletedAt: applied.deletedAt,
    id: applied.id,
  };
  assert.equal(core.deletionOperationDecision(reordered, fresh).outcome, "applied-active");

  const restored = core.nextRestorationMarker("x", applied, t2);
  assert.equal(core.deletionOperationDecision(restored, fresh).outcome, "applied-superseded");
  assert.equal(core.deletionOperationDecision(restored, fresh).outcome, "applied-superseded");

  const foreign = core.nextDeletionMarker("x", null, t1, "other-device");
  const restoredAfterForeign = core.nextRestorationMarker("x", foreign, t2);
  assert.equal(core.deletionOperationDecision(restoredAfterForeign, fresh).action, "ambiguous");

  const legacy = { opId: "legacy-op", at: t1, legacy: true, status: "pending", context: core.deletionContext(null) };
  assert.equal(core.deletionOperationDecision(restoredAfterForeign, legacy).action, "ambiguous");
  assert.equal(core.deletionOperationDecision(restoredAfterForeign, legacy).outcome, "ambiguous-legacy");

  const freshAfterRestore = {
    opId: "op-new", at: t2, legacy: false, status: "pending", context: core.deletionContext(restored),
  };
  assert.equal(core.deletionOperationDecision(restored, freshAfterRestore).outcome, "new-after-restoration");
  assert.equal(core.deletionOperationDecision(applied, freshAfterRestore).outcome, "applied-active");
});

test("R03 backup import rolls back when deletion metadata persistence fails", async t => {
  disk.clear();
  disk.set(prefix + "seeded", "1");
  const s = await reloadStore();
  s.save(item("book"));
  s.remove("book");
  const before = s.deletionOperation("book");
  assert.ok(before?.opId);
  const original = localStorage.setItem;
  t.mock.method(localStorage, "setItem", (key, value) => {
    if (key === prefix + "deletion-ops") throw new Error("quota");
    return original(key, value);
  });

  assert.throws(() => s.importData([item("book")]), /Backup import cancelled/);
  assert.equal(s.isPendingDelete("book"), true);
  assert.equal(s.deletionOperation("book")?.opId, before.opId);
  assert.equal(s.get("book"), null);

  const fresh = await reloadStore();
  assert.equal(fresh.isPendingDelete("book"), true);
  assert.equal(fresh.deletionOperation("book")?.opId, before.opId);
  assert.equal(fresh.get("book"), null);
});

test("R03 replacement import stages new deletion metadata and fails cleanly when it cannot persist", async t => {
  disk.clear();
  disk.set(prefix + "seeded", "1");
  const s = await reloadStore();
  s.save(item("book"));
  s.save(item("movie"));
  const original = localStorage.setItem;
  const mock = t.mock.method(localStorage, "setItem", (key, value) => {
    if (key === prefix + "deletion-ops") throw new Error("quota");
    return original(key, value);
  });
  assert.throws(() => s.importData({ nodes: [item("book")] }, { mode: "replace" }), /Backup import cancelled/);
  mock.mock.restore();
  const recovered = await reloadStore();
  assert.deepEqual(recovered.exportData().nodes.map(node => node.id).sort(), ["book", "movie"]);
  assert.equal(recovered.isPendingDelete("movie"), false);
  assert.equal(recovered.deletionOperation("movie"), null);

  recovered.importData({ nodes: [item("book")] }, { mode: "replace" });
  const op = recovered.deletionOperation("movie");
  assert.ok(op?.opId);
  assert.equal(op.lifecycle, "create");
  assert.equal(JSON.parse(disk.get(prefix + "deleted") || "[]").includes("movie"), true);
  assert.equal(JSON.parse(disk.get(prefix + "deletion-ops") || "{}").movie?.opId, op.opId);
  const again = await reloadStore();
  assert.equal(again.deletionOperation("movie")?.opId, op.opId);
});

test("R03 partial deletion persistence preserves the intention and blocks unsafe dispatch", async t => {
  const { run } = await startSyncTest(t);
  store.save(item("book"));
  await run();
  assert.ok(globalThis.__serverNodes.get("book"));
  let rejectQueue = true;
  const original = localStorage.setItem;
  const mock = t.mock.method(localStorage, "setItem", (key, value) => {
    if (rejectQueue && key === prefix + "deleted") throw new Error("quota");
    return original(key, value);
  });
  store.remove("book");
  const op = store.deletionOperation("book");
  assert.ok(op?.opId);
  await run();
  assert.ok(globalThis.__serverNodes.get("book"), "deletion dispatched without a durable queue");
  assert.equal(globalThis.__markers.has("book"), false);
  assert.equal(sync.syncStatus(), "error");
  rejectQueue = false;
  mock.mock.restore();

  sync.stopSync();
  store.boot();
  assert.equal(store.isPendingDelete("book"), true);
  assert.equal(store.deletionOperation("book")?.opId, op.opId);
  assert.equal(store.get("book"), null);
  store.boot();
  assert.equal(store.isPendingDelete("book"), true);
  assert.equal(store.deletionOperation("book")?.opId, op.opId);

  await sync.startSync({ uid: "fixture" });
  await run();
  assert.equal(globalThis.__serverNodes.has("book"), false);
  const marker = globalThis.__markers.get("book");
  assert.equal(marker.state, "deleted");
  assert.equal(marker.revisions.length, 1);
  assert.equal(marker.revisions[0].opId, op.opId);
  assert.equal(store.isPendingDelete("book"), false);
  assert.equal(store.deletionOperation("book"), null);
});

test("R03 replacement import preserves existing deletion identity and stages new metadata at every boundary", async t => {
  const setup = async () => {
    disk.clear();
    disk.set(prefix + "seeded", "1");
    const s = await reloadStore();
    s.save(item("book"));
    s.save(item("movie"));
    s.remove("movie");
    return s;
  };
  const probe = await setup();
  const totalWrites = await interruptedImport(
    () => probe.importData({ nodes: [item("z")] }, { mode: "replace" }),
    Infinity,
  );
  assert.ok(totalWrites >= 4);
  for (let boundary = 0; boundary < totalWrites; boundary += 1) {
    await t.test("interrupted at write " + boundary, async () => {
      const s = await setup();
      const before = s.deletionOperation("movie");
      await interruptedImport(
        () => s.importData({ nodes: [item("z")] }, { mode: "replace" }),
        boundary,
      );
      const fresh = await reloadStore();
      assert.equal(fresh.isPendingDelete("movie"), true);
      assert.equal(fresh.deletionOperation("movie")?.opId, before.opId);
      assert.deepEqual(fresh.deletionOperation("movie")?.context, before.context);
      assert.equal(fresh.isPendingDelete("book"), false);
      assert.equal(fresh.deletionOperation("book"), null);
      assert.deepEqual(fresh.exportData().nodes.map(node => node.id), ["book"]);
    });
  }
  await t.test("committed boundary", async () => {
    const s = await setup();
    const before = s.deletionOperation("movie");
    await interruptedImport(
      () => s.importData({ nodes: [item("z")] }, { mode: "replace" }),
      totalWrites,
      { crashOnJournalRemove: true },
    );
    const fresh = await reloadStore();
    assert.equal(disk.has(prefix + "restore-ids"), false);
    assert.deepEqual(fresh.exportData().nodes.map(node => node.id), ["z"]);
    assert.equal(fresh.isPendingDelete("book"), true);
    assert.equal(fresh.isPendingDelete("movie"), true);
    assert.equal(fresh.deletionOperation("movie")?.opId, before.opId);
    assert.deepEqual(fresh.deletionOperation("movie")?.context, before.context);
    const bookOp = fresh.deletionOperation("book");
    assert.ok(bookOp?.opId);
    assert.equal(bookOp.lifecycle, "create");
    assert.equal(JSON.parse(disk.get(prefix + "deletion-ops")).book?.opId, bookOp.opId);
    const again = await reloadStore();
    assert.equal(again.deletionOperation("book")?.opId, bookOp.opId);
    assert.equal(again.deletionOperation("movie")?.opId, before.opId);
  });
});

test("R03 replacement deletion staged by import is dispatched once with its persisted identity", async t => {
  const harness = await resetSyncHarness(t);
  const at = "2026-01-01T00:00:00.000Z";
  const doc = baseDoc("book", at);
  globalThis.__serverNodes.set("book", doc);
  disk.set(prefix + "nodes", JSON.stringify([doc]));
  const s = await reloadStore();
  s.importData({ nodes: [item("z")] }, { mode: "replace" });
  const op = s.deletionOperation("book");
  assert.ok(op?.opId);
  assert.equal(op.lifecycle, "create");
  assert.deepEqual(JSON.parse(disk.get(prefix + "nodes")).map(node => node.id), ["z"]);
  assert.equal(JSON.parse(disk.get(prefix + "deleted"))[0], "book");

  store.boot();
  await sync.startSync({ uid: "fixture" });
  await harness.run();
  assert.equal(globalThis.__serverNodes.has("book"), false);
  const marker = globalThis.__markers.get("book");
  assert.equal(marker.state, "deleted");
  assert.equal(marker.revisions.length, 1);
  assert.equal(marker.revisions[0].opId, op.opId);
  assert.equal(store.isPendingDelete("book"), false);
  assert.equal(store.deletionOperation("book"), null);
});

test("R03 orphan deletion metadata without lifecycle proof is held unresolved and never dispatched", async t => {
  const harness = await resetSyncHarness(t);
  const at = "2026-01-01T00:00:00.000Z";
  const doc = baseDoc("book", at);
  disk.set(prefix + "nodes", JSON.stringify([doc]));
  disk.delete(prefix + "deleted");
  disk.set(prefix + "deletion-ops", JSON.stringify({
    book: { opId: "legacy-orphan", at, legacy: true, status: "pending", context: null },
  }));
  const fresh = await reloadStore();
  assert.ok(fresh.get("book"));
  assert.equal(fresh.isPendingDelete("book"), false);
  assert.equal(fresh.deletionOperation("book")?.opId, "legacy-orphan");
  assert.equal(fresh.deletionOperation("book")?.status, "ambiguous");
  assert.deepEqual(fresh.flushableDeletes(), []);
  assert.deepEqual(fresh.ambiguousDeletes(), ["book"]);
  assert.equal(JSON.parse(disk.get(prefix + "deletion-ops")).book?.status, "ambiguous");
  assert.equal((JSON.parse(disk.get(prefix + "deleted") || "[]")).includes("book"), false);
  const again = await reloadStore();
  assert.equal(again.get("book")?.id, "book");
  assert.equal(again.isPendingDelete("book"), false);
  assert.equal(again.deletionOperation("book")?.status, "ambiguous");

  globalThis.__serverNodes.set("book", doc);
  store.boot();
  await sync.startSync({ uid: "fixture" });
  await harness.run();
  assert.ok(globalThis.__serverNodes.get("book"), "unresolved metadata authorized a deletion");
  assert.equal(globalThis.__markers.has("book"), false);
  assert.equal(sync.syncStatus(), "error");
  assert.ok(store.get("book"));
});

test("R03 deletion retirement recovers at every persistence boundary without rebuilding the queue", async t => {
  const setup = async () => {
    disk.clear();
    disk.set(prefix + "seeded", "1");
    const s = await reloadStore();
    s.save(item("book"));
    s.remove("book");
    return { s, op: s.deletionOperation("book") };
  };
  const probe = await setup();
  let probeSteps = 0;
  {
    const setItem = localStorage.setItem;
    const removeItem = localStorage.removeItem;
    localStorage.setItem = (key, value) => { probeSteps += 1; setItem(key, value); };
    localStorage.removeItem = (key) => { probeSteps += 1; removeItem(key); };
    try {
      assert.equal(probe.s.dropTombstone("book", probe.op.opId), true);
    } finally {
      localStorage.setItem = setItem;
      localStorage.removeItem = removeItem;
    }
  }
  assert.equal(probeSteps, 3);
  for (let boundary = 0; boundary < probeSteps; boundary += 1) {
    await t.test("interrupted at mutation " + boundary, async () => {
      const { s, op } = await setup();
      const originalSet = localStorage.setItem;
      const originalRemove = localStorage.removeItem;
      let step = 0;
      let refused = false;
      const guard = (fn) => {
        if (step >= boundary) {
          refused = true;
          throw new Error("power lost");
        }
        step += 1;
        return fn();
      };
      localStorage.setItem = (key, value) => guard(() => originalSet(key, value));
      localStorage.removeItem = (key) => guard(() => originalRemove(key));
      let result;
      try {
        result = s.dropTombstone("book", op.opId);
      } finally {
        localStorage.setItem = originalSet;
        localStorage.removeItem = originalRemove;
      }
      assert.equal(result, false);
      assert.equal(refused, true);
      const fresh = await reloadStore();
      assert.equal(fresh.get("book"), null);
      if (boundary === 0) {
        assert.equal(fresh.isPendingDelete("book"), true);
        assert.equal(fresh.deletionOperation("book")?.opId, op.opId);
      } else {
        assert.equal(fresh.isPendingDelete("book"), false);
        assert.equal(fresh.deletionOperation("book"), null);
        assert.equal((JSON.parse(disk.get(prefix + "deleted") || "[]")).includes("book"), false);
        assert.equal(JSON.parse(disk.get(prefix + "deletion-ops") || "{}").book, undefined);
      }
      const again = await reloadStore();
      assert.equal(again.isPendingDelete("book"), fresh.isPendingDelete("book"));
      assert.equal(again.deletionOperation("book")?.opId ?? null, fresh.deletionOperation("book")?.opId ?? null);
    });
  }
  await t.test("a durable retirement marker never deletes an intervening restoration", async () => {
    disk.clear();
    disk.set(prefix + "seeded", "1");
    const seeded = await reloadStore();
    seeded.save(item("book"));
    const stored = disk.get(prefix + "nodes");
    disk.clear();
    disk.set(prefix + "seeded", "1");
    disk.set(prefix + "nodes", stored);
    disk.set(prefix + "deleted", JSON.stringify(["book"]));
    disk.set(prefix + "deletion-ops", JSON.stringify({
      book: {
        opId: "retiring-op",
        at: "2026-01-01T00:00:00.000Z",
        legacy: false,
        status: "pending",
        lifecycle: "retire",
        context: null,
      },
    }));
    const kept = await reloadStore();
    assert.equal(kept.get("book")?.id, "book");
    assert.equal(kept.isPendingDelete("book"), false);
    assert.equal(kept.deletionOperation("book"), null);
    assert.equal(JSON.parse(disk.get(prefix + "deleted")).includes("book"), false);
  });
});

test("R03 deletion that cannot persist any metadata keeps the stored record on reload", async t => {
  disk.clear();
  disk.set(prefix + "seeded", "1");
  const s = await reloadStore();
  s.save(item("book"));
  const original = localStorage.setItem;
  const mock = t.mock.method(localStorage, "setItem", (key, value) => {
    if (key === prefix + "deletion-ops" || key === prefix + "deleted") throw new Error("quota");
    return original(key, value);
  });
  s.remove("book");
  assert.equal(s.isPendingDelete("book"), true);
  assert.equal(s.deletionOperation("book")?.status, "pending");
  mock.mock.restore();
  const stored = JSON.parse(disk.get(prefix + "nodes") || "[]");
  assert.equal(stored.some(node => node.id === "book"), true);
  const fresh = await reloadStore();
  assert.equal(fresh.get("book")?.id, "book");
  assert.equal(fresh.isPendingDelete("book"), false);
  assert.equal(fresh.deletionOperation("book"), null);
});

test("B01 failed retirement on save cannot expose a new record to the pending deletion", async t => {
  const { run } = await startSyncTest(t);
  store.save({ id: "book", type: "book", title: "Old Book", content: "old" });
  await run();
  assert.ok(globalThis.__serverNodes.get("book"));
  store.remove("book");
  const op = store.deletionOperation("book");
  assert.ok(op?.opId);
  assert.equal(store.isPendingDelete("book"), true);

  const original = localStorage.setItem;
  const mock = t.mock.method(localStorage, "setItem", (key, value) => {
    if (key === prefix + "deletion-ops") throw new Error("quota");
    return original(key, value);
  });
  const saved = store.save({ id: "book", type: "book", title: "New Book", content: "new" });
  assert.equal(saved, null);
  assert.equal(store.storageStatus(), "error");
  assert.equal(store.get("book"), null);
  assert.equal(store.isPendingDelete("book"), true);
  assert.equal(store.deletionOperation("book")?.opId, op.opId);
  assert.equal(store.deletionOperation("book")?.lifecycle, "create");
  mock.mock.restore();
  assert.equal(JSON.parse(disk.get(prefix + "deletion-ops")).book.lifecycle, "create");

  sync.stopSync();
  store.boot();
  assert.equal(store.isPendingDelete("book"), true);
  assert.equal(store.deletionOperation("book")?.opId, op.opId);
  assert.equal(store.get("book"), null);
  await sync.startSync({ uid: "fixture" });
  await run();
  assert.equal(globalThis.__serverNodes.has("book"), false);
  assert.equal(globalThis.__markers.get("book")?.state, "deleted");
  assert.equal(store.get("book"), null);
});

test("B01 save over a pending deletion retires it cleanly once storage recovers", async t => {
  const { run } = await startSyncTest(t);
  store.save({ id: "book", type: "book", title: "Old Book", content: "old" });
  await run();
  store.remove("book");
  const op = store.deletionOperation("book");
  assert.ok(op?.opId);

  const original = localStorage.setItem;
  const mock = t.mock.method(localStorage, "setItem", (key, value) => {
    if (key === prefix + "deletion-ops") throw new Error("quota");
    return original(key, value);
  });
  assert.equal(store.save({ id: "book", type: "book", title: "New Book", content: "new" }), null);
  mock.mock.restore();

  sync.stopSync();
  store.boot();
  assert.equal(store.isPendingDelete("book"), true);
  const saved = store.save({ id: "book", type: "book", title: "New Book", content: "new" });
  assert.ok(saved);
  assert.equal(saved.title, "New Book");
  assert.equal(store.isPendingDelete("book"), false);
  assert.equal(store.deletionOperation("book"), null);
  assert.equal(JSON.parse(disk.get(prefix + "deleted") || "[]").includes("book"), false);
  assert.equal(JSON.parse(disk.get(prefix + "deletion-ops") || "{}").book, undefined);

  await sync.startSync({ uid: "fixture" });
  await run();
  assert.equal(globalThis.__serverNodes.get("book")?.title, "New Book");
  assert.equal(globalThis.__markers.get("book"), undefined);
});

test("N01 ambiguous deletion operation survives unrelated imports with identity, context and status", async t => {
  const harness = await resetSyncHarness(t);
  const at = "2026-01-01T00:00:00.000Z";
  const doc = baseDoc("book", at);
  const context = core.deletionContext(core.nextDeletionMarker("book", null, at));
  globalThis.__serverNodes.set("book", doc);
  disk.set(prefix + "nodes", JSON.stringify([doc]));
  disk.delete(prefix + "deleted");
  disk.set(prefix + "deletion-ops", JSON.stringify({
    book: { opId: "orphan-op", at, legacy: false, status: "pending", context },
  }));
  store.boot();
  const before = store.deletionOperation("book");
  assert.equal(before?.status, "ambiguous");
  assert.equal(before.opId, "orphan-op");
  assert.deepEqual(before.context, context);
  assert.deepEqual(store.ambiguousDeletes(), ["book"]);

  store.importData({ nodes: [item("movie")] }, { mode: "merge" });
  const merged = store.deletionOperation("book");
  assert.ok(merged, "ambiguous operation lost by unrelated merge import");
  assert.equal(merged.opId, "orphan-op");
  assert.equal(merged.status, "ambiguous");
  assert.deepEqual(merged.context, context);
  assert.deepEqual(store.ambiguousDeletes(), ["book"]);
  assert.deepEqual(store.flushableDeletes(), []);
  assert.equal(store.isPendingDelete("book"), false);
  const storedAfterMerge = JSON.parse(disk.get(prefix + "deletion-ops"));
  assert.equal(storedAfterMerge.book?.opId, "orphan-op");
  assert.equal(storedAfterMerge.book?.status, "ambiguous");
  assert.deepEqual(storedAfterMerge.book?.context, context);

  store.importData({ nodes: [item("z")] }, { mode: "replace" });
  const replaced = store.deletionOperation("book");
  assert.ok(replaced, "ambiguous operation lost by unrelated replace import");
  assert.equal(replaced.opId, "orphan-op");
  assert.equal(replaced.status, "ambiguous");
  assert.deepEqual(replaced.context, context);
  assert.ok(store.ambiguousDeletes().includes("book"));
  assert.equal(store.flushableDeletes().includes("book"), false);
  assert.equal(JSON.parse(disk.get(prefix + "deletion-ops")).book?.opId, "orphan-op");

  const fresh = await reloadStore();
  assert.equal(fresh.deletionOperation("book")?.opId, "orphan-op");
  assert.equal(fresh.deletionOperation("book")?.status, "ambiguous");
  assert.deepEqual(fresh.deletionOperation("book")?.context, context);

  store.boot();
  await sync.startSync({ uid: "fixture" });
  await harness.run();
  assert.ok(globalThis.__serverNodes.get("book"), "ambiguous operation authorized a deletion");
  assert.equal(globalThis.__markers.has("book"), false);
  assert.equal(sync.syncStatus(), "error");
});

test("B02 delayed deletion acknowledgement cannot destroy a newer accepted save", async t => {
  const { run } = await startSyncTest(t);
  store.save({ id: "book", type: "book", title: "Old Book", content: "old" });
  await run();
  assert.ok(globalThis.__serverNodes.get("book"));
  store.remove("book");
  const op = store.deletionOperation("book");
  assert.ok(op?.opId);

  globalThis.__ackGate = Promise.withResolvers();
  globalThis.__ackReached = Promise.withResolvers();
  const flushPromise = run();
  await globalThis.__ackReached.promise;
  assert.equal(globalThis.__serverNodes.has("book"), false, "deletion transaction must commit first");
  assert.equal(globalThis.__markers.get("book")?.state, "deleted");

  const saved = store.save({ id: "book", type: "book", title: "New Book", content: "new" });
  assert.ok(saved, "save over a pending deletion must retire it and succeed");
  assert.equal(store.get("book")?.title, "New Book");

  globalThis.__ackGate.resolve();
  globalThis.__ackGate = null;
  await flushPromise;

  assert.equal(store.get("book")?.title, "New Book",
    "released old acknowledgment must not remove the newer local record");
  assert.deepEqual(JSON.parse(disk.get(prefix + "deleted") || "[]"), []);
  assert.ok(!store.deletionOperation("book"));
  assert.equal(store.isPendingDelete("book"), false);

  await run();
  assert.equal(globalThis.__serverNodes.get("book")?.title, "New Book",
    "server record must be reconciled to the newer save, not left deleted");
  assert.equal(globalThis.__markers.get("book")?.state, "superseded");
  assert.equal(sync.syncStatus(), "synced");
  const local = store.get("book");
  assert.equal(local.title, "New Book");

  sync.stopSync();
  const reloaded = await reloadStore();
  assert.equal(reloaded.get("book")?.title, "New Book");
  assert.equal(reloaded.isPendingDelete("book"), false);
});

test("B02 delayed deletion acknowledgement after store reload keeps the newer save", async t => {
  const { run } = await startSyncTest(t);
  store.save({ id: "book", type: "book", title: "Old Book", content: "old" });
  await run();
  store.remove("book");
  const op = store.deletionOperation("book");
  assert.ok(op?.opId);

  globalThis.__ackGate = Promise.withResolvers();
  globalThis.__ackReached = Promise.withResolvers();
  const flushPromise = run();
  await globalThis.__ackReached.promise;
  assert.equal(globalThis.__markers.get("book")?.state, "deleted");

  const saved = store.save({ id: "book", type: "book", title: "New Book", content: "new" });
  assert.ok(saved);
  const localAfterSave = store.get("book");

  sync.stopSync();
  const reloaded = await reloadStore();
  assert.equal(reloaded.get("book")?.title, "New Book");

  globalThis.__ackGate.resolve();
  globalThis.__ackGate = null;
  await flushPromise;

  const local = reloaded.get("book") ?? store.get("book");
  assert.ok(local, "newer save lost across reload before old acknowledgment released");
  assert.equal(local.title, "New Book");
  assert.equal(reloaded.isPendingDelete("book"), false);

  await reloaded.boot();
  await sync.startSync({ uid: "fixture" });
  await run();
  assert.equal(globalThis.__serverNodes.get("book")?.title, "New Book",
    "server must be reconciled to the newer save after reload");
  assert.equal(globalThis.__markers.get("book")?.state, "superseded");
  assert.equal(sync.syncStatus(), "synced");
});

test("B02 equal-millisecond retry after failed retirement keeps the newer content", async t => {
  const { run } = await startSyncTest(t);
  store.save({ id: "book", type: "book", title: "Old Book", content: "old" });
  await run();
  store.remove("book");
  const op = store.deletionOperation("book");
  assert.ok(op?.opId);

  const original = localStorage.setItem;
  const mock = t.mock.method(localStorage, "setItem", (key, value) => {
    if (key === prefix + "deletion-ops") throw new Error("quota");
    return original(key, value);
  });
  assert.equal(store.save({ id: "book", type: "book", title: "New Book", content: "new" }), null);
  mock.mock.restore();

  const retry = store.save({ id: "book", type: "book", title: "New Book", content: "new" });
  assert.ok(retry, "retry after storage recovery must succeed");
  assert.equal(retry.title, "New Book");
  assert.equal(store.get("book")?.title, "New Book");
  const retryAt = retry.updatedAt;
  const serverCopy = globalThis.__serverNodes.get("book");
  const equalMsCopy = core.stampFields(serverCopy, { ...serverCopy, updatedAt: retryAt }, retryAt);
  globalThis.__serverNodes.set("book", equalMsCopy);

  await run();
  const committed = globalThis.__serverNodes.get("book");
  assert.ok(committed, "newer content never reached the server");
  assert.equal(committed.title, "New Book",
    "server converged on the older content after an equal-millisecond retry");
  assert.equal(committed.content, "new");
  const local = store.get("book");
  assert.equal(local.title, "New Book", "local converged on the older content");
  assert.equal(local.content, "new");
  assert.equal(sync.syncStatus(), "synced");
  assert.equal(globalThis.__markers.get("book"), undefined);
});

test("B03 failed restoration persistence refuses a save over a pending deletion", async t => {
  const { run } = await startSyncTest(t);
  store.save({ id: "book", type: "book", title: "Old Book", content: "old" });
  await run();
  store.remove("book");
  const op = store.deletionOperation("book");
  assert.ok(op?.opId);

  globalThis.__ackGate = Promise.withResolvers();
  globalThis.__ackReached = Promise.withResolvers();
  const flushPromise = run();
  await globalThis.__ackReached.promise;
  assert.equal(globalThis.__markers.get("book")?.state, "deleted");

  const original = localStorage.setItem;
  const mock = t.mock.method(localStorage, "setItem", (key, value) => {
    if (key === prefix + "restorations") throw new Error("quota");
    return original(key, value);
  });
  const refused = store.save({ id: "book", type: "book", title: "New Book", content: "new" });
  assert.equal(refused, null, "save must fail when durable restoration intent cannot be written");
  assert.equal(store.storageStatus(), "error");
  assert.equal(store.get("book"), null);
  assert.equal(store.isPendingDelete("book"), true);
  assert.equal(store.deletionOperation("book")?.opId, op.opId);
  assert.equal(JSON.parse(disk.get(prefix + "deleted") || "[]").includes("book"), true);
  assert.equal(JSON.parse(disk.get(prefix + "deletion-ops") || "{}").book?.opId, op.opId);
  assert.equal(disk.has(prefix + "restorations"), false);
  assert.equal(store.restorationIntent("book"), null);
  mock.mock.restore();

  globalThis.__ackGate.resolve();
  globalThis.__ackGate = null;
  await flushPromise;

  assert.equal(store.get("book"), null);
  sync.stopSync();
  const reloaded = await reloadStore();
  assert.equal(reloaded.get("book"), null);
  assert.equal(reloaded.restorationIntent("book"), null);
  await reloaded.boot();
  await sync.startSync({ uid: "fixture" });
  await run();
  assert.equal(reloaded.get("book"), null, "refused save must not resurrect after reload and sync");
  assert.equal(globalThis.__markers.get("book")?.state, "deleted");
  assert.equal(globalThis.__serverNodes.has("book"), false);
  assert.equal(reloaded.restorationIntent("book"), null);
});

test("B04 equal-stamp independent field edits use per-field revisions", () => {
  const at = "2026-01-01T00:00:00.000Z";
  const base = core.stampFields(null, {
    id: "movie", type: "movie", title: "Movie", content: "", createdAt: at, updatedAt: at,
    tags: [], links: [], rev: 1, meta: { status: "Done", rating: 4 },
  }, at);
  const ratingEdit = core.stampFields(base, {
    ...base, rev: 2, meta: { ...base.meta, rating: 8 },
  }, at);
  const statusEdit = core.stampFields(base, {
    ...base, rev: 3, meta: { ...base.meta, status: "Watching" },
  }, at);
  const ab = core.mergeNodes(ratingEdit, statusEdit);
  const ba = core.mergeNodes(statusEdit, ratingEdit);
  assert.equal(ab.meta.rating, 8);
  assert.equal(ab.meta.status, "Watching");
  assert.deepEqual(ab, ba);
  assert.equal(ab.rev, 3);

  const sameFieldNewer = core.stampFields(ratingEdit, {
    ...ratingEdit, rev: 4, meta: { ...ratingEdit.meta, rating: 9 },
  }, at);
  const conflict = core.mergeNodes(ratingEdit, sameFieldNewer);
  assert.equal(conflict.meta.rating, 9);
  assert.deepEqual(core.mergeNodes(sameFieldNewer, ratingEdit), conflict);
  assert.equal(conflict.meta.status, "Done");
});

function makeEditorView() {
  const doc = { activeElement: null };
  const view = {
    ownerDocument: doc,
    generation: 0,
    elements: new Map(),
    generic: new Map(),
    html: "",
    set innerHTML(value) {
      this.html = value;
      this.generation += 1;
      this.elements.clear();
      this.generic.clear();
      const tagRe = /<(form|input|select|textarea|button|span|div|section|p|label|a)\b([^>]*)>/gi;
      let match;
      while ((match = tagRe.exec(value))) {
        const tag = match[1].toLowerCase();
        const attrs = match[2];
        const id = /\bid="([^"]*)"/.exec(attrs)?.[1];
        if (!id) continue;
        this.elements.set(id, makeEl(tag, id, attrs));
      }
    },
    get innerHTML() {
      return this.html;
    },
    querySelector(selector) {
      if (selector.startsWith("#") && !/[\s>]/.test(selector)) {
        return this.elements.get(selector.slice(1)) ?? null;
      }
      if (!this.generic.has(selector)) this.generic.set(selector, makeEl("div", "", ""));
      return this.generic.get(selector);
    },
    querySelectorAll() {
      return [];
    },
  };
  function makeEl(tag, id, attrs) {
    const listeners = new Map();
    const attributes = new Map();
    const attrRe = /([a-zA-Z0-9_-]+)="([^"]*)"/g;
    let m;
    while ((m = attrRe.exec(attrs))) attributes.set(m[1], m[2]);
    const el = {
      tagName: tag.toUpperCase(),
      id,
      type: attributes.get("type") ?? "",
      value: "",
      checked: false,
      hidden: attributes.has("hidden"),
      disabled: false,
      textContent: "",
      dataset: {},
      style: {},
      options: [],
      selectionStart: 0,
      selectionEnd: 0,
      listeners,
      ownerDocument: doc,
      __view: view,
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatchEvent(event) {
        for (const fn of listeners.get(event?.type ?? "") ?? []) fn(event);
        return true;
      },
      setAttribute(name, value) {
        attributes.set(name, String(value));
      },
      getAttribute(name) {
        return attributes.get(name) ?? null;
      },
      removeAttribute(name) {
        attributes.delete(name);
      },
      focus() {
        doc.activeElement = el;
      },
      setSelectionRange(start, end) {
        this.selectionStart = start;
        this.selectionEnd = end;
      },
      contains(child) {
        return Boolean(child && child.__view === view);
      },
      closest() {
        return null;
      },
      querySelector(selector) {
        return view.querySelector(selector);
      },
      querySelectorAll(selector) {
        if (selector === "input, select, textarea") {
          return [...view.elements.values()].filter((item) =>
            ["INPUT", "SELECT", "TEXTAREA"].includes(item.tagName),
          );
        }
        return [];
      },
      remove() {},
    };
    return el;
  }
  return view;
}

test("U01 failed save keeps the draft and error visible on the current editor", async t => {
  await resetSyncHarness(t);
  store.save({ id: "note1", type: "note", title: "Original", content: "old" });
  const { renderNode } = await import("../js/views/node.js");
  const view = makeEditorView();
  const route = { param: "note1", query: new URLSearchParams("edit=1") };
  const unsubscribe = store.subscribe(() => renderNode(view, route));
  t.after(unsubscribe);
  renderNode(view, route);

  const title = view.querySelector("#ed-title");
  const tags = view.querySelector("#ed-tags");
  const content = view.querySelector("#ed-content");
  const type = view.querySelector("#ed-type");
  assert.ok(title && tags && content && type);
  title.value = "Changed Draft";
  tags.value = "alpha, beta";
  content.value = "unsaved body";
  type.value = "note";
  title.focus();
  title.setSelectionRange(2, 5);
  assert.equal(view.ownerDocument.activeElement, title);

  const original = localStorage.setItem;
  const mock = t.mock.method(localStorage, "setItem", (key, value) => {
    if (key === prefix + "nodes") throw new Error("quota");
    return original(key, value);
  });
  const form = view.querySelector("#node-editor");
  form.listeners.get("submit")[0]({ preventDefault() {} });
  mock.mock.restore();

  assert.equal(view.querySelector("#title-error").hidden, false, "error must be visible on the current editor");
  assert.match(view.querySelector("#title-error").textContent, /Couldn't save/);
  assert.equal(view.querySelector("#ed-title").value, "Changed Draft");
  assert.equal(view.querySelector("#ed-tags").value, "alpha, beta");
  assert.equal(view.querySelector("#ed-content").value, "unsaved body");
  assert.equal(view.ownerDocument.activeElement?.id, "ed-title");
  assert.equal(view.ownerDocument.activeElement.selectionStart, 2);
  assert.equal(view.ownerDocument.activeElement.selectionEnd, 5);

  renderNode(view, route);
  assert.equal(view.querySelector("#title-error").hidden, false, "error must survive a later re-render");
  assert.match(view.querySelector("#title-error").textContent, /Couldn't save/);
  assert.equal(view.querySelector("#ed-title").value, "Changed Draft");
  assert.equal(view.querySelector("#ed-content").value, "unsaved body");

  const latest = view.querySelector("#ed-title");
  latest.focus();
  latest.value = "Continued typing";
  latest.dispatchEvent(new Event("input", { bubbles: true }));
  latest.setSelectionRange(4, 9);
  store.save(item("other"));
  const current = view.querySelector("#ed-title");
  assert.equal(current.value, "Continued typing");
  assert.equal(view.ownerDocument.activeElement, current);
  assert.deepEqual([current.selectionStart, current.selectionEnd], [4, 9]);
  assert.equal(view.querySelector("#title-error").hidden, false);
  assert.match(view.querySelector("#title-error").textContent, /Couldn't save/);
});

test("B04a same-millisecond clear beats an older value and permits a later add", () => {
  const at = "2026-01-01T00:00:00.000Z";
  const rated = core.stampFields(null, { ...baseDoc("movie", at), rev: 2, meta: { rating: 8 } }, at);
  const cleared = core.stampFields(rated, { ...rated, rev: 4, meta: {} }, at);
  const restored = core.stampFields(cleared, { ...cleared, rev: 5, meta: { rating: 3 } }, at);
  for (const [a, b] of [[rated, cleared], [cleared, rated]]) {
    const merged = core.mergeNodes(a, b);
    assert.equal(Object.hasOwn(merged.meta, "rating"), false);
    assert.equal(merged.fr["meta.rating"], 4);
    assert.deepEqual(core.mergeNodes(merged, restored), restored);
    assert.deepEqual(core.mergeNodes(restored, merged), restored);
  }
  const legacy = { ...rated };
  delete legacy.rev;
  delete legacy.fr;
  assert.equal(core.mergeNodes(legacy, { ...legacy, meta: {} }).meta.rating, 8);
});

test("B04b fresh store advances loaded revisions before same-millisecond save and sync", async t => {
  const at = "2026-01-01T00:00:00.000Z";
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse(at) });
  const original = core.stampFields(null, { ...baseDoc("movie", at), title: "Zulu", rev: 200 }, at);
  disk.clear();
  disk.set(prefix + "seeded", "1");
  disk.set(prefix + "nodes", JSON.stringify([original]));
  const fresh = await reloadStore();
  const saved = fresh.save({ id: "movie", title: "Alpha" });
  assert.ok(saved.rev > 200);
  assert.equal(saved.fr.title, saved.rev);
  assert.equal(saved.updatedAt, at);
  const harness = await resetSyncHarness(t);
  disk.set(prefix + "nodes", JSON.stringify([saved]));
  store.boot();
  globalThis.__serverNodes.set("movie", original);
  await sync.startSync({ uid: "fixture" });
  await harness.run();
  assert.equal(store.get("movie").title, "Alpha");
  assert.equal(globalThis.__serverNodes.get("movie").title, "Alpha");
  assert.equal(sync.syncStatus(), "synced");
  assert.equal((await reloadStore()).get("movie").title, "Alpha");

  const newer = { ...saved, fr: { ...saved.fr, "meta.rating": 500 } };
  disk.set(prefix + "nodes", JSON.stringify([newer]));
  const next = (await reloadStore()).save({ id: "movie", title: "Another" });
  assert.ok(next.fr.title > 500);
  assert.equal(next.fr["meta.rating"], 500);
});
