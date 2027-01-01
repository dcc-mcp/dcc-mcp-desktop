param(
  [Parameter(Mandatory = $true)][int]$ProcessId,
  [Parameter(Mandatory = $true)][long]$WindowId,
  [Parameter(Mandatory = $true)][string]$Output,
  [int]$DurationMs = 12000
)

$ErrorActionPreference = 'Stop'

$contract = vx node scripts/ci/check-dcc-cua-contract.mjs --json | ConvertFrom-Json
if (-not $contract.ok) {
  throw "dcc-cua contract failed: $($contract.errors -join '; ')"
}

$windows = dccmcp cua -- list --pid $ProcessId --on-screen | ConvertFrom-Json
$target = @($windows | Where-Object { [long]$_.window_id -eq $WindowId })
if ($target.Count -ne 1) {
  throw "exact dcc-cua target PID=$ProcessId HWND=$WindowId is not uniquely on screen"
}

$outputPath = [System.IO.Path]::GetFullPath($Output)
$parent = [System.IO.Path]::GetDirectoryName($outputPath)
if ($parent) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }

$records = @(stagecut record --window $WindowId --show-pointer --duration-ms $DurationMs -o $outputPath --json |
  ForEach-Object {
    try { $_ | ConvertFrom-Json } catch { $null }
  } | Where-Object { $_ })
$capture = $records | Where-Object { $_.capture } | Select-Object -Last 1
if (-not $capture) { throw 'StageCut did not return a capture receipt' }

$receipt = $capture.capture
if ($receipt.ready -ne $true) { throw 'StageCut capture was not ready' }
if (@($receipt.warnings).Count -gt 0) { throw "StageCut capture warnings: $($receipt.warnings -join '; ')" }
if ([int]$receipt.observed_frames -lt 2) { throw 'StageCut capture has insufficient observed frames' }
if ([double]$receipt.effective_capture_fps -lt 1) { throw 'StageCut capture cadence is below 1 fps' }
if (-not (Test-Path -LiteralPath $outputPath)) { throw "StageCut output missing: $outputPath" }

[pscustomobject]@{
  ok = $true
  provider = 'dcc-cua'
  runtime = $contract.versions.cli
  pid = $ProcessId
  hwnd = $WindowId
  output = $outputPath
  duration_ms = $receipt.duration_ms
  observed_frames = $receipt.observed_frames
  effective_capture_fps = $receipt.effective_capture_fps
} | ConvertTo-Json -Compress
