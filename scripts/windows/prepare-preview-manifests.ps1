param(
    [Parameter(Mandatory = $true)][string]$ManifestDirectory,
    [Parameter(Mandatory = $true)][string]$TemplateDirectory,
    [Parameter(Mandatory = $true)][string]$CueMeshExecutable
)

$ErrorActionPreference = 'Stop'

function Get-PreviewOwnedManifestSpecs {
    [ordered]@{
        'desktop.cuemesh.yaml' = [pscustomobject]@{
            Template = 'preview.cuemesh.yaml'
            ManifestId = 'dcc-desktop-preview'
            LegacyName = 'dcc-desktop-preview'
            LegacyHashes = @(
                '94E6455E7B709BED046BC132288015CF92407B205B0CA5917D856C9130238CFF',
                '2027610E0A94D4CFA3B3449333A5E74FF4299C52A0141BD174EC96D56F2B9AFC'
            )
        }
        'desktop-codebuddy.cuemesh.yaml' = [pscustomobject]@{
            Template = 'preview-codebuddy.cuemesh.yaml'
            ManifestId = 'dcc-desktop-codebuddy'
            LegacyName = 'dcc-desktop-codebuddy'
            LegacyHashes = @(
                'AC954394257962D4F54D36A1D32B60C759125AD378812528928787EA83884797',
                '60F6950CF4F53C2306DE8B4E708D6BB37B43CC53A67FB97C338E0533D7DAB3B1'
            )
        }
        'desktop-codex.cuemesh.yaml' = [pscustomobject]@{
            Template = 'preview-codex.cuemesh.yaml'
            ManifestId = 'dcc-desktop-codex'
            LegacyName = 'dcc-desktop-codex'
            LegacyHashes = @(
                '24F09AADBA1F47ABD45DC95B1415F322AA9DA8E7AAC45802C2EB953FCD9F63A6',
                'B81ED7A7259CC39379513683C935611AE4398DB6C2D14F1A6CE3FE50A49374BE'
            )
        }
        'desktop-voxy-lead.cuemesh.yaml' = [pscustomobject]@{
            Template = 'preview-voxy-lead.cuemesh.yaml'
            ManifestId = 'dcc-desktop-voxy-lead'
            LegacyName = 'dcc-desktop-voxy-lead'
            LegacyHashes = @()
        }
        'desktop-workbuddy-enterprise.cuemesh.yaml' = [pscustomobject]@{
            Template = 'preview-workbuddy-enterprise.cuemesh.yaml'
            ManifestId = 'dcc-desktop-workbuddy-enterprise'
            LegacyName = 'dcc-desktop-workbuddy-enterprise'
            LegacyHashes = @('3DB23AB2870E6D27FAEE03E07D03B67BE037821204A625CABDF79F4DD0B239B6')
        }
        'desktop-workbuddy-local.cuemesh.yaml' = [pscustomobject]@{
            Template = 'preview-workbuddy-local.cuemesh.yaml'
            ManifestId = 'dcc-desktop-workbuddy-local'
            LegacyName = 'dcc-desktop-workbuddy-local'
            LegacyHashes = @('BD62C44943A60C7271A38BFFAD39A4623F681865141E09E34B1AFAD8B50617DC')
        }
        'desktop-workbuddy-cloud.cuemesh.yaml' = [pscustomobject]@{
            Template = 'preview-workbuddy-cloud.cuemesh.yaml'
            ManifestId = 'dcc-desktop-workbuddy-cloud'
            LegacyName = 'dcc-desktop-workbuddy-cloud'
            LegacyHashes = @()
        }
        'desktop-workbuddy-acp.cuemesh.yaml' = [pscustomobject]@{
            Template = 'preview-workbuddy-acp.cuemesh.yaml'
            ManifestId = 'dcc-desktop-workbuddy-acp'
            LegacyName = 'dcc-desktop-workbuddy-acp'
            LegacyHashes = @()
        }
        'desktop-parallel.cuemesh.yaml' = [pscustomobject]@{
            Template = 'preview-parallel.cuemesh.yaml'
            ManifestId = 'dcc-desktop-parallel'
            LegacyName = 'dcc-desktop-parallel'
            LegacyHashes = @('01DA56DE5694D3560B403A45D23967F41B4979A12B9AB276B9C5E44A7B4EF000')
        }
        'desktop-monica.cuemesh.yaml' = [pscustomobject]@{
            Template = $null
            ManifestId = 'dcc-desktop-monica'
            LegacyName = 'dcc-desktop-monica'
            LegacyHashes = @()
        }
    }
}

function Get-NormalizedManifestHash([string]$Text) {
    $lineFeed = [string][char]10
    $normalized = $Text.Replace("$([char]13)$([char]10)", $lineFeed).Replace([string][char]13, $lineFeed).TrimStart([char]0xFEFF)
    $sha256 = [Security.Cryptography.SHA256]::Create()
    try {
        return [BitConverter]::ToString($sha256.ComputeHash([Text.Encoding]::UTF8.GetBytes($normalized))).Replace('-', '')
    } finally {
        $sha256.Dispose()
    }
}

function Convert-ManifestMetadata([string]$Text, [string]$ManifestId) {
    if ($Text.TrimStart().StartsWith('{')) {
        try {
            $document = $Text | ConvertFrom-Json -ErrorAction Stop
            $metadataProperty = $document.PSObject.Properties['metadata']
            if (!$metadataProperty) {
                return [pscustomobject]@{ Success = $true; Changed = $false; Text = $Text }
            }
            $metadata = $metadataProperty.Value
            if (!$metadata -or $metadata -isnot [pscustomobject]) {
                return [pscustomobject]@{ Success = $false; Changed = $false; Text = $Text; Reason = 'metadata is not a JSON object' }
            }
            $changed = $false
            $manifestProperty = $metadata.PSObject.Properties['manifest']
            if ($manifestProperty) {
                if ($manifestProperty.Value -ne $ManifestId) {
                    $manifestProperty.Value = $ManifestId
                    $changed = $true
                }
            } else {
                $metadata | Add-Member -NotePropertyName manifest -NotePropertyValue $ManifestId
                $changed = $true
            }
            $nameProperty = $metadata.PSObject.Properties['name']
            if ($nameProperty) {
                $metadata.PSObject.Properties.Remove('name')
                $changed = $true
            }
            $converted = if ($changed) { $document | ConvertTo-Json -Depth 100 } else { $Text }
            return [pscustomobject]@{ Success = $true; Changed = $changed; Text = $converted }
        } catch {
            return [pscustomobject]@{ Success = $false; Changed = $false; Text = $Text; Reason = "invalid JSON manifest: $($_.Exception.Message)" }
        }
    }

    $lineFeed = [string][char]10
    $crlf = "$([char]13)$([char]10)"
    $newLine = if ($Text.Contains($crlf)) { $crlf } else { $lineFeed }
    $lines = [Collections.Generic.List[string]]::new()
    foreach ($line in [regex]::Split($Text, "`r`n|`n|`r")) { $lines.Add($line) }

    $metadataIndex = -1
    $metadataIndent = ''
    for ($index = 0; $index -lt $lines.Count; $index++) {
        $metadataMatch = [regex]::Match($lines[$index], '^([ \t]*)metadata\s*:\s*(?:#.*)?$')
        if ($metadataMatch.Success) {
            $metadataIndex = $index
            $metadataIndent = $metadataMatch.Groups[1].Value
            break
        }
        $inlineMetadata = [regex]::Match($lines[$index], '^([ \t]*)metadata\s*:\s*\{(?<fields>[^{}]*)\}\s*(?:#.*)?$')
        if ($inlineMetadata.Success) {
            $fields = @($inlineMetadata.Groups['fields'].Value -split ',' | ForEach-Object { $_.Trim() } | Where-Object {
                $_ -and $_ -notmatch '^name\s*:' -and $_ -notmatch '^manifest\s*:'
            })
            $fields += "manifest: $ManifestId"
            $lines[$index] = "$($inlineMetadata.Groups[1].Value)metadata: {$($fields -join ', ')}"
            return [pscustomobject]@{ Success = $true; Changed = $true; Text = ($lines -join $newLine) }
        }
    }
    if ($metadataIndex -lt 0) {
        return [pscustomobject]@{ Success = $true; Changed = $false; Text = $Text }
    }

    $nameIndexes = [Collections.Generic.List[int]]::new()
    $manifestIndexes = [Collections.Generic.List[int]]::new()
    for ($index = $metadataIndex + 1; $index -lt $lines.Count; $index++) {
        $line = $lines[$index]
        if ([string]::IsNullOrWhiteSpace($line)) { continue }
        $indentMatch = [regex]::Match($line, '^([ \t]*)\S')
        if (!$indentMatch.Success -or $indentMatch.Groups[1].Value.Length -le $metadataIndent.Length) { break }
        if ($line -match '^[ \t]+name\s*:') { $nameIndexes.Add($index) }
        if ($line -match '^[ \t]+manifest\s*:') { $manifestIndexes.Add($index) }
    }

    if ($manifestIndexes.Count -gt 1) {
        return [pscustomobject]@{ Success = $false; Changed = $false; Text = $Text; Reason = 'metadata contains multiple manifest fields' }
    }
    if ($manifestIndexes.Count -eq 1) {
        $manifestIndent = [regex]::Match($lines[$manifestIndexes[0]], '^([ \t]+)').Groups[1].Value
        $replacement = "${manifestIndent}manifest: $ManifestId"
        $changed = $lines[$manifestIndexes[0]] -ne $replacement
        $lines[$manifestIndexes[0]] = $replacement
        if ($nameIndexes.Count -gt 0) {
            $changed = $true
            for ($remove = $nameIndexes.Count - 1; $remove -ge 0; $remove--) { $lines.RemoveAt($nameIndexes[$remove]) }
        }
        return [pscustomobject]@{ Success = $true; Changed = $changed; Text = ($lines -join $newLine) }
    }
    if ($nameIndexes.Count -gt 0) {
        $nameIndex = $nameIndexes[0]
        $nameIndent = [regex]::Match($lines[$nameIndex], '^([ \t]+)').Groups[1].Value
        $lines[$nameIndex] = "${nameIndent}manifest: $ManifestId"
        for ($remove = $nameIndexes.Count - 1; $remove -ge 1; $remove--) { $lines.RemoveAt($nameIndexes[$remove]) }
        return [pscustomobject]@{ Success = $true; Changed = $true; Text = ($lines -join $newLine) }
    }

    $childIndent = "${metadataIndent}  "
    $lines.Insert($metadataIndex + 1, "${childIndent}manifest: $ManifestId")
    return [pscustomobject]@{ Success = $true; Changed = $true; Text = ($lines -join $newLine) }
}

function Write-ManifestFile([string]$Path, [string]$Text) {
    $temporary = "$Path.preview-$([Guid]::NewGuid().ToString('N')).tmp"
    $replacementBackup = "$Path.preview-$([Guid]::NewGuid().ToString('N')).bak"
    try {
        [IO.File]::WriteAllText($temporary, $Text, [Text.UTF8Encoding]::new($false))
        [IO.File]::Replace($temporary, $Path, $replacementBackup)
    } finally {
        if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary -Force }
        if (Test-Path -LiteralPath $replacementBackup) { Remove-Item -LiteralPath $replacementBackup -Force }
    }
}

function Invoke-ManifestCheck([string]$Directory) {
    $startInfo = [Diagnostics.ProcessStartInfo]::new()
    $startInfo.FileName = $CueMeshExecutable
    $startInfo.Arguments = "check --dir `"$Directory`""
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

function Assert-NoReparsePoint([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw "Refusing to use a path that contains a reparse point: $Path"
    }
}

function Assert-ManifestTreeHasNoReparsePoints([string]$Directory) {
    Assert-NoReparsePoint $Directory
    foreach ($item in Get-ChildItem -LiteralPath $Directory -Force) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw "Refusing to read a manifest reparse point: $($item.FullName)"
        }
        if ($item.PSIsContainer) {
            Assert-ManifestTreeHasNoReparsePoints -Directory $item.FullName
        }
    }
}

function Copy-ManifestTreeSafely([string]$SourceDirectory, [string]$DestinationDirectory) {
    foreach ($item in Get-ChildItem -LiteralPath $SourceDirectory -Force) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw "Refusing to copy a manifest reparse point: $($item.FullName)"
        }
        $target = Join-Path $DestinationDirectory $item.Name
        if ($item.PSIsContainer) {
            New-Item -ItemType Directory -Path $target | Out-Null
            Copy-ManifestTreeSafely -SourceDirectory $item.FullName -DestinationDirectory $target
        } elseif ($item -is [IO.FileInfo]) {
            Copy-Item -LiteralPath $item.FullName -Destination $target
        } else {
            throw "Refusing to copy an unsupported manifest entry: $($item.FullName)"
        }
    }
}

function New-OwnedRuntimeDirectory([string]$SourceDirectory, [string]$RuntimeDirectory) {
    $sourceFull = [IO.Path]::GetFullPath($SourceDirectory).TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar)
    $runtimeFull = [IO.Path]::GetFullPath($RuntimeDirectory).TrimEnd([IO.Path]::DirectorySeparatorChar, [IO.Path]::AltDirectorySeparatorChar)
    $expectedParent = Split-Path -Parent $sourceFull
    if ((Split-Path -Parent $runtimeFull) -ne $expectedParent -or (Split-Path -Leaf $runtimeFull) -notlike 'manifests.runtime-*') {
        throw "Refusing to use unrecognized runtime manifest directory: $runtimeFull"
    }
    Assert-NoReparsePoint $expectedParent
    Assert-NoReparsePoint $sourceFull
    if (Test-Path -LiteralPath $runtimeFull) { throw "Runtime manifest directory already exists: $runtimeFull" }
    New-Item -ItemType Directory -Path $runtimeFull | Out-Null
    Assert-NoReparsePoint $runtimeFull
    Copy-ManifestTreeSafely -SourceDirectory $sourceFull -DestinationDirectory $runtimeFull
    return $runtimeFull
}

$manifestRoot = [IO.Path]::GetFullPath($ManifestDirectory)
$templateRoot = [IO.Path]::GetFullPath($TemplateDirectory)
$cueMesh = (Resolve-Path -LiteralPath $CueMeshExecutable).Path
$cueMeshHome = Split-Path -Parent $manifestRoot
$runtimeDirectory = Join-Path $cueMeshHome "manifests.runtime-$([Guid]::NewGuid().ToString('N'))"
$ownedSpecs = Get-PreviewOwnedManifestSpecs
$migrated = [Collections.Generic.List[object]]::new()
$unconfirmed = [Collections.Generic.List[object]]::new()
$agentDetectionWarnings = [Collections.Generic.List[string]]::new()
$backupDirectory = $null

New-Item -ItemType Directory -Path $manifestRoot -Force | Out-Null
Assert-ManifestTreeHasNoReparsePoints $manifestRoot
function Test-AgentIdPresent([string]$AgentId) {
    $escapedId = [regex]::Escape($AgentId)
    foreach ($manifestFile in Get-ChildItem -LiteralPath $manifestRoot -Filter '*.yaml' -File) {
        $text = Get-Content -Raw -LiteralPath $manifestFile.FullName
        if ($text.TrimStart().StartsWith('{')) {
            try {
                $document = $text | ConvertFrom-Json -ErrorAction Stop
                if (@($document.agents | Where-Object { $_.id -eq $AgentId }).Count -gt 0) { return $true }
                continue
            } catch {
                # Invalid JSON remains untouched and blocks new Agent copies so
                # the launcher cannot create an accidental duplicate.
                $agentDetectionWarnings.Add("Could not parse $($manifestFile.Name) as JSON; Agent copies were skipped conservatively.")
                return $true
            }
        }
        if ($text -match "(?m)(?:\x22id\x22|\x27id\x27|id)\s*:\s*(?:\x27|\x22)?$escapedId(?:\x27|\x22)?(?:\s*[,}\]]|\s*$)") {
            return $true
        }
    }
    return $false
}
foreach ($entry in $ownedSpecs.GetEnumerator()) {
    if ($entry.Value.Template) {
        $target = Join-Path $manifestRoot $entry.Key
        if (!(Test-Path -LiteralPath $target -PathType Leaf)) {
            $shouldInstall = switch ($entry.Key) {
                'desktop.cuemesh.yaml' { !(Test-AgentIdPresent 'dcc-main') }
                'desktop-codebuddy.cuemesh.yaml' { !(Test-AgentIdPresent 'codebuddy') }
                'desktop-codex.cuemesh.yaml' { !(Test-AgentIdPresent 'codex') }
                'desktop-voxy-lead.cuemesh.yaml' { !(Test-AgentIdPresent 'voxy-lead') }
                'desktop-workbuddy-enterprise.cuemesh.yaml' { !(Test-AgentIdPresent 'workbuddy-enterprise') }
                'desktop-workbuddy-local.cuemesh.yaml' { !(Test-AgentIdPresent 'workbuddy-local') }
                'desktop-workbuddy-cloud.cuemesh.yaml' { !(Test-AgentIdPresent 'workbuddy-cloud') }
                'desktop-workbuddy-acp.cuemesh.yaml' { !(Test-AgentIdPresent 'workbuddy-acp') }
                'desktop-parallel.cuemesh.yaml' {
                    @(Get-ChildItem -LiteralPath $manifestRoot -Filter '*.yaml' -File |
                        Select-String -Pattern '^\s*delegation_parent:\s*true\s*(?:#.*)?$|^\s*-\s*id:\s*[\"'']?dcc-parallel[\"'']?\s*$').Count -eq 0
                }
                default { $true }
            }
            if (!$shouldInstall) { continue }
            $template = Join-Path $templateRoot $entry.Value.Template
            if (!(Test-Path -LiteralPath $template -PathType Leaf)) { throw "Preview manifest template is missing: $template" }
            Copy-Item -LiteralPath $template -Destination $target
        }
    }
}

foreach ($entry in $ownedSpecs.GetEnumerator()) {
    $path = Join-Path $manifestRoot $entry.Key
    if (!(Test-Path -LiteralPath $path -PathType Leaf)) { continue }
    $text = Get-Content -Raw -LiteralPath $path
    $hash = Get-NormalizedManifestHash $text
    $converted = Convert-ManifestMetadata -Text $text -ManifestId $entry.Value.ManifestId
    $isCurrent = $converted.Success -and !$converted.Changed -and
        $text -match "(?m)^\s*(?:\x27|\x22)?manifest(?:\x27|\x22)?\s*:\s*(?:\x27|\x22)?$([regex]::Escape($entry.Value.ManifestId))(?:\x27|\x22)?\s*,?\s*$"
    $approved = $entry.Value.LegacyHashes -contains $hash -and $text -match "(?m)^\s+name\s*:\s*(?:\x27|\x22)?$([regex]::Escape($entry.Value.LegacyName))(?:\x27|\x22)?\s*(?:#.*)?$"
    if (!$approved -and !$isCurrent) {
        $unconfirmed.Add([pscustomobject]@{ File = $entry.Key; Sha256 = $hash })
        continue
    }
    if ($isCurrent) { continue }

    if (!$backupDirectory) {
        $timestamp = [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffZ')
        $backupDirectory = Join-Path $cueMeshHome "manifest-backups\$timestamp-$([Guid]::NewGuid().ToString('N'))"
        New-Item -ItemType Directory -Path $backupDirectory -Force | Out-Null
    }
    $backup = Join-Path $backupDirectory $entry.Key
    Copy-Item -LiteralPath $path -Destination $backup
    if (!$converted.Success) { throw "Could not migrate $($entry.Key): $($converted.Reason)" }
    Write-ManifestFile -Path $path -Text $converted.Text
    $migrated.Add([pscustomobject]@{ File = $entry.Key; OriginalSha256 = $hash; Backup = $backup })
}

$liveCheck = Invoke-ManifestCheck $manifestRoot
$effectiveDirectory = $manifestRoot
$runtimeOnly = $false
$runtimeActions = [Collections.Generic.List[object]]::new()
if ($liveCheck.ExitCode -ne 0) {
    $runtimeOnly = $true
    $effectiveDirectory = New-OwnedRuntimeDirectory -SourceDirectory $manifestRoot -RuntimeDirectory $runtimeDirectory
    foreach ($entry in $ownedSpecs.GetEnumerator()) {
        $runtimePath = Join-Path $effectiveDirectory $entry.Key
        if (!(Test-Path -LiteralPath $runtimePath -PathType Leaf)) { continue }
        $originalText = Get-Content -Raw -LiteralPath $runtimePath
        $converted = Convert-ManifestMetadata -Text $originalText -ManifestId $entry.Value.ManifestId
        if (!$converted.Success) {
            throw "Could not isolate incompatible metadata in $($entry.Key): $($converted.Reason)"
        }
        if ($converted.Changed) {
            Write-ManifestFile -Path $runtimePath -Text $converted.Text
            $runtimeActions.Add([pscustomobject]@{ File = $entry.Key; Action = 'normalized metadata in runtime copy' })
        }
    }
}

$effectiveCheck = if ($runtimeOnly) { Invoke-ManifestCheck $effectiveDirectory } else { $liveCheck }
if ($effectiveCheck.ExitCode -ne 0) {
    throw "CueMesh rejected the preview manifest composition. Live: $($liveCheck.Output) Effective: $($effectiveCheck.Output)"
}

$report = [ordered]@{
    schema_version = 1
    manifest_directory = $manifestRoot
    effective_directory = $effectiveDirectory
    runtime_only = $runtimeOnly
    migrated = @($migrated)
    backup_directory = $backupDirectory
    unconfirmed_files = @($unconfirmed)
    agent_detection_warnings = @($agentDetectionWarnings)
    runtime_actions = @($runtimeActions)
    live_check = $liveCheck.Output
    effective_check = $effectiveCheck.Output
}
$reportPath = Join-Path $cueMeshHome 'preview-manifests.json'
$report | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $reportPath -Encoding UTF8

[pscustomobject]@{
    ManifestDirectory = $manifestRoot
    EffectiveDirectory = $effectiveDirectory
    RuntimeOnly = $runtimeOnly
    MigratedFiles = @($migrated | ForEach-Object { $_.File })
    UnconfirmedFiles = @($unconfirmed | ForEach-Object { $_.File })
    AgentDetectionWarnings = @($agentDetectionWarnings)
    BackupDirectory = $backupDirectory
    ReportPath = $reportPath
    LiveCheck = $liveCheck.Output
    EffectiveCheck = $effectiveCheck.Output
}
