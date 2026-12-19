// M01 compatibility policy. Server rules independently protect stored data.
export const CLIENT_VERSION = 82;
export const CLIENT_BUILD_ID = "m03-cinema-backup-v82";
export const PROTOCOL_VERSION = 2;
export const SUPPORTED_NODE_SCHEMA_VERSION = 1;
export const RETIRED_MAX_CLIENT_VERSION = 77;

export function parseVersionSegments(input) {
  if (typeof input === "number") {
    return Number.isFinite(input) && input >= 0 ? [input] : null;
  }
  if (typeof input !== "string") return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  const cacheMatch = /(?:^|-)v(\d+(?:\.\d+)*)(?:$|-)/i.exec(trimmed);
  const candidate = cacheMatch ? cacheMatch[1] : trimmed.replace(/^v/i, "");
  if (!/^\d+(?:\.\d+)*$/.test(candidate)) return null;
  return candidate.split(".").map((part) => Number(part));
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

export function evaluateClientCompatibility(clientInfo = {}, serverPolicy = {}) {
  const clientVersion = clientInfo.clientVersion ?? null;
  const clientProtocol = Number(clientInfo.protocolVersion ?? 0) || 0;
  const buildId = typeof clientInfo.buildId === "string" ? clientInfo.buildId.trim() : "";

  const minClientVersion = serverPolicy.minClientVersion ?? (RETIRED_MAX_CLIENT_VERSION + 1);
  const minProtocolVersion = serverPolicy.minProtocolVersion ?? PROTOCOL_VERSION;
  const recommendedVersion = serverPolicy.recommendedVersion ?? minClientVersion;
  const latestBuildId = typeof serverPolicy.latestBuildId === "string" ? serverPolicy.latestBuildId.trim() : "";
  const blockedBuilds = new Set(Array.isArray(serverPolicy.blockedBuilds) ? serverPolicy.blockedBuilds : []);
  const blockedVersions = new Set(
    (Array.isArray(serverPolicy.blockedVersions) ? serverPolicy.blockedVersions : []).map((v) =>
      String(v).trim().toLowerCase(),
    ),
  );

  const normalizedClientTag = clientVersion == null ? "" : String(clientVersion).trim().toLowerCase();
  const parsedClient = parseVersionSegments(clientVersion);

  let status = "compatible";
  let reason = "ok";

  if (!parseVersionSegments(minClientVersion) || !Number.isSafeInteger(minProtocolVersion)
      || minProtocolVersion < 0) {
    status = "update-required";
    reason = "invalid-policy";
  } else if (!parsedClient) {
    status = "update-required";
    reason = "missing-client-version";
  } else if (blockedVersions.has(normalizedClientTag) || blockedVersions.has(`v${parsedClient.join(".")}`)) {
    status = "update-required";
    reason = "explicitly-blocked-version";
  } else if (buildId && blockedBuilds.has(buildId)) {
    status = "update-required";
    reason = "explicitly-blocked-build";
  } else if (compareVersions(parsedClient.join("."), minClientVersion) < 0) {
    status = "update-required";
    reason = "client-version-retired";
  } else if (clientProtocol < minProtocolVersion) {
    status = "update-required";
    reason = "protocol-version-retired";
  } else if (
    (recommendedVersion != null && compareVersions(parsedClient.join("."), recommendedVersion) < 0) ||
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
export function watchCompatibility({ listen, start, pause, report }) {
  let closed = false;
  let running = false, authorized = false;
  function block(reason) {
    authorized = false;
    if (running) pause();
    running = false;
    report(reason);
  }
  const unsubscribe = listen(snapshot => {
    if (closed) return;
    const policy = snapshot.exists() ? snapshot.data() : {};
    const check = evaluateClientCompatibility(currentBuild, policy);
    if (!check.compatible) return block(check.status);
    if (snapshot.metadata?.fromCache !== false || snapshot.metadata?.hasPendingWrites !== false) {
      return block("waiting-for-policy");
    }
    authorized = true;
    report(check.status);
    if (!running) {
      running = true;
      start();
    }
  }, () => { if (!closed) block("policy-unavailable"); });
  const close = () => {
    closed = true; authorized = false;
    unsubscribe();
    if (running) pause();
  };
  close.resume = () => {
    if (closed || !authorized) return false;
    running = true; start(); return true;
  };
  return close;
}
