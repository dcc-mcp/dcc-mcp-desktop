param()
$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$testRoot = Join-Path $env:TEMP ('dcc-desktop-headless-gateway-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $testRoot | Out-Null
$messages = Join-Path $testRoot 'cargo.jsonl'

Push-Location $repoRoot
try {
    & vx cargo test --manifest-path src-tauri/Cargo.toml --no-run --message-format=json |
        Set-Content -LiteralPath $messages -Encoding UTF8
    if ($LASTEXITCODE -ne 0) { throw 'Could not compile the headless gateway test.' }
    $executables = @(Get-Content -LiteralPath $messages | ForEach-Object { $_ | ConvertFrom-Json } |
        Where-Object { $_.reason -eq 'compiler-artifact' -and $_.target.name -eq 'dcc-mcp-desktop' -and $_.profile.test -eq $true -and $_.executable } |
        Select-Object -ExpandProperty executable)
    if ($executables.Count -ne 1) { throw 'Expected one Desktop test executable.' }
    $testExecutable = Join-Path $testRoot 'desktop-test.exe'
    Copy-Item -LiteralPath $executables[0] -Destination $testExecutable
    Copy-Item -LiteralPath 'src-tauri/binaries/dcc-mcp-server-x86_64-pc-windows-msvc.exe' `
        -Destination (Join-Path $testRoot 'dcc-mcp-server.exe')
    $env:DCC_MCP_HEADLESS_GATEWAY_TEST_DIR = Join-Path $testRoot 'registry'
    & $testExecutable --ignored --exact startup_lifecycle_tests::starts_and_stops_the_bundled_gateway_without_a_window --nocapture
    if ($LASTEXITCODE -ne 0) { throw 'Headless gateway startup test failed.' }
    $missingDir = Join-Path $testRoot 'missing-sidecar'
    New-Item -ItemType Directory -Path $missingDir | Out-Null
    $missingExecutable = Join-Path $missingDir 'desktop-test.exe'
    Copy-Item -LiteralPath $executables[0] -Destination $missingExecutable
    $env:DCC_MCP_HEADLESS_GATEWAY_TEST_DIR = Join-Path $missingDir 'registry'
    & $missingExecutable --ignored --exact startup_lifecycle_tests::missing_bundled_gateway_remains_failed_after_status_refresh --nocapture
    if ($LASTEXITCODE -ne 0) { throw 'Gateway failure-status test failed.' }
    $timeoutDir = Join-Path $testRoot 'unresponsive-sidecar'
    New-Item -ItemType Directory -Path $timeoutDir | Out-Null
    $timeoutExecutable = Join-Path $timeoutDir 'desktop-test.exe'
    Copy-Item -LiteralPath $executables[0] -Destination $timeoutExecutable
    Copy-Item -LiteralPath $executables[0] -Destination (Join-Path $timeoutDir 'dcc-mcp-server.exe')
    $env:DCC_MCP_HEADLESS_GATEWAY_TEST_DIR = Join-Path $timeoutDir 'registry'
    & $timeoutExecutable --ignored --exact startup_lifecycle_tests::gateway_start_timeout_remains_failed_after_status_refresh --nocapture
    if ($LASTEXITCODE -ne 0) { throw 'Gateway timeout-status test failed.' }
} finally {
    Remove-Item Env:DCC_MCP_HEADLESS_GATEWAY_TEST_DIR -ErrorAction SilentlyContinue
    Pop-Location
}
