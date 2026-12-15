# Run from the development checkout. No Firebase login, deploy or project alias.
$ErrorActionPreference = 'Stop'
$lab = Join-Path $env:LOCALAPPDATA 'second-brain-stage2a'
$java = Get-ChildItem "$lab\java" -Filter java.exe -Recurse | Select-Object -First 1
$cli = Join-Path $lab 'node_modules\firebase-tools\lib\bin\firebase.js'
if (!$java -or !(Test-Path $cli)) { throw 'See tests/emulator/README.md for setup' }
$env:PATH = "$($java.DirectoryName);$env:PATH"
$env:FIREBASE_EMULATORS_PATH = Join-Path $lab 'emulators'
$env:CI = 'true'
$env:FIREBASE_CLI_DISABLE_USAGE = 'true'
$env:SB_TEST_ROOT = $PSScriptRoot
$env:SB_TEST_TOOLS = $lab
$env:XDG_CONFIG_HOME = Join-Path $lab 'config'
$env:APPDATA = Join-Path $lab 'config'
$env:FIREBASE_TOKEN = $null
$env:GOOGLE_APPLICATION_CREDENTIALS = $null
$env:FIREBASE_CONFIG = $null
$run = Join-Path $lab ([guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $run | Out-Null
Copy-Item -LiteralPath "$PSScriptRoot\local.json","$PSScriptRoot\local.rules" -Destination $run
Set-Location -LiteralPath $run
# Use a short entry point so the CLI shell command also works in paths with spaces.
Set-Content -Path runner.mjs -Encoding ASCII -Value "import {pathToFileURL} from 'node:url'; await import(pathToFileURL(process.env.SB_TEST_ROOT + '/suite.mjs'));"
node $cli emulators:exec --config local.json --project demo-second-brain-stage2a --only auth,firestore 'node runner.mjs'
exit $LASTEXITCODE
