// M03.1. Browser Web Crypto and JSON only. No store, clock or I/O.
import {validateCinemaSnapshot} from "../js/cinema/cloud-contract.js";
const own = Object.hasOwn;
const object = x => x !== null && typeof x === "object" && !Array.isArray(x);
const string = x => typeof x === "string" && x.trim().length > 0;
const count = x => Number.isSafeInteger(x) && x >= 0;
const stamp = x => string(x) && /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(x)
  && Number.isFinite(Date.parse(x));
const safe = k => !["__proto__", "constructor", "prototype"].includes(k);
const id = k => string(k) && safe(k) && !k.includes("/");
function check(ok, label) {
  if (!ok) throw new Error("Invalid backup: " + label);
}
function shape(x, keys, optional = []) {
  check(object(x) && keys.every(k => own(x, k))
    && Object.keys(x).every(k => keys.includes(k) || optional.includes(k)), "schema");
}

// Sort keys directly (including integer-like keys), retain array order.
// Reject lossy JSON inputs instead of silently dropping fields.
export function canonicalJSON(x) {
  if (x === null || typeof x === "boolean" || typeof x === "string" || Number.isFinite(x))
    return JSON.stringify(x);
  if (Array.isArray(x)) {
    check(Object.keys(x).length === x.length, "sparse array");
    return "[" + Array.from(x, canonicalJSON).join(",") + "]";
  }
  check(object(x) && [Object.prototype, null].includes(Object.getPrototypeOf(x)), "JSON value");
  return "{" + Object.keys(x).sort().map(k => {
    check(safe(k), "unsafe key");
    return JSON.stringify(k) + ":" + canonicalJSON(x[k]);
  }).join(",") + "}";
}
export async function sha256(value) {
  const bytes = new TextEncoder().encode(canonicalJSON(value));
  const hash = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, "0")).join("");
}
const copy = x => JSON.parse(canonicalJSON(x));

function unique(items, key, label) {
  check(Array.isArray(items), label);
  const seen = new Set();
  for (const item of items) {
    const k = key(item);
    check(id(k) && !seen.has(k), label + " invalid or duplicate ID");
    seen.add(k);
  }
  return seen;
}
function dict(x, valid, label) {
  check(object(x) && Object.entries(x).every(([k,v]) => id(k) && valid(v)), label);
}
function nodes(list) {
  const ids = unique(list, n => n?.id, "nodes");
  for (const n of list) {
    check(object(n) && (!own(n,"deleted") || n.deleted === false), "live node");
    for (const k of ["title","content","type"]) if (own(n,k)) check(typeof n[k] === "string", k);
    for (const k of ["links","tags"]) if (own(n,k)) check(Array.isArray(n[k]), k);
    if (own(n,"meta")) check(object(n.meta), "meta");
    if (own(n,"rev")) check(count(n.rev) && n.rev > 0, "rev");
    for (const k of ["fm","fr"]) if (own(n,k)) {
      check(object(n[k]), k);
      for (const [path,v] of Object.entries(n[k])) {
        check(string(path) && (!path.startsWith("meta.") || safe(path.slice(5))) && !["id","deleted","updatedAt","fm","fr","rev","meta"].includes(path)
          && (k === "fm" ? stamp(v) : count(v) && v > 0), k);
      }
    }
    check(!Object.keys(n).some(k => k.startsWith("meta.")), "ambiguous field path");
  }
  return ids;
}

// Legacy marker envelopes have no revision array. Use a comparison view only.
export function history(marker) {
  if (!marker) return [];
  if (marker.revisions) return marker.revisions;
  const events = [{action:"deleted", at:marker.deletedAt}];
  if (marker.supersededAt) events.push({action:"restored", at:marker.supersededAt});
  return events;
}
function markerValid(m, operations) {
  check(stamp(m.deletedAt) && (m.supersededAt == null || stamp(m.supersededAt)), "marker dates");
  const restored = Boolean(m.supersededAt);
  check(!own(m,"state") || m.state === (restored ? "superseded" : "deleted"), "marker state");
  if (own(m,"revisions")) check(Array.isArray(m.revisions) && m.revisions.length, "revision list");
  const events = history(m);
  let deletedAt;
  for (const [i,e] of events.entries()) {
    check(object(e) && stamp(e.at) && e.action === (i % 2 ? "restored" : "deleted"), "revision order");
    if (e.action === "deleted") deletedAt = e.at;
    if (own(e,"opId")) {
      check(e.action === "deleted" && string(e.opId) && !operations.has(e.opId), "revision opId");
      operations.set(e.opId, m.id);
    }
  }
  const last = events.at(-1);
  check(deletedAt === m.deletedAt && restored === (last.action === "restored")
    && (!restored || last.at === m.supersededAt)
    && (!own(m,"updatedAt") || m.updatedAt === last.at), "marker history mismatch");
}

export function emptyPending() {
  return {deletedIds:[], deletionOps:{}, restorations:{}, restorationRevisions:{},
    conflicts:{}, pendingUpsertIds:null};
}
function operation(op) {
  if (!object(op) || !string(op.opId) || !["pending","ambiguous"].includes(op.status)
    || typeof op.legacy !== "boolean" || !(stamp(op.at) || (op.legacy && op.at === ""))
    || ![null,"create","retire"].includes(op.lifecycle)) return false;
  const c = op.context;
  return c === null || (object(c) && count(c.revisions) && ["deleted","superseded","none"].includes(c.state)
    && (c.activeRevision === null || string(c.activeRevision))
    && ["deleted","restored",""].includes(c.lastAction) && (c.lastAt === "" || stamp(c.lastAt)));
}
function validate(data) {
  shape(data, ["nodes","deletionMarkers","pending","revisionHighWater"], ["recovery","cinema"]);
  if (own(data,"recovery")) {
    const r = data.recovery;
    shape(r, ["drafts","stagedIds","stagedRecords","failures","quarantined","updateRequired","dispatches","suspensionIds","activeDispatches"]);
    check(Array.isArray(r.drafts) && Array.isArray(r.stagedIds) && Array.isArray(r.failures)
      && Array.isArray(r.quarantined) && typeof r.updateRequired === "boolean"
      && Array.isArray(r.stagedRecords) && Array.isArray(r.dispatches) && count(r.activeDispatches), "recovery evidence");
    unique(r.stagedIds, x => x, "staged IDs");
    unique(r.suspensionIds, x => x, "suspension IDs");
  }
  const live = nodes(data.nodes);
  check(count(data.revisionHighWater), "revisionHighWater");
  for (const n of data.nodes) {
    for (const key of ["createdAt","updatedAt"]) if (own(n,key)) check(stamp(n[key]), key);
    for (const rev of [n.rev ?? 0, ...Object.values(n.fr ?? {})])
      check(rev <= data.revisionHighWater, "revisionHighWater below record");
  }
  unique(data.deletionMarkers, m => m?.id, "markers");
  const operations = new Map();
  for (const m of data.deletionMarkers) markerValid(m, operations);
  const p = data.pending;
  shape(p, Object.keys(emptyPending()));
  unique(p.deletedIds, x => x, "pending deletes");
  if (p.pendingUpsertIds !== null)
    for (const k of unique(p.pendingUpsertIds, x => x, "pending writes")) check(live.has(k), "missing upsert");
  dict(p.deletionOps, operation, "deletion operation");
  const observed = new Set();
  for (const [k,op] of Object.entries(p.deletionOps)) {
    check(!observed.has(op.opId) && (!operations.has(op.opId) || operations.get(op.opId) === k), "operation identity");
    observed.add(op.opId);
  }
  dict(p.restorations, stamp, "restoration");
  const restorationRevision = v => string(v) || (object(v) && v.version === 1
    && string(v.restoreId) && (v.revision === null || string(v.revision))
    && (v.opId === null || string(v.opId)) && typeof v.legacy === "boolean"
    && ["bound-revision","pending-op","committed-op","cancelled","new-import","legacy-ambiguous"].includes(v.opState)
    && Object.keys(v).every(k => ["version","restoreId","revision","opId","opState","legacy"].includes(k)));
  dict(p.restorationRevisions, restorationRevision, "restoration revision");
  for (const k of Object.keys(p.restorationRevisions)) check(own(p.restorations,k), "unbound revision");
  dict(p.conflicts, object, "conflict");
  const counts = {nodes:live.size, markers:data.deletionMarkers.length, pendingDeletes:p.deletedIds.length};
  if (own(data,"cinema")) {
    Object.assign(counts,validateCinemaSnapshot(data.cinema));
    check(data.cinema.revisionHighWater <= data.revisionHighWater,"Cinema revision high-water");
  }
  return counts;
}
function validateEnvelope(b) {
  shape(b, ["app","version","backupId","exportedAt","manifest","data"]);
  check(b.app === "second-brain" && b.version === (own(b.data,"cinema") ? 3 : 2)
    && string(b.backupId) && stamp(b.exportedAt), "header");
  const m = b.manifest;
  shape(m, ["scope","accountScope","markerCoverage","syncState","counts"]);
  check(["device","account"].includes(m.scope) && (m.accountScope === null || string(m.accountScope))
    && ["partial","complete","unknown"].includes(m.markerCoverage)
    && ["unknown","pending","settled"].includes(m.syncState), "manifest");
  check(canonicalJSON(m.counts) === canonicalJSON(validate(b.data)), "counts");
  if (b.version === 3) check(m.scope === "device" && m.accountScope === null &&
    m.markerCoverage !== "complete" && m.syncState !== "settled","Cinema coverage");
  const p = b.data.pending;
  if (m.scope === "account") check(m.accountScope && m.markerCoverage === "complete"
    && p.pendingUpsertIds !== null && m.syncState !== "unknown", "incomplete account snapshot");
  if (m.syncState === "settled") check(Object.values(p).every(v => v !== null && !Object.keys(v).length), "unsettled work");
}

// Caller supplies identity, time and capture evidence. No inference from sync status.
export async function createBackup({backupId, exportedAt, accountScope=null,
    scope="device", markerCoverage="unknown", syncState="unknown", data}) {
  const snapshot = copy(data);
  const body = copy({app:"second-brain", version:own(snapshot,"cinema") ? 3 : 2, backupId, exportedAt,
    manifest:{scope,accountScope,markerCoverage,syncState,counts:validate(snapshot)}, data:snapshot});
  validateEnvelope(body);
  return {...body, integrity:{algorithm:"SHA-256", digest:await sha256(body)}};
}

export async function decodeBackup(input) {
  const b = copy(typeof input === "string" ? JSON.parse(input) : input);
  if (Array.isArray(b) || (object(b) && (b.version === 1 || !own(b,"version")))) {
    if (!Array.isArray(b)) {
      shape(b, ["nodes"], ["version","app","exportedAt","settings"]);
      check(!own(b,"app") || b.app === "second-brain", "legacy app");
    }
    const list = Array.isArray(b) ? b : b.nodes;
    nodes(list);
    return {version:1, verified:false, manifest:{scope:"device",accountScope:null,
      markerCoverage:"unknown",syncState:"unknown"}, data:{nodes:list,deletionMarkers:[],
      pending:emptyPending(),revisionHighWater:null}, warnings:["unverified-legacy","unknown-history",
        ...(own(b,"settings") ? ["settings-excluded"] : [])]};
  }
  check(object(b) && (b.version === 2 || (b.version === 3 && object(b.data?.cinema))), "unsupported version");
  const {integrity,...body} = b;
  shape(integrity, ["algorithm","digest"]);
  check(integrity.algorithm === "SHA-256" && /^[a-f0-9]{64}$/.test(integrity.digest)
    && await sha256(body) === integrity.digest, "SHA-256 digest");
  validateEnvelope(body);
  return {...body, integrity, verified:true, warnings:[]};
}

// Validate and detach a caller-provided destination before any async work.
export function snapshotData(data) {
  const snapshot = copy(data);
  validate(snapshot);
  return snapshot;
}
