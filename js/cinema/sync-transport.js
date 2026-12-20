// One transport per authenticated V3 session. Listener observations never
// acknowledge a pending edit. Only an exact transaction result may do so.
import {auth,collection,db,doc,runTransaction} from "../firebase.js";
import {applyCinemaScope,captureCinemaSyncState,get,inspectCinemaTransaction,
  isPendingDelete,restorationIntent,subscribeCinema,updateRequired} from "../store.js";
import {canonicalJSON} from "../sync-core.js";
import {cinemaIdentity,cloudPair,planCinemaPair,readCinemaPair} from "./cloud-contract.js";

const observed=op=>op.base?.opId===op.opId && op.base.rev===op.rev;
const equal=(a,b)=>canonicalJSON(a)===canonicalJSON(b);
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

  async function upload(op,scope,guard) {
    if (!attached(scope,op) || (op.kind==="delete" && !op.base)) return false;
    const pair=await cloudPair(op,uid);
    const id=(pair[0]??pair[1]).id;
    const refs=streams.map(name=>doc(ref(name),id));
    guard();
    const pin=inspectCinemaTransaction(uid,op.id);
    if (!equal(pin.operation,op)) return false;
    return settlement.dispatch(uid,{route:"cinema-v1",id,kind:op.kind,opId:op.opId},async arm=>{
      const result=await runTransaction(db,async tx=>{
        guard();
        const snaps=await Promise.all(refs.map(r=>tx.get(r)));
        if (snaps.some(s=>s.metadata.fromCache || s.metadata.hasPendingWrites))
          throw Error("Unconfirmed Cinema pair");
        const before=snaps.map(s=>s.exists()?s.data():null);
        const remote=await readCinemaPair(uid,id,before);
        const action=planCinemaPair(uid,op,remote);
        if (action==="unchanged") return remote;
        if (!["create","update","delete"].includes(action)) return null;
        const proposed=await readCinemaPair(uid,id,pair);
        guard();
        await arm(...before,...pair);
        guard();
        if (!equal(inspectCinemaTransaction(uid,op.id).operation,op)) throw Error("Cinema edit changed");
        tx.set(doc(ref("cinemaUsed"),op.opId),{id,rev:op.rev,kind:op.kind});
        if (pair[0]) tx.set(refs[0],pair[0]);
        else {
          tx.delete(refs[0]);
          tx.set(refs[1],pair[1]);
        }
        return proposed;
      });
      if (!result) return false;
      guard();
      if (result.rev!==op.rev || result.opId!==op.opId ||
          pin.assess({...result,fromCache:false,hasPendingWrites:false})!=="matches" ||
          !applyCinemaScope(scope,[result])) throw Error("Unconfirmed Cinema acknowledgement");
      return true;
    });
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
    if (legacy.length) attention=true;
    const local=new Map(operations.map(op=>[op.id,op]));
    const groups=new Map();
    for (const op of remote) {
      const prior=local.get(op.id);
      if (prior && (!observed(prior) || (prior.opId===op.opId && prior.rev===op.rev &&
          equal(prior.record,op.record) && equal(prior.marker,op.marker)))) continue;
      const {scope}=cinemaIdentity(op.id,uid);
      if (!attached(scope,op) || (prior && !attached(scope,prior))) { attention=true; continue; }
      const key=canonicalJSON(scope);
      if (!groups.has(key)) groups.set(key,{scope,rows:[]});
      groups.get(key).rows.push(op);
    }
    for (const {scope,rows} of groups.values()) {
      guard();
      try { if (!applyCinemaScope(scope,rows)) attention=true; }
      catch { attention=true; }
    }
    for (const op of operations) {
      if (observed(op)) continue;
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

  return {streams,ref,flush,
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
