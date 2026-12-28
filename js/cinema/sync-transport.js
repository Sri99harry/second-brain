// One transport per authenticated V3 session. Listener observations never
// acknowledge a pending edit. Only an exact transaction result may do so.
import {auth,collection,db,doc,runTransaction} from "../firebase.js";
import {applyCinemaScope,captureCinemaSyncState,cinemaConflicts,get,inspectCinemaTransaction,retainCinemaConflict,retainUnresolvedCinema,
  isPendingDelete,restorationIntent,subscribeCinema,updateRequired} from "../store.js";
import {canonicalJSON} from "../sync-core.js";
import {cinemaIdentity,cloudPair,planCinemaPair,readCinemaPair} from "./cloud-contract.js";

const observed=op=>op.base?.opId===op.opId && op.base.rev===op.rev;
const equal=(a,b)=>canonicalJSON(a)===canonicalJSON(b);
const sameHead=(a,b)=>a.opId===b.opId && a.rev===b.rev && equal(a.record,b.record) && equal(a.marker,b.marker);
const streams=["cinemaRecords","cinemaMarkers"];

function attached(scope,op) {
  const v=op.record?.meta.value;
  const refs=[scope,v,...(op.record?.type==="cinema_character" ? v.portrayals : [])];
  return refs.every(ref=>{
    if (!ref?.titleId) return true;
    const title=get(ref.titleId);
    return title && ["movie","series"].includes(title.type) && title.createdAt===ref.titleCreatedAt &&
      !isPendingDelete(title.id) && !restorationIntent(title.id);
  });
}

export function cinemaTransport(uid,settlement,current,wake) {
  const views=new Map();
  let dirty=true, attention=false;
  const ref=name=>collection(db,"users",uid,name);
  const owner=()=>current() && auth.currentUser?.uid===uid && !updateRequired();
  function changed() {
    dirty=true;
    if (owner()) wake();
  }
  const unsubscribe=subscribeCinema(changed);

  // Normal dispatch and restart use the same transaction. Never conclude
  // success from absence. An exact before image permits only the identical
  // CAS and single-use operation ID, even if the first commit arrives late.
  async function transact(op,scope,id,guard,arm,matches) {
    const refs=streams.map(name=>doc(ref(name),id));
    guard();
    const pin=inspectCinemaTransaction(uid,op.id);
    if (!equal(pin.operation,op)) return false;
    async function attempt(tx,denial) {
      guard();
      const snaps=await Promise.all(refs.map(r=>tx.get(r)));
      if (snaps.some(s=>s.metadata.fromCache || s.metadata.hasPendingWrites))
        throw Error("Unconfirmed Cinema pair");
      const before=snaps.map(s=>s.exists()?s.data():null);
      const remote=await readCinemaPair(uid,id,before);
      const action=planCinemaPair(uid,op,remote);
      if (action==="unchanged") {
        if (matches && !await matches(before)) return null;
        return {result:remote};
      }
      // S3 may reject the losing write during rule evaluation before the
      // SDK sees a retryable CAS failure. Only a new authorized read of an
      // actual competing head can turn that denial into a local conflict.
      if (denial && !(remote && remote.opId!==op.opId && action==="conflict")) throw denial;
      if (observed(op) || !["create","update","delete"].includes(action))
        return {conflict:remote};
      const pair=await cloudPair(op,uid);
      const proposed=await readCinemaPair(uid,id,pair);
      guard();
      if (matches) {
        if (!await matches(pair,before)) return null;
      } else await arm(...before,...pair);
      guard();
      if (!equal(inspectCinemaTransaction(uid,op.id).operation,op)) throw Error("Cinema edit changed");
      tx.set(doc(ref("cinemaUsed"),op.opId),{id,rev:op.rev,kind:op.kind});
      if (pair[0]) tx.set(refs[0],pair[0]);
      else {
        tx.delete(refs[0]);
        tx.set(refs[1],pair[1]);
      }
      return {result:proposed};
    }
    let outcome;
    try { outcome=await runTransaction(db,tx=>attempt(tx)); }
    catch (error) {
      if (error.code!=="permission-denied") throw error;
      guard();
      outcome=await runTransaction(db,tx=>attempt(tx,error));
    }
    guard();
    if (!outcome?.result) {
      if (outcome?.conflict) {
        if (!matches && !observed(op) && !cinemaConflicts(uid).has(op.id)) retainCinemaConflict(op,outcome.conflict);
        else retainUnresolvedCinema(uid,[outcome.conflict]);
      }
      return false;
    }
    const {result}=outcome;
    if (result.rev!==op.rev || result.opId!==op.opId ||
        pin.assess({...result,fromCache:false,hasPendingWrites:false})!=="matches" ||
        !applyCinemaScope(scope,[result])) throw Error("Unconfirmed Cinema acknowledgement");
    return true;
  }

  async function resume(valid) {
    const current=()=>owner() && valid();
    return settlement.resumeCinema(uid,current,async (flight,guard,matches)=>{
      const op=captureCinemaSyncState(uid).operations.find(o=>o.opId===flight.opId);
      if (!op || op.kind!==flight.kind || (flight.localId && flight.localId!==op.id)) return false;
      const {scope}=cinemaIdentity(op.id,uid);
      if (!attached(scope,op)) return false;
      const pair=await cloudPair(op,uid);
      if ((pair[0]??pair[1]).id!==flight.id) return false;
      const done=await transact(op,scope,flight.id,guard,null,matches);
      if (done) dirty=true;
      return done;
    });
  }

  async function upload(op,scope,guard) {
    if (!attached(scope,op) || (op.kind==="delete" && !op.base)) return false;
    const pair=await cloudPair(op,uid);
    const id=(pair[0]??pair[1]).id;
    guard();
    return settlement.dispatch(uid,{route:"cinema-v1",id,localId:op.id,kind:op.kind,opId:op.opId},
      arm=>transact(op,scope,id,guard,arm));
  }

  async function flush(valid) {
    function guard() {
      if (!owner() || !valid() || settlement.suspended(uid)) throw Error("Cinema synchronization paused");
    }
    guard();
    dirty=false;
    attention=false;
    const [live,markers]=streams.map(name=>views.get(name));
    const remote=[];
    for (const id of new Set([...live.keys(),...markers.keys()])) {
      try {
        remote.push(await readCinemaPair(uid,id,[live.get(id)??null,markers.get(id)??null]));
      } catch { attention=true; }
    }
    guard();
    if (dirty) return;
    const {operations,legacy}=captureCinemaSyncState(uid);
    const conflicts=cinemaConflicts(uid);
    if (legacy.length || conflicts.size) attention=true;
    const local=new Map(operations.map(op=>[op.id,op]));
    const unversioned=new Map(legacy.map(row=>[row.id,row]));
    const groups=new Map();
    const unresolved=[];
    for (const op of remote) {
      const prior=local.get(op.id);
      if (prior && sameHead(prior,op)) continue;
      if (conflicts.has(op.id)) {
        if (!equal(conflicts.get(op.id).remote,op)) unresolved.push(op);
        continue;
      }
      // Only a transaction can settle a pending head. Its exact base may be
      // visible while the pending update or delete is still waiting to send.
      if (prior && !observed(prior)) {
        if (prior.base?.opId!==op.opId || prior.base.rev!==op.rev) unresolved.push(op);
        continue;
      }
      const {scope}=cinemaIdentity(op.id,uid);
      const legacyRow=unversioned.get(op.id);
      // A skipped predecessor or a legacy row cannot establish ancestry.
      // Keep it untouched without blocking independent rows in this scope.
      if (legacyRow) {
        if (!op.record || !equal(legacyRow.meta.value,op.record.meta.value)) unresolved.push(op);
        continue;
      }
      if ((prior && planCinemaPair(uid,prior,op)==="conflict") || !attached(scope,op) ||
          (prior && !attached(scope,prior))) {
        unresolved.push(op);
        continue;
      }
      const key=canonicalJSON(scope);
      if (!groups.has(key)) groups.set(key,{scope,rows:[]});
      groups.get(key).rows.push(op);
    }
    for (const {scope,rows} of groups.values()) {
      guard();
      try { if (!applyCinemaScope(scope,rows)) unresolved.push(...rows); }
      catch { unresolved.push(...rows); }
    }
    guard();
    retainUnresolvedCinema(uid,unresolved);
    if (unresolved.length) attention=true;
    for (const op of operations) {
      if (observed(op) || conflicts.has(op.id)) continue;
      guard();
      try {
        const {scope,sourceId}=cinemaIdentity(op.id,uid);
        if (/[\x00-\x1f]/.test(sourceId) || op.record?.meta.value?.portrayals?.length>3 ||
            !await upload(op,scope,guard)) attention=true;
      } catch (error) {
        attention=true;
        if (error.code || settlement.suspended(uid)) throw error;
      }
    }
  }

  return {streams,ref,flush,resume,
    ready:name=>views.has(name),
    receive(name,snapshot) {
      if (!owner() || snapshot.metadata.fromCache!==false || snapshot.metadata.hasPendingWrites!==false) return;
      views.set(name,new Map(snapshot.docs.map(d=>[d.id,d.data()])));
      changed();
    },
    invalidate() { views.clear(); dirty=true; },
    retryParents() { if (attention) dirty=true; },
    stop:unsubscribe,
    get dirty() { return dirty; },
    get attention() { return attention; }
  };
}
