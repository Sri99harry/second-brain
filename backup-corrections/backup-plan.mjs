// M03.2. Preview only. No transaction, restore intent, queue or storage writes.
import {mergeNodes, isMarkerActive, hasFieldStamps} from "../js/sync-core.js";
import {canonicalJSON, decodeBackup, history, sha256, snapshotData} from "./backup-format.mjs";

const index = list => new Map(list.map(x => [x.id,x]));
const equal = (a,b) => canonicalJSON(a) === canonicalJSON(b);
// Firestore adds deleted:false on live writes; the local store omits it.
// Compare only that representation difference. Keep original records intact.
export function sameLiveRecord(a,b) {
  if (!a || !b || ![a,b].every(n => !Object.hasOwn(n,"deleted") || n.deleted === false)) return false;
  const live = n => { const copy = {...n}; delete copy.deleted; return copy; };
  return equal(live(a),live(b));
}
const system = new Set(["id","updatedAt","deleted","rev","fm","fr"]);
function fields(n) {
  const result = new Map();
  for (const [k,v] of Object.entries(n)) {
    if (system.has(k)) continue;
    if (k === "meta") {
      for (const [key,value] of Object.entries(v)) result.set("meta." + key,value);
    } else result.set(k,v);
  }
  return result;
}

// A total sort order is insufficient evidence of append-only ancestry.
export function compareHistory(current, incoming) {
  const a = history(current), b = history(incoming);
  for (let i=0; i<Math.min(a.length,b.length); i++)
    if (!equal(a[i],b[i])) return "fork";
  if (a.length !== b.length) return a.length > b.length ? "older" : "extension";
  return equal(current ?? null,incoming ?? null) ? "same" : "envelope-mismatch";
}

function pendingIndex(p) {
  const result = new Map();
  for (const id of p.pendingUpsertIds ?? []) result.set(id,"pending-write");
  for (const id of Object.keys(p.restorations)) result.set(id,"pending-restore");
  for (const id of p.deletedIds) result.set(id,"pending-delete");
  for (const [id,op] of Object.entries(p.deletionOps))
    result.set(id,op.status === "ambiguous" ? "ambiguous-delete" : "pending-delete");
  for (const id of Object.keys(p.conflicts)) result.set(id,"restoration-conflict");
  return result;
}

const hold = (reason, extra={}) => ({action:"review",reason,...extra});
const keep = reason => ({action:"keep",reason});
const fieldRev = (n,k) => n.fr?.[k] ?? 0;

function previewMerge(local, incoming, comparable) {
  if (equal(local,incoming)) return keep("identical");
  if (!hasFieldStamps(local) || !hasFieldStamps(incoming))
    return hold("insufficient-field-history");
  const left = fields(local), right = fields(incoming);
  const paths = new Set([...left.keys(),...right.keys(),...Object.keys(local.fm),
    ...Object.keys(incoming.fm),...Object.keys(local.fr ?? {}),...Object.keys(incoming.fr ?? {})]);
  const problems = [];
  let advances = false;
  for (const path of [...paths].sort()) {
    const l = Object.hasOwn(local.fm,path) ? Date.parse(local.fm[path]) : 0;
    const r = Object.hasOwn(incoming.fm,path) ? Date.parse(incoming.fm[path]) : 0;
    const a = fieldRev(local,path), b = fieldRev(incoming,path);
    const differs = left.has(path) !== right.has(path)
      || (left.has(path) && !equal(left.get(path),right.get(path)));
    if (!l || !r || l < 0 || r < 0) {
      // Missing fields aren't clears. Never silently infer their history.
      if (differs || l !== r || a !== b) problems.push({path,reason:"missing-stamp"});
      continue;
    }
    if (!differs && l === r && a === b) continue;
    if (!a || !b) problems.push({path,reason:"missing-revision"});
    else if (a === b && differs) problems.push({path,reason:"revision-tie"});
    else if ((l-r)*(a-b) < 0 || (a === b && l !== r))
      problems.push({path,reason:"clock-revision-disagreement"});
    else if (b > a) advances = true;
  }
  if (problems.length) return hold("field-conflict",{fields:problems});
  if (!advances) return keep("destination-current");
  if (!comparable) return hold("unproven-lineage");
  const node = mergeNodes(local,incoming);
  if (!node.title?.trim()) return hold("incomplete-node");
  if (Date.parse(node.updatedAt) < Date.parse(local.updatedAt)) return hold("timestamp-regression");
  return equal(node,local) ? keep("destination-current") : {action:"merge",reason:"field-advance",node};
}

/**
 * destination = {data, accountScope, authoritative, comparableIds?}
 * authoritative means full current node AND deletion coverage for this owner.
 * comparableIds must come from trusted, independent revision lineage evidence.
 * The file cannot supply either assertion. A preview is never write authority.
 */
export async function planRecovery(input, destination) {
  const {accountScope=null, authoritative=false, comparableIds=[]} = destination;
  if ((accountScope !== null && (typeof accountScope !== "string" || !accountScope.trim()))
    || typeof authoritative !== "boolean" || !Array.isArray(comparableIds)
    || comparableIds.some(x => typeof x !== "string")) throw new Error("Invalid destination");
  const comparable = new Set(comparableIds);
  const data = snapshotData(destination.data);
  const source = await decodeBackup(input);
  const backed = source.data;
  const local = index(data.nodes), incoming = index(backed.nodes);
  const markers = index(data.deletionMarkers), saved = index(backed.deletionMarkers);
  const pending = pendingIndex(data.pending), archived = pendingIndex(backed.pending);
  const ids = new Set([local,incoming,markers,saved,pending,archived].flatMap(m => [...m.keys()]));
  const owner = source.manifest.accountScope;
  function decide(id, relation) {
    const before = local.get(id), after = incoming.get(id);
    if (pending.has(id)) return hold("destination-" + pending.get(id));
    if (relation === "fork" || relation === "envelope-mismatch") return hold("history-" + relation);
    if (isMarkerActive(markers.get(id))) return hold("destination-deleted");
    if (archived.has(id)) return hold("source-" + archived.get(id));
    if (relation === "older") return keep("destination-history-newer");
    if (isMarkerActive(saved.get(id))) return hold("source-deleted");
    if (relation === "extension") return hold("history-extension");
    if (!after) return keep("absent-from-backup");
    if (before && sameLiveRecord(before,after)) return keep("identical");
    if (owner && accountScope && owner !== accountScope) return hold("account-mismatch");
    if (!authoritative) return hold("unverified-destination");
    if (!after.title?.trim()) return hold("incomplete-node");
    if (data.pending.pendingUpsertIds === null) return hold("unknown-destination-work");
    if (!source.verified) return hold("legacy-unverified");
    if (!owner || !accountScope) return hold("unknown-account");
    if (backed.pending.pendingUpsertIds === null) return hold("unknown-source-work");
    if (source.manifest.markerCoverage !== "complete") return hold("unknown-source-history");
    if (!before) {
      if (markers.has(id)) return hold("missing-restored-record");
      return {action:"add",reason:"verified-absence",node:after};
    }
    return previewMerge(before,after,comparable.has(id));
  }
  const decisions = [...ids].sort().map(id => {
    const relation = compareHistory(markers.get(id),saved.get(id));
    return {id,history:relation,...decide(id,relation)};
  });
  const counts = {add:0,merge:0,keep:0,review:0};
  for (const row of decisions) counts[row.action]++;
  return {sourceDigest:source.integrity?.digest ?? null,
    baselineDigest:await sha256({accountScope,authoritative,comparableIds:[...comparable].sort(),data}),
    warnings:source.warnings, counts, decisions};
}
