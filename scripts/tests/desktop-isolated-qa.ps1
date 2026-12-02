param(
    [Parameter(Mandatory=$true)][string]$DesktopExecutable,
    [Parameter(Mandatory=$true)][string]$CueMeshExecutable,
    [Parameter(Mandatory=$true)][string]$IsolatedIdentifier,
    [int]$GatewayPort = 0
)
$ErrorActionPreference = 'Stop'

if ($IsolatedIdentifier -cnotmatch '^dev\.dcc-mcp\.desktop\.qa[0-9a-f]{32}$') {
    throw 'An isolated QA build identifier is required; do not use the user preview identifier.'
}
$desktopPath = (Resolve-Path -LiteralPath $DesktopExecutable).Path
if (!([Text.Encoding]::UTF8.GetString([IO.File]::ReadAllBytes($desktopPath)).Contains($IsolatedIdentifier))) {
    throw 'The selected Desktop executable does not contain the isolated QA identifier.'
}
foreach ($existing in @(Get-CimInstance Win32_Process -Filter "Name = 'dcc-mcp-desktop.exe'")) {
    if (!$existing.ExecutablePath) { throw 'Cannot verify an existing Desktop process identity safely.' }
    try {
        if ([Text.Encoding]::UTF8.GetString([IO.File]::ReadAllBytes($existing.ExecutablePath)).Contains($IsolatedIdentifier)) {
            throw 'Another Desktop with the isolated QA identifier is already running.'
        }
    } catch { throw 'Could not verify that the isolated QA identifier is unused.' }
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

function Stop-OwnedFixtureTree {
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
    $Process.WaitForExit(5000) | Out-Null
}

function Test-ProcessDescendsFrom {
    param([int]$ProcessId, [int]$AncestorProcessId)
    $current = $ProcessId
    for ($depth = 0; $depth -lt 32; $depth++) {
        $process = Get-CimInstance Win32_Process -Filter "ProcessId = $current" -ErrorAction SilentlyContinue
        if (!$process) { return $false }
        $current = [int]$process.ParentProcessId
        if ($current -eq $AncestorProcessId) { return $true }
        if ($current -le 0) { return $false }
    }
    return $false
}

if ($GatewayPort -eq 0) {
    do { $GatewayPort = Get-FreeLoopbackPort } while ($GatewayPort -eq 9765)
} elseif ($GatewayPort -lt 1 -or $GatewayPort -gt 65535 -or $GatewayPort -eq 9765) {
    throw 'GatewayPort must be between 1 and 65535 and must differ from the shared default 9765.'
}

$root = Join-Path $env:TEMP ('dcc-desktop-ui-qa-' + [Guid]::NewGuid().ToString('N'))
Get-ChildItem Env: | Where-Object { $_.Name.StartsWith('CUEMESH_', [StringComparison]::OrdinalIgnoreCase) } |
    ForEach-Object { Remove-Item -LiteralPath "Env:$($_.Name)" }
Remove-Item Env:DCC_MCP_DESKTOP_CUEMESH_TOKEN -ErrorAction SilentlyContinue
$env:DCC_MCP_REMOTE_PORT = '0'
$env:CUEMESH_HOME = $root
$env:CUEMESH_DIR = Join-Path $root 'manifests'
$env:CUEMESH_WORKSPACE = Join-Path $root 'workspace'
$env:CUEMESH_DATABASE_URL = Join-Path $root 'cue.db'
New-Item -ItemType Directory -Path $env:CUEMESH_DIR,$env:CUEMESH_WORKSPACE -Force | Out-Null
foreach ($manifest in @('preview.cuemesh.yaml', 'preview-codebuddy.cuemesh.yaml',
        'preview-codex.cuemesh.yaml', 'preview-workbuddy-cloud.cuemesh.yaml', 'preview-workbuddy-acp.cuemesh.yaml')) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot "../windows/$manifest") -Destination $env:CUEMESH_DIR
}
$token = [Guid]::NewGuid().ToString('N') + [Guid]::NewGuid().ToString('N')
$env:CUEMESH_TOKEN = $token
$gatewayRegistry = Join-Path $root 'gateway-registry'
$webviewData = Join-Path $root 'webview2-data'
New-Item -ItemType Directory -Path $gatewayRegistry,$webviewData -Force | Out-Null
$service = $null
$desktop = $null
try {
    $service = Start-Process -FilePath $CueMeshExecutable -ArgumentList @('serve','--mode','local','--bind','127.0.0.1:0') `
        -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $root 'stdout.log') -RedirectStandardError (Join-Path $root 'stderr.log')
    Remove-Item Env:CUEMESH_TOKEN
    $endpointFile = Join-Path $root 'run/cuemesh.endpoint.json'
    $deadline = [DateTime]::UtcNow.AddSeconds(30)
    do {
        Start-Sleep -Milliseconds 250
        $endpoint = if (Test-Path -LiteralPath $endpointFile) { Get-Content -Raw -LiteralPath $endpointFile | ConvertFrom-Json } else { $null }
    } until (($endpoint -and $endpoint.pid -eq $service.Id) -or $service.HasExited -or [DateTime]::UtcNow -gt $deadline)
    if (!$endpoint -or $endpoint.pid -ne $service.Id) { throw 'Isolated CueMesh did not start.' }
    $env:DCC_MCP_DESKTOP_CUEMESH_TOKEN = $token
    $env:DCC_MCP_GATEWAY_PORT = "$GatewayPort"
    $env:DCC_MCP_REGISTRY_DIR = $gatewayRegistry
    $env:DCC_MCP_GATEWAY_ADMIN_DB = Join-Path $root 'gateway-admin.sqlite'
    $env:WEBVIEW2_USER_DATA_FOLDER = $webviewData
    try {
        # DCC-CUA requires the exact test window to be visible before observation.
        # The caller supplies an isolated Desktop build with a distinct app identifier.
        $desktop = Start-Process -FilePath $DesktopExecutable -PassThru
    } finally {
        Remove-Item Env:DCC_MCP_DESKTOP_CUEMESH_TOKEN
        Remove-Item Env:DCC_MCP_GATEWAY_PORT
        Remove-Item Env:DCC_MCP_REGISTRY_DIR
        Remove-Item Env:DCC_MCP_GATEWAY_ADMIN_DB
        Remove-Item Env:WEBVIEW2_USER_DATA_FOLDER
    }
    $deadline = [DateTime]::UtcNow.AddSeconds(45)
    do { Start-Sleep -Milliseconds 250; $desktop.Refresh() } until ($desktop.MainWindowHandle -ne 0 -or $desktop.HasExited -or [DateTime]::UtcNow -gt $deadline)
    if ($desktop.HasExited -or $desktop.MainWindowHandle -eq 0) { throw 'The isolated Desktop window did not appear.' }

    $gatewayBase = "http://127.0.0.1:$GatewayPort"
    $deadline = [DateTime]::UtcNow.AddSeconds(45)
    do {
        try {
            $health = Invoke-RestMethod -Uri "$gatewayBase/admin/api/health" -TimeoutSec 2
        } catch {
            $health = $null
        }
        if ($health) { break }
        Start-Sleep -Milliseconds 250
        $desktop.Refresh()
    } until ($desktop.HasExited -or [DateTime]::UtcNow -gt $deadline)
    if (!$health) { throw "The isolated Desktop sidecar did not listen on port $GatewayPort." }

    $gatewayPid = [int]$health.gateway.current.pid
    if (!$gatewayPid) { $gatewayPid = [int]$health.pid }
    if (!$gatewayPid -or !(Test-ProcessDescendsFrom $gatewayPid $desktop.Id)) {
        throw "Gateway PID $gatewayPid on port $GatewayPort is not owned by isolated Desktop PID $($desktop.Id)."
    }
    Write-Output "QA_PID=$($desktop.Id) QA_HWND=$($desktop.MainWindowHandle)"
    Write-Output "QA_GATEWAY_PORT=$GatewayPort QA_GATEWAY_PID=$gatewayPid QA_GATEWAY_OWNED=true"
    Write-Output 'The implicit frontend route follows this isolated sidecar status; explicit remote configuration remains authoritative.'
    while (!$desktop.HasExited) { Start-Sleep -Seconds 2; $desktop.Refresh() }
} finally {
    Stop-OwnedFixtureTree $desktop
    Stop-OwnedFixtureTree $service
}
