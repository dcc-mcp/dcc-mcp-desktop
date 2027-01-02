# Receipt fields are an allowlist; startup text and exception messages never leave the runner.
function New-UpgradeStageDiagnostic($Package) {
    [ordered]@{
        version = if ([string]$Package.version -cmatch '^(?:0|[1-9]\d{0,19})(?:\.(?:0|[1-9]\d{0,19})){2}$') { $Package.version } else { $null }
        installerSha256 = if ([string]$Package.sha256 -cmatch '^[0-9a-f]{64}$') { $Package.sha256 } else { $null }
        payloadVerified = $false
        executableSha256 = $null
        installStartedAtUtc = $null
        installVerifiedAtUtc = $null
        startupStartedAtUtc = $null
        frontendObservedAtUtc = $null
        runtimeObservedAtUtc = $null
        startupPhase = $null
        frontendErrorKind = $null
        frontendMarker = $null
        readiness = [ordered]@{
            frontendCommitted = $null
            windowReady = $null
            ledgerSettled = $null
            serviceBound = $null
            runtimeVerified = $null
        }
        processExited = $null
    }
}

function New-UpgradeDiagnosticReceipt($Spec, [string]$SourceCommit) {
    [ordered]@{
        schemaVersion = 1
        mode = if ($Spec.mode -cin @('published', 'candidate')) { $Spec.mode } else { $null }
        sourceCommit = if ($SourceCommit -cmatch '^[0-9a-f]{40}$') { $SourceCommit } else { $null }
        outcome = 'failed'
        phase = 'preflight'
        errorKind = $null
        startedAtUtc = [DateTime]::UtcNow.ToString('o')
        completedAtUtc = $null
        from = New-UpgradeStageDiagnostic $Spec.from
        to = New-UpgradeStageDiagnostic $Spec.to
    }
}

function Update-UpgradeFrontendEvidence($Receipt, [string]$Stage, [string]$Startup, [scriptblock]$WindowPresent) {
    $probe = $Receipt[$Stage]
    $probe.frontendObservedAtUtc = [DateTime]::UtcNow.ToString('o')
    # Preserve the existing readiness and recovery predicates.
    $probe.readiness.frontendCommitted = $Startup -match 'main navigation entry_ms=\d+ origin_ms=\d+ render_ms=\d+ commit_ms=\d+'
    $probe.readiness.windowReady = ($Startup -match 'main window revealed by frontend|main startup progress visible') -and (& $WindowPresent)
    $phases = [regex]::Matches($Startup, '(?m)^startup_phase=(electing|profile_open|setup_entered|window_configured|gateway_starting|buddy_starting|cuemesh_starting|window_revealed|ready|window_watchdog|failed)\r?$')
    if ($phases.Count) { $probe.startupPhase = $phases[$phases.Count - 1].Groups[1].Value }
    $failure = [regex]::Match($Startup, 'main window revealed after frontend error|main window show failed|main window revealed by watchdog', [Text.RegularExpressions.RegexOptions]::IgnoreCase)
    if ($failure.Success) {
        $probe.frontendMarker = $failure.Value.ToLowerInvariant()
        $probe.frontendErrorKind = switch ($failure.Value.ToLowerInvariant()) {
            'main window revealed after frontend error' { 'frontend-error' }
            'main window show failed' { 'window-show-failed' }
            'main window revealed by watchdog' { 'window-watchdog' }
        }
        $Receipt.errorKind = $probe.frontendErrorKind
        throw "Frontend failed or used recovery at $Stage"
    }
}

function Write-UpgradeDiagnosticReceipt($Receipt, [string]$Path) {
    if ($Receipt.outcome -eq 'failed' -and !$Receipt.errorKind) {
        $Receipt.errorKind = 'qualification-failed'
    }
    $Receipt.completedAtUtc = [DateTime]::UtcNow.ToString('o')
    $Receipt | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $Path -Encoding utf8NoBOM
}
