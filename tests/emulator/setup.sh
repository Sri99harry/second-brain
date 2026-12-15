#!/usr/bin/env bash
# Linux/macOS, Node 24, npm, curl and sha256sum. No global installation or Firebase login.
set -euo pipefail

case "$(uname -s)" in
  Linux) os="linux" ;;
  Darwin) os="mac"; echo "Only Linux is supported by this script" >&2; exit 1 ;;
  *) echo "Unsupported operating system: $(uname -s)" >&2; exit 1 ;;
esac

case "$(uname -m)" in
  x86_64|amd64) arch="x64" ;;
  aarch64|arm64) arch="aarch64" ;;
  *) echo "Unsupported architecture: $(uname -m)" >&2; exit 1 ;;
esac

lab="${SB_TEST_LAB:-${XDG_DATA_HOME:-$HOME/.local/share}/second-brain-stage2a}"
mkdir -p "$lab"
cd "$lab"

export CI=true
export FIREBASE_CLI_DISABLE_USAGE=true
export FIREBASE_EMULATORS_PATH="$lab/emulators"
unset GOOGLE_APPLICATION_CREDENTIALS FIREBASE_TOKEN FIREBASE_CONFIG || true
export XDG_CONFIG_HOME="$lab/config"
mkdir -p "$XDG_CONFIG_HOME"

npm install --prefix . --no-audit --no-fund --ignore-scripts \
  --registry=https://registry.npmjs.org --save-exact firebase-tools@15.40.0
node ./node_modules/firebase-tools/lib/bin/firebase.js setup:emulators:firestore

java_bin="$(find "$lab/java" -type f -path '*/bin/java' 2>/dev/null | head -n 1 || true)"
if [ -z "$java_bin" ]; then
  release="$(curl -fsSL --retry 2 "https://api.adoptium.net/v3/assets/latest/21/hotspot?architecture=$arch&image_type=jre&os=linux&vendor=eclipse")"
  link="$(node -e 'const r=JSON.parse(process.argv[1]);const p=r[0]&&r[0].binary&&r[0].binary.package;if(!p)process.exit(1);console.log(p.link)' "$release")"
  checksum="$(node -e 'const r=JSON.parse(process.argv[1]);console.log(r[0].binary.package.checksum)' "$release")"
  case "$link" in
    https://github.com/adoptium/temurin21-binaries/releases/download/*) ;;
    *) echo 'Unexpected Java source' >&2; exit 1 ;;
  esac
  curl -fsSL --retry 2 -o temurin.tar.gz "$link"
  actual="$(sha256sum temurin.tar.gz | awk '{print $1}')"
  if [ "$actual" != "$checksum" ]; then
    echo 'Temurin download or checksum failed' >&2
    exit 1
  fi
  mkdir -p java
  tar -xzf temurin.tar.gz -C java
  rm -f temurin.tar.gz
fi

mkdir -p sdk
declare -A modules=(
  ['app']='26673F502611BC7B382EDFEE3230C70954DD5E4982779185C7B6B657B5F69737'
  ['auth']='9BE3B6574C0C46F4A0BFB8D85436C30C89871A8D5A9FBEB0E0137D90A74667E9'
  ['firestore']='758596FA33E277D38925D05E8111ACFD209DC0DBFF593E3BB4EAEB35AEC2F85C'
)
for name in app auth firestore; do
  file="sdk/firebase-$name.js"
  curl -fsSL --retry 2 -o "$file" "https://www.gstatic.com/firebasejs/13.4.0/firebase-$name.js"
  actual="$(sha256sum "$file" | awk '{print toupper($1)}')"
  if [ "$actual" != "${modules[$name]}" ]; then
    echo "Firebase SDK download or checksum failed for $name" >&2
    exit 1
  fi
done
