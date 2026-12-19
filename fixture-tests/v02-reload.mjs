import assert from "node:assert/strict";
import {parentPort,workerData as disk} from "node:worker_threads";
import {installTestLocks} from "./storage-lock-fixture.mjs";

installTestLocks();
Object.defineProperty(globalThis,"localStorage",{value:{
  get length() { return disk.size; },
  key: i => [...disk.keys()][i] ?? null,
  getItem: key => disk.get(key) ?? null,
  setItem: (key,value) => disk.set(key,value),
  removeItem: key => disk.delete(key)
}});
const store = await import("../js/store.js");
assert.ok((await store.authorizeLocalOwner({uid:"fixture"})).ok);
store.boot();
const book = store.get("book");
store.closeStore();
await store.waitForWriterRelease();
parentPort.postMessage(book);
