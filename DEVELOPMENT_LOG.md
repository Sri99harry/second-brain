# Second Brain development log

## 2026-12-16 · Stage 2A local Firebase integration tests

**Starting point** — `development` at Stage 1 commit `90bd7ab58445befd9bd94e4af100df5374c2ba8a`. Production remains on v74. This checkpoint adds only the [emulator harness](tests/emulator/README.md) and this log. The application still exhibits F01–F03. Stage 2B has not started.

### Setup and isolation

From the repository root on Windows x64 with Node 24, npm and Chrome, run setup once per machine, then run both suites.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tests\emulator\setup.ps1
node --test tests/*.test.mjs
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tests\emulator\run.ps1
```

The validated setup uses Firebase CLI 15.40.0, Firestore emulator 1.22.0, Temurin 21 and Web SDK 13.4.0. Tools, run logs and disposable Chrome profiles stay under `%LOCALAPPDATA%\second-brain-stage2a` outside the checkout. The CLI warns that a future major release will require Java 25. Recheck compatibility before upgrading.

The launcher runs only Auth and Firestore against `demo-second-brain-stage2a`. It uses loopback ports 9099 and 8080 and restrictive [local rules](tests/emulator/local.rules). Never deploy these rules. The runner substitutes a local adapter for `/js/firebase.js` and serves the actual store and sync modules without loading the production configuration. Clients A and B share one synthetic identity but have independent localStorage and IndexedDB. Compare both clients with the emulator REST read. The observer uses an emulator-only administrative shortcut, while permission checks run through the unprivileged browser SDK.

### Accepted results and known reproducible failures

- Stage 1 Node suite — **25 passed, 0 failed**.
- Focused emulator suite — **19 checks, 15 passed, 4 failed**. Exit code 1 after this summary is expected for this checkpoint. A setup error, timeout, missing summary or different failure requires investigation. Keep the four expectations strict.
- Passing checks included six denied read/write attempts grouped into one check, basic convergence, offline edits and deletion, reconnect, reload, quota failure recovery, restores before/during/after deletion, later legitimate deletions, pending status during overlap and a returning client with its cache intact.

| Finding | Failing assertion in `tests/emulator/suite.mjs` | Reproduction and observed result |
| --- | --- | --- |
| F01 | `independent concurrent fields retained` | Begin with Watching and rating 4. Disconnect B and change its rating to 10. Set A to Done online. Reconnect B. Both clients and Firestore converged to Done and **4**, losing B's rating. Whole-record writes and timestamp conflict resolution can discard unrelated edits. |
| F02 | `stale device respects deletion (cold)` | Stop B's sync and disconnect it. Delete on A and confirm server absence and an empty deletion queue. Clear only B's Firestore cache, retain application storage, reload and reconnect. Both clients and Firestore regained the deleted record. A missing remote timestamp makes an old record eligible for upload. |
| F03 | `no stale upload ahead of listener` | Repeat with B's cache intact. Hold its initial listener callbacks for 950 ms after starting sync, longer than the 400 ms flush delay. The deleted document reappeared on the server before callback delivery. |
| F03 | `stale device respects deletion (delayed)` | Release those callbacks and wait three seconds. The same deleted document remained present on A, B and the server. This is the second assertion on the same race. |

### Linux validation (2026-12-15)

Added `tests/emulator/setup.sh` and `tests/emulator/run.sh`, plus platform-independent Chromium discovery in `suite.mjs`; the Windows PowerShell scripts are unchanged. Same pinned Firebase CLI 15.40.0, Firestore emulator 1.22.0, Temurin 21 and Web SDK 13.4.0.

```bash
bash tests/emulator/setup.sh
node --test tests/*.test.mjs
bash tests/emulator/run.sh
```

Validated on Linux x64 with Node 24.23.0 and Chrome for Testing 156.0.8078.4 from the Playwright cache. Stage 1 Node suite: **25 passed, 0 failed**. Focused emulator suite: **19 checks, 15 passed, 4 failed** — **40 passing assertions in total** (25 Node tests plus 15 emulator checks) and the same four failures listed above. Exit code 1 is expected. No application source changed; the four failures are untouched pending review.

### Limits and next decision

The test disables SDK networking, injects a storage fault and delays real callbacks at the adapter boundary. It does not validate real Google OAuth, cloud event ordering, production rules, physical devices, full browser-offline startup or the entire 30-scenario matrix. Live Firebase verification remains pending. No cloud project or personal data is needed to repeat these checks.

For a separately approved design review, evaluate durable deletion history and explicit restoration together with an initial reconciliation barrier. Waiting for the first snapshot alone cannot identify a previously deleted record after cache loss. Evaluate field-level tracking or a three-way merge for concurrent edits. Include legacy-client compatibility and intentional restoration in acceptance tests before changing production code.

## 2026-12-16 · Cinema Stage 1 local checkpoint

**Baseline** — `main` at v74, `482b2b3c8341b32b97ad6a7d10e968ca9ba5cc7d`. The working tree was clean before Stage 1. The checkpoint subject is `Fix Cinema editing and backup synchronization reliability`. The service worker cache remains `second-brain-v74`. No release, deployment, data migration or Stage 2 work is included.

### Handoff for ML Code, Antigravity and other contributors

Start with `git status --short --branch`, `git log -1 --oneline` and `git diff 482b2b3 HEAD --stat`. Read `.mlai/CONVENTIONS.md` and `.mlai/DECISIONS.md` for repository conventions. The app uses browser ES modules and hash routes. Follow `js/app.js` into `js/views/cinema.js` for navigation and `js/cinema-lib.js` for search and category logic. Movies and series are shared nodes with subtype information in `meta.types`.

The store is shared across Cinema, Literature, PARA and Playlists. `save()` replaces the metadata object supplied by the caller. Read the latest node before patching its metadata. `js/sync-core.js` plans whole-record merges using timestamps. `js/sync.js` sends changes and receives snapshots. A local tombstone is an ID queued for deletion, not a permanent cloud deletion record.

### Fixes and invariants

| Issue | Change and purpose |
| --- | --- |
| E01 | `js/views/media-detail.js` reads the current node on each change, changes only status or the rating pair and closes if the record disappeared. This prevents a second edit from undoing the first or recreating a deleted title. `js/views/cinema-panel.js` also reads current metadata before inline edits and manual TMDB updates. |
| E02 | `js/catalog.js` defaults new titles to **Yet to Watch**. Legacy **Not started** values remain valid in the same shelf. `js/views/cinema-panel.js` preserves custom options. `js/views/node.js` supplies the original record so an unchanged form can preserve a more recent status. |
| DB02 | `js/store.js` reconciles restored IDs with pending deletions for both merge and replacement. Replacement still queues omitted live records. Merge retains unrelated records. `js/sync.js` rechecks queued IDs before sending each delete. |
| V01 | Only one flush runs at a time. A pending snapshot, active operation or outstanding local change keeps the status from reporting success. Work arriving during a flush is checked again afterward. |
| V02 | A session-scoped set tracks expected removal events across delete acknowledgement. The matching removal is consumed once. A confirmed rewrite or confirmed live snapshot ends protection so a subsequent remote deletion takes effect. |
| V03 | Import prepares and reindexes a separate library, stages auxiliary writes, then writes nodes last. Failure throws and attempts rollback before notifying subscribers. A temporary `sb:v1:restore-ids` list lets boot reconcile affected deletion IDs against the persisted library after interruption. It contains only IDs. |

### Regression results

Run from the repository root with Node 24.19.0. No package installation is needed. The tests use in-memory storage and replace the Firebase module before loading sync.

```sh
node --test tests/*.test.mjs
```

**25 passed, 0 failed, 0 skipped** at checkpoint validation. The first eight are in `tests/cinema-stage1.test.mjs`. The other 17 are in `tests/stage1-corrections.test.mjs`.

| Test | Passing behavior |
| --- | --- |
| 1 | Sequential detail edits preserve both fields, intervening changes and deletions. |
| 2 | Reader and editor preserve imported, custom and legacy statuses. |
| 3 | An unchanged form preserves the latest status. An explicit selection wins. |
| 4 | New and legacy defaults share the Yet to Watch shelf. |
| 5 | Replacement reconciles pending deletions in memory and storage. |
| 6 | Merge reconciles pending deletions in memory and storage. |
| 7 | Queue write failure aborts replacement before publication. |
| 8 | Restore during a flush cancels remaining deletes, survives the removal event and allows re-upload. |
| 9 | Overlapping flushes and snapshot events report pending work correctly. |
| 10 | An outstanding upload and newer edit prevent early success. |
| 11 | Restore during deletion survives delayed removal and accepts a later legitimate delete. |
| 12 | Restore after acknowledgement survives delayed removal and accepts a later legitimate delete. |
| 13 | Independent remote recreation ends protection even without a removal event. |
| 14–18 | Merge rolls back and permits retry after failure writing each of five keys, in order — restore IDs, nodes, deleted IDs, settings and seeded flag. |
| 19–23 | Replacement passes the same five separate write-failure and retry tests. |
| 24 | Reload repairs interrupted rollback without deleting a retained project. |
| 25 | Reload after node commit retains restored titles and intended deletions. |

**Browser validation during Stage 1.** Use disposable browser profiles and isolated localhost origins. The HTML fixtures overwrite application storage keys. Never run them against a personal library. The browser checks are separate from the 25 Node tests.

- `cinema-probe.html` and `tmp-sheet-probe.html` covered navigation, search, sorting, status and rating edits, Escape and storage failure followed by retry. At 390 and 1280 pixels, sequential edits and imported statuses survived. Projector checks were intermittent as detailed below.
- `books-probe.html` covered both portal states and all eight destinations. `para-probe.html` covered projects, editor, contents, literature notes, search and triage. `playlists-probe.html` displayed six sample playlists.
- `settings-probe.html` imported a synthetic Notion ZIP with five additions and three updates, leaving 14 nodes and preserving the sample movie's TMDB ID. Results matched v74.

### Remaining risks and pending verification

**Live Firebase verification is pending.** No production account, personal backup, security rule or live Firebase data was used. The mock controls event ordering and cannot prove real multi-device behavior. With separate authorization, use two isolated clients and disposable data in a test Firebase project. Exercise offline deletion, restore before and after acknowledgement, reconnect, a subsequent legitimate remote deletion and concurrent edits. Compare both clients and server records after reload. Check that sync stays pending until writes settle.

- Removal tracking ends on session stop or confirmed rewrite. Duplicate or arbitrarily reordered events across sessions remain unverified. Physical deletes still permit stale offline copies to reappear. Timestamp-based whole-record merges can discard unrelated concurrent edits.
- localStorage has no multi-key transaction. Recovery repairs affected deletion IDs, not arbitrary settings changes after a crash. If rollback reports incomplete storage, free space and reload before retrying. Ordinary saves outside import can still appear successful after a storage failure.
- Headless projector drag and beam reach varied across runs, including v74 failures. The narrow expanded check failed once and passed on repeat. No visual or projector code changed.

### Recommended Stage 2 order, pending approval

1. Verify the sync scenarios above. Prioritize stale-device resurrection, whole-record conflicts and ordinary save failure reporting before adding features.
2. Repair All Titles dropdowns, directory search reset, collection routing and counts, and Unicode category links. Add fixtures for each route.
3. Test intentional clearing of metadata, conflicting numeric and label ratings, TMDB miniseries metadata, Notion sitcom classification and duplicate additions. Defer watch-progress and review expansion until those data paths are stable.

Keep credentials, personal exports and temporary browser artifacts out of commits. Release, cache-version changes and Stage 2 require separate approval.

### Stage 2B Phase 1 — field-level conflict merge (uncommitted, pending review)

`js/sync-core.js` now exports `hasFieldStamps`, `stampFields`, `mergeNodes`, `planMerge` and field-aware `shouldApplyRemote`/`planLocalWrites`. Nodes carrying per-field `fm` timestamps merge each top-level field and each `meta.<key>` independently; `updatedAt` is the newest stamp, cleared fields keep a tombstone, and equal stamps resolve deterministically. Nodes without `fm` keep doc-level last-writer-wins. `js/sync.js` and `js/store.js` are not wired to write or apply `fm` yet.

Regression coverage is appended to `tests/stage1-corrections.test.mjs` (seven F01 tests). Verify with `node --test tests/*.test.mjs` — 32 passed, 0 failed on 2026-12-15.

Pre-commit edge-case review (2026-12-15, five more F01 tests, 37 passed / 0 failed; emulator baseline unchanged at 15 passed / 4 known failures):
- Nested metadata: `meta.<key>` merges independently; array and object values inside `meta` are replaced whole, never element-merged, and equal stamps agree even when the two devices built the object with different key order.
- Clearing vs missing: a cleared field carries a stamped tombstone; a device that never had the field (no value, no stamp) cannot override it. A later add beats an older tombstone; an add stamped before the tombstone does not.
- Equal timestamps: per-field ties break on the serialized value, symmetric in argument order, so both devices converge (pinned with object values too).
- Clock skew (known limitation): stamps come from client clocks, so a fast clock wins until skew exceeds the real gap; the guarantee is convergence, not true ordering. Server-side timestamps remain a future option.
- Legacy compatibility: editing a legacy record seeds stamps from its own `updatedAt`; mixing stamped and legacy nodes falls back to doc-level last-writer-wins.
- Deletion stays doc-level: `deleted` is never field-merged — a newer tombstone beats a live node, a newer live edit restores, and a tombstone from the cloud is not applied when no local copy exists.

### Stage 2B Phase 2 — durable markers, barrier, field tracking

Implemented and accepted on `development` above `59861e8`; no production Firebase, rules, UI or service worker changes. Commit subject: `Fix synchronization data integrity with field merges and durable deletion markers`.

- `js/store.js` writes and merges field stamps (`fm`) through `stampFields`/`mergeNodes`/`shouldApplyRemote`; legacy records without `fm` keep doc-level fallback. Durable restoration intent lives in `sb:v1:restorations` (staged with import rollback and recovered with `restore-ids`). `applyDeletionMarkers()` removes stale local nodes while preserving intentional restorations; saving under an active marker is refused.
- `js/sync.js` waits for authoritative node and deletion-marker snapshots (`metadata.fromCache !== true`) before opening uploads. The 10-second barrier timeout only reports `error` and never opens the barrier. Node writes run in transactions that read the marker and either refuse ordinary writes or atomically write node plus superseded marker for intentional restorations. Deletes atomically delete the node and create/update an active marker with appended revision history. First sign-in reads authoritative state with `getDocsFromServer` and reconciles markers before uploading. Uploads remain blocked offline while local edits and delete queues persist and retry on reconnect.
- `js/sync-core.js` adds marker helpers (`isMarkerActive`, `nextDeletionMarker`, `nextRestorationMarker`, `reconcileDeletions`) and field-aware planning with active-marker blocking plus restoration exemptions; canonical comparisons avoid key-order false differences.
- `js/firebase.js` exposes `getDoc`, `getDocsFromServer`, `runTransaction`, `deletionsCollection` and `deletionDocument`.
- `tests/emulator/local.rules` (emulator only) adds owner-only deletion-marker access, marker shape checks, deny marker delete, and server-side marker checks on node create/update/delete.
- `tests/emulator/adapter.mjs` and `client.mjs` adapt transaction gating/offline behavior and add marker/rule probes; existing assertions are preserved. Node test doubles in `tests/stage1-corrections.test.mjs` and `tests/cinema-stage1.test.mjs` were extended for the new module exports without changing assertions.

Decisions fixed by this phase: deletion markers are retained indefinitely with no sweep; restoration appends a `restored` revision and sets `state: "superseded"`/`supersededAt`; ordinary edits never clear active markers; the temporary `restore-ids` key is backed by durable local restoration intent.

Verification (2026-12-15, final accepted working tree): `node --test tests/*.test.mjs` — 44 passed, 0 failed, 0 skipped (37 existing + 7 focused in `tests/stage2-phase2.test.mjs`). `bash tests/emulator/run.sh` — 26 checks, 26 passed, 0 failed (19 existing including the four previously failing assertions + 7 focused marker/rule/timeout checks). Edge-case review confirmed coverage for nested `meta` edits, intentional field clearing vs absent fields, array replacement, deterministic identical-timestamp ties, clock-skew bounds, `fm` and legacy no-`fm` compatibility, and deletion/restoration semantics. Existing assertions were not removed, weakened, skipped or modified; test-double changes only add stubs/exports required by the new Firebase API surface.

Restoration semantics: only explicit import records durable restoration intent; ordinary edits and saves under an active marker are refused and never implicitly restore a record. An intentional restoration writes the node and supersedes the marker in one transaction (`state: "superseded"`, `supersededAt` set), appends a `restored` revision and preserves all prior `deleted` revisions. Re-deleting a restored record appends another `deleted` revision to the same marker. Deletion markers have no expiry sweep and clients cannot delete them.

#### Older-client rollout and rollback (not yet executed; needs separate approval)

1. Back up/export data and review the production rules diff; keep marker retention additive (read/create/update, deny delete).
2. Deploy additive rules for `users/{uid}/deletions/{id}` while leaving node rules permissive for old clients. This lets new clients write markers and transactions; old v74 clients continue to read/write live nodes.
3. Deploy the new client and invalidate old service-worker/app caches so open sessions update before relying on marker protection. During the mixed window old clients can write without `fm` (new clients fall back to doc-level LWW) and can delete/create nodes without markers; avoid promoting destructive work until old sessions are upgraded.
4. After confirmed client rollout, enable enforcing node rules (marker-consistent writes/deletes) in a separate approved change. Do not deploy local emulator rules verbatim blindly; adapt them to the production owner check while preserving the marker conditions.
5. Rollback: reverting client code alone is insufficient because cloud records now carry `fm` and durable marker documents may be active or superseded, and old code ignores both. Recommended rollback is a forward fix with the new client. If code must revert to v74, first revert the enforcing node-write rules to the additive owner-only policy (keep the deletion-marker collection and never delete marker documents), deploy v74, and accept/document that old clients can resurrect active-marker IDs until upgraded; markers and their revision history remain intact for the next new-client deploy. Restore lost records through explicit import, which will mark markers superseded rather than deleting history.

#### Remaining risks and operational notes

- Mixed-version window: v74 clients ignore `fm` and deletion markers. Until all sessions update, old clients can overwrite newer fields at doc level and create/delete nodes without markers; new clients fall back to doc-level ordering for legacy records. Finish the client rollout before relying on marker protection or enabling enforcing production rules.
- Production rules are not part of this phase; `tests/emulator/local.rules` is a restrictive local test policy only. Enforcing rules must be adapted to the production owner check in a separately approved change after client rollout.
- Device clock skew: field stamps use client time, so a fast clock can win an otherwise concurrent merge; deterministic tie-breaking prevents nondeterminism, not skew. Clients without server time correction may need explicit conflict review after large clock drift.
- Upload barrier: while authoritative snapshots are unavailable (especially offline on first sign-in), edits remain local and uploads stay paused; the 10-second timeout switches status to `error` without opening the barrier. Reconnect and an authoritative snapshot are required to resume.
- Marker retention is indefinite by design: the `deletions` collection grows without a sweep. Operational impact is expected to be small, but backups, exports and rule changes must retain marker documents and revision history.
- Rollback after cloud metadata changes requires the forward-fix or additive-rule sequence above; reverting client code alone leaves markers and `fm` uninterpreted by old clients.

### Stage 2B corrective pass C01, C02, H01–H03

Built on `b9b64b71bd7cd119a2af6376ae3e29020c313731` on `development`; no production Firebase, production rules, UI, service worker or architecture changes. Regression tests failed before each correction and pass with it.

- **C01 transactional field merge — `js/sync.js`.** `safeWriteNode` reads the deletion marker and live node inside the client transaction and merges the local node against the latest server document with `mergeNodes` before writing, so concurrent edits to different fields survive. Committed merged results are reconciled into `remoteState` and the local store via `applyRemote`; edits made while a transaction was pending are re-merged rather than overwritten.
- **C02 direction-aware recovery — `js/store.js`.** The recovery journal is versioned `{ version: 2, restored, removed }`. Interrupted replacement imports record removed ids separately, and interrupted intentional restorations record restored ids. `recoverRestore()` restores intent only for recorded `restored` ids; a leftover local record from an interrupted removal never manufactures restoration intent. Legacy array journals reconcile membership only.
- **H01 delayed removal — `js/store.js`.** Stale removal notifications no longer strip a node that has a legitimate pending restoration intent or a recorded conflict.
- **H02 revision-bound restoration — `js/sync-core.js`, `js/store.js`, `js/sync.js`.** Active marker deletion revision is derived from revision history (`index:timestamp`, legacy fallback `legacy:<deletedAt>`). `restorationAuthorized()` accepts an intent bound to the current active marker revision, or an unbound intent only when the marker's deletion is not newer. Older restoration intent cannot supersede a subsequent legitimate deletion; the local node is preserved and marked as a conflict (`sb:v1:restoration-conflicts`) for explicit reconciliation through intentional import, which binds authorization to the current revision and supersedes the marker atomically.
- **H03 listener consistency — `js/store.js`, `js/sync.js`.** Active markers confirmed by the authoritative deletion listener are tracked so incoming live node snapshots are ignored while a marker is active regardless of node/marker callback order; when markers are superseded or resolved, held live documents are re-applied. Local marker applications pass `authoritative: false`. The distinction matters: listener-confirmed markers (and the first-sign-in marker snapshot) populate the in-memory `authoritativeActive` set and override live node notifications, while markers produced by a local delete or restoration transaction are recorded in `deletionMarkers` for write blocking and planning but never enter `authoritativeActive`. Locally transacted markers must not suppress a newer live node snapshot, because an independent remote recreation can legitimately end deletion protection without a delete echo; treating local markers as authoritative would break the V02 protection tests. Restart limitation: `authoritativeActive` is not persisted, so after a reload or restart the startup guarantee depends on the authoritative marker snapshot arriving (the upload barrier stays closed until it does); a live node delivered before that snapshot can appear locally until the marker snapshot removes it, after which held live documents are re-checked and replayed.

Tests added:
- `tests/stage2-corrective.test.mjs` (7 Node tests): C01 transactional merge, C01 pending-transaction local edits reconciled, C02 interrupted replacement removal, C02 direction-aware journal, H01 stale removal preserves restoration, H02 older intent vs later deletion revision with explicit reconciliation, H03 marker/node callback order consistency.
- Emulator (`tests/emulator/`): transaction pause/release hooks and 3 new checks — C01 transactional merge against real Firestore, H02 older restoration intent conflict, H02 explicit restoration supersedes current deletion revision. Existing assertions preserved; adapter state only adds `txWaiting`, `restoring`, `conflict`.

Verification (2026-12-16): `node --test tests/*.test.mjs` — 51 passed, 0 failed, 0 skipped (44 existing + 7 new). `bash tests/emulator/run.sh` — 29 checks, 29 passed, 0 failed (26 existing + 3 new). Existing assertions were not removed, weakened, skipped or modified.

#### Unresolved limitations and mandatory pre-deployment work

The following are explicit remaining pre-deployment requirements; they were out of scope for this pass and must be completed before rollout:

- **H04:** Enforce deletion-history preservation, valid marker transitions and atomic node/marker consistency through security rules.
- **M01:** Validate mixed-version compatibility and retire older v74 clients safely.
- **M02:** Validate reconnect readiness, listener failures, retry behavior and accurate synchronization status.
- **M03:** Establish marker-preserving disaster recovery and backup procedures.
- Device clock skew still decides field-stamp ties; merged convergence is guaranteed, true ordering is not.
- Legacy records without `fm` merge at document level last-writer-wins.
- Conflicted records require explicit intentional import to reconcile; there is no interactive conflict UI in this pass.
- Mixed-version window and rollback caveats from Phase 2 still apply; enforcing production rules must wait for rollout of this client and for completion of H04 and M01–M03.

### Stage 2B corrective pass: revision-aware acknowledgements and recovery journal (2026-12-16)

Built on `4f883e081966882f1ca36560fee8b7e7ca26871c` on `development`; no production access, UI, service worker, production rules or deployment changes.

- **Centralized marker reconciliation — `js/sync-core.js`, `js/store.js`, `js/sync.js`.** `compareMarkers()` orders append-only marker histories by revision count, last revision timestamp, action and deterministic serialized tie-break; legacy markers normalize to their implied history. `applyDeletionMarkers()` is now the single merge point for authoritative listeners, `firstMerge`, write acknowledgements and delete acknowledgements. Incoming markers older than the known marker are rejected (`stale`), equal revisions keep provenance, authoritative snapshots mark their absent authoritative entries while `preserveLocal` retains unconfirmed local acknowledgements, and transaction acknowledgements are applied through `reconcileAckMarker()` so a stale response can neither replace a newer authoritative revision nor clear `authoritativeActive`. `startSync()` resets reconciled markers at session start.
- **Acknowledged intents — `js/sync.js`.** Write and delete acknowledgements record the restoration intent captured before `safeWriteNode`; success clears the intent only if the current intent still equals the acknowledged one, and a stale write acknowledgement skips applying its committed node. Blocked conflicts are only recorded against the intent that was actually attempted.
- **Explicit import only — `js/store.js`.** Merge import grants fresh restoration authorization only for IDs present in the incoming `clean` array that were restored, new or conflicted. Retained conflicted or restoring records not present in the import keep their existing conflict state, intent and bound revision.
- **Recovery journal v3 — `js/store.js`.** The journal records restored/removed IDs, a digest of the target node payload, and prior restoration intent, bound revision and conflict entry for every ID whose metadata changes. On load, the digest determines whether the node write committed: when it did not, prior metadata is restored (live IDs only) and tombstone/restoration state reconciles from the persisted library; when it did, the new metadata stands. Journal removal requires tombstone, restoration, revision and conflict persistence to succeed, so a failed recovery write leaves the journal for an idempotent retry. Legacy array and v2 journals keep their existing membership reconciliation.

Tests added in `tests/stage2-corrective.test.mjs` (8 tests, including 8 boundary subtests — 16 additional counted checks):
- H03: stale write acknowledgement cannot override a newer authoritative deletion revision, cannot clear a newer restoration intent, a stale delete acknowledgement cannot override a newer restoration revision, and session start resets reconciled markers from a previous session.
- H02: unrelated merge import preserves an older conflict and grants no restoration, intent or bound revision.
- C02: interrupted replacement preserves prior restoration intent, bound revision and conflict state; interruption at each of the 8 persistence boundaries (0–7 successful writes plus crash before journal removal) converges on load; repeated recovery after a failed recovery write is idempotent.

Verification (2026-12-16, final working tree): `node --test tests/*.test.mjs` — 67 passed, 0 failed, 0 skipped (51 existing + 8 new tests, 16 additional counted checks including subtests). `bash tests/emulator/run.sh` — 29 checks, 29 passed, 0 failed. Existing assertions were not removed, weakened, skipped or modified.

Remaining limitations: recovery restores metadata for IDs touched by the interrupted import, not unrelated settings or seeded-flag changes; the journal digest compares the exact serialized node payload, so any external normalization before recovery simply leaves the import uncommitted and rolls metadata back. H04 and M01–M03 remain open as listed above.

### Repository-level QA configuration (2026-12-16)

Built on `09e1f25e72c987c0bfc4f88f6947c7660fa3e1bb` on `development`; uncommitted pending review. No application source, existing tests, production Firebase data, rules or deployment settings were changed.

- **`.mlai/checks.json`** added with `qa: true` and the eight project rules: `r1` command (`node --test tests/*.test.mjs`, `compare: true`), `r2` protect (`**/firebase-config.js`), and `r3`–`r8` (`check` rules for regression coverage, permanent regression tests, accurate verification reports, production safety, task scope and the development log).
- **Validation:** JSON parses with 8 rules (ids `r1`–`r8`; kinds `command`, `protect`, `check`; rule keys `id, kind, name, command, compare, paths, text`). The protected glob resolves to `js/firebase-config.js`. The file is not git-ignored.
- **Verification run:** `node --test tests/*.test.mjs` — 67 tests, 67 passed, 0 failed, 0 skipped.
- **Recognition and precedence — limitation:** whether ML Studio loads `.mlai/checks.json` and whether repository-level rules replace or are merged with application-level QA rules cannot be verified from inside the repository, because the application's configuration loader is not part of the project. The rules are written to be identical to the QA checks already applied to this chat, so they duplicate rather than contradict the application-level rules while overlap is unconfirmed.
- **Retries and independent reviewer:** `.mlai/checks.json` has no fields for automatic retries or the independent reviewer; per the product documentation those are application-level settings (Work until done / review), not repository rules.
- **Open items:** confirm loader recognition and merge behaviour in the ML Studio app; commit `.mlai/checks.json` and this log entry in a single change after review.

### Stage 2B corrective pass: semantic marker equivalence and sync session isolation (2026-12-16)

Built on `529ef5f934c6156a238ace52b1bf6e8fcaa8ac67` on `development`; committed as a development checkpoint after final verification. No production Firebase data, production rules, UI, service worker, dependency or deployment changes; H04, M01, full M02 and M03 remain open.

- **R01 semantic marker comparison — `js/sync-core.js`.** `compareMarkers()` now serializes markers with a canonical recursive key-sorted JSON form before its deterministic tie-break, while keeping revision count, last timestamp and action ordering first. Property insertion order (including nested revision objects) no longer makes logically equivalent markers compare as different revisions; different values, extra fields, array order and earlier revision history remain distinct. `applyDeletionMarkers()` therefore accepts an equivalent authoritative marker with order `0`, replaces the local marker and upgrades its provenance from local acknowledgement to authoritative, so `authoritativeActive` blocks delayed live-node snapshots instead of resurrecting authoritatively deleted records.
- **R02 synchronization session generation — `js/sync.js`.** A module-level session generation increments on every `stopSync()` and new `startSync()`. The active token is captured by the synchronization session and checked after asynchronous boundaries and before state changes or new writes: held `firstMerge()` server reads are discarded, transaction callbacks in `safeWriteNode()` and delete flushes stop adding writes once obsolete, write/delete acknowledgements and flush loops cannot mutate or clear newer state, listener callbacks and online/offline handlers are bound to their session, scheduled flush timers and barrier timers are inert when stale, and `setStatus()`/`updateStatus()` ignore obsolete tokens. Already dispatched server operations cannot be cancelled, but their results are discarded after the session changes; pending local tombstones/restoration intents remain untouched by `stopSync()`/restart. The generation gate is reusable by the future M02 listener-recovery supervisor.

Tests added in `tests/stage2-corrective.test.mjs` (7 tests, 74 total Node tests):
- R01: equivalent reordered authoritative marker blocks delayed live-node resurrection; `compareMarkers()` is order-independent including nested revision keys, distinguishes different earlier revisions/typed fields, and remains deterministic/antisymmetric.
- R02: obsolete `firstMerge` from a stopped session cannot clear a newer session's marker, resurrect a deleted record, attach listeners or alter status; obsolete listener/error callbacks cannot mutate markers or publish status; obsolete delete transactions cannot commit over a newer restoration; obsolete scheduled timers cannot flush a newer session; pending local deletes survive restart and still sync.

Emulator additions (`tests/emulator/adapter.mjs`, `client.mjs`, `suite.mjs`): 2 checks (31 total). R01 uses a real Firestore-delivered marker rewritten with reordered top-level and nested fields; the delayed live-node notification is a controlled `store.applyRemote` injection because the emulator rules correctly forbid writing a live node while an active marker exists. R02 is fully real-emulator: the adapter holds an authoritative `getDocsFromServer` node read from the old session, the user restarts synchronization after a real server deletion, and the obsolete read is released.

Verification (2026-12-16, final working tree): the 7 new Node checks failed on `529ef5f` before the correction (R01 marker comparison/resurrection, R02 firstMerge/callbacks/transaction/timer; the pending-change preservation check covers existing behavior) and pass after it. `node --test tests/*.test.mjs` — 74 tests, 74 passed, 0 failed, 0 skipped (67 existing + 7 new). R01/R02 targeted Node tests repeated 25 times — 25/25 passed. `bash tests/emulator/run.sh` — 31 checks, 31 passed, 0 failed (29 existing + 2 new), including existing H03, H02, C02 and V02 checks. Existing assertions were not removed, weakened, skipped or modified.

Remaining risks and limitations: canonical comparison treats JSON values semantically (finite numbers, strings, booleans, null, objects, arrays); non-JSON runtime values such as special Date/Timestamp objects follow their enumerable properties, so production markers should keep using the existing ISO string fields. The session gate discards obsolete client results but cannot recall an RPC already committed on the server; H04 server rules remain required to reject stale/tampered writes. R02 does not yet retry failed/terminated listeners or classify retryable errors — that is the separate M02 supervisor work. Session restart still intentionally resets reconciled markers at start (H03 contract); recovery relies on authoritative snapshots or first merge.


### Stage 2B Phase 3 — R03 deletion replay after synchronization restart (uncommitted, pending review)

Implemented on `development` above `b3af6199afd9fd8c10c780f58b24de4f3eed9197`; no production Firebase, production rules, deployment, UI or service worker changes.

- **Durable deletion operation identity — `js/store.js`.** Each pending tombstone now has metadata in `sb:v1:deletion-ops` (`opId`, `at`, `legacy`, `status: pending|ambiguous`, and revision `context` captured from the known marker when the intent was created). `remove()` and `clearAll()` create an operation; pre-R03 tombstones without metadata are treated as legacy. `ensureDeletionOperation()` persists the metadata before sync may dispatch and returns `null` if storage refuses the write; deletion metadata survives reload via `boot()` reloading tombstone and operation state from storage. `save()`, authoritative active markers, restorations and `clearAll()` keep metadata in step with tombstones.
- **Operation identity in marker history — `js/sync-core.js`.** `nextDeletionMarker()` accepts an optional operation id and records it on the deletion revision. `deletionOperationDecision(marker, op)` is the pure reconciliation rule: a revision containing `op.opId` settles as already applied (active or superseded); an absent marker applies; an active marker settles; a superseded marker with a legacy intent or changed history base becomes `ambiguous` (neither delete restored data nor drop the intent); a superseded marker whose history base still matches the captured context applies as a genuinely new deletion after restoration. Timestamps, current marker action, in-memory state and acknowledgement delivery are not used as authority.
- **Atomic reconciliation — `js/sync.js`.** Delete flushes call `ensureDeletionOperation()` before dispatch and refuse to send with status `error` if metadata cannot be persisted. Inside the server transaction the authoritative marker is read, the current durable operation id is re-checked after the async boundary, and `deletionOperationDecision()` determines the outcome; only an `apply` writes a new marker revision (with `opId`) and deletes the node. Ambiguous intents mark metadata `ambiguous`, retain the local tombstone and are not retried automatically. Settled superseded deletions restore the authoritative server node read in the transaction (or the held remote copy) after dropping the tombstone. Repeated execution or restart of the same operation is idempotent: an operation already recorded in marker history settles without appending another revision or deleting the node again. `dropTombstone(id, expectedOpId)` is guarded so a stale acknowledgement cannot clear a newer deletion intent. `applyDeletionMarkers()` only retires pending deletions directly for authoritative listener input; acknowledgement reconciliation lets the guarded flush path retire them. `hasLocalWork()` and flushing use `flushableDeletes()` so ambiguous legacy intents do not loop.
- **Backup, recovery journal and persistence failures.** `importData()` removes operation metadata for restored IDs and creates modern operations for newly removed IDs; changed existing operation metadata is staged and journaled (`deletionOp` in prior metadata) so an interruption before the node write rolls back and recovery restores it. Newly removed IDs' metadata is persisted after the journal clears, preserving the existing C02 seven-write boundary for first-time imports. `recoverRestore()` reconciles operations with restored/removed IDs, restores prior operation metadata when the node write did not commit, and removes the journal only after metadata persistence succeeds. Persistence failure during import rolls back conservatively; failure to persist deletion metadata blocks server dispatch.

Tests added in `tests/stage2-corrective.test.mjs` (10 new tests; 84 Node tests total) and `tests/emulator/client.mjs`/`suite.mjs` (2 new checks; 33 emulator checks total):
- R03 Node reproduction/regression tests: restart after an unacknowledged deletion does not replay it over a later restoration; lost acknowledgement after restart settles an already applied deletion without a duplicate revision; legacy pending deletion meeting a restored history is held ambiguous; stale acknowledgement cannot clear a newer deletion intent; deletion metadata persistence failure blocks server dispatch; backup restoration clears deletion metadata and interrupted recovery preserves it idempotently; genuinely new deletion after restoration is still applied; full reload retains pending metadata and applies an uncommitted deletion once; deterministic operation decisions across retries, reordered revision keys, concurrent restoration, legacy and fresh intents; backup import rolls back when deletion metadata persistence fails. The first seven failed on `b3af619` before the correction; the remaining three were added as additional coverage after implementation.
- R03 emulator checks (real Firestore): a real deletion transaction commits while the adapter holds the post-commit acknowledgement, the client stops, another client restores the record through the real backup/restore path, the first client restarts and receives the restored marker, the obsolete acknowledgement is released, and the record stays restored with exactly two revisions and a durable first-revision `opId`; a genuinely new deletion afterwards appends a third revision with a new `opId`. Only the acknowledgement timing is controlled; the marker reordering helper now reverses every revision field instead of hardcoding `{at, action}` so it preserves `opId` and still tests property-order equivalence. Node tests use the no-Firebase test double; emulator tests use the real Firestore emulator.

Verification (2026-12-16, working tree above `b3af619`): `node --test tests/*.test.mjs` — 84 tests, 84 passed, 0 failed, 0 skipped (74 existing + 10 new R03). `bash tests/emulator/run.sh` — 33 checks, 33 passed, 0 failed (31 existing + 2 new R03). R03 targeted tests repeated 25 times — 25/25 repetitions passed; the shell loop's final exit status was masked by the loop command and is therefore not independently verified. During the last read-only verification pass the emulator suite was not rerun (it had last passed 33/33 on the same source and tests); the complete Node suite passed 84/84 against the final source and tests (2026-12-16 04:49 UTC). Existing assertions were not removed, weakened, skipped or modified; all existing H03, H02, C02 and V02 scenarios pass. All 117 permanent checks (84 Node + 33 emulator) are preserved: 74 Node and 31 emulator pre-existing checks plus 10 Node and 2 emulator R03 checks.

Remaining pre-deployment requirements and limitations:
- **H04:** Security rules must enforce deletion-history preservation, valid marker transitions, atomic node/marker consistency and operation-id-aware revision validation; current enforcement is client-side only and production rules are unchanged. Rules must keep accepting legacy marker revisions without `opId` while validating modern revision shape.
- **M01:** Mixed-version compatibility and v74 retirement remain pending. Older clients do not write `opId`, durable deletion metadata or field stamps, so their writes appear as legacy markers/intents; the new client conservatively holds ambiguous legacy replays instead of deleting restored data or dropping the intention. Rolling back client code after v2 data exists is unsafe.
- **M02:** Listener recovery/backoff supervisor is not implemented; the new durable operation identity and guarded settlement are designed to be reused by it. Ambiguous legacy intents remain locally pending and are not auto-retried; while any remain, synchronization status reports `error` ("Sync needs attention") instead of `synced`, and there is no dedicated UI to resolve them yet (saving/restoring the record clears the intent). Future M02 work must preserve this non-synced status until the intent is resolved and give users an explicit resolution path.
- **M03:** Marker-preserving disaster recovery/backup procedures are not implemented; client-side import/export excludes tombstone and operation metadata as before, and production backup/restore must preserve `deletions` markers.
- Operation metadata is stored client-side; tampered or buggy clients remain an H04 server-rules concern. Full browser reload is covered by store `boot()`/`reloadStore()` tests and emulator start reload; full PWA/service-worker reload verification remains outstanding and no real service-worker/PWA reload test was added.
- H04, M01, full M02 and M03 remain deferred; no dedicated ambiguous-intent resolution interface exists, and ambiguous intents are retained locally while synchronization status reports "Sync needs attention" (`error`) instead of `synced`.

### Stage 2B corrective pass: recoverable deletion-operation lifecycle (2026-12-16, above 016436c)

Uncommitted corrective pass on `016436c548864252d0f60d8d768f406b13287813`; no production Firebase data, production rules, UI, service worker, dependency or deployment changes; H04, M01, full M02 and M03 remain open.

- **R03-A replacement import metadata staging — `js/store.js`.** `importData()` now journals and stages every created, changed or retired deletion operation (`DELETION_OPS_KEY`) together with the other import metadata before the node write instead of persisting new operations after the journal clears. An interruption before the node write rolls the metadata back; a refused metadata write cancels the import; existing operation ids and context are preserved; new deletions keep their persisted `opId` and dispatch once after recovery.
- **R03-B durable deletion-operation lifecycle — `js/store.js`, `js/sync.js`.** Deletion operations carry a durable `lifecycle` (`create` or `retire`). `create` is persisted before the queue tombstone, so `reloadDeletionState()` can rebuild a tombstone lost to a partial write with the original `opId` and context. Orphan operations without create/retire proof are moved to explicit `status: "ambiguous"` and persisted, never dispatched and never silently dropped; `flushableDeletes` excludes `ambiguous` and `retire` operations, `ambiguousDeletes` reports them, and synchronization status stays `error` ("Sync needs attention") while any remain. Retirement (`retireDeletion()`) writes the `retire` marker before removing the tombstone, then removes the operation; `reloadDeletionState()` finishes a retirement idempotently at every boundary without rebuilding the queue or replaying a committed deletion, and keeps the pair for retry if the tombstone write fails. `remove()`, `clearAll()` and delete acknowledgements refuse to treat a deletion as settled unless its metadata persisted: the stored record is kept and the flush pauses with `error` status; `applyDeletionMarkers()` authoritative settlement goes through `retireDeletion()`, and `boot()` filters locally stored nodes whose tombstone survived unless a restoration or conflict is active.
- **R03-T01 emulator coverage — `tests/emulator/suite.mjs`, `client.mjs`.** The R03 scenario now holds client A's listener callbacks while its deletion is pending, verifies the pending operation and queue after a stop/release, and verifies a restarted session runs the deletion transaction and settles without a new revision. Only listener delivery timing is controlled; Firestore is the real emulator.
- **Tests — `tests/stage2-corrective.test.mjs`.** 7 new Node regression tests (plus subtests) cover replacement import metadata staging and rollback, partial deletion persistence, staged identity dispatch, unresolved orphan operations, retirement across persistence boundaries and non-persisting deletion metadata. Two existing C02 boundary loops were adjusted from 7 to 8 write boundaries (`crashOnJournalRemove` boundary 8) and the repeated-recovery helper from `stopAfterWrites 6` to `7` because import now performs one additional staged metadata write; no existing assertion was weakened or removed.

Verification (2026-12-16, final working tree): `node --test tests/*.test.mjs` — 103 tests, 103 passed, 0 failed, 0 skipped (84 existing + 19 R03 total across both R03 passes). `bash tests/emulator/run.sh` — 34 checks, 34 passed, 0 failed (33 existing + 1 new R03 restart-settlement check). R03 targeted tests repeated 25 times — 25/25 repetitions passed (the loop's shell exit status was masked by the loop command; each run's Node summary reported 28 tests, 28 passed, 0 failed). Existing assertions were not removed, skipped or weakened.

Remaining pre-deployment requirements (unchanged): **H04** security rules enforcement of marker history, transitions, atomic node/marker consistency and operation-id-aware revisions; **M01** mixed-version compatibility and v74 retirement; **M02** listener recovery/backoff supervisor with a resolution path for ambiguous deletion intents; **M03** marker-preserving disaster recovery and backup procedures. Deletion operation metadata remains client-side and tamperable until H04; full PWA/service-worker reload verification remains outstanding.

### R03 follow-up: B01 save retirement failure and N01 ambiguous-operation import preservation (2026-12-16, above 9c2ca1d)

Uncommitted follow-up on `9c2ca1d98ce00c2c02e98c59e96fead215ff6118`; no production Firebase data, production rules, UI, service-worker, dependency or deployment changes; H04, M01, full M02 and M03 remain open.

- **B01 failed retirement during save — `js/store.js`.** `save()` previously mutated the local node list and called `retireDeletion()` without checking its result. When the retirement marker could not be persisted (for example a storage write failure on `deletion-ops`), the old tombstone and pending operation remained authoritative while `save()` reported success, so the pending deletion could later delete the new record. `save()` now retires any pending deletion before mutating the local nodes and returns `null` with `storageState = "error"` if retirement fails, leaving the existing pending-delete state and persisted record unchanged. Once storage recovers, a retried save retires the deletion durably and saves the new content; reload and synchronization keep that content and dispatch no deletion.
- **N01 ambiguous operation lost on unrelated import — `js/store.js`.** `importData()` previously deleted any operation whose id had no matching tombstone or was marked restored, which discarded `status: "ambiguous"` orphan operations on unrelated merge or replace imports. Import reconciliation now preserves ambiguous operations with their original `opId`, `context` and `ambiguous` status; they remain excluded from `flushableDeletes()`, reported by `ambiguousDeletes()`, never dispatched and keep status `error`.
- **Tests — `tests/stage2-corrective.test.mjs`.** 3 new Node regression tests: B01 failed retirement refuses save and leaves no new record exposed to the pending deletion after reload and flush; B01 save retry after storage recovery preserves the new content without dispatching a deletion; N01 ambiguous operation survives unrelated merge and replace imports with identity, context and status intact, is never dispatched and keeps status `error`. All three failed on `9c2ca1d` before the correction.

Verification (2026-12-16, final working tree): `node --test tests/*.test.mjs` — 106 tests, 106 passed, 0 failed, 0 skipped (103 existing + 3 new B01/N01 regressions). `bash tests/emulator/run.sh` — 34 checks, 34 passed, 0 failed against the real Firestore emulator. Existing assertions were not removed, skipped or weakened.

Remaining limitations: ambiguous operations still require explicit operator resolution (planned with M02); `clearAll()` and other bulk actions do not yet define a manual resolution path for ambiguous operations; deletion metadata remains client-side and tamperable until H04.

### B02 corrective pass: same-millisecond merge loss, delayed deletion acknowledgement and failed-save reporting (2026-12-16, above c71f50b)

Uncommitted corrective pass on `c71f50b9...` (B01/N01 follow-up checkpoint); no production Firebase data, production rules, deployment, UI redesign or dependency changes; H04, M01, full M02 and M03 remain open. Three independently reproduced B02 failures were fixed, each with a permanent regression test that failed before the correction.

- **Same-millisecond retry loses to the older record — `js/sync-core.js`, `js/store.js`.** `mergeNodes()` ordered merges by `updatedAt`/`lTime` alone, so a retried save written in the same millisecond as an older record lost the tie and the newer content was discarded. Records now carry a monotonic per-record edit revision (`rev`): `store.js` allocates it from a persisted device counter (`sb:v1:rev-seq`, allocated before the retirement attempt so a failed save still consumes a number), preserves it through `normalise` and merge imports (`adoptRev` in `applyRemote`), and `stampFields` keeps the higher of the previous and incoming revision. `mergeNodes()` breaks `lTime` ties on `rev` (higher wins, JSON fallback retained) and the merged result takes `rev = max(lRev, rRev)`. `rev` joins `SYSTEM_FIELDS` so remote merges and local edits never treat it as user content.
- **Delayed deletion acknowledgement destroys a newer save — `js/sync.js`, `js/store.js`.** When a dispatched deletion transaction acknowledges after a newer local save retired the operation, the acknowledgement previously reconciled the still-active marker first, which dropped the newer record. The delete-acknowledgement path now repairs before marker reconciliation: if the acknowledged marker is active, no pending delete remains, a newer record exists and no restoration intent is pending, it supersedes the marker via `safeWriteNode` with the active deletion revision, then reconciles and applies the committed node; obsolete acknowledgements are consumed without touching local state. In addition, `store.js save()` records a durable restoration intent (`sb:v1:restorations`) before `retireDeletion()` whenever it saves over a tombstone or pending deletion, so the supersede survives a reload or restart even if the in-memory session never settles it.
- **Failed saves reported success — `js/views/media-detail.js`, `js/views/node.js`.** `writeField()` returned nothing distinguishable, so a storage-refused save closed the sheet as if saved. It now returns `true` (saved), `false` (refused) or `null` (close); because `store.save()` returns the node even when the browser refused to persist it, `writeField()` and the node editor additionally check `storageStatus()` and treat a quota failure as refused. The change handler shows "Couldn't save — storage is full or blocked. Try again." and reverts the control instead of closing. The node editor save refuses to navigate (`go()`) when the write did not land and shows the same refusal message, keeping the user's edits.
- **V02 interaction found and removed.** A first repair attempt superseded the marker inside the delete transaction itself (`superseded-by-newer-save` outcome). It consumed the durable restoration intent one flush early: the supersede was acknowledged before the delayed node-removed echo arrived, `clearSettledRestorations()` then settled the (already confirmed) intent, and the stale echo wiped the restored record in the V02 scenario. That in-transaction branch was removed; the retirement path is back to `{obsolete: true}` with the post-acknowledgement pre-reconciliation repair kept. V02 now passes both in isolation and in the full suite.

- **Tests — `tests/stage2-corrective.test.mjs`.** 3 new Node regression tests, each failing on `c71f50b` before the correction: delayed deletion acknowledgement cannot destroy a newer accepted save (gated in-flight acknowledgement, marker superseded, server reconciled to the newer save); the same scenario after a full store reload keeps the newer save; equal-millisecond retry after failed retirement keeps the newer content.

Verification (2026-12-16, final working tree): `node --test tests/*.test.mjs` — 109 tests, 109 passed, 0 failed, 0 skipped (106 existing + 3 new B02 regressions), including the original H03, H02, C02 and V02 scenarios; the V02 test passed 25/25 targeted repetitions with exit status 0. `bash tests/emulator/run.sh` — 34 checks, 34 passed, 0 failed against the real Firestore emulator. The failed-save UI path was verified through a temporary browser probe page, not the signed-in application (the Firebase sign-in lock blocks the changed views in the sandbox): storage refusal shows the retryable message and keeps the sheet open, a retry after the refusal saves and persists; checked at 390px, 1280px and 1440px with no page errors or overflow. No permanent UI regression currently covers the failed-save reporting changes; the probe page is excluded from the commit. Existing assertions were not removed, skipped or weakened; `firebase-config.js` untouched.

Remaining limitations: the delayed-acknowledgement repair covers the single-owner case exercised here and does not change H04's rules gap (deletion metadata stays client-side and tamperable); failed-save reporting covers the media detail sheet and node editor title save only (other write paths still fail quietly) and has no permanent regression test; per-record revision counters do not establish global chronological ordering across devices; H04, M01, M02 and M03 remain open pre-deployment requirements.
