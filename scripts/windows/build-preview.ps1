param(
    [Parameter(Mandatory=$true)][string]$CueMeshExecutable,
    [Parameter(Mandatory=$true)][string]$OutputDirectory,
    [string]$AssistantWebArchive,
    [string]$AssistantWebSha256
)

$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$cueMesh = (Resolve-Path -LiteralPath $CueMeshExecutable).Path
$destination = [IO.Path]::GetFullPath($OutputDirectory)
$target = 'x86_64-pc-windows-msvc'
$package = Get-Content -Raw -LiteralPath (Join-Path $repoRoot 'package.json') | ConvertFrom-Json
$name = "dcc-buddy-$($package.version)-win64-preview"
$portable = Join-Path $destination $name
$archive = "$portable.zip"
if ((Test-Path -LiteralPath $portable) -or (Test-Path -LiteralPath $archive)) {
    throw 'Choose an output directory without an existing preview of this version.'
}

$includeAssistant = $PSBoundParameters.ContainsKey('AssistantWebArchive')
if ($includeAssistant -ne $PSBoundParameters.ContainsKey('AssistantWebSha256')) {
    throw 'Supply the local Assistant release ZIP and its independently trusted SHA-256 together.'
}
if ($includeAssistant) {
    $AssistantWebArchive = (Resolve-Path -LiteralPath $AssistantWebArchive).Path
}

$runtimeVersion = (& $cueMesh --version | Out-String).Trim()
if ($LASTEXITCODE -ne 0 -or $runtimeVersion -notmatch '^cuemesh \d+\.\d+\.\d+') {
    throw 'The selected CueMesh executable did not report a valid version.'
}

New-Item -ItemType Directory -Path $destination -Force | Out-Null
$buildId = [Guid]::NewGuid().ToString('N')
$overlay = Join-Path $destination "dcc-mcp-preview-$buildId.tauri.json"
$stagedWeb = Join-Path $destination "dcc-assistant-web-$buildId"
try {
    '{"identifier":"dev.dcc-mcp.desktop.preview-managed","bundle":{"createUpdaterArtifacts":false}}' | Set-Content -LiteralPath $overlay -Encoding ascii
    Push-Location $repoRoot
    try {
        & vx node scripts/portrait-assets.mjs --check
        if ($LASTEXITCODE -ne 0) { throw 'DCC Buddy portrait verification failed.' }
        if ($includeAssistant) {
            & vx python scripts/packaging/stage_assistant_web.py $AssistantWebArchive $AssistantWebSha256 $stagedWeb
            if ($LASTEXITCODE -ne 0) { throw 'Assistant web bundle verification or staging failed.' }
        }
        & vx node node_modules/@tauri-apps/cli/tauri.js build --target $target --no-bundle --config $overlay
        if ($LASTEXITCODE -ne 0) { throw 'The Windows preview build failed.' }
        & vx node scripts/portrait-assets.mjs --check dist
        if ($LASTEXITCODE -ne 0) { throw 'DCC Buddy packaged portraits differ from the reviewed set.' }
        $cargoTarget = if ($env:CARGO_TARGET_DIR) { [IO.Path]::GetFullPath($env:CARGO_TARGET_DIR) } else { Join-Path $repoRoot 'src-tauri/target' }
    } finally { Pop-Location }

    New-Item -ItemType Directory -Path $portable | Out-Null
    Copy-Item -LiteralPath (Join-Path $cargoTarget "$target/release/dcc-mcp-desktop.exe") -Destination $portable
    $binaries = Join-Path $repoRoot 'src-tauri/binaries'
    foreach ($sidecar in @('dcc-mcp-server', 'dccmcp', 'agent-buddy-daemon', 'dcc-cua')) {
        Copy-Item -LiteralPath (Join-Path $binaries "$sidecar-$target.exe") -Destination (Join-Path $portable "$sidecar.exe")
    }
    Copy-Item -LiteralPath $cueMesh -Destination (Join-Path $portable 'cuemesh.exe')
    $previewFiles = @(
        'Launch DCC-MCP Desktop.cmd',
        'Launch DCC-MCP Desktop.vbs',
        'start-preview.ps1',
        'preview-job.cs',
        'prepare-monica.ps1',
        'prepare-preview-manifests.ps1',
        'preview.cuemesh.yaml',
        'preview-codebuddy.cuemesh.yaml',
        'preview-codex.cuemesh.yaml',
        'preview-voxy-lead.cuemesh.yaml',
        'preview-workbuddy-enterprise.cuemesh.yaml',
        'preview-workbuddy-local.cuemesh.yaml',
        'preview-workbuddy-cloud.cuemesh.yaml',
        'preview-workbuddy-acp.cuemesh.yaml',
        'preview-parallel.cuemesh.yaml',
        'Preview Readme.txt'
    )
    foreach ($file in $previewFiles) {
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Destination $portable
    }
    # Keep the original entry points for existing automation.
    foreach ($suffix in @('cmd', 'vbs')) {
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot "Launch DCC-MCP Desktop.$suffix") -Destination (Join-Path $portable "Launch DCC Buddy.$suffix")
    }
    if ($includeAssistant) {
        # The preview launcher already resolves this directory for CueMesh's
        # ordinary HTTP surface. Never embed it in Tauri's privileged frontendDist.
        Move-Item -LiteralPath $stagedWeb -Destination (Join-Path $portable 'web')
    }
    $checksums = Get-ChildItem -LiteralPath $portable -Filter '*.exe' | ForEach-Object {
        $algorithm = [Security.Cryptography.SHA256]::Create()
        $stream = [IO.File]::OpenRead($_.FullName)
        try { $sha256 = [BitConverter]::ToString($algorithm.ComputeHash($stream)).Replace('-', '').ToLowerInvariant() }
        finally { $stream.Dispose(); $algorithm.Dispose() }
        [ordered]@{ file = $_.Name; sha256 = $sha256 }
    }
    $manifest = [ordered]@{ version = $package.version; target = $target; cue_mesh = $runtimeVersion; executables = @($checksums) }
    if ($includeAssistant) {
        $manifest['assistant_web'] = @{ repository = 'dcc-mcp/dcc-assistant'; root = 'web'; archive_sha256 = $AssistantWebSha256.ToLowerInvariant() }
    }
    $manifest | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $portable 'build-manifest.json') -Encoding ascii
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::CreateFromDirectory($portable, $archive, [IO.Compression.CompressionLevel]::Optimal, $true)
    Write-Output "PORTABLE_DIR=$portable"
    Write-Output "PREVIEW_ARCHIVE=$archive"
} finally {
    if (Test-Path -LiteralPath $overlay) { Remove-Item -LiteralPath $overlay }
    if (Test-Path -LiteralPath $stagedWeb) { Remove-Item -LiteralPath $stagedWeb -Recurse -Force }
}
