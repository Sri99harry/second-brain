# Stage 8J.5D controlled recovery integration

## First MVP batch — local authorization and receipt verification

`recovery-proofs.mjs` provides `createVerifiedRecoveryCoordinator` for one owner, operation and source digest. The host must pin the issuer and its P-256 public verification key independently of files and journal contents. The adapter is isolated from the live application. There is no production signer, new endpoint, rule change or enabled publication path.

The adapter verifies ECDSA/SHA-256 over UTF-8 canonical JSON with a 64-byte raw signature encoded as lowercase hex. Every claim includes domain `second-brain/recovery/v1`, policy `additions-only`, issuer, uid, operationId and sourceDigest.

- The initial `verified-source` claim binds the sorted candidateIds and exact candidateDigests map. The journal reuses the persisted signature on restart. This identifies authenticated source records only. Current destination eligibility, user approval and writer authority still need fresh checks.
- Outcome claims bind kind, id, attemptId, contentDigest, the complete authoritative observation and attemptClosed set to true. A skip also binds skipReason. Only a definitive non-commit permits a fresh attempt after interruption. An issuer must enforce closure before signing. A signature alone cannot stop a late write.
- The synthetic signer lives exclusively in the integration tests. The 17 focused tests include wrong account, issuer, operation and source, altered journal receipts, interrupted confirmation, retry fencing and skip substitution.

## Proposed next batch — requires backend and rules approval

1. Register authenticated export provenance from independently verified server data. Issue source approvals only for an exact eligible subset of that export. Keep unsigned legacy files preview-only until a separate verification procedure is approved.
2. Reserve server-only records for export evidence, operation grants and immutable attempt outcomes. Deny direct client writes. Use authenticated owner-scoped requests and server-controlled signing keys. Bind each operation to a single source, writer generation and current grant.
3. In one server transaction, verify the active grant and attempt, validate the exact document, read the target and its deletion history, then either create the absent node or skip. Persist the terminal outcome atomically. A cancellation must close the same attempt transactionally before issuing non-commit evidence. Repeated calls return the stored outcome. Never sign an absence read as a cancellation.
4. Require verified legacy-writer retirement and durable marker coverage before granting publication. Define how stale writers are fenced without disrupting ordinary V3 traffic. Test races in the emulator before enabling the host. Keep intentional V3 restoration separate from additions-only recovery.

Backlog after MVP includes replacement, merges, deleted-record recovery from backup, advanced conflict UI and offline restore.

## Boundaries

The accepted manifest, journal, authority bridge and create-only transaction logic live in this directory. The manifest now expects an independently verified `verified-source` result from its fixed verifier rather than the isolated candidate's synthetic-only label. No production verifier or evidence issuer is installed. The exported publication factory always throws. There is no restore UI, transport registration or automatic publication.

`js/auth-gate.js` owns the authenticated session guard. Its dormant handoff requires the existing ordinary writer, a matching durable UID grant, independent suspension and settlement. It closes the ordinary writer before acquiring the existing exclusive storage lock, rechecks the grant, generation and session, and expires the scoped writer on callback exit. Account changes and page hiding revoke the session. It never releases an unrelated suspension. A suspension remains durable after handoff or interruption; reviewed recovery and matching release are required before synchronization resumes.

The current host deliberately refuses legacy-retirement verification. No trusted retirement attestation exists. Therefore the production handoff cannot start. Do not replace this check with a flag or infer retirement from successful lock acquisition.

### Local compatibility checks and server retirement requirements

The guarded shell uses build `m03-policy-v82` and a distinct worker cache. Startup checks the HTML build and the controlling worker's build, client version and cache. The built-in minimums remain client 78 and protocol 2. Higher server minimums and explicit blocks win. A recommended version remains advisory.

Ordinary sync requires an existing, readable `appMeta/compatibility` document from a settled server snapshot. Missing documents pause sync even on a first installation. An empty document applies the embedded minimums. The watcher binds an in-memory grant to the authenticated owner and writer session. Revocation invalidates the grant, including for resume and transaction continuations. Preserve local queues while blocked. The recovery host also checks the live watcher before its separate retirement refusal.

These checks apply to cooperating code. Older installed bundles can ignore the watcher, and client code can simulate policy input. Before authorizing recovery, the server must enforce all of the following.

- Protect policy administration and require a trusted, revocable writer authorization bound to the owner, current policy and writer generation. Client-reported versions, browser locks and cached policy are insufficient.
- Fence every legacy mutation route, including direct node and marker writes, queued offline writes and delayed retries. Enforce the active writer generation at commit time via reviewed rules or a controlled backend. Preserve ordinary authorized V3 writes and atomic marker rules.
- Independently verify that prior writers cannot commit, bind that evidence to the recovery grant and recheck it during handoff and transactional publication. Test an old client reconnecting and a write already submitted before revocation. A local pause cannot recall a dispatched commit.

`js/store.js` captures a detached snapshot while the verified ordinary writer is open, compares records and durable pending/draft/quarantine state against storage, and rejects staged writes, failures, unexplained queues and unfinished restore journals. It rechecks the exact pinned storage values under the exclusive lock. The store retains a per-owner union of observed deletion IDs in local storage. Both active and superseded IDs exclude additions. A fresh full server listener view must cover that entire union with the sync barrier open. Resets, deltas, individual acknowledgements, missing IDs and failed persistence cannot establish coverage. The snapshot pins the index, owner, generation and marker observation epoch across writer release. Only this local check earns `verified`. All other captures remain `memory-only` and cannot clear an addition. The index cannot prove historical server completeness or substitute for the transactional marker check. The read-only settlement facade in `js/sync.js` retains the existing independent suspension and dispatch evidence checks without granting ordinary write authority.

`recovery-document.mjs` applies the shared strict Firestore document validator to the exact payload and intersects application types with the reviewed M01 rules' supported types. It does not rewrite revisions or redact content. The reviewed rules are not proof of deployed rules or a successful SDK write.

## Outstanding dependencies

- Approved independent legacy-client retirement evidence and a reviewed recovery lifecycle, including safe matching suspension release and re-entry after interruption.
- Independently authenticated source provenance and attempt-bound outcome evidence. Portable backups and their digests cannot establish either.
- Durable deletion-history coverage and an approved server-side mechanism to fence late commits and bind receipts to attempts. Existing M01 rules permit ordinary updates and do not provide recovery-specific receipts or server-side writer fencing.
- Explicit approval of any required rule/backend changes. No such changes or publication activation are included.

## Deferred local verification

Use only the existing isolated synthetic emulator and browser infrastructure in `fixture-tests/v02-a13`. Extend its focused mode only after the missing trusted contracts have been reviewed. Do not use real accounts or production services.

1. Verify actual SDK writes against reviewed rules for exact supported records, missing revisions, unsupported types and schema versions.
2. Exercise competing creates and active/superseded markers during transaction retries. Confirm existing documents and markers remain unchanged.
3. Exercise real writer handoff, competing tabs, callback expiry, account changes, generation changes and legacy-retirement refusal.
4. Restart the browser with an in-flight journal; verify durable evidence and distinguish unproven outcomes from definitive non-commit.
5. Inject journal write/read-back failures before dispatch and after commit. Test partial multi-record recovery and mid-transaction sign-out or tab closure.
6. Verify independently bound evidence and late-commit fencing separately. Keep publication disabled throughout.

Focused offline checks from the application root

`node --test recovery-corrections/recovery-integration.test.mjs`

The existing `fixture-tests/v02-a13/run-a13.ps1 -Settlement` mode checks the baseline settlement behavior only. It does not verify Stage 8J.5D. No Stage 8J.5D live mode or production activation is available yet.

## Focused correction and verification

- Offline shell now precaches all recovery modules. Client, HTML and worker use coordinated build m03-v82 and a fresh cache. The existing offline fixture checks current build identity and uses synthetic writer locks.
- Recovery inspection reconstructs possible pending live revisions from durable sync acknowledgements after restart. Missing or inconsistent acknowledgements remain pending. It validates and pins restoration receipts alongside the other durable keys, and refuses unresolved live receipt checks. The later local coverage check is described above.
- Handoff checks independent suspensions, dispatch evidence and local readiness before suspending or closing the writer. It repeats the checks after settlement. A new independent request is preserved when the matching request is cleaned up.

Deferred browser verification should also cover

1. Upgrade from v81 to v82 with the existing coordinated worker protocol, then reload offline and link every recovery dependency from the new cache. Confirm old caches are not used as fallback.
2. Restart with an edited local revision newer than its acknowledgement, missing or malformed acknowledgements, and changed or malformed restoration receipts. Confirm no writer handoff or publication occurs.
3. Start with an independent suspension and verify the ordinary app remains usable. Add another suspension during settlement and verify only the handoff's own request can be released.
4. Change receipts, account, generation or writer authority during handoff and after release. Verify fail-closed behavior and preserved durable evidence. Retain the previously documented SDK retry, interruption and fencing scenarios.

Focused offline verification passed 12/12 integration tests, 3/3 existing offline preflight tests and 9/9 syntax checks. No live browser or emulator was run. Production publication and handoff remain disabled.
