import {login,auth,db,nodeDocument,disableNetwork,enableNetwork} from "/adapter.mjs";
import {doc,getDocFromServer,setDoc,deleteDoc,writeBatch,runTransaction,collection,getDocsFromServer} from "/sdk/firebase-firestore.js";
import * as store from "/js/store.js";
import {cinemaIdentity,cinemaKey,cloudPair,readCinemaPair,planCinemaPair} from "/js/cinema/cloud-contract.js";
import {mergeCinemaScope} from "/js/cinema/merge-candidate.js";
import {createSettlement,fingerprint} from "/js/sync-settlement.js";
import {canonicalJSON} from "/js/sync-core.js";
import {exportSettingsBackup} from "/js/backup-export.js";
import {previewBackup} from "/js/backup-preview.js";
import {decodeBackup} from "/backup-corrections/backup-format.mjs";
import {evaluateClientCompatibility,currentBuild} from "/js/version-check.js";
if (location.hostname!=="127.0.0.1" || location.pathname!=="/rules.html" ||
    !["demo-second-brain-h04","demo-second-brain-s1"].includes(db.app.options.projectId)) throw Error("Emulator fixture only");
const title={id:"film",type:"movie",title:"Original",tags:[],links:[],content:"",rev:1,
  createdAt:"2024-01-01T00:00:00.000Z",updatedAt:"2024-01-01T00:00:00.000Z",meta:{rating:9,notes:"original"}};
const series={...title,id:"series",type:"series",title:"Series"};
const partial={...title,id:"partial",title:"Unfinished"};
let uid, settlement, owns;
const ref=(collection,id,owner=uid)=>doc(db,"users",owner,collection,id);
const live=id=>ref("cinemaRecords",id);
const marker=id=>ref("cinemaMarkers",id);
const use=id=>ref("cinemaUsed",id);
const check=ok=>{if(!ok) throw Error("Unexpected result");};
async function denied(action) {
  try { await action(); } catch(error) { if(error.code==="permission-denied") return; throw error; }
  throw Error("Expected refusal");
}
export async function unauthorized(owner) {
  await denied(()=>getDocFromServer(ref("cinemaRecords","sample",owner)));
  await login("cinema-other");
  await denied(()=>getDocFromServer(ref("cinemaRecords","sample",owner)));
  await denied(()=>setDoc(ref("cinemaMarkers","sample",owner),{id:"sample"}));
}
export async function setup(seed) {
  uid=(await login("cinema-owner")).uid;
  check((await store.authorizeLocalOwner({uid})).ok);
  owns=store.captureLocalOwner(uid);
  settlement=createSettlement({storage:localStorage,write:store.writeOwnedStorage,remove:store.removeOwnedStorage,
    locks:navigator.locks,uuid:()=>crypto.randomUUID(),owns:owner=>owner===uid && owns() && auth.currentUser?.uid===uid,
    fingerprint:v=>fingerprint(v,canonicalJSON),route:"cinema-v1"});
  if (!localStorage.getItem("sb:v1:nodes")) localStorage.setItem("sb:v1:nodes",JSON.stringify([title,series,partial]));
  store.boot();
  if(seed) for (const node of store.all()) await setDoc(nodeDocument(uid,node.id),node);
  return uid;
}
function put(writer,[record,tomb]) {
  const {id,rev}=record??tomb;
  const op=record?.meta.opId??tomb.revisions[0].opId;
  writer.set(use(op),{id,rev,kind:record?"upsert":"delete"});
  if(record) writer.set(live(id),record);
  else {if(tomb.baseRev) writer.delete(live(id));writer.set(marker(id),tomb);}
}

const state=()=>store.captureCinemaSyncState(uid);
const current=id=>state().operations.find(x=>x.id===id);
const person=()=>state().operations.find(x=>x.record?.type==="cinema_person_pref");
const keyFor=op=>cinemaKey(cinemaIdentity(op.id,uid));
const equal=(a,b)=>canonicalJSON(a)===canonicalJSON(b);
const authorized=()=>check(owns() && auth.currentUser?.uid===uid && !store.updateRequired());
async function policy() {
  authorized();
  const snap=await getDocFromServer(doc(db,"appMeta","compatibility"));
  check(!snap.metadata.fromCache && !snap.metadata.hasPendingWrites &&
    evaluateClientCompatibility(currentBuild,snap.data()??{}).uploadAllowed);
  authorized();
}
async function read(tx,key) {
  const pair=await Promise.all([tx.get(live(key)),tx.get(marker(key))]);
  check(pair.every(s=>!s.metadata.fromCache && !s.metadata.hasPendingWrites));
  return pair.map(s=>s.exists()?s.data():null);
}
// Scope write adapter exists exclusively in the loopback synthetic fixture.
// Preserve the actual library settings container and verify read-back.
function accept(ops) {
  authorized();
  const groups=new Map();
  for(const op of ops) {
    const {scope}=cinemaIdentity(op.id,uid);
    const key=scope.store==="details" ? "sb:v1:cinema-local:"+[uid,scope.titleId,scope.titleCreatedAt].map(encodeURIComponent).join(":")
      : scope.store==="library" ? "sb:v1:settings" : "sb:v1:cinema-notebook:"+encodeURIComponent(uid);
    const value=op.record?.meta.value;
    for(const ref of [scope,value,...(value?.portrayals??[])]) if(ref?.titleId) {
      check(store.get(ref.titleId)?.createdAt===ref.titleCreatedAt && !store.isPendingDelete(ref.titleId));
    }
    if(!groups.has(key)) groups.set(key,{scope,rows:[]});
    groups.get(key).rows.push(op);
  }
  const writes=[];
  for(const [key,{scope,rows}] of groups) {
    const raw=localStorage.getItem(key), prior=JSON.parse(raw);
    const library=scope.store==="library";
    const data=library ? prior?.cinemaLibrary??{ownerUid:uid,prefs:{},saved:[]} :
      prior??(scope.store==="details"?{version:1,ratingData:null,viewingData:null}:
      {version:1,entries:[],references:[],techniques:[]});
    const result=mergeCinemaScope(scope,data,rows,store.recordVersion);
    if(result.conflicts.length) return "conflict";
    writes.push({key,raw,next:JSON.stringify(library?{...prior,cinemaLibrary:result.data}:result.data)});
  }
  for(const {key,raw,next} of writes) {
    authorized();
    check(localStorage.getItem(key)===raw);
    store.writeOwnedStorage(key,next);
    check(localStorage.getItem(key)===next);
  }
  if (groups.has("sb:v1:settings")) store.boot();
  return "accepted";
}
async function submit(op,interrupt=false) {
  await policy();
  const key=await keyFor(op);
  const pinned=store.inspectCinemaTransaction(uid,op.id);
  const guard=()=>{
    authorized();
    check(equal(pinned.operation,op) && equal(current(op.id),op));
  };
  const result=await settlement.dispatch(uid,{id:key,kind:op.kind,opId:op.opId},async arm=>{
    const outcome=await runTransaction(db,async tx=>{
      const before=await read(tx,key);
      guard();
      const remote=await readCinemaPair(uid,key,before);
      const action=planCinemaPair(uid,op,remote);
      if (!["create","update","delete"].includes(action)) return {action,remote};
      const pair=await cloudPair(op,uid);
      await arm(...before,...pair);
      guard();
      put(tx,pair);
      return {action,remote:await readCinemaPair(uid,key,pair)};
    });
    if(interrupt) throw Error("Synthetic lost reply");
    return outcome;
  });
  guard();
  if(result.action!=="conflict") check(accept([result.remote])==="accepted");
  return result.action;
}
async function pull() {
  await policy();
  check(!settlement.hasEvidence(uid) && !settlement.suspended(uid));
  const keys=new Set();
  for(const path of ["cinemaRecords","cinemaMarkers"]) {
    const snap=await getDocsFromServer(collection(db,"users",uid,path));
    check(!snap.metadata.fromCache && !snap.metadata.hasPendingWrites);
    for(const entry of snap.docs) keys.add(entry.id);
  }
  const ops=await runTransaction(db,async tx=>Promise.all([...keys].map(async key=>{
    const op=await readCinemaPair(uid,key,await read(tx,key));
    check(op);
    return op;
  })));
  return accept(ops);
}
export function seedPersonalRecords() {
  const metadata={version:1,tmdbId:42,mediaType:"movie",provider:{overview:"replaceable-cache"},
    manual:{year:1981},base:{year:1980}};
  const ratingData={version:1,viewings:[{id:"r",criteria:{story:5}}],episodes:[],seasons:{},unfinished:null};
  store.openCinemaDetails("film").save({wantToRewatch:true,metadata,ratingData,
    viewingData:{version:1,sessions:[{id:"v",note:"first"}]},
    relationships:[{id:"edge",sourceId:"film",targetId:"series",type:"related"}]});
  store.openCinemaDetails("series").save({ratingData:{version:1,viewings:[],episodes:[
    {id:"ep",seasonNumber:1,episodeNumber:2,criteria:{story:6}}],
    seasons:{"1":{seasonNumber:1,viewings:[{id:"sr",criteria:{story:7}}]}}}});
  store.openCinemaDetails("partial").save({ratingData:{version:1,viewings:[],episodes:[],seasons:{},
    unfinished:{active:true,note:"continue later"}}});
  const book=store.openCinemaNotebook();
  book.savePerson("p/1",{notes:"initial",favorite:true});
  book.saveReference({id:"ref",titleId:"film",title:"Scene",screenshots:[],techniqueIds:["t"]});
  book.saveTechnique({id:"t",name:"Light"});
  book.saveEntry({id:"journal",titleId:"film",text:"my notes",referenceId:"ref"});
  book.saveCharacter({id:"actor",portrayals:[{titleId:"film",key:"role"}]});
  book.saveAssessment({key:"assessment",personKey:"p/1",titleId:"film",value:"great"});
  book.followSeries("series",true);
  book.saveUpcoming({region:"IN",enabledSince:null,deliveredKeys:["read"]});
  store.openCinemaLibrarySettings().setItem(null,JSON.stringify({prefs:{film:{q:"abc"}},
    saved:[{id:"preset",formatId:"film",name:"First",filters:{q:"abc"}}]}));
}
export async function first() {
  seedPersonalRecords();
  for(const op of state().operations) {
    try {check(await submit(op)==="create");}
    catch(e){throw Object.assign(Error(),{code:op.record.type.replaceAll("_","-")+"-"+(e.code??"error")});}
  }
  check(await submit(person())==="unchanged");
  check(state().operations.length===20 && store.pendingSyncIds().length===0);
}
export async function second() {
  const nodes=localStorage.getItem("sb:v1:nodes");
  check(await pull()==="accepted");
  check(await pull()==="accepted");
  check(state().operations.length===20 && nodes===localStorage.getItem("sb:v1:nodes"));
  check(store.openCinemaDetails("partial").ratingData.unfinished.active);
  const book=store.openCinemaNotebook(), details=store.openCinemaDetails("film");
  check(book.entries.length===1 && book.people["p/1"].notes==="initial" && details.metadata.manual.year===1981 &&
    !details.metadata.provider.overview && details.viewingData.sessions.length===1);
  check(JSON.parse(store.openCinemaLibrarySettings().getItem()).saved.length===1);
  check(store.openCinemaDetails("series").ratingData.seasons[1].viewings[0].id==="sr");
}

export async function backup() {
  const before=state(), original=localStorage.getItem("sb:v1:nodes");
  const {json,manifest}=await exportSettingsBackup();
  const decoded=await decodeBackup(json);
  check(decoded.version===3 && equal(decoded.data.cinema,before));
  check(!json.includes("replaceable-cache") && manifest.scope==="device" && manifest.syncState==="pending");
  const preview=await previewBackup(json);
  check(preview.cinema.reviewOnly && preview.cinema.records===manifest.counts.cinemaRecords &&
    preview.cinema.deletions===manifest.counts.cinemaDeletes && !preview.publicationCandidates.length);
  check(equal(state(),before) && localStorage.getItem("sb:v1:nodes")===original);
}
export async function security() {
  const op=person(), id=await keyFor(op);
  const old=(await getDocFromServer(live(id))).data();
  const make=()=>{
    const row=structuredClone(old);
    row.baseRev=old.rev;
    row.baseOpId=old.meta.opId;
    row.rev++;
    row.fr["meta.value"]=row.fr["meta.opId"]=row.rev;
    row.meta.opId=crypto.randomUUID();
    row.meta.value.notes="unauthorized update";
    return row;
  };
  const write=row=>{
    const batch=writeBatch(db);
    put(batch,[row,null]);
    return batch.commit();
  };
  await denied(()=>setDoc(live(id),make()));
  await denied(()=>deleteDoc(live(id)));
  await denied(()=>deleteDoc(use(old.meta.opId)));
  await denied(()=>setDoc(doc(db,"appMeta","compatibility"),{minClientVersion:0}));
  await denied(()=>setDoc(nodeDocument(uid,id),old));
  for(const change of [
    r=>r.schemaVersion=2, r=>r.meta.schemaVersion=2,r=>r.meta.scope.uid="other",
    r=>r.meta.sourceId="changed",r=>r.meta.value.favorite="true",r=>r.meta.value.provider={},
    r=>r.extra=true,r=>r.fr={},r=>r.fm={},r=>r.meta.opId=old.meta.opId,
    r=>r.baseOpId=crypto.randomUUID(),r=>r.baseRev=0,r=>r.meta.value.id="mismatch",
    r=>{r.rev=old.rev; r.fr["meta.value"]=r.fr["meta.opId"]=r.rev;}
  ]) {const row=make();change(row);await denied(()=>write(row));}
  check(equal((await getDocFromServer(live(id))).data(),old));
  return old;
}
export async function otherAccount(owner,old) {
  await login("cinema-other");
  await denied(()=>getDocFromServer(ref("cinemaRecords",old.id,owner)));
  await denied(()=>getDocsFromServer(collection(db,"users",owner,"cinemaRecords")));
  await denied(()=>setDoc(ref("cinemaRecords",old.id,owner),old));
  await denied(()=>deleteDoc(ref("cinemaRecords",old.id,owner)));
  check((await login("cinema-owner")).uid===uid);
}
export async function offline() {
  await disableNetwork(db);
  store.openCinemaNotebook().savePerson("p/1",{favorite:true,notes:"offline B"});
  check(person().record.meta.value.notes==="offline B");
}
export async function edit() {
  store.openCinemaNotebook().savePerson("p/1",{favorite:true,notes:"online A"});
  check(await submit(person())==="update");
}
export async function conflict() {
  await enableNetwork(db);
  const op=person();
  check(op.record.meta.value.notes==="offline B");
  check(await submit(op)==="conflict" && await pull()==="conflict");
  check(equal(op,person()));
  check((await getDocFromServer(live(await keyFor(op)))).data().meta.value.notes==="online A");
}
export async function erase() {
  const book=store.openCinemaNotebook();
  const original=state().operations.find(x=>x.record?.type==="cinema_journal");
  const id=await keyFor(original), old=(await getDocFromServer(live(id))).data();
  book.deleteEntry("journal");
  const op=current(original.id);
  const pair=await cloudPair(op,uid);
  await denied(()=>setDoc(marker(id),pair[1]));
  const bad=writeBatch(db);
  put(bad,[null,{...pair[1],baseOpId:crypto.randomUUID()}]);
  await denied(()=>bad.commit());
  check(await submit(op)==="delete");
  check(await submit(current(op.id))==="unchanged");
  await denied(()=>deleteDoc(marker(id)));
  await denied(()=>setDoc(marker(id),pair[1]));
  const replay=writeBatch(db);
  old.meta.opId=crypto.randomUUID();
  put(replay,[old,null]);
  await denied(()=>replay.commit());
  check(!(await getDocFromServer(live(id))).exists());
}
export async function deletionConflict() {
  const book=store.openCinemaNotebook();
  book.saveEntry({...book.entries[0],text:"unsent B"});
  const op=state().operations.find(x=>x.record?.type==="cinema_journal");
  check(await submit(op)==="conflict");
  check(store.openCinemaNotebook().entries[0].text==="unsent B");
  check(!(await getDocFromServer(live(await keyFor(op)))).exists());
}
export async function interrupted() {
  store.openCinemaNotebook().savePerson("p/1",{favorite:true,notes:"lost response"});
  try {await submit(person(),true);throw Error("Expected loss");}
  catch(e){check(e.message==="Synthetic lost reply");}
  check(settlement.hasEvidence(uid) && settlement.suspended(uid));
  const pinned=person();
  let blocked=false;
  try { store.openCinemaNotebook().savePerson("p/1",{notes:"late edit"}); }
  catch(e) {blocked=e.message.includes("awaiting settlement");}
  check(blocked && equal(pinned,person()));
}
export async function restart() {
  check(settlement.hasEvidence(uid) && settlement.suspended(uid));
  const op=person();
  const result=await settlement.reconcile(uid,key=>runTransaction(db,tx=>read(tx,key)));
  check(result.settled && !result.released && settlement.suspended(uid) && equal(op,person()));
  const key=await keyFor(op);
  const server=await runTransaction(db,tx=>read(tx,key));
  check(planCinemaPair(uid,op,await readCinemaPair(uid,key,server))==="unchanged");
}
