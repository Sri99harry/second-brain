// node --test tests/*.test.mjs. No Firebase SDK, credentials or browser data.
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const prefix = "sb:v1:";
const disk = new Map();
Object.defineProperty(globalThis, "localStorage", { value: {
  getItem: key => disk.get(key) ?? null,
  setItem: (key, value) => disk.set(key, value),
  removeItem: key => disk.delete(key),
} });
globalThis.window = new EventTarget();
registerHooks({
  load(url, context, next) {
    if (url !== new URL("../js/firebase.js", import.meta.url).href) return next(url, context);
    return { shortCircuit: true, format: "module", source: `
      export const configured=true, db={}, getDocs=null, writeBatch=null;
      export const nodesCollection=u=>u, nodeDocument=(u,id)=>id;
      export const onSnapshot=(ref,opts,fn)=>{ globalThis.snapshot=fn; return ()=>{} };
      export const deleteDoc=id=>globalThis.del(id), setDoc=(id,data)=>globalThis.put(id,data);
    ` };
  },
});
const store = await import("../js/store.js");
const sync = await import("../js/sync.js");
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
  disk.clear();
  disk.set(prefix + "seeded", "1");
  disk.set(prefix + "sync-owner", "fixture");
  for (const id of store.pendingDeletes()) store.dropTombstone(id);
  store.boot();
  const gate = Promise.withResolvers();
  const writes = [];
  const deletes = [];
  globalThis.del = id => { deletes.push(id); return gate.promise; };
  globalThis.put = async id => { writes.push(id); };
  let flush;
  t.mock.method(globalThis, "setTimeout", fn => { flush = fn; return 1; });
  t.after(() => { sync.stopSync(); gate.resolve(); });
  await sync.startSync({ uid: "fixture" });
  store.save(item("book"));
  await flush();
  store.remove("book");
  return { run: () => flush(), gate, writes, deletes };
}

test("V01 overlapping flush and snapshots stay pending until delete and edits finish", async t => {
  const { run, gate, deletes } = await start(t);
  const first = run();
  store.save(item("task"));
  await run();
  assert.equal(sync.syncStatus(), "syncing");
  notify();
  assert.equal(sync.syncStatus(), "syncing");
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

for (const when of ["during delete", "after acknowledgement"]) {
  test("V02 delayed removal after restore " + when + " and later legitimate deletion", async t => {
    const { run, gate, writes } = await start(t);
    const first = run();
    const restore = () => store.importData([item("book")], { mode: "merge" });
    if (when === "during delete") restore();
    gate.resolve();
    await first;
    if (when === "after acknowledgement") restore();
    notify("removed", "book");
    assert.ok(store.get("book"));
    assert.ok((await reload()).get("book"));
    await run();
    assert.deepEqual(writes, ["book", "book"]);
    notify("removed", "book");
    assert.equal(store.get("book"), null);
    assert.equal((await reload()).get("book"), null);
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
