# Run only on a fresh, disposable GitHub-hosted Windows VM. NSIS writes to HKCU.
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or $env:DCC_BUDDY_RUNNER_KIND -ne 'github-hosted') {
    throw 'Installed upgrades require a disposable GitHub-hosted Windows runner'
}
$productKey = 'HKCU:\Software\DCC-MCP\DCC Buddy'
if ((Get-Process -Name 'dcc-mcp-desktop' -ErrorAction SilentlyContinue) -or (Test-Path -LiteralPath $productKey) -or
    (Test-Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\DCC Buddy')) {
    throw 'Refusing to replace an existing installation'
}
$spec = Get-Content -Raw -LiteralPath 'upgrade-inputs.json' | ConvertFrom-Json
$targetConfig = Get-Content -Raw -LiteralPath 'src-tauri/tauri.conf.json' | ConvertFrom-Json
$targetDisplaysLanguageSelector = [bool]$targetConfig.bundle.windows.nsis.displayLanguageSelector
$root = Join-Path $env:RUNNER_TEMP ('buddy-upgrade-' + [Guid]::NewGuid().ToString('N'))
$install = Join-Path $root 'installed'
$data = Join-Path $root 'data'
$exe = Join-Path $install 'dcc-mcp-desktop.exe'
$ledger = Join-Path $data 'migrations/state-ledger.json'
New-Item -ItemType Directory -Path $data | Out-Null

function Get-FreeLoopbackPort {
    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
    try {
        $listener.Start()
        return $listener.LocalEndpoint.Port
    } finally { $listener.Stop() }
}

function Get-PayloadHash([string]$File) {
    return (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash.ToLowerInvariant()
}

function Install-VerifiedPackage([string]$Stage, $Package) {
    $setup = (Resolve-Path -LiteralPath (Join-Path $Stage $Package.name)).Path
    if ((Get-PayloadHash $setup) -cne $Package.sha256) { throw 'Installer changed after verification' }
    $payload = Join-Path $root $Stage
    # Compare the installed executable to the actual bytes inside the signed NSIS archive.
    $files = @('dcc-mcp-desktop.exe')
    if ($Stage -eq 'to' -and $spec.mode -eq 'candidate') {
        $config = Get-Content -Raw -LiteralPath 'src-tauri/tauri.conf.json' | ConvertFrom-Json
        $files += @($config.bundle.externalBin | ForEach-Object { [IO.Path]::GetFileName($_) + '.exe' })
        $files += 'dcc-assistant-web.zip'
    }
    & 7z e -y "-o$payload" $setup @files | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not inspect signed installer payload' }
    # Exactly the passive NSIS upgrade path used by the desktop updater. No /D override on upgrade.
    $arguments = if ($Stage -eq 'from') { "/S /D=$install" } else { '/P /UPDATE' }
    Write-Host "Running signed NSIS $Stage package $($Package.version)"
    $process = Start-Process -FilePath $setup -ArgumentList $arguments -PassThru -WindowStyle Hidden
    if (!$process.WaitForExit(180000)) {
        $languageDialog = $process.MainWindowTitle -eq 'Installer Language'
        if (!$process.HasExited) { $process.Kill($true) }
        throw "Installer timed out at $Stage (language prompt detected: $languageDialog)"
    }
    if ($process.ExitCode -ne 0) { throw "Installer failed at $Stage with exit code $($process.ExitCode)" }
    foreach ($name in $files) {
        if ((Get-PayloadHash (Join-Path $payload $name)) -cne (Get-PayloadHash (Join-Path $install $name))) {
            throw "Installed $name differs from the signed payload"
        }
    }
    $info = (Get-Item -LiteralPath $exe).VersionInfo
    if ($info.ProductVersion -cne $Package.version -or $info.ProductName -cne 'DCC Buddy') {
        throw 'Installed version or product does not match the updater package'
    }
    Write-Host "Verified installed payload for $($Package.version)"
}

function Test-InstalledStartup([string]$Stage, $Package) {
    $log = Join-Path $root "$Stage-startup.log"
    $env:DCC_MCP_DESKTOP_STARTUP_LOG = $log
    $env:DCC_MCP_DESKTOP_ISOLATED = '1'
    $env:DCC_BUDDY_HOME = $data
    $env:DCC_BUDDY_DATA_DIR = $data
    $env:CUEMESH_HOME = Join-Path $data 'CueMesh'
    $env:CUEMESH_AUTO_UPGRADE = 'off'
    $env:DCC_BUDDY_CUEMESH_PORT = Get-FreeLoopbackPort
    $env:DCC_MCP_GATEWAY_PORT = Get-FreeLoopbackPort
    $env:DCC_MCP_REMOTE_PORT = '0'
    $env:DCC_MCP_REGISTRY_DIR = Join-Path $data 'registry'
    $env:DCC_MCP_GATEWAY_ADMIN_DB = Join-Path $data 'gateway-admin.sqlite'
    $env:AGENT_BUDDY_ENDPOINT = '\\.\pipe\buddy-upgrade-' + [Guid]::NewGuid().ToString('N')
    $env:AGENT_BUDDY_HTTP_ADDR = '127.0.0.1:' + (Get-FreeLoopbackPort)
    $env:DCC_BUDDY_ENDPOINT = $env:AGENT_BUDDY_ENDPOINT
    $env:DCC_BUDDY_HTTP_ADDR = $env:AGENT_BUDDY_HTTP_ADDR
    $app = Start-Process -FilePath $exe -WorkingDirectory $install -WindowStyle Hidden -PassThru
    try {
        $deadline = [DateTime]::UtcNow.AddSeconds(90)
        $endpointFile = Join-Path $env:CUEMESH_HOME 'run/cuemesh.endpoint.json'
        $lastReport = ''
        do {
            $app.Refresh()
            if ($app.HasExited) { throw "Installed application exited early at $Stage" }
            $startup = [string](Get-Content -LiteralPath $log -Raw -ErrorAction SilentlyContinue)
            # A slow startup can reveal the progress surface first. The successful
            # React commit still reports timings in both paths. Error views never do.
            $committed = $startup -match 'main navigation entry_ms=\d+ origin_ms=\d+ render_ms=\d+ commit_ms=\d+'
            $shown = $startup -match 'main window revealed by frontend|main startup progress visible'
            $windowReady = $shown -and $app.MainWindowHandle -ne 0
            if ($startup -match 'main window revealed after frontend error|main window show failed|main window revealed by watchdog') {
                throw "Frontend failed or used recovery at $Stage"
            }
            $state = Get-Content -LiteralPath $ledger -Raw -ErrorAction SilentlyContinue | ConvertFrom-Json
            $settled = $state.lastAppVersion -ceq $Package.version -and !$state.pendingAppVersion -and !$state.pendingSidecars
            $endpoint = Get-Content -LiteralPath $endpointFile -Raw -ErrorAction SilentlyContinue | ConvertFrom-Json
            $bound = $endpoint.pid -eq $app.Id -and $endpoint.product -ceq 'CueMesh' -and
                $endpoint.bind -ceq "127.0.0.1:$env:DCC_BUDDY_CUEMESH_PORT"
            $report = "commit=$committed window=$windowReady ledger=$settled service=$bound"
            if ($report -ne $lastReport) {
                Write-Host "Installed startup $Stage $report"
                $lastReport = $report
            }
            if ($committed -and $windowReady -and $settled -and $bound) {
                if ($app.Path -ne $exe -or $state.firstInstalledVersion -cne $spec.from.version) {
                    throw 'Unexpected executable path or profile lineage'
                }
                $runtime = Invoke-RestMethod -Uri "http://$($endpoint.bind)/api/v1/runtime" -MaximumRedirection 0 -TimeoutSec 8
                if ($runtime.product -cne 'CueMesh' -or $runtime.api_version -cne 'v1') {
                    throw 'Unexpected service on the installed client endpoint'
                }
                return [ordered]@{
                    version = $state.lastAppVersion
                    firstVersion = $state.firstInstalledVersion
                    schema = $state.schemaVersion
                    installerSha256 = $Package.sha256
                    executableSha256 = Get-PayloadHash $exe
                    frontendCommitted = $true
                    serviceReady = $true
                }
            }
            Start-Sleep -Milliseconds 400
        } while ([DateTime]::UtcNow -lt $deadline)
        throw "No confirmed frontend startup and settled migration for $Stage"
    } finally {
        if (!$app.HasExited) { $app.Kill($true) }
        if (!$app.WaitForExit(15000)) { throw "Owned process did not exit at $Stage" }
    }
}

Install-VerifiedPackage 'from' $spec.from
$before = Test-InstalledStartup 'from' $spec.from
$key = Get-Item -LiteralPath $productKey
if ($key.GetValue('') -ne $install) { throw 'Unexpected registered install location' }
$languagePreference = $key.GetValue('Installer Language')
# Legacy releases prompt for a language even on /P when the original installation
# was silent. Exercise their normal, previously selected language. A target built
# with the selector enabled needs the same saved preference, even in candidate mode.
# A target with the selector disabled must upgrade with no saved language and no
# user interaction.
if (($spec.mode -eq 'published' -and [version]$spec.to.version -le [version]'0.1.19') -or $targetDisplaysLanguageSelector) {
    if (!$languagePreference) {
        New-ItemProperty -LiteralPath $productKey -Name 'Installer Language' -PropertyType String -Value '1033' | Out-Null
    }
    $languageState = if ($targetDisplaysLanguageSelector) { 'saved-target-config' } else { 'saved' }
} else {
    if ($null -ne $languagePreference) {
        Remove-ItemProperty -LiteralPath $productKey -Name 'Installer Language'
    }
    $languageState = 'absent'
}
Write-Host "Confirmed startup of $($before.version). Testing passive upgrade with installer language $languageState."
$preference = Join-Path $data 'preferences.json'
$marker = [Guid]::NewGuid().ToString('N')
@{ locale = 'en-US'; upgradeProbe = $marker } | ConvertTo-Json | Set-Content -LiteralPath $preference -Encoding utf8NoBOM
Install-VerifiedPackage 'to' $spec.to
$after = Test-InstalledStartup 'to' $spec.to
$preserved = Get-Content -LiteralPath $preference -Raw | ConvertFrom-Json
if ($preserved.upgradeProbe -cne $marker -or $preserved.locale -cne 'en-US' -or
    $after.schema -lt $before.schema -or $after.executableSha256 -eq $before.executableSha256) {
    throw 'Upgrade did not preserve preferences, advance the executable or maintain the schema'
}
[ordered]@{
    mode = $spec.mode
    source = $env:DCC_BUDDY_SOURCE_COMMIT
    from = $before
    to = $after
    preferencesPreserved = $true
    installerLanguage = $languageState
    installerMode = 'NSIS /P /UPDATE'
} | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath 'installed-upgrade.json' -Encoding utf8NoBOM
"installer_sha256=$($after.installerSha256)" | Add-Content -LiteralPath $env:GITHUB_OUTPUT
Write-Output "Verified installed DCC Buddy $($before.version) -> $($after.version)"
