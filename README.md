# My workspace

Built with ML AI Code.

## Private lock & sync (Day 3)

The app opens only for one Google account, and the notes live in Firestore so the
phone and the laptop read the same index.

### One-time setup in the Firebase console

1. **Authentication → Sign-in method:** enable **Google**.
2. **Authentication → Settings → Authorized domains:** add `sri99harry.github.io`
   (localhost is already there). Without it, sign-in fails with `auth/unauthorized-domain`.
3. **Firestore Database:** create the database, then paste these rules:

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    function me(uid) {
      return request.auth != null
        && request.auth.uid == uid
        && request.auth.token.email == "srih3601@gmail.com"
        && request.auth.token.email_verified == true;
    }
    match /users/{uid} {
      allow read, write: if me(uid);
      match /nodes/{nodeId} {
        allow read, write: if me(uid);
      }
    }
    match /{document=**} {
      allow read, write: if false;
    }
  }
}
```

The nested `match` is required: a rule on `/users/{uid}` does not cover its
subcollections.

4. **Google Cloud → APIs & Services → Credentials:** restrict the browser key to
   the host `sri99harry.github.io`.

### Where the key lives

`js/firebase-config.js` holds the public project identifiers (project id, auth
domain, app id). The web API key is **not** committed: the repo is public, so the
key is pasted once on the lock screen and kept in `localStorage`
(`sb:v1:firebase-key`). A new device needs the same one paste.

### What syncs

- Nodes: `users/{uid}/nodes/{nodeId}`, one document per node, `updatedAt` is the
  conflict clock — the newer copy wins.
- Deletes are tombstones (`sb:v1:deleted` locally, soft `deleted: true` in
  Firestore) until the delete is confirmed, so an offline delete is not undone by
  the next snapshot.
- Gemini and TMDB keys stay in this browser only; they are never written to
  Firestore.
- First sign-in on a device merges both halves: nothing is thrown away.

### Offline

The service worker caches the pinned Firebase modules
(`gstatic.com/firebasejs/13.4.0`) plus the app shell, and Firestore's persistent
cache queues writes in IndexedDB, so capturing offline works and uploads later.
