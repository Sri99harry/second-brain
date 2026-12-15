# Stage 2A local synchronization checks

Run only from a development checkout. No Firebase login, cloud project, billing, application keys or personal backup is needed. Never deploy the emulator configuration or rules.

## Windows x64

Use Node 24, npm and Chrome installed under Program Files. From the repository root, run each command in a separate PowerShell process as shown. The process-scoped execution policy lets Windows run these local scripts without changing machine policy.

```powershell
git status -sb
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tests\emulator\setup.ps1
node --test tests/*.test.mjs
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tests\emulator\run.ps1
```

Setup is only needed once. It installs firebase-tools 15.40.0 with npm under `%LOCALAPPDATA%\second-brain-stage2a`, downloads the official Firestore emulator and caches Firebase Web SDK 13.4.0 from Google. It downloads a checksum-verified Temurin 21 runtime in the same directory. No global install. CLI 15 warns about Java 25 for a future major upgrade. Review the runtime before upgrading.

Keep localhost ports 9099, 8080, 9150, 4400 and 4500 free. The runner uses a random additional loopback port. Each run starts new Auth and Firestore emulators under `demo-second-brain-stage2a` and two headless Chrome profiles in a unique directory under the tools folder. It stops the browsers and emulators on normal completion, including assertion failures. The disposable profile folders and emulator logs remain outside Git. They can be discarded after shutdown. Never point the scripts at an existing profile.

## Linux x64

Use Node 24, npm, curl, `sha256sum` and Chrome or Chromium. From the repository root:

```bash
git switch development
bash tests/emulator/setup.sh
node --test tests/*.test.mjs
bash tests/emulator/run.sh
```

Setup installs the same pinned tools under `${SB_TEST_LAB:-${XDG_DATA_HOME:-$HOME/.local/share}/second-brain-stage2a}`: firebase-tools 15.40.0, Firestore emulator 1.22.0, a checksum-verified Temurin 21 runtime and Web SDK 13.4.0. Set `SB_TEST_LAB` to use another tools directory. It needs no global install, Firebase login or cloud project. The CLI warns about Java 25 for a future major upgrade.

Chromium discovery checks `CHROME_PATH`, then the platform defaults or `PATH` (`google-chrome`, `chromium`, `chromium-browser`), then Playwright's cached Chromium under `~/.cache/ms-playwright` or `/opt/pw-browsers`. On Linux the runner probes whether Chromium can start with its sandbox; it adds `--no-sandbox` only when that probe fails, such as in containers without user namespaces. The same ports, rules, profiles and stop-on-completion behavior apply as on Windows.

## What runs

- `local.json` and `local.rules` are copied to a per-run directory. Only the verified synthetic owner can access its own nodes and deletion markers. Node writes are refused while an active deletion marker exists unless the marker is superseded in the same commit, node deletes require an active marker, and deletion markers cannot be deleted. Everything else is denied. This tests a local policy, not the deployed policy.
- `suite.mjs` checks the CLI project and emulator hosts, serves an allowlist of local files and substitutes `adapter.mjs` for the application Firebase module. No app bootstrap, production config or production authentication gate is served. Chrome blocks external host resolution and the test page limits connections to loopback.
- The clients use the real store, sync, merge logic and Firebase web SDK with separate persistent Firestore caches and localStorage. They authenticate with the same mock Google identity using the Auth emulator. No real OAuth flow is exercised. A third, read-only observation path uses the local Firestore emulator's privileged REST interface. All access-control assertions go through the unprivileged browser SDK.
- Network tests disable Firestore networking per client. This leaves the test control channel available. The adapter enforces that offline flag for transactions as well, because the SDK's transaction Commit RPC can bypass `disableNetwork`, and signals reconnect through the browser online event. The offline check requires unsent data to remain local and sync to avoid reporting success. It does not test browser-wide offline navigation, service worker caching or physical mobile hardware.
- The adapter can hold real listener callbacks or the return from a completed delete to force race orderings. Storage failure is injected for one write in one disposable browser. The separate Node tests cover failure and rollback at the other storage keys. Focused Phase 2 checks inspect durable marker revisions, rule denial of stale writes and marker deletion, and that the 10-second initialization timeout leaves the upload barrier closed until authoritative snapshots arrive.
- The runner prints PASS and FAIL for each check. A failed integrity assertion gives exit code 1 after the summary. A timeout or setup exception before the summary is an incomplete run.

## Reproduce and interpret the high-risk checks

1. Start with Watching and rating 4. B changes the rating to 10 offline. A changes the status to Done online. Reconnect B. Both clients and the server should retain Done and 10. Inspect all three results. Agreement on a lost edit still fails.
2. Take B offline with sync stopped, delete on A, and confirm server absence and an empty A deletion queue. Reconnect B with its Firestore cache intact. Repeat with a fresh SDK cache but retained application storage. The latter uses the SDK clearance API only in B's disposable profile.
3. Repeat with the initial listener callbacks held for 950 ms, past the 400 ms flush delay. Check the server before releasing callbacks and all three copies afterward. These are two assertions about one race.
4. Restore immediately before flush, during a held delete acknowledgement and after acknowledgement with removal callbacks delayed. Check restored state, pending work and subsequent independent deletion from B.

Use fresh profiles and a new emulator process for each repeat. Keep failing expectations strict. Any eventual fixes to the application or changes to live rules require separate approval.
