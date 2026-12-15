import { extractLinks, extractTags, resolveLinks, TYPES } from "./parser.js";
import { linkedWithIn, progressIn } from "./para.js";
import { seedNodes } from "./seed.js";
import { titleKey, relaxedKey } from "./util.js";
import { isMarkerActive, mergeNodes, shouldApplyRemote, stampFields } from "./sync-core.js";

const NODES_KEY = "sb:v1:nodes";
const SETTINGS_KEY = "sb:v1:settings";
const SEEDED_KEY = "sb:v1:seeded";
const DELETED_KEY = "sb:v1:deleted";
const RESTORE_IDS_KEY = "sb:v1:restore-ids";
const RESTORATIONS_KEY = "sb:v1:restorations";

const DEFAULT_SETTINGS = {
  geminiKey: "",
  tmdbKey: "",
  youtubeKey: "",
  theme: "dark",
};

let nodes = [];
let settings = { ...DEFAULT_SETTINGS };
let storageState = "ok";
const subscribers = new Set();

// Ids deleted on this device that the cloud may still hold. They are kept until
// Firestore confirms the delete, so an offline delete is not re-added by the
// next snapshot.
const tombstones = new Set((readJSON(DELETED_KEY, []) || []).filter((id) => typeof id === "string"));
// Intentional restorations are durable local intent until the cloud transaction
// supersedes the deletion marker. Ordinary edits and saves never add to this.
const restorations = new Map(
  Object.entries(readJSON(RESTORATIONS_KEY, {}) || {})
    .filter(([id, at]) => typeof id === "string" && typeof at === "string"),
);
// Latest deletion marker per id, refreshed from the authoritative listener.
let deletionMarkers = new Map();

export function isRestoring(id) {
  return restorations.has(id);
}

export function restorationIntent(id) {
  return restorations.get(id) ?? null;
}

export function restorationIntents() {
  return new Map(restorations);
}

export function clearRestoration(id) {
  if (!restorations.delete(id)) return false;
  persistRestorations();
  return true;
}

function persistRestorations(queue = restorations) {
  try {
    if (!queue.size) localStorage.removeItem(RESTORATIONS_KEY);
    else localStorage.setItem(RESTORATIONS_KEY, JSON.stringify(Object.fromEntries(queue)));
    return true;
  } catch {
    storageState = "error";
    return false;
  }
}

// Active deletion markers are authoritative over stale live copies. An
// intentional restoration keeps its local node so the transactional upload can
// supersede the marker; every other local copy is removed without queuing a
// fresh delete (the cloud record is already gone).
export function applyDeletionMarkers(list) {
  const markers = new Map();
  for (const marker of Array.isArray(list) ? list : []) {
    const id = String(marker?.id ?? "");
    if (id) markers.set(id, marker);
  }
  deletionMarkers = markers;
  const active = new Set();
  for (const [id, marker] of markers) {
    if (isMarkerActive(marker)) active.add(id);
  }
  let changed = false;
  const keep = [];
  for (const node of nodes) {
    if (active.has(node.id) && !restorations.has(node.id)) {
      changed = true;
      continue;
    }
    keep.push(node);
  }
  if (changed) {
    nodes = keep;
    reindexAll();
    persistNodes();
    emit();
  }
  let queueChanged = false;
  for (const id of active) {
    if (tombstones.delete(id)) queueChanged = true;
  }
  if (queueChanged) persistTombstones();
  return changed;
}

export function knownMarker(id) {
  return deletionMarkers.get(id) ?? null;
}

function persistTombstones(queue = tombstones) {
  try {
    localStorage.setItem(DELETED_KEY, JSON.stringify([...queue]));
    return true;
  } catch {
    storageState = "error";
    return false;
  }
}

export function isPendingDelete(id) {
  return tombstones.has(id);
}

export function pendingDeletes() {
  return [...tombstones];
}

export function dropTombstone(id) {
  if (tombstones.delete(id)) persistTombstones();
}

export function subscribe(fn) {
  subscribers.add(fn);
  return () => subscribers.delete(fn);
}

function emit() {
  subscribers.forEach((fn) => fn());
}

function readJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

// This app's own throwaway copies: a probe's restore point, an older build's
// snapshot. They are never read by the app, so a full disk can reclaim them.
const SNAPSHOT_KEY = /^sb:(?:v\d+:)?(?:[a-z-]+:)?(?:backup|snapshot)/i;

function pruneSnapshots() {
  const removed = [];
  try {
    for (let index = localStorage.length - 1; index >= 0; index -= 1) {
      const key = localStorage.key(index);
      if (!key || key === NODES_KEY || key === DELETED_KEY || !SNAPSHOT_KEY.test(key)) continue;
      localStorage.removeItem(key);
      removed.push(key);
    }
  } catch {
    /* private mode: nothing to reclaim */
  }
  return removed;
}

function isQuotaError(error) {
  return error?.name === "QuotaExceededError" || /quota|exceeded/i.test(error?.message ?? "");
}

// Writes the whole list, and says whether the browser accepted it. A full
// localStorage is usually an old snapshot, so one is dropped and the write
// retried once — the import must not look finished while nothing was saved.
function persistNodes() {
  const payload = JSON.stringify(nodes);
  try {
    localStorage.setItem(NODES_KEY, payload);
    storageState = "ok";
    return true;
  } catch (error) {
    if (isQuotaError(error) && pruneSnapshots().length) {
      try {
        localStorage.setItem(NODES_KEY, payload);
        storageState = "ok";
        return true;
      } catch {
        /* the payload itself is too large */
      }
    }
    storageState = "error";
    return false;
  }
}

function persistSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    storageState = "error";
  }
}

export function newId() {
  return `n_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

function cleanStamps(fm) {
  if (!fm || typeof fm !== "object" || Array.isArray(fm)) return null;
  const entries = Object.entries(fm).filter(([key, value]) =>
    key && typeof value === "string" && Number.isFinite(Date.parse(value)),
  );
  return entries.length ? Object.fromEntries(entries) : null;
}

function normalise(raw) {
  const now = new Date().toISOString();
  const type = TYPES.includes(raw.type) ? raw.type : "thought";
  const node = {
    id: String(raw.id || newId()),
    title: String(raw.title || "Untitled").trim() || "Untitled",
    type,
    content: String(raw.content ?? ""),
    createdAt: raw.createdAt || now,
    updatedAt: raw.updatedAt || raw.createdAt || now,
    tags: Array.isArray(raw.tags) ? raw.tags.map((t) => String(t).toLowerCase()) : [],
    links: Array.isArray(raw.links) ? raw.links : [],
    meta: cleanMeta(raw.meta),
  };
  const fm = cleanStamps(raw.fm);
  if (fm) node.fm = fm;
  return node;
}

// Firestore refuses a document holding `undefined`, so a field cleared in the
// editor is dropped here instead of failing the write.
function cleanMeta(meta) {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return {};
  return Object.fromEntries(Object.entries(meta).filter(([, value]) => value !== undefined));
}

function titleMap(extra) {
  const map = new Map();
  for (const node of nodes) map.set(titleKey(node.title), node);
  if (extra) map.set(titleKey(extra.title), extra);
  return map;
}

function reindexAll(records = nodes) {
  const base = new Map();
  const relaxed = new Map();
  for (const node of records) {
    base.set(titleKey(node.title), node);
    relaxed.set(relaxedKey(node.title), node);
  }

  // A relation exported by Notion arrives as the CSV cell text, so it can be
  // "Health - Fitness" where the node is "Health & Fitness". Left alone the
  // token dangles and the area box stays empty; rewriting it to the node's own
  // title heals data imported before the importer learned to do this itself.
  const repair = (content, map) =>
    String(content ?? "").replace(/\[\[([^[\]\n]{1,140})\]\]/g, (full, raw) => {
      const title = raw.trim();
      if (!title || map.get(titleKey(title))) return full;
      const node = relaxed.get(relaxedKey(title));
      return node ? `[[${node.title}]]` : full;
    });

  for (const node of records) {
    const key = titleKey(node.title);
    const previous = base.get(key);
    // The node's own title sits on top of the shared map while it resolves, so a
    // self-link resolves to itself even when another page holds the same title
    // (the old per-node map did exactly that, at O(N) instead of O(N²)).
    base.set(key, node);
    node.content = repair(node.content, base);
    node.links = resolveLinks(extractLinks(node.content), base);
    node.tags = [...new Set([...node.tags, ...extractTags(node.content), ...extractTags(node.title)])];
    if (previous === undefined) base.delete(key);
    else base.set(key, previous);
  }
}

// On interruption, the persisted library decides which queue changes committed.
// Only reconcile IDs whose membership changed during this import.
function recoverRestore(stored) {
  const affected = readJSON(RESTORE_IDS_KEY, null);
  if (!Array.isArray(affected) || !Array.isArray(stored)) return;
  const live = new Set(stored.map(node => node.id));
  let restored = false;
  for (const id of affected) {
    if (live.has(id)) {
      tombstones.delete(id);
      if (!restorations.has(id)) {
        restorations.set(id, new Date().toISOString());
        restored = true;
      }
    } else {
      tombstones.add(id);
      if (restorations.delete(id)) restored = true;
    }
  }
  const tombOk = persistTombstones();
  const restoreOk = restored ? persistRestorations() : true;
  if (tombOk && restoreOk) localStorage.removeItem(RESTORE_IDS_KEY);
}

export function boot() {
  const stored = readJSON(NODES_KEY, null);
  recoverRestore(stored);
  settings = { ...DEFAULT_SETTINGS, ...readJSON(SETTINGS_KEY, {}) };

  if (Array.isArray(stored) && stored.length) {
    nodes = stored.map(normalise);
  } else if (!localStorage.getItem(SEEDED_KEY)) {
    nodes = seedNodes().map(normalise);
    try {
      localStorage.setItem(SEEDED_KEY, "1");
    } catch {
      storageState = "error";
    }
    persistNodes();
  } else {
    nodes = [];
  }

  reindexAll();
  if (storageState === "ok") persistNodes();
  return { settings: getSettings(), storage: storageState };
}

// One id -> node map over the current store. Snapshot-sized callers (the sync
// merge) build it once instead of re-deriving it from `all()` per document.
export function nodeMap() {
  const map = new Map();
  for (const node of nodes) map.set(node.id, node);
  return map;
}

export function all() {
  return [...nodes].sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
}

export function allByCreated() {
  return [...nodes].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
}

export function get(id) {
  return nodes.find((node) => node.id === id) ?? null;
}

export function findByTitle(title) {
  return nodes.find((node) => titleKey(node.title) === titleKey(title)) ?? null;
}

// `silent` updates memory only: a bulk import writes a thousand nodes, and one
// persist plus one repaint per node would repaint the page a thousand times.
export function save(input, { silent = false } = {}) {
  const now = new Date().toISOString();
  const existing = input.id ? get(input.id) : null;
  const clean = normalise({
    ...(existing ?? {}),
    ...input,
    id: existing ? existing.id : input.id || newId(),
    createdAt: existing ? existing.createdAt : input.createdAt || now,
    updatedAt: now,
  });
  // Ordinary edits never restore a record with an active durable deletion
  // marker. Only an explicit import (restoration intent) may supersede it.
  const marker = deletionMarkers.get(clean.id);
  if (!restorations.has(clean.id) && isMarkerActive(marker)) {
    return null;
  }

  const map = titleMap(clean);
  clean.links = resolveLinks(extractLinks(clean.content), map);
  clean.tags = [...new Set([...clean.tags, ...extractTags(clean.content), ...extractTags(clean.title)])];
  const base = stampFields(existing, clean, now);

  const index = nodes.findIndex((node) => node.id === base.id);
  if (index >= 0) nodes[index] = base;
  else nodes.unshift(base);

  if (tombstones.delete(base.id)) persistTombstones();
  if (!silent) {
    persistNodes();
    emit();
  }
  return base;
}

// Ends a silent batch: one write, one repaint. Returns whether the browser
// accepted the write, so a caller can say so instead of failing quietly.
export function flush() {
  const saved = persistNodes();
  emit();
  return saved;
}

export function remove(id, { silent = false } = {}) {
  const before = nodes.length;
  nodes = nodes.filter((node) => node.id !== id);
  if (nodes.length !== before) {
    tombstones.add(id);
    if (restorations.delete(id)) persistRestorations();
    persistTombstones();
    if (!silent) {
      persistNodes();
      emit();
    }
  }
}

// Apply documents that came from Firestore. The newer updatedAt wins on both
// sides, and a soft-deleted document removes the node here too — otherwise the
// next snapshot would bring back something deleted on the other device.
export function applyRemote(list) {
  const docs = Array.isArray(list) ? list : [];
  if (!docs.length) return false;
  // One id -> node map for the whole batch: updates keep their position, new
  // ids append and deletes drop out, so the rebuilt list matches the old
  // per-document array surgery in exactly one pass.
  const map = new Map();
  for (const node of nodes) map.set(node.id, node);
  let changed = false;
  for (const raw of docs) {
    const id = String(raw?.id ?? "");
    if (!id) continue;
    if (raw.deleted) {
      if (map.delete(id)) changed = true;
      continue;
    }
    // Deleted here but the delete has not reached Firestore yet: a snapshot from
    // before that delete must not put the node back on screen.
    if (tombstones.has(id)) continue;
    const incoming = normalise(raw);
    const existing = map.get(id);
    if (!existing) {
      map.set(id, incoming);
      changed = true;
    } else if (shouldApplyRemote(incoming, existing)) {
      const merged = mergeNodes(existing, incoming);
      merged.id = id;
      map.set(id, merged);
      changed = true;
    }
  }
  if (!changed) return false;
  nodes = [...map.values()];
  reindexAll();
  persistNodes();
  emit();
  return true;
}

export function backlinksOf(node) {
  if (!node) return [];
  const key = titleKey(node.title);
  return nodes.filter((other) => {
    if (other.id === node.id) return false;
    return other.links.some(
      (link) => link.id === node.id || (link.id === null && titleKey(link.title) === key),
    );
  });
}

export function outgoingLinks(node) {
  if (!node) return [];
  return node.links.map((link) => ({
    ...link,
    node: link.id ? get(link.id) : findByTitle(link.title),
  }));
}

// Relation and rollup logic lives in para.js so the Brain Agent can use it
// without a storage module; here it is bound to the live node list.
export function linkedWith(node, types = null) {
  return linkedWithIn(node, nodes, types);
}

export function nodesOfType(type) {
  return all().filter((node) => node.type === type);
}

// Live rollup, recomputed on every render and never persisted: completed linked
// tasks over all linked tasks. Notion's rollup computes the same number.
export function projectProgress(project) {
  return progressIn(project, nodes);
}

export function danglingLinks() {
  const seen = new Map();
  for (const node of nodes) {
    for (const link of node.links) {
      if (link.id) continue;
      const key = titleKey(link.title);
      if (!seen.has(key)) seen.set(key, { title: link.title, from: [] });
      seen.get(key).from.push(node.id);
    }
  }
  return [...seen.values()];
}

export function stats() {
  const tags = new Set();
  let links = 0;
  const byType = Object.fromEntries(TYPES.map((type) => [type, 0]));
  for (const node of nodes) {
    node.tags.forEach((tag) => tags.add(tag));
    links += node.links.length;
    byType[node.type] = (byType[node.type] ?? 0) + 1;
  }
  return { nodes: nodes.length, tags: tags.size, links, byType };
}

export function getSettings() {
  return { ...settings };
}

export function setSettings(patch) {
  settings = { ...settings, ...patch };
  persistSettings();
  emit();
  return getSettings();
}

export function hasKey(name) {
  return Boolean(String(settings[name] ?? "").trim());
}

export function storageStatus() {
  return storageState;
}

export function exportData({ includeKeys = false } = {}) {
  const payload = {
    app: "second-brain",
    version: 1,
    exportedAt: new Date().toISOString(),
    nodes,
  };
  if (includeKeys) payload.settings = { ...settings };
  return payload;
}

export function importData(payload, { mode = "replace" } = {}) {
  const incoming = Array.isArray(payload) ? payload : payload?.nodes;
  if (!Array.isArray(incoming)) {
    throw new Error("That file has no nodes array.");
  }
  const existingIds = new Set(nodes.map(node => node.id));
  const clean = incoming.map(normalise);
  let nextNodes = clean;
  if (mode !== "replace") {
    // Reindexing mutates content, links and tags. Leave live records untouched.
    const byId = new Map(nodes.map(node => [node.id, { ...node }]));
    for (const node of clean) byId.set(node.id, node);
    nextNodes = [...byId.values()];
  }
  reindexAll(nextNodes);
  const live = new Set(nextNodes.map(node => node.id));
  const nextDeletes = new Set(tombstones);
  const affected = [];
  for (const id of live) {
    if (nextDeletes.delete(id)) affected.push(id);
  }
  for (const { id } of nodes) {
    if (!live.has(id) && !nextDeletes.has(id)) {
      nextDeletes.add(id);
      affected.push(id);
    }
  }
  const now = new Date().toISOString();
  const nextRestorations = new Map(restorations);
  for (const id of [...nextRestorations.keys()]) {
    if (!live.has(id)) nextRestorations.delete(id);
  }
  // Bringing back a node that was not live here (or was pending delete) is an
  // explicit restoration. New ids from an import are recorded too, and sync
  // clears the intent once no cloud marker is active for them.
  for (const id of live) {
    if ((affected.includes(id) || !existingIds.has(id)) && !nextRestorations.has(id)) {
      nextRestorations.set(id, now);
    }
  }
  const restorationsChanged = nextRestorations.size !== restorations.size
    || [...nextRestorations].some(([id, at]) => restorations.get(id) !== at);
  const includeSettings = payload?.settings && typeof payload.settings === "object";
  const nextSettings = includeSettings ? { ...settings, ...payload.settings } : settings;

  // Write nodes last. Never prune backups to make room for an import.
  const undo = [];
  const stage = (key, value) => {
    const previous = localStorage.getItem(key);
    localStorage.setItem(key, value);
    undo.push([key, previous]);
  };
  try {
    if (affected.length) stage(RESTORE_IDS_KEY, JSON.stringify(affected));
    stage(SEEDED_KEY, "1");
    if (includeSettings) stage(SETTINGS_KEY, JSON.stringify(nextSettings));
    stage(DELETED_KEY, JSON.stringify([...nextDeletes]));
    if (restorationsChanged) {
      stage(RESTORATIONS_KEY, nextRestorations.size ? JSON.stringify(Object.fromEntries(nextRestorations)) : "{}");
    }
    localStorage.setItem(NODES_KEY, JSON.stringify(nextNodes));
  } catch {
    storageState = "error";
    let incomplete = false;
    for (const [key, previous] of undo.reverse()) {
      if (key === RESTORE_IDS_KEY && incomplete) break;
      try {
        if (previous === null) localStorage.removeItem(key);
        else localStorage.setItem(key, previous);
      } catch {
        incomplete = true;
      }
    }
    if (incomplete) throw new Error("Backup import cancelled. Storage rollback incomplete. Free space and reload before retrying.");
    throw new Error("Backup import cancelled. Browser storage is full or blocked.");
  }
  nodes = nextNodes;
  settings = nextSettings;
  tombstones.clear();
  for (const id of nextDeletes) tombstones.add(id);
  restorations.clear();
  for (const [id, at] of nextRestorations) restorations.set(id, at);
  if (restorationsChanged && !restorations.size) persistRestorations();
  storageState = "ok";
  if (affected.length) localStorage.removeItem(RESTORE_IDS_KEY);
  emit();
  return nodes.length;
}

export function clearAll() {
  for (const node of nodes) tombstones.add(node.id);
  nodes = [];
  if (restorations.size) {
    restorations.clear();
    persistRestorations();
  }
  persistTombstones();
  persistNodes();
  try {
    localStorage.setItem(SEEDED_KEY, "1");
  } catch {
    /* ignore */
  }
  emit();
}

export { TYPES };
