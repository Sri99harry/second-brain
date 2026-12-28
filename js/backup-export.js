// Settings export. Runtime authority comes from the open store session.
import * as store from "./store.js";
import {auth, configured, db} from "./firebase.js";
import {generation} from "./storage-coordination.js";
import {exportSettlementEvidence} from "./sync.js";
import {readBackupDestination} from "./backup-preview.js";
import {sameLiveRecord} from "../backup-corrections/backup-plan.mjs";
import {canonicalJSON, sha256} from "../backup-corrections/backup-format.mjs";
import {createApplicationExportAdapter, exportVersion2Backup} from "../backup-corrections/backup-export.mjs";

const sort = a => [...a].sort((x,y) => x.id.localeCompare(y.id));
const same = (a,b) => canonicalJSON(a) === canonicalJSON(b);

export function matchesObservedServer(local, remote) {
  const nodes = sort(local.nodes), markers = sort(local.deletionMarkers);
  return nodes.length === remote.data[0].length
    && nodes.every((n,i) => sameLiveRecord(n,remote.data[0][i]))
    && same(markers,remote.data[1]);
}

// This same serialized payload is used by Settings and can be passed to preview.
export async function exportSettingsBackup(user = auth?.currentUser) {
  const uid = user?.uid;
  const current = () => !!uid && auth?.currentUser?.uid === uid && store.hasLocalOwner(uid);
  if (!current()) throw Error("Export unavailable");
  const lease = store.captureBackupWriterLease(uid);
  const adapter = createApplicationExportAdapter({
    uid,
    store:{hasLocalOwner:() => current(),
      captureLocalOwner:() => { const owns = store.captureLocalOwner(uid); return () => current() && owns(); }},
    coordination:{generation}, writerLease:lease,
    settlement:{
      suspensions:u => exportSettlementEvidence(u).suspensions,
      unresolvedFlights:u => exportSettlementEvidence(u).unresolvedFlights,
      settled:u => exportSettlementEvidence(u).settled
    }
  });
  const captureLocalState = async () => {
    if (!current() || !lease.current()) throw Error("Export authority changed");
    const local = store.captureBackupLocalState(uid);
    if (local.storageError || local.updateRequired) throw Error("Local storage requires attention");
    const {nodes,deletionMarkers,pending} = local;
    const cinema = store.captureCinemaBackupState(uid);
    const revisionHighWater = Math.max(local.revisionHighWater,cinema.revisionHighWater);
    const recovery = {drafts:local.drafts, stagedIds:local.stagedIds, stagedRecords:local.stagedRecords, failures:local.failures,
      quarantined:local.quarantined, updateRequired:local.updateRequired,
      ...exportSettlementEvidence(uid).evidence};
    // Never infer historical completeness from a successful collection read.
    let authoritativeEvidence = null;
    if (configured && db && globalThis.navigator?.onLine !== false) {
      try {
        const remote = await readBackupDestination(uid);
        authoritativeEvidence = {accountScope:uid, authoritativeNodes:remote.coverage[0],
          authoritativeMarkers:remote.coverage[1], unprunedMarkers:false,
          localMatchesRemote:matchesObservedServer(local,remote),
          observedDigest:await sha256(remote.data)};
      } catch (error) {
        // Offline exports remain device-scoped. Permission and data errors fail closed.
        if (!["unavailable","deadline-exceeded"].includes(error?.code)
          && error?.message !== "Authoritative backup preview read timed out") throw Error("Server evidence unavailable");
      }
    }
    if (!current() || !lease.current() || !same(local,store.captureBackupLocalState(uid)) ||
        !same(cinema,store.captureCinemaBackupState(uid)))
      throw Error("Local snapshot changed");
    return {storageGeneration:generation(), localStore:{nodes,deletionMarkers,pending,revisionHighWater,recovery,
        ...(cinema.operations.length || cinema.legacy.length || cinema.unresolved?.length || cinema.formatAssignments ? {cinema} : {})},
      authoritativeEvidence};
  };
  const {backup,provenance} = await exportVersion2Backup({
    ...adapter, backupId:crypto.randomUUID(), supportedTypes:store.TYPES,
    scope:"device", captureLocalState
  });
  if (!current() || !lease.current()) throw Error("Export authority changed");
  const json = canonicalJSON(backup);
  if (new TextEncoder().encode(json).length > 20 * 1024 * 1024) throw Error("Backup exceeds preview limit");
  return {json, manifest:backup.manifest, provenance};
}
