// Deterministic H04 Firestore rules scenarios. No npm dependencies: talks to
// the Firestore emulator over its REST API.
//
// Run (only from a development checkout, loopback only):
//   cd security-corrections
//   firebase emulators:exec --config emulator-config.json \
//     --project demo-second-brain-h04 --only firestore \
//     "node rules-scenarios.mjs"
//
// Useful without an emulator:
//   node rules-scenarios.mjs --list
//   node rules-scenarios.mjs --lint
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";

const project = process.env.GCLOUD_PROJECT || process.env.PROJECT_ID || "demo-second-brain-h04";
const host = process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";
const base = `http://${host}/v1/projects/${project}/databases/(default)/documents`;
const docPrefix = `projects/${project}/databases/(default)/documents`;

const T0 = "2026-06-01T12:00:00.000Z";
const T1 = "2026-06-01T12:00:01.000Z";
const T2 = "2026-06-01T12:00:02.000Z";
const OP1 = "op-delete-0001";
const OP2 = "op-delete-0002";

const OWNER = "alice";
const OTHER = "bob";

function encode(v) {
  if (v === null) return { nullValue: null };
  if (typeof v === "string") return { stringValue: v };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") {
    return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  }
  if (Array.isArray(v)) return { arrayValue: { values: v.map(encode) } };
  if (v && typeof v === "object") {
    return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, encode(x)])) } };
  }
  throw new Error(`Unsupported value: ${v}`);
}

function docMap(obj) {
  return { fields: Object.fromEntries(Object.entries(obj).map(([k, x]) => [k, encode(x)])) };
}

function node(id, overrides = {}) {
  return {
    id,
    title: `Title ${id}`,
    type: "thought",
    content: "body",
    createdAt: T0,
    updatedAt: T0,
    tags: [],
    links: [],
    meta: {},
    rev: 1,
    deleted: false,
    ...overrides,
  };
}

function deletedMarker(id, at = T0, opId = OP1) {
  return {
    id,
    state: "deleted",
    deletedAt: at,
    supersededAt: null,
    updatedAt: at,
    revisions: [{ action: "deleted", at, opId }],
  };
}

function supersededMarker(id, at = T0, restoredAt = T1, opId = OP1) {
  return {
    id,
    state: "superseded",
    deletedAt: at,
    supersededAt: restoredAt,
    updatedAt: restoredAt,
    revisions: [
      { action: "deleted", at, opId },
      { action: "restored", at: restoredAt },
    ],
  };
}

function restoredMarker(marker, restoredAt = T1) {
  return {
    ...marker,
    state: "superseded",
    supersededAt: restoredAt,
    updatedAt: restoredAt,
    revisions: [...marker.revisions, { action: "restored", at: restoredAt }],
  };
}

function redisposedMarker(marker, at = T2, opId = OP2) {
  return {
    ...marker,
    state: "deleted",
    deletedAt: at,
    supersededAt: null,
    updatedAt: at,
    revisions: [...marker.revisions, { action: "deleted", at, opId }],
  };
}

function nodePath(uid, id) {
  return `users/${uid}/nodes/${id}`;
}

function markerPath(uid, id) {
  return `users/${uid}/deletions/${id}`;
}

// Synthetic identities for the emulator. Current Firestore emulators require
// a three-part JWT in the Authorization header and reject bare strings like
// "Bearer alice" with 400 "invalid jwt". The emulator accepts unsigned
// (alg "none") tokens whose payload carries the standard Firebase auth claims,
// and it derives request.auth.uid from `sub`/`user_id` — so the rules still
// run against a real authenticated context. Tokens are minted per request
// with a fresh lifetime; no signing key or account login is involved.
function base64url(value) {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

function identityToken(uid) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "none", typ: "JWT" };
  const payload = {
    iss: `https://securetoken.google.com/${project}`,
    aud: project,
    auth_time: now,
    iat: now,
    exp: now + 3600,
    user_id: uid,
    sub: uid,
    firebase: { sign_in_provider: "custom" },
  };
  return `${base64url(header)}.${base64url(payload)}.`;
}

// `owner` keeps the emulator's documented admin bypass used only to seed raw
// fixtures; every identity in the scenarios is an authenticated JWT.
function authorizationFor(identity) {
  if (identity === "owner") return "owner";
  return identityToken(identity);
}

async function request(method, path, { token = null, body = null } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${authorizationFor(token)}`;
  const res = await fetch(`${base}/${path}`, {
    method,
    headers,
    body: body === null ? undefined : JSON.stringify(body),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

async function seed(docPathLocal, data) {
  // Emulator admin bypass: bearer token "owner" skips rules.
  const res = await request("PATCH", docPathLocal, { token: "owner", body: docMap(data) });
  assert.equal(res.status, 200, `seed ${docPathLocal} failed: ${JSON.stringify(res.json)}`);
}

async function readAs(uid, docPathLocal) {
  return request("GET", docPathLocal, { token: uid });
}

function writeUpdate(path, data) {
  return { update: { name: `${docPrefix}/${path}`, ...docMap(data) } };
}

function writeDelete(path) {
  return { delete: `${docPrefix}/${path}` };
}

async function commitAs(token, writes) {
  const res = await fetch(`${base}:commit`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${authorizationFor(token)}` },
    body: JSON.stringify({ writes }),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

async function put(token, path, data) {
  return request("PATCH", path, { token, body: docMap(data) });
}

async function del(token, path) {
  return request("DELETE", path, { token });
}

function allowed(res) {
  assert.equal(res.status, 200, `expected allow, got ${res.status}: ${JSON.stringify(res.json)}`);
}

function denied(res) {
  assert.equal(res.status, 403, `expected deny (403), got ${res.status}: ${JSON.stringify(res.json)}`);
  const status = res.json?.error?.status;
  assert.equal(status, "PERMISSION_DENIED", `expected PERMISSION_DENIED, got ${JSON.stringify(res.json)}`);
}

const scenarios = [
  {
    id: "S01",
    name: "anonymous cannot read owner node",
    async run() {
      await seed("users/alice/nodes/s01", node("s01"));
      denied(await request("GET", "users/alice/nodes/s01"));
    },
  },
  {
    id: "S02",
    name: "other user cannot read owner node",
    async run() {
      await seed("users/alice/nodes/s02", node("s02"));
      denied(await readAs(OTHER, "users/alice/nodes/s02"));
    },
  },
  {
    id: "S03",
    name: "other user cannot write or delete owner node",
    async run() {
      await seed("users/alice/nodes/s03", node("s03"));
      denied(await put(OTHER, "users/alice/nodes/s03", node("s03", { rev: 2 })));
      denied(await del(OTHER, "users/alice/nodes/s03"));
    },
  },
  {
    id: "S04",
    name: "owner can read and update a valid node with non-decreasing rev",
    async run() {
      await seed("users/alice/nodes/s04", node("s04", { rev: 1 }));
      allowed(await readAs(OWNER, "users/alice/nodes/s04"));
      allowed(await put(OWNER, "users/alice/nodes/s04", node("s04", { rev: 2, updatedAt: T1 })));
    },
  },
  {
    id: "S05",
    name: "owner can create a new valid node",
    async run() {
      allowed(await put(OWNER, "users/alice/nodes/s05", node("s05")));
    },
  },
  {
    id: "S06",
    name: "creating node with mismatched id field is denied",
    async run() {
      denied(await put(OWNER, "users/alice/nodes/s06", node("different")));
    },
  },
  {
    id: "S07",
    name: "updating node to change immutable id is denied",
    async run() {
      await seed("users/alice/nodes/s07", node("s07"));
      denied(await put(OWNER, "users/alice/nodes/s07", node("other-id", { rev: 2 })));
    },
  },
  {
    id: "S08",
    name: "revision regression is denied",
    async run() {
      await seed("users/alice/nodes/s08", node("s08", { rev: 5 }));
      denied(await put(OWNER, "users/alice/nodes/s08", node("s08", { rev: 4 })));
    },
  },
  {
    id: "S09",
    name: "legacy write without rev is denied",
    async run() {
      const n = node("s09");
      delete n.rev;
      denied(await put(OWNER, "users/alice/nodes/s09", n));
    },
  },
  {
    id: "S10",
    name: "tombstone node document (deleted: true) is denied",
    async run() {
      denied(await put(OWNER, "users/alice/nodes/s10", node("s10", { deleted: true })));
    },
  },
  {
    id: "S11",
    name: "changing createdAt on update is denied",
    async run() {
      await seed("users/alice/nodes/s11", node("s11"));
      denied(await put(OWNER, "users/alice/nodes/s11", node("s11", { rev: 2, createdAt: T1 })));
    },
  },
  {
    id: "S12",
    name: "other user cannot read owner deletion marker",
    async run() {
      await seed("users/alice/deletions/s12", deletedMarker("s12"));
      denied(await readAs(OTHER, "users/alice/deletions/s12"));
    },
  },
  {
    id: "S13",
    name: "deleting a node without creating a marker is denied and node remains",
    async run() {
      await seed("users/alice/nodes/s13", node("s13"));
      denied(await del(OWNER, "users/alice/nodes/s13"));
      const after = await readAs(OWNER, "users/alice/nodes/s13");
      assert.equal(after.status, 200, "node must remain after denied delete");
    },
  },
  {
    id: "S14",
    name: "atomic node delete + marker create is allowed",
    async run() {
      await seed("users/alice/nodes/s14", node("s14"));
      const res = await commitAs(OWNER, [
        writeDelete(nodePath(OWNER, "s14")),
        writeUpdate(markerPath(OWNER, "s14"), deletedMarker("s14", T1, OP1)),
      ]);
      allowed(res);
    },
  },
  {
    id: "S15",
    name: "marker create without deleting node is denied",
    async run() {
      await seed("users/alice/nodes/s15", node("s15"));
      denied(await put(OWNER, "users/alice/deletions/s15", deletedMarker("s15")));
    },
  },
  {
    id: "S16",
    name: "marker create with mismatched id is denied",
    async run() {
      await seed("users/alice/nodes/s16", node("s16"));
      const res = await commitAs(OWNER, [
        writeDelete(nodePath(OWNER, "s16")),
        writeUpdate(markerPath(OWNER, "s16"), deletedMarker("wrong-id", T1, OP1)),
      ]);
      denied(res);
    },
  },
  {
    id: "S17",
    name: "marker create for a node that never existed is denied",
    async run() {
      denied(await put(OWNER, "users/alice/deletions/s17", deletedMarker("s17")));
    },
  },
  {
    id: "S18",
    name: "marker create without opId is denied",
    async run() {
      await seed("users/alice/nodes/s18", node("s18"));
      const m = deletedMarker("s18", T1, OP1);
      m.revisions[0] = { action: "deleted", at: T1 };
      const res = await commitAs(OWNER, [
        writeDelete(nodePath(OWNER, "s18")),
        writeUpdate(markerPath(OWNER, "s18"), m),
      ]);
      denied(res);
    },
  },
  {
    id: "S19",
    name: "marker create claiming superseded state is denied",
    async run() {
      await seed("users/alice/nodes/s19", node("s19"));
      const res = await commitAs(OWNER, [
        writeDelete(nodePath(OWNER, "s19")),
        writeUpdate(markerPath(OWNER, "s19"), supersededMarker("s19")),
      ]);
      denied(res);
    },
  },
  {
    id: "S20",
    name: "deleting a marker is denied (append-only)",
    async run() {
      await seed("users/alice/deletions/s20", deletedMarker("s20"));
      denied(await del(OWNER, "users/alice/deletions/s20"));
    },
  },
  {
    id: "S21",
    name: "rewriting an earlier revision is denied",
    async run() {
      const seedMarker = supersededMarker("s21");
      await seed("users/alice/deletions/s21", seedMarker);
      await seed("users/alice/nodes/s21", node("s21", { rev: 1 }));
      const forged = redisposedMarker(seedMarker, T2, OP2);
      forged.revisions[0] = { action: "deleted", at: T0, opId: "op-rewritten-9" };
      denied(await commitAs(OWNER, [
        writeDelete(nodePath(OWNER, "s21")),
        writeUpdate(markerPath(OWNER, "s21"), forged),
      ]));
    },
  },
  {
    id: "S22",
    name: "appending two revisions in one write is denied",
    async run() {
      await seed("users/alice/nodes/s22", node("s22"));
      const m = deletedMarker("s22", T1, OP1);
      m.revisions.push({ action: "restored", at: T2 });
      denied(await commitAs(OWNER, [
        writeDelete(nodePath(OWNER, "s22")),
        writeUpdate(markerPath(OWNER, "s22"), m),
      ]));
    },
  },
  {
    id: "S23",
    name: "dropping marker history is denied",
    async run() {
      const marker = supersededMarker("s23");
      await seed("users/alice/deletions/s23", marker);
      const shortened = {
        ...marker,
        revisions: [
          { action: "deleted", at: T0, opId: OP1 },
          { action: "deleted", at: T2, opId: OP2 },
        ],
      };
      await seed("users/alice/nodes/s23", node("s23"));
      denied(await commitAs(OWNER, [
        writeDelete(nodePath(OWNER, "s23")),
        writeUpdate(markerPath(OWNER, "s23"), shortened),
      ]));
    },
  },
  {
    id: "S24",
    name: "overwriting a node while its marker is active is denied",
    async run() {
      await seed("users/alice/nodes/s24", node("s24"));
      await seed("users/alice/deletions/s24", deletedMarker("s24"));
      denied(await put(OWNER, "users/alice/nodes/s24", node("s24", { rev: 2 })));
    },
  },
  {
    id: "S25",
    name: "restoring marker without recreating node is denied",
    async run() {
      const marker = deletedMarker("s25");
      await seed("users/alice/deletions/s25", marker);
      denied(await put(OWNER, "users/alice/deletions/s25", restoredMarker(marker, T1)));
    },
  },
  {
    id: "S26",
    name: "atomic marker restore + node recreation is allowed",
    async run() {
      const marker = deletedMarker("s26");
      await seed("users/alice/deletions/s26", marker);
      const res = await commitAs(OWNER, [
        writeUpdate(markerPath(OWNER, "s26"), restoredMarker(marker, T1)),
        writeUpdate(nodePath(OWNER, "s26"), node("s26", { rev: 2, updatedAt: T1 })),
      ]);
      allowed(res);
    },
  },
  {
    id: "S27",
    name: "restore writing a tombstone node is denied atomically",
    async run() {
      const marker = deletedMarker("s27");
      await seed("users/alice/deletions/s27", marker);
      const res = await commitAs(OWNER, [
        writeUpdate(markerPath(OWNER, "s27"), restoredMarker(marker, T1)),
        writeUpdate(nodePath(OWNER, "s27"), node("s27", { rev: 2, updatedAt: T1, deleted: true })),
      ]);
      denied(res);
      const still = await readAs(OWNER, "users/alice/deletions/s27");
      assert.equal(still.status, 200);
      assert.equal(still.json.fields.state.stringValue, "deleted", "marker must roll back when node write is denied");
    },
  },
  {
    id: "S28",
    name: "invalid transition appended (deleted while superseded) is denied",
    async run() {
      const marker = supersededMarker("s28");
      await seed("users/alice/deletions/s28", marker);
      await seed("users/alice/nodes/s28", node("s28"));
      const bad = {
        ...marker,
        revisions: [...marker.revisions, { action: "deleted", at: T2, opId: OP2 }],
        state: "superseded",
        updatedAt: T2,
      };
      denied(await put(OWNER, "users/alice/deletions/s28", bad));
    },
  },
  {
    id: "S29",
    name: "changing marker id on update is denied",
    async run() {
      const marker = deletedMarker("s29");
      await seed("users/alice/deletions/s29", marker);
      denied(await put(OWNER, "users/alice/deletions/s29", restoredMarker({ ...marker, id: "other" }, T1)));
    },
  },
  {
    id: "S30",
    name: "changing deletedAt on restoration is denied",
    async run() {
      const marker = deletedMarker("s30");
      await seed("users/alice/deletions/s30", marker);
      const restored = restoredMarker(marker, T1);
      restored.deletedAt = T1;
      denied(await put(OWNER, "users/alice/deletions/s30", restored));
    },
  },
  {
    id: "S31",
    name: "restore followed by legitimate second deletion is allowed",
    async run() {
      const marker = supersededMarker("s31");
      await seed("users/alice/deletions/s31", marker);
      await seed("users/alice/nodes/s31", node("s31", { rev: 2 }));
      const res = await commitAs(OWNER, [
        writeDelete(nodePath(OWNER, "s31")),
        writeUpdate(markerPath(OWNER, "s31"), redisposedMarker(marker, T2, OP2)),
      ]);
      allowed(res);
    },
  },
  {
    id: "S32",
    name: "reusing the previous deletion opId is denied",
    async run() {
      const marker = supersededMarker("s32", T0, T1, OP1);
      await seed("users/alice/deletions/s32", marker);
      await seed("users/alice/nodes/s32", node("s32"));
      const reused = redisposedMarker(marker, T2, OP1);
      denied(await commitAs(OWNER, [
        writeDelete(nodePath(OWNER, "s32")),
        writeUpdate(markerPath(OWNER, "s32"), reused),
      ]));
    },
  },
  {
    id: "S33",
    name: "malformed revision timestamp is denied",
    async run() {
      await seed("users/alice/nodes/s33", node("s33"));
      const m = deletedMarker("s33", T1, OP1);
      m.revisions[0].at = "yesterday";
      denied(await commitAs(OWNER, [
        writeDelete(nodePath(OWNER, "s33")),
        writeUpdate(markerPath(OWNER, "s33"), m),
      ]));
    },
  },
  {
    id: "S34",
    name: "marker updatedAt not matching appended revision is denied",
    async run() {
      await seed("users/alice/nodes/s34", node("s34"));
      const m = deletedMarker("s34", T1, OP1);
      m.updatedAt = T2;
      denied(await commitAs(OWNER, [
        writeDelete(nodePath(OWNER, "s34")),
        writeUpdate(markerPath(OWNER, "s34"), m),
      ]));
    },
  },
  {
    id: "S35",
    name: "legacy marker without revisions can be restored atomically",
    async run() {
      const legacy = { id: "s35", state: "deleted", deletedAt: T0, supersededAt: null, updatedAt: T0 };
      await seed("users/alice/deletions/s35", legacy);
      const restored = {
        id: "s35",
        state: "superseded",
        deletedAt: T0,
        supersededAt: T1,
        updatedAt: T1,
        revisions: [
          { action: "deleted", at: T0 },
          { action: "restored", at: T1 },
        ],
      };
      const res = await commitAs(OWNER, [
        writeUpdate(markerPath(OWNER, "s35"), restored),
        writeUpdate(nodePath(OWNER, "s35"), node("s35", { rev: 1, updatedAt: T1 })),
      ]);
      allowed(res);
    },
  },
  {
    id: "S36",
    name: "legacy marker history without opId is preserved on new deletion",
    async run() {
      const legacy = { id: "s36", state: "superseded", deletedAt: T0, supersededAt: T1, updatedAt: T1 };
      await seed("users/alice/deletions/s36", legacy);
      await seed("users/alice/nodes/s36", node("s36"));
      const redisposed = {
        id: "s36",
        state: "deleted",
        deletedAt: T2,
        supersededAt: null,
        updatedAt: T2,
        revisions: [
          { action: "deleted", at: T0 },
          { action: "deleted", at: T2, opId: OP2 },
        ],
      };
      const res = await commitAs(OWNER, [
        writeDelete(nodePath(OWNER, "s36")),
        writeUpdate(markerPath(OWNER, "s36"), redisposed),
      ]);
      allowed(res);
    },
  },
  {
    id: "S37",
    name: "other user cannot write into own path by impersonating owner id",
    async run() {
      await seed("users/alice/nodes/s37", node("s37"));
      denied(await readAs("mallory", "users/alice/nodes/s37"));
      allowed(await put("mallory", "users/mallory/nodes/s37", node("s37")));
    },
  },
  {
    id: "S38",
    name: "unknown top-level collection is denied",
    async run() {
      denied(await put(OWNER, "public/s38", { id: "s38" }));
    },
  },
];

function lintRulesText(path, required) {
  const text = readFileSync(path, "utf8");
  const noComments = text.replace(/\/\/.*$/gm, "");
  let braces = 0;
  let parens = 0;
  let brackets = 0;
  for (const ch of noComments) {
    if (ch === "{") braces++;
    if (ch === "}") braces--;
    if (ch === "(") parens++;
    if (ch === ")") parens--;
    if (ch === "[") brackets++;
    if (ch === "]") brackets--;
    if (braces < 0 || parens < 0 || brackets < 0) throw new Error(`${path}: unbalanced delimiter`);
  }
  if (braces || parens || brackets) {
    throw new Error(`${path}: unbalanced delimiter braces=${braces} parens=${parens} brackets=${brackets}`);
  }
  for (const item of required) {
    if (!text.includes(item)) throw new Error(`${path}: missing ${item}`);
  }
  console.log(`LINT OK ${path} (structural only; Firestore compiler not available)`);
}

const args = process.argv.slice(2);
if (args.includes("--list")) {
  for (const s of scenarios) console.log(`${s.id}\t${s.name}`);
  console.log(`TOTAL ${scenarios.length}`);
  process.exit(0);
}
if (args.includes("--lint")) {
  const here = dirname(fileURLToPath(import.meta.url));
  lintRulesText(join(here, "firestore.rules"), [
    "rules_version = '2';",
    "function isOwner",
    "match /users/{uid}/nodes/{id}",
    "match /users/{uid}/deletions/{id}",
    "allow delete: if false;",
  ]);
  lintRulesText(join(here, "firestore.cinema-future.rules"), [
    "rules_version = '2';",
    "function validCinemaRecord",
    "match /users/{uid}/cinemaRecords/{id}",
    "match /users/{uid}/cinemaDeletions/{id}",
  ]);
  process.exit(0);
}

let passed = 0;
const failures = [];
for (const s of scenarios) {
  try {
    await s.run();
    passed++;
    console.log(`PASS ${s.id} ${s.name}`);
  } catch (err) {
    failures.push({ id: s.id, error: err });
    console.log(`FAIL ${s.id} ${s.name}: ${err.message}`);
  }
}
console.log(`RESULT ${passed}/${scenarios.length} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
