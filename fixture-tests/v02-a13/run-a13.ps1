# V02-A13 uses the installed SDK lab and a new local run directory.
param([switch]$M01, [switch]$M02, [switch]$R03, [switch]$Barrier, [switch]$Ownership, [switch]$Settlement, [switch]$Preview, [switch]$Cinema)
if ($Cinema -and $PSBoundParameters.Count -ne 1) { throw "Use -Cinema alone." }
if ($Cinema) { $M01 = $true }
if ($Preview -and ($M01 -or $M02 -or $R03 -or $Barrier -or $Ownership -or $Settlement)) { throw "Use -Preview alone." }
if ($Preview) { $M01 = $true }
if ($Settlement -and ($M01 -or $M02 -or $R03 -or $Barrier -or $Ownership)) { throw "Use -Settlement alone." }
if ($Settlement) { $M01 = $true }
if ($Ownership -and ($M01 -or $M02 -or $R03 -or $Barrier)) { throw "Use -Ownership alone." }
if ($Ownership) { $M01 = $true }
if ($Barrier -and ($R03 -or $M01 -or $M02)) { throw "Use -Barrier alone." }
if ($R03 -and ($M01 -or $M02)) { throw "Use -R03 alone." }
if ($M02) { $M01 = $true }
$ErrorActionPreference = 'Stop'
$expected = @('setup','policy-access','revocation','legacy-writes','future-records','v74','two-tabs','upgrade','offline')
$passed = @()
$ownExpected = @('setup','locks','release','fence','pending','mismatch','offline','resume','legacy','complete')
$ownPassed = @()
$previewExpected = @('setup','settings-export','capture','secrets','stale','refusal','pending-export','revision-export','complete')
$previewPassed = @()
$previewFailed = $false
$settlementExpected = @('setup','writers','suspensions','delayed','ambiguous','complete')
$settlementPassed = @()
$settlementFailed = $false
$ownFailed = $false
if ($Ownership) { $expected = @('setup','v74','two-tabs','upgrade','offline','complete') }
$m02Passed = @()
$m02Failed = $false
$m02Expected = @('setup','pending','recovery','deletion','restoration','complete')
$failed = @()
$a13 = 'no summary'
$result = 'INCOMPLETE'
$hash = 'unavailable'
$proc = $null
$clock = [Diagnostics.Stopwatch]::StartNew()
try {
$lab = Join-Path $env:LOCALAPPDATA 'second-brain-stage2a'
$cli = Join-Path $lab 'node_modules\firebase-tools\lib\bin\firebase.js'
$node = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
if ($env:JAVA_HOME -and (Test-Path -LiteralPath (Join-Path $env:JAVA_HOME 'bin\java.exe'))) {
    $java = Join-Path $env:JAVA_HOME 'bin\java.exe'
} else {
    $java = (Get-Command java.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
}
if (!(Test-Path -LiteralPath $cli -PathType Leaf)) { throw 'The isolated Firebase CLI is unavailable.' }
$run = Join-Path $PSScriptRoot ('.run-' + [guid]::NewGuid().ToString())
$config = Join-Path $run 'config'
New-Item -ItemType Directory -Path $config -Force | Out-Null
if ($M01 -or $R03 -or $Barrier) {
    $entry = if ($Preview) { 'preview-live.mjs' } elseif ($Settlement) { 'm02-live.mjs' } elseif ($Ownership) { 'ownership-live.mjs' } elseif ($R03 -or $Barrier) { 'suite.mjs' } else { 'm01-live.mjs' }
    $source = Join-Path $PSScriptRoot '..\..\firestore.m01.rules'
    $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $source).Hash
    Copy-Item -LiteralPath $source -Destination $run
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath "$run\firestore.m01.rules").Hash -ne $hash) {
        throw 'M01 rules copy mismatch.'
    }
    if ($Cinema) {
        $entry = 'cinema-live.mjs'
        $fragment = Get-Content -Raw -LiteralPath "$PSScriptRoot\..\..\security-corrections\cinema-v1.rules.inc"
        $baseline = Get-Content -Raw -LiteralPath $source
        $anchor = '    // Default deny'
        if ($baseline.IndexOf($anchor) -lt 0) { throw 'Missing M01 insertion point' }
        $baseline.Replace($anchor, $fragment + [Environment]::NewLine + $anchor) |
            Set-Content -LiteralPath "$run\firestore.m01.rules" -Encoding ASCII
    }
    $local = @{
        firestore = @{ rules = 'firestore.m01.rules' }
        emulators = @{
            auth = @{ host = '127.0.0.1'; port = 9099 }
            firestore = @{ host = '127.0.0.1'; port = 8080 }
            hub = @{ host = '127.0.0.1'; port = 4400 }
            ui = @{ enabled = $false }
        }
    }
    $local | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath "$run\local.json" -Encoding ASCII
} else {
    $entry = 'suite.mjs'
    Copy-Item -LiteralPath "$PSScriptRoot\local.json","$PSScriptRoot\h04.rules" -Destination $run
}
$prefix = ""
if ($M02) { $prefix = "await import(pathToFileURL(process.env.SB_TEST_ROOT + '/m02-live.mjs'));" }
Set-Content -LiteralPath (Join-Path $run 'runner.mjs') -Encoding ASCII -Value "import {pathToFileURL} from 'node:url'; $prefix await import(pathToFileURL(process.env.SB_TEST_ROOT + '/$entry'));"

# Only pass the paths and switches required for this local run.
$start = New-Object System.Diagnostics.ProcessStartInfo
$start.FileName = $node
$start.WorkingDirectory = $run
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$start.RedirectStandardOutput = $true
$start.RedirectStandardError = $true
$start.EnvironmentVariables.Clear()
$child = $start.EnvironmentVariables
$child['SystemRoot'] = $env:SystemRoot
$child['WINDIR'] = $env:SystemRoot
$child['ComSpec'] = Join-Path $env:SystemRoot 'System32\cmd.exe'
$child['PATH'] = "$(Split-Path $java);$(Split-Path $node);$env:SystemRoot\System32;$env:SystemRoot"
$child['ProgramFiles'] = $env:ProgramFiles
$child['ProgramFiles(x86)'] = [Environment]::GetFolderPath('ProgramFilesX86')
if ($env:CHROME_PATH) { $child['CHROME_PATH'] = $env:CHROME_PATH }
$child['USERPROFILE'] = [Environment]::GetFolderPath('UserProfile')
foreach ($key in 'APPDATA','LOCALAPPDATA','HOME','XDG_CONFIG_HOME','TEMP','TMP') {
    $child[$key] = $config
}
$child['FIREBASE_EMULATORS_PATH'] = Join-Path $lab 'emulators'
$child['SB_TEST_ROOT'] = $PSScriptRoot
$child['SB_TEST_TOOLS'] = $lab
if ($Ownership) { $child['SB_TEST_OWNERSHIP'] = '1' }
if ($Settlement) { $child['SB_TEST_SETTLEMENT'] = '1' }
if ($R03) { $child['SB_TEST_R03'] = '1' }
if ($Barrier) { $child['SB_TEST_BARRIER'] = '1' }
$child['CI'] = 'true'
$child['NO_UPDATE_NOTIFIER'] = '1'
$child['FIREBASE_CLI_DISABLE_USAGE'] = 'true'
$child['METADATA_SERVER_DETECTION'] = 'none'
$start.Arguments = '--require "' + (Join-Path $PSScriptRoot 'loopback.cjs') + '" "' + $cli + '" emulators:exec --config local.json --project demo-second-brain-h04 --only auth,firestore "node runner.mjs"'
$proc = [System.Diagnostics.Process]::Start($start)
# Drain CLI diagnostics without echoing verbose output. Only forward the
# suite's own results and bounded timeout labels. Never read debug logs.
$proc.BeginErrorReadLine()
$summary = $false
function Get-RemainingMilliseconds {
    if (!$M01 -and !$R03 -and !$Barrier) { return -1 }
    $limit = if ($Preview) { 180000 } elseif ($Settlement) { 180000 } elseif ($Ownership) { 180000 } elseif ($R03 -or $Barrier) { 120000 } elseif ($M02) { 480000 } else { 300000 }
    $left = $limit - $clock.ElapsedMilliseconds
    if ($left -le 0) { throw 'Emulator run exceeded five minutes.' }
    return [int]$left
}
while ($true) {
    $read = $proc.StandardOutput.ReadLineAsync()
    if (!$read.Wait((Get-RemainingMilliseconds))) { throw 'Emulator output timed out.' }
    $line = $read.Result
    if ($null -eq $line) { break }
    if ($Cinema -and $line -cmatch '^(PASS|FAIL) CINEMA [a-zA-Z0-9 -]+$') {
        Write-Output $line
    } elseif ($Barrier -and $line -cmatch '^BARRIER status=(connecting|error|syncing|synced|offline) nodePresent=(true|false) markerState=(deleted|other) revisions=\d+ queued=\d+ restoring=(true|false) operation=(true|false) pending=(true|false) txStarted=\d+ txFinished=\d+$') {
        Write-Output $line
    } elseif ($line -cmatch '^FAIL A13 [A-Za-z0-9 ()_/-]+ expected=[A-Za-z0-9_.?-]+ actual=[A-Za-z0-9_.?-]+$') {
        Write-Output $line
    } elseif ($line -match '^Checks: (\d+) Passed: (\d+) Failed: (\d+)$') {
        $a13 = $line
        $summary = [int]$Matches[1] -gt 0 -and $Matches[1] -eq $Matches[2] -and $Matches[3] -eq '0'
        Write-Output $line
    } elseif ($Preview -and $line -cmatch '^(PASS|FAIL) PREVIEW ([a-z0-9-]+)$') {
        $name = $Matches[2]
        if ($name -notin $previewExpected) { continue }
        if ($Matches[1] -eq 'PASS') { $previewPassed += $name } else { $previewFailed = $true }
        Write-Output $line
    } elseif ($Preview -and $line -cmatch '^PREVIEW diagnostic [a-zA-Z0-9-]+$') {
        Write-Output $line
    } elseif ($Preview -and $line -match '^PREVIEW stopped at line \d+$') {
        Write-Output $line
    } elseif ($Settlement -and $line -cmatch '^(PASS|FAIL) SETTLEMENT ([a-z0-9-]+)$') {
        $name = $Matches[2]
        if ($name -notin $settlementExpected) { continue }
        if ($Matches[1] -eq 'PASS') { $settlementPassed += $name } else { $settlementFailed = $true }
        Write-Output $line
    } elseif ($Ownership -and $line -cmatch '^(PASS|FAIL) OWNERSHIP ([a-z0-9-]+)$') {
        $name = $Matches[2]
        if ($name -notin $ownExpected) { continue }
        if ($Matches[1] -eq 'PASS') { $ownPassed += $name } else { $ownFailed = $true }
        Write-Output $line
    } elseif ($Ownership -and $line -match '^OWNERSHIP stopped at line \d+$') {
        Write-Output $line
    } elseif ($M02 -and $line -cmatch '^(PASS|FAIL) M02 ([a-z0-9-]+)$') {
        $name = $Matches[2]
        if ($name -notin $m02Expected) { continue }
        if ($Matches[1] -eq 'PASS') { $m02Passed += $name } else { $m02Failed = $true }
        Write-Output $line
    } elseif ($M02 -and $line -match '^M02 stopped at line \d+$') {
        Write-Output $line
    } elseif ($M01 -and $line -cmatch '^(PASS|FAIL) M01 ([a-z0-9-]+)$') {
        $name = $Matches[2]
        if ($name -notin ($expected + 'a13')) { continue }
        if ($Matches[1] -eq 'PASS') { $passed += $name } else { $failed += $name }
        Write-Output $line
    } elseif ($M01 -and $line -match '^M01 stopped at line \d+$') {
        Write-Output $line
    } elseif ($M01 -and $line -match '^A13 stopped: [\w :.-]+ at suite\.mjs line [\d?]+$') {
        Write-Output $line
    } elseif (!$M01 -and $line -match '^(PASS |FAIL |Map probe: |A13 stopped: )') {
        Write-Output ($line -split ' \{')[0]
    }
}
if (!$proc.WaitForExit((Get-RemainingMilliseconds))) { throw 'Emulator shutdown timed out.' }
$result = 'FAIL'
if ($proc.ExitCode -ne 0) { throw "Local A13 failed (exit $($proc.ExitCode))" }
if ($Preview -and ($previewFailed -or ($previewPassed -join ',') -ne ($previewExpected -join ','))) { throw 'Missing or failed preview verification.' }
if ($Settlement -and ($settlementFailed -or ($settlementPassed -join ',') -ne ($settlementExpected -join ','))) { throw 'Missing or failed settlement verification.' }
if (!$Preview -and !$Settlement -and !$Ownership -and !$summary) { throw 'No passing A13 summary received.' }
if ($Ownership -and ($ownFailed -or ($ownPassed -join ',') -ne ($ownExpected -join ','))) { throw 'Missing or failed ownership verification.' }
if (!$Cinema -and !$Preview -and !$Settlement -and $M01 -and (($passed -join ',') -ne ($expected -join ',') -or $failed.Count -ne 0 -or
    (!$Ownership -and $a13 -ne 'Checks: 35 Passed: 35 Failed: 0'))) { throw 'Missing or failed Stage 8H verification.' }
if ($M02 -and ($m02Failed -or ($m02Passed -join ',') -ne ($m02Expected -join ','))) {
    throw 'Missing or failed M02 verification.'
}
$result = 'PASS'
} finally {
    if (($M01 -or $R03 -or $Barrier) -and $proc -and !$proc.HasExited) {
        # Stop only this invocation's CLI and its descendants on timeout.
        & "$env:SystemRoot\System32\taskkill.exe" /PID $proc.Id /T /F 2>$null | Out-Null
    }
    if (!$Cinema -and $M01 -and !$M02 -and !$Ownership -and !$Settlement -and !$Preview) {
        $log = Join-Path $PSScriptRoot '..\..\DEVELOPMENT_LOG.md'
        $date = [DateTime]::UtcNow.ToString('yyyy-MM-dd HH:mm:ss')
        $record = @(
            '', "### Stage 8H local verification - $date UTC - $result", '',
            "- Chrome and emulator phases passed ($($passed.Count)/$($expected.Count)) $($passed -join ', ')",
            "- Failed phases ($($failed.Count)) $($failed -join ', ')",
            "- V02-A13 $a13.",
            "- firestore.m01.rules SHA-256 $hash", ''
        ) -join [Environment]::NewLine
        [IO.File]::AppendAllText($log, $record, [Text.UTF8Encoding]::new($false))
        Write-Output "Stage 8H $result"
    }
}
