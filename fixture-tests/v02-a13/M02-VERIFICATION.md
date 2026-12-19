# Focused local M02 verification

From the main project root, run

```powershell
& .\fixture-tests\v02-a13\run-a13.ps1 -M02
```

This uses the existing isolated emulator launcher, fresh Chrome profile and
loopback-only SDK adapter. It runs the M02 probe followed by the existing
M01 and A13 checks. The launcher bounds the combined run to eight minutes.
Leave ports 4400, 8080 and 9099 free. It requires the same pre-existing local
tools as the M01 launcher.

## Evidence

- Two separate browser origins use real Firestore and Auth emulators.
  The probe suspends the SDK network, saves locally, changes and deletes
  records from the other client, then checks convergence after reconnect.
- Listener error injection, the browser offline event, stale callback replay
  and delayed acknowledgements are simulated at the fixture boundary.
  Replacement listeners, transactions and server reads use the real SDK.
- Subscription counters and server revisions check for duplicate listeners
  and writes. Held snapshots check that synchronization cannot succeed early.
- Delete and restore acknowledgements are held after SDK commit. Reconnect
  checks the final marker state and revision count.

Preparation included syntax checks only. Live outcomes require the command
above. Failure output contains phase labels and source line numbers only.
