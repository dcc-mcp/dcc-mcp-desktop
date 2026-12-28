#requires -Version 5.1

[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ($env:OS -ne 'Windows_NT') {
    throw 'preview-launcher-exit.ps1 is a Windows-only behavior test.'
}

$mutexName = 'Local\DccBuddyPreviewExit-' + [Guid]::NewGuid().ToString('N')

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

function Wait-ForLauncherMarker {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)][Diagnostics.Process]$LauncherProcess,
        [int]$TimeoutSeconds = 15
    )

    $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    while ([DateTime]::UtcNow -lt $deadline) {
        if (Test-Path -LiteralPath $Path -PathType Leaf) {
            return
        }

        $LauncherProcess.Refresh()
        if ($LauncherProcess.HasExited) {
            throw "The copied launcher exited with code $($LauncherProcess.ExitCode) before presenting its error."
        }

        Start-Sleep -Milliseconds 50
    }

    throw "The copied launcher did not create '$Path' within $TimeoutSeconds seconds."
}

$probeMutex = [Threading.Mutex]::new($false, $mutexName)
$probeOwned = $false
try {
    try {
        $probeOwned = $probeMutex.WaitOne(0)
    } catch [Threading.AbandonedMutexException] {
        $probeOwned = $true
    }
} finally {
    if ($probeOwned) {
        $probeMutex.ReleaseMutex()
    }
    $probeMutex.Dispose()
}

if (!$probeOwned) {
    [Console]::Error.WriteLine("BLOCKED: '$mutexName' is already owned by another process. No launcher was started.")
    exit 2
}

$repositoryRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
$sourceLauncher = Join-Path $repositoryRoot 'scripts/windows/start-preview.ps1'
Assert-Condition (Test-Path -LiteralPath $sourceLauncher -PathType Leaf) "Missing source launcher: $sourceLauncher"

$systemTempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$testRoot = [IO.Path]::GetFullPath(
    (Join-Path $systemTempRoot ('dcc-mcp-preview-launcher-exit-' + [Guid]::NewGuid().ToString('N')))
)
$testRoot = Assert-PathWithinDirectory $testRoot $systemTempRoot 'test directory creation'

$launcherProcess = $null
$launcherStarted = $false
$presentationMutex = $null
$presentationMutexOwned = $false

try {
    New-Item -ItemType Directory -Path $testRoot | Out-Null

    $copiedLauncher = Assert-PathWithinDirectory (Join-Path $testRoot 'start-preview.ps1') $testRoot 'launcher copy'
    $errorMarker = Assert-PathWithinDirectory (Join-Path $testRoot 'error-presented.marker') $testRoot 'error marker creation'
    $releaseMarker = Assert-PathWithinDirectory (Join-Path $testRoot 'release-error-presentation.marker') $testRoot 'release marker creation'
    $dataDirectory = Assert-PathWithinDirectory (Join-Path $testRoot 'data') $testRoot 'launcher data directory'

    Copy-Item -LiteralPath $sourceLauncher -Destination $copiedLauncher
    $launcherText = [IO.File]::ReadAllText($copiedLauncher)
    $productionMutex = "'Local\DccMcpDesktopPreviewLauncher'"
    Assert-Condition ($launcherText.Contains($productionMutex)) 'The preview launcher mutex changed.'
    $launcherText = $launcherText.Replace($productionMutex, "'$mutexName'")
    $dialogPattern = [regex]::new(
        '(?m)^[ \t]*Add-Type -AssemblyName System\.Windows\.Forms\r?\n' +
        '[ \t]*\[System\.Windows\.Forms\.MessageBox\]::Show\(\$errorMessage, ''DCC Buddy'', ''OK'', ''Error''\) \| Out-Null[ \t]*\r?$'
    )
    $dialogMatches = $dialogPattern.Matches($launcherText)
    Assert-Condition ($dialogMatches.Count -eq 1) 'Expected exactly one error-dialog block in the copied launcher.'

    $nonGuiStub = @'
        $stubMarker = Join-Path $PSScriptRoot 'error-presented.marker'
        $stubRelease = Join-Path $PSScriptRoot 'release-error-presentation.marker'
        [IO.File]::WriteAllText($stubMarker, $errorMessage, [Text.UTF8Encoding]::new($false))
        $stubDeadline = [DateTime]::UtcNow.AddSeconds(30)
        while (!(Test-Path -LiteralPath $stubRelease) -and [DateTime]::UtcNow -lt $stubDeadline) {
            Start-Sleep -Milliseconds 100
        }
'@

    $dialogMatch = $dialogMatches[0]
    $stubbedLauncherText = $launcherText.Substring(0, $dialogMatch.Index) +
        $nonGuiStub +
        $launcherText.Substring($dialogMatch.Index + $dialogMatch.Length)
    [IO.File]::WriteAllText($copiedLauncher, $stubbedLauncherText, [Text.UTF8Encoding]::new($false))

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

    $launcherProcess = [Diagnostics.Process]::new()
    $launcherProcess.StartInfo = $startInfo
    $launcherStarted = $launcherProcess.Start()
    if (!$launcherStarted) {
        throw 'Failed to start the isolated preview launcher process.'
    }

    $stdoutTask = $launcherProcess.StandardOutput.ReadToEndAsync()
    $stderrTask = $launcherProcess.StandardError.ReadToEndAsync()

    Wait-ForLauncherMarker $errorMarker $launcherProcess
    $presentedError = [IO.File]::ReadAllText($errorMarker)
    Assert-Condition ($presentedError -match 'portable bundle is incomplete') "Unexpected launcher error: $presentedError"

    $launcherProcess.Refresh()
    Assert-Condition (!$launcherProcess.HasExited) 'The error stub was expected to keep the launcher process running.'

    $presentationMutex = [Threading.Mutex]::new($false, $mutexName)
    try {
        $presentationMutexOwned = $presentationMutex.WaitOne([TimeSpan]::FromSeconds(3))
    } catch [Threading.AbandonedMutexException] {
        $presentationMutexOwned = $true
    }
    Assert-Condition $presentationMutexOwned "The launcher still owned '$mutexName' while its error presentation was blocked."

    $launcherProcess.Refresh()
    Assert-Condition (!$launcherProcess.HasExited) 'The launcher exited before the mutex assertion completed.'

    if ($presentationMutexOwned) {
        $presentationMutex.ReleaseMutex()
        $presentationMutexOwned = $false
    }

    [IO.File]::WriteAllText($releaseMarker, 'release', [Text.UTF8Encoding]::new($false))
    if (!$launcherProcess.WaitForExit(10000)) {
        throw 'The copied launcher did not exit after its non-GUI error presentation was released.'
    }
    $launcherProcess.Refresh()
    Assert-Condition ($launcherProcess.HasExited) 'The copied launcher process was not marked as exited.'
    Assert-Condition ($launcherProcess.ExitCode -eq 1) "Expected launcher exit code 1, got $($launcherProcess.ExitCode)."

    $stderr = $stderrTask.GetAwaiter().GetResult()
    Assert-Condition ($stderr -match 'portable bundle is incomplete') "The launcher did not report its dependency failure to stderr: $stderr"

    Write-Output 'PASS: preview launcher released the isolated mutex before non-GUI error presentation.'
    Write-Output 'ASSERT: the error marker existed while the launcher process was still running.'
    Write-Output 'ASSERT: the same named mutex was acquired while error presentation remained blocked.'
    Write-Output 'ASSERT: releasing the test presentation stub ended the launcher with exit code 1.'
} finally {
    if ($presentationMutexOwned -and $null -ne $presentationMutex) {
        try {
            $presentationMutex.ReleaseMutex()
        } finally {
            $presentationMutexOwned = $false
        }
    }
    if ($null -ne $presentationMutex) {
        $presentationMutex.Dispose()
    }

    if ($launcherStarted -and $null -ne $launcherProcess) {
        try {
            $launcherProcess.Refresh()
            if (!$launcherProcess.HasExited) {
                $launcherProcess.Kill()
                if (!$launcherProcess.WaitForExit(5000)) {
                    throw "Test launcher process $($launcherProcess.Id) did not terminate after cleanup."
                }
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
