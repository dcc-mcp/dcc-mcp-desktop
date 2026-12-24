param(
    [Parameter(Mandatory=$true)][string]$MayaPython,
    [Parameter(Mandatory=$true)][string]$GatewayExecutable,
    [Parameter(Mandatory=$true)][string]$CliExecutable,
    [ValidateRange(0,600)][int]$HoldSeconds = 0
)
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:TEMP ('dcc-desktop-maya-qa-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $root | Out-Null
$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
$listener.Start()
$port = $listener.LocalEndpoint.Port
$listener.Stop()
$env:DCC_MCP_REGISTRY_DIR = $root
$env:DCC_MCP_GATEWAY_PORT = "$port"
$env:DCC_MCP_GATEWAY_REMOTE_PORT = '0'
$env:DCC_MCP_LOG_DIR = Join-Path $root 'logs'
$env:DCC_MCP_MAYA_JOB_STORAGE = Join-Path $root 'maya-jobs.sqlite'
$env:DCC_MCP_MAYA_INSTANCE_TYPE = 'standalone'
$env:MAYA_APP_DIR = Join-Path $root 'maya-preferences'
$env:MAYA_SKIP_USERSETUP_PY = '1'
$gateway = $null
$maya = $null
try {
    $isolatedGateway = Join-Path $root 'dcc-mcp-server.exe'
    Copy-Item -LiteralPath $GatewayExecutable -Destination $isolatedGateway
    $gateway = Start-Process -FilePath $isolatedGateway -ArgumentList @('gateway','--host','127.0.0.1','--port',"$port",'--remote-port','0','--registry-dir',$root,'--gateway-persist') `
        -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $root 'gateway.out.log') -RedirectStandardError (Join-Path $root 'gateway.err.log')
    $base = "http://127.0.0.1:$port"
    $deadline = [DateTime]::UtcNow.AddSeconds(25)
    do {
        Start-Sleep -Milliseconds 250
        try { $health = Invoke-RestMethod "$base/health" -TimeoutSec 1 } catch { $health = $null }
    } until ($health -or $gateway.HasExited -or [DateTime]::UtcNow -gt $deadline)
    if (!$health) { throw "The isolated gateway did not start. Diagnostics: $root" }
    $fixture = Join-Path $PSScriptRoot 'maya-standalone-fixture.py'
    $maya = Start-Process -FilePath $MayaPython -ArgumentList @($fixture) -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput (Join-Path $root 'maya.out.log') -RedirectStandardError (Join-Path $root 'maya.err.log')
    $deadline = [DateTime]::UtcNow.AddSeconds(90)
    do {
        Start-Sleep -Milliseconds 500
        try { $listing = Invoke-RestMethod "$base/v1/instances" -TimeoutSec 2 } catch { $listing = $null }
        $instance = @($listing.instances | Where-Object { $_.dcc_type -eq 'maya' -and ($_.host_pid -eq $maya.Id -or $_.pid -eq $maya.Id) }) | Select-Object -First 1
        $maya.Refresh()
    } until ($instance -or $maya.HasExited -or [DateTime]::UtcNow -gt $deadline)
    if (!$instance) { throw "The disposable Maya service did not register. Diagnostics: $root" }
    $ready = & $CliExecutable --no-update-maintenance --no-auto-gateway --base-url $base --output json wait-ready --dcc-type maya --instance-id $instance.instance_id --require 'host_execution_bridge,main_thread_executor' --timeout-secs 60
    $ready | Set-Content -LiteralPath (Join-Path $root 'ready.json') -Encoding utf8
    if ($LASTEXITCODE -ne 0) { throw "The disposable Maya service did not become ready. Diagnostics: $root" }
    $deadline = [DateTime]::UtcNow.AddSeconds(45)
    do {
        $search = & $CliExecutable --no-update-maintenance --no-auto-gateway --base-url $base --output json search --dcc-type maya --instance-id $instance.instance_id scene
        if ($LASTEXITCODE -ne 0) { throw "Maya tool discovery failed. Diagnostics: $root" }
        $payload = $search | ConvertFrom-Json
        $sceneTool = @($payload.hits | Where-Object { $_.backend_tool -eq 'maya_scene__get_scene_info' -and $_.callable }) | Select-Object -First 1
        if (!$sceneTool) { Start-Sleep -Seconds 1 }
        $maya.Refresh()
    } until ($sceneTool -or $maya.HasExited -or [DateTime]::UtcNow -gt $deadline)
    $search | Set-Content -LiteralPath (Join-Path $root 'search.json') -Encoding utf8
    if (!$sceneTool) { throw 'Maya scene information tool was not callable.' }
    $reply = & $CliExecutable --no-update-maintenance --no-auto-gateway --base-url $base --output json call $sceneTool.tool_slug --json '{}'
    if ($LASTEXITCODE -ne 0) { throw "Maya scene inspection failed. Diagnostics: $root" }
    $reply | Set-Content -LiteralPath (Join-Path $root 'scene-info.json') -Encoding utf8
    $result = $reply | ConvertFrom-Json
    if (!$result -or $result.error -or $result.isError -or $result.output.success -ne $true -or $null -eq $result.output.context.count) {
        throw 'Maya scene inspection did not return successful scene data.'
    }
    Write-Output 'Maya standalone registered with the isolated gateway and returned read-only scene information.'
    if ($HoldSeconds -gt 0) {
        Write-Output "QA_GATEWAY=$base QA_INSTANCE=$($instance.instance_id)"
        Start-Sleep -Seconds $HoldSeconds
    }
} finally {
    if ($maya -and !$maya.HasExited) { $maya.Kill(); $maya.WaitForExit() }
    if ($gateway -and !$gateway.HasExited) { $gateway.Kill(); $gateway.WaitForExit() }
}
