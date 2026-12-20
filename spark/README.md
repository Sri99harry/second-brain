# Spark S1–S4A · Undeployed candidate

[firestore.rules](firestore.rules) derives from the frozen M01 baseline. Only the approved UID with a verified Google sign-in in the default tenant can access its own V3 nodes, Cinema records and deletion markers or get the compatibility document. The UI email check is supplementary. Recovery paths remain denied.

## Cinema transaction contract

Read both `cinemaRecords/{id}` and `cinemaMarkers/{id}` in a transaction under the same owner. Use the S2 document pair and one immutable `cinemaUsed/{opId}` containing exactly `{id,kind,rev}`. Each write requires the companion write. The rules divide envelope, payload and parent checks across these writes. Operation IDs cannot be read or reused and provide no independent recovery evidence.

Creates require no marker and a zero base. Updates and deletes require the exact prior revision and operation ID. A delete removes the live document and creates a terminal marker atomically. No client can remove or supersede it. Keep unbased deletes and unsupported candidates pending for review. Never infer a successful write from absence.

S2 short addresses remain canonical. Extended addresses are verified against SHA-256 of the full canonical identity. The rules reject source IDs containing control characters. Every referenced parent incarnation in details, linked notebook rows and character portrayals must match a live Cinema title after the commit. The candidate supports up to three portrayals per profile within the tested rules budget. Preserve larger profiles intact for review. Dynamic maps and lists such as scores and screenshots still require application-level content validation.

## Pending owner approval

The proposed compatibility policy opts into Cinema with `cinemaProtocol` set to integer 1. V3 starts these listeners only with a fresh authenticated grant carrying that capability. Removing it restarts the ordinary node session. Do not enable the capability ahead of S3 rules. Concurrent conflicts and interrupted dispatches remain unresolved for S4B.

No real owner configuration is supplied. The intended server-managed document at `appMeta/owner` contains exactly one string field, `uid`, equal to the expressly approved existing Firebase Auth UID. Preserve the existing account and paths. Never derive ownership from the first login, email alone or a client write. Missing or malformed configuration denies access. Client reads and writes of this document are denied. The [rule lookup](https://firebase.google.com/docs/firestore/security/rules-conditions) consumes Firestore read quota.

[compatibility.json](compatibility.json) proposes fields for the separate server-managed `appMeta/compatibility` document. It targets the current client 82, protocol 2 and build m03-policy-v82. Reconcile any stricter existing floors and block lists before any future approval. Do not overwrite them with the empty example lists. Version checks guide cooperative clients and cannot prove legacy retirement. The watcher requires fresh server evidence. The policy grants no data access.

## Isolated verification

From this directory, with Node 24, Java and the cached Firebase CLI available, use the following command.

```sh
firebase emulators:exec --config emulator.json --project demo-second-brain-s1 --only auth,firestore "node --test --test-concurrency=1 verify-s1.mjs verify-s3.mjs"
```

For the browser lifecycle check, set `SB_TEST_TOOLS` to the existing SDK lab containing the cached `sdk` directory. Run the same command with `node --test verify-s4a.mjs` as the emulator child in a fresh run. It uses two local origins and a temporary headless Chrome profile.

The tests use synthetic Google accounts and local claim variants. No real Google login, Functions, KMS or owner setup is involved. Keep this emulator configuration separate from the F1–F6 recovery candidate.
