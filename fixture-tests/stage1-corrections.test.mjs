// node --test tests/*.test.mjs. No Firebase SDK, credentials or browser data.
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import {Worker} from "node:worker_threads";
import {once} from "node:events";
import {installTestLocks} from "./storage-lock-fixture.mjs";
import {fixturePolicy} from "./sync-policy.mjs";

const prefix = "sb:v1:";
const disk = new Map();
Object.defineProperty(globalThis, "localStorage", { value: {
  get length() { return disk.size; },
  key: i => [...disk.keys()][i] ?? null,
  getItem: key => disk.get(key) ?? null,
  setItem: (key, value) => disk.set(key, value),
  removeItem: key => disk.delete(key),
} });
globalThis.window = new EventTarget();
registerHooks({
  load(url, context, next) {
    if (url !== new URL("../js/firebase.js", import.meta.url).href) return next(url, context);
    return { shortCircuit: true, format: "module", source: `
      export const configured=true, db={}, getDocs=null, getDocsFromServer=null, writeBatch=null;
      export const nodesCollection=u=>u;
      export const nodeDocument=(u,id)=>id;
      export const deletionsCollection=u=>({ kind:"deletions", uid:u });
      export const deletionDocument=(u,id)=>({ kind:"deletion", id });
      export const onSnapshot=(ref,opts,fn)=>{
        const empty={ metadata:{fromCache:false,hasPendingWrites:false}, docs:[], docChanges:()=>[] };
        if(ref && ref.kind==="deletions"){ globalThis.deletionSnapshot=fn; fn(empty); }
        else { globalThis.snapshot=fn; fn(empty); }
        return ()=>{};
      };
      export const deleteDoc=id=>globalThis.del(id), setDoc=(id,data)=>globalThis.put(id,data);
      export const runTransaction=async (_db, fn)=>{
        const pending=[];
        const tx={
          async get(ref){
            if(ref && ref.kind==="deletion"){
              const marker=globalThis.__markers.get(ref.id) ?? null;
              return { exists:()=>Boolean(marker), data:()=>marker };
            }
            const node = globalThis.__nodes.get(ref);
            return { exists:()=>!!node, data:()=>node };
          },
          set(ref,data){
            if(ref && ref.kind==="deletion"){ globalThis.__markers.set(ref.id,data); return; }
            pending.push(globalThis.put(ref,data));
          },
          delete(ref){
            if(ref && ref.kind==="deletion"){ globalThis.__markers.delete(ref.id); return; }
            pending.push(globalThis.del(ref));
          },
        };
        const result=await fn(tx);
        await Promise.all(pending);
        return result;
      };
    ` };
  },
});
const store = await import("../js/store.js");
const sync = await import("../js/sync.js");
const core = await import("../js/sync-core.js");
const item = type => ({ id: type, type, title: type, meta: { status: "Done" } });
const reload = async () => {
  const fresh = await import("../js/store.js?reload=" + ++sequence);
  fresh.boot();
  return fresh;
};
let sequence = 0;
function notify(type, id, pending = false) {
  snapshot({ metadata: { hasPendingWrites: pending }, docChanges: () =>
    type ? [{ type, doc: { id, data: () => ({}) } }] : [] });
}
async function start(t) {
  sync.stopSync();
  installTestLocks();
  disk.clear();
  const user = {uid:"fixture"};
  assert.ok((await store.authorizeLocalOwner(user)).ok);
  t.after(async () => {
    sync.stopSync();
    store.closeStore();
    await store.waitForWriterRelease();
  });
  disk.set(prefix + "seeded", "1");
  disk.set(prefix + "sync-owner", "fixture");
  store.boot();
  assert.deepEqual(store.pendingDeletes(), []);
  const gate = Promise.withResolvers();
  const writes = [];
  const deletes = [];
  globalThis.__markers = new Map();
  globalThis.__nodes = new Map();
  const deleted = Promise.withResolvers();
  globalThis.del = id => {
    deletes.push(id);
    globalThis.__nodes.delete(id);
    deleted.resolve();
    return gate.promise;
  };
  globalThis.put = async (id, data) => {
    writes.push(id);
    globalThis.__nodes.set(id, structuredClone(data));
  };
  let flush;
  t.mock.method(globalThis, "setTimeout", fn => { flush = fn; return 1; });
  t.after(() => gate.resolve());
  await sync.startSync(user,fixturePolicy(user.uid));
  const book = store.save(item("book"));
  await flush();
  store.remove("book");
  return { run: () => flush(), gate, writes, deletes, deleted: deleted.promise, book };
}

test("V01 overlapping flush and snapshots stay pending until delete and edits finish", async t => {
  const { run, gate, deletes, deleted } = await start(t);
  const first = run();
  store.save(item("task"));
  await run();
  assert.equal(sync.syncStatus(), "syncing");
  notify();
  assert.equal(sync.syncStatus(), "syncing");
  await deleted; // The guarded transaction now reads the node before deletion.
  assert.deepEqual(deletes, ["book"]);
  gate.resolve();
  await first;
  await run();
  assert.equal(sync.syncStatus(), "synced");
  notify(null, null, true);
  await run();
  assert.equal(sync.syncStatus(), "syncing");
  notify();
  assert.equal(sync.syncStatus(), "synced");
});

test("V01 an outstanding upload and a newer edit cannot report early success", async t => {
  const { run, gate } = await start(t);
  gate.resolve();
  await run();
  const upload = Promise.withResolvers();
  globalThis.put = () => upload.promise;
  store.save(item("project"));
  assert.equal(sync.syncStatus(), "syncing");
  const running = run();
  store.save(item("note"));
  notify();
  assert.equal(sync.syncStatus(), "syncing");
  upload.resolve();
  await running;
  assert.equal(sync.syncStatus(), "syncing");
  await run();
  assert.equal(sync.syncStatus(), "synced");
});

// Boot a fresh store over a detached disk copy. The active sync writer keeps
// its exclusive lease and cannot supply the result from its in-memory state.
async function reloadBook() {
  const reader = new Worker(new URL("./v02-reload.mjs",import.meta.url), {workerData:disk});
  const [book] = await once(reader,"message");
  return book;
}

function restoreBook(book, when) {
  const marker = globalThis.__markers.get(book.id);
  const opId = core.activeDeletionOpId(marker);
  const revision = core.activeDeletionRevision(marker);
  assert.ok(opId && revision);
  assert.equal(store.isPendingDelete(book.id), when === "during delete");
  if (when === "during delete") {
    // Local undo while the original operation is awaiting acknowledgement.
    assert.equal(store.deletionOperation(book.id).opId,opId);
    assert.ok(store.save(book));
    assert.equal(store.restorationAuthRecord(book.id).opState,"pending-op");
  } else {
    // Model a previously persisted explicit restoration, bound to this
    // acknowledged deletion. The public import path remains disabled.
    assert.equal(store.get(book.id),null);
    assert.equal(core.activeDeletionRevision(store.knownMarker(book.id)),revision);
    assert.equal(core.activeDeletionOpId(store.knownMarker(book.id)),opId);
    const at = new Date().toISOString();
    store.writeOwnedStorage(prefix+"restorations",JSON.stringify({book:at}));
    store.writeOwnedStorage(prefix+"restoration-revisions",JSON.stringify({
      book:{version:1,restoreId:"v02-explicit",opState:"bound-revision",opId,revision,legacy:false}
    }));
    store.writeOwnedStorage(prefix+"nodes",JSON.stringify([book]));
    store.boot();
    assert.equal(store.restorationRevision(book.id),revision);
  }
  assert.equal(store.restorationAuthRecord(book.id).opId,opId);
}

for (const when of ["during delete", "after acknowledgement"]) {
  test("V02 delayed removal after restore " + when + " and later legitimate deletion", async t => {
    const { run, gate, writes, deleted, book } = await start(t);
    const first = run();
    const restore = () => restoreBook(book, when);
    // Let the transaction delete the node and set the marker, but hold its ack.
    await deleted;
    assert.equal(globalThis.__nodes.has("book"), false);
    assert.equal(globalThis.__markers.get("book").state, "deleted");
    if (when === "during delete") restore();
    gate.resolve();
    await first;
    if (when === "after acknowledgement") restore();
    notify("removed", "book");
    assert.ok(store.get("book"));
    assert.ok(await reloadBook());
    await run();
    assert.deepEqual(writes, ["book", "book"]);
    assert.deepEqual(globalThis.__nodes.get("book").meta, item("book").meta);
    assert.equal(globalThis.__markers.get("book").state, "superseded");
    notify("removed", "book");
    await run();
    assert.ok(store.get("book"));
    assert.ok(await reloadBook());
    assert.equal(sync.syncStatus(), "synced");
    assert.equal(globalThis.__nodes.delete("book"), true);
    notify("removed", "book");
    assert.equal(sync.syncStatus(), "syncing");
    await run();
    assert.equal(globalThis.__nodes.has("book"), false);
    assert.deepEqual(writes, ["book", "book"]);
    assert.equal(sync.syncStatus(), "synced");
    assert.equal(store.get("book"), null);
    assert.equal(await reloadBook(), null);
  });
}

test("V02 an independent remote recreation ends protection even without a delete echo", async t => {
  const { run, gate } = await start(t);
  gate.resolve();
  await run();
  snapshot({ metadata: { hasPendingWrites: false }, docChanges: () => [
    { type: "added", doc: { id: "book", data: () => item("book") } },
  ] });
  assert.ok(store.get("book"));
  notify("removed", "book");
  assert.equal(store.get("book"), null);
});

for (const mode of ["merge", "replace"]) {
  for (const key of ["restore-ids", "nodes", "deleted", "settings", "seeded"]) {
    test("V03 " + mode + " rolls back a failed " + key + " write and permits retry", async t => {
      const s = await reload();
      s.save(item("project"));
      for (const id of ["movie", "task"]) { s.save(item(id)); s.remove(id); }
      const before = new Map(disk);
      const queue = s.pendingDeletes();
      const payload = { nodes: [item("movie")], settings: { theme: "light" } };
      let emits = 0;
      s.subscribe(() => emits++);
      const write = localStorage.setItem;
      const mock = t.mock.method(localStorage, "setItem", (k, value) => {
        if (k === prefix + key) throw new DOMException("full", "QuotaExceededError");
        write(k, value);
      });
      assert.throws(() => s.importData(payload, { mode }), /import cancelled/i);
      assert.equal(emits, 0);
      assert.deepEqual(disk, before);
      assert.deepEqual(s.pendingDeletes(), queue);
      assert.ok(s.get("project"));
      assert.equal(s.get("movie"), null);
      mock.mock.restore();
      const restored = await reload();
      assert.deepEqual(restored.pendingDeletes(), queue);
      assert.ok(restored.get("project"));
      restored.importData(payload, { mode });
      const fresh = await reload();
      assert.ok(fresh.get("movie"));
      assert.equal(fresh.isPendingDelete("movie"), false);
      assert.ok(fresh.isPendingDelete("task"));
      assert.equal(fresh.isPendingDelete("project"), mode === "replace");
      assert.equal(fresh.getSettings().theme, "light");
    });
  }
}

test("V03 reload repairs interrupted queue rollback without deleting a retained project", async t => {
  const s = await reload();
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
  const fresh = await reload();
  assert.ok(fresh.get("project"));
  assert.equal(fresh.get("movie"), null);
  assert.deepEqual(new Set(fresh.pendingDeletes()), before);
  assert.equal(disk.has(prefix + "restore-ids"), false);
  assert.deepEqual(new Set((await reload()).pendingDeletes()), before);
});

test("V03 reload after node commit retains restored titles and intended deletions", async () => {
  const s = await reload();
  s.importData([item("movie")]);
  // Interruption between committing the library and removing the recovery key.
  disk.set(prefix + "restore-ids", JSON.stringify(["project", "movie"]));
  const fresh = await reload();
  assert.ok(fresh.get("movie"));
  assert.equal(fresh.isPendingDelete("movie"), false);
  assert.ok(fresh.isPendingDelete("project"));
  assert.equal(disk.has(prefix + "restore-ids"), false);
});

test("F01 field-level merge keeps independent concurrent meta edits", () => {
  const base = core.stampFields(null, {
    id: "movie", type: "movie", title: "Dune",
    meta: { status: "Watching", rating: 4 },
  }, "2026-01-01T00:00:00.000Z");
  const deviceA = core.stampFields(base, {
    ...base, meta: { ...base.meta, status: "Done" },
  }, "2026-01-01T00:00:02.000Z");
  const deviceB = core.stampFields(base, {
    ...base, meta: { ...base.meta, rating: 9 },
  }, "2026-01-01T00:00:01.000Z");
  const merged = core.mergeNodes(deviceB, deviceA);
  assert.equal(merged.meta.status, "Done");
  assert.equal(merged.meta.rating, 9);
  assert.equal(merged.fm["meta.status"], "2026-01-01T00:00:02.000Z");
  assert.equal(merged.fm["meta.rating"], "2026-01-01T00:00:01.000Z");
  assert.equal(merged.fm.title, "2026-01-01T00:00:00.000Z");
  assert.equal(merged.updatedAt, "2026-01-01T00:00:02.000Z");
  assert.deepEqual(core.mergeNodes(deviceA, deviceB), merged);
});

test("F01 newer field stamp wins a same-field conflict without losing other fields", () => {
  const base = core.stampFields(null, {
    id: "movie", title: "Dune", meta: { status: "Watching", rating: 4 },
  }, "2026-01-01T00:00:00.000Z");
  const deviceA = core.stampFields(base, {
    ...base, meta: { ...base.meta, rating: 9 },
  }, "2026-01-01T00:00:03.000Z");
  const deviceB = core.stampFields(base, {
    ...base, title: "Dune Part One", meta: { ...base.meta, rating: 6 },
  }, "2026-01-01T00:00:02.000Z");
  const merged = core.mergeNodes(deviceB, deviceA);
  assert.equal(merged.meta.rating, 9);
  assert.equal(merged.title, "Dune Part One");
  assert.equal(merged.meta.status, "Watching");
  assert.equal(merged.updatedAt, "2026-01-01T00:00:03.000Z");
  assert.deepEqual(core.mergeNodes(deviceA, deviceB), merged);
});

test("F01 cleared fields keep a tombstone that older copies cannot revive", () => {
  const base = core.stampFields(null, {
    id: "movie", title: "Dune", meta: { rating: 4 },
  }, "2026-01-01T00:00:00.000Z");
  const cleared = core.stampFields(base, {
    ...base, meta: {},
  }, "2026-01-01T00:00:01.000Z");
  assert.equal("rating" in cleared.meta, false);
  assert.equal(cleared.fm["meta.rating"], "2026-01-01T00:00:01.000Z");
  assert.equal(cleared.fm.title, "2026-01-01T00:00:00.000Z");
  const merged = core.mergeNodes(cleared, base);
  assert.equal("rating" in merged.meta, false);
  assert.equal(merged.fm["meta.rating"], "2026-01-01T00:00:01.000Z");

  const restored = core.stampFields(merged, {
    ...merged, meta: { ...merged.meta, rating: 7 },
  }, "2026-01-01T00:00:02.000Z");
  assert.equal(restored.meta.rating, 7);
  assert.equal(restored.fm["meta.rating"], "2026-01-01T00:00:02.000Z");
  assert.equal(core.mergeNodes(restored, base).meta.rating, 7);
});

test("F01 documents without field stamps fall back to doc-level last-writer-wins", () => {
  const older = { id: "movie", title: "Old", meta: {}, updatedAt: "2026-01-01T00:00:01.000Z" };
  const newer = { id: "movie", title: "New", meta: {}, updatedAt: "2026-01-01T00:00:02.000Z" };
  assert.equal(core.mergeNodes(older, newer).title, "New");
  assert.equal(core.mergeNodes(newer, older).title, "New");
  assert.equal(core.shouldApplyRemote(older, newer), false);
  assert.equal(core.shouldApplyRemote(newer, older), true);
  assert.equal(core.shouldApplyRemote({ ...newer, title: "Other" }, newer), false);

  const stamped = core.stampFields(null, { id: "movie", title: "Stamped", meta: {} },
    "2026-01-01T00:00:01.000Z");
  const legacyNewer = { id: "movie", title: "Legacy", meta: {}, updatedAt: "2026-01-01T00:00:03.000Z" };
  const merged = core.mergeNodes(stamped, legacyNewer);
  assert.equal(merged.title, "Legacy");
  assert.equal(merged.fm, undefined);
  assert.equal(core.shouldApplyRemote(stamped, legacyNewer), false);
});

test("F01 remote field-level changes apply even when its doc updatedAt is older", () => {
  const base = core.stampFields(null, {
    id: "movie", title: "Dune", meta: { status: "Watching", rating: 4 },
  }, "2026-01-01T00:00:00.000Z");
  const local = core.stampFields(base, {
    ...base, meta: { ...base.meta, status: "Done" },
  }, "2026-01-01T00:00:02.000Z");
  const remote = core.stampFields(base, {
    ...base, meta: { ...base.meta, rating: 8 },
  }, "2026-01-01T00:00:01.000Z");
  assert.ok(core.isNewer(local.updatedAt, remote.updatedAt));
  assert.equal(core.shouldApplyRemote(remote, local), true);
  const merged = core.mergeNodes(local, remote);
  assert.equal(merged.meta.status, "Done");
  assert.equal(merged.meta.rating, 8);
  assert.equal(core.shouldApplyRemote(remote, merged), false);
});

test("F01 first sign-in merge uploads and pulls the field-level union", () => {
  const base = core.stampFields(null, {
    id: "movie", title: "Dune", meta: { status: "Watching", rating: 4 },
  }, "2026-01-01T00:00:00.000Z");
  const local = core.stampFields(base, {
    ...base, meta: { ...base.meta, rating: 9 },
  }, "2026-01-01T00:00:01.000Z");
  const remote = core.stampFields(base, {
    ...base, meta: { ...base.meta, status: "Done" },
  }, "2026-01-01T00:00:02.000Z");
  const plan = core.planMerge([local], [remote]);
  assert.equal(plan.upserts.length, 1);
  assert.equal(plan.upserts[0].meta.status, "Done");
  assert.equal(plan.upserts[0].meta.rating, 9);
  assert.equal(plan.incoming.length, 1);
  assert.equal(plan.incoming[0].meta.status, "Done");
  assert.equal(plan.incoming[0].meta.rating, 9);
  assert.equal(plan.upserts[0].updatedAt, "2026-01-01T00:00:02.000Z");
  assert.equal(plan.incoming[0].updatedAt, "2026-01-01T00:00:02.000Z");
});

test("F01 equal per-field stamps resolve to the same value on both devices", () => {
  const base = core.stampFields(null, {
    id: "movie", title: "Dune", meta: {},
  }, "2026-01-01T00:00:00.000Z");
  const a = core.stampFields(base, { ...base, title: "Alpha" }, "2026-01-01T00:00:01.000Z");
  const b = core.stampFields(base, { ...base, title: "Beta" }, "2026-01-01T00:00:01.000Z");
  const ab = core.mergeNodes(a, b);
  const ba = core.mergeNodes(b, a);
  assert.equal(ab.title, ba.title);
  assert.equal(ab.title, "Beta");
  assert.equal(ab.updatedAt, "2026-01-01T00:00:01.000Z");
});

test("F01 array and object fields are replaced whole, never element-merged", () => {
  const base = core.stampFields(null, {
    id: "movie", title: "Dune", meta: { tags: ["sci-fi"], cast: { lead: "Paul" } },
  }, "2026-01-01T00:00:00.000Z");
  const a = core.stampFields(base, {
    ...base, meta: { ...base.meta, tags: ["sci-fi", "space"] },
  }, "2026-01-01T00:00:01.000Z");
  const b = core.stampFields(base, {
    ...base, meta: { ...base.meta, tags: ["desert"] },
  }, "2026-01-01T00:00:02.000Z");
  // The newer array replaces the old one wholesale — no element-wise union.
  assert.deepEqual(core.mergeNodes(a, b).meta.tags, ["desert"]);
  assert.deepEqual(core.mergeNodes(b, a).meta.tags, ["desert"]);

  // Equal stamps on an object field still agree, even when the two devices
  // built the object with different key insertion order.
  const c = core.stampFields(base, {
    ...base, meta: { ...base.meta, cast: { lead: "Paul", spouse: "Chani" } },
  }, "2026-01-01T00:00:03.000Z");
  const d = core.stampFields(base, {
    ...base, meta: { ...base.meta, cast: { spouse: "Chani", lead: "Paul" } },
  }, "2026-01-01T00:00:03.000Z");
  assert.deepEqual(core.mergeNodes(c, d).meta.cast, core.mergeNodes(d, c).meta.cast);
});

test("F01 a field a device never had cannot override a cleared field's tombstone", () => {
  const base = core.stampFields(null, {
    id: "movie", title: "Dune", meta: { rating: 4 },
  }, "2026-01-01T00:00:00.000Z");
  const cleared = core.stampFields(base, { ...base, meta: {} }, "2026-01-01T00:00:03.000Z");
  // This device never saw `meta.rating`: no value and no stamp for it.
  const narrow = core.stampFields(null, {
    id: "movie", title: "Dune", meta: {},
  }, "2026-01-01T00:00:01.000Z");
  assert.equal("meta.rating" in narrow.fm, false);
  assert.equal("rating" in core.mergeNodes(cleared, narrow).meta, false);
  assert.equal("rating" in core.mergeNodes(narrow, cleared).meta, false);

  // Adding the field later beats the older tombstone; adding it with an older
  // stamp than the tombstone does not.
  const addedLate = core.stampFields(narrow, {
    ...narrow, meta: { rating: 7 },
  }, "2026-01-01T00:00:04.000Z");
  assert.equal(core.mergeNodes(addedLate, cleared).meta.rating, 7);
  const addedEarly = core.stampFields(narrow, {
    ...narrow, meta: { rating: 7 },
  }, "2026-01-01T00:00:02.000Z");
  assert.equal("rating" in core.mergeNodes(addedEarly, cleared).meta, false);
});

test("F01 editing a legacy record seeds stamps from its own updatedAt", () => {
  const legacy = {
    id: "movie", title: "Dune", meta: { status: "Watching", rating: 4 },
    updatedAt: "2026-01-01T00:00:05.000Z",
  };
  const edited = core.stampFields(legacy, {
    ...legacy, meta: { ...legacy.meta, rating: 9 },
  }, "2026-01-01T00:00:06.000Z");
  assert.equal(edited.fm.title, "2026-01-01T00:00:05.000Z");
  assert.equal(edited.fm["meta.status"], "2026-01-01T00:00:05.000Z");
  assert.equal(edited.fm["meta.rating"], "2026-01-01T00:00:06.000Z");
  assert.equal(edited.updatedAt, "2026-01-01T00:00:06.000Z");

  // The upgraded record still beats its older legacy copy and keeps its stamps.
  const merged = core.mergeNodes(edited, legacy);
  assert.equal(merged.meta.rating, 9);
  assert.equal(merged.title, "Dune");
  assert.equal(merged.fm["meta.status"], "2026-01-01T00:00:05.000Z");
});

test("F01 deletion stays doc-level: newer tombstone wins, newer live edit restores", () => {
  const live = core.stampFields(null, {
    id: "movie", title: "Dune", meta: {},
  }, "2026-01-01T00:00:02.000Z");
  const tombNewer = { id: "movie", deleted: true, updatedAt: "2026-01-01T00:00:03.000Z" };
  const tombOlder = { id: "movie", deleted: true, updatedAt: "2026-01-01T00:00:01.000Z" };

  const merged = core.mergeNodes(live, tombNewer);
  assert.equal(merged.deleted, true);
  assert.deepEqual(core.mergeNodes(tombNewer, live), merged);
  const restored = core.mergeNodes(tombOlder, live);
  assert.equal(restored.deleted, undefined);
  assert.equal(restored.title, "Dune");

  // A tombstone applies to an existing local node but never conjures one.
  assert.equal(core.shouldApplyRemote(tombNewer, live), true);
  assert.equal(core.shouldApplyRemote(tombNewer, null), false);
});

test("F01 clock skew: the ahead device wins and both devices still converge", () => {
  // Known limitation: stamps come from client clocks. B's clock runs fast, so
  // its really-earlier edit carries a later stamp than A's really-later edit
  // and wins. The guarantee is convergence, not true ordering.
  const base = core.stampFields(null, {
    id: "movie", title: "Dune", meta: { status: "Watching" },
  }, "2026-01-01T00:00:00.000Z");
  const editedAt = stamp => core.stampFields(base, {
    ...base, meta: { ...base.meta, status: stamp },
  }, stamp === "Done" ? "2026-01-01T00:10:00.000Z" : "2026-01-01T00:20:00.000Z");
  const a = editedAt("Done");    // really edited later, honest clock
  const b = editedAt("Skipped"); // really edited earlier, clock 10 min fast
  assert.equal(core.mergeNodes(a, b).meta.status, "Skipped");
  assert.equal(core.mergeNodes(b, a).meta.status, "Skipped");
});
