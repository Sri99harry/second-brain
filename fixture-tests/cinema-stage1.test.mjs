// Run with node --test tests/cinema-stage1.test.mjs (Node 24).
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const disk = new Map([["sb:v1:seeded", "1"]]);
Object.defineProperty(globalThis, "localStorage", { value: {
  getItem: key => disk.get(key) ?? null,
  setItem: (key, value) => disk.set(key, value),
  removeItem: key => disk.delete(key),
} });
const store = await import("../js/store.js");
const { openDetail, closeDetail } = await import("../js/views/media-detail.js");
const { cinemaPanel, editorCinemaSection, readCinemaMeta } = await import("../js/views/cinema-panel.js");
const { cinemaBucketKeys, CINEMA_STATUS } = await import("../js/catalog.js");
const { movieMeta } = await import("../js/media.js");
const film = (id, status = "Watching") => ({ id, type: "series", title: id, meta: { status } });

// Exercise the installed change handler, including its closure over the open record.
function sheet(id) {
  let change;
  globalThis.document = {
    body: { appendChild() {}, style: {} },
    getElementById() {}, addEventListener() {}, removeEventListener() {},
    createElement: () => ({
      remove() {},
      querySelector: () => ({ querySelector: () => null }),
      addEventListener(name, fn) { if (name === "change") change = fn; },
    }),
  };
  assert.ok(openDetail(id));
  return (detailField, value) => change({ target: { closest: () => ({ dataset: { detailField }, value }) } });
}

test("detail edits preserve both fields, intervening edits and deletions", t => {
  store.save(film("quick"));
  const edit = sheet("quick");
  t.after(closeDetail);
  edit("status", "Done");
  store.save({ id: "quick", title: "Renamed", content: "Review", meta: { status: "Done", seasons: 4 } });
  edit("rating", "9");
  store.boot();
  const saved = store.get("quick");
  assert.equal(saved.meta.status, "Done");
  assert.equal(saved.meta.seasons, 4);
  assert.equal(saved.title, "Renamed");
  assert.equal(saved.content, "Review");
  edit("status", "In progress");
  assert.deepEqual(store.get("quick").meta, { status: "In progress", seasons: 4, rating: 9, ratingLabel: "9/10" });
  edit("rating", "");
  assert.equal(store.get("quick").meta.rating, 0);
  assert.equal(store.get("quick").meta.status, "In progress");
  store.remove("quick");
  edit("rating", "8");
  assert.equal(store.get("quick"), null);
});

test("reader and editor preserve imported, custom and legacy statuses", () => {
  for (const status of ["Completed", "Watching now", "On Hold", "Dropped", "Finished", "Custom & pending", "Not started", "Done"]) {
    const node = film("import", status);
    for (const render of [cinemaPanel, editorCinemaSection]) {
      const selected = render(node).match(/<option value="([^"]*)" selected>/)?.[1];
      assert.equal(selected, status.replace("&", "&amp;"));
    }
    const view = { querySelector: key => key === "#ed-c-status" ? { value: status } : null };
    assert.equal(readCinemaMeta(view).status, status);
  }
});

test("unchanged form preserves the latest status while an explicit selection wins", () => {
  const original = store.save(film("form", "Watching now"));
  const field = { value: "Watching now" };
  const view = { querySelector: key => key === "#ed-c-status" ? field : null };
  store.save({ id: original.id, meta: { status: "Completed" } });
  assert.equal(readCinemaMeta(view, original).status, "Completed");
  field.value = "Yet to Watch";
  assert.equal(readCinemaMeta(view, original).status, "Yet to Watch");
});

test("new titles default to Yet to Watch and legacy titles stay on the same shelf", () => {
  assert.equal(movieMeta({}).status, "Yet to Watch");
  assert.ok(CINEMA_STATUS.includes("Yet to Watch"));
  assert.match(editorCinemaSection(film("new", "")), /value="Yet to Watch" selected/);
  for (const status of ["Not started", "Yet to Watch"]) {
    assert.deepEqual(cinemaBucketKeys(film("x", status)), ["todo"]);
  }
});

for (const mode of ["replace", "merge"]) {
  test(mode + " cancels only restored deletions in memory and on disk", () => {
    const id = mode + "-restored";
    const keep = mode + "-deleted";
    const omitted = mode + "-omitted";
    for (const key of [id, keep, omitted]) store.save(film(key));
    store.remove(id);
    store.remove(keep);
    store.importData({ nodes: [film(id, "Completed")] }, { mode });
    store.boot();
    assert.equal(store.get(id).meta.status, "Completed");
    for (const queue of [store.pendingDeletes(), JSON.parse(disk.get("sb:v1:deleted"))]) {
      assert.ok(!queue.includes(id));
      assert.ok(queue.includes(keep));
      assert.equal(queue.includes(omitted), mode === "replace");
    }
  });
}

test("a failed queue write aborts restore before publishing the replacement", t => {
  const original = store.save(film("original"));
  const queue = store.pendingDeletes();
  t.mock.method(localStorage, "setItem", () => { throw Error("blocked"); });
  assert.throws(() => store.importData([film("replacement")]), /import cancelled/);
  assert.equal(store.get(original.id), original);
  assert.equal(store.get("replacement"), null);
  assert.deepEqual(store.pendingDeletes(), queue);
});

test("restore during a sync flush cancels queued deletes and survives the local removal echo", async t => {
  // Substitute the entire Firebase module before loading sync. No SDK or network.
  const hooks = registerHooks({
    load(url, context, next) {
      if (url !== new URL("../js/firebase.js", import.meta.url).href) return next(url, context);
      return { shortCircuit: true, format: "module", source: `
        export const configured=true, db={}, getDocs=null, getDocsFromServer=null, writeBatch=null;
        export const nodesCollection=u=>u, nodeDocument=(u,id)=>id;
        export const deletionsCollection=u=>({ kind:"deletions", uid:u });
        export const deletionDocument=(u,id)=>({ kind:"deletion", id });
        export const onSnapshot=(ref,opts,fn)=>{
          const empty={ metadata:{fromCache:false,hasPendingWrites:false}, docs:[], docChanges:()=>[] };
          if(ref && ref.kind==="deletions"){ globalThis.deletionSnapshot=fn; fn(empty); }
          else { globalThis.snapshot=fn; fn(empty); }
          return ()=>{};
        };
        export const deleteDoc=id=>globalThis.fakeDelete(id);
        export const setDoc=async(id,data)=>globalThis.writes.set(id,data);
        export const runTransaction=async (_db, fn)=>{
          const pending=[];
          const tx={
            async get(ref){
              if(ref && ref.kind==="deletion"){
                const marker=globalThis.__markers.get(ref.id) ?? null;
                return { exists:()=>Boolean(marker), data:()=>marker };
              }
              const node = globalThis.writes.get(ref);
              return { exists:()=>!!node, data:()=>node };
            },
            set(ref,data){
              if(ref && ref.kind==="deletion"){ globalThis.__markers.set(ref.id,data); return; }
              pending.push(globalThis.writes.set(ref,data));
            },
            delete(ref){
              if(ref && ref.kind==="deletion"){ globalThis.__markers.delete(ref.id); return; }
              pending.push(globalThis.fakeDelete(ref));
            },
          };
          const result=await fn(tx);
          await Promise.all(pending);
          return result;
        };
      ` };
    },
  });
  t.after(() => hooks.deregister());
  globalThis.window = new EventTarget();
  disk.set("sb:v1:sync-owner", "fixture");
  const sync = await import("../js/sync.js");
  t.after(sync.stopSync);
  for (const id of store.pendingDeletes()) store.dropTombstone(id);
  const restored = [film("first"), film("second")];
  for (const node of restored) { store.save(node); store.remove(node.id); }
  const calls = [];
  globalThis.__markers = new Map();
  globalThis.writes = new Map();
  globalThis.fakeDelete = async id => {
    calls.push(id);
    globalThis.writes.delete(id);
    if (id !== "first") return;
    store.importData(restored, { mode: "merge" });
    globalThis.snapshot({ metadata: {}, docChanges: () => [
      { type: "removed", doc: { id, data: () => ({}) } },
    ] });
  };
  const timer = t.mock.method(globalThis, "setTimeout", fn => fn);
  await sync.startSync({ uid: "fixture" });
  await timer.mock.calls[0].result();
  assert.deepEqual(calls, ["first"]);
  assert.ok(store.get("first"));
  assert.ok(store.get("second"));
  assert.deepEqual(store.pendingDeletes(), []);
  await timer.mock.calls.at(-1).result();
  for (const node of restored) {
    assert.equal(globalThis.writes.get(node.id).deleted, false);
    assert.deepEqual(globalThis.writes.get(node.id).meta, node.meta);
  }
  // A stale notification must survive a full verification against a live node.
  const removed = () => globalThis.snapshot({ metadata: {}, docChanges: () => [
    { type: "removed", doc: { id: "first", data: () => ({}) } },
  ] });
  removed();
  assert.ok(store.get("first"));
  await timer.mock.calls.at(-1).result();
  assert.ok(store.get("first"));
  assert.equal(sync.syncStatus(), "synced");
  assert.equal(globalThis.writes.delete("first"), true);
  // A later, independent deletion from another device still takes effect.
  globalThis.snapshot({ metadata: {}, docChanges: () => [
    { type: "removed", doc: { id: "first", data: () => ({}) } },
  ] });
  assert.equal(sync.syncStatus(), "syncing");
  await timer.mock.calls.at(-1).result();
  assert.equal(store.get("first"), null);
  assert.ok(store.get("second"));
  assert.equal(globalThis.writes.has("first"), false);
  assert.equal(JSON.parse(disk.get("sb:v1:nodes")).some(n => n.id === "first"), false);
  assert.equal(sync.syncStatus(), "synced");
});
