// Shared history verification with isolated SQLite retention for local tests.
// The caller pins the independent key. There is no coverage issuer here.
import {canonicalJSON,sha256} from "../backup-corrections/backup-format.mjs";
import {deepFreeze} from "../backup-corrections/destination-capture.mjs";
import {nextDeletionMarker,nextRestorationMarker} from "../js/sync-core.js";

function requireHistory(ok) {
  if (!ok) throw Error("Historical deletion coverage unproven");
}
const equal = (a,b) => canonicalJSON(a) === canonicalJSON(b);
const stamp = x => typeof x === "string" &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(x) &&
  Number.isFinite(Date.parse(x)) && new Date(x).toISOString().slice(0,19) === x.slice(0,19);
const validId = id => typeof id === "string" && id.isWellFormed() && id.trim() === id &&
  id.length && [...id].length <= 200 && !id.includes("/") && !/^(__[\s\S]*__|\.|\.\.)$/.test(id);

// Compare the supplied image to a legal transition. Never materialize a
// missing event or substitute the calculated image for the original.
function transition(previous, marker, operations) {
  const {id,state,deletedAt,supersededAt,updatedAt,revisions} = marker;
  const deleted = state === "deleted";
  requireHistory(validId(id) && stamp(deletedAt) && (deleted || state === "superseded") &&
    (deleted ? !previous || previous.state === "superseded" : previous?.state === "deleted"));
  if (!Object.hasOwn(marker,"revisions")) {
    requireHistory(!previous?.revisions && Object.keys(marker).every(k =>
      ["id","state","deletedAt","supersededAt","updatedAt"].includes(k)) &&
      (deleted ? supersededAt == null : stamp(supersededAt) && deletedAt === previous.deletedAt) &&
      (updatedAt === undefined || updatedAt === (deleted ? deletedAt : supersededAt)));
    return;
  }
  requireHistory(Array.isArray(revisions) && revisions.length >= 1 && revisions.length <= 17 &&
    stamp(updatedAt));
  const tail = revisions.at(-1);
  if (deleted) {
    const op = tail.opId;
    requireHistory(typeof op === "string" && op.trim() && [...op].length >= 8 &&
      [...op].length <= 128 && !operations.has(op));
    operations.add(op);
    requireHistory(equal(marker,nextDeletionMarker(id,previous,updatedAt,op)));
  } else {
    requireHistory(equal(marker,nextRestorationMarker(id,previous,updatedAt)));
  }
}

function compareView(markers, expected) {
  requireHistory(Array.isArray(markers) && markers.length === expected.size);
  const seen = new Set();
  for (const marker of markers) {
    requireHistory(expected.has(marker.id) && !seen.has(marker.id) &&
      equal(marker,expected.get(marker.id)));
    seen.add(marker.id);
  }
}

// Sequence zero pins the account incarnation, even for an attested empty log.
// A repeated read can only confirm the entire prefix and append new images.
export function initializeHistorySchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS recovery_history (
    owner TEXT NOT NULL, seq INTEGER NOT NULL, image TEXT NOT NULL,
    PRIMARY KEY(owner,seq));
    CREATE TRIGGER IF NOT EXISTS history_append BEFORE INSERT ON recovery_history
      WHEN NEW.seq != (SELECT COALESCE(MAX(seq)+1,0) FROM recovery_history WHERE owner=NEW.owner)
      BEGIN SELECT RAISE(ABORT,'immutable history'); END;
    CREATE TRIGGER IF NOT EXISTS history_no_update BEFORE UPDATE ON recovery_history
      BEGIN SELECT RAISE(ABORT,'immutable history'); END;
    CREATE TRIGGER IF NOT EXISTS history_no_delete BEFORE DELETE ON recovery_history
      BEGIN SELECT RAISE(ABORT,'immutable history'); END;`);
}

function retain(db, uid, origin, events) {
  const rows = [origin,...events].map(canonicalJSON);
  initializeHistorySchema(db);
  db.exec("BEGIN IMMEDIATE");
  try {
    const prior = db.prepare("SELECT seq,image FROM recovery_history WHERE owner=? ORDER BY seq").all(uid);
    requireHistory(prior.every(({seq,image},i)=>seq === i && image === rows[i]));
    const append = db.prepare("INSERT INTO recovery_history VALUES(?,?,?)");
    for (let i=prior.length;i<rows.length;i++) append.run(uid,i,rows[i]);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

// Ordinary transactions validate the protected local ledger and marker view
// without issuing or inferring any historical coverage attestation.
export function verifyMarkerLedger(events,current) {
  const latest = new Map(), operations = new Set();
  for (const marker of events) {
    transition(latest.get(marker.id),marker,operations);
    latest.set(marker.id,marker);
  }
  compareView(current,latest);
  return latest;
}

export async function historyStatement({challenge,uid,origin,grant,attempt,events,exportCount,attemptCount}) {
  return {domain:"second-brain/deletion-history/v1",coverage:"inception-through-read",
    challenge,uid,origin,grantDigest:await sha256(grant),attemptDigest:attempt ? await sha256(attempt) : null,
    count:events.length,eventsDigest:await sha256(events),exportCount,attemptCount};
}

// The independent authority attests an exhaustive, ordered, account-inception
// log through this challenged read, including the export and attempt cuts.
// The reader must also return the actual complete current marker collection.
export async function assessMigration({db,historyKey,challenge,evidence}) {
  const snapshot=JSON.parse(canonicalJSON(evidence));
  const result=await verifySnapshot(historyKey,challenge,snapshot);
  retain(db,result.uid,result.origin,snapshot.history.events);
  return result;
}

// Firestore reads the retained prefix and marker view in its own transaction.
export async function verifyMigrationHistory({historyKey,challenge,evidence}) {
  return verifySnapshot(historyKey,challenge,JSON.parse(canonicalJSON(evidence)));
}
async function verifySnapshot(historyKey,challenge,{uid,grant,snapshot,attempt,history}) {
  requireHistory(history && historyKey?.type === "public" &&
    historyKey.algorithm.name === "ECDSA" && historyKey.algorithm.namedCurve === "P-256" &&
    typeof challenge === "string" && challenge.length > 0 && validId(uid) && grant.uid === uid &&
    Array.isArray(grant.candidateIds) && grant.candidateIds.length > 0 &&
    grant.candidateIds.every(validId) && new Set(grant.candidateIds).size === grant.candidateIds.length &&
    snapshot.uid === uid && snapshot.atomic === true && snapshot.durableMarkerCoverage === "complete" &&
    snapshot.fromCache === false && snapshot.hasPendingWrites === false &&
    history.atomic === true && history.fromCache === false &&
    history.hasPendingWrites === false && history.complete === true);
  const {events,current,origin,exportCount,attemptCount,signature} = history;
  requireHistory(validId(origin) && Array.isArray(events) && typeof signature === "string" &&
    /^[0-9a-f]{128}$/.test(signature) && Number.isSafeInteger(exportCount) &&
    exportCount >= 0 && exportCount <= events.length &&
    (attempt ? Number.isSafeInteger(attemptCount) && exportCount <= attemptCount &&
      attemptCount <= events.length : attemptCount === null));
  const proof = await historyStatement({challenge,uid,origin,grant,attempt,events,exportCount,attemptCount});
  requireHistory(await crypto.subtle.verify({name:"ECDSA",hash:"SHA-256"},historyKey,
    Buffer.from(signature,"hex"),new TextEncoder().encode(canonicalJSON(proof))));

  const latest = new Map(), operations = new Set();
  for (let i=0;i<=events.length;i++) {
    if (i === exportCount) compareView(snapshot.data.deletionMarkers,latest);
    if (i === attemptCount) {
      const marker = latest.get(attempt.id) ?? null;
      requireHistory(equal(attempt.before.marker,marker) && equal(attempt.after.marker,marker));
    }
    if (i === events.length) break;
    const marker = events[i];
    transition(latest.get(marker.id),marker,operations);
    latest.set(marker.id,marker);
  }
  compareView(current,latest);
  const excludedIds = [...latest.keys()].sort();
  return deepFreeze({uid,origin,count:events.length,eventsDigest:proof.eventsDigest,excludedIds,
    eligible:grant.candidateIds.every(id=>!latest.has(id))});
}
