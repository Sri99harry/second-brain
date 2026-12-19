# Recovery backend contracts · Through Firebase F5

Only [firebase-local](firebase-local/) registers callable adapters and initializes Firebase SDKs for local verification. No production keys or app imports of the backend. See [the existing handoff](INTEGRATION.md) for the independent client gates.

## F5 distributed settlement

The [isolated Firebase host](firebase-local/recovery-host.mjs) uses the existing ownership handoff, exclusive storage lease, verified coordinator and [shared journal loop](drive-recovery-journal.mjs). The host supplies a trusted authenticated callable transport, pinned issuer and key, lock manager, atomic durable storage, preview approval and independent local sync observations. The UID-scoped storage item retains the operation binding, suspension, journal and release together. A writer must honor the durable hold through interruption. The emulator fixture reopens this item from disk.

Before the ordinary writer closes, the host persists a unique suspension and calls `beginRecovery`. Firestore pins its digest, owner, operation, grant, source and storage generation in the operation and owner slot. Each mutation rechecks this binding during reservation and closure. The token stays out of stored backend attempts and responses. A conflicting client cannot take over, time out another hold or release it. A failed handoff leaves local evidence for reviewed re-entry.

The host checks independent local settlement against the exact operation, suspension and journal digest. [Server settlement](firebase-local/settlement.mjs) verifies the untrusted journal using the pinned coordinator. In the F2 transaction it rechecks F3 authority, the outbox, signed source, candidate pointers and every reservation, outcome and signed receipt including previous cancellations. The transaction creates the immutable settlement and clears only the matching owner slot. A sealed operation rejects later mutations.

Local release is a separate durable write. It requires the matching server acknowledgement, fresh local settlement, current authority and unchanged journal. A lost acknowledgement leaves the local hold intact. Restart reconciles in-flight attempts or verifies the same settlement again. No single transaction spans Firestore and local storage. The isolated host neither activates recovery nor connects to live synchronization.

## F3 coverage and retirement

[Evidence intake](firebase-local/firestore-coverage.mjs) is a trusted host operation only. The synthetic issuer commits the latest owner, version and claim digest under `recoveryAttestations/{uid}`, then signs the claim with that document's Firestore update time. Only the test issuer holds the independent coverage and retirement private keys. The callable workers receive public pins for those issuers, separate from their online challenge and claim keys.

The signed claim binds the account origin, full ordered marker count and digest, previous checkpoint digest, writer and policy versions, retirement evidence and validity window. Even an empty history requires explicit inception evidence. Intake verifies the full prefix, legal M01 transitions, current marker view and signed retirement guarantees before appending original images and a create-only checkpoint under the protected owner. A populated F2 baseline requires an exact match. Intake leaves user documents and pending operations untouched.

Every F2 transaction checks the checkpoint chain, current authority head, separate retirement evidence and expiry. Missing evidence, interrupted intake, conflicting histories and rewriting a previously valid head block recovery authority. Replaying a prior head changes its Firestore update time. This relies on the independent issuer, protected head and Firestore version semantics. It cannot prove completeness for a real account or detect a privileged restore of the entire trust boundary that also preserves versions.

## Local verification

From `recovery-corrections/firebase-local` use Node 24.5+, Java 21+ and Firebase CLI 16.0.1 on PATH. Run `npm ci --ignore-scripts` then `npm test`. Use `npm test -- --host` for the focused F5 integration cases. The runner starts loopback Auth, Functions and Firestore emulators for `demo-second-brain-f2` with fresh synthetic signing keys. The adapter requires a matching non-anonymous UID and rechecks token and account status. All ten HTTP handlers share Firestore. SQLite remains isolated to the separate local backend.

[The Firestore registry](firebase-local/firestore-registry.mjs) reads the protected owner, control records, outbox, ordered history and current markers transactionally. Under the protected owner, `control/authority` pins writer and ledger state, `control/retirement` holds the fence and evidence, and `control/approval` supplies the independently selected grant. History starts with the origin at sequence zero. Only test fixtures seed this state. Protected records use an unindexed canonical JSON `body`. Nodes and markers retain their original paths, fields and IDs.

Each operation stores its immutable grant and source proof. A reservation pins the attempt before closure. A per-candidate pointer can move only after a closed cancellation. A second transaction revalidates authority, reads both target and marker, and creates the immutable outcome together with any absent-only insertion. Receipts are signed separately and stored create-only. Transaction callbacks may retry. Signing and history attestation are synthetic, and the Auth emulator accepts unsigned test tokens.

[Candidate rules](firebase-local/firestore.f2.rules) fence all direct node and marker mutations, preserve authenticated owner reads and deny client access to protected records. The Admin SDK bypasses rules. The test uses client REST calls to check denial. This candidate would block current direct sync writes and must stay isolated. Full-account reads, synthetic attestations and run-scoped keys do not establish production capacity, trust, retirement or distributed host settlement.

## Callable boundary

Only a trusted Firebase callable host may supply verified `request.auth.uid`. The local parser checks context shape, not tokens. Reject anonymous requests without a verified owner, unknown fields and caller-supplied authority. The host chooses the endpoint, issuer, key, clock and atomic reader.

| Interface | Exact request data | Local behavior |
| --- | --- | --- |
| registerExport | empty object | Capture and register a settled account v2 file from local server state |
| getExport | sourceDigest | Retrieve an immutable owner-scoped file after verifying the registration |
| requestGrant | sourceDigest, candidateIds, storageGeneration | Check the exact independently approved subset and register its operation once |
| source | operationId, backupInput | Derive verified-source from settled account v2 evidence |
| inspectOperation | operationId | Check current protected scope and optionally compare a verified journal against stored outcomes inside the local host |
| receipt | operationId, attemptId, backupInput | Verify the closed transaction and return its signed v1 claim |
| beginRecovery | operationId, grantDigest, suspensionId, token | Firebase only. Pin or resume one owner hold and return any matching terminal result |
| create, cancel | operationId, attemptId, id, contentDigest plus grantDigest, suspensionId and token for Firebase | Reserve and close one attempt. No target payload or outcome accepted |
| settleRecovery | operationId, grantDigest, suspensionId, token, journalInput | Firebase only. Verify the serialized journal against protected state and settle once |

`backupInput` is serialized JSON for comparison. The host calls `readAtomic(uid, operationId, attemptId, challenge)` with a fresh random challenge. The adapter must load the grant by owner and operation, then resolve its export by digest within the same consistent server view. It must independently verify current policy and retirement evidence. Missing or inconsistent evidence fails closed. Synthetic flags cannot establish these facts.

## Local export registry

[export-registry.mjs](export-registry.mjs) exposes the interfaces above only to the isolated local host. The backend generates the export ID and timestamp. It reads all owner records, checks identity, revisions and marker consistency, and derives the revision high-water from retained record and field revisions. An unsettled queue, missing evidence, unsupported record, detected secret or oversized archive blocks registration. The 900 KiB budget includes the registration statement and signature.

The trusted history authority must independently confirm the complete account capture and historical coverage. Its signed registration binds the full file digest, account incarnation and ordered history prefix. The host passes the generated export ID and time so the authority can reconstruct the file. Registration compares the complete account again under the SQLite writer lock before insertion. Retrieval verifies the signature, digest, owner and retained prefix. The original file stays immutable after later edits or deletions.

The synchronous host lookup `readApproval(uid)` supplies the current protected owner pin and grant. Request data cannot establish approval. Grant registration requires the approved source, storage generation and exact candidate set, the existing provenance checks, verified retirement and fresh history evidence. Reopening an operation requires its unchanged registered grant and current approval. Both active and superseded deletions exclude a candidate even after export.

The host rechecks approval, history and retirement before signing and before returning the verified signature. Tests alone provide synthetic approval, attestation and signing implementations. Production Firebase identity verification, independent attestation and Cloud KMS remain external boundaries. Source approval cannot create a node or establish an attempt outcome.

## Local transactional recovery

The registry retains the verified source claim and signature. Each create or cancel request must match that claim, the immutable export and the current grant. A durable reservation binds the owner, operation, attempt, record and digest. An interruption leaves the same attempt available for retry or cancellation. Only a closed cancellation permits a fresh attempt for that candidate.

After fresh history verification, one SQLite writer transaction rechecks authority, generation, approval, retirement, pending work and ledger consistency. It reads the target and current marker, inserts the exact exported document only for an absent, unmarked create, and stores the outcome with both observed images and the history sequence. Existing nodes and either marker state yield an unchanged skip. A cancellation on absence closes the attempt without writing a node. A conflicting or delayed call returns the already closed result. Failed transactions leave no partial publication.

The create and cancel responses are summaries. Obtain proof through the separate receipt interface. It rechecks the immutable reservation and outcome against the original source and the attested transaction boundary. Signing runs after commit. An interrupted signing call can be retried without repeating publication. Verified signatures are retained and rechecked before reuse. Expired or revoked authority blocks release.

Only the synthetic fixtures model a missing destination by removing a test row after export. There is no corresponding deletion shortcut in the adapter. Live host integration and recovery activation remain disabled.

## Isolated recovery host

[local-recovery-host.mjs](local-recovery-host.mjs) binds the existing controlled handoff, authority lease, verified coordinator and local registry. The trusted host supplies the authenticated session, lock manager, snapshot, preview approval and independent sync inspection. The local SQLite suspension pins owner, operation, source, grant, storage generation and a unique suspension ID and token. One active hold per owner survives interruption.

The coordinator persists and reads back the journal before dispatch. On restart it reacquires exclusive authority for the same hold and verifies the stored manifest and receipts. An interrupted attempt is closed through the backend cancellation interface. An existing create or skip is reconciled from its signed receipt. Only verified non-commit permits a fresh attempt. Local queues and unrelated suspensions remain untouched.

Completion alone cannot release the hold. The host checks matching sync settlement, verifies the durable journal again, then compares every attempt with the independent reservations, immutable results and stored proofs. It checks current grant, retirement, ordinary outbox and local authority under the same SQLite writer lock as the conditional release. Failure leaves the hold for another reviewed entry. This transaction relies on local co-location and does not implement a distributed Firebase handoff.

## Historical coverage and migration eligibility

[deletion-history.mjs](deletion-history.mjs) requires a separately pinned P-256 history authority. Only tests issue synthetic attestations. The signed v1 statement binds the challenge, UID, account incarnation, grant and optional attempt digests, ordered full marker image count and digest, and sequence boundaries at export and attempt. The authority must have independent evidence of every deletion and restoration from account inception through the challenged atomic read. A signature authenticates that statement. It cannot reconstruct lost events.

Replay must match the exact export marker set, the attempt's before and after marker, and the full current collection at their respective boundaries. Reject unknown origins, incomplete views, omissions, divergent prefixes, invalid transitions and histories beyond M01's 17-revision limit. Keep both legacy images when a superseded marker's restoration timestamp disappears from the next modern revision. Never synthesize an earlier image from the latest marker.

An injected local SQLite database retains the origin and every accepted original marker image by owner and sequence. Prefix comparison and append share one transaction. The database stores no node payloads. Tests use memory and a temporary synthetic database. A future server store needs equivalent protected retention. Neither a local database nor a past proof supplies fresh authority.

The eligibility result covers deletion history only. Every ID ever marked remains excluded, including superseded IDs. One excluded candidate blocks approval of the entire requested subset. A verified earlier outcome or marker skip can still be reported at its signed sequence boundary. No receipt authorizes a new write. An empty history requires the same independent inception evidence. Without that evidence the account remains blocked, even if current markers are empty. No real account has been assessed.

## Proposed protected Firestore records

Under `recoveryOwners/{uid}`, deny every client read and write, including descendants. The reviewed M01 fallback already denies unmatched paths. Verify actual rules separately before migration. Exact logical fields are enforced in [backend-contracts.mjs](backend-contracts.mjs).

| Path relative to owner | Authority and lifecycle |
| --- | --- |
| Owner document | Mutable current writer generation, policy version, retirement evidence ID and SHA-256 pin over the complete grant. Clear pin to revoke |
| exports/{sourceDigest} | Create once. Complete atomic server snapshot with original IDs, export metadata, nodes, marker history and high-water |
| operations/{operationId} | Create once per owner. Bind exact candidate IDs, source, additions-only policy, storage and writer generations, retirement ID and server UTC millisecond validity interval [issuedAt, expiresAt) |
| operations/{operationId}/attempts/{attemptId} | Create once. Bind grant digest, owner, operation, source, storage generation, record ID, content digest and before/after images to one closed outcome |

Never reuse operation or attempt paths. A future Firestore implementation must preserve the local reservation, transaction, uniqueness and signature retention guarantees. Include protected records for the source signature, reservation and signed receipt. No absence-only retry.

Store each logical document as one unindexed canonical JSON string, capped locally at 900 KiB UTF-8 including both attempt images where applicable. [Firestore limits](https://firebase.google.com/docs/firestore/quotas) include 1 MiB per document, 1 MiB minus 89 bytes per field value, 1,500 bytes per ID and 6 KiB per document name. Check encoded document, index and aggregate transaction limits before any future writes. Reject oversized exports and outcomes before dispatch. Never truncate, split a transaction or rename IDs to fit. Larger exports need separate design review.

## F4 signing and IAM requirements

[bindKmsSigning](kms-signing.mjs) returns the existing `{issuer,publicKey,signMessage}` ports. Only a trusted host may inject a Node Cloud KMS client, the exact numeric CryptoKeyVersion resource name, issuer, P-256 verification key and synchronous protected `readSigningApproval` lookup. Keep all pins outside requests, files and journals. No production client is initialized here. The emulator entry uses [isolated test ports](firebase-local/test-ports.mjs) only with the demo project, loopback emulators and test environment.

The independent approval must contain exactly `approved: true`, `issuer`, `keyVersion`, `algorithm: EC_SIGN_P256_SHA256`, `publicKeySha256` (lowercase SHA-256 hex over DER SubjectPublicKeyInfo), `protectionLevel` (HSM or SOFTWARE), `issuedAt` and `expiresAt` (UTC milliseconds, exclusive expiry). Fail closed if configuration is absent, unavailable, expired, revoked or changed. Rebind on rotation and retain separately pinned historical verification keys for replay. The v1 format carries no key version or generation. Keep the operation binding, current grant checks and independent F3 evidence gates.

Only server-derived v1 source and receipt claims enter this port. It sends the [asymmetricSign](https://cloud.google.com/kms/docs/reference/rest/v1/projects.locations.keyRings.cryptoKeys.cryptoKeyVersions/asymmetricSign) digest of the canonical UTF-8 bytes, checks CRC32C in both directions, checks the returned version and protection level, converts DER to 64-byte P-256 `r || s` and verifies locally before release. The registry retains lowercase hex. Never expose a general signing callable, fall back to a local private key, or retry against another version.

### Required identity separation

| Identity | Maximum required access for this scope |
| --- | --- |
| Recovery claim signer | Custom role with only `cloudkms.cryptoKeyVersions.useToSign` on the dedicated CryptoKey. No key lookup, administration, policy writes, Firestore mutation or project-wide grant. [KMS IAM](https://cloud.google.com/kms/docs/reference/permissions-and-roles) grants signing at CryptoKey scope. The adapter enforces the approved version. |
| Evidence reader | On the designated database only, `datastore.databases.get` for transactions and `datastore.entities.get` and `datastore.entities.list` for required reads and queries. No KMS or mutation privileges. |
| Registry writer and evidence intake | Distinct identities. Limit each to its required transaction reads, `datastore.entities.create` for create-only records and `datastore.entities.update` where mutable control or candidate records require it. No delete, IAM administration or signing. Enforce paths, preconditions and owner isolation in trusted code. [Firestore IAM](https://firebase.google.com/docs/firestore/security/iam) cannot enforce per-document immutability and Admin SDK calls bypass client rules. |
| Approval, coverage, retirement and key administrators | Separate from runtime identities and each other. Keep the independent authority keys distinct. No runtime permission to edit approvals, impersonate these principals or change key access. |

Use workload identity without exported service account keys. Restrict invocation to the authorized backend. The combined emulator worker does not implement these identity boundaries. No IAM bindings or deployment are included. Run `node --test recovery-corrections/kms-signing.test.mjs` offline for fixed mock responses using the [RFC 7515 Appendix A.3 example](https://www.rfc-editor.org/rfc/rfc7515#appendix-A.3).

## Local ordinary V3 writes

[ordinary-v3.mjs](ordinary-v3.mjs) binds a synchronous adapter to an isolated SQLite database and trusted millisecond clock. The host supplies verified `auth.uid` and `auth.writerGrant`. A separate protected owner row pins the ordinary grant's SHA-256 digest, current writer generation, policy version, ledger origin and event digest. No request can register itself or initialize a missing baseline. Fixtures seed synthetic state only.

Requests carry `kind` (upsert, delete or restore), `id`, `writerGeneration`, `baseRev`, `baseMarker`, `node` and `intent`. Use explicit nulls for absence. A SQLite writer lock covers authorization, exact revision and marker comparisons, V3 merge or intent validation, staging and final read-back. Changed versions must advance the stored revision. Stale or repeated operations fail without acknowledging or modifying caller queues. The host would need to reconcile ambiguous results against current state.

Deletion clears the local node body and retains its creation timestamp and revision for restoration. The transaction appends the original marker image and advances the protected digest together with the current marker. Explicit V3 restoration must match the active deletion, preserve identity and advance revision. Ordinary upsert cannot restore. The final checks replay the full ledger, compare marker and record images, and recheck the writer grant before commit. This local full replay is for correctness testing. It supplies no recovery coverage proof.

## Local migration and interruption handling

[writer-migration.mjs](writer-migration.mjs) runs on the same isolated SQLite database as the ordinary adapter. Only the trusted host calls these methods. The host selects the legacy or ordinary adapter at binding time. The legacy simulation requires a tracked dispatch and closes permanently for that owner at the first fence. It models the two mutation paths through M01 node and marker transitions. No deployed rules or installed clients are inspected.

1. Persist the exact owner-scoped operation before dispatch. Keep the source queue until durable acceptance. A duplicate operation with changed content fails. The node, marker, history and outbox commit digest settle in one transaction. Inspect the entry after lost acknowledgement.
2. Revoke the expected generation under the same writer lock. Advance the generation, clear the grant pin and store a unique fence atomically. On restart, resume from that fence. A prior commit remains recorded. A prior dispatch arriving later cannot commit.
3. Activate only against the matching fence and a separately pinned P-256 signature covering owner, origin, policy, generations, replacement grant digest, validity window and enforcement against direct node and marker writes, offline replay and earlier dispatches. An interrupted activation leaves the writer fenced. Only tests issue these statements.
4. Inspect unresolved operations. Cross-generation or changed-writer dispatch requires explicit trusted-host review of the original payload, operation, owner and destination grant. The review digest identifies the reviewed content and must never be accepted as authorization from a client. Only the generation can change. A conflicting base stays unresolved for manual reconciliation.

Recovery grant validation rechecks the signed retirement record against current authority and blocks on any unresolved outbox entry. The evidence endpoints also compare the history origin and recheck before signing and before release. This local simulation cannot establish real device queue completeness or production retirement.

## Live migration boundary

Keep ordinary V3 sync, M01 rules, record IDs, queues, revisions and atomic marker transitions unchanged. A future approved cutover requires authoritative history, equivalent backend M01 validation, generation checks at commit, and enforced denial of every direct legacy mutation route including offline replay. Require independent retirement evidence before grants. Keep ordinary intentional restoration separate. No cutover, import or publication in this batch.
