import {sameLiveRecord} from "../backup-corrections/backup-plan.mjs";
import {auth, configured, db, getDocsFromServer, nodesCollection, deletionsCollection} from "./firebase.js";
import {captureBackupLocalState, captureLocalOwner, hasLocalOwner, backupOwnershipEvidence, TYPES} from "./store.js";
import {generation} from "./storage-coordination.js";
import {requestSynchronizationSuspension, retrySynchronizationSettlement, inspectPreviewSettlement,
  previewSettlementReady, requestCompatibleSyncResume, syncConnectionPause, isFirestoreQuotaError,
  pauseSyncConnection} from "./sync.js";
import {canonicalJSON} from "../backup-corrections/backup-format.mjs";
import {captureTrustedDestination} from "../backup-corrections/destination-capture.mjs";
import {createRestorePreview, approveRestorePreview, previewDisplay, safePreviewReasons, safePreviewError} from "../backup-corrections/restore-preview.mjs";
export {safePreviewError};

const sort = items => [...items].sort((a,b) => a.id.localeCompare(b.id));
const equal = (a,b) => canonicalJSON(a) === canonicalJSON(b);
const heldPreviews = new Map();
const previewArtifacts = new WeakMap();
export function hasPendingPreviewRelease(user = auth?.currentUser) {
  return !!user?.uid && heldPreviews.get(user.uid)?.active === false;
}
export async function releasePreviewSuspension(user = auth?.currentUser) {
  const uid = user?.uid, held = heldPreviews.get(uid);
  if (!held || held.active || auth?.currentUser?.uid !== uid || !hasLocalOwner(uid))
    throw Error("Verified preview release authority required");
  const result = await retrySynchronizationSettlement(user, held.authority);
  if (result.released) {
    heldPreviews.delete(uid);
    if (result.settled && result.remaining.length === 0) requestCompatibleSyncResume(user);
  }
  return result.released;
}
function bounded(promise) {
  let timer;
  return Promise.race([promise, new Promise((_,reject) => {
    timer = setTimeout(() => reject(Error("Authoritative backup preview read timed out")), 15000);
  })]).finally(() => clearTimeout(timer));
}
export async function readBackupDestination(uid) {
  if (syncConnectionPause(uid)) throw Error("Sync connection paused");
  const snapshots = await bounded(Promise.all([
    getDocsFromServer(nodesCollection(uid)), getDocsFromServer(deletionsCollection(uid))
  ])).catch(error => {
    if (isFirestoreQuotaError(error)) pauseSyncConnection(uid, "quota-paused");
    throw error;
  });
  if (snapshots.some(s => s.metadata?.fromCache !== false || s.metadata?.hasPendingWrites !== false))
    throw Error("Server coverage is not authoritative");
  const data = snapshots.map(s => sort(s.docs.map(doc => {
    const value = doc.data();
    if (value.id !== doc.id) throw Error("Remote record identity mismatch");
    return value;
  })));
  return {data, coverage:snapshots.map(s => !s.metadata.fromCache && !s.metadata.hasPendingWrites)};
}
// Each preview/recheck owns its own suspension. No publication is exposed.
async function capture(user, action) {
  const uid = user?.uid;
  const owns = captureLocalOwner(uid);
  const check = () => {
    if (!uid || auth?.currentUser?.uid !== uid || !owns() || !hasLocalOwner(uid))
      throw Error("Verified account and writer access required");
  };
  if (!configured || !db) throw Error("Server connection required");
  check();
  if (heldPreviews.has(uid)) throw Error("Release the previous preview suspension first");
  if (!previewSettlementReady(user)) throw Error("Other suspensions or unresolved synchronization prevent preview");
  const epoch = generation(), grant = backupOwnershipEvidence(uid);
  const authority = requestSynchronizationSuspension(user);
  heldPreviews.set(uid, {authority, active:true});
  try {
    const inspect = () => {
      check();
      if (generation() !== epoch || backupOwnershipEvidence(uid) !== grant)
        throw Error("Storage authority changed");
      const state = inspectPreviewSettlement(user, authority);
      if (!state.settled) throw Error("Other suspensions or unresolved synchronization prevent preview");
      return state;
    };
    inspect();
    const before = captureBackupLocalState(uid);
    const first = await readBackupDestination(uid);
    inspect();
    const second = await readBackupDestination(uid);
    const settlement = inspect();
    const after = captureBackupLocalState(uid);
    if (!equal(before, after) || !equal(first, second))
      throw Error("Destination changed during capture; retry preview");
    const localNodes = sort(after.nodes);
    const sameNodes = localNodes.length === second.data[0].length
      && localNodes.every((node,i) => sameLiveRecord(node,second.data[0][i]));
    if (!sameNodes || !equal(sort(after.deletionMarkers), second.data[1]))
      throw Error("Local and server state differ; synchronize before preview");
    const destination = await captureTrustedDestination({
      captureId:crypto.randomUUID(), capturedAt:new Date().toISOString(), accountScope:uid,
      ownership:{hasLocalOwner: id => owns() && hasLocalOwner(id), grantRaw:grant},
      coordination:{generation, writerCurrent:() => owns() && generation() === epoch},
      settlement, localStore:after,
      remoteCloud:{accountScope:uid, nodes:second.data[0], deletionMarkers:second.data[1],
        authoritativeNodes:second.coverage[0], authoritativeMarkers:second.coverage[1],
        markerCoverage:second.coverage.every(Boolean) ? "complete" : "partial",
        revisionHighWater:after.revisionHighWater},
      supportedTypes:TYPES
    });
    const result = await action({destination, settlement, epoch, grant, owns});
    const finalRead = await readBackupDestination(uid);
    inspect();
    if (!equal(second, finalRead)) throw Error("Remote state changed during capture");
    if (!equal(after, captureBackupLocalState(uid))) throw Error("Local state changed during capture");
    return result;
  } finally {
    // Release only this operation's suspension. An unprovable release stays blocked.
    heldPreviews.get(uid).active = false;
    if (!await releasePreviewSuspension(user)) throw Error("Preview suspension remains unresolved");
  }
}
export async function previewBackup(file, user = auth?.currentUser) {
  try {
    const input = typeof file === "string" ? file : await file.text();
    const artifact = await capture(user, ({destination}) => createRestorePreview(input, destination, {supportedTypes:TYPES}));
    const display = previewDisplay(artifact);
    previewArtifacts.set(display, artifact);
    return display;
  } catch (error) { throw Error(safePreviewError(error)); }
}
// Rechecks only; the returned artifact can never publish.
export async function recheckBackupPreview(display, user = auth?.currentUser) {
  const preview = previewArtifacts.get(display);
  if (!preview) throw Error("Backup preview could not be completed safely.");
  try { return await capture(user, async live => {
    const result = await approveRestorePreview(preview, {
    accountScope:user.uid, ownsAccount:id => live.owns() && hasLocalOwner(id),
    ownershipGrantRaw:live.grant, storageGeneration:live.epoch,
    writerLeaseCurrent:live.owns(), settled:live.settlement.settled,
    suspensions:live.settlement.suspensions, previewSuspensionId:live.settlement.previewSuspensionId,
    unresolvedFlights:live.settlement.unresolvedFlights, syncState:live.destination.syncState,
    destinationCapture:live.destination, sourceDigest:preview.sourceDigest
    });
    // The Web SDK exposes two separate collection snapshots here. Repeated
    // reads detect observed changes but cannot prove a single atomic read time.
    // Keep trusted approval closed until the host provides that evidence.
    if (result.approved) return {approved:false, stale:false, reasons:["atomic-destination-coverage-unavailable"],
      publicationAllowedHere:false};
    return {...result, reasons:safePreviewReasons(result.reasons ?? [])};
  }); } catch (error) { throw Error(safePreviewError(error)); }
}
