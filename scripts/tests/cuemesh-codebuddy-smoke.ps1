param([Parameter(Mandatory=$true)][string]$CueMeshExecutable)
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:TEMP ('dcc-desktop-codebuddy-smoke-' + [Guid]::NewGuid().ToString('N'))
$env:CUEMESH_HOME = $root
$env:CUEMESH_DIR = Join-Path $root 'manifests'
$env:CUEMESH_WORKSPACE = Join-Path $root 'workspace'
$env:CUEMESH_DATABASE_URL = Join-Path $root 'cue.db'
New-Item -ItemType Directory -Path $env:CUEMESH_DIR,$env:CUEMESH_WORKSPACE -Force | Out-Null
foreach ($manifest in @('preview.cuemesh.yaml', 'preview-codebuddy.cuemesh.yaml', 'preview-codex.cuemesh.yaml')) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot "../windows/$manifest") -Destination $env:CUEMESH_DIR
}
$token = [Guid]::NewGuid().ToString('N') + [Guid]::NewGuid().ToString('N')
$env:CUEMESH_TOKEN = $token
$service = Start-Process -FilePath $CueMeshExecutable -ArgumentList @('serve','--mode','local','--bind','127.0.0.1:0') `
    -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $root 'stdout.log') -RedirectStandardError (Join-Path $root 'stderr.log')
Remove-Item Env:CUEMESH_TOKEN
function Test-RunStream([string]$Base, [hashtable]$Headers, [string]$SessionId, [string]$RunId) {
    $cursor = -1
    for ($pageNumber = 0; $pageNumber -lt 512; $pageNumber++) {
        $page = Invoke-RestMethod -Uri "$Base/sessions/$SessionId/events.json?after=$cursor" -Headers $Headers
        if (@($page.events | Where-Object { $_.event_type -eq 'prompt.delta' -and $_.data.run_id -eq $RunId }).Count) { return $true }
        if (!@($page.events).Count) { return $false }
        if ($page.next_after -le $cursor) { throw 'CueMesh event cursor did not advance.' }
        $cursor = $page.next_after
    }
    throw 'CueMesh event history exceeded the smoke-test page limit.'
}
function Get-ConfirmedOptionValue($response, $id, $category, $requested) {
    $confirmed = @($response.configOptions | Where-Object { $_.id -eq $id -and $_.category -eq $category }) | Select-Object -First 1
    if ($confirmed -and $confirmed.currentValue -ceq $requested) {
        return $confirmed.currentValue
    }
    if ($confirmed -and $category -eq 'thought_level' -and $requested -ceq 'enabled' -and
        $confirmed.currentValue -cin @('minimal', 'low', 'medium', 'high', 'xhigh', 'max')) {
        return $confirmed.currentValue
    }
    throw "CodeBuddy did not confirm the $category setting."
}

try {
    $endpointFile = Join-Path $root 'run/cuemesh.endpoint.json'
    $deadline = [DateTime]::UtcNow.AddSeconds(30)
    do {
        Start-Sleep -Milliseconds 250
        $endpoint = if (Test-Path -LiteralPath $endpointFile) { Get-Content -Raw -LiteralPath $endpointFile | ConvertFrom-Json } else { $null }
    } until (($endpoint -and $endpoint.pid -eq $service.Id) -or $service.HasExited -or [DateTime]::UtcNow -gt $deadline)
    if (!$endpoint -or $endpoint.pid -ne $service.Id) { throw 'CueMesh did not start for the ACP smoke test.' }
    $base = "http://$($endpoint.bind)/api/v1"
    $headers = @{ Authorization = "Bearer $token" }
    $confirmedValues = @{}
    $agents = (Invoke-RestMethod -Uri "$base/agents" -Headers $headers).agents
    foreach ($id in @('dcc-main', 'codebuddy', 'codex')) {
        if (!@($agents | Where-Object { $_.id -eq $id }).Count) { throw "Preview agent $id is missing." }
    }
    $session = Invoke-RestMethod -Method Post -Uri "$base/sessions" -Headers $headers -ContentType 'application/json' -Body '{"agent_id":"codebuddy"}'
    $options = (Invoke-RestMethod -Uri "$base/sessions/$($session.id)/acp-options" -Headers $headers).configOptions
    $model = @($options | Where-Object { $_.category -eq 'model' }) | Select-Object -First 1
    if (!$model) { throw 'CodeBuddy did not advertise model.' }
    $modelChoices = @($model.options | ForEach-Object { if ($_.options) { $_.options } else { $_ } })
    $alternateModel = $modelChoices | Where-Object { $_.value -and $_.value -ne $model.currentValue } | Select-Object -First 1
    $modelSwitched = $false
    if ($alternateModel) {
        foreach ($value in @($alternateModel.value, $model.currentValue)) {
            $body = @{ configId = $model.id; value = $value } | ConvertTo-Json -Compress
            $confirmed = Invoke-RestMethod -Method Put -Uri "$base/sessions/$($session.id)/acp-options" -Headers $headers -ContentType 'application/json' -Body $body
            if (!@($confirmed.configOptions | Where-Object { $_.id -eq $model.id -and $_.currentValue -eq $value }).Count) {
                throw 'CodeBuddy did not confirm the model switch or restore.'
            }
        }
        $modelSwitched = $true
    }
    # Re-read because available thought levels may depend on the selected model.
    $options = (Invoke-RestMethod -Uri "$base/sessions/$($session.id)/acp-options" -Headers $headers).configOptions
    $initialThought = @($options | Where-Object { $_.category -eq 'thought_level' }) | Select-Object -First 1
    foreach ($category in @('model', 'thought_level')) {
        $option = @($options | Where-Object { $_.category -eq $category }) | Select-Object -First 1
        if (!$option) { throw "CodeBuddy did not advertise $category." }
        $choices = @($option.options | ForEach-Object { if ($_.options) { $_.options } else { $_ } })
        $value = $option.currentValue
        if ($category -eq 'thought_level') {
            $alternate = $choices | Where-Object { $_.value -ne $option.currentValue } | Select-Object -First 1
            if ($alternate) { $value = $alternate.value }
        }
        $body = @{ configId = $option.id; value = $value } | ConvertTo-Json -Compress
        $confirmed = Invoke-RestMethod -Method Put -Uri "$base/sessions/$($session.id)/acp-options" -Headers $headers -ContentType 'application/json' -Body $body
        $confirmedValues[$category] = Get-ConfirmedOptionValue $confirmed $option.id $category $value
    }
    $run = Invoke-RestMethod -Method Post -Uri "$base/sessions/$($session.id)/runs" -Headers $headers -ContentType 'application/json' -Body '{"content":"Reply with exactly: CODEBUDDY_SMOKE_OK"}'
    $deadline = [DateTime]::UtcNow.AddSeconds(120)
    do {
        Start-Sleep -Milliseconds 500
        $result = Invoke-RestMethod -Uri "$base/runs/$($run.id)" -Headers $headers
    } until ($result.status -in @('completed','failed','cancelled') -or [DateTime]::UtcNow -gt $deadline)
    if ($result.status -ne 'completed') { throw "CodeBuddy conversation did not complete: $($result.status); $($result.error)" }
    $history = Invoke-RestMethod -Uri "$base/sessions/$($session.id)/messages" -Headers $headers
    $userMessages = @($history.messages | Where-Object { $_.role -eq 'user' -and $_.content -eq 'Reply with exactly: CODEBUDDY_SMOKE_OK' })
    if ($userMessages.Count -ne 1) { throw "CodeBuddy persisted $($userMessages.Count) copies of the fixture user message." }
    if (!(@($history.messages | Where-Object { $_.role -eq 'assistant' -and $_.content -match 'CODEBUDDY_SMOKE_OK' }).Count)) {
        throw 'CodeBuddy completed without the expected assistant response.'
    }
    if (!(Test-RunStream $base $headers $session.id $run.id)) {
        throw 'CodeBuddy completed without streaming prompt.delta events.'
    }
    $afterOptions = (Invoke-RestMethod -Uri "$base/sessions/$($session.id)/acp-options" -Headers $headers).configOptions
    foreach ($category in $confirmedValues.Keys) {
        $option = @($afterOptions | Where-Object { $_.category -eq $category }) | Select-Object -First 1
        if (!$option -or $option.currentValue -ne $confirmedValues[$category]) {
            throw "CodeBuddy did not retain the $category setting after the run."
        }
    }
    $thoughtRestored = $false
    if ($initialThought -and $confirmedValues['thought_level'] -ne $initialThought.currentValue) {
        $currentThought = @($afterOptions | Where-Object { $_.id -eq $initialThought.id }) | Select-Object -First 1
        $restoreChoices = @($currentThought.options | ForEach-Object { if ($_.options) { $_.options } else { $_ } })
        if (!@($restoreChoices | Where-Object { $_.value -eq $initialThought.currentValue }).Count) {
            throw 'CodeBuddy no longer advertises the original thought level; restore was not attempted.'
        }
        $body = @{ configId = $initialThought.id; value = $initialThought.currentValue } | ConvertTo-Json -Compress
        $restored = Invoke-RestMethod -Method Put -Uri "$base/sessions/$($session.id)/acp-options" -Headers $headers -ContentType 'application/json' -Body $body
        $restoredValue = Get-ConfirmedOptionValue $restored $initialThought.id 'thought_level' $initialThought.currentValue
        $followup = Invoke-RestMethod -Method Post -Uri "$base/sessions/$($session.id)/runs" -Headers $headers -ContentType 'application/json' -Body '{"content":"Reply with exactly: CODEBUDDY_RESTORE_OK"}'
        $deadline = [DateTime]::UtcNow.AddSeconds(120)
        do {
            Start-Sleep -Milliseconds 500
            $followupResult = Invoke-RestMethod -Uri "$base/runs/$($followup.id)" -Headers $headers
        } until ($followupResult.status -in @('completed','failed','cancelled') -or [DateTime]::UtcNow -gt $deadline)
        if ($followupResult.status -ne 'completed') { throw "CodeBuddy follow-up after restore did not complete: $($followupResult.status)" }
        $followupHistory = Invoke-RestMethod -Uri "$base/sessions/$($session.id)/messages" -Headers $headers
        $followupUsers = @($followupHistory.messages | Where-Object { $_.role -eq 'user' -and $_.run_id -eq $followup.id })
        if ($followupUsers.Count -ne 1 -or !@($followupHistory.messages | Where-Object { $_.role -eq 'assistant' -and $_.content -match 'CODEBUDDY_RESTORE_OK' }).Count) {
            throw 'CodeBuddy did not persist one follow-up user message and the expected response after restore.'
        }
        if (!(Test-RunStream $base $headers $session.id $followup.id)) {
            throw 'CodeBuddy follow-up after restore did not stream.'
        }
        $followupOptions = (Invoke-RestMethod -Uri "$base/sessions/$($session.id)/acp-options" -Headers $headers).configOptions
        if (!@($followupOptions | Where-Object { $_.id -eq $initialThought.id -and $_.currentValue -ceq $restoredValue }).Count) {
            throw 'CodeBuddy did not retain the restored thought level after the follow-up run.'
        }
        $thoughtRestored = $true
    }
    $userMessageHasRunId = $userMessages[0].run_id -eq $run.id
    if (!$userMessageHasRunId) { throw 'CodeBuddy did not associate the user message with its run.' }
    Write-Output "CodeBuddy confirmed its settings, streamed the reply, and retained the session options. model_switch_and_restore=$modelSwitched thought_restore_and_followup=$thoughtRestored user_message_count=1 user_message_has_run_id=$userMessageHasRunId"
} finally {
    if (!$service.HasExited) { $service.Kill(); $service.WaitForExit() }
}
