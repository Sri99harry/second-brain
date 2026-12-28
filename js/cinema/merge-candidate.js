// Detached candidate for a single storage scope. Validate linked rows and
// the lossless projection before the store makes one checked write.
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

// Materialize detached backup rows for inspection without applying sync heads,
// deletion attempts or remote conflict versions to the current store.
export function materializeCinemaRows(scope, rows, initial) {
  const data = structuredClone(initial);
  const rank = row => row.type === "cinema_season" ? 0 : 1;
  for (const row of [...rows].sort((a, b) => rank(a) - rank(b))) {
    if (!same(row.meta.scope, scope)) throw Error("Cinema backup scope mismatch");
    receive(data, structuredClone(row));
  }
  const projected = project(scope, data);
  if (projected.size !== rows.length || rows.some(row =>
    !same(projected.get(row.id)?.meta.value, row.meta.value))) throw Error("Lossy Cinema backup projection");
  return data;
}

function retire(data,record) {
  const kind=record.type.slice(7);
  const {sourceId,value}=record.meta;
  const remove=(rows,id)=>rows.filter(row=>row.id!==id);
  if (Object.hasOwn(lists,kind)) {
    const field=lists[kind];
    data[field]=remove(data[field],sourceId);
  } else if (kind==="filters") delete data.prefs[sourceId];
  else if (kind==="rewatch") data.wantToRewatch=false;
  else if (kind==="match") {
    delete data.metadata.tmdbId;
    delete data.metadata.mediaType;
  } else if (kind==="override") delete data.metadata.manual[sourceId];
  else if (kind==="viewing") data.viewingData.sessions=remove(data.viewingData.sessions,sourceId);
  else {
    const r=data.ratingData;
    if (kind==="rating") r.viewings=remove(r.viewings,sourceId);
    else if (kind==="episode_rating") r.episodes=remove(r.episodes,sourceId);
    else if (kind==="unfinished") r.unfinished=null;
    else if (kind==="season_rating") {
      const season=r.seasons[value.season];
      season.viewings=remove(season.viewings,value.entry.id);
    } else if (kind==="season" && !r.seasons[sourceId].viewings.length) delete r.seasons[sourceId];
    else throw Error("Unresolved Cinema deletion");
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
  const rank=op=>op.kind==="delete" && op.id.startsWith("cinema_season:") ? 2 :
    ["cinema_season","cinema_art_ref"].includes(op.record?.type) ? 0 : 1;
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
    if (action==="receive" && !record && local?.record) retire(data,local.record);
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
