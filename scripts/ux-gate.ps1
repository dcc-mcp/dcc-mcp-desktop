param(
  [Parameter(Mandatory=$true)][string]$Manifest,
  [string]$Output
)
$ErrorActionPreference = 'Stop'
if(-not (Test-Path -LiteralPath $Manifest)){ throw "Manifest not found: $Manifest" }
$run = Get-Content -Raw -LiteralPath $Manifest | ConvertFrom-Json
$required = 'flow_id','platform','app_version','steps','keyframes','observations'
$missing = @($required | Where-Object { $null -eq $run.$_ })
$status = if($missing.Count -gt 0){ 'blocked' } else { 'review' }
$result = [ordered]@{ status=$status; flow_id=$run.flow_id; platform=$run.platform; app_version=$run.app_version; missing=$missing; hard_failures=@(); soft_reviews=@('Visual diff and interaction-quality review are not implemented in this offline draft.') }
$json = $result | ConvertTo-Json -Depth 8
if($Output){ $json | Set-Content -LiteralPath $Output -Encoding utf8 } else { $json }
if($missing.Count -gt 0){ exit 2 }
