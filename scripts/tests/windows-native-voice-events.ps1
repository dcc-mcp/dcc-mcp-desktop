$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Speech
$fixtureWave = $env:DCC_MCP_VOICE_FIXTURE_WAV
if (-not $fixtureWave) { throw 'A test-owned wave path is required.' }
$synth = [System.Speech.Synthesis.SpeechSynthesizer]::new()
try {
    $voice = $synth.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Culture.Name -eq 'zh-CN' } | Select-Object -First 1
    $recognizer = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers() |
        Where-Object { $_.Culture.Name -eq 'zh-CN' } | Select-Object -First 1
    if (-not $voice -or -not $recognizer) { throw 'The fixture requires a zh-CN voice and recognizer.' }
    $synth.SelectVoice($voice.VoiceInfo.Name)
    $synth.SetOutputToWaveFile($fixtureWave)
    if ($env:DCC_MCP_VOICE_FIXTURE_FINISH -eq '1') {
        $synth.SpeakSsml("<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='zh-CN'>打开场景创建一个立方体。<break time='10s'/></speak>")
    } else {
        $synth.Speak('打开场景创建一个立方体')
    }
    $synth.SetOutputToNull()
    $source = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '../../src-tauri/src/windows_voice.ps1')
    $microphoneInput = 'recognizer.SetInputToDefaultAudioDevice();'
    if (-not $source.Contains($microphoneInput)) { throw 'Voice helper input contract changed.' }
    $source = $source.Replace($microphoneInput,
        'recognizer.SetInputToWaveFile(Environment.GetEnvironmentVariable("DCC_MCP_VOICE_FIXTURE_WAV"));')
    if ($env:DCC_MCP_VOICE_FIXTURE_FINISH -eq '1') {
        $final = 'recognizer.SpeechRecognized += (s, e) => Emit("final", e.Result.Text);'
        if (-not $source.Contains($final)) { throw 'Voice helper final-result contract changed.' }
        $source = $source.Replace($final,
            'recognizer.SpeechRecognized += (s, e) => { Emit("interim", "fixture-final-pending"); Thread.Sleep(1500); Emit("final", e.Result.Text); };')
    }
    if ($source.Contains('SetInputToDefaultAudioDevice')) { throw 'Fixture must not access the microphone.' }
    $env:DCC_MCP_VOICE_LANGUAGE = 'zh-CN'
    Invoke-Expression $source
} finally {
    $synth.Dispose()
}
