# H04 — Firestore Security Rules Preparation (Isolated Candidate)

**Status:** candidate only. Nothing here is deployed, imported by the app, or
referenced by the active emulator config (`tests/emulator/local.json`).
`C:\My files\second-brain-security` did not exist, so the isolated candidate
lives in `security-corrections/`.

## Files

| File | Purpose |
| --- | --- |
| `firestore.rules` | Candidate rules that can be finalized now for the existing `users/{uid}/nodes` and `users/{uid}/deletions` protocol. |
| `firestore.cinema-future.rules` | **Draft only, not deployable.** Cinema internal-record validation and dedicated-collection fallback; blocked on schema sign-off, M01 and ID-scheme decisions. |
| `rules-scenarios.mjs` | Dependency-free deterministic emulator scenarios (REST API, 38 checks) plus `--list` and structural `--lint`. |
| `emulator-config.json` | Loopback-only Firestore emulator config pointing at `firestore.rules`. Never deploy. |

No existing application file, active emulator rule, Firebase config, sync file
or regression test was modified.

## Threat model and trust boundaries

Assets: a user's nodes (`users/{uid}/nodes/{id}`), deletion markers and revision
history (`users/{uid}/deletions/{id}`), and the integrity of sync/merge state
derived from them. There is no server code in this app; Firestore rules are the
only server-side authorization boundary.

Trust boundaries:
- Untrusted client / browser (can run arbitrary JS, rewrite any field, call
  Firestore REST directly with the user's ID token).
- Firebase Auth identity (`request.auth.uid`) is trusted for identity only;
  custom claims are not used by the app.
- Firestore per-user document subtree is the authority for sync and markers.
- Emulator rules (`tests/emulator/local.rules`) are a local test policy, not the
  deployed policy. No production `firebase.json` or deployed `firestore.rules`
  exists in this repository, so the current production policy could not be
  inspected here (unverified; treat as unknown until deployed rules are diffed).

STRIDE summary (ranked by likelihood × impact):

| Threat | Example | Impact | Control in candidate |
| --- | --- | --- | --- |
| Spoofing | Read/write another uid's subtree or anonymous access | High | `isOwner`: `request.auth != null && request.auth.uid == uid`; default deny. |
| Tampering — identity | Change `id` field, rewrite `createdAt`, regress `rev` | High | `id == document id`, immutable on update; `createdAt` immutable; `rev` int ≥ 1 and non-decreasing. |
| Tampering — marker | Rewrite/truncate marker history, delete a marker, forge state | High | Append-only single-revision transitions, `allow delete: if false`, strict key/state validation, prefix comparison of prior revisions. |
| Tampering — atomicity | Delete node without marker, create marker without deleting node, write node while marker active, restore marker without restoring node | High | Node delete requires post-commit active marker transition; marker create requires pre-existing node and post-commit absence; node write requires marker absent or superseded; restore requires node exists after with `deleted == false`. |
| Repudiation / replay | Reuse previous deletion `opId` in marker history; delete when marker already active | Medium | Requires `opId` on deleted revisions (8–128 chars), rejects repeating the previous deletion `opId`, requires state transition superseded → deleted. Full cross-record opId uniqueness is a client/V02 concern (see limitations). |
| Information disclosure | Reading markers/nodes across users | High | All reads owner-only; unknown paths default deny. |
| Denial of service | Creating huge documents, unbounded history | Low/Medium | Field size bounds; marker history capped at 17 entries; Firestore 1 MiB document cap still applies. |
| Elevation of privilege | v74-era client writing without `rev` or deleting without marker | Medium | Legacy node writes without `rev` denied; markerless node delete denied; legacy markers without `revisions` remain append-only-restorable so existing data is not bricked. |

## Findings (current policy evidence)

1. **High — marker contents are unvalidated in the local policy.**
   `tests/emulator/local.rules:39-43` allows any create/update by the owner when
   `id` matches and `revisions` is a non-empty list. A client can replace the
   whole marker, erase history, forge `state`/`deletedAt`/`supersededAt`, or
   append malformed/duplicate revisions. Candidate enforces envelope, transition
   alternation, append-only prefix, state/at consistency and deleted-revision
   `opId`. Scenarios S19, S21–S23, S28–S34.
2. **High — marker creation is not atomic with node deletion.**
   `tests/emulator/local.rules:31-37` lets the owner delete a node whenever an
   active marker exists after the commit, and the marker match has no dependency
   on the node. A marker can be created alone (or for a never-existing node), or
   a stale marker can authorize a later delete. Candidate requires pre-existing
   node + post-commit absence on marker create, and a new/transitioned marker on
   node delete. Scenarios S13–S18, S20.
3. **High — node document integrity is unvalidated.**
   `tests/emulator/local.rules:27-30` accepts any node payload when the marker
   condition passes: `id` can mismatch the path, `rev` can regress or be absent,
   `createdAt` can be rewritten, `deleted: true` tombstones can be written, and
   arbitrary fields can be injected. Candidate validates identity, revision,
   field types/bounds and replica timestamps. Scenarios S06–S11.
4. **Medium — marker deletion is already denied (`local.rules:44`), but marker
   update can effectively reset history** by replacing `revisions` (finding 1).
5. **Medium — legacy client behavior is under-specified.** Denying legacy
   direct node deletes and rev-less writes is intentional, but deploying it
   before all active clients are on the revision-aware build (M01) would break
   those clients. Release blocker until M01 rollout evidence exists.

## Decisions owned by this role

- **AuthN/AuthZ model:** Firebase Auth uid equality with the `{uid}` path
  segment; owner-only read/write; all unmatched paths denied. No custom claims,
  no cross-user sharing, no admin client in the app. Session lifetime/policy
  remains Firebase Auth's Google sign-in policy (`js/auth-gate.js`); rules do
  not issue or revoke sessions.
- **Secret handling and rotation:** no secrets are in the candidate, tests, or
  docs. Firebase Web config keys are public identifiers, not secrets; the
  service-account/admin credential must never be shipped or committed. If a
  deployed rule or service-account key is ever exposed, rotate the key in
  Google Cloud IAM and redeploy rules; rotate any leaked operator token in the
  Vault. Never print secret values during review.
- **Which findings block a release:** findings 1–4 block until the candidate
  rules (or equivalent production rules) pass the emulator suite and the
  production ruleset is diffed; finding 5 blocks deployment until M01 retirement
  of v74 clients and a client-compatibility check; V02-dependent binding gaps
  (below) block requiring restoration-authorization claims, not the baseline
  candidate, but must be resolved before Cinema persistence is deployed.

## Finalizable now vs dependent on unfinished work

### Can be finalized now (in `firestore.rules`)

- Owner isolation for nodes and deletion markers; default deny.
- Immutable node identity: `id == path`, `id` and `createdAt` immutable on update.
- Node field validation and `rev` (int ≥ 1, non-decreasing); reject tombstones.
- Marker envelope validation; append-only history with exact single-revision
  transitions: active → superseded (`restored`) and superseded → deleted.
- Marker deletion forbidden (`allow delete: if false`).
- Atomic consistency: delete node ↔ create/transition marker; restore marker ↔
  node exists with `deleted == false`; node writes forbidden while marker active.
- Revision/operation identity: ISO timestamp shape, `at == updatedAt`, deleted
  revisions require non-empty `opId` (8–128 chars) and cannot reuse the previous
  deletion `opId`; restored revisions may omit `opId` (current client does).
- Legacy-client restrictions: markerless node delete denied; legacy writes
  without `rev` denied; legacy markers without a `revisions` array are accepted
  when restored (materializing legacy history + one new entry) or followed by a
  new deletion (legacy deleted entry preserved without `opId`).

### Dependent on unfinished V02 correction (do not finalize yet)

- **Restoration authorization binding:** current client records only
  `{action:"restored", at}` and does not bind the restoration to the active
  deletion revision/opId. V02 may add binding fields (for example the
  superseded revision identity or opId) and cancel stale restoration intents.
  Once V02 lands, decide the extra revision keys, then extend
  `validRevisionShape`/transition rules and add scenarios asserting that a
  restoration cannot supersede an unrelated deletion revision.
- **Stale-intent replay:** rules can see only current/after document state, not
  the client's in-memory operation intent. V02's deletion/restoration decision
  (`deletionOperationDecision`, cancellation and restoration-intent handling)
  remains authoritative; server rules cannot reject an old intent if the marker
  state transition itself is valid. Revisit if V02 persists operation records.
- **Legacy-marker migration end state:** while legacy markers are accepted for
  compatibility, rules cannot enforce `opId` on their historical entries. Once
  V02/migration marks legacy data retired, tighten or drop legacy branches.
- **Any marker/node schema additions from V02** (e.g. `supersededByOpId`,
  `restorationId`) must be added to the allow-lists and covered by new
  scenarios before deployment. Current strict `hasOnly` envelopes will reject
  unknown keys by design.

### Dependent on Cinema schemas / M01 (draft only, `firestore.cinema-future.rules`)

- Type allow-list (`cinema_rating`, `cinema_viewing`, `cinema_journal`,
  `cinema_art_ref`, `cinema_technique`, `cinema_format`,
  `cinema_person_pref`) and ID-prefix ↔ type binding; default seed IDs
  (`tech-1`, `fmt-<uuid>`, `movies`) conflict with the proposal's prefixes and
  need a final decision.
- `meta.schemaVersion == 1` and title-scoped references (`meta.titleId`) for
  rating/viewing/journal/art-ref records.
- Content rules: journal/person-preference may carry content, other internal
  types must have empty content; reject inline `data:image/` payloads.
- Dedicated collection fallback (`cinemaRecords`/`cinemaDeletions`) if v74
  clients must coexist during M01; requires duplicating marker transition rules
  for that path.
- These stay unmerged until schema sign-off, M01 gate and new emulator
  scenarios are added. DRAFT file is not compile-checked by the emulator config.

## Emulator scenarios

`rules-scenarios.mjs` defines 38 deterministic scenarios over unique document
IDs (`s01`…`s38`) using Firestore emulator REST with bearer tokens:
`alice` (owner), `bob`/`mallory` (other users), no token (anonymous), and
`owner` for admin-bypass seeding.

Coverage: access isolation (S01–S04, S12, S37, S38), node identity/revision
(S05–S11), deletion atomicity and marker creation (S13–S20), history integrity
and transitions (S21–S23, S28–S30), restoration atomicity/rollback (S24–S27),
second deletion and opId reuse (S31–S34), legacy markers (S35–S36).

**Execution status: PENDING.** Prerequisites are unavailable on this machine:
no `firebase`/Firebase CLI on `PATH`, no Java installation found, and the Stage
2A lab directory (`%LOCALAPPDATA%\second-brain-stage2a`) is absent. Per task
constraints no dependencies were installed. Run on a machine with the Firebase
CLI and Java:

```bash
cd security-corrections
firebase emulators:exec --config emulator-config.json \
  --project demo-second-brain-h04 --only firestore \
  "node rules-scenarios.mjs"
```

If the emulator does not honor `Authorization: Bearer owner` as admin bypass
for REST seeding, seed the fixtures through an emulator-only admin SDK script
instead; the rule assertions themselves do not depend on the seed path.
Scenario S35/S36 legacy fixtures rely on admin seeding of pre-revisions markers.

## Verification in this pass

- `node --check security-corrections/rules-scenarios.mjs` — passed.
- `node security-corrections/rules-scenarios.mjs --list` — 38 scenarios listed.
- `node security-corrections/rules-scenarios.mjs --lint` — structural delimiter
  and required-block check only; **not** a Firestore rules compiler.
- Existing suites (baseline and final, run individually with
  `--test-isolation=none`): `tests/cinema-stage1.test.mjs`,
  `tests/stage2-corrective.test.mjs`, `tests/stage2-phase2.test.mjs`,
  `cinema-library-demo/library.test.mjs` pass; `tests/stage1-corrections.test.mjs`
  fails at baseline on the known V02 assertion before any change in this pass.
  The aggregate `node --test tests/*.test.mjs` cannot spawn workers in this
  sandbox (`spawn EPERM`) and was not repeated here.
- Scanners: repository has no `package.json`/lockfile, and `semgrep`, `gitleaks`
  and `trivy` are not installed; no dependency or secret scan was run. No
  secrets were added.

## Known limitations / residual risks

- Firestore rules cannot iterate arbitrary map values; `fm`/`fr` are validated
  as bounded maps, not per-key timestamp/integer values.
- Revision history prefix comparison is positional and capped at 16 prior
  entries (17 total); once reached further marker transitions are denied.
- `opId` uniqueness is enforced only against the immediately previous deletion
  revision; full history uniqueness is not expressible without another index or
  document.
- Marker string timestamps are client-supplied (shape and `at == updatedAt`
  enforced); rules do not enforce server time or monotonic `updatedAt`.
- No Firebase App Check or rate limiting is part of this candidate; consider
  App Check enforcement for production abuse resistance.
- `email_verified` is not re-checked in rules because the app's Google sign-in
  gate provides it; add `request.auth.token.email_verified == true` only after
  confirming every accepted token carries the claim.
- Production deployed rules were not available for comparison.

## Integration steps after sign-off

1. Land V02 and confirm marker schema fields; update `validRevisionShape` and
   allow-lists accordingly; resolve legacy-marker retirement.
2. Confirm M01 client rollout (revision-aware writes and marker deletes).
3. Run the emulator suite on `firestore.rules` until 38/38 pass; add V02 and
   Cinema scenarios.
4. Diff candidate against the real production `firestore.rules`, review, then
   deploy by the operator (not part of this task); keep the previous ruleset for
   rollback.
5. Merge Cinema draft rules only after schema and collection-layout decisions.

## Assumptions

- `C:\My files\second-brain-security` was inaccessible/nonexistent, so
  `security-corrections/` in this repository is the isolated candidate location.
- The emulator admin-bypass token for seeding is `Bearer owner` (documented
  emulator behavior); if unavailable, seed via an emulator admin SDK script.
- Candidate targets the current node/marker wire shape in `js/sync.js` and
  `js/sync-core.js` at baseline `569f801` plus working-tree edits in this chat.
