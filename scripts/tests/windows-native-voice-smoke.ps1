$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'This test requires Windows.' }

Add-Type -AssemblyName System.Speech
$recognizer = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers() |
    Where-Object { $_.Culture.Name -eq 'zh-CN' } | Select-Object -First 1
$synth = [System.Speech.Synthesis.SpeechSynthesizer]::new()
$shortFile = Join-Path $env:TEMP ("dcc-native-voice-short-" + [Guid]::NewGuid().ToString('N') + '.wav')
$longFile = Join-Path $env:TEMP ("dcc-native-voice-long-" + [Guid]::NewGuid().ToString('N') + '.wav')
$process = $null

function New-FixtureWave([string]$Path, [switch]$TrailingSilence) {
    $synth.SetOutputToWaveFile($Path)
    if ($TrailingSilence) {
        $ssml = "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='zh-CN'>打开场景创建一个立方体。<break time='10s'/></speak>"
        $synth.SpeakSsml($ssml)
    } else {
        $synth.Speak('打开场景创建一个立方体')
    }
    $synth.SetOutputToNull()
}

function New-RedirectedSource([string]$WavePath, [switch]$HoldFinal) {
    $source = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '../../src-tauri/src/windows_voice.ps1')
    $microphoneInput = 'recognizer.SetInputToDefaultAudioDevice();'
    $finishLoop = 'while ((command = Console.ReadLine()) != null) {'
    if (-not $source.Contains($microphoneInput) -or -not $source.Contains($finishLoop)) {
        throw 'The helper protocol changed; refusing to run a fixture that might use a microphone.'
    }
    $source = $source.Replace(
        $microphoneInput,
        'recognizer.SetInputToWaveFile(Environment.GetEnvironmentVariable("DCC_MCP_VOICE_TEST_WAV"));')
    if ($HoldFinal) {
        $final = 'recognizer.SpeechRecognized += (s, e) => Emit("final", e.Result.Text);'
        $held = 'recognizer.SpeechRecognized += (s, e) => { Emit("interim", "fixture-final-pending"); Thread.Sleep(750); Emit("final", e.Result.Text); };'
        if (-not $source.Contains($final)) { throw 'The final-result handler changed.' }
        $source = $source.Replace($final, $held)
    }
    if ($source.Contains('SetInputToDefaultAudioDevice')) {
        throw 'The test must not access the microphone.'
    }
    $env:DCC_MCP_VOICE_TEST_WAV = $WavePath
    return $source
}

function Start-NativeVoice([string]$Source) {
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($Source))
    $start = [System.Diagnostics.ProcessStartInfo]::new()
    $start.FileName = Join-Path $env:SystemRoot 'System32/WindowsPowerShell/v1.0/powershell.exe'
    $start.Arguments = "-NoLogo -NoProfile -NonInteractive -EncodedCommand $encoded"
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardInput = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.StandardOutputEncoding = [Text.Encoding]::UTF8
    return [System.Diagnostics.Process]::Start($start)
}

function Read-NativeEvent([System.Diagnostics.Process]$Process, [int]$TimeoutMilliseconds = 15000) {
    $line = $Process.StandardOutput.ReadLineAsync()
    if (-not $line.Wait($TimeoutMilliseconds)) { throw 'Native voice fixture timed out.' }
    if ($null -eq $line.Result) { return $null }
    return $line.Result | ConvertFrom-Json
}

function Assert-NativeExited([System.Diagnostics.Process]$Process, [string]$Context) {
    if (-not $Process.WaitForExit(10000) -or $Process.ExitCode -ne 0) {
        $error = $Process.StandardError.ReadToEnd()
        throw "$Context failed with exit code $($Process.ExitCode): $error"
    }
}

try {
    $voice = $synth.GetInstalledVoices() |
        Where-Object { $_.VoiceInfo.Culture.Name -eq 'zh-CN' } | Select-Object -First 1
    if (-not $recognizer -or -not $voice) {
        throw 'The test needs an installed zh-CN recognizer and synthesis voice.'
    }
    $synth.SelectVoice($voice.VoiceInfo.Name)
    $env:DCC_MCP_VOICE_LANGUAGE = 'zh-CN'
    New-FixtureWave $shortFile
    New-FixtureWave $longFile -TrailingSilence

    # Natural completion from a finite waveform.
    $source = New-RedirectedSource $shortFile
    $process = Start-NativeVoice $source
    $ready = $false
    $final = $false
    while (-not $final) {
        $event = Read-NativeEvent $process
        if ($null -eq $event) { throw 'Native recognition exited before returning final text.' }
        if ($event.type -eq 'error') { throw "Native recognition failed: $($event.text)" }
        if ($event.type -eq 'ready') { $ready = $true }
        if ($event.type -eq 'final' -and $event.text.Trim()) { $final = $true }
    }
    if (-not $ready) { throw 'Native recognition did not report readiness.' }
    Assert-NativeExited $process 'Natural waveform completion'
    $process.Dispose()
    $process = $null

    # A finish request must keep stdin/stdout open long enough for a pending final.
    $source = New-RedirectedSource $longFile -HoldFinal
    $process = Start-NativeVoice $source
    $pendingFinal = $false
    while (-not $pendingFinal) {
        $event = Read-NativeEvent $process
        if ($null -eq $event) { throw 'Native recognition exited before the finish fixture was ready.' }
        if ($event.type -eq 'error') { throw "Native recognition failed: $($event.text)" }
        if ($event.type -eq 'interim' -and $event.text -eq 'fixture-final-pending') {
            $pendingFinal = $true
        }
    }
    $process.StandardInput.WriteLine('finish')
    $process.StandardInput.Flush()
    $finalAfterFinish = $false
    while ($true) {
        $event = Read-NativeEvent $process
        if ($null -eq $event) { break }
        if ($event.type -eq 'error') { throw "Native finish failed: $($event.text)" }
        if ($event.type -eq 'final' -and $event.text.Trim()) { $finalAfterFinish = $true }
    }
    if (-not $finalAfterFinish) { throw 'Finish did not preserve the pending final result.' }
    Assert-NativeExited $process 'Graceful finish'
    $process.Dispose()
    $process = $null

    # A disconnected parent must cancel immediately rather than waiting for the wave to end.
    $source = New-RedirectedSource $longFile
    $process = Start-NativeVoice $source
    while ($true) {
        $event = Read-NativeEvent $process
        if ($null -eq $event) { throw 'Native recognition exited before becoming ready.' }
        if ($event.type -eq 'error') { throw "Native recognition failed: $($event.text)" }
        if ($event.type -eq 'ready') { break }
    }
    $process.StandardInput.Close()
    Assert-NativeExited $process 'Parent disconnect cancellation'

    Write-Output 'Windows native recognition passed natural completion, graceful finish with a pending final, and parent-disconnect cancellation; no microphone was used.'
} finally {
    if ($null -ne $process) {
        if (-not $process.HasExited) { $process.Kill(); $process.WaitForExit() }
        $process.Dispose()
    }
    $synth.Dispose()
    Remove-Item -LiteralPath $shortFile, $longFile -ErrorAction SilentlyContinue
    Remove-Item Env:DCC_MCP_VOICE_LANGUAGE, Env:DCC_MCP_VOICE_TEST_WAV -ErrorAction SilentlyContinue
}
