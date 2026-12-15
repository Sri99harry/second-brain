// node --test tests/*.test.mjs. Focused Stage 2B Phase 2 unit checks, no Firebase.
import test from "node:test";
import assert from "node:assert/strict";

const disk = new Map([["sb:v1:seeded", "1"]]);
globalThis.localStorage = {
  getItem: key => disk.get(key) ?? null,
  setItem: (key, value) => disk.set(key, String(value)),
  removeItem: key => disk.delete(key),
};
globalThis.window = new EventTarget();

const core = await import("../js/sync-core.js");
const store = await import("../js/store.js");

test("deletion markers retain revision history across restore and redeletion", () => {
  const at1 = "2026-01-01T00:00:00.000Z";
  const at2 = "2026-01-02T00:00:00.000Z";
  const at3 = "2026-01-03T00:00:00.000Z";
  const deleted = core.nextDeletionMarker("m", null, at1);
  assert.equal(core.isMarkerActive(deleted), true);
  assert.equal(deleted.state, "deleted");
  assert.deepEqual(deleted.revisions, [{ action: "deleted", at: at1 }]);

  const restored = core.nextRestorationMarker("m", deleted, at2);
  assert.equal(core.isMarkerActive(restored), false);
  assert.equal(restored.state, "superseded");
  assert.equal(restored.deletedAt, at1);
  assert.equal(restored.supersededAt, at2);
  assert.deepEqual(restored.revisions, [
    { action: "deleted", at: at1 },
    { action: "restored", at: at2 },
  ]);
  assert.deepEqual(core.nextRestorationMarker("m", restored, at3), restored);

  const deletedAgain = core.nextDeletionMarker("m", restored, at3);
  assert.equal(core.isMarkerActive(deletedAgain), true);
  assert.deepEqual(deletedAgain.revisions, [
    { action: "deleted", at: at1 },
    { action: "restored", at: at2 },
    { action: "deleted", at: at3 },
  ]);
});

test("active markers reconcile stale local nodes unless restoration is explicit", () => {
  const marker = core.nextDeletionMarker("gone", null, "2026-01-01T00:00:00.000Z");
  const local = [{ id: "gone" }, { id: "keep" }];
  assert.deepEqual(core.reconcileDeletions([marker], local, new Map()).removals, ["gone"]);
  assert.deepEqual(core.reconcileDeletions([marker], local, new Map([["gone", "2026-01-02T00:00:00.000Z"]])).removals, []);
  const superseded = core.nextRestorationMarker("gone", marker, "2026-01-02T00:00:00.000Z");
  assert.deepEqual(core.reconcileDeletions([superseded], local, new Map()).removals, []);
});

test("field-aware planning blocks ordinary writes under active markers but allows restoration", () => {
  const stamp = "2026-01-01T00:00:00.000Z";
  const base = core.stampFields(null, {
    id: "n", title: "n", type: "movie", content: "", createdAt: stamp,
    updatedAt: stamp, tags: [], links: [], meta: { status: "Watching", rating: 4 },
  }, stamp);
  const edited = core.stampFields(base, {
    ...base, meta: { ...base.meta, rating: 8 }, updatedAt: "2026-01-02T00:00:00.000Z",
  }, "2026-01-02T00:00:00.000Z");
  const remote = new Map([["n", base]]);
  assert.equal(core.planLocalWrites([edited], remote).length, 1);
  assert.equal(core.planLocalWrites([edited], remote, { blocked: new Set(["n"]) }).length, 0);
  assert.equal(core.planLocalWrites([edited], remote, {
    blocked: new Set(["n"]),
    restorations: new Map([["n", "2026-01-02T00:00:00.000Z"]]),
  }).length, 1);
});

test("store save tracks field stamps and advances only changed fields", async () => {
  const first = store.save({
    id: "fm-node", title: "FM Node", content: "hello",
    meta: { status: "Watching", rating: 4 },
  });
  assert.ok(first.fm["meta.rating"]);
  const statusStamp = first.fm["meta.status"];
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = store.save({
    id: "fm-node", title: "FM Node", content: "hello",
    meta: { status: "Watching", rating: 8 },
  });
  assert.equal(second.meta.rating, 8);
  assert.equal(second.fm["meta.status"], statusStamp);
  assert.ok(Date.parse(second.fm["meta.rating"]) > Date.parse(first.fm["meta.rating"]));
});

test("durable restoration intent survives reload and rollback", async () => {
  const saved = store.save({
    id: "restore-node", title: "Restore Node", type: "movie",
    meta: { status: "Watching", rating: 4 },
  });
  const backup = JSON.parse(JSON.stringify(store.exportData()));
  store.remove(saved.id);
  assert.equal(store.get(saved.id), null);
  const only = backup.nodes.filter(node => node.id === saved.id);
  store.importData({ nodes: only, settings: backup.settings }, { mode: "merge" });
  assert.ok(store.get(saved.id));
  assert.equal(store.isRestoring(saved.id), true);
  const persisted = JSON.parse(disk.get("sb:v1:restorations"));
  assert.equal(typeof persisted[saved.id], "string");
  assert.equal(store.save({ id: "restore-fail", title: "Restore Fail" }).id, "restore-fail");

  const before = new Map(disk);
  const original = globalThis.localStorage.setItem;
  globalThis.localStorage.setItem = (key, value) => {
    if (key === "sb:v1:nodes") throw Error("quota");
    return original(key, value);
  };
  try {
    assert.throws(() => store.importData([{ id: "new-node", title: "New" }]), /import cancelled/);
  } finally {
    globalThis.localStorage.setItem = original;
  }
  assert.deepEqual(new Map(disk), before);
});

test("active marker removes local node and refuses ordinary save until superseded", () => {
  const node = store.save({ id: "marked", title: "Marked", type: "movie", meta: { status: "Watching" } });
  assert.ok(node);
  const marker = core.nextDeletionMarker("marked", null, "2026-01-03T00:00:00.000Z");
  store.applyDeletionMarkers([marker]);
  assert.equal(store.get("marked"), null);
  assert.equal(store.save({ id: "marked", title: "Ordinary edit" }), null);
  const restored = core.nextRestorationMarker("marked", marker, "2026-01-04T00:00:00.000Z");
  store.applyDeletionMarkers([restored]);
  assert.ok(store.save({ id: "marked", title: "After supersede" }));
  store.applyDeletionMarkers([]);
});

test("restoring with an active marker keeps the local node for transactional supersede", () => {
  const saved = store.save({ id: "restore-active", title: "Restore Active", meta: { rating: 1 } });
  store.remove(saved.id);
  const marker = core.nextDeletionMarker(saved.id, null, "2026-01-05T00:00:00.000Z");
  store.applyDeletionMarkers([marker]);
  assert.equal(store.get(saved.id), null);
  // An intentional import records durable intent and brings the node back.
  const backup = store.exportData();
  store.importData({ nodes: [{ id: saved.id, title: "Restore Active", meta: { rating: 1 } }] }, { mode: "merge" });
  assert.equal(store.isRestoring(saved.id), true);
  assert.ok(store.get(saved.id));
  store.applyDeletionMarkers([marker]);
  assert.ok(store.get(saved.id));
  store.clearRestoration(saved.id);
  store.applyDeletionMarkers([marker]);
  assert.equal(store.get(saved.id), null);
  store.applyDeletionMarkers([]);
  assert.ok(backup);
});
