#requires -Version 5.1

[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ($env:OS -ne 'Windows_NT') {
    throw 'preview-launcher-security.ps1 is a Windows-only behavior test.'
}

function Assert-Condition {
    param(
        [Parameter(Mandatory = $true)][bool]$Condition,
        [Parameter(Mandatory = $true)][string]$Message
    )

    if (!$Condition) {
        throw $Message
    }
}

function Assert-PathWithinDirectory {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)][string]$Directory,
        [Parameter(Mandatory = $true)][string]$Purpose
    )

    $fullPath = [IO.Path]::GetFullPath($Path)
    $fullDirectory = [IO.Path]::GetFullPath($Directory).TrimEnd(
        [IO.Path]::DirectorySeparatorChar,
        [IO.Path]::AltDirectorySeparatorChar
    )
    $prefix = $fullDirectory + [IO.Path]::DirectorySeparatorChar
    if (!$fullPath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
        throw "Refusing $Purpose because '$fullPath' is outside '$fullDirectory'."
    }

    return $fullPath
}

$repositoryRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
$sourceLauncher = Join-Path $repositoryRoot 'scripts/windows/start-preview.ps1'
Assert-Condition (Test-Path -LiteralPath $sourceLauncher -PathType Leaf) "Missing source launcher: $sourceLauncher"

$systemTempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$testRoot = Assert-PathWithinDirectory (
    Join-Path $systemTempRoot ('dcc-mcp-preview-launcher-security-' + [Guid]::NewGuid().ToString('N'))
) $systemTempRoot 'test directory creation'
$launcherProcess = $null
$independentProcess = $null
$gatewayTreePids = @()
$gatewayDescendantToken = 'DCC_MCP_PREVIEW_SECURITY_' + [Guid]::NewGuid().ToString('N')
$independentToken = 'DCC_MCP_PREVIEW_INDEPENDENT_' + [Guid]::NewGuid().ToString('N')
$testMutexName = 'Local\DccMcpDesktopPreviewLauncherSecurity-' + [Guid]::NewGuid().ToString('N')

try {
    New-Item -ItemType Directory -Path $testRoot | Out-Null
    $copiedLauncher = Assert-PathWithinDirectory (Join-Path $testRoot 'start-preview.ps1') $testRoot 'launcher copy'
    $fakeDesktop = Assert-PathWithinDirectory (Join-Path $testRoot 'dcc-mcp-desktop.exe') $testRoot 'test Desktop stub'
    $fakeCloud = Assert-PathWithinDirectory (Join-Path $testRoot 'cuemesh.exe') $testRoot 'test CueMesh stub'
    $prepareMonica = Assert-PathWithinDirectory (Join-Path $testRoot 'prepare-monica.ps1') $testRoot 'Monica preparation stub'
    $preparePreview = Assert-PathWithinDirectory (Join-Path $testRoot 'prepare-preview-manifests.ps1') $testRoot 'preview preparation stub'
    $captureHelper = Assert-PathWithinDirectory (Join-Path $testRoot 'capture-environment.ps1') $testRoot 'environment capture helper'
    $treeHelper = Assert-PathWithinDirectory (Join-Path $testRoot 'descendant-tree.ps1') $testRoot 'multi-level descendant helper'
    $markerDirectory = Assert-PathWithinDirectory (Join-Path $testRoot 'markers') $testRoot 'environment marker directory'
    $dataDirectory = Assert-PathWithinDirectory (Join-Path $testRoot 'data') $testRoot 'launcher data directory'
    $errorMarker = Assert-PathWithinDirectory (Join-Path $testRoot 'error-presented.marker') $testRoot 'non-GUI error marker'

    Copy-Item -LiteralPath $sourceLauncher -Destination $copiedLauncher
    [IO.File]::WriteAllText($fakeDesktop, '', [Text.UTF8Encoding]::new($false))
    [IO.File]::WriteAllText($fakeCloud, '', [Text.UTF8Encoding]::new($false))
    New-Item -ItemType Directory -Path $markerDirectory, $dataDirectory -Force | Out-Null

    @'
param(
    [Parameter(Mandatory = $true)][string]$ManifestDirectory,
    [Parameter(Mandatory = $true)][string]$TemplateDirectory,
    [Parameter(Mandatory = $true)][string]$CueMeshExecutable
)
$cloudNames = @(Get-ChildItem Env: | Where-Object {
    $_.Name.StartsWith('CUEMESH_WORKBUDDY_CLOUD_', [StringComparison]::OrdinalIgnoreCase)
} | ForEach-Object { $_.Name })
$marker = [ordered]@{ any_cloud = $cloudNames.Count -gt 0; cloud_names = @($cloudNames) }
[IO.File]::WriteAllText(
    (Join-Path $env:DCC_MCP_TEST_MARKER_DIRECTORY 'prepare.json'),
    ($marker | ConvertTo-Json -Depth 4),
    [Text.UTF8Encoding]::new($false)
)
[pscustomobject]@{
    EffectiveDirectory = $ManifestDirectory
    RuntimeOnly = $false
    ReportPath = Join-Path $env:DCC_MCP_TEST_DATA_DIRECTORY 'stub-report.json'
}
'@ | Set-Content -LiteralPath $preparePreview -Encoding utf8
    @'
param([Parameter(Mandatory = $true)][string]$ManifestDirectory)
'@ | Set-Content -LiteralPath $prepareMonica -Encoding utf8

    @'
param(
    [Parameter(Mandatory = $true)][ValidateRange(0, 8)][int]$Depth,
    [Parameter(Mandatory = $true)][string]$MarkerDirectory,
    [Parameter(Mandatory = $true)][string]$Token
)
$child = $null
if ($Depth -gt 0) {
    $shellName = if ($PSVersionTable.PSEdition -eq 'Core') { 'pwsh.exe' } else { 'powershell.exe' }
    $startInfo = [Diagnostics.ProcessStartInfo]::new()
    $startInfo.FileName = Join-Path $PSHOME $shellName
    $startInfo.Arguments = "-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Depth $($Depth - 1) -MarkerDirectory `"$MarkerDirectory`" -Token $Token"
    $startInfo.UseShellExecute = $false
    $startInfo.CreateNoWindow = $true
    $startInfo.WindowStyle = [Diagnostics.ProcessWindowStyle]::Hidden
    $child = [Diagnostics.Process]::new()
    $child.StartInfo = $startInfo
    if (!$child.Start()) { throw 'Could not start the next descendant level.' }
}
$payload = [ordered]@{ depth = $Depth; pid = $PID; child_pid = if ($child) { $child.Id } else { $null }; token = $Token }
[IO.File]::WriteAllText(
    (Join-Path $MarkerDirectory "tree-$Depth.json"),
    ($payload | ConvertTo-Json -Compress),
    [Text.UTF8Encoding]::new($false)
)
Start-Sleep -Seconds 30
'@ | Set-Content -LiteralPath $treeHelper -Encoding utf8

    @'
param(
    [Parameter(Mandatory = $true)][string]$Mode,
    [Parameter(Mandatory = $true)][string]$MarkerDirectory,
    [Parameter(Mandatory = $true)][string]$Token
)
$cloudNames = @(Get-ChildItem Env: | Where-Object {
    $_.Name.StartsWith('CUEMESH_WORKBUDDY_CLOUD_', [StringComparison]::OrdinalIgnoreCase)
} | ForEach-Object { $_.Name })
$payload = [ordered]@{ mode = $Mode; any_cloud = $cloudNames.Count -gt 0; cloud_names = @($cloudNames) }
if ($Mode -eq 'gateway') {
    $shellName = if ($PSVersionTable.PSEdition -eq 'Core') { 'pwsh.exe' } else { 'powershell.exe' }
    $childStartInfo = [Diagnostics.ProcessStartInfo]::new()
    $childStartInfo.FileName = Join-Path $PSHOME $shellName
    $childStartInfo.Arguments = "-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$env:DCC_MCP_TEST_TREE_HELPER`" -Depth 1 -MarkerDirectory `"$MarkerDirectory`" -Token $Token"
    $childStartInfo.UseShellExecute = $false
    $childStartInfo.CreateNoWindow = $true
    $childStartInfo.WindowStyle = [Diagnostics.ProcessWindowStyle]::Hidden
    $descendant = [Diagnostics.Process]::new()
    $descendant.StartInfo = $childStartInfo
    if (!$descendant.Start()) { throw 'Could not start the isolated gateway descendant.' }
    $payload.descendant_pid = $descendant.Id
}
[IO.File]::WriteAllText(
    (Join-Path $MarkerDirectory "$Mode.json"),
    ($payload | ConvertTo-Json -Depth 4),
    [Text.UTF8Encoding]::new($false)
)
if ($Mode -eq 'gateway') {
    Start-Sleep -Seconds 30
} else {
        Start-Sleep -Milliseconds 1200
}
'@ | Set-Content -LiteralPath $captureHelper -Encoding utf8

    $launcherText = [IO.File]::ReadAllText($copiedLauncher)
    $productionMutex = [regex]::new([regex]::Escape("'Local\DccMcpDesktopPreviewLauncher'"))
    Assert-Condition ($productionMutex.Matches($launcherText).Count -eq 1) 'Expected exactly one preview launcher mutex.'
    $launcherText = $productionMutex.Replace($launcherText, "'$testMutexName'", 1)
    $jobAssignment = [regex]::new([regex]::Escape('$ownedJobAvailable = $true'))
    Assert-Condition ($jobAssignment.Matches($launcherText).Count -eq 1) 'Expected exactly one owned-job enablement assignment.'
    $launcherText = $jobAssignment.Replace($launcherText, '$ownedJobAvailable = $false', 1)
    $paramMatch = [regex]::Match($launcherText, '(?m)^param\([^\r\n]*\)\r?\n')
    Assert-Condition $paramMatch.Success 'Expected the preview launcher parameter block.'

    $startProcessStub = @'
function Start-Process {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [object]$ArgumentList,
        [string]$WorkingDirectory,
        [string]$WindowStyle,
        [switch]$Wait,
        [switch]$PassThru,
        [string]$RedirectStandardOutput,
        [string]$RedirectStandardError
    )

    $leaf = [IO.Path]::GetFileName($FilePath)
    if ($leaf -eq 'dcc-mcp-desktop.exe' -and $ArgumentList -eq '--prepare-portable-profile') {
        if (!$Wait -or !$PassThru -or $env:DCC_BUDDY_PORTABLE_RESERVATION -ne $env:DCC_BUDDY_HOME) {
            throw 'The gate must finish under the launcher reservation.'
        }
        if (Get-ChildItem Env:CUEMESH_WORKBUDDY_CLOUD_*) { throw 'Private configuration reached the gate.' }
        [IO.File]::WriteAllText((Join-Path $env:DCC_MCP_TEST_MARKER_DIRECTORY 'gate.marker'), 'checked')
        return [pscustomobject]@{ ExitCode = 0 }
    }
    $mode = switch ($leaf) {
        'cuemesh.exe' { 'gateway' }
        'dcc-mcp-desktop.exe' { 'desktop' }
        default { throw "Unexpected test executable: $leaf" }
    }
    $shellName = if ($PSVersionTable.PSEdition -eq 'Core') { 'pwsh.exe' } else { 'powershell.exe' }
    $shell = Join-Path $PSHOME $shellName
    $startInfo = [Diagnostics.ProcessStartInfo]::new()
    $startInfo.FileName = $shell
    $startInfo.Arguments = "-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$env:DCC_MCP_TEST_CAPTURE_HELPER`" -Mode $mode -MarkerDirectory `"$env:DCC_MCP_TEST_MARKER_DIRECTORY`" -Token $env:DCC_MCP_TEST_TREE_TOKEN"
    $startInfo.WorkingDirectory = $env:DCC_MCP_TEST_DATA_DIRECTORY
    $startInfo.UseShellExecute = $false
    $startInfo.CreateNoWindow = $true
    $startInfo.WindowStyle = [Diagnostics.ProcessWindowStyle]::Hidden
    $process = [Diagnostics.Process]::new()
    $process.StartInfo = $startInfo
    if (!$process.Start()) { throw 'Could not start the isolated launcher child stub.' }

    if ($mode -eq 'gateway') {
        $endpointFile = Join-Path $env:DCC_MCP_TEST_DATA_DIRECTORY 'CueMesh/run/cuemesh.endpoint.json'
        New-Item -ItemType Directory -Path (Split-Path -Parent $endpointFile) -Force | Out-Null
        [ordered]@{
            product = 'CueMesh'
            pid = $process.Id
            supervisor_pid = [int]$env:CUEMESH_SUPERVISOR_PID
            token_required = $true
            bind = '127.0.0.1:54321'
        } | ConvertTo-Json | Set-Content -LiteralPath $endpointFile -Encoding ascii
    }
    return $process
}

function Invoke-RestMethod {
    param(
        [Parameter(Mandatory = $true)][string]$Uri,
        [hashtable]$Headers,
        [int]$TimeoutSec
    )

    if ($Uri.EndsWith('/runtime', [StringComparison]::OrdinalIgnoreCase)) {
        return [pscustomobject]@{ product = 'CueMesh'; api_version = 'v1' }
    }
    if ($Uri.EndsWith('/agents', [StringComparison]::OrdinalIgnoreCase)) {
        return [pscustomobject]@{ agents = @([pscustomobject]@{ capabilities = [pscustomobject]@{ acp = 'supported' } }) }
    }
    throw "Unexpected test endpoint: $Uri"
}
'@
    $launcherText = $launcherText.Insert($paramMatch.Index + $paramMatch.Length, $startProcessStub + [Environment]::NewLine)

    $dialogPattern = [regex]::new(
        '(?m)^[ \t]*Add-Type -AssemblyName System\.Windows\.Forms\r?\n' +
        '[ \t]*\[System\.Windows\.Forms\.MessageBox\]::Show\(\$errorMessage, ''DCC Buddy'', ''OK'', ''Error''\) \| Out-Null[ \t]*\r?$'
    )
    $dialogMatches = $dialogPattern.Matches($launcherText)
    Assert-Condition ($dialogMatches.Count -eq 1) 'Expected exactly one error-dialog block in the copied launcher.'
    $dialogMatch = $dialogMatches[0]
    $nonGuiStub = @'
        [IO.File]::WriteAllText((Join-Path $PSScriptRoot 'error-presented.marker'), $errorMessage, [Text.UTF8Encoding]::new($false))
'@
    $launcherText = $launcherText.Substring(0, $dialogMatch.Index) + $nonGuiStub +
        $launcherText.Substring($dialogMatch.Index + $dialogMatch.Length)
    [IO.File]::WriteAllText($copiedLauncher, $launcherText, [Text.UTF8Encoding]::new($false))

    $childShellName = if ($PSVersionTable.PSEdition -eq 'Core') { 'pwsh.exe' } else { 'powershell.exe' }
    $childShell = Join-Path $PSHOME $childShellName
    Assert-Condition (Test-Path -LiteralPath $childShell -PathType Leaf) "Missing PowerShell host: $childShell"

    $startInfo = [Diagnostics.ProcessStartInfo]::new()
    $startInfo.FileName = $childShell
    $startInfo.Arguments = "-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$copiedLauncher`" -DataDirectory `"$dataDirectory`""
    $startInfo.WorkingDirectory = $testRoot
    $startInfo.UseShellExecute = $false
    $startInfo.CreateNoWindow = $true
    $startInfo.WindowStyle = [Diagnostics.ProcessWindowStyle]::Hidden
    $startInfo.RedirectStandardOutput = $true
    $startInfo.RedirectStandardError = $true

    $inheritedCloudNames = @($startInfo.EnvironmentVariables.Keys | Where-Object {
        $_.StartsWith('CUEMESH_WORKBUDDY_CLOUD_', [StringComparison]::OrdinalIgnoreCase)
    })
    foreach ($name in $inheritedCloudNames) {
        $startInfo.EnvironmentVariables.Remove($name)
    }

    $random = [Guid]::NewGuid().ToString('N')
    $taskId = "existing-task-$random"
    $token = "management-token-$random"
    $startInfo.EnvironmentVariables['CUEMESH_WORKBUDDY_CLOUD_TASK_ID'] = $taskId
    $startInfo.EnvironmentVariables['CUEMESH_WORKBUDDY_CLOUD_TOKEN'] = $token
    $startInfo.EnvironmentVariables['CUEMESH_WORKBUDDY_CLOUD_DELEGATED_ACP_HOST'] = 'delegated.example.test'
    $startInfo.EnvironmentVariables['CUEMESH_WORKBUDDY_CLOUD_TEST_SENTINEL'] = "sentinel-$random"
    $startInfo.EnvironmentVariables['DCC_MCP_TEST_CAPTURE_HELPER'] = $captureHelper
    $startInfo.EnvironmentVariables['DCC_MCP_TEST_TREE_HELPER'] = $treeHelper
    $startInfo.EnvironmentVariables['DCC_MCP_TEST_MARKER_DIRECTORY'] = $markerDirectory
    $startInfo.EnvironmentVariables['DCC_MCP_TEST_DATA_DIRECTORY'] = $dataDirectory
    $startInfo.EnvironmentVariables['DCC_MCP_TEST_TREE_TOKEN'] = $gatewayDescendantToken

    $independentStartInfo = [Diagnostics.ProcessStartInfo]::new()
    $independentStartInfo.FileName = $childShell
    $independentStartInfo.Arguments = "-NoLogo -NoProfile -NonInteractive -Command `"Start-Sleep -Seconds 30 # $independentToken`""
    $independentStartInfo.UseShellExecute = $false
    $independentStartInfo.CreateNoWindow = $true
    $independentStartInfo.WindowStyle = [Diagnostics.ProcessWindowStyle]::Hidden
    $independentProcess = [Diagnostics.Process]::new()
    $independentProcess.StartInfo = $independentStartInfo
    Assert-Condition $independentProcess.Start() 'Failed to start the unrelated-service sentinel.'

    $launcherProcess = [Diagnostics.Process]::new()
    $launcherProcess.StartInfo = $startInfo
    Assert-Condition $launcherProcess.Start() 'Failed to start the isolated preview launcher.'
    $stdoutTask = $launcherProcess.StandardOutput.ReadToEndAsync()
    $stderrTask = $launcherProcess.StandardError.ReadToEndAsync()
    if (!$launcherProcess.WaitForExit(45000)) {
        throw 'The isolated preview launcher did not exit within 45 seconds.'
    }
    $stdout = $stdoutTask.GetAwaiter().GetResult()
    $stderr = $stderrTask.GetAwaiter().GetResult()
    Assert-Condition ($launcherProcess.ExitCode -eq 0) "The isolated launcher exited with code $($launcherProcess.ExitCode): $stderr"
    if (Test-Path -LiteralPath $errorMarker) {
        throw "The isolated launcher presented an error: $([IO.File]::ReadAllText($errorMarker))"
    }

    Assert-Condition (Test-Path -LiteralPath (Join-Path $markerDirectory 'gate.marker')) 'Missing profile gate.'
    $prepareCapture = Get-Content -Raw -LiteralPath (Join-Path $markerDirectory 'prepare.json') | ConvertFrom-Json
    $gatewayCapture = Get-Content -Raw -LiteralPath (Join-Path $markerDirectory 'gateway.json') | ConvertFrom-Json
    $desktopCapture = Get-Content -Raw -LiteralPath (Join-Path $markerDirectory 'desktop.json') | ConvertFrom-Json
    $treeCaptures = @(Get-ChildItem -LiteralPath $markerDirectory -Filter 'tree-*.json' -File |
        ForEach-Object { Get-Content -Raw -LiteralPath $_.FullName | ConvertFrom-Json } |
        Sort-Object depth -Descending)
    Assert-Condition ($treeCaptures.Count -eq 2) 'The isolated gateway did not create two descendant levels.'
    Assert-Condition ((@($treeCaptures | ForEach-Object { [int]$_.depth }) -join ',') -eq '1,0') 'The isolated gateway descendant depths are incomplete.'
    $gatewayTreePids = @($treeCaptures | ForEach-Object { [int]$_.pid })

    Assert-Condition (!$prepareCapture.any_cloud) 'Cloud configuration reached preview preparation before the private gateway was spawned.'
    Assert-Condition $gatewayCapture.any_cloud 'Cloud configuration did not reach the private CueMesh gateway.'
    foreach ($name in @(
        'CUEMESH_WORKBUDDY_CLOUD_TASK_ID',
        'CUEMESH_WORKBUDDY_CLOUD_TOKEN',
        'CUEMESH_WORKBUDDY_CLOUD_DELEGATED_ACP_HOST',
        'CUEMESH_WORKBUDDY_CLOUD_TEST_SENTINEL'
    )) {
        Assert-Condition (@($gatewayCapture.cloud_names) -contains $name) "The private CueMesh gateway did not inherit $name."
    }
    Assert-Condition (!$desktopCapture.any_cloud) 'Cloud configuration reached the Desktop process.'
    Assert-Condition (!$stdout.Contains($taskId) -and !$stderr.Contains($taskId)) 'The isolated task ID was written to launcher output.'
    Assert-Condition (!$stdout.Contains($token) -and !$stderr.Contains($token)) 'The isolated management token was written to launcher output.'
    foreach ($treePid in $gatewayTreePids) {
        Assert-Condition ($null -eq (Get-Process -Id $treePid -ErrorAction SilentlyContinue)) "The launcher fallback left private descendant PID $treePid running."
    }
    $independentProcess.Refresh()
    Assert-Condition (!$independentProcess.HasExited) 'The launcher stopped an unrelated process outside its service tree.'

    Write-Output 'PREVIEW_LAUNCHER_SECURITY_OK'
    Write-Output 'ASSERT: preview preparation did not inherit CUEMESH_WORKBUDDY_CLOUD_* variables.'
    Write-Output 'ASSERT: only the private CueMesh gateway inherited cloud-task configuration.'
    Write-Output 'ASSERT: Desktop did not inherit cloud-task configuration or write test secrets to output.'
    Write-Output 'ASSERT: the fallback stopped a multi-level private gateway tree and retained an unrelated sentinel process.'
} finally {
    $testProcesses = @(Get-CimInstance Win32_Process | Where-Object {
        ([string]$_.CommandLine).Contains($gatewayDescendantToken)
    })
    foreach ($testProcess in $testProcesses) {
        Stop-Process -Id ([int]$testProcess.ProcessId) -Force -ErrorAction SilentlyContinue
    }
    if ($gatewayTreePids.Count -gt 0) {
        foreach ($treePid in $gatewayTreePids) {
            $testProcess = Get-CimInstance Win32_Process -Filter "ProcessId=$treePid" -ErrorAction SilentlyContinue
            if ($testProcess -and ([string]$testProcess.CommandLine).Contains($gatewayDescendantToken)) {
                Stop-Process -Id $treePid -Force -ErrorAction SilentlyContinue
            }
        }
    }

    if ($null -ne $independentProcess) {
        try {
            $independentProcess.Refresh()
            if (!$independentProcess.HasExited) {
                $independentProcess.Kill()
                $independentProcess.WaitForExit(5000) | Out-Null
            }
        } finally {
            $independentProcess.Dispose()
        }
    }

    if ($null -ne $launcherProcess) {
        try {
            $launcherProcess.Refresh()
            if (!$launcherProcess.HasExited) {
                $launcherProcess.Kill()
                $launcherProcess.WaitForExit(5000) | Out-Null
            }
        } finally {
            $launcherProcess.Dispose()
        }
    }

    if ($null -ne $testRoot -and (Test-Path -LiteralPath $testRoot)) {
        $resolvedTemp = (Resolve-Path -LiteralPath $systemTempRoot).Path
        $cleanupTarget = Assert-PathWithinDirectory ((Resolve-Path -LiteralPath $testRoot).Path) $resolvedTemp 'temporary directory cleanup'
        $cleanupItems = @((Get-Item -LiteralPath $cleanupTarget -Force)) + @(Get-ChildItem -LiteralPath $cleanupTarget -Recurse -Force)
        if (@($cleanupItems | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint }).Count -gt 0) {
            throw 'Refusing to clean a test directory containing a reparse point.'
        }
        Remove-Item -LiteralPath $cleanupTarget -Recurse -Force
    }
}
