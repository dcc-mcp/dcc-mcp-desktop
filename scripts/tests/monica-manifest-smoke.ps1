param([string]$CueMeshExecutable)
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:TEMP ('dcc-desktop-monica-qa-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $root | Out-Null
$env:CUEMESH_MONICA_URL = 'http://127.0.0.1:12345'
$env:CUEMESH_MONICA_AGENT_ID = 'fixture-agent'
$env:CUEMESH_MONICA_TOKEN = 'test-token-must-not-be-written'
$prepare = Join-Path $PSScriptRoot '../windows/prepare-monica.ps1'
& $prepare -ManifestDirectory $root
$manifest = Join-Path $root 'desktop-monica.cuemesh.yaml'
$raw = Get-Content -Raw -LiteralPath $manifest
if ($raw.Contains($env:CUEMESH_MONICA_TOKEN)) { throw 'Monica token was written into the manifest.' }
$data = $raw | ConvertFrom-Json
if ($data.agents[0].entrypoints.monica.agent_id -ne 'fixture-agent' -or $data.agents[0].capabilities.sessions -ne 'supported') {
    throw 'The Monica agent manifest is invalid.'
}
$env:CUEMESH_MONICA_AGENT_ID = 'another-agent'
& $prepare -ManifestDirectory $root
if ((Get-Content -Raw -LiteralPath $manifest) -ne $raw) { throw 'An existing Monica manifest was overwritten.' }
if ($CueMeshExecutable) {
    $env:CUEMESH_HOME = Join-Path $root 'runtime'
    $env:CUEMESH_DIR = $root
    $env:CUEMESH_WORKSPACE = Join-Path $root 'workspace'
    $env:CUEMESH_DATABASE_URL = Join-Path $root 'cue.db'
    New-Item -ItemType Directory -Path $env:CUEMESH_WORKSPACE -Force | Out-Null
    $token = [Guid]::NewGuid().ToString('N') + [Guid]::NewGuid().ToString('N')
    $env:CUEMESH_TOKEN = $token
    $service = Start-Process -FilePath $CueMeshExecutable -ArgumentList @('serve','--mode','local','--bind','127.0.0.1:0') `
        -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $root 'stdout.log') -RedirectStandardError (Join-Path $root 'stderr.log')
    Remove-Item Env:CUEMESH_TOKEN
    try {
        $endpointFile = Join-Path $env:CUEMESH_HOME 'run/cuemesh.endpoint.json'
        $deadline = [DateTime]::UtcNow.AddSeconds(30)
        do {
            Start-Sleep -Milliseconds 250
            $endpoint = if (Test-Path -LiteralPath $endpointFile) { Get-Content -Raw -LiteralPath $endpointFile | ConvertFrom-Json } else { $null }
        } until (($endpoint -and $endpoint.pid -eq $service.Id) -or $service.HasExited -or [DateTime]::UtcNow -gt $deadline)
        if (!$endpoint -or $endpoint.pid -ne $service.Id) { throw 'CueMesh did not load the Monica manifest.' }
        $agents = (Invoke-RestMethod -Uri "http://$($endpoint.bind)/api/v1/agents" -Headers @{ Authorization = "Bearer $token" }).agents
        if (!@($agents | Where-Object { $_.id -eq 'monica' -and $_.capabilities.sessions -eq 'supported' }).Count) {
            throw 'CueMesh did not expose the Monica chat Agent.'
        }
    } finally {
        if (!$service.HasExited) { $service.Kill(); $service.WaitForExit() }
    }
}
Write-Output 'Monica manifest preserved existing settings and did not contain the token.'
