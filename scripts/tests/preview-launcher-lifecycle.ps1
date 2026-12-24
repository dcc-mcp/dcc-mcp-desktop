#requires -Version 5.1

[CmdletBinding()]
param([Parameter(Mandatory = $true)][string]$CueMeshExecutable)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ($env:OS -ne 'Windows_NT') {
    throw 'preview-launcher-lifecycle.ps1 is a Windows-only behavior test.'
}

function Assert-Condition {
    param(
        [Parameter(Mandatory = $true)][bool]$Condition,
        [Parameter(Mandatory = $true)][string]$Message
    )

    if (!$Condition) { throw $Message }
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

function Stop-TestProcessTree {
    param(
        [Parameter(Mandatory = $true)][int]$RootPid,
        [Parameter(Mandatory = $true)][string]$ExpectedCommandLine
    )

    $root = Get-CimInstance Win32_Process -Filter "ProcessId = $RootPid" -ErrorAction SilentlyContinue
    if (!$root -or !([string]$root.CommandLine).Contains($ExpectedCommandLine)) { return }

    $all = @(Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId)
    $byParent = @{}
    foreach ($process in $all) {
        $parentId = [int]$process.ParentProcessId
        if (!$byParent.ContainsKey($parentId)) {
            $byParent[$parentId] = [Collections.Generic.List[int]]::new()
        }
        $byParent[$parentId].Add([int]$process.ProcessId)
    }
    $descendants = [Collections.Generic.List[int]]::new()
    $pending = [Collections.Generic.Queue[int]]::new()
    $pending.Enqueue($RootPid)
    while ($pending.Count -gt 0) {
        $parentId = $pending.Dequeue()
        if (!$byParent.ContainsKey($parentId)) { continue }
        foreach ($childId in $byParent[$parentId]) {
            if ($descendants.Add($childId)) { $pending.Enqueue($childId) }
        }
    }
    $ids = $descendants.ToArray()
    [Array]::Reverse($ids)
    foreach ($childId in $ids) {
        Stop-Process -Id $childId -Force -ErrorAction SilentlyContinue
    }
    Stop-Process -Id $RootPid -Force -ErrorAction SilentlyContinue
}

function Wait-ForPath {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)][Diagnostics.Process]$Process,
        [string]$ErrorMarker,
        [object]$StdoutTask,
        [object]$StderrTask,
        [int]$TimeoutSeconds = 45
    )

    $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    while ([DateTime]::UtcNow -lt $deadline) {
        if (Test-Path -LiteralPath $Path -PathType Leaf) { return }
        $Process.Refresh()
        if ($Process.HasExited) {
            $diagnostics = @()
            if ($ErrorMarker -and (Test-Path -LiteralPath $ErrorMarker)) {
                $diagnostics += [IO.File]::ReadAllText($ErrorMarker)
            }
            if ($StderrTask) {
                $diagnostics += $StderrTask.GetAwaiter().GetResult()
            }
            throw "The lifecycle launcher exited with code $($Process.ExitCode) before creating $Path. $($diagnostics -join [Environment]::NewLine)"
        }
        Start-Sleep -Milliseconds 100
    }
    throw "Timed out waiting for $Path."
}

$repositoryRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
$sourceDirectory = Join-Path $repositoryRoot 'scripts/windows'
$sourceLauncher = Join-Path $sourceDirectory 'start-preview.ps1'
$cueMeshSource = (Resolve-Path -LiteralPath $CueMeshExecutable).Path
Assert-Condition (Test-Path -LiteralPath $sourceLauncher -PathType Leaf) "Missing source launcher: $sourceLauncher"

$systemTempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$testRoot = Assert-PathWithinDirectory (
    Join-Path $systemTempRoot ('dcc-mcp-preview-launcher-lifecycle-' + [Guid]::NewGuid().ToString('N'))
) $systemTempRoot 'test directory creation'
$launcherProcess = $null
$sentinel = $null
$cueMeshPid = $null
$desktopPid = $null
$abruptLauncher = $null
$abruptCueMeshPid = $null
$abruptDesktopPid = $null
$copiedLauncher = $null
$desktopHelper = $null
$treeToken = 'DCC_MCP_PREVIEW_LIFECYCLE_' + [Guid]::NewGuid().ToString('N')
$testMutexName = 'Local\DccMcpDesktopPreviewLauncherLifecycle-' + [Guid]::NewGuid().ToString('N')

try {
    New-Item -ItemType Directory -Path $testRoot | Out-Null
    Copy-Item -Path (Join-Path $sourceDirectory '*') -Destination $testRoot -Recurse
    Copy-Item -LiteralPath $cueMeshSource -Destination (Join-Path $testRoot 'cuemesh.exe')
    [IO.File]::WriteAllText((Join-Path $testRoot 'dcc-mcp-desktop.exe'), '', [Text.UTF8Encoding]::new($false))

    $desktopHelper = Assert-PathWithinDirectory (Join-Path $testRoot 'desktop-helper.ps1') $testRoot 'Desktop helper'
    $desktopMarker = Assert-PathWithinDirectory (Join-Path $testRoot 'desktop.started.json') $testRoot 'Desktop marker'
    $errorMarker = Assert-PathWithinDirectory (Join-Path $testRoot 'error-presented.marker') $testRoot 'error marker'
    @'
param([Parameter(Mandatory = $true)][string]$Marker)
[IO.File]::WriteAllText($Marker, ([ordered]@{
    pid = $PID
    token = $env:DCC_MCP_TEST_TREE_TOKEN
} | ConvertTo-Json -Compress), [Text.UTF8Encoding]::new($false))
$delay = 1200
if ($env:DCC_MCP_TEST_DESKTOP_DELAY_MS) { $delay = [int]$env:DCC_MCP_TEST_DESKTOP_DELAY_MS }
Start-Sleep -Milliseconds $delay
'@ | Set-Content -LiteralPath $desktopHelper -Encoding utf8

    $copiedLauncher = Join-Path $testRoot 'start-preview.ps1'
    $launcherText = [IO.File]::ReadAllText($copiedLauncher)
    $productionMutex = [regex]::new([regex]::Escape("'Local\DccMcpDesktopPreviewLauncher'"))
    Assert-Condition ($productionMutex.Matches($launcherText).Count -eq 1) 'Expected exactly one preview launcher mutex.'
    $launcherText = $productionMutex.Replace($launcherText, "'$testMutexName'", 1)

    $paramMatch = [regex]::Match($launcherText, '(?m)^param\([^\r\n]*\)\r?\n')
    Assert-Condition $paramMatch.Success 'Expected the preview launcher parameter block.'
    $desktopStub = @'
$moduleStartProcess = Get-Command -Name Start-Process -CommandType Cmdlet -ErrorAction Stop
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
    if ([IO.Path]::GetFileName($FilePath) -ne 'dcc-mcp-desktop.exe') {
        return & $moduleStartProcess @PSBoundParameters
    }
    if ($ArgumentList -eq '--prepare-portable-profile') {
        if (!$Wait -or !$PassThru -or $env:DCC_BUDDY_PORTABLE_RESERVATION -ne $env:DCC_BUDDY_HOME) {
            throw 'The launcher must wait for its profile gate.'
        }
        return [pscustomobject]@{ ExitCode = 0 }
    }
    $shellName = if ($PSVersionTable.PSEdition -eq 'Core') { 'pwsh.exe' } else { 'powershell.exe' }
    $startInfo = [Diagnostics.ProcessStartInfo]::new()
    $startInfo.FileName = Join-Path $PSHOME $shellName
    $startInfo.Arguments = "-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$env:DCC_MCP_TEST_DESKTOP_HELPER`" -Marker `"$env:DCC_MCP_TEST_DESKTOP_MARKER`""
    $startInfo.WorkingDirectory = $env:DCC_MCP_TEST_DATA_DIRECTORY
    $startInfo.UseShellExecute = $false
    $startInfo.CreateNoWindow = $true
    $startInfo.WindowStyle = [Diagnostics.ProcessWindowStyle]::Hidden
    $process = [Diagnostics.Process]::new()
    $process.StartInfo = $startInfo
    if (!$process.Start()) { throw 'Could not start the isolated Desktop helper.' }
    return $process
}
'@
    $launcherText = $launcherText.Insert($paramMatch.Index + $paramMatch.Length, $desktopStub + [Environment]::NewLine)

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
    $startInfo.Arguments = "-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$copiedLauncher`" -DataDirectory `"$testRoot/data`""
    $startInfo.WorkingDirectory = $testRoot
    $startInfo.UseShellExecute = $false
    $startInfo.CreateNoWindow = $true
    $startInfo.WindowStyle = [Diagnostics.ProcessWindowStyle]::Hidden
    $startInfo.RedirectStandardOutput = $true
    $startInfo.RedirectStandardError = $true
    $inheritedCueMesh = @($startInfo.EnvironmentVariables.Keys | Where-Object {
        $_.StartsWith('CUEMESH_', [StringComparison]::OrdinalIgnoreCase) -or
        $_.StartsWith('DCC_MCP_DESKTOP_CUEMESH_', [StringComparison]::OrdinalIgnoreCase)
    })
    foreach ($name in $inheritedCueMesh) { $startInfo.EnvironmentVariables.Remove($name) }
    $startInfo.EnvironmentVariables['DCC_MCP_TEST_DESKTOP_HELPER'] = $desktopHelper
    $startInfo.EnvironmentVariables['DCC_MCP_TEST_DESKTOP_MARKER'] = $desktopMarker
    $startInfo.EnvironmentVariables['DCC_MCP_TEST_DATA_DIRECTORY'] = Join-Path $testRoot 'data'
    $startInfo.EnvironmentVariables['DCC_MCP_TEST_DESKTOP_DELAY_MS'] = '1200'
    $startInfo.EnvironmentVariables['DCC_MCP_TEST_TREE_TOKEN'] = $treeToken

    $sentinelInfo = [Diagnostics.ProcessStartInfo]::new()
    $sentinelInfo.FileName = $childShell
    # Outlive both 45-second startup windows and their teardown checks. The
    # finally block always stops this independent control process.
    $sentinelInfo.Arguments = "-NoLogo -NoProfile -NonInteractive -Command `"Start-Sleep -Seconds 240 # $treeToken-sentinel`""
    $sentinelInfo.UseShellExecute = $false
    $sentinelInfo.CreateNoWindow = $true
    $sentinelInfo.WindowStyle = [Diagnostics.ProcessWindowStyle]::Hidden
    $sentinel = [Diagnostics.Process]::new()
    $sentinel.StartInfo = $sentinelInfo
    Assert-Condition $sentinel.Start() 'Failed to start the unrelated-service sentinel.'

    $launcherProcess = [Diagnostics.Process]::new()
    $launcherProcess.StartInfo = $startInfo
    Assert-Condition $launcherProcess.Start() 'Failed to start the isolated lifecycle launcher.'
    $stdoutTask = $launcherProcess.StandardOutput.ReadToEndAsync()
    $stderrTask = $launcherProcess.StandardError.ReadToEndAsync()

    $endpointFile = Join-Path $testRoot 'data/CueMesh/run/cuemesh.endpoint.json'
    Wait-ForPath $desktopMarker $launcherProcess $errorMarker $stdoutTask $stderrTask
    Wait-ForPath $endpointFile $launcherProcess $errorMarker $stdoutTask $stderrTask
    $desktopState = Get-Content -Raw -LiteralPath $desktopMarker | ConvertFrom-Json
    $endpoint = Get-Content -Raw -LiteralPath $endpointFile | ConvertFrom-Json
    $desktopPid = [int]$desktopState.pid
    $cueMeshPid = [int]$endpoint.pid
    Assert-Condition ($endpoint.product -eq 'CueMesh' -and $endpoint.supervisor_pid -eq $launcherProcess.Id) 'The private CueMesh endpoint is not owned by this launcher.'
    Assert-Condition ($null -ne (Get-Process -Id $cueMeshPid -ErrorAction SilentlyContinue)) 'The private CueMesh process was not running when Desktop started.'

    if (!$launcherProcess.WaitForExit(30000)) {
        throw 'The lifecycle launcher did not exit after its Desktop helper exited.'
    }
    $stdout = $stdoutTask.GetAwaiter().GetResult()
    $stderr = $stderrTask.GetAwaiter().GetResult()
    if (Test-Path -LiteralPath $errorMarker) {
        throw "The lifecycle launcher presented an error: $([IO.File]::ReadAllText($errorMarker))"
    }
    Assert-Condition ($launcherProcess.ExitCode -eq 0) "The lifecycle launcher exited with code $($launcherProcess.ExitCode): $stderr"

    $deadline = [DateTime]::UtcNow.AddSeconds(10)
    while ((Get-Process -Id $cueMeshPid -ErrorAction SilentlyContinue) -and [DateTime]::UtcNow -lt $deadline) {
        Start-Sleep -Milliseconds 100
    }
    Assert-Condition ($null -eq (Get-Process -Id $cueMeshPid -ErrorAction SilentlyContinue)) 'Desktop exit left the private CueMesh daemon running.'
    Assert-Condition ($null -eq (Get-Process -Id $desktopPid -ErrorAction SilentlyContinue)) 'The test Desktop helper remained running.'
    $sentinel.Refresh()
    Assert-Condition (!$sentinel.HasExited) 'Launcher cleanup stopped an unrelated sentinel process.'
    Assert-Condition (!$stdout.Contains($treeToken) -and !$stderr.Contains($treeToken)) 'Private lifecycle data leaked into launcher output.'

    # A host that terminates the launcher without running finally must still not
    # leave its private daemon or Desktop process behind.
    $abruptMarker = Assert-PathWithinDirectory (Join-Path $testRoot 'desktop-abrupt.started.json') $testRoot 'abrupt Desktop marker'
    $abruptDataDirectory = Assert-PathWithinDirectory (Join-Path $testRoot 'data-abrupt') $testRoot 'abrupt launcher data directory'
    New-Item -ItemType Directory -Path $abruptDataDirectory -Force | Out-Null
    $startInfo.EnvironmentVariables['DCC_MCP_TEST_DESKTOP_MARKER'] = $abruptMarker
    $startInfo.EnvironmentVariables['DCC_MCP_TEST_DATA_DIRECTORY'] = $abruptDataDirectory
    $startInfo.EnvironmentVariables['DCC_MCP_TEST_DESKTOP_DELAY_MS'] = '30000'
    $abruptStartInfo = [Diagnostics.ProcessStartInfo]::new()
    $abruptStartInfo.FileName = $startInfo.FileName
    $abruptStartInfo.Arguments = "-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$copiedLauncher`" -DataDirectory `"$abruptDataDirectory`""
    $abruptStartInfo.WorkingDirectory = $startInfo.WorkingDirectory
    $abruptStartInfo.UseShellExecute = $false
    $abruptStartInfo.CreateNoWindow = $true
    $abruptStartInfo.WindowStyle = [Diagnostics.ProcessWindowStyle]::Hidden
    $abruptStartInfo.RedirectStandardOutput = $true
    $abruptStartInfo.RedirectStandardError = $true
    foreach ($entry in $startInfo.EnvironmentVariables.GetEnumerator()) {
        $abruptStartInfo.EnvironmentVariables[$entry.Key] = $entry.Value
    }
    $abruptLauncher = [Diagnostics.Process]::new()
    $abruptLauncher.StartInfo = $abruptStartInfo
    Assert-Condition $abruptLauncher.Start() 'Failed to start the abrupt-exit lifecycle launcher.'
    $abruptStdoutTask = $abruptLauncher.StandardOutput.ReadToEndAsync()
    $abruptStderrTask = $abruptLauncher.StandardError.ReadToEndAsync()
    $abruptEndpointFile = Join-Path $abruptDataDirectory 'CueMesh/run/cuemesh.endpoint.json'
    Wait-ForPath $abruptEndpointFile $abruptLauncher $errorMarker $abruptStdoutTask $abruptStderrTask
    Wait-ForPath $abruptMarker $abruptLauncher $errorMarker $abruptStdoutTask $abruptStderrTask
    $abruptDesktop = Get-Content -Raw -LiteralPath $abruptMarker | ConvertFrom-Json
    $abruptEndpoint = Get-Content -Raw -LiteralPath $abruptEndpointFile | ConvertFrom-Json
    $abruptDesktopPid = [int]$abruptDesktop.pid
    $abruptCueMeshPid = [int]$abruptEndpoint.pid
    Assert-Condition ($abruptEndpoint.supervisor_pid -eq $abruptLauncher.Id) 'The abrupt-exit daemon endpoint is not owned by its launcher.'
    $abruptLauncher.Kill()
    Assert-Condition $abruptLauncher.WaitForExit(10000) 'The abrupt-exit launcher did not terminate.'
    $deadline = [DateTime]::UtcNow.AddSeconds(10)
    while (([DateTime]::UtcNow -lt $deadline) -and
        ((Get-Process -Id $abruptCueMeshPid -ErrorAction SilentlyContinue) -or
            (Get-Process -Id $abruptDesktopPid -ErrorAction SilentlyContinue))) {
        Start-Sleep -Milliseconds 100
    }
    Assert-Condition ($null -eq (Get-Process -Id $abruptCueMeshPid -ErrorAction SilentlyContinue)) 'Abrupt launcher exit left the private CueMesh daemon running.'
    Assert-Condition ($null -eq (Get-Process -Id $abruptDesktopPid -ErrorAction SilentlyContinue)) 'Abrupt launcher exit left its Desktop process running.'
    $sentinel.Refresh()
    Assert-Condition (!$sentinel.HasExited) 'Abrupt launcher cleanup stopped an unrelated sentinel process.'

    Write-Output 'PREVIEW_LAUNCHER_LIFECYCLE_OK'
    Write-Output "ASSERT: private CueMesh PID $cueMeshPid was owned by launcher PID $($launcherProcess.Id)."
    Write-Output 'ASSERT: Desktop exit stopped the private CueMesh daemon and preserved an unrelated sentinel.'
    Write-Output 'ASSERT: abrupt launcher exit closed its owned job and stopped only its Desktop and CueMesh processes.'
} finally {
    if ($null -ne $abruptLauncher) {
        try {
            $abruptLauncher.Refresh()
            if (!$abruptLauncher.HasExited) {
                Stop-TestProcessTree -RootPid $abruptLauncher.Id -ExpectedCommandLine $copiedLauncher
            }
        } finally {
            $abruptLauncher.Dispose()
        }
    }
    if ($null -ne $abruptCueMeshPid) {
        Stop-TestProcessTree -RootPid $abruptCueMeshPid -ExpectedCommandLine (Join-Path $testRoot 'cuemesh.exe')
    }
    if ($null -ne $abruptDesktopPid -and $desktopHelper) {
        Stop-TestProcessTree -RootPid $abruptDesktopPid -ExpectedCommandLine $desktopHelper
    }
    if ($null -ne $launcherProcess) {
        try {
            $launcherProcess.Refresh()
            if (!$launcherProcess.HasExited) {
                $launcherFragment = if ($copiedLauncher) { $copiedLauncher } else { $testRoot }
                Stop-TestProcessTree -RootPid $launcherProcess.Id -ExpectedCommandLine $launcherFragment
            }
        } finally {
            $launcherProcess.Dispose()
        }
    }
    if ($null -ne $cueMeshPid) {
        Stop-TestProcessTree -RootPid $cueMeshPid -ExpectedCommandLine (Join-Path $testRoot 'cuemesh.exe')
    }
    if ($null -ne $sentinel) {
        try {
            $sentinel.Refresh()
            if (!$sentinel.HasExited) {
                $sentinel.Kill()
                $sentinel.WaitForExit(5000) | Out-Null
            }
        } finally {
            $sentinel.Dispose()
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
