# M03.1 and M03.2 | Backup candidate

Isolated preview code for the development branch. The application does not load these files. No production data, SDK, network, installation, browser storage or credentials are required.

## Dependencies and verification

- `backup-format.mjs` uses standard ES modules, TextEncoder and Web Crypto SHA-256. Browser integration requires a secure context with crypto.subtle.
- `backup-plan.mjs` imports the format module and the existing pure hasFieldStamps, isMarkerActive and mergeNodes helpers from `../js/sync-core.js`. No listener, store or Firebase import.
- `backup.test.mjs` uses node:test, node:assert/strict, structuredClone and the project's marker builders and merge helper. All records are synthetic.

Run from the repository root with Node v24.19.0.

```powershell
node --test --test-isolation=none .\backup-corrections\backup.test.mjs
```

Result on 2026-12-18 was **18 passed, 0 failed, 0 skipped**. Coverage includes canonical key order and digest vectors, tampering, recomputed invalid manifests, legacy decoding, empty libraries, deletion history forks, active and superseded markers, ambiguous and pending work, stale backups, account boundaries, independent fields, stamped clears, ties, replay, incomplete inputs and baseline changes. No integration, live service, crash recovery or browser tests were run.

## Candidate contract

```js
import {createBackup, decodeBackup, emptyPending} from "./backup-format.mjs";
import {planRecovery} from "./backup-plan.mjs";

const data = {
  nodes: [], deletionMarkers: [], revisionHighWater: 0,
  pending: {...emptyPending(), pendingUpsertIds: []}
};
const file = await createBackup({
  backupId: "synthetic-1", exportedAt: "2026-12-18T00:00:00.000Z",
  accountScope: "synthetic-owner", markerCoverage: "complete",
  syncState: "settled", data
});
const text = JSON.stringify(file);
const decoded = await decodeBackup(text);
const preview = await planRecovery(text, {
  data, accountScope: "synthetic-owner", authoritative: true, comparableIds: []
});
```

- Supply detached JSON values. createBackup takes an explicit backup ID and timestamp. The v2 envelope contains app, version, backupId, exportedAt, manifest, data and integrity. Nesting nodes under data prevents the current top-level importer from silently treating v2 as v1.
- Canonical JSON sorts object keys recursively by JS string order, preserves arrays and uses JSON primitive encoding. SHA-256 covers UTF-8 bytes of the envelope excluding integrity. It detects corruption. Anyone able to edit the file can recompute it. File claims about owner, history coverage and revision lineage cannot grant privileges.
- Provide full live nodes with rev, fr and fm where available, all known marker documents including superseded histories and operation IDs, and a safe integer high-water mark at least as large as every record and field revision. Use ISO date-time stamps with a timezone. The format checks structure and history consistency. Domain validation of node types, metadata and references remains with the application.
- Pending data includes deletedIds, deletionOps, restorations, restorationRevisions, conflicts and pendingUpsertIds. null means unknown upserts. Use [] only with evidence. Pending operations and conflicts remain available in decoded.data for inspection. No queue is replayed or retired here.
- Default scope is device. Account scope requires an opaque accountScope, complete marker coverage, known upsert IDs and a declared pending or settled state. The candidate cannot establish snapshot completeness itself. Do not export settings or secrets. Legacy settings are excluded and reported in warnings.
- decodeBackup accepts JSON text or parsed objects. It reads v1, unversioned nodes envelopes and raw node arrays without synthesizing identities, timestamps, revisions or history. Invalid IDs and duplicates fail closed. Legacy files have verified=false and require explicit review for changes. Preserve the original file for any unsupported historical variants.
- planRecovery takes the original file, verifies it again and snapshots destination data before awaiting a digest. Pass only a trusted destination adapter's accountScope, authoritative flag and comparableIds. Without complete current node and marker coverage or known pending writes, changes stay under review. Comparable IDs must have independent evidence of shared revision ordering. Same account, a larger counter and a later export date are insufficient. Leave the list empty until V3 supplies such evidence.
- Decisions are sorted by ID. Only add and merge include proposed nodes. keep leaves the destination untouched. review returns a reason and, for field conflicts, paths. Each row also reports history ancestry. A missing row or node never means delete. Incoming history extensions, forks and envelope mismatches require review. An older prefix cannot supersede current history. Active deletions cannot be restored through this planner.
- baselineDigest binds destination data and evidence. sourceDigest is null for legacy inputs. Preserve source array ordering for reproducible hashes. A changed baseline requires a fresh preview. Neither digest provides concurrency control.

## Integration sequence after V3 interfaces settle

1. Confirm the V3 account identity, consistent capture, pending-work and revision lineage contracts. Verify marker transitions and legacy variants against synthetic fixtures. Leave unknown coverage and writes explicitly unknown.
2. Adapt the capture layer to build the data object. Validate the full application schema and impose file size and nesting limits before accepting untrusted input. The candidate processes JSON in memory using JSON.parse, which collapses duplicate object keys. It rejects duplicate record IDs.
3. Route file imports through decodeBackup and planRecovery. Present review items with the original decoded data. Require explicit user resolution before any restoration. Do not feed this preview into the existing replacement importer.
4. Bind an approved plan to a fresh destination generation and authoritative account check. Revalidate before committing. Integrate atomic publication, sync suspension, journaling, read-back verification and retries only through the final storage and V3 interfaces.
5. Add integration tests for interruption, quota, account switches, stale approvals, reindexing, concurrent changes and isolated account recovery before enabling any UI or release.

**Pending M03.3 through M03.7** include live snapshot capture, journal and resumable commit, UI, integrated fault injection and the account recovery procedure. This candidate does not establish a disaster recovery point, authorize restoration, or change any running application behavior.
