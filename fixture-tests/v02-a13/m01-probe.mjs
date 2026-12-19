// Browser module. Use the same SDK, demo project and emulator authentication as A13.
import { db, login, nodeDocument, deletionDocument } from "/adapter.mjs";
import { doc, collection, getDocFromServer, getDocsFromServer, onSnapshot,
  setDoc, deleteDoc, writeBatch } from "/sdk/firebase-firestore.js";
import { watchCompatibility } from "/js/version-check.js";

const policy = doc(db, "appMeta", "compatibility");
const time = "2026-01-01T00:00:00.000Z";
const tracked = { id: "tracked", type: "note", title: "Synthetic", content: "",
  createdAt: time, updatedAt: time, tags: [], links: [], meta: { schemaVersion: 1 },
  rev: 1, fm: { title: time }, fr: { title: 1 } };
let uid;
function check(ok) { if (!ok) throw Error("Unexpected emulator result"); }
async function denied(action) {
  try { await action(); }
  catch (error) { check(error.code === "permission-denied"); return; }
  throw Error("Unexpected permission");
}
const events = [];
let status;
export async function access() {
  await denied(() => getDocFromServer(policy));
  uid = (await login("stage8h")).uid;
  check((await getDocFromServer(policy)).data().minClientVersion === 75);
  await denied(() => getDocsFromServer(collection(db, "appMeta")));
  await denied(() => setDoc(policy, { minClientVersion: 1 }));
  watchCompatibility({
    listen: (next, error) => onSnapshot(policy, { includeMetadataChanges: true }, next, error),
    start: () => events.push("start"), pause: () => events.push("pause"),
    report: value => { status = value; }
  });
  return uid;
}
export function observed(expected, history) {
  return status === expected && events.join(",") === history;
}
function remove(id) {
  const batch = writeBatch(db);
  batch.delete(nodeDocument(uid, id));
  batch.set(deletionDocument(uid, id), {
    id, state: "deleted", deletedAt: time, updatedAt: time, supersededAt: null,
    revisions: [{ action: "deleted", at: time, opId: "stage8h-delete-" + id }]
  });
  return batch.commit();
}
export async function writes() {
  const ref = nodeDocument(uid, tracked.id);
  await setDoc(ref, tracked);
  const update = { ...tracked, title: "Updated", rev: 2, fr: { title: 2 } };
  await setDoc(ref, update);
  const { rev, ...legacy } = tracked;
  await denied(() => setDoc(nodeDocument(uid, "legacy"), { ...legacy, id: "legacy" }));
  for (const change of [{ rev: 1 }, { fm: {} }, { fr: {} }, { meta: {} },
    { type: "cinema_rating" }, { meta: { schemaVersion: 2 } }, { schemaVersion: 2 }]) {
    await denied(() => setDoc(ref, { ...update, ...change }));
  }
  await denied(() => deleteDoc(ref));
  const saved = (await getDocFromServer(ref)).data();
  check(saved.rev === 2 && saved.title === update.title && saved.fr.title === 2 &&
    saved.fm.title === time && saved.meta.schemaVersion === 1);
}
export async function upgradeLegacy() {
  const ref = nodeDocument(uid, "old");
  check(!("rev" in (await getDocFromServer(ref)).data()));
  const upgraded = { ...tracked, id: "old", schemaVersion: 1 };
  await setDoc(ref, upgraded);
  const { schemaVersion, ...stripped } = upgraded;
  await denied(() => setDoc(ref, stripped));
  const saved = (await getDocFromServer(ref)).data();
  check(saved.schemaVersion === 1 && saved.rev === 1 && saved.fr.title === 1);
}
export async function protectFuture() {
  for (const id of ["future", "newSchema"]) {
    const ref = nodeDocument(uid, id);
    const before = (await getDocFromServer(ref)).data();
    check(id === "future" ? before.type === "cinema_rating" : before.meta.schemaVersion === 2);
    await denied(() => setDoc(ref, { ...tracked, id, rev: 3 }));
    await denied(() => remove(id));
    check(!(await getDocFromServer(deletionDocument(uid, id))).exists());
    const after = (await getDocFromServer(ref)).data();
    check(after.type === before.type && after.meta.schemaVersion === before.meta.schemaVersion &&
      after.rev === before.rev);
  }
  await remove("tracked"); // Same valid marker transition on a supported record.
  check(!(await getDocFromServer(nodeDocument(uid, "tracked"))).exists());
  check((await getDocFromServer(deletionDocument(uid, "tracked"))).data().state === "deleted");
}
