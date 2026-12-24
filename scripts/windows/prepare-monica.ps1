param([Parameter(Mandatory=$true)][string]$ManifestDirectory)

# Credentials remain in the service environment; the manifest contains only
# the user-supplied Agent identifier and is never overwritten.
$target = Join-Path $ManifestDirectory 'desktop-monica.cuemesh.yaml'
function Assert-ManifestTreeHasNoReparsePoints([string]$Directory) {
    $root = Get-Item -LiteralPath $Directory -Force
    if ($root.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw "Refusing to read a manifest reparse point: $Directory"
    }
    foreach ($item in Get-ChildItem -LiteralPath $Directory -Force) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw "Refusing to read a manifest reparse point: $($item.FullName)"
        }
        if ($item.PSIsContainer) { Assert-ManifestTreeHasNoReparsePoints -Directory $item.FullName }
    }
}
Assert-ManifestTreeHasNoReparsePoints $ManifestDirectory
function Test-MonicaAgentConfigured {
    foreach ($manifestFile in Get-ChildItem -LiteralPath $ManifestDirectory -Filter '*.yaml' -File) {
        $text = Get-Content -Raw -LiteralPath $manifestFile.FullName
        if ($text.TrimStart().StartsWith('{')) {
            try {
                $document = $text | ConvertFrom-Json -ErrorAction Stop
                if (@($document.agents | Where-Object { $_.id -eq 'monica' }).Count -gt 0) { return $true }
                continue
            } catch {
                Write-Warning "Could not parse $($manifestFile.Name) as JSON; Monica manifest creation was skipped conservatively."
                return $true
            }
        }
        if ($text -match "(?m)(?:\x22id\x22|\x27id\x27|id)\s*:\s*(?:\x27|\x22)?monica(?:\x27|\x22)?(?:\s*[,}\]]|\s*$)") {
            return $true
        }
    }
    return $false
}

$alreadyConfigured = Test-MonicaAgentConfigured
if (!$alreadyConfigured -and !(Test-Path -LiteralPath $target) -and
    ![string]::IsNullOrWhiteSpace($env:CUEMESH_MONICA_URL) -and
    ![string]::IsNullOrWhiteSpace($env:CUEMESH_MONICA_AGENT_ID)) {
    $manifest = @{
        apiVersion = 'cuemesh.dev/v1'; kind = 'Team'; metadata = @{ manifest = 'dcc-desktop-monica' }
        agents = @(@{ id = 'monica'; type = 'monica'; name = 'Monica';
            entrypoints = @{ monica = @{ agent_id = $env:CUEMESH_MONICA_AGENT_ID } };
            capabilities = @{ sessions = 'supported' } })
    }
    $manifest | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $target -Encoding UTF8
}
