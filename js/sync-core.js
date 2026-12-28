// The merge rules, kept free of Firebase so they can be tested on their own.
// Conflict rule everywhere: the newer `updatedAt` wins, and a tombstone beats a
// live node so a delete is not undone by an old copy on the other device.
// Documents carrying per-field `fm` stamps merge field by field (meta keys
// included) so independent edits to one record are both kept; documents without
// `fm` keep the original doc-level last-writer-wins rule.

const SYSTEM_FIELDS = new Set(["id", "updatedAt", "deleted", "fm", "fr", "rev"]);

function time(value) {
  const ms = new Date(value ?? 0).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function same(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function isNewer(incoming, current) {
  return time(incoming) > time(current);
}

export function hasFieldStamps(node) {
  return Boolean(node && node.fm && typeof node.fm === "object" && !Array.isArray(node.fm)
    && Object.keys(node.fm).length > 0);
}

function stampsOf(node) {
  const stamps = new Map();
  if (!hasFieldStamps(node)) return stamps;
  for (const [path, value] of Object.entries(node.fm)) {
    const ms = time(value);
    if (ms > 0) stamps.set(path, typeof value === "string" ? value : new Date(ms).toISOString());
  }
  return stamps;
}

function hasFieldRevisions(node) {
  return Boolean(node && node.fr && typeof node.fr === "object" && !Array.isArray(node.fr)
    && Object.keys(node.fr).length > 0);
}

function revisionsOf(node) {
  const revisions = new Map();
  if (!hasFieldRevisions(node)) return revisions;
  for (const [path, value] of Object.entries(node.fr)) {
    const rev = Number(value);
    if (Number.isFinite(rev) && rev > 0) revisions.set(path, rev);
  }
  return revisions;
}

// A record without per-field revisions falls back to its whole-record rev,
// which is all a legacy write carries.
function fieldRevision(node, revisions, hasRevisions, path) {
  if (hasRevisions) return revisions.get(path) ?? 0;
  const rev = Number(node?.rev ?? 0);
  return Number.isFinite(rev) && rev > 0 ? rev : 0;
}

// Every mergeable field as a flat path. `meta` is split into `meta.<key>` so
// a rating edit and a status edit on the same node do not collide.
function fieldsOf(node) {
  const fields = new Map();
  if (!node || typeof node !== "object") return fields;
  for (const [key, value] of Object.entries(node)) {
    if (SYSTEM_FIELDS.has(key) || value === undefined) continue;
    if (key === "meta" && value && typeof value === "object" && !Array.isArray(value)) {
      for (const [metaKey, metaValue] of Object.entries(value)) {
        if (metaValue !== undefined) fields.set("meta." + metaKey, clone(metaValue));
      }
    } else {
      fields.set(key, clone(value));
    }
  }
  return fields;
}

function betterStamp(a, b) {
  if (a === undefined) return b;
  if (b === undefined) return a;
  const diff = time(a) - time(b);
  if (diff !== 0) return diff > 0 ? a : b;
  return a >= b ? a : b;
}

function latestStamp(stamps) {
  let latest;
  for (const stamp of Object.values(stamps)) latest = betterStamp(latest, stamp);
  return latest;
}

function materialise(template, fields, stamps, revisions) {
  const out = {};
  if (template?.id !== undefined) out.id = template.id;
  const meta = {};
  let hasMeta = Boolean(template && Object.prototype.hasOwnProperty.call(template, "meta"));
  for (const path of [...fields.keys()].sort()) {
    const value = clone(fields.get(path));
    if (path.startsWith("meta.")) {
      meta[path.slice(5)] = value;
      hasMeta = true;
    } else {
      out[path] = value;
    }
  }
  if (hasMeta) out.meta = meta;
  if (template && template.deleted !== undefined) out.deleted = template.deleted;
  const sortPaths = ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0);
  out.fm = Object.fromEntries([...stamps.entries()].sort(sortPaths));
  if (revisions && revisions.size) {
    const entries = [...revisions.entries()]
      .filter(([, value]) => Number.isFinite(value) && value > 0)
      .sort(sortPaths);
    if (entries.length) out.fr = Object.fromEntries(entries);
  }
  out.updatedAt = latestStamp(out.fm) ?? template?.updatedAt ?? "";
  return out;
}

function newerNode(localNode, remoteNode) {
  if (!localNode) return clone(remoteNode);
  if (!remoteNode) return clone(localNode);
  return clone(time(remoteNode.updatedAt) > time(localNode.updatedAt) ? remoteNode : localNode);
}

// Record which fields an edit changed, carrying every unchanged field's old
// stamp forward. A legacy record with no `fm` is seeded from its own updatedAt,
// so the next write upgrades it without inventing history for fields it kept.
export function stampFields(previous, next, at) {
  if (!next || typeof next !== "object") return clone(next);
  const prevFields = fieldsOf(previous);
  const nextFields = fieldsOf(next);
  const prevStamps = stampsOf(previous);
  const prevLegacyStamp = previous && previous.updatedAt ? String(previous.updatedAt) : undefined;
  const stampAt = at ?? (next.updatedAt ? String(next.updatedAt) : undefined)
    ?? new Date().toISOString();

  if (previous && !hasFieldStamps(previous) && prevLegacyStamp) {
    for (const path of prevFields.keys()) {
      if (!prevStamps.has(path)) prevStamps.set(path, prevLegacyStamp);
    }
  }

  const stamps = new Map();
  const prevRevisions = revisionsOf(previous);
  const prevHasRevisions = hasFieldRevisions(previous);
  const prevRev = Number(previous?.rev ?? 0);
  const nextRevValue = Number(next.rev ?? 0);
  const changeRev = Math.max(prevRev, nextRevValue);
  const trackRevisions = prevHasRevisions || prevRev > 0 || nextRevValue > 0;
  const revisions = new Map();
  const paths = new Set([...prevFields.keys(), ...nextFields.keys(), ...prevStamps.keys()]);
  for (const path of paths) {
    const hadValue = prevFields.has(path);
    const hasValue = nextFields.has(path);
    let changed = false;
    if (hasValue) {
      if (hadValue && same(prevFields.get(path), nextFields.get(path))) {
        stamps.set(path, prevStamps.get(path) ?? stampAt);
      } else {
        stamps.set(path, stampAt);
        changed = true;
      }
    } else if (hadValue) {
      // Cleared field: keep a stamped tombstone so an older copy cannot revive it.
      stamps.set(path, stampAt);
      changed = true;
    } else if (prevStamps.has(path)) {
      stamps.set(path, prevStamps.get(path));
    }
    if (trackRevisions) {
      let fieldRev = changed ? changeRev : prevRevisions.get(path);
      if (fieldRev === undefined && !prevHasRevisions) fieldRev = prevRev;
      if (Number.isFinite(fieldRev) && fieldRev > 0) revisions.set(path, fieldRev);
    }
  }
  const out = materialise(next, nextFields, stamps, revisions);
  // rev is a system field merged explicitly, not a field-stamped value.
  if (prevRev || nextRevValue) out.rev = Math.max(prevRev, nextRevValue);
  return out;
}

// Merge two live copies of a node. With `fm` on both, each field keeps the
// value with the newer per-field stamp; `updatedAt` is the newest stamp.
// Without `fm` on either side, the newer document wins as before.
export function mergeNodes(localNode, remoteNode) {
  if (!localNode) return clone(remoteNode);
  if (!remoteNode) return clone(localNode);
  if (localNode.deleted || remoteNode.deleted) return newerNode(localNode, remoteNode);
  if (!hasFieldStamps(localNode) || !hasFieldStamps(remoteNode)) return newerNode(localNode, remoteNode);

  const localFields = fieldsOf(localNode);
  const remoteFields = fieldsOf(remoteNode);
  const localStamps = stampsOf(localNode);
  const remoteStamps = stampsOf(remoteNode);
  const localRevisions = revisionsOf(localNode);
  const remoteRevisions = revisionsOf(remoteNode);
  const localHasRevisions = hasFieldRevisions(localNode);
  const remoteHasRevisions = hasFieldRevisions(remoteNode);
  const emitRevisions = localHasRevisions || remoteHasRevisions;
  const paths = new Set([
    ...localFields.keys(), ...remoteFields.keys(),
    ...localStamps.keys(), ...remoteStamps.keys(),
  ]);
  const fields = new Map();
  const stamps = new Map();
  const revisions = new Map();

  for (const path of paths) {
    const lHas = localFields.has(path);
    const rHas = remoteFields.has(path);
    const lStamp = localStamps.get(path);
    const rStamp = remoteStamps.get(path);
    const lTime = time(lStamp);
    const rTime = time(rStamp);
    const lRev = fieldRevision(localNode, localRevisions, localHasRevisions, path);
    const rRev = fieldRevision(remoteNode, remoteRevisions, remoteHasRevisions, path);
    const keepRevision = (rev) => {
      if (emitRevisions && Number.isFinite(rev) && rev > 0) revisions.set(path, rev);
    };
    let winner;

    if (lHas && rHas) {
      if (lTime !== rTime) winner = lTime > rTime ? "local" : "remote";
      else if (lRev !== rRev) winner = lRev > rRev ? "local" : "remote";
      else {
        const lValue = JSON.stringify(localFields.get(path));
        const rValue = JSON.stringify(remoteFields.get(path));
        winner = lValue >= rValue ? "local" : "remote";
      }
      // Equal wall-clock stamps are ordered by per-field revision so a retried
      // save never loses to an older record from the same millisecond, while
      // independent edits to other fields keep their own revisions.
      fields.set(path, clone(winner === "local" ? localFields.get(path) : remoteFields.get(path)));
      stamps.set(path, betterStamp(lStamp, rStamp) ?? (winner === "local" ? lStamp : rStamp));
      keepRevision(winner === "local" ? lRev : rRev);
    } else if (lHas || rHas) {
      const valueSide = lHas ? "local" : "remote";
      const absentSide = lHas ? "remote" : "local";
      const valueTime = lHas ? lTime : rTime;
      const absentTime = lHas ? rTime : lTime;
      const valueRev = lHas ? lRev : rRev;
      const absentRev = lHas ? rRev : lRev;
      // Only a stamped absence represents a clear. Preserve the legacy
      // value-wins rule when neither timestamp nor revision breaks the tie.
      const clearStamp = lHas ? rStamp : lStamp;
      const valueKept = !clearStamp || valueTime > absentTime
        || (valueTime === absentTime && valueRev >= absentRev);
      if (valueKept) fields.set(path, clone(lHas ? localFields.get(path) : remoteFields.get(path)));
      const stamp = betterStamp(lStamp, rStamp);
      if (stamp !== undefined) stamps.set(path, stamp);
      const stateSide = valueKept ? valueSide : absentSide;
      keepRevision(stateSide === "local" ? lRev : rRev);
    } else {
      const stamp = betterStamp(lStamp, rStamp);
      if (stamp !== undefined) stamps.set(path, stamp);
      if (lTime !== rTime) keepRevision(lTime > rTime ? lRev : rRev);
      else keepRevision(Math.max(lRev, rRev));
    }
  }
  const merged = materialise(localNode, fields, stamps, revisions);
  const lRev = Number(localNode?.rev ?? 0);
  const rRev = Number(remoteNode?.rev ?? 0);
  if (lRev || rRev) merged.rev = Math.max(lRev, rRev);
  return merged;
}

// First sign-in on a device: what to push up, and what to pull down.
export function planMerge(localNodes, remoteDocs) {
  const remote = new Map((remoteDocs || []).map((doc) => [String(doc.id), doc]));
  const local = new Map((localNodes || []).map((node) => [String(node.id), node]));
  const upserts = [];
  const incoming = [];

  for (const node of local.values()) {
    const remoteNode = remote.get(node.id);
    if (remoteNode && remoteNode.deleted) continue;
    if (!remoteNode) {
      upserts.push(node);
      continue;
    }
    if (!hasFieldStamps(node) || !hasFieldStamps(remoteNode)) {
      if (isNewer(node.updatedAt, remoteNode.updatedAt)) upserts.push(node);
      continue;
    }
    const merged = mergeNodes(node, remoteNode);
    if (!same(merged, mergeNodes(remoteNode, remoteNode))) upserts.push({ ...merged, id: node.id });
  }

  for (const [id, remoteNode] of remote) {
    if (remoteNode.deleted) {
      incoming.push({ id, deleted: true });
      continue;
    }
    const localNode = local.get(id);
    if (!localNode) {
      incoming.push({ ...remoteNode, id });
      continue;
    }
    if (!hasFieldStamps(localNode) || !hasFieldStamps(remoteNode)) {
      if (isNewer(remoteNode.updatedAt, localNode.updatedAt)) incoming.push({ ...remoteNode, id });
      continue;
    }
    const merged = mergeNodes(localNode, remoteNode);
    if (!same(merged, mergeNodes(localNode, localNode))) incoming.push({ ...merged, id });
  }

  return { upserts, incoming };
}

// A deletion revision identifies one specific deletion in the marker's history.
// Index + timestamp keeps two deletions in the same millisecond distinct.
export function activeDeletionRevision(marker) {
  if (!isMarkerActive(marker)) return null;
  const revisions = Array.isArray(marker.revisions) ? marker.revisions : [];
  for (let i = revisions.length - 1; i >= 0; i--) {
    if (revisions[i]?.action === "deleted") return `${i}:${String(revisions[i].at ?? "")}`;
  }
  return marker.deletedAt ? `legacy:${String(marker.deletedAt)}` : null;
}

function markerHistory(marker) {
  if (!marker || typeof marker !== "object") return [];
  if (Array.isArray(marker.revisions)) return marker.revisions;
  const history = [];
  if (marker.deletedAt) history.push({ action: "deleted", at: String(marker.deletedAt) });
  if (marker.state === "superseded" || marker.supersededAt) {
    history.push({ action: "restored", at: String(marker.supersededAt ?? marker.updatedAt ?? marker.deletedAt ?? "") });
  }
  return history;
}

// Canonical JSON: object keys sorted recursively, arrays kept in order, and
// values serialized with JSON semantics so only property insertion order is
// ignored. Different values, fields or revision histories stay distinct.
export function canonicalJSON(value) {
  if (value === null) return "null";
  const type = typeof value;
  if (type === "string" || type === "boolean") return JSON.stringify(value);
  if (type === "number") return Number.isFinite(value) ? JSON.stringify(value) : "null";
  if (type === "bigint") return JSON.stringify(String(value));
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJSON(item) ?? "null").join(",")}]`;
  }
  if (type === "object") {
    const parts = [];
    for (const key of Object.keys(value).sort()) {
      const item = canonicalJSON(value[key]);
      if (item === undefined) continue;
      parts.push(`${JSON.stringify(key)}:${item}`);
    }
    return `{${parts.join(",")}}`;
  }
  return undefined;
}

// Markers are append-only histories, so a longer history is newer. Equal
// lengths are ordered by the last revision's timestamp, then action, then the
// canonical serialization of the marker (key order independent) so equivalent
// markers compare equal and ties resolve identically on every device.
export function compareMarkers(a, b) {
  if (!a) return b ? -1 : 0;
  if (!b) return 1;
  const left = markerHistory(a);
  const right = markerHistory(b);
  if (left.length !== right.length) return left.length > right.length ? 1 : -1;
  const lastLeft = left[left.length - 1] ?? {};
  const lastRight = right[right.length - 1] ?? {};
  const atLeft = String(lastLeft.at ?? "");
  const atRight = String(lastRight.at ?? "");
  if (atLeft !== atRight) return atLeft > atRight ? 1 : -1;
  const actionLeft = String(lastLeft.action ?? "");
  const actionRight = String(lastRight.action ?? "");
  if (actionLeft !== actionRight) return actionLeft > actionRight ? 1 : -1;
  const textLeft = canonicalJSON(a) ?? "null";
  const textRight = canonicalJSON(b) ?? "null";
  return textLeft === textRight ? 0 : textLeft > textRight ? 1 : -1;
}

export function activeDeletionAt(marker) {
  if (!isMarkerActive(marker)) return null;
  const revisions = Array.isArray(marker.revisions) ? marker.revisions : [];
  for (let i = revisions.length - 1; i >= 0; i--) {
    if (revisions[i]?.action === "deleted") {
      return String(revisions[i].at ?? marker.deletedAt ?? "");
    }
  }
  return marker.deletedAt == null ? null : String(marker.deletedAt);
}

export function activeDeletionOpId(marker) {
  if (!isMarkerActive(marker)) return null;
  const revisions = Array.isArray(marker.revisions) ? marker.revisions : [];
  for (let i = revisions.length - 1; i >= 0; i--) {
    if (revisions[i]?.action === "deleted") {
      return typeof revisions[i].opId === "string" && revisions[i].opId ? revisions[i].opId : null;
    }
  }
  return null;
}

// Restoration authorization requires either an exact observed deletion revision
// or a matching committed operation identity. Bare timestamps, cancelled ops,
// unbacked new imports and ambiguous legacy intents never authorize superseding
// an active deletion marker.
export function restorationAuthorized(intent, marker) {
  if (!isMarkerActive(marker)) return true;
  if (!intent || typeof intent !== "object") return false;
  if (intent.cancelled || intent.opState === "cancelled") return false;
  if (intent.legacy || intent.ambiguous || intent.opState === "legacy-ambiguous" || intent.opState === "new-import") {
    return false;
  }
  if (intent.revision) {
    const markerOpId = activeDeletionOpId(marker);
    return activeDeletionRevision(marker) === intent.revision
      && (!intent.opId || !markerOpId || intent.opId === markerOpId);
  }
  if (intent.opId) {
    const markerOpId = activeDeletionOpId(marker);
    return Boolean(markerOpId && markerOpId === intent.opId);
  }
  return false;
}

// Durable deletion markers live outside the node document so an old copy of a
// node cannot undo a deletion simply by being uploaded with a newer clock.
// Markers are never removed: restoration keeps the marker and appends a
// revision, so the deletion and restoration history stays auditable.
export function isMarkerActive(marker) {
  if (!marker || typeof marker !== "object") return false;
  if (marker.state === "superseded" || marker.supersededAt) return false;
  return marker.deletedAt !== undefined && marker.deletedAt !== null;
}

function markerRevisions(previous) {
  if (!previous || typeof previous !== "object") return [];
  if (Array.isArray(previous.revisions)) return clone(previous.revisions);
  if (previous.deletedAt) return [{ action: "deleted", at: String(previous.deletedAt) }];
  return [];
}

export function nextDeletionMarker(id, previous, at, opId = null) {
  const when = String(at ?? new Date().toISOString());
  const revisions = markerRevisions(previous);
  const revision = { action: "deleted", at: when };
  if (typeof opId === "string" && opId) revision.opId = opId;
  revisions.push(revision);
  return {
    id: String(id),
    state: "deleted",
    deletedAt: when,
    supersededAt: null,
    updatedAt: when,
    revisions,
  };
}

// Snapshot of the marker history a deletion intent was created against. A
// later deletion may proceed over a restoration only when this base still
// matches the authoritative history exactly.
export function deletionContext(marker) {
  const history = markerHistory(marker);
  const last = history[history.length - 1] ?? null;
  return {
    state: !marker ? "none" : isMarkerActive(marker) ? "deleted" : "superseded",
    revisions: history.length,
    activeRevision: activeDeletionRevision(marker),
    lastAction: last ? String(last.action ?? "") : "",
    lastAt: last ? String(last.at ?? "") : "",
  };
}

function sameDeletionContext(context, marker) {
  if (!context || typeof context !== "object") return false;
  const current = deletionContext(marker);
  return Number(context.revisions) === current.revisions
    && String(context.state ?? "") === current.state
    && String(context.activeRevision ?? "") === String(current.activeRevision ?? "")
    && String(context.lastAction ?? "") === current.lastAction
    && String(context.lastAt ?? "") === current.lastAt;
}

// Resolve a durable deletion intent against the authoritative marker read
// inside the server transaction. Operation identity in the revision history is
// authoritative; timestamps, the current marker state and in-memory state are
// never enough on their own.
export function deletionOperationDecision(marker, op) {
  const opId = typeof op?.opId === "string" ? op.opId : "";
  const history = markerHistory(marker);
  if (opId && history.some((revision) => revision && typeof revision === "object" && revision.opId === opId)) {
    return {
      action: "settle",
      outcome: isMarkerActive(marker) ? "applied-active" : "applied-superseded",
      reason: "operation-recorded",
      opId,
    };
  }
  if (!marker) return { action: "apply", outcome: "new", reason: "no-marker", opId };
  if (isMarkerActive(marker)) {
    return { action: "settle", outcome: "applied-active", reason: "marker-active", opId };
  }
  // A restored marker without this operation in its history may be an old
  // intent whose acknowledgement was lost. Legacy intents and intents whose
  // history base moved are held ambiguous instead of replayed or discarded.
  if (!op || op.legacy === true || !opId) {
    return { action: "ambiguous", outcome: "ambiguous-legacy", reason: "legacy-superseded", opId };
  }
  if (!sameDeletionContext(op.context, marker)) {
    return { action: "ambiguous", outcome: "ambiguous-history", reason: "history-changed", opId };
  }
  return { action: "apply", outcome: "new-after-restoration", reason: "fresh-intent", opId };
}

export function nextRestorationMarker(id, previous, at) {
  if (!previous || typeof previous !== "object") return null;
  if (!isMarkerActive(previous)) return clone(previous);
  const when = String(at ?? new Date().toISOString());
  const revisions = markerRevisions(previous);
  revisions.push({ action: "restored", at: when });
  return {
    id: String(id),
    state: "superseded",
    deletedAt: previous.deletedAt ?? null,
    supersededAt: when,
    updatedAt: when,
    revisions,
  };
}

export function reconcileDeletions(markers, localNodes, restorations = null) {
  const active = new Map();
  for (const marker of markers || []) {
    const id = String(marker?.id ?? "");
    if (id && isMarkerActive(marker)) active.set(id, marker);
  }
  const restoring = restorations instanceof Map
    ? id => restorations.has(id)
    : restorations && typeof restorations === "object"
      ? id => Object.prototype.hasOwnProperty.call(restorations, id)
      : () => false;
  const removals = [];
  for (const node of localNodes || []) {
    const id = String(node?.id ?? "");
    if (active.has(id) && !restoring(id)) removals.push(id);
  }
  return { active, removals };
}

// Local nodes the cloud has never seen, or whose fields the cloud does not hold
// yet. `remoteState` may be a Map of id -> updatedAt (legacy callers) or a Map
// of id -> remote node, in which case field stamps decide whether anything is
// still pending.
export function planLocalWrites(localNodes, remoteState, { blocked = null, restorations = null } = {}) {
  const restoring = restorations instanceof Map
    ? id => restorations.has(id)
    : restorations && typeof restorations === "object"
      ? id => Object.prototype.hasOwnProperty.call(restorations, id)
      : () => false;
  return (localNodes || []).filter((node) => {
    const isBlocked = Boolean(blocked && blocked.has(node.id));
    if (isBlocked && !restoring(node.id)) return false;
    const seen = remoteState.get(node.id);
    if (seen === undefined) return true;
    if (isBlocked && restoring(node.id)) return true;
    if (typeof seen === "string") return isNewer(node.updatedAt, seen);
    if (!seen || seen.deleted) return true;
    if (!hasFieldStamps(node) || !hasFieldStamps(seen)) {
      return isNewer(node.updatedAt, seen.updatedAt);
    }
    return !same(mergeNodes(node, seen), mergeNodes(seen, seen));
  });
}

export function shouldApplyRemote(remoteNode, localNode) {
  if (!remoteNode) return false;
  if (remoteNode.deleted) return Boolean(localNode);
  if (!localNode) return true;
  if (!hasFieldStamps(remoteNode) || !hasFieldStamps(localNode)) {
    return isNewer(remoteNode.updatedAt, localNode.updatedAt);
  }
  return !same(mergeNodes(localNode, remoteNode), mergeNodes(localNode, localNode));
}
