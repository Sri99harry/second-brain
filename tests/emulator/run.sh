#!/usr/bin/env bash
# Run from the development checkout. No Firebase login, deploy or project alias.
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
lab="${SB_TEST_LAB:-${XDG_DATA_HOME:-$HOME/.local/share}/second-brain-stage2a}"
cli="$lab/node_modules/firebase-tools/lib/bin/firebase.js"
java_bin="$(find "$lab/java" -type f -path '*/bin/java' 2>/dev/null | head -n 1 || true)"

if [ -z "$java_bin" ] || [ ! -f "$cli" ]; then
  echo 'See tests/emulator/README.md for setup' >&2
  exit 1
fi

export PATH="$(dirname "$java_bin"):$PATH"
export FIREBASE_EMULATORS_PATH="$lab/emulators"
export CI=true
export FIREBASE_CLI_DISABLE_USAGE=true
export SB_TEST_ROOT="$script_dir"
export SB_TEST_TOOLS="$lab"
export XDG_CONFIG_HOME="$lab/config"
mkdir -p "$XDG_CONFIG_HOME"
unset FIREBASE_TOKEN GOOGLE_APPLICATION_CREDENTIALS FIREBASE_CONFIG || true

run="$(mktemp -d "$lab/run-XXXXXX")"
mkdir -p "$run/config"
cp "$script_dir/local.json" "$script_dir/local.rules" "$run/"
cd "$run"
# Use a short entry point so the CLI shell command also works in paths with spaces.
printf '%s\n' "import {pathToFileURL} from 'node:url'; await import(pathToFileURL(process.env.SB_TEST_ROOT + '/suite.mjs'));" > runner.mjs
set +e
node "$cli" emulators:exec --config local.json --project demo-second-brain-stage2a --only auth,firestore 'node runner.mjs'
status=$?
exit $status
