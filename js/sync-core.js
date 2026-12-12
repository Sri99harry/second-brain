// The merge rules, kept free of Firebase so they can be tested on their own.
// Conflict rule everywhere: the newer `updatedAt` wins, and a tombstone beats a
// live node so a delete is not undone by an old copy on the other device.

function time(value) {
  const ms = new Date(value ?? 0).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

export function isNewer(incoming, current) {
  return time(incoming) > time(current);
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
    if (!remoteNode || isNewer(node.updatedAt, remoteNode.updatedAt)) upserts.push(node);
  }

  for (const [id, remoteNode] of remote) {
    if (remoteNode.deleted) {
      incoming.push({ id, deleted: true });
      continue;
    }
    const localNode = local.get(id);
    if (!localNode || isNewer(remoteNode.updatedAt, localNode.updatedAt)) {
      incoming.push({ ...remoteNode, id });
    }
  }

  return { upserts, incoming };
}

// Local nodes the cloud has never seen, or that are newer than what it holds.
export function planLocalWrites(localNodes, remoteUpdatedAt) {
  return (localNodes || []).filter((node) => {
    const seen = remoteUpdatedAt.get(node.id);
    if (seen === undefined) return true;
    return isNewer(node.updatedAt, seen);
  });
}

export function shouldApplyRemote(remoteNode, localNode) {
  if (!remoteNode) return false;
  if (remoteNode.deleted) return Boolean(localNode);
  if (!localNode) return true;
  return isNewer(remoteNode.updatedAt, localNode.updatedAt);
}
