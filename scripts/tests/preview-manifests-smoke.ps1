param([Parameter(Mandatory = $true)][string]$CueMeshExecutable)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$repositoryRoot = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$templateDirectory = Join-Path $repositoryRoot 'scripts/windows'
$prepareScript = Join-Path $templateDirectory 'prepare-preview-manifests.ps1'
$cueMesh = (Resolve-Path -LiteralPath $CueMeshExecutable).Path
$testRoot = Join-Path $env:TEMP ('dcc-desktop-preview-manifests-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $testRoot | Out-Null
$serviceCounter = 0
$reparseTestResult = 'not-run'

# Isolated preview-manifest tests must never inherit a real cloud task.
$cloudVariables = @(Get-ChildItem Env: | Where-Object {
    $_.Name.StartsWith('CUEMESH_WORKBUDDY_CLOUD_', [StringComparison]::OrdinalIgnoreCase)
})
foreach ($entry in $cloudVariables) {
    Remove-Item -LiteralPath "Env:$($entry.Name)" -ErrorAction SilentlyContinue
}

function Assert-True([bool]$Condition, [string]$Message) {
    if (!$Condition) { throw $Message }
}

function Write-Manifest([string]$Path, [string[]]$Lines) {
    $directory = Split-Path -Parent $Path
    New-Item -ItemType Directory -Path $directory -Force | Out-Null
    [IO.File]::WriteAllText($Path, (($Lines -join [string][char]10) + [string][char]10), [Text.UTF8Encoding]::new($false))
}

function Invoke-Prepare([string]$ManifestDirectory) {
    & $prepareScript -ManifestDirectory $ManifestDirectory -TemplateDirectory $templateDirectory -CueMeshExecutable $cueMesh
}

function Invoke-CueMeshCheck([string]$ManifestDirectory) {
    $startInfo = [Diagnostics.ProcessStartInfo]::new()
    $startInfo.FileName = $cueMesh
    $startInfo.Arguments = "check --dir `"$ManifestDirectory`""
    $startInfo.UseShellExecute = $false
    $startInfo.CreateNoWindow = $true
    $startInfo.RedirectStandardOutput = $true
    $startInfo.RedirectStandardError = $true
    $process = [Diagnostics.Process]::new()
    $process.StartInfo = $startInfo
    try {
        if (!$process.Start()) { throw 'Could not start cuemesh check.' }
        $stdoutTask = $process.StandardOutput.ReadToEndAsync()
        $stderrTask = $process.StandardError.ReadToEndAsync()
        $process.WaitForExit()
        $output = @($stdoutTask.Result.Trim(), $stderrTask.Result.Trim()) | Where-Object { $_ }
        [pscustomobject]@{ ExitCode = $process.ExitCode; Output = ($output -join [Environment]::NewLine) }
    } finally {
        $process.Dispose()
    }
}

function Get-FileSha256([string]$Path) {
    $sha256 = [Security.Cryptography.SHA256]::Create()
    $stream = [IO.File]::OpenRead($Path)
    try {
        [BitConverter]::ToString($sha256.ComputeHash($stream)).Replace('-', '')
    } finally {
        $stream.Dispose()
        $sha256.Dispose()
    }
}

function Start-IsolatedCueMesh([string]$CueMeshHome, [string]$ManifestDirectory, [string]$Label) {
    $script:serviceCounter++
    $workspace = Join-Path $CueMeshHome "workspace-$Label-$script:serviceCounter"
    $runDirectory = Join-Path $CueMeshHome 'run'
    New-Item -ItemType Directory -Path $workspace, $runDirectory -Force | Out-Null
    $endpointFile = Join-Path $runDirectory 'cuemesh.endpoint.json'
    if (Test-Path -LiteralPath $endpointFile) { Remove-Item -LiteralPath $endpointFile -Force }
    $env:CUEMESH_HOME = $CueMeshHome
    $env:CUEMESH_DIR = $ManifestDirectory
    $env:CUEMESH_WORKSPACE = $workspace
    $env:CUEMESH_DATABASE_URL = Join-Path $workspace 'cue.db'
    $env:CUEMESH_AUTO_UPGRADE = 'off'
    $token = [Guid]::NewGuid().ToString('N') + [Guid]::NewGuid().ToString('N')
    $env:CUEMESH_TOKEN = $token
    $stdout = Join-Path $CueMeshHome "$Label-$script:serviceCounter.stdout.log"
    $stderr = Join-Path $CueMeshHome "$Label-$script:serviceCounter.stderr.log"
    $service = Start-Process -FilePath $cueMesh -ArgumentList @('serve', '--mode', 'local', '--bind', '127.0.0.1:0') `
        -WorkingDirectory $testRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput $stdout -RedirectStandardError $stderr
    Remove-Item Env:CUEMESH_TOKEN
    try {
        $deadline = [DateTime]::UtcNow.AddSeconds(30)
        $endpoint = $null
        do {
            Start-Sleep -Milliseconds 250
            try {
                $endpoint = if (Test-Path -LiteralPath $endpointFile) { Get-Content -Raw -LiteralPath $endpointFile | ConvertFrom-Json } else { $null }
            } catch {
                $endpoint = $null
            }
        } until (($endpoint -and $endpoint.pid -eq $service.Id) -or $service.HasExited -or [DateTime]::UtcNow -gt $deadline)
        if (!$endpoint -or $endpoint.pid -ne $service.Id) {
            $errorText = if (Test-Path -LiteralPath $stderr) { Get-Content -Raw -LiteralPath $stderr } else { '' }
            throw "CueMesh did not start for $Label. $errorText"
        }
        $base = "http://$($endpoint.bind)/api/v1"
        $headers = @{ Authorization = "Bearer $token" }
        $runtime = Invoke-RestMethod -Uri "$base/runtime" -Headers $headers -TimeoutSec 4
        $agents = (Invoke-RestMethod -Uri "$base/agents" -Headers $headers -TimeoutSec 4).agents
        $runtimes = (Invoke-RestMethod -Uri "$base/runtimes" -Headers $headers -TimeoutSec 4).runtimes
        Assert-True ($runtime.product -eq 'CueMesh' -and $runtime.api_version -eq 'v1') "Unexpected runtime identity for $Label."
        [pscustomobject]@{
            Runtime = $runtime
            Agents = @($agents)
            Runtimes = @($runtimes)
            Database = $env:CUEMESH_DATABASE_URL
        }
    } finally {
        if (!$service.HasExited) { $service.Kill(); $service.WaitForExit() }
    }
}

function Assert-AgentIds([object[]]$Agents, [string[]]$ExpectedIds, [string]$Label) {
    $actual = @($Agents | ForEach-Object { $_.id })
    foreach ($id in $ExpectedIds) {
        Assert-True ($actual -contains $id) "Agent $id was not loaded for $Label."
    }
}

function Assert-ApplicationManifest([string]$Path, [string]$ManifestId) {
    $raw = Get-Content -Raw -LiteralPath $Path
    Assert-True ($raw -match "(?m)^metadata\s*:\s*\r?\n\s+manifest\s*:\s*$([regex]::Escape($ManifestId))\s*$") "$([IO.Path]::GetFileName($Path)) does not use the expected manifest id."
    Assert-True (!($raw -match '(?m)^metadata\s*:\s*\r?\n(?:\s+[^\r\n]+\r?\n)*?\s+name\s*:')) "$([IO.Path]::GetFileName($Path)) still declares a metadata.name."
}

function Assert-WorkBuddyCloudRuntime([object[]]$Runtimes, [string]$Label, [bool]$ExpectedConfigured = $false) {
    $runtime = @($Runtimes | Where-Object { $_.agent_id -eq 'workbuddy-cloud' })
    Assert-True ($runtime.Count -eq 1) "WorkBuddy cloud runtime was not discovered exactly once for $Label."
    $entrypoint = $runtime[0].entrypoints.acp
    Assert-True ($entrypoint.transport -eq 'workbuddy-cloud-task-acp') "WorkBuddy cloud transport was not discovered for $Label."
    Assert-True ($entrypoint.configured -eq $ExpectedConfigured -and $entrypoint.available -eq $ExpectedConfigured) "WorkBuddy cloud availability does not match isolated configuration for $Label."
    Assert-True ($runtime[0].runtime_provider.id -eq 'workbuddy-cloud-task-acp' -and $runtime[0].runtime_provider.execution -eq 'remote') "WorkBuddy cloud provider metadata is incompatible for $Label."
    Assert-True ($runtime[0].runtime_provider.availability.configured -eq $ExpectedConfigured -and $runtime[0].runtime_provider.availability.can_submit -eq $ExpectedConfigured) "WorkBuddy cloud submit capability does not match isolated configuration for $Label."
    Assert-True ($runtime[0].runtime_provider.availability.connection -eq 'unverified' -and $runtime[0].runtime_provider.availability.login -eq 'unknown') "WorkBuddy cloud must report unverified remote authentication for $Label."
}

try {
    $cloudTemplatePath = Join-Path $templateDirectory 'preview-workbuddy-cloud.cuemesh.yaml'
    $cloudTemplate = Get-Content -Raw -LiteralPath $cloudTemplatePath
    Assert-True ($cloudTemplate -match 'protocol:\s*workbuddy-cloud-task-acp') 'The WorkBuddy cloud protocol is missing from the bundled template.'
    Assert-True ($cloudTemplate -match 'task_env:\s*CUEMESH_WORKBUDDY_CLOUD_[A-Z0-9_]+' -and $cloudTemplate -match 'token_env:\s*CUEMESH_WORKBUDDY_CLOUD_[A-Z0-9_]+') 'WorkBuddy cloud environment references are outside the reserved namespace.'
    Assert-True (!($cloudTemplate -match '(?mi)^\s*(?:task_id|token|access_token|endpoint)\s*:')) 'The WorkBuddy cloud template contains a concrete task, token, or endpoint.'
    $buildPreview = Get-Content -Raw -LiteralPath (Join-Path $templateDirectory 'build-preview.ps1')
    Assert-True ($buildPreview -match "preview-workbuddy-cloud\.cuemesh\.yaml") 'The WorkBuddy cloud manifest template is not packaged by the preview build.'
    $acpTemplatePath = Join-Path $templateDirectory 'preview-workbuddy-acp.cuemesh.yaml'
    $acpTemplate = Get-Content -Raw -LiteralPath $acpTemplatePath
    Assert-True ($acpTemplate -match 'protocol:\s*workbuddy-http-acp' -and $acpTemplate -match 'managed:\s*true') 'Managed WorkBuddy ACP template is missing its runtime contract.'
    Assert-True (!($acpTemplate -match '(?mi)^\s*(?:endpoint|command|password_env|token)\s*:')) 'Managed WorkBuddy ACP template must not embed connection credentials or override its launcher.'
    Assert-True ($buildPreview -match "preview-workbuddy-acp\.cuemesh\.yaml") 'The managed WorkBuddy ACP template is not packaged.'

    # Fresh preview: every bundled profile must load from one directory.
    $freshHome = Join-Path $testRoot 'fresh/CueMesh'
    $freshManifests = Join-Path $freshHome 'manifests'
    New-Item -ItemType Directory -Path $freshManifests -Force | Out-Null
    $fresh = Invoke-Prepare $freshManifests
    Assert-True (!$fresh.RuntimeOnly -and $fresh.EffectiveDirectory -eq $freshManifests) 'Fresh manifests should pass without a runtime copy.'
    foreach ($expected in @(
        @{ File = 'desktop.cuemesh.yaml'; Id = 'dcc-desktop-preview' },
        @{ File = 'desktop-codebuddy.cuemesh.yaml'; Id = 'dcc-desktop-codebuddy' },
        @{ File = 'desktop-codex.cuemesh.yaml'; Id = 'dcc-desktop-codex' },
        @{ File = 'desktop-workbuddy-enterprise.cuemesh.yaml'; Id = 'dcc-desktop-workbuddy-enterprise' },
        @{ File = 'desktop-workbuddy-local.cuemesh.yaml'; Id = 'dcc-desktop-workbuddy-local' },
        @{ File = 'desktop-workbuddy-cloud.cuemesh.yaml'; Id = 'dcc-desktop-workbuddy-cloud' },
        @{ File = 'desktop-workbuddy-acp.cuemesh.yaml'; Id = 'dcc-desktop-workbuddy-acp' }
    )) {
        Assert-ApplicationManifest (Join-Path $freshManifests $expected.File) $expected.Id
    }
    $installedCloudManifest = Join-Path $freshManifests 'desktop-workbuddy-cloud.cuemesh.yaml'
    Assert-True ((Get-FileSha256 $installedCloudManifest) -eq (Get-FileSha256 $cloudTemplatePath)) 'The WorkBuddy cloud template was not installed byte-for-byte.'
    Assert-True ((Get-FileSha256 (Join-Path $freshManifests 'desktop-workbuddy-acp.cuemesh.yaml')) -eq (Get-FileSha256 $acpTemplatePath)) 'Managed WorkBuddy ACP template was not installed byte-for-byte.'
    $mainTemplate = Get-Content -Raw -LiteralPath (Join-Path $freshManifests 'desktop.cuemesh.yaml')
    $parallelTemplate = Get-Content -Raw -LiteralPath (Join-Path $templateDirectory 'preview-parallel.cuemesh.yaml')
    Assert-True ($mainTemplate -match 'delegation_parent:\s*true' -and $mainTemplate -match 'delegation_target:\s*true') 'Main delegation markers were lost.'
    Assert-True ($parallelTemplate -match 'manifest:\s*dcc-desktop-parallel' -and $parallelTemplate -match 'delegation_parent:\s*true' -and $parallelTemplate -match 'delegation_target:\s*true') 'Parallel profile or its delegation markers were lost.'
    $freshService = Start-IsolatedCueMesh $freshHome $freshManifests 'fresh-first'
    Assert-AgentIds $freshService.Agents @('dcc-main', 'codebuddy', 'codex', 'workbuddy-enterprise', 'workbuddy-local', 'workbuddy-cloud', 'workbuddy-acp') 'fresh preview'
    Assert-WorkBuddyCloudRuntime $freshService.Runtimes 'fresh preview'
    Add-Content -LiteralPath $installedCloudManifest -Value '# preserved user comment' -Encoding utf8
    $freshHashes = @{}
    foreach ($file in Get-ChildItem -LiteralPath $freshManifests -Filter '*.yaml' -File) { $freshHashes[$file.Name] = Get-FileSha256 $file.FullName }
    $freshAgain = Invoke-Prepare $freshManifests
    foreach ($file in Get-ChildItem -LiteralPath $freshManifests -Filter '*.yaml' -File) {
        Assert-True ($freshHashes[$file.Name] -eq (Get-FileSha256 $file.FullName)) "Fresh manifest $($file.Name) changed on the second launch."
    }
    Assert-True (!$freshAgain.RuntimeOnly) 'The second fresh launch should remain on live manifests.'
    $fakeTaskId = 'preview-test-task-' + [Guid]::NewGuid().ToString('N')
    $fakeCloudToken = 'preview-test-token-' + [Guid]::NewGuid().ToString('N')
    $env:CUEMESH_WORKBUDDY_CLOUD_TASK_ID = $fakeTaskId
    $env:CUEMESH_WORKBUDDY_CLOUD_TOKEN = $fakeCloudToken
    try {
        $freshServiceAgain = Start-IsolatedCueMesh $freshHome $freshAgain.EffectiveDirectory 'fresh-second'
    } finally {
        Remove-Item Env:CUEMESH_WORKBUDDY_CLOUD_TASK_ID -ErrorAction SilentlyContinue
        Remove-Item Env:CUEMESH_WORKBUDDY_CLOUD_TOKEN -ErrorAction SilentlyContinue
    }
    Assert-AgentIds $freshServiceAgain.Agents @('dcc-main', 'codebuddy', 'codex', 'workbuddy-cloud') 'second fresh launch'
    Assert-WorkBuddyCloudRuntime $freshServiceAgain.Runtimes 'second fresh launch' $true

    # Legacy preview: known templates migrate with backups, user data stays put.
    $legacyHome = Join-Path $testRoot 'legacy/CueMesh'
    $legacyManifests = Join-Path $legacyHome 'manifests'
    New-Item -ItemType Directory -Path $legacyManifests -Force | Out-Null
    Write-Manifest (Join-Path $legacyManifests 'desktop.cuemesh.yaml') @(
        'apiVersion: cuemesh.dev/v1', 'kind: Team', 'metadata:', '  name: dcc-desktop-preview', 'agents:',
        '  - id: dcc-main', '    type: claude', '    name: DCC 主 Agent', '    provider: anthropic',
        '    description: DCC 软件、场景和 Skill 工作流', '    instructions: |',
        '      Help the operator with DCC-MCP tasks. Discover the exact DCC instance with dcc-mcp-cli',
        '      and prefer typed DCC-MCP tools. For UI work use DCC-MCP ui-control or the project-owned',
        '      dcc-cua runtime with an exact binding. Use existing tool permission checks. Verify changes',
        '      from the installed package, registered instance, or resulting artifact as appropriate.',
        '    entrypoints:', '      acp:', '        command: [claude]', '        cwd: env:CUEMESH_WORKSPACE',
        '        protocol: claude-cli', '    capabilities:', '      sessions: supported', '      acp: supported'
    )
    Write-Manifest (Join-Path $legacyManifests 'desktop-codebuddy.cuemesh.yaml') @(
        'apiVersion: cuemesh.dev/v1', 'kind: Team', 'metadata:', '  name: dcc-desktop-codebuddy', 'agents:',
        '  - id: codebuddy', '    type: workbuddy', '    name: CodeBuddy', '    provider: workbuddy',
        '    description: 本地 CodeBuddy ACP 运行时', '    entrypoints:', '      acp:',
        '        command: [codebuddy, --acp]', '        cwd: env:CUEMESH_WORKSPACE',
        '    capabilities:', '      sessions: supported', '      acp: supported'
    )
    Write-Manifest (Join-Path $legacyManifests 'desktop-codex.cuemesh.yaml') @(
        'apiVersion: cuemesh.dev/v1', 'kind: Team', 'metadata:', '  name: dcc-desktop-codex', 'agents:',
        '  - id: codex', '    type: generic', '    name: Codex', '    provider: openai',
        '    description: 本地 Codex 对话运行时', '    entrypoints:', '      acp:',
        '        command: [codex, app-server]', '        cwd: env:CUEMESH_WORKSPACE',
        '        protocol: codex-app-server', '    capabilities:', '      sessions: supported', '      acp: supported'
    )
    Write-Manifest (Join-Path $legacyManifests 'desktop-workbuddy-enterprise.cuemesh.yaml') @(
        'apiVersion: cuemesh.dev/v1', 'kind: Team', 'metadata:', '  name: dcc-desktop-workbuddy-enterprise', 'agents:',
        '  - id: workbuddy-enterprise', '    type: workbuddy', '    name: WorkBuddy Enterprise',
        '    provider: workbuddy', '    description: 已有企业 Agent 会话的远程文本连接', '    entrypoints:',
        '      acp:', '        protocol: workbuddy-enterprise-acp',
        '        endpoint: env:CUEMESH_WORKBUDDY_ENTERPRISE_URL',
        '        session_env: CUEMESH_WORKBUDDY_ENTERPRISE_SESSION',
        '        token_env: CUEMESH_WORKBUDDY_ENTERPRISE_TOKEN', '    capabilities:',
        '      sessions: supported', '      acp: supported'
    )
    $userManifest = @(
        'apiVersion: cuemesh.dev/v1', 'kind: Team', 'metadata: {name: user-custom-team}',
        'include: [parts/user-additions.yaml]', 'agents:', '  - id: user-agent', '    type: generic',
        '    description: preserved user content', '    entrypoints:', '      acp: {command: [user-agent]}'
    )
    Write-Manifest (Join-Path $legacyManifests 'custom.cuemesh.yaml') $userManifest
    Write-Manifest (Join-Path $legacyManifests 'parts/user-additions.yaml') @(
        'apiVersion: cuemesh.dev/v1', 'kind: Team', 'metadata: {manifest: user-additions}',
        'agents: [{id: included-user-agent, type: generic, entrypoints: {acp: {command: [included]}}}]'
    )
    $beforeLegacy = Invoke-CueMeshCheck $legacyManifests
    Assert-True ($beforeLegacy.ExitCode -ne 0 -and $beforeLegacy.Output -match 'TeamNameConflict') 'Legacy fixture did not reproduce TeamNameConflict.'
    $customBefore = Get-FileSha256 (Join-Path $legacyManifests 'custom.cuemesh.yaml')
    $includeBefore = Get-FileSha256 (Join-Path $legacyManifests 'parts/user-additions.yaml')
    $legacy = Invoke-Prepare $legacyManifests
    Assert-True (!$legacy.RuntimeOnly -and $legacy.EffectiveDirectory -eq $legacyManifests) 'Known legacy templates should migrate to a passing live directory.'
    Assert-True (@($legacy.MigratedFiles).Count -eq 4) 'Expected four known legacy manifests to migrate.'
    Assert-True ([bool]$legacy.BackupDirectory -and (Test-Path -LiteralPath $legacy.BackupDirectory -PathType Container)) 'Legacy migration backup is missing.'
    Assert-True (@(Get-ChildItem -LiteralPath $legacy.BackupDirectory -File).Count -eq 4) 'Legacy migration backup is incomplete.'
    Assert-True ($customBefore -eq (Get-FileSha256 (Join-Path $legacyManifests 'custom.cuemesh.yaml'))) 'User manifest was changed during migration.'
    Assert-True ($includeBefore -eq (Get-FileSha256 (Join-Path $legacyManifests 'parts/user-additions.yaml'))) 'User include was changed during migration.'
    $legacyFirst = Start-IsolatedCueMesh $legacyHome $legacy.EffectiveDirectory 'legacy-first'
    Assert-AgentIds $legacyFirst.Agents @('dcc-main', 'codebuddy', 'codex', 'workbuddy-enterprise', 'workbuddy-local', 'workbuddy-cloud', 'user-agent') 'legacy preview'
    $legacyAgain = Invoke-Prepare $legacyManifests
    Assert-True (!$legacyAgain.RuntimeOnly -and @($legacyAgain.MigratedFiles).Count -eq 0) 'Repeated legacy preparation should be idempotent.'
    $legacySecond = Start-IsolatedCueMesh $legacyHome $legacyAgain.EffectiveDirectory 'legacy-second'
    Assert-AgentIds $legacySecond.Agents @('codebuddy', 'codex', 'workbuddy-cloud') 'second legacy launch'

    # User-edited app files and JSON manifests stay byte-for-byte intact in live storage.
    $customHome = Join-Path $testRoot 'custom/CueMesh'
    $customManifests = Join-Path $customHome 'manifests'
    New-Item -ItemType Directory -Path $customManifests -Force | Out-Null
    $fixedRuntime = Join-Path $customHome 'manifests.runtime'
    New-Item -ItemType Directory -Path $fixedRuntime | Out-Null
    Set-Content -LiteralPath (Join-Path $fixedRuntime 'owner-sentinel.txt') -Value 'must remain untouched' -Encoding ascii
    function New-JsonAgentManifest([string]$Path, [string]$TeamName, [string]$AgentId) {
        $document = [ordered]@{
            apiVersion = 'cuemesh.dev/v1'
            kind = 'Team'
            metadata = [ordered]@{ name = $TeamName; owner = 'user'; nested = [ordered]@{ keep = 'yes' } }
            agents = @([ordered]@{
                id = $AgentId; type = 'generic'; name = "$AgentId JSON"; custom_payload = 'preserve-me'
                entrypoints = [ordered]@{ acp = [ordered]@{ command = @($AgentId) } }
            })
        }
        New-Item -ItemType Directory -Path (Split-Path -Parent $Path) -Force | Out-Null
        [IO.File]::WriteAllText($Path, ($document | ConvertTo-Json -Depth 12), [Text.UTF8Encoding]::new($false))
    }
    $jsonBuddy = Join-Path $customManifests 'desktop-codebuddy.cuemesh.yaml'
    $jsonCodex = Join-Path $customManifests 'desktop-codex.cuemesh.yaml'
    New-JsonAgentManifest $jsonBuddy 'custom-codebuddy-team' 'codebuddy'
    New-JsonAgentManifest $jsonCodex 'custom-codex-team' 'codex'
    $jsonBuddyBefore = Get-FileSha256 $jsonBuddy
    $jsonCodexBefore = Get-FileSha256 $jsonCodex
    Write-Manifest (Join-Path $customManifests 'json-owned-agent.cuemesh.yaml') @(
        '{', '  "apiVersion": "cuemesh.dev/v1",', '  "kind": "Team",', '  "metadata": {"manifest": "json-owned-agent"},',
        '  "agents": [{"id": "workbuddy-local", "type": "generic", "entrypoints": {"acp": {"command": ["local"]}}}]', '}'
    )
    Write-Manifest (Join-Path $customManifests 'yaml-owned-agent.cuemesh.yaml') @(
        'apiVersion: cuemesh.dev/v1', 'kind: Team', 'metadata: {manifest: yaml-owned-agent}', 'agents:',
        "  - id: 'workbuddy-enterprise'", '    type: generic', '    entrypoints: {acp: {command: [enterprise]}}'
    )
    Write-Manifest (Join-Path $customManifests 'existing-cloud-agent.cuemesh.yaml') @(
        'apiVersion: cuemesh.dev/v1', 'kind: Team', 'metadata: {manifest: existing-cloud-agent}', 'agents:',
        '  - id: workbuddy-cloud', '    type: generic', '    entrypoints: {acp: {command: [cloud-placeholder]}}'
    )
    Write-Manifest (Join-Path $customManifests 'json-monica-agent.cuemesh.yaml') @(
        '{', '  "apiVersion": "cuemesh.dev/v1",', '  "kind": "Team",', '  "metadata": {"manifest": "json-monica-agent"},',
        '  "agents": [{"id": "monica", "type": "generic", "entrypoints": {"acp": {"command": ["monica"]}}}]', '}'
    )
    $env:CUEMESH_MONICA_URL = 'http://127.0.0.1:12345'
    $env:CUEMESH_MONICA_AGENT_ID = 'existing-json-agent'
    & (Join-Path $templateDirectory 'prepare-monica.ps1') -ManifestDirectory $customManifests
    Remove-Item Env:CUEMESH_MONICA_URL
    Remove-Item Env:CUEMESH_MONICA_AGENT_ID
    Assert-True (!(Test-Path -LiteralPath (Join-Path $customManifests 'desktop-monica.cuemesh.yaml'))) 'Monica manifest was added despite an existing JSON Agent with the same id.'
    Write-Manifest (Join-Path $customManifests 'named-user.cuemesh.yaml') @(
        'apiVersion: cuemesh.dev/v1', 'kind: Team', 'metadata: {name: named-user-team}',
        'include: [parts/named-user-part.yaml]', 'agents:', '  - id: named-user', '    type: generic',
        '    entrypoints: {acp: {command: [named]}}'
    )
    $partLines = @(
        'apiVersion: cuemesh.dev/v1', 'kind: Team', 'metadata: {manifest: named-user-part}',
        'agents: [{id: part-user, type: generic, entrypoints: {acp: {command: [part]}}}]'
    )
    Write-Manifest (Join-Path $customManifests 'parts/named-user-part.yaml') $partLines
    $custom = Invoke-Prepare $customManifests
    Assert-True ($custom.RuntimeOnly) 'Custom conflicting manifests should use an isolated runtime directory.'
    Assert-True ((Split-Path -Parent $custom.EffectiveDirectory) -eq $customHome -and (Split-Path -Leaf $custom.EffectiveDirectory) -like 'manifests.runtime-*') 'Runtime directory is not a GUID sibling of live manifests.'
    Assert-True ((Get-Content -Raw -LiteralPath (Join-Path $fixedRuntime 'owner-sentinel.txt')).Trim() -eq 'must remain untouched') 'An existing fixed runtime directory was modified.'
    Assert-True ($jsonBuddyBefore -eq (Get-FileSha256 $jsonBuddy) -and $jsonCodexBefore -eq (Get-FileSha256 $jsonCodex)) 'User-edited JSON manifests were changed in live storage.'
    Assert-True (!(Test-Path -LiteralPath (Join-Path $customManifests 'desktop-workbuddy-local.cuemesh.yaml'))) 'workbuddy-local was added despite a JSON Agent with the same id.'
    Assert-True (!(Test-Path -LiteralPath (Join-Path $customManifests 'desktop-workbuddy-enterprise.cuemesh.yaml'))) 'workbuddy-enterprise was added despite a quoted YAML Agent with the same id.'
    Assert-True (!(Test-Path -LiteralPath (Join-Path $customManifests 'desktop-workbuddy-cloud.cuemesh.yaml'))) 'workbuddy-cloud was added despite another manifest owning the same id.'
    $runtimeBuddy = Get-Content -Raw -LiteralPath (Join-Path $custom.EffectiveDirectory 'desktop-codebuddy.cuemesh.yaml') | ConvertFrom-Json
    Assert-True (!$runtimeBuddy.metadata.PSObject.Properties['name'] -and $runtimeBuddy.metadata.manifest -eq 'dcc-desktop-codebuddy') 'JSON metadata was not normalized in the runtime copy.'
    Assert-True ($runtimeBuddy.metadata.owner -eq 'user' -and $runtimeBuddy.metadata.nested.keep -eq 'yes' -and $runtimeBuddy.agents[0].custom_payload -eq 'preserve-me') 'Unknown JSON fields were not preserved.'
    Assert-True ((Get-FileSha256 (Join-Path $custom.EffectiveDirectory 'parts/named-user-part.yaml')) -eq (Get-FileSha256 (Join-Path $customManifests 'parts/named-user-part.yaml'))) 'Relative include content was not preserved in the runtime copy.'
    $customService = Start-IsolatedCueMesh $customHome $custom.EffectiveDirectory 'custom'
    Assert-AgentIds $customService.Agents @('codebuddy', 'codex', 'workbuddy-local', 'workbuddy-enterprise', 'workbuddy-cloud', 'monica', 'named-user', 'dcc-main') 'custom runtime preview'
    $customAgain = Invoke-Prepare $customManifests
    Assert-True ($customAgain.RuntimeOnly -and $customAgain.EffectiveDirectory -ne $custom.EffectiveDirectory) 'Repeated custom preparation did not create a fresh runtime directory.'
    Assert-True (Test-Path -LiteralPath $custom.EffectiveDirectory -PathType Container) 'The prior GUID runtime directory was deleted.'
    Assert-True (Test-Path -LiteralPath $fixedRuntime -PathType Container) 'The unrelated fixed runtime directory was deleted.'

    # An unparseable JSON Agent file must conservatively suppress generated copies.
    $invalidDetectionRoot = Join-Path $testRoot 'invalid-detection'
    New-Item -ItemType Directory -Path $invalidDetectionRoot -Force | Out-Null
    Set-Content -LiteralPath (Join-Path $invalidDetectionRoot 'user-invalid.cuemesh.yaml') -Value '{ "agents": [ { "id": "monica" }' -Encoding utf8
    $env:CUEMESH_MONICA_URL = 'http://127.0.0.1:12345'
    $env:CUEMESH_MONICA_AGENT_ID = 'must-not-be-added'
    $detectionOutput = @(& (Join-Path $templateDirectory 'prepare-monica.ps1') -ManifestDirectory $invalidDetectionRoot 3>&1)
    Remove-Item Env:CUEMESH_MONICA_URL
    Remove-Item Env:CUEMESH_MONICA_AGENT_ID
    Assert-True (!(Test-Path -LiteralPath (Join-Path $invalidDetectionRoot 'desktop-monica.cuemesh.yaml'))) 'An invalid JSON Agent file did not suppress Monica manifest creation.'
    Assert-True (($detectionOutput -join [Environment]::NewLine) -match 'parse.*skipped conservatively') 'The conservative invalid-JSON Agent detection was not reported.'

    # A reparse point inside the live tree must be rejected before copying.
    $linkHome = Join-Path $testRoot 'reparse/CueMesh'
    $linkManifests = Join-Path $linkHome 'manifests'
    $outside = Join-Path $testRoot 'outside'
    New-Item -ItemType Directory -Path $linkManifests, $outside -Force | Out-Null
    Set-Content -LiteralPath (Join-Path $outside 'outside-secret.txt') -Value 'outside-content' -Encoding ascii
    New-JsonAgentManifest (Join-Path $linkManifests 'desktop-codebuddy.cuemesh.yaml') 'link-buddy-team' 'codebuddy'
    New-JsonAgentManifest (Join-Path $linkManifests 'desktop-codex.cuemesh.yaml') 'link-codex-team' 'codex'
    $junction = Join-Path $linkManifests 'linked-directory'
    try {
        New-Item -ItemType Junction -Path $junction -Target $outside -ErrorAction Stop | Out-Null
        $reparseRejected = $false
        try { Invoke-Prepare $linkManifests | Out-Null } catch {
            $reparseRejected = $_.Exception.Message -match 'reparse point'
        }
        Assert-True $reparseRejected 'A manifest tree containing a junction was not rejected.'
        $runtimeCopies = @(Get-ChildItem -LiteralPath $linkHome -Directory -Force | Where-Object { $_.Name -like 'manifests.runtime-*' })
        $copiedSecret = @($runtimeCopies | ForEach-Object {
            Get-ChildItem -LiteralPath $_.FullName -Recurse -Force -Filter 'outside-secret.txt' -ErrorAction SilentlyContinue
        })
        Assert-True ($copiedSecret.Count -eq 0) 'A reparse-point target was copied outside the live manifests.'
        $reparseTestResult = 'passed'
    } catch {
        if (!$_.Exception.Message.Contains('privilege')) { throw }
        $reparseTestResult = 'skipped: junction creation requires unavailable privilege'
        Write-Warning $reparseTestResult
    }

    Write-Output "PREVIEW_MANIFEST_TESTS_OK"
    Write-Output "TEMP_ROOT=$testRoot"
    Write-Output "REPARSE_POINT_TEST=$reparseTestResult"
} catch {
    Write-Error "Preview manifest test failed in $testRoot. $($_.Exception.Message)`n$($_.ScriptStackTrace)"
    throw
}
