// Detached candidate for a single existing storage scope. Only the emulator
// harness commits the result. Linked rows must be validated as a set first.
import {canonicalJSON} from "../sync-core.js";
import {normalizeFormatState} from "../cinema-library-adapter.js";
import {inspectCinemaRecords,project,snapshotVersion} from "./sync-records.js";
import {cinemaIdentity,planCinemaPair,validateCinemaOperation} from "./cloud-contract.js";

const lists = {journal:"entries",art_ref:"references",technique:"techniques",assessment:"assessments",
  person_pref:"people",character:"characters",upcoming:"upcoming",relationship:"relationships",preset:"saved",format:"formats"};
const same = (a,b) => canonicalJSON(a) === canonicalJSON(b);
function upsert(rows, value) {
  const i = rows.findIndex(item=>item.id === value.id);
  if (i < 0) rows.push(value);
  else rows[i] = value;
}
function receive(data, record) {
  const kind = record.type.slice(7);
  const {value,sourceId} = record.meta;
  if (Object.hasOwn(lists,kind)) return upsert(data[lists[kind]] ??= [],value);
  if (kind === "filters") {
    data.prefs = {...data.prefs,[sourceId]:value};
  } else if (kind === "match" || kind === "override") {
    const m = data.metadata ??= {version:1, manual:{}, base:{}, provider:{}};
    if (kind === "match") Object.assign(m,value);
    else {
      m.manual = {...m.manual,[sourceId]:value.value};
      m.base = {...m.base,[sourceId]:value.base};
    }
  } else if (kind === "rewatch") data.wantToRewatch = true;
  else if (kind === "viewing") upsert((data.viewingData ??= {version:1,sessions:[]}).sessions,value);
  else {
    const r = data.ratingData ??= {version:1,unfinished:null,viewings:[],seasons:{},episodes:[]};
    if (kind === "rating") upsert(r.viewings,value);
    else if (kind === "episode_rating") upsert(r.episodes,value);
    else if (kind === "unfinished") r.unfinished=value;
    else if (kind === "season") r.seasons[sourceId]={...value,viewings:r.seasons[sourceId]?.viewings ?? []};
    else if (kind === "season_rating") {
      if (!Object.hasOwn(r.seasons,value.season)) throw Error("Missing Cinema season");
      upsert(r.seasons[value.season].viewings,value.entry);
    } else throw Error("Unsupported Cinema kind");
  }
}

export function mergeCinemaScope(scope, original, incoming, versionOf) {
  const {operations,legacy}=inspectCinemaRecords(scope,original,versionOf);
  const data=structuredClone(original);
  const heads=new Map((data.cinemaSync?.pending ?? []).map(x=>[x.id,x]));
  const unversioned=new Map(legacy.map(row=>[row.id,row]));
  const localById=new Map(operations.map(op=>[op.id,op]));
  const seen=new Set(), conflicts=[];
  // Apply season headers before entries and Art before Journal.
  const rank=op=>["cinema_season","cinema_art_ref"].includes(op.record?.type) ? 0 : 1;
  for (const remote of [...structuredClone(incoming)].sort((a,b)=>rank(a)-rank(b))) {
    validateCinemaOperation(remote,scope.uid);
    const {id,record,ownerUid,...head}=remote;
    if (!same(cinemaIdentity(id,scope.uid).scope,scope) || seen.has(id)) throw Error("Cinema scope or duplicate mismatch");
    seen.add(id);
    // An exact match requires no write. Neither equality nor absence proves
    // ancestry for an unversioned row, even if the other client has a clock.
    if (unversioned.has(id)) {
      if (!record || !same(unversioned.get(id).meta.value,record.meta.value)) conflicts.push(id);
      continue;
    }
    const local=localById.get(id);
    const action=planCinemaPair(scope.uid,local,remote);
    if (!["receive","unchanged"].includes(action)) {
      conflicts.push(id);
      continue;
    }
    if (action==="receive" && record) receive(data,record);
    // Keep the exact last observed revision and operation as the next CAS
    // precondition. This is local state, never independent recovery evidence.
    heads.set(id,{...head,id,base:{rev:head.rev,opId:head.opId}});
  }
  if (conflicts.length || incoming.every(op=>unversioned.has(op.id))) return {conflicts,data:original};
  // The library hides duplicate names after Unicode normalization and
  // otherwise falls back to defaults. Never let that hide a stored ID.
  if (scope.store==="formats" && data.formats?.length) {
    const visible=normalizeFormatState(data).formats;
    if (!same(visible.map(f=>f.id),data.formats.map(f=>f.id)))
      return {conflicts:incoming.map(op=>op.id),data:original};
  }
  const claims = new Set();
  for (const character of data.characters ?? []) {
    for (const p of character.portrayals) {
      const claim=canonicalJSON([p.titleId,p.titleCreatedAt,p.key]);
      if (claims.has(claim)) throw Error("Duplicate Cinema portrayal");
      claims.add(claim);
    }
  }
  for (const entry of data.entries ?? []) {
    if (entry.referenceId && !data.references.some(ref=>ref.id===entry.referenceId &&
      ref.titleId===entry.titleId && ref.titleCreatedAt===entry.titleCreatedAt))
      throw Error("Unresolved Cinema reference");
  }
  const pending=[...heads.values()];
  const records=project(scope,data);
  data.cinemaSync={version:1,scope,pending,snapshot:snapshotVersion(records,pending,versionOf)};
  const result=inspectCinemaRecords(scope,data,versionOf);
  if (!same(result.legacy,legacy)) throw Error("Changed legacy Cinema records");
  const storedById=new Map(result.operations.map(op=>[op.id,op]));
  for (const op of [...incoming.filter(x=>!unversioned.has(x.id)),...operations.filter(x=>!seen.has(x.id))]) {
    const stored=storedById.get(op.id);
    if (!stored || !same(stored.record,op.record) || !same(stored.marker,op.marker))
      throw Error("Lossy Cinema projection");
  }
  return {data,conflicts};
}
