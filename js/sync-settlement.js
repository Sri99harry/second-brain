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
      // Only a pinned Cinema dispatch may resume its own automatic pause
      // across restart. Never adopt an independent suspension by reason.
      if (value.route==="cinema-v1" && value.localId) {
        value.pauseToken=uuid();
        if (storage.getItem(pausePrefix(uid)+flightId)!==null) throw Error("Duplicate flight identity");
      }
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
          else if (value.pauseToken) {
            const pauseKey=pausePrefix(uid)+flightId;
            if (storage.getItem(pauseKey)===null)
              durable(pauseKey,cinemaPause(value));
          } else pause(uid, "ambiguous");
        }
        throw error;
      } finally { inFlight.delete(flightId); }
    });
  }
  function cinemaPause(flight) {
    return {version:1,uid:flight.uid,id:flight.flightId,token:flight.pauseToken,reason:"cinema-interrupted"};
  }
  // V3 serializes flushes. A mixed journal, an unbound pause or multiple
  // flights requires review. A crash can also leave a flight without a pause.
  function cinemaFlight(uid) {
    const flights=entries(uid);
    if (flights.length!==1) return null;
    const {key,value}=flights[0];
    if (value.route!=="cinema-v1" || !value.opId || key!==flightPrefix(uid)+value.flightId) return null;
    const pauses=suspensions(uid);
    const pauseKey=pausePrefix(uid)+value.flightId;
    if (pauses.length && !(pauses.length===1 && pauses[0]===value.flightId && value.pauseToken &&
        storage.getItem(pauseKey)===JSON.stringify(cinemaPause(value)))) return null;
    return {key,value,pauseKey};
  }
  async function resumeCinema(uid,current,resolve) {
    return locks.request(lockName(uid),{mode:"exclusive",ifAvailable:true},async lock=>{
      if (!lock || !current()) return false;
      const flight=cinemaFlight(uid);
      if (!flight) return false;
      const {key,value,pauseKey}=flight;
      const original=JSON.stringify(value);
      function guard() {
        if (!current() || !cinemaFlight(uid) || storage.getItem(key)!==original)
          throw Error("Cinema dispatch changed");
      }
      // No armed candidate means the SDK was never authorized to write.
      // Otherwise both a confirmed result and any retry must be pinned.
      if (value.candidates.length) {
        let verified=false;
        const digest=pair=>Promise.all(pair.map(v=>fingerprint(v??null)));
        const same=(a,b)=>Array.isArray(a) && a.length===2 && a[0]===b[0] && a[1]===b[1];
        const matches=async (after,before)=>{
          const target=await digest(after);
          const prior=before && await digest(before);
          guard();
          verified=value.candidates.every(c=>same(c.after,target) && !same(c.before,target)
            && (!prior || same(c.before,prior)));
          return verified;
        };
        if (!await resolve(value,guard,matches) || !verified) return false;
      }
      guard();
      if (storage.getItem(pauseKey)!==null) {
        remove(pauseKey);
        if (storage.getItem(pauseKey)!==null) throw Error("Cinema pause not released");
      }
      guard();
      remove(key);
      return storage.getItem(key)===null && !suspended(uid);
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
    hasCinemaFlight:uid=>!!cinemaFlight(uid),
    hasCinemaEvidence:uid=>entries(uid).some(({value})=>value.route==="cinema-v1"), resumeCinema,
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
