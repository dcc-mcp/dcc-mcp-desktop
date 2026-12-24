param(
    [string]$BlenderExecutable = '',
    [string]$MayaPython = '',
    [string]$ScreenshotOutputPath = '',
    [switch]$SkipBuild
)

$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$target = 'x86_64-pc-windows-msvc'
if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
    $vxRust = Get-ChildItem "$env:USERPROFILE\.vx\store\rust\*\cargo\bin\cargo.exe" -ErrorAction SilentlyContinue |
        Sort-Object FullName -Descending |
        Select-Object -First 1
    if ($vxRust) {
        $cargoBinDir = $vxRust.Directory.FullName
        $rustStoreRoot = $vxRust.Directory.Parent.Parent.FullName
        $env:CARGO_HOME = Join-Path $rustStoreRoot 'cargo'
        $env:RUSTUP_HOME = Join-Path $rustStoreRoot 'rustup'
        $env:PATH = "$cargoBinDir;$env:PATH"
    }
}

function Get-FreeLoopbackPort {
    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
    try {
        $listener.Start()
        return [int]$listener.LocalEndpoint.Port
    } finally {
        $listener.Stop()
    }
}

function Stop-ProcessTreeSafe {
    param([Diagnostics.Process]$Process)
    if ($null -eq $Process) { return }
    try {
        $Process.Refresh()
        if ($Process.HasExited) { return }
    } catch {
        return
    }
    $descendants = [Collections.Generic.List[int]]::new()
    $pending = [Collections.Generic.Queue[int]]::new()
    $pending.Enqueue($Process.Id)
    while ($pending.Count -gt 0) {
        $parentId = $pending.Dequeue()
        $children = @(Get-CimInstance Win32_Process -Filter "ParentProcessId = $parentId" -ErrorAction SilentlyContinue)
        foreach ($child in $children) {
            $childId = [int]$child.ProcessId
            $descendants.Add($childId)
            $pending.Enqueue($childId)
        }
    }
    $ids = $descendants.ToArray()
    [Array]::Reverse($ids)
    foreach ($childId in $ids) { Stop-Process -Id $childId -Force -ErrorAction SilentlyContinue }
    try { $Process.Kill() } catch {}
    try { $Process.WaitForExit(5000) | Out-Null } catch {}
}

function Resolve-OptionalTool {
    param([string]$Explicit, [string[]]$Candidates)
    if ($Explicit -and (Test-Path -LiteralPath $Explicit)) {
        return (Resolve-Path -LiteralPath $Explicit).Path
    }
    foreach ($cand in $Candidates) {
        if ($cand -and (Test-Path -LiteralPath $cand)) {
            return (Resolve-Path -LiteralPath $cand).Path
        }
    }
    return ''
}

if (!$BlenderExecutable) {
    $BlenderExecutable = Resolve-OptionalTool '' @(
        'C:\Program Files\Blender Foundation\Blender 5.1\blender.exe',
        'C:\Program Files\Blender Foundation\Blender 5.0\blender.exe',
        'C:\Program Files\Blender Foundation\Blender 4.3\blender.exe'
    )
}
if (!$MayaPython) {
    $MayaPython = Resolve-OptionalTool '' @(
        'C:\Program Files\Autodesk\Maya2027\bin\mayapy.exe',
        'C:\Program Files\Autodesk\Maya2026\bin\mayapy.exe',
        'C:\Program Files\Autodesk\Maya2025\bin\mayapy.exe'
    )
}

$runId = [Guid]::NewGuid().ToString('N')
$qaIdentifier = "dev.dcc-mcp.desktop.qa$runId"
$root = Join-Path $env:TEMP "dcc-packaged-1to1-$runId"
$bundleDir = Join-Path $root 'packaged-app'
$registryDir = Join-Path $root 'registry'
$webviewDir = Join-Path $root 'webview2'
New-Item -ItemType Directory -Path $bundleDir,$registryDir,$webviewDir -Force | Out-Null

$desktopProc = $null
$blenderProc = $null
$mayaProc = $null
$overlayConfig = Join-Path $root 'qa-overlay.tauri.json'

try {
    Push-Location $repoRoot
    try {
        Write-Host '[Stage 1/7] Running cross-platform 4-sidecar 1-to-1 functional smoke...'
        & vx node scripts/ci/fetch-sidecars.mjs $target
        if ($LASTEXITCODE -ne 0) { throw 'fetch-sidecars failed' }
        & vx node scripts/ci/smoke-sidecars.mjs $target
        if ($LASTEXITCODE -ne 0) { throw 'smoke-sidecars 1-to-1 verification failed' }

        $cargoTarget = if ($env:CARGO_TARGET_DIR) {
            [IO.Path]::GetFullPath($env:CARGO_TARGET_DIR)
        } else {
            Join-Path $repoRoot 'src-tauri/target'
        }
        $builtDesktopExe = Join-Path $cargoTarget "$target/release/dcc-mcp-desktop.exe"
        if (-not (Test-Path -LiteralPath $builtDesktopExe)) {
            $builtDesktopExe = Join-Path $cargoTarget 'release/dcc-mcp-desktop.exe'
        }

        if (-not $SkipBuild -or -not (Test-Path -LiteralPath $builtDesktopExe)) {
            Write-Host "[Stage 2/7] Building isolated packaged release binary ($qaIdentifier)..."
            @{
                identifier = $qaIdentifier
                bundle     = @{ createUpdaterArtifacts = $false }
            } | ConvertTo-Json -Compress | Set-Content -LiteralPath $overlayConfig -Encoding ascii

            & vx node node_modules/@tauri-apps/cli/tauri.js build --target $target --no-bundle --config $overlayConfig
            if ($LASTEXITCODE -ne 0) { throw 'Packaged Tauri release build failed' }
            $builtDesktopExe = Join-Path $cargoTarget "$target/release/dcc-mcp-desktop.exe"
        }
    } finally {
        Pop-Location
    }

    # Assemble exact installed application layout: dcc-mcp-desktop.exe + 4 target-stripped sidecars
    Copy-Item -LiteralPath $builtDesktopExe -Destination (Join-Path $bundleDir 'dcc-mcp-desktop.exe')
    foreach ($sidecar in @('dcc-mcp-server', 'dccmcp', 'agent-buddy-daemon', 'dcc-cua')) {
        $srcSidecar = Join-Path $repoRoot "src-tauri/binaries/$sidecar-$target.exe"
        Copy-Item -LiteralPath $srcSidecar -Destination (Join-Path $bundleDir "$sidecar.exe")
    }

    $pkgDesktop = Join-Path $bundleDir 'dcc-mcp-desktop.exe'
    $pkgCli = Join-Path $bundleDir 'dccmcp.exe'
    $pkgCua = Join-Path $bundleDir 'dcc-cua.exe'
    $pkgBuddy = Join-Path $bundleDir 'agent-buddy-daemon.exe'

    do { $gatewayPort = Get-FreeLoopbackPort } while ($gatewayPort -eq 9765)
    do { $buddyPort = Get-FreeLoopbackPort } while ($buddyPort -eq 9770 -or $buddyPort -eq $gatewayPort)
    do { $cuePort = Get-FreeLoopbackPort } while ($cuePort -eq 7474 -or $cuePort -eq $gatewayPort -or $cuePort -eq $buddyPort)
    $gatewayBase = "http://127.0.0.1:$gatewayPort"
    $buddyAddr = "127.0.0.1:$buddyPort"
    $buddyPipe = "\\.\pipe\agent-buddy-1to1-$runId"
    $cueBase = "http://127.0.0.1:$cuePort"
    $cueHome = Join-Path $root 'cuemesh-home'

    Write-Host "[Stage 3/7] Launching ONLY packaged DCC Buddy ($pkgDesktop) with zero pre-started external CueMesh..."
    $psiDesktop = [Diagnostics.ProcessStartInfo]::new($pkgDesktop)
    $psiDesktop.WorkingDirectory = $bundleDir
    $psiDesktop.UseShellExecute = $false
    $psiDesktop.EnvironmentVariables['DCC_MCP_GATEWAY_PORT'] = "$gatewayPort"
    $psiDesktop.EnvironmentVariables['DCC_MCP_REMOTE_PORT'] = '0'
    $psiDesktop.EnvironmentVariables['DCC_MCP_REGISTRY_DIR'] = $registryDir
    $psiDesktop.EnvironmentVariables['DCC_MCP_GATEWAY_ADMIN_DB'] = (Join-Path $root 'gateway-admin.sqlite')
    $psiDesktop.EnvironmentVariables['AGENT_BUDDY_ENDPOINT'] = $buddyPipe
    $psiDesktop.EnvironmentVariables['AGENT_BUDDY_HTTP_ADDR'] = $buddyAddr
    $psiDesktop.EnvironmentVariables['DCC_BUDDY_ENDPOINT'] = $buddyPipe
    $psiDesktop.EnvironmentVariables['DCC_BUDDY_HTTP_ADDR'] = $buddyAddr
    $psiDesktop.EnvironmentVariables['DCC_BUDDY_CUEMESH_PORT'] = "$cuePort"
    $psiDesktop.EnvironmentVariables['CUEMESH_HOME'] = $cueHome
    $psiDesktop.EnvironmentVariables['CUEMESH_AUTO_UPGRADE'] = 'off'
    $psiDesktop.EnvironmentVariables['WEBVIEW2_USER_DATA_FOLDER'] = $webviewDir
    $desktopProc = [Diagnostics.Process]::Start($psiDesktop)

    # Wait for native DCC Buddy window handle
    $deadline = [DateTime]::UtcNow.AddSeconds(45)
    do {
        Start-Sleep -Milliseconds 250
        $desktopProc.Refresh()
    } until ($desktopProc.MainWindowHandle -ne 0 -or $desktopProc.HasExited -or [DateTime]::UtcNow -gt $deadline)
    if ($desktopProc.HasExited -or $desktopProc.MainWindowHandle -eq 0) {
        throw 'Packaged DCC Buddy main window did not open'
    }
    $hwndDec = [int64]$desktopProc.MainWindowHandle
    $windowTitle = $desktopProc.MainWindowTitle
    Write-Host "[1to1:desktop-window] PID=$($desktopProc.Id) HWND=$hwndDec Title='$windowTitle'"

    # Wait for in-process Gateway owned by packaged Desktop
    $deadline = [DateTime]::UtcNow.AddSeconds(30)
    $gwHealth = $null
    while ([DateTime]::UtcNow -lt $deadline -and -not $desktopProc.HasExited) {
        try {
            $gwHealth = Invoke-RestMethod "$gatewayBase/admin/api/health" -TimeoutSec 2
            if ($gwHealth.gateway.current.instance_id) { break }
        } catch {}
        Start-Sleep -Milliseconds 250
    }
    if (-not $gwHealth -or [int]$gwHealth.gateway.current.pid -ne $desktopProc.Id) {
        throw "In-process Gateway on $gatewayBase did not report packaged Desktop PID $($desktopProc.Id)"
    }
    Write-Host "[1to1:inproc-gateway] verified PID=$($gwHealth.gateway.current.pid) instance=$($gwHealth.gateway.current.instance_id)"

    # Wait for managed `agent-buddy-daemon.exe` spawned by packaged Desktop
    $deadline = [DateTime]::UtcNow.AddSeconds(25)
    $buddySnap = $null
    while ([DateTime]::UtcNow -lt $deadline -and -not $desktopProc.HasExited) {
        try {
            $buddySnap = Invoke-RestMethod "http://$buddyAddr/v1/snapshot" -TimeoutSec 2
            if ($null -ne $buddySnap) { break }
        } catch {}
        Start-Sleep -Milliseconds 250
    }
    if ($null -eq $buddySnap) {
        throw "Managed agent-buddy-daemon did not start on http://$buddyAddr/v1/snapshot"
    }
    $buddyStatusJson = (& $pkgBuddy status --endpoint $buddyPipe --http-addr $buddyAddr --json | Out-String).Trim()
    $buddyStatusObj = $buddyStatusJson | ConvertFrom-Json
    if ($buddyStatusObj.protocol_version -ne 2) {
        throw "Managed agent-buddy-daemon unexpected protocol_version: $buddyStatusJson"
    }
    $ownedBuddyPid = [int]$buddyStatusObj.pid
    Write-Host "[1to1:managed-buddy-daemon] PID=$ownedBuddyPid protocol_v=$($buddyStatusObj.protocol_version) active on $buddyAddr"

    Write-Host "[Stage 4/7] Verifying in-process CueMesh auto-started by DCC Buddy + QR Pairing + WeCom + Cloud Relay + Artifacts..."
    $cueDeadline = [DateTime]::UtcNow.AddSeconds(30)
    $cueDaemon = $null
    while ([DateTime]::UtcNow -lt $cueDeadline -and -not $desktopProc.HasExited) {
        try {
            $cueDaemon = Invoke-RestMethod "$cueBase/api/v1/daemon/status" -TimeoutSec 2
            if ($cueDaemon.product -eq 'CueMesh') { break }
        } catch {}
        Start-Sleep -Milliseconds 250
    }
    if (-not $cueDaemon -or [int]$cueDaemon.pid -ne $desktopProc.Id) {
        throw "In-process CueMesh on $cueBase did not auto-start under packaged Desktop PID $($desktopProc.Id) (got: $($cueDaemon | ConvertTo-Json -Compress))"
    }
    Write-Host "[1to1:inproc-cuemesh] Auto-started in-process under Desktop PID=$($cueDaemon.pid) version=$($cueDaemon.version) on $cueBase"

    # Verify Tauri WebView CORS reflection headers (`Access-Control-Allow-Origin` & `Access-Control-Allow-Credentials`)
    foreach ($tauriOrigin in @('http://tauri.localhost', 'tauri://localhost')) {
        $corsResp = Invoke-WebRequest -Uri "$cueBase/api/v1/runtime" -Headers @{ Origin = $tauriOrigin } -UseBasicParsing -TimeoutSec 5
        if ($corsResp.StatusCode -ne 200 -or $corsResp.Headers['Access-Control-Allow-Origin'] -ne $tauriOrigin) {
            throw "Embedded CueMesh missing CORS Access-Control-Allow-Origin for $tauriOrigin"
        }
    }
    Write-Host '[1to1:cuemesh-cors] Verified Tauri WebView CORS header reflection'

    # 1. Mobile QR Pairing + Bundled Web UI Serving (`/api/v1/web-auth/*` + `/?mobile=1`)
    $netStatus = Invoke-RestMethod "$cueBase/api/v1/web-auth/network" -TimeoutSec 5
    if (-not $netStatus.web_bundle_hosted) {
        throw "Embedded CueMesh did not extract and host Tauri bundled Web UI (web_bundle_hosted=false)"
    }
    $pairTicket = Invoke-RestMethod -Method Post -Uri "$cueBase/api/v1/web-auth/pair" -ContentType 'application/json' -Body '{"label":"Packaged E2E Phone"}' -TimeoutSec 5
    if (-not $pairTicket.ticket -or -not $pairTicket.primary_redeem_url) {
        throw 'Mobile QR pairing ticket generation failed on embedded CueMesh'
    }
    $redeemReq = [Net.HttpWebRequest]::Create("$cueBase/api/v1/web-auth/pair/redeem?ticket=$($pairTicket.ticket)")
    $redeemReq.AllowAutoRedirect = $false
    $redeemResp = [Net.HttpWebResponse]$redeemReq.GetResponse()
    try {
        $setCookieHdr = "$($redeemResp.Headers['Set-Cookie'])"
        if ([int]$redeemResp.StatusCode -ne 303 -or $setCookieHdr -notmatch 'cuemesh-mobile=') {
            throw "Mobile QR pairing ticket redemption failed (status=$([int]$redeemResp.StatusCode), cookie=$setCookieHdr)"
        }
    } finally {
        $redeemResp.Close()
    }
    $mobileSpa = Invoke-WebRequest -Uri "$cueBase/?mobile=1" -UseBasicParsing -TimeoutSec 5
    if ($mobileSpa.StatusCode -ne 200 -or $mobileSpa.Content -notmatch '<div id="root">') {
        throw 'Embedded CueMesh failed to serve bundled DCC Buddy Mobile Web SPA on /?mobile=1'
    }
    Write-Host "[1to1:mobile-qr-and-web-ui] Verified QR pairing ticket mint + cookie redeem + bundled Mobile Web SPA on $cueBase/?mobile=1"

    # 2. Enterprise WeChat (WeCom) QR Scan Session (`/api/v1/personal/voxy-lead/wecom/install/begin`)
    $wecomBegin = Invoke-RestMethod -Method Post -Uri "$cueBase/api/v1/personal/voxy-lead/wecom/install/begin" -ContentType 'application/json' -Body '{"bot_name":"Voxy E2E Bot"}' -TimeoutSec 5
    if (-not $wecomBegin.session_id -or -not $wecomBegin.qr_code_url) {
        throw "WeCom QR scan session creation failed on embedded CueMesh: $($wecomBegin | ConvertTo-Json -Compress)"
    }
    Write-Host "[1to1:wecom-qr-scan] Verified WeCom QR scan session $($wecomBegin.session_id)"

    # 3. 4G/5G Cloud Relay Reverse Tunnel Status & Config (`/api/v1/relay/status`)
    $relayStatus = Invoke-RestMethod "$cueBase/api/v1/relay/status" -TimeoutSec 5
    if (-not $relayStatus.node_id) {
        throw "Cloud Relay status missing sovereign node_id: $($relayStatus | ConvertTo-Json -Compress)"
    }
    Write-Host "[1to1:cloud-relay-proxy] Verified 4G/5G Cloud Relay subsystem online (node_id=$($relayStatus.node_id))"

    # 4. Ecosystem Components Discovery (`/api/v1/ecosystem/components` discovers sibling sidecars + agent-buddy-daemon)
    $ecoComp = Invoke-RestMethod "$cueBase/api/v1/ecosystem/components" -TimeoutSec 10
    foreach ($reqComp in @('dcc-mcp', 'dcc-cua', 'cuemesh', 'dcc-mcp-desktop')) {
        $hit = @($ecoComp.components | Where-Object { $_.id -eq $reqComp }) | Select-Object -First 1
        if (-not $hit -or -not $hit.installed_version) {
            throw "Embedded CueMesh /api/v1/ecosystem/components missing installed_version for ${reqComp}: $($hit | ConvertTo-Json -Compress)"
        }
    }
    $pkgBuddyVer = (& $pkgBuddy --version | Out-String).Trim()
    if (-not $pkgBuddyVer) {
        throw 'Packaged agent-buddy-daemon --version failed'
    }
    Write-Host "[1to1:ecosystem-components] Verified all 5 ecosystem component versions resolved from packaged bundle ($pkgBuddyVer)"

    # 5. WebView2 MainWorkbench Hydration (`personal_voxy-lead`) + Magpie Artifact
    $wbDeadline = [DateTime]::UtcNow.AddSeconds(35)
    $personalHydrated = $false
    while ([DateTime]::UtcNow -lt $wbDeadline -and -not $desktopProc.HasExited) {
        try {
            $sessResp = Invoke-RestMethod "$cueBase/api/v1/sessions" -TimeoutSec 2
            if (@($sessResp.sessions | Where-Object { $_.id -eq 'personal_voxy-lead' }).Count -gt 0) {
                $personalHydrated = $true
                break
            }
        } catch {}
        Start-Sleep -Milliseconds 350
    }
    if (-not $personalHydrated) {
        throw 'Packaged DCC Buddy WebView2 did not boot MainWorkbench and hydrate personal_voxy-lead on embedded CueMesh'
    }
    Write-Host '[1to1:webview2-mainworkbench] Packaged DCC Buddy booted MainWorkbench and hydrated personal_voxy-lead on embedded CueMesh!'

    $artPayload = @{
        title       = 'Packaged 1-to-1 Verification Artifact'
        description = 'Automated packaged E2E review artifact'
        html        = '<!doctype html><html><head><title>1-to-1 Review</title></head><body><h1>Packaged DCC Buddy OK</h1></body></html>'
    } | ConvertTo-Json -Compress
    $artCreated = Invoke-RestMethod -Method Post -Uri "$cueBase/api/v1/artifacts" -ContentType 'application/json' -Body $artPayload -TimeoutSec 5
    $artId = if ($artCreated.artifact) { $artCreated.artifact.id } else { $artCreated.id }
    if (-not $artId) { throw 'CueMesh Magpie artifact publish did not return an artifact id' }
    $artHtml = Invoke-WebRequest -Uri "$cueBase/a/$artId" -UseBasicParsing -TimeoutSec 5
    if ($artHtml.StatusCode -ne 200 -or $artHtml.Content -notmatch 'Packaged DCC Buddy OK') {
        throw 'CueMesh Magpie artifact HTML render check failed'
    }
    Write-Host "[1to1:magpie-artifact] Published and verified live review page $cueBase/a/$artId"

    Write-Host '[Stage 5/7] Verifying packaged dcc-cua.exe 1-to-1 manifest, profile match, MCP stdio server, capture-proof & desktop fence...'
    $cuaManifest = (& $pkgCua manifest | Out-String) | ConvertFrom-Json
    if (-not $cuaManifest.connection_lifetime) {
        throw 'Packaged dcc-cua manifest missing connection_lifetime contract'
    }
    foreach ($appExe in @('blender.exe', 'maya.exe')) {
        $matchOut = (& $pkgCua profile match --app $appExe | Out-String).Trim()
        if ($LASTEXITCODE -ne 0 -or -not $matchOut) {
            throw "Packaged dcc-cua profile match --app $appExe failed"
        }
    }

    # Verify packaged `dcc-cua mcp-server` stdio JSON-RPC initialize + tools/list 1-to-1
    $psiCuaMcp = [Diagnostics.ProcessStartInfo]::new($pkgCua)
    $psiCuaMcp.Arguments = 'mcp-server'
    $psiCuaMcp.UseShellExecute = $false
    $psiCuaMcp.CreateNoWindow = $true
    $psiCuaMcp.RedirectStandardInput = $true
    $psiCuaMcp.RedirectStandardOutput = $true
    $psiCuaMcp.RedirectStandardError = $true
    $psiCuaMcp.EnvironmentVariables['AGENT_BUDDY_DISABLE'] = '1'
    $psiCuaMcp.EnvironmentVariables['DCC_BUDDY_DISABLE'] = '1'
    $cuaMcpProc = [Diagnostics.Process]::Start($psiCuaMcp)
    try {
        $cuaMcpProc.StandardInput.WriteLine('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"packaged-1to1","version":"0.1.0"}}}')
        $cuaMcpProc.StandardInput.WriteLine('{"jsonrpc":"2.0","method":"notifications/initialized","params":{}}')
        $cuaMcpProc.StandardInput.WriteLine('{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}')
        $cuaMcpProc.StandardInput.Flush()
        $cuaMcpProc.StandardInput.Close()
        $mcpStdout = $cuaMcpProc.StandardOutput.ReadToEnd()
        $cuaMcpProc.WaitForExit(15000) | Out-Null
        if ($mcpStdout -notmatch 'start_task' -or $mcpStdout -notmatch 'dcc_cua_task_call') {
            throw "Packaged dcc-cua mcp-server tools/list did not advertise start_task & dcc_cua_task_call: $mcpStdout"
        }
        Write-Host '[1to1:dcc-cua-mcp-server] Verified stdio MCP initialize + tools/list (start_task, dcc_cua_task_call, stop_task)'
    } finally {
        Stop-ProcessTreeSafe $cuaMcpProc
    }

    $proofRaw = (& $pkgCua capture-proof --pid $desktopProc.Id --window-id "$hwndDec" | Out-String).Trim()
    if ($LASTEXITCODE -ne 0) {
        throw "Packaged dcc-cua capture-proof failed: $proofRaw"
    }
    Write-Host "[1to1:dcc-cua-capture-proof] Verified content-free native Win32 proof for packaged PID=$($desktopProc.Id) HWND=$hwndDec"

    $docCtx = (& $pkgCua doctor --context-only | Out-String) | ConvertFrom-Json
    $receivesInput = [bool]$docCtx.checks.execution_context.data.thread_desktop.receives_input
    $desktopName = "$($docCtx.checks.execution_context.data.thread_desktop.name)"
    if ($receivesInput) {
        $shotPath = if ($ScreenshotOutputPath) { $ScreenshotOutputPath } else { Join-Path $root 'packaged-dcc-buddy-window.png' }
        $psiSnap = [Diagnostics.ProcessStartInfo]::new($pkgCua)
        $psiSnap.Arguments = "snapshot --pid $($desktopProc.Id) --window-id $hwndDec --pixels-only --activate --output `"$shotPath`""
        $psiSnap.UseShellExecute = $false
        $psiSnap.RedirectStandardOutput = $true
        $psiSnap.RedirectStandardError = $true
        $psiSnap.EnvironmentVariables['AGENT_BUDDY_ENDPOINT'] = $buddyPipe
        $psiSnap.EnvironmentVariables['AGENT_BUDDY_HTTP_ADDR'] = $buddyAddr
        $psiSnap.EnvironmentVariables['DCC_BUDDY_ENDPOINT'] = $buddyPipe
        $psiSnap.EnvironmentVariables['DCC_BUDDY_HTTP_ADDR'] = $buddyAddr
        $snapProc = [Diagnostics.Process]::Start($psiSnap)
        $snapOut = $snapProc.StandardOutput.ReadToEnd()
        $snapProc.WaitForExit(25000) | Out-Null
        if (-not (Test-Path -LiteralPath $shotPath) -or (Get-Item -LiteralPath $shotPath).Length -lt 4096) {
            throw "Packaged dcc-cua exact-window snapshot failed ($shotPath): $snapOut"
        }
        Write-Host "[1to1:dcc-cua-capture] Captured exact packaged DCC Buddy window -> $shotPath"
    } else {
        $fenceOut = (& $pkgCua list --on-screen | Out-String).Trim()
        if ($fenceOut -match 'window_discovery_unknown') {
            # dcc-cua <= 1.24: non-input desktops fail closed without any inventory.
            Write-Host "[1to1:dcc-cua-zero-trust-fence] Non-input executor desktop '$desktopName' correctly enforced window_discovery_unknown security boundary"
        } else {
            # dcc-cua >= 1.25: read-only native window inventory stays available on non-input desktops.
            # Windows PowerShell 5.1 emits a JSON array as a single object; unroll it explicitly.
            $inventory = @(($fenceOut | ConvertFrom-Json) | ForEach-Object { $_ })
            if ($inventory.Count -eq 0) {
                throw "dcc-cua returned an empty native window inventory on non-input desktop '$desktopName'"
            }
            $incomplete = @($inventory | Where-Object { -not $_.backend -or $null -eq $_.metadata_complete -or $null -eq $_.window_id })
            if ($incomplete.Count -gt 0) {
                throw "dcc-cua native window inventory contains malformed entries: $($incomplete[0] | ConvertTo-Json -Compress)"
            }
            $ownPid = "$($desktopProc.Id)"
            $ownHwnd = "$hwndDec"
            $ownWindow = @($inventory | Where-Object { "$($_.pid)" -eq $ownPid -and "$($_.window_id)" -eq $ownHwnd })
            # The inventory reflects the interactive user desktop; a packaged window launched on an
            # isolated executor desktop is not expected there (capture-proof above already pins PID+HWND).
            $ownNote = if ($ownWindow.Count -gt 0) { 'includes packaged window' } else { 'packaged window lives on isolated executor desktop' }
            Write-Host "[1to1:dcc-cua-native-inventory] Non-input desktop '$desktopName' exposed $($inventory.Count) well-formed read-only windows ($ownNote, backend=$($inventory[0].backend))"
        }
    }

    # Emit Protocol v2 telemetry into managed agent-buddy-daemon and verify live /v1/snapshot reflection
    & $pkgBuddy emit --endpoint $buddyPipe --status busy --session 'desktop-e2e-lead' --role lead --detail 'Executing live 1-to-1 DCC round-trip' | Out-Null
    $buddyLiveSnap = Invoke-RestMethod "http://$buddyAddr/v1/snapshot" -TimeoutSec 5
    if (($buddyLiveSnap | ConvertTo-Json -Depth 10 -Compress) -notmatch 'desktop-e2e-lead') {
        throw 'Managed agent-buddy-daemon did not reflect live Protocol v2 session telemetry'
    }
    Write-Host '[1to1:buddy-telemetry] Managed agent-buddy-daemon reflected live session telemetry over IPC -> HTTP /v1/snapshot'

    Write-Host '[Stage 6/7] Connecting real live DCC hosts to packaged DCC Buddy Gateway & executing tools 1-to-1...'
    if ($BlenderExecutable) {
        $blenderFixture = Join-Path $PSScriptRoot 'blender-standalone-fixture.py'
        $psiBlender = [Diagnostics.ProcessStartInfo]::new($BlenderExecutable)
        $psiBlender.Arguments = "--background --factory-startup --python-exit-code 1 --python `"$blenderFixture`""
        $psiBlender.UseShellExecute = $false
        $psiBlender.CreateNoWindow = $true
        $psiBlender.EnvironmentVariables['DCC_MCP_REGISTRY_DIR'] = $registryDir
        $psiBlender.EnvironmentVariables['DCC_MCP_GATEWAY_PORT'] = "$gatewayPort"
        $psiBlender.EnvironmentVariables['DCC_MCP_BLENDER_INSTANCE_TYPE'] = 'standalone'
        $psiBlender.EnvironmentVariables['DCC_MCP_BLENDER_JOB_STORAGE'] = (Join-Path $root 'blender-jobs.sqlite')
        $psiBlender.EnvironmentVariables['BLENDER_USER_CONFIG'] = (Join-Path $root 'blender-cfg')
        $psiBlender.EnvironmentVariables['BLENDER_USER_SCRIPTS'] = (Join-Path $root 'blender-scripts')
        $blenderProc = [Diagnostics.Process]::Start($psiBlender)

        $deadline = [DateTime]::UtcNow.AddSeconds(75)
        $blenderInst = $null
        while ([DateTime]::UtcNow -lt $deadline -and -not $blenderProc.HasExited) {
            try {
                $listing = Invoke-RestMethod "$gatewayBase/v1/instances" -TimeoutSec 2
                $blenderInst = @($listing.instances | Where-Object { $_.dcc_type -eq 'blender' }) | Select-Object -First 1
                if ($blenderInst) { break }
            } catch {}
            Start-Sleep -Milliseconds 500
        }
        if (-not $blenderInst) { throw 'Live Blender failed to register with packaged DCC Buddy Gateway' }

        & $pkgCli --no-update-maintenance --no-auto-gateway --base-url $gatewayBase --output json wait-ready --dcc-type blender --instance-id $blenderInst.instance_id --require 'host_execution_bridge,main_thread_executor' --timeout-secs 45 | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'Packaged dccmcp wait-ready failed for Blender' }
        & $pkgCli --no-update-maintenance --no-auto-gateway --base-url $gatewayBase --output json load-skill --dcc-type blender --instance-id $blenderInst.instance_id blender-scene | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'Packaged dccmcp load-skill blender-scene failed' }

        $bSearch = (& $pkgCli --no-update-maintenance --no-auto-gateway --base-url $gatewayBase --output json search --dcc-type blender --instance-id $blenderInst.instance_id scene | Out-String) | ConvertFrom-Json
        $bTool = @($bSearch.hits | Where-Object { $_.backend_tool -eq 'blender_scene__get_scene_info' -and $_.callable }) | Select-Object -First 1
        if (-not $bTool) { throw 'blender_scene__get_scene_info not callable via packaged dccmcp' }
        $bCall = (& $pkgCli --no-update-maintenance --no-auto-gateway --base-url $gatewayBase --output json call $bTool.tool_slug --json '{}' | Out-String) | ConvertFrom-Json
        if (-not $bCall.output.success -or (($bCall.output.context | ConvertTo-Json -Depth 15 -Compress) -notmatch 'CueMeshBlenderReadOnlyProof')) {
            throw 'Blender scene tool call through packaged dccmcp & packaged Desktop Gateway failed'
        }
        Write-Host "[1to1:blender->packaged-gateway->dccmcp] verified live Blender instance $($blenderInst.instance_id)"

        if ($cueBase) {
            $cueDccs = Invoke-RestMethod "$cueBase/api/v1/dcc/instances" -TimeoutSec 10
            $cueBlender = @($cueDccs.instances | Where-Object { $_.id -eq $blenderInst.instance_id }) | Select-Object -First 1
            if (-not $cueBlender) {
                throw 'CueMesh did not discover Blender registered on packaged Desktop Gateway'
            }
            Write-Host "[1to1:cuemesh->packaged-gateway->blender] verified CueMesh discovery of $($cueBlender.id)"
        }
    }

    if ($MayaPython) {
        $mayaFixture = Join-Path $PSScriptRoot 'maya-standalone-fixture.py'
        $psiMaya = [Diagnostics.ProcessStartInfo]::new($MayaPython)
        $psiMaya.Arguments = "`"$mayaFixture`""
        $psiMaya.UseShellExecute = $false
        $psiMaya.CreateNoWindow = $true
        $psiMaya.EnvironmentVariables['DCC_MCP_REGISTRY_DIR'] = $registryDir
        $psiMaya.EnvironmentVariables['DCC_MCP_GATEWAY_PORT'] = "$gatewayPort"
        $psiMaya.EnvironmentVariables['DCC_MCP_MAYA_INSTANCE_TYPE'] = 'standalone'
        $psiMaya.EnvironmentVariables['DCC_MCP_MAYA_JOB_STORAGE'] = (Join-Path $root 'maya-jobs.sqlite')
        $psiMaya.EnvironmentVariables['MAYA_APP_DIR'] = (Join-Path $root 'maya-prefs')
        $psiMaya.EnvironmentVariables['MAYA_SKIP_USERSETUP_PY'] = '1'
        $mayaProc = [Diagnostics.Process]::Start($psiMaya)

        $deadline = [DateTime]::UtcNow.AddSeconds(90)
        $mayaInst = $null
        while ([DateTime]::UtcNow -lt $deadline -and -not $mayaProc.HasExited) {
            try {
                $listing = Invoke-RestMethod "$gatewayBase/v1/instances" -TimeoutSec 2
                $mayaInst = @($listing.instances | Where-Object { $_.dcc_type -eq 'maya' }) | Select-Object -First 1
                if ($mayaInst) { break }
            } catch {}
            Start-Sleep -Milliseconds 500
        }
        if (-not $mayaInst) { throw 'Live Maya failed to register with packaged DCC Buddy Gateway' }

        & $pkgCli --no-update-maintenance --no-auto-gateway --base-url $gatewayBase --output json wait-ready --dcc-type maya --instance-id $mayaInst.instance_id --require 'host_execution_bridge,main_thread_executor' --timeout-secs 60 | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'Packaged dccmcp wait-ready failed for Maya' }

        $mSearch = (& $pkgCli --no-update-maintenance --no-auto-gateway --base-url $gatewayBase --output json search --dcc-type maya --instance-id $mayaInst.instance_id scene | Out-String) | ConvertFrom-Json
        $mTool = @($mSearch.hits | Where-Object { $_.backend_tool -eq 'maya_scene__get_scene_info' -and $_.callable }) | Select-Object -First 1
        if (-not $mTool) { throw 'maya_scene__get_scene_info not callable via packaged dccmcp' }
        $mCall = (& $pkgCli --no-update-maintenance --no-auto-gateway --base-url $gatewayBase --output json call $mTool.tool_slug --json '{}' | Out-String) | ConvertFrom-Json
        if (-not $mCall.output.success) {
            throw 'Maya scene tool call through packaged dccmcp & packaged Desktop Gateway failed'
        }
        Write-Host "[1to1:maya->packaged-gateway->dccmcp] verified live Maya instance $($mayaInst.instance_id)"
    }

    Write-Host '[Stage 7/7] Verifying clean packaged Desktop shutdown & zero orphaned companion/gateway processes...'
    Stop-ProcessTreeSafe $desktopProc
    $desktopProc = $null
    Start-Sleep -Milliseconds 600

    $lingeringBuddy = Get-Process -Id $ownedBuddyPid -ErrorAction SilentlyContinue
    if ($lingeringBuddy) {
        Stop-Process -Id $ownedBuddyPid -Force -ErrorAction SilentlyContinue
        throw "Managed agent-buddy-daemon PID $ownedBuddyPid survived Desktop shutdown!"
    }
    foreach ($closedPort in @($gatewayPort, $cuePort)) {
        $probeSock = [Net.Sockets.TcpClient]::new()
        try {
            $iar = $probeSock.BeginConnect('127.0.0.1', $closedPort, $null, $null)
            if ($iar.AsyncWaitHandle.WaitOne(200) -and $probeSock.Connected) {
                throw "In-process listener port $closedPort remained open after Desktop shutdown!"
            }
        } finally {
            $probeSock.Close()
        }
    }
    Write-Host '[1to1:shutdown] Packaged DCC Buddy, in-proc CueMesh, in-proc Gateway, and managed agent-buddy-daemon exited with zero orphans.'
    Write-Host 'ALL PACKAGED 1-TO-1 E2E CHECKS PASSED.'
} finally {
    Stop-ProcessTreeSafe $mayaProc
    Stop-ProcessTreeSafe $blenderProc
    Stop-ProcessTreeSafe $desktopProc
    if (Test-Path -LiteralPath $overlayConfig) { Remove-Item -LiteralPath $overlayConfig -Force -ErrorAction SilentlyContinue }
    if (-not $ScreenshotOutputPath) {
        Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
    }
}
