# Spark S1 · Undeployed candidate

[firestore.rules](firestore.rules) derives from the frozen M01 baseline. Only the approved UID with a verified Google sign-in in the default tenant can access its own V3 nodes and deletion markers or get the compatibility document. The UI email check is supplementary. These rules constrain database access, not account creation or access to a device's existing local cache. Cinema-specific collections and recovery paths remain denied.

## Pending owner approval

No real owner configuration is supplied. The intended server-managed document at `appMeta/owner` contains exactly one string field, `uid`, equal to the expressly approved existing Firebase Auth UID. Preserve the existing account and paths. Never derive ownership from the first login, email alone or a client write. Missing or malformed configuration denies access. Client reads and writes of this document are denied. The [rule lookup](https://firebase.google.com/docs/firestore/security/rules-conditions) consumes Firestore read quota.

[compatibility.json](compatibility.json) proposes fields for the separate server-managed `appMeta/compatibility` document. It targets the current client 82, protocol 2 and build m03-policy-v82. Reconcile any stricter existing floors and block lists before any future approval. Do not overwrite them with the empty example lists. Version checks guide cooperative clients and cannot prove legacy retirement. The watcher requires fresh server evidence. The policy grants no data access.

## Isolated verification

From this directory, with Node 24, Java and the cached Firebase CLI available, use the following command.

```sh
firebase emulators:exec --config emulator.json --project demo-second-brain-s1 --only auth,firestore "node --test verify-s1.mjs"
```

The tests use synthetic Google accounts and local claim variants. No real Google login, Functions, KMS or owner setup is involved. Keep this emulator configuration separate from the F1–F6 recovery candidate.
