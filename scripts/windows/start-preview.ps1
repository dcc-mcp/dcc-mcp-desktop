param([string]$DataDirectory = (Join-Path $env:LOCALAPPDATA 'dcc-mcpDesktopPreview'))

$ErrorActionPreference = 'Stop'
$desktop = Join-Path $PSScriptRoot 'dcc-mcp-desktop.exe'
$cueMesh = Join-Path $PSScriptRoot 'cuemesh.exe'
$launcherLock = [Threading.Mutex]::new($false, 'Local\DccMcpDesktopPreviewLauncher')
$ownsLock = $false
$profileReservations = [Collections.Generic.List[IO.FileStream]]::new()
$service = $null
$application = $null
$failed = $false
$cueMeshJob = [IntPtr]::Zero
$ownedJobAvailable = $false
$cloudEnvironmentPrefix = 'CUEMESH_WORKBUDDY_CLOUD_'
$privateCloudEnvironment = [Collections.Hashtable]::new([StringComparer]::OrdinalIgnoreCase)

try {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

namespace DccMcpPreview
{
    public static class OwnedJob
    {
        private const uint PROCESS_TERMINATE = 0x0001;
        private const uint PROCESS_SET_QUOTA = 0x0100;
        private const int JOB_OBJECT_EXTENDED_LIMIT_INFORMATION = 9;
        private const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;

        [StructLayout(LayoutKind.Sequential)]
        private struct BasicLimitInformation
        {
            internal long PerProcessUserTimeLimit;
            internal long PerJobUserTimeLimit;
            internal uint LimitFlags;
            internal UIntPtr MinimumWorkingSetSize;
            internal UIntPtr MaximumWorkingSetSize;
            internal uint ActiveProcessLimit;
            internal UIntPtr Affinity;
            internal uint PriorityClass;
            internal uint SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct IoCounters
        {
            internal ulong ReadOperationCount;
            internal ulong WriteOperationCount;
            internal ulong OtherOperationCount;
            internal ulong ReadTransferCount;
            internal ulong WriteTransferCount;
            internal ulong OtherTransferCount;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct ExtendedLimitInformation
        {
            internal BasicLimitInformation BasicLimitInformation;
            internal IoCounters IoInfo;
            internal UIntPtr ProcessMemoryLimit;
            internal UIntPtr JobMemoryLimit;
            internal UIntPtr PeakProcessMemoryUsed;
            internal UIntPtr PeakJobMemoryUsed;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr CreateJobObject(IntPtr attributes, string name);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetInformationJobObject(
            IntPtr job,
            int informationClass,
            ref ExtendedLimitInformation information,
            uint informationLength);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr OpenProcess(uint access, bool inheritHandle, int processId);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CloseHandle(IntPtr handle);

        public static IntPtr Attach(int processId)
        {
            IntPtr job = CreateJobObject(IntPtr.Zero, null);
            if (job == IntPtr.Zero) return IntPtr.Zero;
            var information = new ExtendedLimitInformation();
            information.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if (!SetInformationJobObject(
                job,
                JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
                ref information,
                (uint)Marshal.SizeOf(typeof(ExtendedLimitInformation))))
            {
                CloseHandle(job);
                return IntPtr.Zero;
            }
            if (!Assign(job, processId))
            {
                CloseHandle(job);
                return IntPtr.Zero;
            }
            return job;
        }

        public static bool Assign(IntPtr job, int processId)
        {
            if (job == IntPtr.Zero) return false;
            IntPtr process = OpenProcess(PROCESS_TERMINATE | PROCESS_SET_QUOTA, false, processId);
            if (process == IntPtr.Zero) return false;
            bool assigned = AssignProcessToJobObject(job, process);
            CloseHandle(process);
            return assigned;
        }

        public static void Close(IntPtr job)
        {
            if (job != IntPtr.Zero) CloseHandle(job);
        }
    }
}
'@ -ErrorAction Stop
    $ownedJobAvailable = $true
} catch {
    # The exact process-tree fallback remains available on restricted hosts.
}

function Remove-CloudEnvironmentVariables {
    $cloudVariables = @(Get-ChildItem Env: | Where-Object {
        $_.Name.StartsWith($cloudEnvironmentPrefix, [StringComparison]::OrdinalIgnoreCase)
    })
    foreach ($entry in $cloudVariables) {
        Remove-Item -LiteralPath "Env:$($entry.Name)" -ErrorAction SilentlyContinue
    }
}

function Capture-CloudEnvironmentVariables {
    foreach ($entry in Get-ChildItem Env:) {
        if ($entry.Name.StartsWith($cloudEnvironmentPrefix, [StringComparison]::OrdinalIgnoreCase)) {
            $privateCloudEnvironment[$entry.Name] = $entry.Value
        }
    }
    Remove-CloudEnvironmentVariables
}

function Restore-CloudEnvironmentVariables {
    foreach ($entry in $privateCloudEnvironment.GetEnumerator()) {
        [Environment]::SetEnvironmentVariable($entry.Key, $entry.Value, [EnvironmentVariableTarget]::Process)
    }
}

function Stop-OwnedProcessTree {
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
    $descendantIds = $descendants.ToArray()
    [Array]::Reverse($descendantIds)
    foreach ($childId in $descendantIds) {
        Stop-Process -Id $childId -Force -ErrorAction SilentlyContinue
    }
    try {
        $Process.Kill()
        $Process.WaitForExit(5000) | Out-Null
    } catch {
        # The process tree already exited between the identity check and cleanup.
    }
}

try {
    try { $ownsLock = $launcherLock.WaitOne(0) }
    catch [Threading.AbandonedMutexException] { $ownsLock = $true }
    if (!$ownsLock) { throw 'DCC Buddy Preview is already running. Open its existing window.' }

    # Only the private CueMesh process may receive cloud-task configuration.
    # Remove it before preparation launches `cuemesh check` or any other child.
    Capture-CloudEnvironmentVariables

    if (!(Test-Path -LiteralPath $desktop -PathType Leaf) -or !(Test-Path -LiteralPath $cueMesh -PathType Leaf)) {
        throw 'The portable bundle is incomplete. Extract the whole ZIP before starting Desktop.'
    }

    $previewRoot = [IO.Path]::GetFullPath($DataDirectory)
    $env:DCC_BUDDY_HOME = $previewRoot
    $env:CUEMESH_HOME = Join-Path $previewRoot 'CueMesh'
    $env:CUEMESH_DIR = Join-Path $env:CUEMESH_HOME 'manifests'
    $env:CUEMESH_WORKSPACE = Join-Path $env:CUEMESH_HOME 'workspace'
    $env:CUEMESH_DATABASE_URL = Join-Path $env:CUEMESH_HOME 'cue.db'
    # Deny write opens on both lock files across the gate, preparation and
    # child handoff. Only the gate and child open read handles for their locks.
    foreach ($homePath in @($previewRoot, $env:CUEMESH_HOME)) {
        [IO.Directory]::CreateDirectory($homePath) | Out-Null
        $lockPath = Join-Path $homePath '.dcc-buddy-profile.lock'
        $profileReservations.Add([IO.File]::Open($lockPath, [IO.FileMode]::OpenOrCreate,
            [IO.FileAccess]::Read, [IO.FileShare]::Read))
    }
    $env:DCC_BUDDY_PORTABLE_RESERVATION = $previewRoot
    $recoveryPath = Join-Path ([IO.Path]::GetTempPath()) ("dcc-buddy-portable-recovery-$PID-$([Guid]::NewGuid().ToString('N')).txt")
    $env:DCC_BUDDY_PORTABLE_RECOVERY_FILE = $recoveryPath
    try {
        $gate = Start-Process -FilePath $desktop -ArgumentList '--prepare-portable-profile' `
            -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -Wait -PassThru
    } finally {
        Remove-Item Env:DCC_BUDDY_PORTABLE_RESERVATION -ErrorAction SilentlyContinue
        Remove-Item Env:DCC_BUDDY_PORTABLE_RECOVERY_FILE -ErrorAction SilentlyContinue
    }
    if ($gate.ExitCode -ne 0) {
        try {
            if (Test-Path -LiteralPath $recoveryPath -PathType Leaf) {
                $recovery = (Get-Content -LiteralPath $recoveryPath -Raw).Trim()
                if ($recovery) { throw $recovery }
            }
        } finally {
            Remove-Item -LiteralPath $recoveryPath -Force -ErrorAction SilentlyContinue
        }
        throw 'DCC Buddy could not prepare this profile. Keep your data, use the latest build, and check free space and access permissions.'
    }
    Remove-Item -LiteralPath $recoveryPath -Force -ErrorAction SilentlyContinue
    $env:CUEMESH_AUTO_UPGRADE = 'off'
    if (!$env:CUEMESH_CLAUDE_TIMEOUT_MS) {
        $env:CUEMESH_CLAUDE_TIMEOUT_MS = '7200000'
    }
    if (!$env:CUEMESH_WEB_DIR) {
        foreach ($candidateWeb in @(
            (Join-Path $PSScriptRoot 'web'),
            (Join-Path $PSScriptRoot 'dist'),
            [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\dist'))
        )) {
            if (Test-Path -LiteralPath (Join-Path $candidateWeb 'index.html') -PathType Leaf) {
                $env:CUEMESH_WEB_DIR = $candidateWeb
                break
            }
        }
    }
    $env:Path = $PSScriptRoot + [IO.Path]::PathSeparator + $env:Path
    New-Item -ItemType Directory -Path $env:CUEMESH_DIR,$env:CUEMESH_WORKSPACE -Force | Out-Null

    & (Join-Path $PSScriptRoot 'prepare-monica.ps1') -ManifestDirectory $env:CUEMESH_DIR
    $prepared = & (Join-Path $PSScriptRoot 'prepare-preview-manifests.ps1') `
        -ManifestDirectory $env:CUEMESH_DIR `
        -TemplateDirectory $PSScriptRoot `
        -CueMeshExecutable $cueMesh
    $env:CUEMESH_DIR = $prepared.EffectiveDirectory
    if ($prepared.RuntimeOnly) {
        Write-Warning "Preserved incompatible live manifests and launched from $($prepared.EffectiveDirectory). See $($prepared.ReportPath)."
    }

    $tokenBytes = [byte[]]::new(32)
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($tokenBytes) } finally { $rng.Dispose() }
    $token = ($tokenBytes | ForEach-Object { $_.ToString('x2') }) -join ''
    $env:CUEMESH_TOKEN = $token
    $env:CUEMESH_SUPERVISOR_PID = $PID.ToString()
    $headers = @{ Authorization = "Bearer $token" }
    $endpointFile = Join-Path $env:CUEMESH_HOME 'run/cuemesh.endpoint.json'
    try {
        Restore-CloudEnvironmentVariables
        $service = Start-Process -FilePath $cueMesh -ArgumentList @('serve','--mode','local','--bind','127.0.0.1:0') `
            -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -PassThru `
            -RedirectStandardOutput (Join-Path $previewRoot 'cuemesh.stdout.log') `
            -RedirectStandardError (Join-Path $previewRoot 'cuemesh.stderr.log')
    } finally {
        Remove-CloudEnvironmentVariables
        $privateCloudEnvironment.Clear()
    }
    if ($ownedJobAvailable) {
        $cueMeshJob = [DccMcpPreview.OwnedJob]::Attach($service.Id)
    }
    Remove-Item Env:CUEMESH_TOKEN
    Remove-Item Env:CUEMESH_SUPERVISOR_PID
    Remove-Item Env:CUEMESH_WORKBUDDY_ENTERPRISE_TOKEN -ErrorAction SilentlyContinue
    Remove-Item Env:CUEMESH_WORKBUDDY_LOCAL_CLIENT_SECRET -ErrorAction SilentlyContinue

    Write-Host 'Starting the private local CueMesh gateway...'
    $deadline = [DateTime]::UtcNow.AddSeconds(35)
    $ready = $false
    while ([DateTime]::UtcNow -lt $deadline -and !$service.HasExited) {
        try {
            $endpoint = Get-Content -Raw -LiteralPath $endpointFile | ConvertFrom-Json
            $supervisorProperty = $endpoint.PSObject.Properties['supervisor_pid']
            $ownedByLauncher = !$supervisorProperty -or $supervisorProperty.Value -eq $PID
            if ($endpoint.product -eq 'CueMesh' -and $endpoint.pid -eq $service.Id -and $ownedByLauncher -and $endpoint.token_required -and $endpoint.bind -match '^127\.0\.0\.1:[1-9][0-9]{0,4}$') {
                $base = "http://$($endpoint.bind)/api/v1"
                $runtime = Invoke-RestMethod -Uri "$base/runtime" -Headers $headers -TimeoutSec 2
                $directory = Invoke-RestMethod -Uri "$base/agents" -Headers $headers -TimeoutSec 2
                $ready = $runtime.product -eq 'CueMesh' -and $runtime.api_version -eq 'v1' -and
                    @($directory.agents | Where-Object { $_.capabilities.acp -eq 'supported' }).Count -gt 0
                if ($ready) { break }
            }
        } catch [Management.Automation.ItemNotFoundException] {
            # CueMesh publishes its endpoint after it starts listening.
        } catch {
            if ($service.HasExited) { break }
        }
        Start-Sleep -Milliseconds 250
    }
    if (!$ready) { throw "CueMesh did not become ready. See cuemesh.stderr.log in $previewRoot." }

    $env:DCC_MCP_DESKTOP_CUEMESH_TOKEN = $token
    $env:DCC_BUDDY_PORTABLE_RESERVATION = $previewRoot
    try {
        $application = Start-Process -FilePath $desktop -WorkingDirectory $PSScriptRoot -PassThru
    } finally {
        Remove-Item Env:DCC_MCP_DESKTOP_CUEMESH_TOKEN
        Remove-Item Env:DCC_BUDDY_PORTABLE_RESERVATION -ErrorAction SilentlyContinue
    }
    if ($cueMeshJob -ne [IntPtr]::Zero) {
        [DccMcpPreview.OwnedJob]::Assign($cueMeshJob, $application.Id) | Out-Null
    }
    Write-Host 'Desktop is running. Keep this launcher open until you quit Desktop.'
    $application.WaitForExit()
} catch {
    $failed = $true
    $errorMessage = $_.Exception.Message
    [Console]::Error.WriteLine($errorMessage)
} finally {
    try {
        Stop-OwnedProcessTree $application
        Stop-OwnedProcessTree $service
    } finally {
        if ($cueMeshJob -ne [IntPtr]::Zero) {
            [DccMcpPreview.OwnedJob]::Close($cueMeshJob)
            $cueMeshJob = [IntPtr]::Zero
        }
        Remove-CloudEnvironmentVariables
        $privateCloudEnvironment.Clear()
        foreach ($reservation in $profileReservations) { $reservation.Dispose() }
        if ($ownsLock) { $launcherLock.ReleaseMutex() }
        $launcherLock.Dispose()
    }
}
if ($failed) {
    # Release the launcher lock and stop its service before waiting on a dialog.
    try {
        Add-Type -AssemblyName System.Windows.Forms
        [System.Windows.Forms.MessageBox]::Show($errorMessage, 'DCC Buddy', 'OK', 'Error') | Out-Null
    } catch {
        # Console output remains available when the graphical error dialog cannot open.
    }
    exit 1
}
