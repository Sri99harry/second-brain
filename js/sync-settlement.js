// Suspension requests have independent durable identities. Only the holder
// of the matching request ID can release that request after settlement.
export function createSettlement({storage, write, remove, owns, locks, fingerprint, uuid, route="nodes"}) {
  const flightPrefix = uid => "sb:v1:sync-flight:" + encodeURIComponent(uid) + ":";
  const pausePrefix = uid => "sb:v1:sync-suspension:" + encodeURIComponent(uid) + ":";
  const legacyKey = uid => "sb:v1:sync-paused:" + encodeURIComponent(uid);
  const lockName = uid => "second-brain-sync-dispatch-v1:" + encodeURIComponent(uid);
  const inFlight = new Map();
  const automatic = new Map();
  function owner(uid) {
    if (typeof uid !== "string" || !uid || !owns(uid)) throw Error("Account ownership changed");
  }
  function keys(prefix) {
    if (!Number.isSafeInteger(storage.length)) throw Error("Storage enumeration unavailable");
    const result = [];
    for (let i=0; i<storage.length; i++) {
      const key = storage.key(i);
      if (key === null) throw Error("Storage enumeration failed");
      if (key.startsWith(prefix)) result.push(key);
    }
    return result;
  }
  function entries(uid) {
    owner(uid);
    return keys(flightPrefix(uid)).map(key => {
      const value = JSON.parse(storage.getItem(key));
      if (!value || value.version !== 1 || value.uid !== uid || !key.endsWith(":" + value.flightId)
          || !Array.isArray(value.candidates)) throw Error("Invalid dispatch evidence");
      return {key,value};
    });
  }
  function suspensions(uid) {
    owner(uid);
    const ids = keys(pausePrefix(uid)).map(key => {
      const v = JSON.parse(storage.getItem(key));
      if (!v || v.uid !== uid || !v.id || key !== pausePrefix(uid) + v.id)
        throw Error("Invalid suspension evidence");
      return v.id;
    });
    if (storage.getItem(legacyKey(uid)) !== null) ids.push("legacy");
    return ids;
  }
  function durable(key, value) {
    const text = JSON.stringify(value);
    write(key, text);
    if (storage.getItem(key) !== text) throw Error("Evidence not durable");
  }
  function pause(uid, reason = "requested") {
    owner(uid);
    const id = uuid(), token = uuid(), key = pausePrefix(uid) + id;
    if (storage.getItem(key) !== null) throw Error("Duplicate suspension identity");
    durable(key, {version:1, uid, id, token, reason});
    const authority = {id, token};
    if (reason === "ambiguous" || reason === "startup-reconciliation")
      automatic.set(id, {uid, authority});
    return authority;
  }
  function suspended(uid) { return suspensions(uid).length > 0; }
  async function dispatch(uid, details, execute) {
    owner(uid);
    if (!locks?.request) throw Error("Dispatch coordination unavailable");
    return locks.request(lockName(uid), {mode:"shared", ifAvailable:true}, async lock => {
      owner(uid);
      if (!lock || suspended(uid)) throw Error("Synchronization suspended");
      if (entries(uid).some(e => e.value.id === details.id)) throw Error("Unresolved dispatch for this record");
      const flightId = uuid(), key = flightPrefix(uid) + flightId;
      const value = {version:1, uid, flightId, ...details, candidates:[]};
      if (route !== "nodes") value.route = route;
      durable(key, value);
      const arm = async (bn,bm,an,am) => {
        const [a,b,c,d] = await Promise.all([bn,bm,an,am].map(v => fingerprint(v ?? null)));
        owner(uid);
        if (suspended(uid)) throw Error("Synchronization suspended");
        const candidate = {before:[a,b], after:[c,d]};
        if (!value.candidates.some(x => JSON.stringify(x) === JSON.stringify(candidate))) {
          if (value.candidates.length >= 20) throw Error("Dispatch evidence limit reached");
          value.candidates.push(candidate);
          durable(key, value);
        }
      };
      const promise = Promise.resolve().then(() => execute(arm));
      inFlight.set(flightId, {uid,promise});
      try {
        const result = await promise;
        if (owns(uid)) remove(key);
        return result;
      } catch (error) {
        if (owns(uid)) {
          if (!value.candidates.length) remove(key);
          else pause(uid, "ambiguous");
        }
        throw error;
      } finally { inFlight.delete(flightId); }
    });
  }
  // Validation and release run under the same exclusive dispatch lock.
  // New requests use separate keys and can never be erased by this release.
  async function reconcile(uid, readPair, releaseId = null) {
    owner(uid);
    if (!suspended(uid)) throw Error("Suspend before reconciliation");
    if (!locks?.request) throw Error("Dispatch coordination unavailable");
    return locks.request(lockName(uid), {mode:"exclusive", ifAvailable:true}, async lock => {
      if (!lock) return {settled:false, released:false, reason:"dispatch-active", unresolved:[]};
      owner(uid);
      const authorized = () => {
        if (!releaseId?.id || !releaseId?.token || releaseId.id === "legacy") return false;
        try {
          const record = JSON.parse(storage.getItem(pausePrefix(uid) + releaseId.id));
          return record?.uid === uid && record.id === releaseId.id && record.token === releaseId.token;
        } catch { return false; }
      };
      if (releaseId !== null && !authorized())
        return {settled:false, released:false, reason:"stale-suspension", unresolved:[]};
      const unresolved = [];
      for (const {key,value} of entries(uid)) {
        owner(uid);
        // Never reconcile a Cinema attempt by reading an unrelated node pair.
        if ((value.route ?? "nodes") !== route) { unresolved.push(value.flightId); continue; }
        if (!value.candidates.length) { remove(key); continue; }
        let pair;
        try { pair = await readPair(value.id); } catch {
          unresolved.push(value.flightId); continue;
        }
        const observed = await Promise.all(pair.map(v => fingerprint(v ?? null)));
        owner(uid);
        const same = (a,b) => a[0] === b[0] && a[1] === b[1];
        const matches = value.candidates.some(c => same(c.after, observed));
        const fenced = value.candidates.every(c => !same(c.before, observed));
        const identity = value.kind !== "delete" || !!value.opId &&
          Array.isArray(pair[1]?.revisions) && pair[1].revisions.some(r => r.opId === value.opId);
        if (matches && fenced && identity) remove(key);
        else unresolved.push(value.flightId);
      }
      owner(uid);
      if (unresolved.length || entries(uid).length)
        return {settled:false, released:false, reason:"outcome-unproven", unresolved};
      let released = false;
      if (releaseId !== null) {
        const key = pausePrefix(uid) + releaseId.id;
        // Recheck identity after asynchronous authoritative reads.
        if (!authorized())
          return {settled:false, released:false, reason:"stale-suspension", unresolved:[]};
        remove(key);
        if (storage.getItem(key) !== null) throw Error("Suspension release not durable");
        automatic.delete(releaseId.id);
        released = true;
      }
      const remaining = suspensions(uid);
      return {settled:true, released, remaining, reason:remaining.length ? "other-suspensions" : "settled", unresolved:[]};
    });
  }
  return {dispatch, pause, suspended, suspensions, reconcile,
    ownsSuspension(uid, authority) {
      owner(uid);
      if (!authority?.id || !authority?.token || authority.id === "legacy") return false;
      try {
        const value = JSON.parse(storage.getItem(pausePrefix(uid) + authority.id));
        return value?.uid === uid && value.id === authority.id && value.token === authority.token;
      } catch { return false; }
    },
    automaticAuthorities:uid => { owner(uid); return [...automatic.values()]
      .filter(v => v.uid === uid).map(v => ({...v.authority})); },
    active:uid => [...inFlight.values()].filter(f => f.uid === uid).length,
    hasEvidence:uid => entries(uid).length > 0,
    exportEvidence:uid => ({
      dispatches:entries(uid).map(({value:v}) => ({flightId:v.flightId, kind:v.kind, id:v.id,
        ...(v.route ? {route:v.route} : {}), ...(v.opId ? {opId:v.opId} : {}), candidates:v.candidates})),
      suspensionIds:suspensions(uid), activeDispatches:[...inFlight.values()].filter(f => f.uid === uid).length
    })};
}
export async function fingerprint(value, canonical) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical(value)));
  return [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2,"0")).join("");
}
