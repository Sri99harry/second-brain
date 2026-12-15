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
