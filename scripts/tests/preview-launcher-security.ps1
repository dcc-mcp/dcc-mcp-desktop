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
$sourceDirectory = Split-Path -Parent $sourceLauncher
$copiedLauncher = Join-Path $testRoot 'start-preview.ps1'
$fakeDesktop = Join-Path $testRoot 'dcc-mcp-desktop.exe'
$fakeGateway = Join-Path $testRoot 'cuemesh.exe'
$testMutexName = 'Local\DccBuddyPreviewSecurity-' + [Guid]::NewGuid().ToString('N')
$testSecret = 'fixture-' + [Guid]::NewGuid().ToString('N')
$childShell = Join-Path $PSHOME $(if ($PSVersionTable.PSEdition -eq 'Core') { 'pwsh.exe' } else { 'powershell.exe' })
$children = [Collections.Generic.List[Diagnostics.Process]]::new()

function Start-TestLauncher([string]$Directory) {
    $info = [Diagnostics.ProcessStartInfo]::new()
    $info.FileName = $childShell
    $info.Arguments = '-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}" -DataDirectory "{1}"' -f $copiedLauncher, $Directory
    $info.WorkingDirectory = $testRoot
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.EnvironmentVariables.Clear()
    foreach ($name in @('SystemRoot','WINDIR','COMSPEC','PATHEXT','SystemDrive','ProgramFiles','ProgramFiles(x86)')) {
        $value = [Environment]::GetEnvironmentVariable($name)
        if ($value) { $info.EnvironmentVariables[$name] = $value }
    }
    $info.EnvironmentVariables['Path'] = "$PSHOME;$env:SystemRoot\System32;$env:SystemRoot"
    foreach ($name in @('LOCALAPPDATA','APPDATA','TEMP','TMP','USERPROFILE')) {
        $info.EnvironmentVariables[$name] = $testRoot
    }
    $info.EnvironmentVariables['DCC_MCP_TEST_DATA_DIRECTORY'] = $Directory
    foreach ($name in @('TASK_ID','TOKEN','DELEGATED_ACP_HOST','TEST_SENTINEL')) {
        $info.EnvironmentVariables["CUEMESH_WORKBUDDY_CLOUD_$name"] = $testSecret
    }
    $process = [Diagnostics.Process]::Start($info)
    $children.Add($process)
    return [pscustomobject]@{
        Process = $process
        Output = $process.StandardOutput.ReadToEndAsync()
        Error = $process.StandardError.ReadToEndAsync()
    }
}

function Assert-LauncherExit($Launcher, [int]$Code) {
    if (!$Launcher.Process.WaitForExit(20000)) { throw 'The fixture launcher did not exit.' }
    $output = $Launcher.Output.GetAwaiter().GetResult()
    $failure = $Launcher.Error.GetAwaiter().GetResult()
    Assert-Condition (!$output.Contains($testSecret) -and !$failure.Contains($testSecret)) 'The launcher leaked cloud configuration.'
    Assert-Condition ($Launcher.Process.ExitCode -eq $Code) "Expected exit $Code, got $($Launcher.Process.ExitCode). $failure"
    return $failure
}

function Get-TestChild($Launcher, [string]$Directory, [string]$Role) {
    $marker = Join-Path $Directory "$Role.pid"
    $timer = [Diagnostics.Stopwatch]::StartNew()
    while ($timer.Elapsed.TotalSeconds -lt 40) {
        if ($Launcher.Process.HasExited) {
            $failure = Assert-LauncherExit $Launcher 0
            throw "Launcher exited before $Role. $failure"
        }
        if ([IO.File]::Exists($marker)) {
            $value = [IO.File]::ReadAllText($marker)
            if ($value -match '^[1-9][0-9]+$') {
                $child = [Diagnostics.Process]::GetProcessById([int]$value)
                # Pin identity before any exit or cleanup. Never target a bare PID.
                $null = $child.Handle
                $image = if ($Role -in @('gate', 'desktop', 'webview')) { $fakeDesktop } else { $fakeGateway }
                Assert-Condition ($child.MainModule.FileName -eq $image) "Unexpected fixture executable for $Role."
                $children.Add($child)
                return $child
            }
        }
        Start-Sleep -Milliseconds 50
    }
    throw "Timed out waiting for $Role."
}

try {
    [IO.Directory]::CreateDirectory($testRoot) | Out-Null
    $compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
    & $compiler /nologo /target:exe "/out:$fakeDesktop" (Join-Path $PSScriptRoot 'preview-launcher-fixture.cs')
    if ($LASTEXITCODE) { throw 'Could not build the disposable console fixture.' }
    Copy-Item -LiteralPath $fakeDesktop -Destination $fakeGateway

    # Exercise the actual Win32 creation path. Stub only HTTP, manifest
    # preparation, the production mutex name and the error dialog.
    $launcher = [IO.File]::ReadAllText($sourceLauncher)
    $mutex = "'Local\DccMcpDesktopPreviewLauncher'"
    Assert-Condition ($launcher.Contains($mutex)) 'The preview launcher mutex changed.'
    $launcher = $launcher.Replace($mutex, "'$testMutexName'")
    $dialog = [regex]::new('(?m)^[ \t]*Add-Type -AssemblyName System\.Windows\.Forms\r?\n[ \t]*\[System\.Windows\.Forms\.MessageBox\]::Show\([^\r\n]+')
    Assert-Condition ($dialog.Matches($launcher).Count -eq 1) 'Expected a single error dialog.'
    $launcher = $dialog.Replace($launcher, '        # No GUI in the fixture.')
    $transport = @'
function Invoke-RestMethod {
    param([string]$Uri, [hashtable]$Headers, [int]$TimeoutSec)
    if ($Uri -eq 'http://127.0.0.1:54321/api/v1/runtime') {
        return [pscustomobject]@{ product = 'CueMesh'; api_version = 'v1' }
    }
    if ($Uri -eq 'http://127.0.0.1:54321/api/v1/agents') {
        return [pscustomobject]@{ agents = @([pscustomobject]@{ capabilities = [pscustomobject]@{ acp = 'supported' } }) }
    }
    throw 'Unexpected endpoint.'
}
'@
    $launcher = $launcher.Insert($launcher.IndexOf([char]10) + 1, $transport + [Environment]::NewLine)
    [IO.File]::WriteAllText($copiedLauncher, $launcher)
    @'
param([string]$ManifestDirectory)
'@ | Set-Content -LiteralPath (Join-Path $testRoot 'prepare-monica.ps1') -Encoding utf8
    @'
param([string]$ManifestDirectory, [string]$TemplateDirectory, [string]$CueMeshExecutable)
if (Get-ChildItem Env:CUEMESH_WORKBUDDY_CLOUD_*) { throw 'Cloud configuration reached preparation.' }
if (![IO.File]::Exists((Join-Path $env:DCC_BUDDY_HOME 'gate.pid'))) { throw 'Missing profile gate.' }
[pscustomobject]@{ EffectiveDirectory = $ManifestDirectory; RuntimeOnly = $false }
'@ | Set-Content -LiteralPath (Join-Path $testRoot 'prepare-preview-manifests.ps1') -Encoding utf8

    $sentinelInfo = [Diagnostics.ProcessStartInfo]::new()
    $sentinelInfo.FileName = $fakeDesktop
    $sentinelInfo.Arguments = 'independent'
    $sentinelInfo.UseShellExecute = $false
    $sentinelInfo.CreateNoWindow = $true
    $sentinelInfo.EnvironmentVariables['DCC_MCP_TEST_DATA_DIRECTORY'] = $testRoot
    $sentinel = [Diagnostics.Process]::Start($sentinelInfo)
    $children.Add($sentinel)

    $blocked = Join-Path $testRoot 'cannot claim job'
    $failure = Assert-LauncherExit (Start-TestLauncher $blocked) 1
    Assert-Condition ($failure.Contains('preview-job.cs') -and ![IO.Directory]::Exists($blocked)) 'Missing job support must fail before preparation.'
    Copy-Item -LiteralPath (Join-Path $sourceDirectory 'preview-job.cs') -Destination $testRoot

    $rejected = [IO.Directory]::CreateDirectory((Join-Path $testRoot 'rejected profile')).FullName
    [IO.File]::WriteAllText((Join-Path $rejected 'reject'), '1')
    $failure = Assert-LauncherExit (Start-TestLauncher $rejected) 1
    Assert-Condition ($failure.Contains('could not prepare this profile')) 'The native profile gate exit code was lost.'
    Assert-Condition (![IO.File]::Exists((Join-Path $rejected 'cuemesh.stdout.log'))) 'A rejected profile started the gateway.'

    # Exercise a forced exit while the very first native process is still
    # running. A subsequent run must be able to acquire the abandoned mutex.
    $paused = [IO.Directory]::CreateDirectory((Join-Path $testRoot 'paused profile')).FullName
    [IO.File]::WriteAllText((Join-Path $paused 'pause'), '1')
    $early = Start-TestLauncher $paused
    $gate = Get-TestChild $early $paused 'gate'
    $early.Process.Kill()
    Assert-Condition $early.Process.WaitForExit(10000) 'The paused launcher did not stop.'
    Assert-Condition $gate.WaitForExit(10000) 'Forced exit orphaned the profile gate.'

    foreach ($mode in @('normal','abrupt')) {
        $directory = Join-Path $testRoot "$mode profile"
        $launcher = Start-TestLauncher $directory
        $owned = foreach ($role in @('desktop','webview','serve','agent','agent-child')) {
            Get-TestChild $launcher $directory $role
        }
        $duplicate = Join-Path $testRoot 'second profile'
        $failure = Assert-LauncherExit (Start-TestLauncher $duplicate) 1
        Assert-Condition ($failure.Contains('already running') -and ![IO.Directory]::Exists($duplicate)) 'Duplicate launch reached profile preparation.'
        Assert-Condition (!($owned | Where-Object HasExited)) 'Duplicate launch interrupted an existing preview.'

        if ($mode -eq 'normal') {
            [IO.File]::WriteAllText((Join-Path $directory 'quit'), '1')
            $null = Assert-LauncherExit $launcher 0
            Assert-Condition ([IO.File]::Exists((Join-Path $directory 'cleaned'))) 'Deferred WebView cleanup was cut short.'
        } else {
            $launcher.Process.Kill()
            Assert-Condition $launcher.Process.WaitForExit(10000) 'The launcher did not stop.'
        }
        foreach ($child in $owned) {
            Assert-Condition $child.WaitForExit(10000) "A $mode exit left fixture PID $($child.Id) running."
        }
        Assert-Condition ([IO.File]::ReadAllText((Join-Path $directory 'cuemesh.stdout.log')).Contains('fixture stdout')) 'Gateway stdout was not redirected.'
        Assert-Condition ([IO.File]::ReadAllText((Join-Path $directory 'cuemesh.stderr.log')).Contains('fixture stderr')) 'Gateway stderr was not redirected.'
        Assert-Condition (!$sentinel.HasExited) 'An unrelated process using the same image was stopped.'
    }

    Write-Output 'PREVIEW_LAUNCHER_SECURITY_OK'
    Write-Output 'ASSERT: isolated gate, private gateway environment and logs, duplicate rejection, normal and forced cleanup, independent process preserved.'
} finally {
    foreach ($child in $children) {
        try {
            if (!$child.HasExited) {
                $child.Kill()
                $child.WaitForExit(5000) | Out-Null
            }
        } finally { $child.Dispose() }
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
