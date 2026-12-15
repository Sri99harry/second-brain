# Windows x64, Node 24, npm and Chrome. No global installation or Firebase login.
$ErrorActionPreference = 'Stop'
$lab = Join-Path $env:LOCALAPPDATA 'second-brain-stage2a'
New-Item -ItemType Directory -Path $lab -Force | Out-Null
Set-Location -LiteralPath $lab
$env:CI = 'true'
$env:FIREBASE_CLI_DISABLE_USAGE = 'true'
$env:FIREBASE_EMULATORS_PATH = Join-Path $lab 'emulators'
$env:GOOGLE_APPLICATION_CREDENTIALS = $null
$env:FIREBASE_TOKEN = $null
$env:FIREBASE_CONFIG = $null
$env:XDG_CONFIG_HOME = Join-Path $lab 'config'
$env:APPDATA = Join-Path $lab 'config'

npm.cmd install --prefix . --no-audit --no-fund --ignore-scripts --registry=https://registry.npmjs.org --save-exact firebase-tools@15.40.0
if ($LASTEXITCODE) { throw 'Firebase CLI installation failed' }
node ./node_modules/firebase-tools/lib/bin/firebase.js setup:emulators:firestore
if ($LASTEXITCODE) { throw 'Firestore emulator download failed' }

if (!(Test-Path 'java\*\bin\java.exe')) {
  $release = Invoke-RestMethod 'https://api.adoptium.net/v3/assets/latest/21/hotspot?architecture=x64&image_type=jre&os=windows&vendor=eclipse'
  $pkg = $release[0].binary.package
  if (!$pkg.link.StartsWith('https://github.com/adoptium/temurin21-binaries/releases/download/')) {
    throw 'Unexpected Java source'
  }
  curl.exe -fsSL --retry 2 -o temurin.zip $pkg.link
  if ($LASTEXITCODE -or (Get-FileHash temurin.zip -Algorithm SHA256).Hash -ne $pkg.checksum) {
    throw 'Temurin download or checksum failed'
  }
  Expand-Archive -LiteralPath temurin.zip -DestinationPath java -Force
}

New-Item -ItemType Directory -Path sdk -Force | Out-Null
$modules = @{
  'app' = '26673F502611BC7B382EDFEE3230C70954DD5E4982779185C7B6B657B5F69737'
  'auth' = '9BE3B6574C0C46F4A0BFB8D85436C30C89871A8D5A9FBEB0E0137D90A74667E9'
  'firestore' = '758596FA33E277D38925D05E8111ACFD209DC0DBFF593E3BB4EAEB35AEC2F85C'
}
foreach ($name in $modules.Keys) {
  $file = "sdk/firebase-$name.js"
  curl.exe -fsSL --retry 2 -o $file "https://www.gstatic.com/firebasejs/13.4.0/firebase-$name.js"
  if ($LASTEXITCODE -or (Get-FileHash $file -Algorithm SHA256).Hash -ne $modules[$name]) {
    throw "Firebase SDK download or checksum failed for $name"
  }
}
