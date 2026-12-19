# Stage 8J.1 — Single-owner local storage

The authenticated Firebase callback supplies the UID. A new, empty app
namespace is bound to it in `sb:v1:local-owner-v1`. The write is read back
before boot. A Web Lock serializes new claims across cooperating tabs.
Existing matching ownership can be verified offline using the Firebase
persisted identity. Missing identity, failed storage access, unverified writes,
an incomplete claim and account mismatch all keep the store locked.

Store data is loaded only after authorization. Account changes close the
store, clear in-memory views and invalidate the sync lease, including when the
same UID signs in again. Durable data is retained. The previous
`sync-owner` value remains a V3 merge hint and is not ownership proof.

## Legacy migration

Populated storage without the new record stays locked, including when its
old sync-owner matches. Do not set the ownership key manually or erase the
source to bypass the gate.

1. Preserve an untouched copy of all app storage keys in an isolated,
   access-controlled recovery environment. Include drafts, queues, journals,
   receipts and quarantined records. Avoid exposing credentials.
2. Establish independent account provenance for the entire local working set.
   A matching email, old sync-owner or matching subset of cloud records cannot
   establish ownership of unsent records and drafts.
3. Review the copy and account evidence before using a separately approved
   migration procedure. Any unattributed material remains quarantined.
4. If provenance cannot be established, retain the original unchanged and
   report the migration blocked. No automatic migration or restore publication
   is implemented in this stage.

The local ownership record is an application guard, not protection against
hostile same-origin code. Older open clients that predate this guard must be
retired through the existing M01 version policy before a release; they do not
participate in the ownership lock.

## Focused verification

```powershell
node --test --test-isolation=none fixture-tests/account-ownership.test.mjs
```

The tests use synthetic storage and identity. The ownership test provisions
legacy examples only in memory. Existing live emulator fixtures provision
synthetic ownership explicitly.
