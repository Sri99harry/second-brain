// Pure document and merge contract. No SDK, dispatch or local write capability.
import {canonicalJSON, activeDeletionOpId, deletionContext, deletionOperationDecision,
  nextDeletionMarker} from "../sync-core.js";
import {stampRecord, verifyHistory} from "./sync-records.js";
import {fingerprint} from "../sync-settlement.js";

const same = (a,b) => canonicalJSON(a) === canonicalJSON(b);
const text = x => typeof x === "string" && x.length > 0;
const map = x => x !== null && typeof x === "object" && !Array.isArray(x);
const positive = x => Number.isSafeInteger(x) && x > 0;
const time = x => text(x) && Number.isFinite(Date.parse(x)) && new Date(x).toISOString() === x;
const operation = x => typeof x === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(x);
const only = (obj, keys) => map(obj) && Object.keys(obj).every(k => keys.includes(k));
function requireValid(ok) {
  if (!ok) throw Error("Invalid Cinema document");
}
const stores = {
  details:["rating","episode_rating","season","season_rating","unfinished","viewing","relationship","rewatch","match","override"],
  notebook:["journal","art_ref","technique","person_pref","assessment","character","upcoming"],
  library:["preset","filters"],
  formats:["format"],
};

export function cinemaIdentity(id, uid) {
  requireValid(text(id) && text(uid));
  const parts = id.split(":").map(decodeURIComponent);
  const [type,owner,store] = parts;
  const kind = type.slice(7), sourceId = parts.at(-1);
  requireValid(owner === uid && type.startsWith("cinema_") && text(sourceId) &&
    Object.hasOwn(stores,store) && stores[store].includes(kind) &&
    parts.length === (store === "details" ? 6 : 4) && parts.map(encodeURIComponent).join(":") === id);
  const scope = {uid,store};
  if (store === "details") {
    requireValid(text(parts[3]) && text(parts[4]));
    Object.assign(scope,{titleId:parts[3],titleCreatedAt:parts[4]});
  }
  return {type,scope,sourceId};
}

const overrideFields = ["originalTitle","overview","year","releaseDate","runTime","genres","subgenres","moods","originalLanguage","languages","productionCountries","regions","industries","directors","actors","creators","cinematographers","editors","producers","composers","sourceType","platforms"];
const allowedFields = {
  cinema_rating: "id viewingId watchedOn watchedYear ratedAt updatedAt note criteria scores".split(" "),
  cinema_episode_rating: "id viewingId watchedOn watchedYear ratedAt updatedAt note criteria scores seasonNumber episodeNumber title status".split(" "),
  cinema_season: "seasonNumber name status".split(" "),
  cinema_season_rating: "season entry".split(" "),
  cinema_unfinished: "active note at watchedMinutes".split(" "),
  cinema_viewing: "id scope completed datePrecision watchedOn watchedYear displayDate durationMinutes seasonNumber episodeNumber episodeNumbers passNumber bulkGroupId isRewatch note createdAt updatedAt".split(" "),
  cinema_relationship: "id sourceId targetId type sourceLabel targetLabel".split(" "),
  cinema_match: "tmdbId mediaType".split(" "),
  cinema_override: "value base".split(" "),
  cinema_journal: "id titleId titleCreatedAt kind sessionId referenceId writtenOn text quote timestamp context emotion favorite prompts createdAt updatedAt sourceEntryId sourceField title".split(" "),
  cinema_art_ref: "id titleId titleCreatedAt title techniqueIds screenshots timestamp timestampSeconds notes observations createdAt updatedAt".split(" "),
  cinema_technique: "id name".split(" "),
  cinema_person_pref: "id notes favorite".split(" "),
  cinema_assessment: "id key personKey titleId titleCreatedAt seasonNumber role contribution value note".split(" "),
  cinema_character: "id name favorite portrayalKeys portrayals notes personality arc quotes scenes journalIds referenceIds".split(" "),
  cinema_upcoming: "id titleId titleCreatedAt region enabledSince deliveredKeys".split(" "),
  cinema_preset: "id name formatId filters".split(" "),
  cinema_format: ["id","name","icon","episodic"],
  cinema_filters: "q tab view sort groups yearFrom yearTo decade runtimeMin runtimeMax ratingMin ratingMax score75Min score75Max favorite wantToRewatch watchHistory watchCountMin watchCountMax lastWatchedFrom lastWatchedTo addedFrom addedTo includeAllStatuses".split(" "),
};

function validateValue({type,meta}) {
  const {value:v,scope,sourceId:k} = meta;
  const row = map(v) && v.id === k;
  const linked = row && text(v.titleId) && text(v.titleCreatedAt);
  if (type !== "cinema_rewatch") requireValid(only(v,allowedFields[type]));
  switch (type) {
    case "cinema_rating": return row && map(v.criteria ?? v.scores);
    case "cinema_episode_rating": return row && map(v.criteria ?? v.scores) && positive(v.episodeNumber) &&
      Number.isInteger(v.seasonNumber) && v.seasonNumber >= 0;
    case "cinema_season": return map(v) && /^\d+$/.test(k) && !("viewings" in v);
    case "cinema_season_rating": return only(v,["season","entry"]) && text(v.season) && /^\d+$/.test(v.season) &&
      only(v.entry,allowedFields.cinema_rating) && text(v.entry.id) &&
      map(v.entry.criteria ?? v.entry.scores) && k === canonicalJSON([v.season,v.entry.id]);
    case "cinema_unfinished": return k === "title" && map(v) && v.active === true;
    case "cinema_viewing": return row && (!("note" in v) || typeof v.note === "string");
    case "cinema_relationship": return row && v.sourceId === scope.titleId && text(v.type) && text(v.targetId);
    case "cinema_rewatch": return k === "title" && v === true;
    case "cinema_match": return k === "tmdb" && only(v,["tmdbId","mediaType"]) &&
      positive(v.tmdbId) && ["movie","tv"].includes(v.mediaType);
    case "cinema_override": return only(v,["value","base"]) && "value" in v && "base" in v &&
      overrideFields.includes(k);
    case "cinema_journal": return linked && (!("text" in v) || typeof v.text === "string");
    case "cinema_art_ref": return row && (!v.titleId || linked) && Array.isArray(v.screenshots) && Array.isArray(v.techniqueIds);
    case "cinema_technique": return row && text(v.name);
    case "cinema_person_pref": return row && typeof v.favorite === "boolean" && typeof v.notes === "string";
    case "cinema_assessment": return linked && v.key === k && text(v.personKey) && text(v.value) && v.episodeNumber == null;
    case "cinema_character": return row && Array.isArray(v.portrayals) && v.portrayals.length > 0 &&
      v.portrayals.every(p=>text(p?.titleId) && text(p.titleCreatedAt) && text(p.key) && !("missing" in p));
    case "cinema_upcoming": return row && (k === "preferences" ?
      /^[A-Z]{2}$/.test(v.region) && Array.isArray(v.deliveredKeys) :
      linked && k === canonicalJSON([v.titleId,v.titleCreatedAt]));
    case "cinema_preset": return row && text(v.name) && text(v.formatId) && only(v.filters,allowedFields.cinema_filters);
    case "cinema_filters": return map(v);
    case "cinema_format": return row && text(v.name) && text(v.icon) && typeof v.episodic === "boolean";
    default: return false;
  }
}

function validateRow(record,uid,head) {
  const {type,scope,sourceId} = cinemaIdentity(record?.id,uid);
  const row = {id:record.id, type, schemaVersion:1, title:"", content:"", tags:[], links:[],
    meta:{schemaVersion:1, scope, sourceId, value:record.meta?.value}};
  requireValid(validateValue(row) && same(record,head ? stampRecord(row,head) : row));
}

export function validateCinemaOperation(op, uid) {
  requireValid(only(op,["id","rev","createdRev","at","createdAt","opId","ownerUid","kind","marker","record","context","base"]) &&
    op.ownerUid === uid && positive(op.rev) && positive(op.createdRev) && op.createdRev <= op.rev &&
    operation(op.opId) && time(op.createdAt) && time(op.at));
  cinemaIdentity(op.id,uid);
  if (op.base !== undefined) requireValid(only(op.base,["rev","opId"]) && positive(op.base.rev) &&
    op.base.rev >= op.createdRev && operation(op.base.opId) && (op.base.rev < op.rev ? op.base.opId !== op.opId :
      (op.base.rev === op.rev && op.base.opId === op.opId)));
  verifyHistory(op.id,op.marker);
  for (const r of op.marker?.revisions ?? []) requireValid(time(r.at) && (r.action !== "deleted" || operation(r.opId)));
  if (op.kind === "delete") {
    requireValid(op.record === null && activeDeletionOpId(op.marker) === op.opId && op.marker.updatedAt === op.at);
    const prior = op.marker.revisions.slice(0,-1);
    requireValid(same(op.context,deletionContext(prior.length ? {state:"superseded",revisions:prior} : null)));
  } else {
    requireValid(op.kind === "upsert" && op.record?.id === op.id && !activeDeletionOpId(op.marker) && !("context" in op));
    validateRow(op.record,uid,op);
  }
}

export function validateCinemaSnapshot(state) {
  requireValid(only(state,["uid","version","operations","legacy","unresolved","formatAssignments","revisionHighWater","publicationEnabled","markerCoverage"]) &&
    text(state.uid) && state.version === 1 && state.publicationEnabled === false && state.markerCoverage === "local-only" &&
    Array.isArray(state.operations) && Array.isArray(state.legacy) &&
    (!Object.hasOwn(state,"unresolved") || Array.isArray(state.unresolved)));
  if (Object.hasOwn(state,"formatAssignments")) requireValid(map(state.formatAssignments) &&
    Object.entries(state.formatAssignments).every(([id,format])=>text(id) && text(format)));
  const ids = new Set(), ops = new Set();
  const versions = new Set();
  const version = ({base,...op})=>canonicalJSON(op);
  let high = 0, deletes = 0;
  for (const op of state.operations) {
    validateCinemaOperation(op,state.uid);
    requireValid(!ids.has(op.id) && !ops.has(op.opId));
    for (const r of op.marker?.revisions ?? []) {
      if (!r.opId || (op.kind==="delete" && r.opId===op.opId)) continue;
      requireValid(r.opId!==op.opId && !ops.has(r.opId));
      ops.add(r.opId);
    }
    high = Math.max(high,op.rev);
    ids.add(op.id); ops.add(op.opId);
    versions.add(version(op));
    if (op.kind === "delete") deletes++;
  }
  for (const row of state.legacy) {
    validateRow(row,state.uid);
    requireValid(!ids.has(row.id));
    ids.add(row.id);
  }
  for (const remote of state.unresolved ?? []) {
    validateCinemaOperation(remote,state.uid);
    const key=version(remote);
    requireValid(!versions.has(key));
    versions.add(key);
    high = Math.max(high,remote.rev);
  }
  requireValid(high === state.revisionHighWater);
  return {cinemaRecords:ids.size-deletes,cinemaDeletes:deletes,cinemaLegacy:state.legacy.length,
    ...(state.unresolved ? {cinemaUnresolved:state.unresolved.length} : {})};
}

// Preserve every existing short address. Extended addresses use a disjoint
// namespace. The inverse is the full identity on BOTH documents, never the
// digest alone. Reads recompute it, and plans compare the full local IDs.
export async function cinemaKey({type,scope,sourceId}) {
  const parent = scope.store === "details" ? [scope.titleId,scope.titleCreatedAt] : [];
  const key = [type,...parent,sourceId.replaceAll("%","%25").replaceAll("/","%2F")].join(":");
  if (key.length <= 200 && (!parent.length || (/^[a-zA-Z0-9_-]+$/.test(parent[0]) && time(parent[1]))))
    return key;
  return "s2-" + await fingerprint([type,scope,sourceId],canonicalJSON);
}

export async function cloudPair(op,uid) {
  validateCinemaOperation(op,uid);
  const identity = cinemaIdentity(op.id,uid), id = await cinemaKey(identity);
  const base = {baseRev:op.base?.rev ?? 0, baseOpId:op.base?.opId ?? null};
  // Local re-adds and history that predates this route require review.
  if (op.kind === "delete") {
    requireValid(op.marker.revisions.length === 1);
    return [null,{...nextDeletionMarker(id,null,op.at,op.opId),schemaVersion:1,...identity,
      createdAt:op.createdAt,createdRev:op.createdRev,rev:op.rev,...base}];
  }
  requireValid(op.marker === null);
  return [{...op.record,id,...base},null];
}

export async function readCinemaPair(uid,id,[live,marker]) {
  requireValid(!live || !marker);
  const doc = live ?? marker;
  if (!doc) return null;
  const {scope,sourceId} = live ? live.meta : marker;
  const parent = scope.store === "details" ? [scope.titleId,scope.titleCreatedAt] : [];
  const localId = [doc.type,uid,scope.store,...parent,sourceId].map(encodeURIComponent).join(":");
  const {baseRev,baseOpId,rev} = doc;
  const base = baseRev === 0 ? undefined : {rev:baseRev,opId:baseOpId};
  const op = {id:localId, ownerUid:uid, rev, at:doc.updatedAt, ...(base ? {base} : {})};
  if (live) Object.assign(op,{kind:"upsert", createdRev:live.fr["meta.sourceId"],createdAt:live.createdAt,
    opId:live.meta.opId, marker:null,record:{...live,id:localId}});
  else Object.assign(op,{kind:"delete",createdRev:doc.createdRev,createdAt:doc.createdAt,opId:activeDeletionOpId(marker),
    marker:nextDeletionMarker(localId,null,doc.updatedAt,activeDeletionOpId(marker)),record:null,context:deletionContext(null)});
  if (live) { delete op.record.baseRev; delete op.record.baseOpId; }
  requireValid(doc.id === id && baseRev < rev && same(await cloudPair(op,uid),[live,marker]));
  return op;
}

function sameCreation(a,b) {
  if (a.createdRev !== b.createdRev || a.createdAt !== b.createdAt) return false;
  if (!a.record || !b.record) return true;
  const x=a.record.meta.value, y=b.record.meta.value;
  if (!["createdAt","ratedAt","titleId","titleCreatedAt","personKey"].every(k=>x[k]===y[k]) ||
      x.entry?.ratedAt !== y.entry?.ratedAt) return false;
  if (a.record.type !== "cinema_character") return true;
  const prior = new Map(x.portrayals.map(p=>[p.key,p]));
  return y.portrayals.every(p=>!prior.has(p.key) || (prior.get(p.key).titleId===p.titleId &&
    prior.get(p.key).titleCreatedAt===p.titleCreatedAt));
}

// Per-document plan, repeated inside each transaction. A device counter or
// timestamp alone never establishes causality. Never erase local-only data.
export function planCinemaPair(uid,local,remote) {
  if (local) validateCinemaOperation(local,uid);
  if (remote) validateCinemaOperation(remote,uid);
  if (!local) return remote ? "receive" : "unchanged";
  if (remote) requireValid(local.id === remote.id);
  if (remote && !sameCreation(local,remote)) return "conflict";
  if (remote?.kind === "delete") {
    if (local.kind === "delete" && deletionOperationDecision(remote.marker,local).reason === "operation-recorded" &&
        local.rev === remote.rev && same(local.marker,remote.marker)) return "unchanged";
    // A terminal marker can retire only the exact acknowledged predecessor.
    // A pending local edit, restoration or an intervening revision needs review.
    if (local.kind==="upsert" && !local.marker && remote.marker.revisions.length===1 &&
        local.base?.opId===local.opId && local.base.rev===local.rev &&
        remote.base?.opId===local.opId && remote.base.rev===local.rev && remote.rev>local.rev) return "receive";
    return "conflict";
  }
  if (local.marker && (local.kind !== "delete" || local.marker.revisions.length !== 1)) return "conflict";
  if (!remote) return local.base ? "conflict" : "create";
  if (same(local.record,remote.record)) return "unchanged";
  if (local.base?.rev === remote.rev && local.base.opId === remote.opId && local.rev > remote.rev)
    return local.kind === "delete" ? "delete" : "update";
  if (remote.base?.rev === local.rev && remote.base.opId === local.opId && local.base?.opId === local.opId)
    return "receive";
  return "conflict";
}
