import test from "node:test";
import assert from "node:assert/strict";
import {installTestLocks, testLocks} from "../storage-lock-fixture.mjs";
import {seedNodes} from "./synthetic.mjs";
import {createEmptyRatingData} from "../../js/cinema/ratings/rating-engine.js";
import {canonicalJSON, deletionOperationDecision, nextDeletionMarker} from "../../js/sync-core.js";
import {createSettlement, fingerprint} from "../../js/sync-settlement.js";
import * as store from "../../js/store.js";
import {recordIssue} from "../../js/version-check.js";
import {TYPES} from "../../js/parser.js";
import {createBackup, decodeBackup, emptyPending, sha256} from "../../backup-corrections/backup-format.mjs";
import {cloudPair, planCinemaPair, readCinemaPair} from "../../js/cinema/cloud-contract.js";
import {mergeCinemaScope} from "../../js/cinema/merge-candidate.js";

const disk = new Map(), uid = "synthetic:A/1", movie = "demo-0", series = "demo-8";
const details = id => store.openCinemaDetails(id);
const notebook = () => store.openCinemaNotebook();
const library = () => store.openCinemaLibrarySettings();
const state = () => store.captureCinemaSyncState(uid);
const op = type => state().operations.find(x => x.record?.type === "cinema_" + type);
const detailKey = id => "sb:v1:cinema-local:" + [uid,id,store.get(id).createdAt].map(encodeURIComponent).join(":");
const pair = ({id, ownerUid, record, marker}) => ({
  id, ownerUid, record, marker, fromCache:false, hasPendingWrites:false,
});
let drop;
globalThis.window = new EventTarget();
globalThis.fetch = () => { throw Error("Network disabled"); };
globalThis.localStorage = {
  get length() {return disk.size;}, key:i => [...disk.keys()][i] ?? null,
  getItem:k => disk.get(k) ?? null, removeItem:k => disk.delete(k),
  setItem(k,v) { if (k !== drop) disk.set(k,String(v)); },
};
async function close() {
  store.closeStore();
  await store.waitForWriterRelease();
}
async function boot() {
  assert.ok((await store.authorizeLocalOwner({uid})).ok);
  if (!disk.has("sb:v1:nodes")) disk.set("sb:v1:nodes",JSON.stringify(seedNodes()));
  store.boot();
}
test.beforeEach(async () => {
  installTestLocks();
  drop = null;
  disk.clear();
  await boot();
});
test.afterEach(close);

function portable(cinema=state()) {
  return createBackup({backupId:"fixture",exportedAt:new Date().toISOString(),syncState:"pending",
    data:{nodes:store.all(),deletionMarkers:[],pending:emptyPending(),cinema,
      revisionHighWater:Math.max(cinema.revisionHighWater,store.captureBackupLocalState(uid).revisionHighWater)}});
}

test("portable v3 preserves legacy rows, pending deletes and long document identities",async()=>{
  disk.set(detailKey(movie),JSON.stringify({version:1,ratingData:null,viewingData:{version:1,
    sessions:[{id:"legacy",note:"unchanged"}]}}));
  notebook().savePerson("p".repeat(220),{favorite:true,notes:"local"});
  details(series).save({wantToRewatch:true});
  details(series).save({wantToRewatch:false});
  const before=state();
  const person=op("person_pref"), documents=await cloudPair(person,uid);
  assert.ok(documents[0].id.length<=200);
  assert.deepEqual(await readCinemaPair(uid,documents[0].id,documents),person);
  const backup=await decodeBackup(await portable());
  assert.equal(backup.version,3);
  assert.deepEqual(backup.data.cinema,before);
  assert.equal(backup.manifest.counts.cinemaLegacy,1);
  assert.equal(backup.manifest.counts.cinemaDeletes,1);
  assert.deepEqual(state(),before);
});

test("portable v3 preserves S4B conflicts and unresolved server versions once",async()=>{
  notebook().savePerson("person",{notes:"server"});
  const remote=op("person_pref");
  notebook().savePerson("person",{notes:"device"});
  const local=op("person_pref");
  store.retainCinemaConflict(local,remote);
  store.retainUnresolvedCinema(uid,[remote,remote]);
  await close();
  await boot();
  const snapshot=store.captureCinemaBackupState(uid);
  const raw=await portable(snapshot);
  const backup=await decodeBackup(raw);
  assert.deepEqual(backup.data.cinema.operations,[local]);
  assert.deepEqual(backup.data.cinema.unresolved,[remote]);
  assert.equal(backup.manifest.counts.cinemaUnresolved,1);
  assert.throws(()=>notebook().savePerson("person",{notes:"replace"}),/settlement/);
  const {integrity,...body}=structuredClone(raw);
  body.data.cinema.unresolved[0].ownerUid="other";
  integrity.digest=await sha256(body);
  await assert.rejects(decodeBackup({...body,integrity}),/Cinema/);
});

test("a retained server deletion fences a new local row even without a projected marker",async()=>{
  const book=notebook();
  book.saveEntry({id:"retired",titleId:movie,text:"old"});
  const created=op("journal");
  const [live]=await cloudPair(created,uid);
  const scope={uid,store:"notebook"};
  const published=await readCinemaPair(uid,live.id,[live,null]);
  assert.ok(store.applyCinemaScope(scope,[published]));
  notebook().deleteEntry("retired");
  const pending=state().operations[0];
  const [,marker]=await cloudPair(pending,uid);
  const remote=await readCinemaPair(uid,marker.id,[null,marker]);

  // Simulate a replica where the marker was retained for review but could
  // not be projected into the notebook.
  disk.delete("sb:v1:cinema-notebook:"+encodeURIComponent(uid));
  store.retainUnresolvedCinema(uid,[remote]);
  assert.equal(store.applyCinemaScope(scope,[published]),false);
  assert.throws(()=>notebook().saveEntry({id:"retired",titleId:movie,text:"stale copy"}),/deletion requires review/);
  assert.deepEqual(notebook().entries,[]);
  assert.throws(()=>store.captureRecoveryDurableSnapshot(uid),/Cinema/);
  const backup=await decodeBackup(await portable(store.captureCinemaBackupState(uid)));
  assert.deepEqual(backup.data.cinema.unresolved,[remote]);
  assert.deepEqual(backup.data.cinema.operations,[]);
});

test("rehashed v3 files cannot change scope, nested identities, clocks or coverage",async()=>{
  notebook().saveCharacter({id:"profile",portrayals:[{titleId:movie,key:"role"}]});
  const backup=await portable();
  for(const change of [
    (c,o)=>o.ownerUid="foreign",
    (c,o)=>o.record.meta.value.portrayals[0].titleCreatedAt=null,
    (c,o)=>o.record.fr["meta.value"]++,
    (c,o)=>c.operations.push(o),
    c=>c.markerCoverage="complete",
    c=>c.publicationEnabled=true,
  ]) {
    const {integrity,...body}=structuredClone(backup);
    change(body.data.cinema,body.data.cinema.operations[0]);
    integrity.digest=await sha256(body);
    await assert.rejects(decodeBackup({...body,integrity}),/Cinema/);
  }
});

test("a newer counter cannot replace an unrelated server operation or title incarnation",async()=>{
  const editor=details(movie);
  editor.save({viewingData:{version:1,sessions:[{id:"v",note:"old"}]}});
  const prior=op("viewing"), pair=await cloudPair(prior,uid);
  const remote=await readCinemaPair(uid,pair[0].id,pair);
  editor.save({viewingData:{version:1,sessions:[{id:"v",note:"new"}]}});
  const next=op("viewing");
  next.base={rev:prior.rev,opId:crypto.randomUUID()};
  assert.equal(planCinemaPair(uid,next,remote),"conflict");
  next.base.opId=prior.opId;
  assert.equal(planCinemaPair(uid,next,remote),"update");
  pair[0].meta.scope.titleCreatedAt="2020-01-01T00:00:00.000Z";
  await assert.rejects(readCinemaPair(uid,pair[0].id,pair));
});

test("custom formats use checked heads, retaining untouched definitions and legacy assignments",async()=>{
  await close();
  const old={id:"old",name:"Old",icon:"Film",episodic:false};
  const legacy={formats:[old],assignments:{[movie]:"old"},legacyLabel:"preserved"};
  disk.set("sb:v1:settings",JSON.stringify({cinemaFormats:legacy}));
  await boot();
  assert.deepEqual(state().legacy.map(r=>r.meta.value),[old]);
  const added={...old,id:"custom",name:"Custom"};
  store.setSettings({cinemaFormats:{formats:[old,added]}});
  const first=op("format");
  assert.deepEqual(first.record.meta.value,added);
  assert.equal(store.getSettings().cinemaFormats.legacyLabel,"preserved");
  assert.deepEqual(store.getSettings().cinemaFormats.assignments,legacy.assignments);
  assert.deepEqual((await decodeBackup(await portable())).data.cinema,state());
  const saved=await decodeBackup(await portable(store.captureCinemaBackupState(uid)));
  assert.deepEqual(saved.data.cinema.formatAssignments,legacy.assignments);
  assert.throws(()=>store.captureRecoveryDurableSnapshot(uid),/Cinema/);
  store.setSettings({cinemaFormats:{formats:[old]}});
  const deleted=state().operations[0];
  assert.equal(deleted.kind,"delete");
  assert.equal(deleted.createdRev,first.rev);
  assert.deepEqual(state().legacy.map(r=>r.meta.value),[old]);
});

test("linked rows refuse partial projection and retry without duplicating a completed scope",()=>{
  const book=notebook();
  book.saveReference({id:"ref",titleId:movie,techniqueIds:[],screenshots:[]});
  book.saveEntry({id:"entry",titleId:movie,referenceId:"ref",text:"note"});
  details(movie).save({wantToRewatch:true});
  const rewatch=op("rewatch");
  const apply=data=>mergeCinemaScope(rewatch.record.meta.scope,data,[rewatch],store.recordVersion).data;
  const done=apply({version:1,ratingData:null,viewingData:null});
  const empty={version:1,entries:[],references:[],techniques:[]};
  const merge=rows=>mergeCinemaScope({uid,store:"notebook"},empty,rows,store.recordVersion);
  assert.throws(()=>merge([op("journal")]),/Unresolved/);
  assert.equal(empty.entries.length,0);
  assert.deepEqual(apply(done),done);
  assert.equal(merge([op("journal"),op("art_ref")]).data.entries.length,1);
});

test("legacy movies and series remain byte-stable, inspection has no migration or cache side effects", () => {
  const original = disk.get("sb:v1:nodes");
  const personal = {version:1, ratingData:null, viewingData:{version:1,sessions:[{id:"one",note:"keep"}]},
    metadata:{version:1, manual:{year:1980}, base:{year:1979}, provider:{year:2026}, regions:{IN:"cache"}}};
  disk.set(detailKey(movie), JSON.stringify(personal));
  disk.set(detailKey(series), JSON.stringify(personal));
  disk.set("sb:v1:cinema-notebook:unrelated", "other owner");
  const before = [...disk];
  const captured = state();
  assert.equal(captured.legacy.length,4);
  assert.equal(new Set(captured.legacy.map(r => r.id)).size,4);
  assert.deepEqual(captured.operations,[]);
  assert.deepEqual([...disk],before);
  details(movie).save({wantToRewatch:true});
  assert.deepEqual(details(movie).metadata,personal.metadata);
  assert.equal(state().operations.length,1);
  assert.equal(state().legacy.length,4);
  assert.equal(disk.get("sb:v1:nodes"),original);
  assert.deepEqual(store.pendingSyncIds(),[]);
  assert.deepEqual(store.pendingDrafts(),[]);
});

test("independent row revisions survive reload, edits and deletion of a linked viewing",async () => {
  const title = details(series);
  const ratingData = {...createEmptyRatingData(),seasons:{2:{status:"Completed",viewings:[{id:"a",viewingId:"b"}]}},
    episodes:[{id:"a",episodeNumber:1,seasonNumber:2,note:"personal"}]};
  title.save({ratingData, viewingData:{version:1,sessions:[{id:"b",note:"before"}]},
    relationships:[{id:"b",sourceId:series,type:"adapted-from",targetId:"book"}]});
  const first = state(), viewing = op("viewing"), rating = op("season_rating");
  assert.equal(first.operations.length,5);
  assert.equal(new Set(first.operations.map(x=>x.id)).size,5);
  assert.equal(viewing.record.fr["meta.value"],viewing.rev);
  assert.ok(viewing.record.fm["meta.value"]);
  assert.equal(recordIssue(viewing.record,TYPES,{firestore:true}),"unknown-type");
  await close(); await boot();
  assert.deepEqual(state(),first);
  const editor = details(series);
  editor.save({viewingData:{version:1,sessions:[{id:"b",note:"after"}]}});
  const changed = op("viewing");
  assert.equal(changed.id,viewing.id);
  assert.notEqual(changed.opId,viewing.opId);
  assert.ok(changed.rev>viewing.rev);
  assert.equal(changed.record.fr["meta.sourceId"],viewing.rev);
  assert.equal(changed.record.fr["meta.value"],changed.rev);
  assert.equal(changed.record.meta.opId,changed.opId);
  editor.save({viewingData:{version:1,sessions:[]}});
  assert.deepEqual(op("season_rating"),rating);
  assert.deepEqual(details(series).ratingData,ratingData);
  assert.equal(state().operations.find(x=>x.id===viewing.id).kind,"delete");
  assert.equal(store.captureBackupLocalState(uid).revisionHighWater,state().revisionHighWater);
});

test("provider refresh is inert, corrections retain their base, no keys or calculated summaries are captured", () => {
  store.setSettings({tmdbKey:"synthetic-config"});
  const editor=details(movie);
  const metadata={version:1,tmdbId:57,mediaType:"movie",manual:{year:2024},base:{year:2021,poster:"cache"},
    provider:{overview:"cache"},regions:{IN:"cache"},schedule:{next:"cache"},checkedAt:"cache"};
  editor.save({metadata});
  const first=state();
  assert.deepEqual(op("override").record.meta.value,{value:2024,base:2021});
  assert.equal(first.operations.length,2);
  editor.save({metadata:{...metadata,provider:{overview:"fresh"},checkedAt:"later"}});
  assert.deepEqual(state(),first);
  const raw=JSON.parse(disk.get(detailKey(movie)));
  disk.set(detailKey(movie),JSON.stringify({...raw,analytics:"computed",achievements:"computed"}));
  assert.doesNotMatch(JSON.stringify(state()),/synthetic-config|computed|cache|fresh|later/);
  details(movie).save({metadata:{...metadata,manual:{}}});
  assert.equal(state().operations.filter(x=>x.kind==="delete").length,1);
  assert.deepEqual(op("match").record.meta.value,{tmdbId:57,mediaType:"movie"});
});

test("notebook preserves references, contributor identities, assessments, follows and alert dismissals", async () => {
  const book=notebook();
  book.saveTechnique({id:"same",name:"Light"});
  book.saveReference({id:"same",titleId:movie,techniqueIds:["same"],screenshots:["local"]});
  book.saveEntry({id:"same",titleId:movie,referenceId:"same",text:"shot"});
  book.savePerson("123/abc",{favorite:true,notes:"private"});
  book.saveCharacter({id:"same",portrayals:[{titleId:movie,key:"role",missing:true}]});
  book.saveAssessment({key:"same",titleId:movie,personKey:"123/abc",value:"excellent"});
  book.followSeries(series,true);
  book.saveUpcoming({region:"IN",enabledSince:null,deliveredKeys:["dismissed"]});
  const before=state();
  assert.equal(before.operations.length,8);
  assert.equal(new Set(before.operations.map(x=>x.id)).size,8);
  assert.equal(op("journal").record.meta.value.titleCreatedAt,store.get(movie).createdAt);
  assert.equal(op("character").record.meta.value.portrayals[0].missing,undefined);
  assert.throws(()=>book.deleteReference("same"),/Unlink/);
  await close(); await boot();
  assert.deepEqual(state(),before);
  assert.equal(notebook().people["123/abc"].notes,"private");
});

test("library CAS, untouched legacy preferences, deleted presets and settings isolation", async () => {
  await close();
  disk.set("sb:v1:settings",JSON.stringify({theme:"dark",geminiKey:"config-only",
    cinemaLibrary:{prefs:{movies:{q:"old"}},saved:[{id:"p",name:"prior"}]}}));
  await boot();
  const editor=library(), stale=library();
  editor.setItem(null,JSON.stringify({prefs:{movies:{q:"new"}},saved:[]}));
  const captured=state();
  assert.equal(captured.operations.length,2);
  assert.equal(captured.operations.find(x=>x.kind==="delete").marker.state,"deleted");
  assert.doesNotMatch(JSON.stringify(captured),/config-only/);
  assert.throws(()=>stale.setItem(null,JSON.stringify({prefs:{},saved:[]})));
  assert.throws(()=>store.setSettings({cinemaLibrary:{}}));
  store.getSettings().cinemaLibrary.prefs.movies.q="mutated";
  store.setSettings({theme:"light"});
  await close(); await boot();
  assert.deepEqual(state(),captured);
  disk.set("sb:v1:settings",JSON.stringify({cinemaLibrary:{ownerUid:"foreign"}}));
  assert.throws(library);
  assert.throws(()=>store.setSettings({theme:"dark"}));
  assert.throws(state);
});

test("exact operation and marker history fence delete replay, late responses and divergent records",async () => {
  const book=notebook();
  book.followSeries(series,true);
  const live=op("upcoming"), tx=store.inspectCinemaTransaction(uid,live.id);
  const remote=pair(live);
  tx.operation.record.meta.value.titleId="changed";
  assert.equal(tx.assess(remote),"matches");
  assert.equal(tx.assess({...remote,record:{...remote.record,meta:{...remote.record.meta,opId:"other"}}}),"conflict");
  assert.equal(tx.assess({...remote,record:{...remote.record,meta:{...remote.record.meta,value:{}}}}),"conflict");
  assert.equal(tx.assess({...remote,ownerUid:"B"}),"unproven");
  assert.equal(tx.assess({...remote,fromCache:true}),"unproven");
  assert.equal(tx.assess({...remote,hasPendingWrites:true}),"unproven");
  book.followSeries(series,false);
  const [deleted]=state().operations;
  assert.equal(tx.assess(remote),"stale");
  const del=store.inspectCinemaTransaction(uid,deleted.id);
  assert.equal(del.assess(pair(deleted)),"matches");
  assert.equal(del.assess({...pair(deleted),marker:null}),"unproven");
  assert.equal(del.assess({...pair(deleted),marker:nextDeletionMarker(deleted.id,null,deleted.at,"foreign")}),"conflict");
  book.followSeries(series,true);
  const restored=op("upcoming");
  assert.equal(del.assess(pair(deleted)),"stale");
  assert.equal(deletionOperationDecision(restored.marker,deleted).outcome,"applied-superseded");
  book.followSeries(series,false);
  const [again]=state().operations;
  assert.notEqual(again.opId,deleted.opId);
  assert.equal(again.marker.revisions.length,3);
  await close(); await boot();
  assert.deepEqual(state().operations,[again]);
});

test("dropped payload or revision writes cannot create phantom operations",async () => {
  const a=details(movie);
  a.save({wantToRewatch:true});
  const first=state();
  for (drop of [detailKey(movie),"sb:v1:rev-seq"]) {
    assert.throws(()=>a.save({wantToRewatch:false}));
    assert.deepEqual(state(),first);
  }
  drop=null;
  await close(); await boot();
  assert.deepEqual(state(),first);
  details(movie).save({wantToRewatch:false});
  assert.equal(state().operations[0].kind,"delete");
});

test("reused title IDs cannot reattach old data or erase operations",async () => {
  details(movie).save({wantToRewatch:true});
  notebook().saveCharacter({id:"original",portrayals:[{key:"role",titleId:movie}]});
  const prior=op("rewatch");
  await close();
  const nodes=JSON.parse(disk.get("sb:v1:nodes"));
  nodes.find(n=>n.id===movie).createdAt="2030-01-01T00:00:00.000Z";
  disk.set("sb:v1:nodes",JSON.stringify(nodes));
  await boot();
  assert.equal(details(movie).wantToRewatch,false);
  details(movie).save({wantToRewatch:true});
  assert.equal(state().operations.length,3);
  assert.deepEqual(state().operations.find(x=>x.id===prior.id),prior);
  assert.throws(()=>store.inspectCinemaTransaction(uid,prior.id),/unavailable/);
  const book=notebook();
  assert.equal(book.characters[0].portrayals[0].missing,true);
  assert.throws(()=>book.saveCharacter(book.characters[0]),/different title/);
});

test("personal rows without stable IDs cannot silently replace existing data", () => {
  details(movie).save({viewingData:{version:1,sessions:[{id:"existing"}]}});
  const saved=disk.get(detailKey(movie));
  assert.throws(()=>details(movie).save({viewingData:{version:1,sessions:[{note:"missing ID"}]}}));
  assert.equal(disk.get(detailKey(movie)),saved);
});

test("stale library writes cannot publish foreign preferences or overwrite unrelated settings", () => {
  const editor=library();
  const queries={prefs:{movies:{q:"save"}},saved:[]};
  assert.throws(()=>editor.setItem(null,JSON.stringify({...queries,ownerUid:"foreign"})));
  disk.set("sb:v1:settings",JSON.stringify({theme:"other"}));
  assert.throws(()=>editor.setItem(null,JSON.stringify(queries)));
  assert.deepEqual(JSON.parse(disk.get("sb:v1:settings")),{theme:"other"});
});

test("duplicate IDs, unversioned edits, wrong scopes and future schemas fail closed", () => {
  assert.throws(()=>details(movie).save({viewingData:{version:1,sessions:[{id:"1"},{id:"1"}]}}));
  details(movie).save({wantToRewatch:true});
  const k=detailKey(movie), saved=disk.get(k);
  for(const change of [d=>d.cinemaSync.version++,d=>d.cinemaSync.scope.uid="B",
    d=>d.wantToRewatch=false,d=>d.cinemaSync.pending[0].rev++]) {
    const value=JSON.parse(saved);
    change(value);
    const modified=JSON.stringify(value);
    disk.set(k,modified);
    assert.throws(state);
    assert.throws(()=>details(movie).save({wantToRewatch:true}));
    assert.equal(disk.get(k),modified);
  }
});

test("ownership, generation, same-account reauthentication and incomplete recovery coverage",async () => {
  const recovery=store.captureRecoveryDurableSnapshot(uid);
  details(movie).save({wantToRewatch:true});
  assert.equal(recovery.matches(),false);
  assert.throws(()=>store.captureRecoveryDurableSnapshot(uid),/Cinema recovery/);
  assert.throws(()=>store.captureCinemaSyncState("B"));
  const live=op("rewatch"), inspect=store.inspectCinemaTransaction(uid,live.id);
  await close(); await boot();
  assert.equal(inspect.assess(pair(live)),"stale");
  const editor=library();
  disk.set("sb:v1:storage-generation-v1","1");
  assert.throws(state);
  assert.throws(()=>editor.setItem(null,JSON.stringify({prefs:{},saved:[]})));
});

test("synthetic V3 settlement retains ambiguous evidence, never acknowledges local Cinema from an observation",async () => {
  const editor=details(movie);
  editor.save({wantToRewatch:true});
  const live=op("rewatch");
  editor.save({wantToRewatch:false});
  const [deleted]=state().operations;
  const {id,opId,kind,marker}=deleted;
  const evidence=new Map(), locks=testLocks();
  const settlement=()=>createSettlement({locks,owns:store.hasLocalOwner,uuid:()=>crypto.randomUUID(),
    storage:{get length(){return evidence.size;},key:i=>[...evidence.keys()][i],getItem:k=>evidence.get(k)??null},
    write:(k,v)=>evidence.set(k,v),remove:k=>evidence.delete(k),fingerprint:v=>fingerprint(v,canonicalJSON)});
  const api=settlement();
  await assert.rejects(api.dispatch(uid,{id,opId,kind},async arm=>{
    await arm(live.record,null,null,marker);
    throw Error("synthetic interruption");
  }));
  const restart=settlement();
  assert.ok(restart.suspended(uid));
  assert.equal((await restart.reconcile(uid,async()=>[null,null])).settled,false);
  assert.ok(restart.hasEvidence(uid));
  assert.equal((await restart.reconcile(uid,async()=>[null,marker])).settled,true);
  assert.ok(restart.suspended(uid));
  assert.deepEqual(state().operations,[deleted]);
  assert.equal([...disk.keys()].some(k=>k.includes("sync-flight")),false);
});
