// M01 compatibility policy. Server rules independently protect stored data.
export const CLIENT_VERSION = 82;
export const CLIENT_BUILD_ID = "cinema-offline-artwork-6dc2be2-v82";
export const CLIENT_CACHE_NAME = "second-brain-cinema-offline-artwork-6dc2be2-v82";
export const PROTOCOL_VERSION = 2;
export const SUPPORTED_NODE_SCHEMA_VERSION = 1;
export const RETIRED_MAX_CLIENT_VERSION = 77;

export function parseVersionSegments(input) {
  if (typeof input === "number") {
    return Number.isSafeInteger(input) && input >= 0 ? [input] : null;
  }
  if (typeof input !== "string") return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  const cacheMatch = /(?:^|-)v(\d+(?:\.\d+)*)(?:$|-)/i.exec(trimmed);
  const candidate = cacheMatch ? cacheMatch[1] : trimmed.replace(/^v/i, "");
  if (!/^\d+(?:\.\d+)*$/.test(candidate)) return null;
  const parts = candidate.split(".").map(Number);
  return parts.every(Number.isSafeInteger) ? parts : null;
}

/**
 * Compare two versions numerically by segment (-1, 0, 1).
 * Unparseable values sort below valid versions so unknown legacy strings never
 * accidentally pass a minimum-version floor.
 */
export function compareVersions(left, right) {
  const a = parseVersionSegments(left);
  const b = parseVersionSegments(right);
  if (!a && !b) return 0;
  if (!a) return -1;
  if (!b) return 1;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (av !== bv) return av > bv ? 1 : -1;
  }
  return 0;
}

const versionValue = v => (typeof v === "number" ||
  (typeof v === "string" && /^v?\d+(?:\.\d+)*$/i.test(v.trim()))) && !!parseVersionSegments(v);
const buildValue = v => typeof v === "string" && !!v.trim();
const record = v => !!v && typeof v === "object" &&
  (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

export function evaluateClientCompatibility(clientInfo = {}, serverPolicy = {}) {
  if (!record(clientInfo)) clientInfo = {};
  const validPolicy = record(serverPolicy) && [
    ["minClientVersion",versionValue], ["recommendedVersion",versionValue],
    ["minProtocolVersion",v => Number.isSafeInteger(v) && v >= 0],
    ["latestBuildId",buildValue],
    ["blockedVersions",v => Array.isArray(v) && v.every(versionValue)],
    ["blockedBuilds",v => Array.isArray(v) && v.every(buildValue)]
  ].every(([key,valid]) => !Object.hasOwn(serverPolicy,key) || valid(serverPolicy[key]));
  if (!validPolicy) serverPolicy = {};
  const clientVersion = clientInfo.clientVersion ?? null;
  const clientProtocol = clientInfo.protocolVersion;
  const buildId = typeof clientInfo.buildId === "string" ? clientInfo.buildId.trim() : "";

  const floor = RETIRED_MAX_CLIENT_VERSION + 1;
  const minClientVersion = compareVersions(serverPolicy.minClientVersion, floor) > 0
    ? serverPolicy.minClientVersion : floor;
  const minProtocolVersion = Math.max(serverPolicy.minProtocolVersion ?? 0, PROTOCOL_VERSION);
  const recommendedVersion = serverPolicy.recommendedVersion ?? minClientVersion;
  const latestBuildId = typeof serverPolicy.latestBuildId === "string" ? serverPolicy.latestBuildId.trim() : "";

  let status = "compatible";
  let reason = "ok";

  if (!validPolicy) {
    status = "update-required";
    reason = "invalid-policy";
  } else if (!versionValue(clientVersion)) {
    status = "update-required";
    reason = "missing-client-version";
  } else if (serverPolicy.blockedVersions?.some(v => compareVersions(v,clientVersion) === 0)) {
    status = "update-required";
    reason = "explicitly-blocked-version";
  } else if (serverPolicy.blockedBuilds?.some(v => !buildId || v.trim() === buildId)) {
    status = "update-required";
    reason = "explicitly-blocked-build";
  } else if (compareVersions(clientVersion, minClientVersion) < 0) {
    status = "update-required";
    reason = "client-version-retired";
  } else if (!Number.isSafeInteger(clientProtocol) || clientProtocol < minProtocolVersion) {
    status = "update-required";
    reason = "protocol-version-retired";
  } else if (
    compareVersions(clientVersion, recommendedVersion) < 0 ||
    (latestBuildId && buildId && latestBuildId !== buildId)
  ) {
    status = "update-recommended";
    reason = latestBuildId && buildId && latestBuildId !== buildId ? "newer-build-available" : "below-recommended-version";
  }

  return {
    status,
    compatible: status !== "update-required",
    uploadAllowed: status !== "update-required",
    readAllowed: status !== "update-required",
    preserveLocalUnsynced: true,
    reason,
    clientVersion,
    clientProtocol,
    buildId,
    minClientVersion,
    minProtocolVersion,
    enforcementTier: "client-guard-only",
  };
}

export const currentBuild = Object.freeze({
  clientVersion: CLIENT_VERSION, buildId: CLIENT_BUILD_ID, protocolVersion: PROTOCOL_VERSION,
});

export function recordIssue(raw, types, {firestore = false} = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "invalid-record";
  // A missing type is permitted for pre-type captures and deletion notices.
  if (raw.type !== undefined && !types.includes(raw.type)) return "unknown-type";
  for (const version of [raw.schemaVersion, raw.meta?.schemaVersion]) {
    if (version !== undefined && (!Number.isSafeInteger(version) || version < 1 ||
        version > SUPPORTED_NODE_SCHEMA_VERSION)) return "unsupported-schema-version";
  }
  // Optional full proposed-write check, shared with preview callers.
  // Normal local compatibility checks continue to accept legacy records.
  if (firestore) {
    const map = v => !!v && typeof v === "object" && !Array.isArray(v);
    const stamp = v => typeof v === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(v) && Number.isFinite(Date.parse(v));
    if (typeof raw.id !== "string" || !raw.id || raw.id.length > 200 || raw.id.includes("/")
        || typeof raw.title !== "string" || raw.title.length > 512
        || typeof raw.type !== "string" || !raw.type || raw.type.length > 64
        || typeof raw.content !== "string" || raw.content.length > 900000
        || !stamp(raw.createdAt) || !stamp(raw.updatedAt)
        || !Array.isArray(raw.tags) || raw.tags.length > 1000
        || !Array.isArray(raw.links) || raw.links.length > 5000 || !map(raw.meta)
        || !Number.isSafeInteger(raw.rev) || raw.rev < 1
        || (raw.deleted !== undefined && raw.deleted !== false)
        || (raw.fm !== undefined && (!map(raw.fm) || Object.keys(raw.fm).length > 1000))
        || (raw.fr !== undefined && (!map(raw.fr) || Object.keys(raw.fr).length > 1000))) return "invalid-firestore-record";
  }
  return null;
}

// The live policy watcher belongs to the authenticated session. A cached
// permissive document cannot authorize firstMerge or resume a retired client.
const grants = new WeakMap();
export function hasSyncPolicy(grant, uid) {
  return !!uid && grants.get(grant)?.(uid) === true;
}

export function watchCompatibility({ uid, current, listen, start, pause, report, onError }) {
  let closed = false;
  let running = false, grant = null, failed = false;
  function active() {
    if (closed || failed) return false;
    try { if (!current || current() === true) return true; }
    catch { /* lost ownership requires a new authenticated watcher */ }
    failed = true;
    grant = null;
    return false;
  }
  function block(reason) {
    grant = null;
    if (running) pause();
    running = false;
    report(reason);
  }
  const unsubscribe = listen(snapshot => {
    if (closed || failed) return;
    let check, cinema = false;
    try {
      if (active() && snapshot.exists() === true) {
        const policy = snapshot.data();
        check = evaluateClientCompatibility(currentBuild, policy ?? null);
        cinema = policy?.cinemaProtocol === 1;
      }
    } catch { /* unreadable policy revokes any previous grant */ }
    if (!check) return block("policy-unavailable");
    if (!check.compatible) return block(check.status);
    if (snapshot.metadata?.fromCache !== false || snapshot.metadata?.hasPendingWrites !== false) {
      return block("waiting-for-policy");
    }
    if (grant && grant.cinema !== cinema) {
      grant = null;
      if (running) pause();
      running = false;
    }
    if (!grant) {
      const issued = Object.freeze({cinema});
      grant = issued;
      grants.set(issued, owner => owner === uid && grant === issued && active());
    }
    report(check.status);
    if (!running && grant && active()) {
      running = true;
      start(grant);
    }
  }, error => {
    if (!closed) {
      failed = true;
      if (!onError?.(error)) block("policy-unavailable");
    }
  });
  const close = () => {
    closed = true; grant = null;
    unsubscribe();
    if (running) pause();
  };
  close.resume = () => {
    if (!grant || !active()) return false;
    running = true; start(grant); return true;
  };
  close.authorized = owner => hasSyncPolicy(grant,owner);
  return close;
}
