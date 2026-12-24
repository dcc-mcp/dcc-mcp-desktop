param(
    [Parameter(Mandatory=$true)][string]$BlenderExecutable,
    [Parameter(Mandatory=$true)][string]$GatewayExecutable,
    [Parameter(Mandatory=$true)][string]$CliExecutable,
    [string]$CueMeshExecutable = ''
)
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:TEMP ('dcc-desktop-blender-qa-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $root | Out-Null
$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
$listener.Start()
$port = $listener.LocalEndpoint.Port
$listener.Stop()
$env:DCC_MCP_REGISTRY_DIR = $root
$env:DCC_MCP_GATEWAY_PORT = "$port"
$env:DCC_MCP_GATEWAY_REMOTE_PORT = '0'
$env:DCC_MCP_GATEWAY_ADMIN_DB = Join-Path $root 'gateway-admin.sqlite'
$env:DCC_MCP_LOG_DIR = Join-Path $root 'logs'
$env:DCC_MCP_BLENDER_JOB_STORAGE = Join-Path $root 'blender-jobs.sqlite'
$env:DCC_MCP_BLENDER_INSTANCE_TYPE = 'standalone'
$env:BLENDER_USER_CONFIG = Join-Path $root 'blender-config'
$env:BLENDER_USER_SCRIPTS = Join-Path $root 'blender-scripts'
$gateway = $null
$blender = $null
$cueMesh = $null
try {
    $isolatedGateway = Join-Path $root 'dcc-mcp-server.exe'
    Copy-Item -LiteralPath $GatewayExecutable -Destination $isolatedGateway
    $gateway = Start-Process -FilePath $isolatedGateway -ArgumentList @('gateway','--host','127.0.0.1','--port',"$port",'--remote-port','0','--registry-dir',('"' + $root + '"'),'--gateway-persist') `
        -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $root 'gateway.out.log') -RedirectStandardError (Join-Path $root 'gateway.err.log')
    $base = "http://127.0.0.1:$port"
    $deadline = [DateTime]::UtcNow.AddSeconds(25)
    do {
        Start-Sleep -Milliseconds 250
        try { $health = Invoke-RestMethod "$base/health" -TimeoutSec 1 } catch { $health = $null }
    } until ($health -or $gateway.HasExited -or [DateTime]::UtcNow -gt $deadline)
    if (!$health) { throw "The isolated gateway did not start. Diagnostics: $root" }
    $fixture = Join-Path $PSScriptRoot 'blender-standalone-fixture.py'
    $blender = Start-Process -FilePath $BlenderExecutable -ArgumentList @('--background','--factory-startup','--python-exit-code','1','--python',('"' + $fixture + '"')) -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput (Join-Path $root 'blender.out.log') -RedirectStandardError (Join-Path $root 'blender.err.log')
    $deadline = [DateTime]::UtcNow.AddSeconds(90)
    do {
        Start-Sleep -Milliseconds 500
        try { $listing = Invoke-RestMethod "$base/v1/instances" -TimeoutSec 2 } catch { $listing = $null }
        $instance = @($listing.instances | Where-Object { $_.dcc_type -eq 'blender' -and ($_.host_pid -eq $blender.Id -or $_.pid -eq $blender.Id) }) | Select-Object -First 1
        $blender.Refresh()
    } until ($instance -or $blender.HasExited -or [DateTime]::UtcNow -gt $deadline)
    if (!$instance) { throw "The disposable Blender service did not register. Diagnostics: $root" }
    $ready = & $CliExecutable --no-update-maintenance --no-auto-gateway --base-url $base --output json wait-ready --dcc-type blender --instance-id $instance.instance_id --require 'host_execution_bridge,main_thread_executor' --timeout-secs 60
    $ready | Set-Content -LiteralPath (Join-Path $root 'ready.json') -Encoding utf8
    if ($LASTEXITCODE -ne 0) { throw "The disposable Blender service did not become ready. Diagnostics: $root" }
    $readyPayload = $ready | ConvertFrom-Json
    if (!$readyPayload.ready -or $readyPayload.instance.lifecycle.instance_type -ne 'standalone') {
        throw "The disposable Blender instance was not reported as ready and standalone. Diagnostics: $root"
    }
    $load = & $CliExecutable --no-update-maintenance --no-auto-gateway --base-url $base --output json load-skill --dcc-type blender --instance-id $instance.instance_id blender-scene
    $load | Set-Content -LiteralPath (Join-Path $root 'load-skill.json') -Encoding utf8
    if ($LASTEXITCODE -ne 0) { throw "Blender scene skill loading failed. Diagnostics: $root" }
    $deadline = [DateTime]::UtcNow.AddSeconds(45)
    do {
        $search = & $CliExecutable --no-update-maintenance --no-auto-gateway --base-url $base --output json search --dcc-type blender --instance-id $instance.instance_id scene
        if ($LASTEXITCODE -ne 0) { throw "Blender tool discovery failed. Diagnostics: $root" }
        $payload = $search | ConvertFrom-Json
        $sceneTool = @($payload.hits | Where-Object { $_.backend_tool -eq 'blender_scene__get_scene_info' -and $_.callable }) | Select-Object -First 1
        if (!$sceneTool) { Start-Sleep -Seconds 1 }
        $blender.Refresh()
    } until ($sceneTool -or $blender.HasExited -or [DateTime]::UtcNow -gt $deadline)
    $search | Set-Content -LiteralPath (Join-Path $root 'search.json') -Encoding utf8
    if (!$sceneTool) { throw "Blender scene information tool was not callable. Diagnostics: $root" }
    $reply = & $CliExecutable --no-update-maintenance --no-auto-gateway --base-url $base --output json call $sceneTool.tool_slug --json '{}'
    if ($LASTEXITCODE -ne 0) { throw "Blender scene inspection failed. Diagnostics: $root" }
    $reply | Set-Content -LiteralPath (Join-Path $root 'scene-info.json') -Encoding utf8
    $result = $reply | ConvertFrom-Json
    if (!$result -or $result.error -or $result.isError -or $result.output.success -ne $true -or
        ($result.output.context | ConvertTo-Json -Depth 20 -Compress) -notmatch 'CueMeshBlenderReadOnlyProof') {
        throw "Blender scene inspection did not return the isolated test object. Diagnostics: $root"
    }
    $mcpReply = & vx mcpcall call --url "$base/mcp" --timeout 20 --json call --arg "tool_slug=$($sceneTool.tool_slug)"
    $mcpReply | Set-Content -LiteralPath (Join-Path $root 'mcp-scene-info.json') -Encoding utf8
    if ($LASTEXITCODE -ne 0) { throw "Blender MCP scene inspection failed. Diagnostics: $root" }
    $mcpResult = $mcpReply | ConvertFrom-Json
    $mcpText = @($mcpResult.content | Where-Object { $_.type -eq 'text' } | Select-Object -First 1 -ExpandProperty text)
    if ($mcpResult.isError -or $mcpText.Count -ne 1) { throw "Blender MCP returned an error. Diagnostics: $root" }
    $mcpBody = $mcpText[0] | ConvertFrom-Json
    if ($mcpBody.output.success -ne $true -or
        ($mcpBody.output.context | ConvertTo-Json -Depth 20 -Compress) -notmatch 'CueMeshBlenderReadOnlyProof') {
        throw "Blender MCP did not return the isolated test object. Diagnostics: $root"
    }
    if ($CueMeshExecutable) {
        Get-ChildItem Env: | Where-Object { $_.Name.StartsWith('CUEMESH_', [StringComparison]::OrdinalIgnoreCase) } |
            ForEach-Object { Remove-Item -LiteralPath "Env:$($_.Name)" }
        $env:CUEMESH_HOME = Join-Path $root 'cuemesh'
        $env:CUEMESH_DIR = Join-Path $env:CUEMESH_HOME 'manifests'
        $env:CUEMESH_WORKSPACE = Join-Path $env:CUEMESH_HOME 'workspace'
        $env:CUEMESH_DATABASE_URL = Join-Path $env:CUEMESH_HOME 'cue.db'
        $env:CUEMESH_DCC_MCP_URL = $base
        $env:CUEMESH_AUTO_UPGRADE = 'off'
        New-Item -ItemType Directory -Path $env:CUEMESH_DIR,$env:CUEMESH_WORKSPACE -Force | Out-Null
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot '../windows/preview.cuemesh.yaml') -Destination $env:CUEMESH_DIR
        $token = [Guid]::NewGuid().ToString('N') + [Guid]::NewGuid().ToString('N')
        $env:CUEMESH_TOKEN = $token
        try {
            $cueMesh = Start-Process -FilePath $CueMeshExecutable -ArgumentList @('serve','--mode','local','--bind','127.0.0.1:0') `
                -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $root 'cuemesh.out.log') -RedirectStandardError (Join-Path $root 'cuemesh.err.log')
        } finally { Remove-Item Env:CUEMESH_TOKEN -ErrorAction SilentlyContinue }
        $endpointFile = Join-Path $env:CUEMESH_HOME 'run/cuemesh.endpoint.json'
        $deadline = [DateTime]::UtcNow.AddSeconds(30)
        do {
            Start-Sleep -Milliseconds 250
            $endpoint = if (Test-Path -LiteralPath $endpointFile) { Get-Content -Raw -LiteralPath $endpointFile | ConvertFrom-Json } else { $null }
            $cueMesh.Refresh()
        } until (($endpoint -and $endpoint.pid -eq $cueMesh.Id) -or $cueMesh.HasExited -or [DateTime]::UtcNow -gt $deadline)
        if (!$endpoint -or $endpoint.pid -ne $cueMesh.Id) { throw "Isolated CueMesh did not start. Diagnostics: $root" }
        $cueBase = "http://$($endpoint.bind)/api/v1"
        $headers = @{ Authorization = "Bearer $token" }
        $cueInstances = Invoke-RestMethod -Uri "$cueBase/dcc/instances" -Headers $headers -TimeoutSec 10
        $cueInstance = @($cueInstances.instances | Where-Object { $_.id -eq $instance.instance_id }) | Select-Object -First 1
        if (!$cueInstance -or $cueInstance.app -ne 'blender' -or $cueInstance.instance_type -ne 'standalone') {
            throw "CueMesh did not expose the exact isolated Blender instance. Diagnostics: $root"
        }
        $encodedId = [Uri]::EscapeDataString($instance.instance_id)
        $context = Invoke-RestMethod -Uri "$cueBase/dcc/context?instance_id=$encodedId" -Headers $headers -TimeoutSec 30
        if ($context.kind -ne 'dcc' -or $context.app -ne 'blender' -or $context.attrs.gateway_session -ne $instance.instance_id) {
            throw "CueMesh did not resolve the selected Blender context. Diagnostics: $root"
        }
        Write-Output 'CueMesh discovered the exact isolated Blender instance and resolved its DCC context.'
    }
    Write-Output 'Blender standalone registered with the isolated gateway and returned the test object through CLI and MCP read-only scene tools.'
} finally {
    if ($cueMesh -and !$cueMesh.HasExited) { $cueMesh.Kill(); $cueMesh.WaitForExit() }
    if ($blender -and !$blender.HasExited) { $blender.Kill(); $blender.WaitForExit() }
    if ($gateway -and !$gateway.HasExited) { $gateway.Kill(); $gateway.WaitForExit() }
}
