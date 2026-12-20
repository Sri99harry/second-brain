// Browser fixture only. The underlying adapter connects exclusively to emulators.
export * from "/adapter.mjs";
import {onSnapshot as listen, runTransaction as sdkTransaction} from "/adapter.mjs";
let loseAck = false, lost = false;
let interruptBeforeCommit = false;
export function interruptNextCommit() { interruptBeforeCommit=true; }
export function loseNextWriteAck() { loseAck = true; lost = false; }
export function ackLost() { return lost; }
export async function runTransaction(db, callback) {
  let wrote = false;
  const result = await sdkTransaction(db, async tx => {
    const value=await callback({
    get: (...args) => tx.get(...args),
    set: (...args) => { wrote = true; return tx.set(...args); },
    delete: (...args) => { wrote = true; return tx.delete(...args); }
    });
    if (wrote && interruptBeforeCommit) {
      interruptBeforeCommit=false;
      throw Object.assign(Error("Synthetic interruption before commit"),{code:"unavailable"});
    }
    return value;
  });
  if (wrote && loseAck) {
    loseAck = false; lost = true;
    throw Object.assign(Error("Synthetic lost acknowledgement"), {code:"unavailable"});
  }
  return result;
}
const active = new Map(), maximum = new Map(), old = new Map();
export function onSnapshot(ref, options, next, fail) {
  const kind = ref.id;
  const stream = {fail, last: null};
  const set = active.get(kind) ?? new Set();
  active.set(kind, set);
  set.add(stream);
  maximum.set(kind, Math.max(maximum.get(kind) ?? 0, set.size));
  const stop = listen(ref, options, snap => { stream.last = snap; next(snap); }, fail);
  return () => {
    old.set(kind, {next, last: stream.last});
    set.delete(stream);
    stop();
  };
}
export function injectFailure(kind) {
  const stream = [...(active.get(kind) ?? [])][0];
  if (!stream) throw Error("Missing listener");
  stream.fail({code: "unavailable"});
}
export function replayOld(kind) {
  const stream = old.get(kind);
  if (!stream?.last) throw Error("Missing previous snapshot");
  stream.next(stream.last);
}
export function subscriptions() {
  return ["nodes", "deletions"].map(k => [active.get(k)?.size ?? 0, maximum.get(k) ?? 0]);
}

export const signOut = () => { throw Error('Fixture sign-out is disabled'); };
