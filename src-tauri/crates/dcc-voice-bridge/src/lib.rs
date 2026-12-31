//! Lightweight local voice bridge sidecar engine and Desktop supervisor (#98).
//!
//! Responsibilities:
//! 1. Supervise a pinned local inference runtime (e.g. `whisper-cli`) installed via
//!    `voice_runtime.rs` with SHA-256 verification.
//! 2. Perform energy-based VAD / silence detection on incoming WAV audio and filter known
//!    Whisper no-speech hallucinations so silence or ultra-short clips always return `""`.
//! 3. Expose a loopback-only (`127.0.0.1:0`) HTTP endpoint under a per-launch random secret
//!    path (`/<secret>/health`, `/<secret>/transcribe`) that rejects missing secrets and
//!    untrusted `Origin` headers.
//! 4. Run a short silence warmup inference before reporting `/health` as ready (`200 OK`).
//! 5. Bind bridge & inference child process lifetime to the parent process via a stdin pipe
//!    monitor thread (when parent exits or crashes, stdin EOF immediately terminates children).
//! 6. Detect Windows illegal-instruction exit (`0xc000001d`) on AVX2 builds, fall back to the
//!    non-AVX2 variant automatically, and persist the preference.

use axum::{
    body::Bytes,
    extract::{DefaultBodyLimit, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{
    atomic::{AtomicBool, AtomicU32, Ordering},
    Arc, Mutex, OnceLock,
};
use std::time::{Duration, Instant};
use tokio::net::TcpListener;
use uuid::Uuid;

/// Windows NTSTATUS `STATUS_ILLEGAL_INSTRUCTION` (`0xC000001D` as signed i32).
pub const WINDOWS_ILLEGAL_INSTRUCTION_EXIT: i32 = -1073741795; // 0xC000001Du32 as i32
/// Unsigned representation returned by some wrappers / diagnostics.
pub const WINDOWS_ILLEGAL_INSTRUCTION_U32: u32 = 0xC000_001D;

const MIN_SPEECH_DURATION_MS: u64 = 250;
const SPEECH_RMS_THRESHOLD: f32 = 0.008;
const FRAME_MS: usize = 30;
const MAX_AUDIO_BYTES: usize = 25 * 1024 * 1024;

/// Exact stock Whisper hallucinations emitted on silence or low-energy noise.
const SILENCE_HALLUCINATIONS: &[&str] = &[
    "[blank_audio]",
    "(blank audio)",
    "[silence]",
    "(silence)",
    "[music]",
    "(music)",
    "[applause]",
    "(applause)",
    "thank you",
    "thank you.",
    "thank you!",
    "thank you for watching",
    "thank you for watching.",
    "thanks for watching",
    "thanks for watching.",
    "you",
    "you.",
    "bye",
    "bye.",
    "goodbye.",
    "谢谢观看",
    "谢谢观看。",
    "感谢观看",
    "感谢观看。",
    "感谢收看",
    "ご視聴ありがとうございました",
];

/// Attribution/credit boilerplate prefixes emitted by Whisper on silent segments.
const SILENCE_HALLUCINATION_PREFIXES: &[&str] = &[
    "subtitles by",
    "captioned by",
    "transcribed by",
    "字幕由",
    "请不吝点赞",
    "订阅频道",
];

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VoiceBridgePersistedState {
    pub preferred_variant: Option<String>,
    #[serde(default)]
    pub avx2_failed: bool,
    #[serde(default)]
    pub enabled: bool,
    pub selected_model: Option<String>,
    pub installed_version: Option<String>,
}

impl VoiceBridgePersistedState {
    pub fn load(path: &Path) -> Self {
        std::fs::read_to_string(path)
            .ok()
            .and_then(|s| serde_json::from_str::<Self>(&s).ok())
            .unwrap_or_default()
    }

    pub fn save(&self, path: &Path) -> Result<(), String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("failed to create voice bridge state directory: {e}"))?;
        }
        let body = serde_json::to_string_pretty(self)
            .map_err(|e| format!("failed to serialize voice bridge state: {e}"))?;
        std::fs::write(path, body).map_err(|e| format!("failed to write voice bridge state: {e}"))
    }
}

/// Generate a high-entropy random secret URL path segment per launch (64 lowercase hex chars).
pub fn generate_secret_path() -> String {
    format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())
}

/// Validate `Origin` header on the loopback voice bridge.
///
/// Rejects arbitrary external web origins so untrusted web pages cannot submit audio or
/// probe the local transcription endpoint.
pub fn is_trusted_origin(origin: Option<&str>) -> bool {
    let Some(raw) = origin.map(str::trim).filter(|s| !s.is_empty()) else {
        // Native HTTP clients (Tauri backend / local tests) omit Origin.
        return true;
    };
    if raw.eq_ignore_ascii_case("null") {
        return true;
    }
    let lower = raw.to_ascii_lowercase();
    if matches!(
        lower.as_str(),
        "tauri://localhost" | "http://tauri.localhost" | "https://tauri.localhost"
    ) {
        return true;
    }
    for prefix in [
        "http://127.0.0.1:",
        "http://localhost:",
        "https://127.0.0.1:",
        "https://localhost:",
    ] {
        if let Some(rest) = lower.strip_prefix(prefix) {
            return !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit());
        }
    }
    matches!(
        lower.as_str(),
        "http://127.0.0.1" | "http://localhost" | "https://127.0.0.1" | "https://localhost"
    )
}

/// True when an exit code indicates Windows AVX2 `STATUS_ILLEGAL_INSTRUCTION` (`0xc000001d`).
pub fn is_illegal_instruction_exit(code: Option<i32>) -> bool {
    let Some(c) = code else {
        return false;
    };
    c == WINDOWS_ILLEGAL_INSTRUCTION_EXIT || (c as u32) == WINDOWS_ILLEGAL_INSTRUCTION_U32
}

/// Decoded PCM audio summary for VAD and silence rejection.
#[derive(Debug, Clone)]
pub struct DecodedPcm {
    pub sample_rate: u32,
    pub samples: Vec<f32>,
}

/// Parse a 16-bit PCM WAV buffer into mono normalized `[-1.0, 1.0]` samples.
pub fn decode_pcm16_wav(bytes: &[u8]) -> Result<DecodedPcm, String> {
    if bytes.len() < 44 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err("unsupported audio payload: expected RIFF WAVE PCM".to_owned());
    }
    let mut pos = 12usize;
    let mut channels: u16 = 1;
    let mut sample_rate: u32 = 16_000;
    let mut bits_per_sample: u16 = 16;
    let mut audio_format: u16 = 1;
    let mut data_slice: Option<&[u8]> = None;

    while pos + 8 <= bytes.len() {
        let chunk_id = &bytes[pos..pos + 4];
        let chunk_size = u32::from_le_bytes([
            bytes[pos + 4],
            bytes[pos + 5],
            bytes[pos + 6],
            bytes[pos + 7],
        ]) as usize;
        pos += 8;
        let end = pos.saturating_add(chunk_size).min(bytes.len());
        if chunk_id == b"fmt " && end - pos >= 16 {
            audio_format = u16::from_le_bytes([bytes[pos], bytes[pos + 1]]);
            channels = u16::from_le_bytes([bytes[pos + 2], bytes[pos + 3]]).max(1);
            sample_rate = u32::from_le_bytes([
                bytes[pos + 4],
                bytes[pos + 5],
                bytes[pos + 6],
                bytes[pos + 7],
            ])
            .max(1);
            bits_per_sample = u16::from_le_bytes([bytes[pos + 14], bytes[pos + 15]]);
        } else if chunk_id == b"data" {
            data_slice = Some(&bytes[pos..end]);
            break;
        }
        pos = end + (chunk_size & 1);
    }

    if audio_format != 1 || bits_per_sample != 16 {
        return Err(format!(
            "unsupported WAV encoding (format={audio_format}, bits={bits_per_sample}); expected 16-bit PCM"
        ));
    }
    let raw = data_slice.ok_or_else(|| "WAV data chunk missing".to_owned())?;
    let frame_bytes = usize::from(channels) * 2;
    let frame_count = raw.len() / frame_bytes;
    let mut samples = Vec::with_capacity(frame_count);
    for i in 0..frame_count {
        let base = i * frame_bytes;
        let mut sum = 0.0f32;
        for ch in 0..usize::from(channels) {
            let off = base + ch * 2;
            let s = i16::from_le_bytes([raw[off], raw[off + 1]]) as f32 / 32768.0;
            sum += s;
        }
        samples.push(sum / f32::from(channels));
    }
    Ok(DecodedPcm {
        sample_rate,
        samples,
    })
}

/// Encode mono 16kHz 16-bit PCM WAV bytes (used for silence warmup and trimmed utterances).
pub fn encode_pcm16_wav(sample_rate: u32, samples: &[f32]) -> Vec<u8> {
    let data_bytes = (samples.len() * 2) as u32;
    let riff_size = 36u32.saturating_add(data_bytes);
    let mut out = Vec::with_capacity(44 + samples.len() * 2);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&riff_size.to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM
    out.extend_from_slice(&1u16.to_le_bytes()); // mono
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&(sample_rate * 2).to_le_bytes()); // byte rate
    out.extend_from_slice(&2u16.to_le_bytes()); // block align
    out.extend_from_slice(&16u16.to_le_bytes()); // bits per sample
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_bytes.to_le_bytes());
    for &sample in samples {
        let clamped = sample.clamp(-1.0, 1.0);
        let quantized = (clamped * 32767.0).round() as i16;
        out.extend_from_slice(&quantized.to_le_bytes());
    }
    out
}

/// Generate a short 16kHz silence WAV buffer for model warmup.
pub fn build_silence_warmup_wav(duration_ms: u32) -> Vec<u8> {
    let sample_count = (16_000u32 * duration_ms / 1000) as usize;
    encode_pcm16_wav(16_000, &vec![0.0f32; sample_count])
}

/// Energy-based VAD check and silence trimmer.
///
/// Returns `None` when the audio is shorter than `MIN_SPEECH_DURATION_MS` or contains
/// only silence / sub-threshold noise so no speech inference is wasted on silence.
pub fn segment_speech_wav(wav_bytes: &[u8]) -> Result<Option<Vec<u8>>, String> {
    let decoded = decode_pcm16_wav(wav_bytes)?;
    let duration_ms = (decoded.samples.len() as u64 * 1000) / u64::from(decoded.sample_rate);
    if duration_ms < MIN_SPEECH_DURATION_MS {
        return Ok(None);
    }

    let frame_len = ((decoded.sample_rate as usize * FRAME_MS) / 1000).max(1);
    let mut first_active: Option<usize> = None;
    let mut last_active: Option<usize> = None;
    let mut active_frames = 0usize;

    for (idx, chunk) in decoded.samples.chunks(frame_len).enumerate() {
        let energy: f32 = chunk.iter().map(|s| s * s).sum::<f32>() / (chunk.len() as f32);
        let rms = energy.sqrt();
        if rms >= SPEECH_RMS_THRESHOLD {
            active_frames += 1;
            if first_active.is_none() {
                first_active = Some(idx);
            }
            last_active = Some(idx);
        }
    }

    // Require at least 2 active speech frames (~60ms) so single mic clicks return empty.
    if active_frames < 2 {
        return Ok(None);
    }

    let pad_frames = 4usize; // ~120ms padding around utterance boundaries
    let start_sample = first_active
        .unwrap_or(0)
        .saturating_sub(pad_frames)
        .saturating_mul(frame_len);
    let end_sample = (last_active.unwrap_or(0) + pad_frames + 1)
        .saturating_mul(frame_len)
        .min(decoded.samples.len());
    let trimmed = &decoded.samples[start_sample..end_sample];
    let trimmed_ms = (trimmed.len() as u64 * 1000) / u64::from(decoded.sample_rate);
    if trimmed_ms < MIN_SPEECH_DURATION_MS {
        return Ok(None);
    }
    // Apply the shared personal-agent-core voice conditioner (noise gate + smooth AGC + soft limiter)
    // across 20 ms frames so quiet remote/headset speech is lifted cleanly while low-level hum stays gated.
    let mut conditioned = trimmed.to_vec();
    let cond_frame = ((decoded.sample_rate as usize * 20) / 1000).max(1);
    let mut conditioner = personal_agent_core::voice::VoiceAudioConditioner::default();
    for frame in conditioned.chunks_mut(cond_frame) {
        conditioner.condition_frame(frame);
    }
    Ok(Some(encode_pcm16_wav(decoded.sample_rate, &conditioned)))
}

/// Remove Whisper silence hallucinations and repeated stock phrases from raw transcript output.
pub fn filter_no_speech_artifacts(raw: &str) -> String {
    filter_no_speech_artifacts_for_language(raw, None)
}

/// Language-aware variant of [`filter_no_speech_artifacts`]: preserves valid
/// transcripts in explicitly requested non-Latin/non-CJK languages (e.g. `ru`,
/// `ar`, `hi`, `el`) while filtering unexpected script-drift hallucinations.
pub fn filter_no_speech_artifacts_for_language(raw: &str, language: Option<&str>) -> String {
    let collapsed = raw
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let trimmed = collapsed.trim();
    if trimmed.is_empty() {
        return String::new();
    }

    let lower = trimmed.to_ascii_lowercase();
    let normalized_phrase = lower
        .trim_matches(|c: char| !c.is_alphanumeric() && !c.is_whitespace())
        .trim();
    for phrase in SILENCE_HALLUCINATIONS {
        let normalized_stock = phrase
            .trim_matches(|c: char| !c.is_alphanumeric() && !c.is_whitespace())
            .trim();
        if lower == *phrase
            || (!normalized_stock.is_empty() && normalized_phrase == normalized_stock)
        {
            return String::new();
        }
    }
    for prefix in SILENCE_HALLUCINATION_PREFIXES {
        if lower.starts_with(prefix) && lower.len() <= prefix.len() + 48 {
            return String::new();
        }
    }

    // Reject pure bracketed/parenthesized annotations such as `[BLANK_AUDIO]` or `(wind)`.
    if (trimmed.starts_with('[') && trimmed.ends_with(']'))
        || (trimmed.starts_with('(') && trimmed.ends_with(')'))
    {
        return String::new();
    }

    // Reject degenerate single-word or two-word repetitions (`"you you you"`, `"thank you thank you"`).
    let words: Vec<&str> = lower
        .split_whitespace()
        .map(|w| w.trim_matches(|c: char| !c.is_alphanumeric()))
        .filter(|w| !w.is_empty())
        .collect();
    if words.len() >= 3 {
        let first = words[0];
        if words.iter().all(|w| *w == first) {
            return String::new();
        }
    }

    // Shared personal-agent-core voice hygiene: reject pure foreign-script hallucinations
    // relative to the requested language and standalone breath fillers, then normalize
    // recurring DCC/developer ASR drift.
    if personal_agent_core::voice::classify_script(trimmed)
        .is_unexpected_script_for_language(language)
    {
        return String::new();
    }
    if personal_agent_core::voice::is_breath_filler(trimmed) {
        return String::new();
    }

    personal_agent_core::voice::normalize_asr_transcript(trimmed)
}

/// Execution result of a single inference backend invocation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RuntimeInvocationResult {
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
}

/// Abstraction over invoking the pinned speech runtime binary so AVX2 fallback and
/// warmup behavior can be verified deterministically in unit tests.
pub trait InferenceRunner: Send + Sync {
    fn invoke(
        &self,
        runtime_path: &Path,
        model_path: &Path,
        wav_path: &Path,
        language: Option<&str>,
    ) -> Result<RuntimeInvocationResult, String>;
}

/// Production runner invoking `whisper-cli` directly with bounded child tracking.
pub struct WhisperCliRunner {
    active_child_pid: Arc<AtomicU32>,
}

impl WhisperCliRunner {
    pub fn new(active_child_pid: Arc<AtomicU32>) -> Self {
        Self { active_child_pid }
    }
}

impl InferenceRunner for WhisperCliRunner {
    fn invoke(
        &self,
        runtime_path: &Path,
        model_path: &Path,
        wav_path: &Path,
        language: Option<&str>,
    ) -> Result<RuntimeInvocationResult, String> {
        let mut cmd = Command::new(runtime_path);
        cmd.arg("-m")
            .arg(model_path)
            .arg("-f")
            .arg(wav_path)
            .arg("--no-timestamps")
            .arg("--no-prints")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(lang) = language.map(str::trim).filter(|s| !s.is_empty()) {
            let short = lang.split('-').next().unwrap_or(lang);
            cmd.arg("-l").arg(short);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        let child = cmd.spawn().map_err(|e| {
            format!(
                "failed to spawn speech runtime {}: {e}",
                runtime_path.display()
            )
        })?;
        self.active_child_pid.store(child.id(), Ordering::SeqCst);
        let output = child.wait_with_output();
        self.active_child_pid.store(0, Ordering::SeqCst);
        let output = output.map_err(|e| format!("speech runtime wait failed: {e}"))?;
        Ok(RuntimeInvocationResult {
            exit_code: output.status.code(),
            stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
        })
    }
}

/// Configuration for running the loopback voice bridge server.
#[derive(Debug, Clone)]
pub struct BridgeServerConfig {
    pub primary_runtime: PathBuf,
    pub fallback_runtime: Option<PathBuf>,
    pub model_path: PathBuf,
    pub state_path: PathBuf,
    pub secret: String,
    pub variant: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeTranscribeResponse {
    pub text: String,
    pub variant: String,
    pub filtered_silence: bool,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeHealthResponse {
    pub ready: bool,
    pub state: String,
    pub variant: String,
    pub avx2_fallback_used: bool,
    pub last_error: Option<String>,
}

pub struct BridgeEngine {
    primary_runtime: PathBuf,
    fallback_runtime: Option<PathBuf>,
    model_path: PathBuf,
    state_path: PathBuf,
    runner: Arc<dyn InferenceRunner>,
    active_variant: Mutex<String>,
    use_fallback: AtomicBool,
    ready: AtomicBool,
    last_error: Mutex<Option<String>>,
    /// Serializes inference calls so a single local model instance is never overloaded.
    inference_lock: Mutex<()>,
}

impl BridgeEngine {
    pub fn new(config: &BridgeServerConfig, runner: Arc<dyn InferenceRunner>) -> Self {
        let persisted = VoiceBridgePersistedState::load(&config.state_path);
        let start_with_fallback = persisted.avx2_failed
            || persisted.preferred_variant.as_deref() == Some("no-avx2")
            || config.variant == "no-avx2";
        let initial_variant = if start_with_fallback && config.fallback_runtime.is_some() {
            "no-avx2".to_owned()
        } else {
            config.variant.clone()
        };
        Self {
            primary_runtime: config.primary_runtime.clone(),
            fallback_runtime: config.fallback_runtime.clone(),
            model_path: config.model_path.clone(),
            state_path: config.state_path.clone(),
            runner,
            active_variant: Mutex::new(initial_variant),
            use_fallback: AtomicBool::new(start_with_fallback && config.fallback_runtime.is_some()),
            ready: AtomicBool::new(false),
            last_error: Mutex::new(None),
            inference_lock: Mutex::new(()),
        }
    }

    pub fn is_ready(&self) -> bool {
        self.ready.load(Ordering::Acquire)
    }

    pub fn health(&self) -> BridgeHealthResponse {
        let ready = self.is_ready();
        let variant = self
            .active_variant
            .lock()
            .map(|v| v.clone())
            .unwrap_or_else(|_| "unknown".to_owned());
        let last_error = self.last_error.lock().ok().and_then(|e| e.clone());
        let state = if ready {
            "ready".to_owned()
        } else if last_error.is_some() {
            "error".to_owned()
        } else {
            "warming_up".to_owned()
        };
        BridgeHealthResponse {
            ready,
            state,
            variant,
            avx2_fallback_used: self.use_fallback.load(Ordering::Acquire),
            last_error,
        }
    }

    fn current_runtime_path(&self) -> &Path {
        if self.use_fallback.load(Ordering::Acquire) {
            self.fallback_runtime
                .as_deref()
                .unwrap_or(self.primary_runtime.as_path())
        } else {
            self.primary_runtime.as_path()
        }
    }

    /// Run inference against a WAV file, automatically retrying with the non-AVX2 binary
    /// and persisting the fallback choice if the AVX2 runtime exits with `0xc000001d`.
    pub fn run_inference_with_avx2_fallback(
        &self,
        wav_path: &Path,
        language: Option<&str>,
    ) -> Result<String, String> {
        let _guard = self
            .inference_lock
            .lock()
            .map_err(|_| "inference lock poisoned".to_owned())?;

        let runtime = self.current_runtime_path().to_path_buf();
        let first = self
            .runner
            .invoke(&runtime, &self.model_path, wav_path, language)?;
        if first.exit_code == Some(0) {
            return Ok(first.stdout);
        }

        if is_illegal_instruction_exit(first.exit_code)
            && !self.use_fallback.load(Ordering::Acquire)
        {
            if let Some(ref fallback) = self.fallback_runtime {
                self.use_fallback.store(true, Ordering::Release);
                if let Ok(mut v) = self.active_variant.lock() {
                    *v = "no-avx2".to_owned();
                }
                let mut persisted = VoiceBridgePersistedState::load(&self.state_path);
                persisted.avx2_failed = true;
                persisted.preferred_variant = Some("no-avx2".to_owned());
                let _ = persisted.save(&self.state_path);

                let retry = self
                    .runner
                    .invoke(fallback, &self.model_path, wav_path, language)?;
                if retry.exit_code == Some(0) {
                    return Ok(retry.stdout);
                }
                return Err(format!(
                    "non-AVX2 fallback runtime failed (exit {:?}): {}",
                    retry.exit_code,
                    retry.stderr.trim()
                ));
            }
        }

        Err(format!(
            "speech runtime exited with {:?}: {}",
            first.exit_code,
            first.stderr.trim()
        ))
    }

    /// Run one short silence inference to warm up the runtime before accepting user utterances.
    pub fn warmup(&self) -> Result<(), String> {
        let dir = tempfile::tempdir().map_err(|e| format!("warmup temp dir failed: {e}"))?;
        let wav_path = dir.path().join("warmup-silence.wav");
        std::fs::write(&wav_path, build_silence_warmup_wav(320))
            .map_err(|e| format!("failed to write warmup wav: {e}"))?;
        match self.run_inference_with_avx2_fallback(&wav_path, Some("en")) {
            Ok(_) => {
                if let Ok(mut err) = self.last_error.lock() {
                    *err = None;
                }
                self.ready.store(true, Ordering::Release);
                Ok(())
            }
            Err(e) => {
                if let Ok(mut err) = self.last_error.lock() {
                    *err = Some(e.clone());
                }
                self.ready.store(false, Ordering::Release);
                Err(e)
            }
        }
    }

    /// Segment speech via VAD, run local inference, and strip no-speech hallucinations.
    pub fn transcribe_wav(
        &self,
        wav_bytes: &[u8],
        language: Option<&str>,
    ) -> Result<BridgeTranscribeResponse, String> {
        let started = Instant::now();
        if !self.is_ready() {
            return Err("local voice bridge is not ready yet".to_owned());
        }
        let variant = self
            .active_variant
            .lock()
            .map(|v| v.clone())
            .unwrap_or_else(|_| "unknown".to_owned());

        let Some(speech_wav) = segment_speech_wav(wav_bytes)? else {
            return Ok(BridgeTranscribeResponse {
                text: String::new(),
                variant,
                filtered_silence: true,
                elapsed_ms: started.elapsed().as_millis() as u64,
            });
        };

        let dir = tempfile::tempdir().map_err(|e| format!("transcribe temp dir failed: {e}"))?;
        let wav_path = dir.path().join("utterance.wav");
        std::fs::write(&wav_path, speech_wav)
            .map_err(|e| format!("failed to write utterance wav: {e}"))?;

        let raw = self.run_inference_with_avx2_fallback(&wav_path, language)?;
        let cleaned = filter_no_speech_artifacts_for_language(&raw, language);
        let variant_after = self
            .active_variant
            .lock()
            .map(|v| v.clone())
            .unwrap_or(variant);

        Ok(BridgeTranscribeResponse {
            filtered_silence: cleaned.is_empty(),
            text: cleaned,
            variant: variant_after,
            elapsed_ms: started.elapsed().as_millis() as u64,
        })
    }
}

#[derive(Clone)]
struct BridgeHttpState {
    engine: Arc<BridgeEngine>,
}

fn reject_untrusted_origin(headers: &HeaderMap) -> Option<Response> {
    let origin = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok());
    if is_trusted_origin(origin) {
        None
    } else {
        Some(
            (
                StatusCode::FORBIDDEN,
                Json(json!({ "error": "untrusted_origin" })),
            )
                .into_response(),
        )
    }
}

async fn handle_health(State(state): State<BridgeHttpState>, headers: HeaderMap) -> Response {
    if let Some(resp) = reject_untrusted_origin(&headers) {
        return resp;
    }
    let health = state.engine.health();
    let status = if health.ready {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    };
    (status, Json(health)).into_response()
}

async fn handle_transcribe(
    State(state): State<BridgeHttpState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Some(resp) = reject_untrusted_origin(&headers) {
        return resp;
    }
    if body.is_empty() || body.len() > MAX_AUDIO_BYTES {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "invalid_audio_size" })),
        )
            .into_response();
    }
    let language = headers
        .get("x-voice-language")
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let engine = Arc::clone(&state.engine);
    let wav = body.to_vec();
    match tokio::task::spawn_blocking(move || engine.transcribe_wav(&wav, language.as_deref()))
        .await
    {
        Ok(Ok(result)) => (StatusCode::OK, Json(result)).into_response(),
        Ok(Err(err)) => (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "error": err })),
        )
            .into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": format!("transcription worker failed: {err}") })),
        )
            .into_response(),
    }
}

/// Build the Axum router serving strictly under `/<secret>/health` and `/<secret>/transcribe`.
pub fn build_bridge_router(secret: String, engine: Arc<BridgeEngine>) -> Router {
    let health_route = format!("/{secret}/health");
    let transcribe_route = format!("/{secret}/transcribe");
    let state = BridgeHttpState { engine };
    Router::new()
        .route(&health_route, get(handle_health))
        .route(
            &transcribe_route,
            post(handle_transcribe).layer(DefaultBodyLimit::max(MAX_AUDIO_BYTES)),
        )
        .with_state(state)
}

/// Spawn a background thread that watches stdin for EOF (parent exit/crash),
/// terminates any active inference child tree, and signals graceful shutdown.
pub fn spawn_parent_stdin_watcher(
    active_child_pid: Arc<AtomicU32>,
    shutdown_tx: tokio::sync::oneshot::Sender<()>,
) {
    std::thread::spawn(move || {
        let mut stdin = std::io::stdin();
        let mut buf = [0u8; 64];
        loop {
            match stdin.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(_) => continue,
            }
        }
        let pid = active_child_pid.load(Ordering::SeqCst);
        if pid != 0 {
            let _ = sidecarkit::terminate_process_tree(pid);
        }
        let _ = shutdown_tx.send(());
    });
}

/// Run the standalone loopback voice bridge process (used by `dcc-voice-bridge` binary).
pub async fn run_standalone_bridge(config: BridgeServerConfig) -> Result<(), String> {
    let active_child_pid = Arc::new(AtomicU32::new(0));
    let runner: Arc<dyn InferenceRunner> =
        Arc::new(WhisperCliRunner::new(Arc::clone(&active_child_pid)));
    let engine = Arc::new(BridgeEngine::new(&config, runner));

    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("failed to bind loopback bridge port: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("failed to inspect local addr: {e}"))?
        .port();

    // Emit single JSON bootstrap line so parent supervisor learns port & secret path.
    println!(
        "{}",
        json!({
            "port": port,
            "secret": config.secret,
            "pid": std::process::id(),
        })
    );

    let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel();
    spawn_parent_stdin_watcher(Arc::clone(&active_child_pid), shutdown_tx);

    // Warm up the model asynchronously so /health reports 503 until warmup finishes.
    let warmup_engine = Arc::clone(&engine);
    tokio::task::spawn_blocking(move || {
        let _ = warmup_engine.warmup();
    });

    let router = build_bridge_router(config.secret.clone(), engine);
    axum::serve(listener, router)
        .with_graceful_shutdown(async move {
            let _ = shutdown_rx.await;
        })
        .await
        .map_err(|e| format!("voice bridge HTTP server failed: {e}"))?;

    let pid = active_child_pid.load(Ordering::SeqCst);
    if pid != 0 {
        let _ = sidecarkit::terminate_process_tree(pid);
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Desktop-side managed bridge supervisor (parent holds piped stdin)
// ---------------------------------------------------------------------------

// Compare the original launch inputs even when /health reports a CPU fallback.
// The supervisor never opens the model or serializes this key.
#[derive(PartialEq, Eq)]
struct LaunchConfig {
    primary_runtime: PathBuf,
    fallback_runtime: Option<PathBuf>,
    model_path: PathBuf,
    state_path: PathBuf,
    variant: String,
}

impl LaunchConfig {
    fn accepts_variant(&self, variant: &str, fallback: bool) -> bool {
        if fallback {
            self.fallback_runtime.is_some() && variant == "no-avx2"
        } else {
            variant == self.variant
        }
    }

    fn accepts_health(&self, health: &BridgeHealthResponse) -> bool {
        health.ready
            && health.state == "ready"
            && health.last_error.is_none()
            && self.accepts_variant(&health.variant, health.avx2_fallback_used)
    }
}

const SUPERSEDED: &str = "voice bridge selection changed";
const NOT_RUNNING: &str = "local voice bridge is not running";
const WARMUP_FAILED: &str = "voice bridge warmup failed";
const PROBE_INTERVAL: Duration = Duration::from_millis(50);
const START_TIMEOUT: Duration = Duration::from_secs(60);

type BridgeResult<T> = Result<T, &'static str>;

trait BridgeChild: Send {
    fn is_alive(&mut self) -> bool;
}

// Own the process from spawn, including malformed bootstrap, timeout and cancellation.
// The piped stdin stays in Child until this guard is released.
struct OwnedChild(Child);

impl BridgeChild for OwnedChild {
    fn is_alive(&mut self) -> bool {
        matches!(self.0.try_wait(), Ok(None))
    }
}

impl Drop for OwnedChild {
    fn drop(&mut self) {
        drop(self.0.stdin.take());
        if self.is_alive() {
            let _ = sidecarkit::terminate_process_tree(self.0.id());
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
}

struct RunningBridge {
    child: Box<dyn BridgeChild>,
    endpoint: String,
}

trait BridgeIo: Send + Sync {
    fn launch(
        &self,
        config: &LaunchConfig,
        current: &dyn Fn() -> bool,
    ) -> BridgeResult<RunningBridge>;

    fn health(&self, endpoint: &str) -> BridgeResult<Option<BridgeHealthResponse>>;

    fn transcribe(
        &self,
        endpoint: &str,
        wav: Vec<u8>,
        language: Option<&str>,
        current: &dyn Fn() -> bool,
    ) -> BridgeResult<BridgeTranscribeResponse>;
}

#[derive(Deserialize)]
struct Bootstrap {
    port: u16,
    pid: u32,
    secret: String,
}

fn bootstrap_endpoint(reader: impl Read, expected_pid: u32) -> BridgeResult<String> {
    let mut line = String::new();
    BufReader::new(reader.take(4097))
        .read_line(&mut line)
        .map_err(|_| "failed to read voice bridge bootstrap")?;
    if line.len() > 4096 || !line.ends_with('\n') {
        return Err("invalid voice bridge bootstrap");
    }
    let boot: Bootstrap =
        serde_json::from_str(&line).map_err(|_| "invalid voice bridge bootstrap")?;
    if boot.pid != expected_pid
        || boot.port == 0
        || boot.secret.len() != 64
        || !boot.secret.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err("invalid voice bridge bootstrap");
    }
    Ok(format!("http://127.0.0.1:{}/{}", boot.port, boot.secret))
}

struct LocalBridgeIo;

impl LocalBridgeIo {
    fn client(timeout: Duration) -> BridgeResult<reqwest::blocking::Client> {
        reqwest::blocking::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .timeout(timeout)
            .build()
            .map_err(|_| "failed to build voice bridge client")
    }

    fn locate_bridge_executable() -> Option<PathBuf> {
        if let Ok(explicit) = std::env::var("DCC_VOICE_BRIDGE_BIN") {
            let p = PathBuf::from(explicit);
            if p.is_file() {
                return Some(p);
            }
        }
        let exe_name = if cfg!(windows) {
            "dcc-voice-bridge.exe"
        } else {
            "dcc-voice-bridge"
        };
        if let Ok(current) = std::env::current_exe() {
            if let Some(dir) = current.parent() {
                let sibling = dir.join(exe_name);
                if sibling.is_file() {
                    return Some(sibling);
                }
            }
        }
        None
    }
}

impl BridgeIo for LocalBridgeIo {
    fn launch(
        &self,
        config: &LaunchConfig,
        current: &dyn Fn() -> bool,
    ) -> BridgeResult<RunningBridge> {
        let bridge_bin = Self::locate_bridge_executable()
            .ok_or("dcc-voice-bridge sidecar binary not found alongside desktop executable")?;
        let mut cmd = Command::new(bridge_bin);
        cmd.arg("--runtime")
            .arg(&config.primary_runtime)
            .arg("--model")
            .arg(&config.model_path)
            .arg("--state-file")
            .arg(&config.state_path)
            .arg("--variant")
            .arg(&config.variant)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        if let Some(fb) = &config.fallback_runtime {
            cmd.arg("--fallback-runtime").arg(fb);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }

        if !current() {
            return Err(SUPERSEDED);
        }
        let mut child = OwnedChild(
            cmd.spawn()
                .map_err(|_| "failed to launch dcc-voice-bridge")?,
        );
        let pid = child.0.id();
        let stdout = child
            .0
            .stdout
            .take()
            .ok_or("voice bridge stdout pipe unavailable")?;
        // A hung bootstrap must not pin the supervisor or prevent stop() from revoking it.
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        std::thread::Builder::new()
            .name("voice-bridge-bootstrap".into())
            .spawn(move || {
                let _ = tx.send(bootstrap_endpoint(stdout, pid));
            })
            .map_err(|_| "failed to monitor voice bridge bootstrap")?;
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            if !current() {
                return Err(SUPERSEDED);
            }
            match rx.recv_timeout(PROBE_INTERVAL) {
                Ok(result) => {
                    return Ok(RunningBridge {
                        endpoint: result?,
                        child: Box::new(child),
                    })
                }
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) if Instant::now() < deadline => {}
                _ => return Err("voice bridge bootstrap unavailable"),
            }
        }
    }

    fn health(&self, endpoint: &str) -> BridgeResult<Option<BridgeHealthResponse>> {
        let client = Self::client(Duration::from_secs(2))?;
        let response = match client.get(format!("{endpoint}/health")).send() {
            Ok(response) => response,
            Err(e) if e.is_connect() || e.is_timeout() => return Ok(None),
            Err(_) => return Err("voice bridge health check failed"),
        };
        let status = response.status().as_u16();
        let health = response
            .json::<BridgeHealthResponse>()
            .map_err(|_| "invalid voice bridge health response")?;
        checked_health(status, health)
    }

    fn transcribe(
        &self,
        endpoint: &str,
        wav: Vec<u8>,
        language: Option<&str>,
        current: &dyn Fn() -> bool,
    ) -> BridgeResult<BridgeTranscribeResponse> {
        let client = Self::client(Duration::from_secs(45))?;
        let mut req = client
            .post(format!("{endpoint}/transcribe"))
            .header("Content-Type", "audio/wav")
            .body(wav);
        if let Some(lang) = language.map(str::trim).filter(|s| !s.is_empty()) {
            req = req.header("x-voice-language", lang);
        }
        // Building the client and request can overlap a switch or revocation.
        if !current() {
            return Err(SUPERSEDED);
        }
        // Never include a secret URL, the backend's stderr or transcript in an error.
        let response = req
            .send()
            .map_err(|_| "local voice bridge request failed")?;
        if !response.status().is_success() {
            return Err("local voice bridge rejected transcription");
        }
        response
            .json()
            .map_err(|_| "invalid voice bridge transcription response")
    }
}

fn checked_health(
    status: u16,
    health: BridgeHealthResponse,
) -> BridgeResult<Option<BridgeHealthResponse>> {
    match (
        status,
        health.ready,
        health.state.as_str(),
        health.last_error.is_none(),
    ) {
        (200, true, "ready", true) => Ok(Some(health)),
        (503, false, "warming_up", true) => Ok(None),
        _ => Err(WARMUP_FAILED),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalVoiceBridgeStatus {
    pub running: bool,
    pub ready: bool,
    pub state: String,
    pub endpoint: Option<String>,
    pub variant: Option<String>,
    pub avx2_fallback_used: bool,
    pub last_error: Option<String>,
}

// Arc identity is the lifetime of one selection. A -> B -> A must not make
// the first A's outstanding probes or transcripts current again.
type Selection = Arc<LaunchConfig>;

#[derive(Default)]
struct SupervisorState {
    selected: Option<Selection>,
    running: Option<(Selection, RunningBridge)>,
    error: Option<&'static str>,
}

impl SupervisorState {
    fn owns(&self, selection: &Selection) -> bool {
        self.selected
            .as_ref()
            .is_some_and(|s| Arc::ptr_eq(s, selection))
    }

    fn is_active(&mut self, selection: &Selection) -> bool {
        if !self.owns(selection) {
            return false;
        }
        let Some((owner, bridge)) = &mut self.running else {
            return false;
        };
        if !Arc::ptr_eq(owner, selection) {
            return false;
        }
        if !bridge.child.is_alive() {
            self.running = None;
            self.selected = None;
            self.error = Some("local voice bridge exited");
            return false;
        }
        true
    }

    fn active(&mut self) -> Option<(Selection, String)> {
        let selection = self.selected.clone()?;
        if !self.is_active(&selection) {
            return None;
        }
        Some((selection, self.running.as_ref()?.1.endpoint.clone()))
    }

    fn unavailable(&self) -> LocalVoiceBridgeStatus {
        let starting = self.selected.is_some() && self.error.is_none();
        LocalVoiceBridgeStatus {
            running: starting,
            ready: false,
            state: if self.error.is_some() {
                "error"
            } else if starting {
                "starting"
            } else {
                "idle"
            }
            .into(),
            endpoint: None,
            variant: None,
            avx2_fallback_used: false,
            last_error: self.error.map(str::to_owned),
        }
    }
}

pub struct VoiceBridgeSupervisor {
    state: Mutex<SupervisorState>,
    // Only process replacement is serialized. Neither health nor inference holds
    // the state lock during I/O, so stop and newer selections can revoke a launch.
    startup: Mutex<()>,
    io: Box<dyn BridgeIo>,
}

impl Default for VoiceBridgeSupervisor {
    fn default() -> Self {
        Self::with_io(Box::new(LocalBridgeIo))
    }
}

impl VoiceBridgeSupervisor {
    fn with_io(io: Box<dyn BridgeIo>) -> Self {
        Self {
            state: Mutex::default(),
            startup: Mutex::default(),
            io,
        }
    }

    fn state(&self) -> std::sync::MutexGuard<'_, SupervisorState> {
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub fn shared() -> Arc<Self> {
        static SHARED: OnceLock<Arc<VoiceBridgeSupervisor>> = OnceLock::new();
        SHARED.get_or_init(Default::default).clone()
    }

    /// Return only a warmed bridge for the exact requested configuration.
    /// This is a blocking operation. A different selection or stop supersedes
    /// all earlier launches and invalidates their outstanding responses.
    pub fn ensure_started(
        &self,
        primary_runtime: &Path,
        fallback_runtime: Option<&Path>,
        model_path: &Path,
        state_path: &Path,
        variant: &str,
    ) -> Result<String, String> {
        let requested = LaunchConfig {
            primary_runtime: primary_runtime.to_owned(),
            fallback_runtime: fallback_runtime.map(Path::to_owned),
            model_path: model_path.to_owned(),
            state_path: state_path.to_owned(),
            variant: variant.to_owned(),
        };
        let selection = {
            let mut state = self.state();
            if let Some((active, endpoint)) = state.active() {
                if *active == requested {
                    return Ok(endpoint);
                }
            }
            match &state.selected {
                Some(key) if state.error.is_none() && **key == requested => key.clone(),
                _ => {
                    let next = Arc::new(requested);
                    state.selected = Some(next.clone());
                    state.error = None;
                    next
                }
            }
        };
        self.start_selected(selection).map_err(str::to_owned)
    }

    fn start_selected(&self, selection: Selection) -> BridgeResult<String> {
        let _startup = self
            .startup
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let retired = {
            let mut state = self.state();
            if !state.owns(&selection) {
                return Err(SUPERSEDED);
            }
            // A concurrent caller for this selection may have finished while we waited.
            if let Some((_, endpoint)) = state.active() {
                return Ok(endpoint);
            }
            if let Some(reason) = state.error {
                return Err(reason);
            }
            state.running.take()
        };
        drop(retired);

        let result = self.launch_ready(&selection, START_TIMEOUT);
        let mut state = self.state();
        if !state.owns(&selection) {
            return Err(SUPERSEDED);
        }
        match result {
            Ok(bridge) => {
                let endpoint = bridge.endpoint.clone();
                state.running = Some((selection, bridge));
                Ok(endpoint)
            }
            Err(reason) => {
                state.error = Some(reason);
                Err(reason)
            }
        }
    }

    fn launch_ready(
        &self,
        selection: &Selection,
        timeout: Duration,
    ) -> BridgeResult<RunningBridge> {
        let current = || self.state().owns(selection);
        let mut bridge = self.io.launch(selection, &current)?;
        let deadline = Instant::now() + timeout;
        while current() {
            if !bridge.child.is_alive() {
                return Err("voice bridge exited before readiness");
            }
            let probe = self.io.health(&bridge.endpoint)?;
            if Instant::now() >= deadline {
                return Err("voice bridge warmup timed out");
            }
            if let Some(health) = probe {
                if !selection.accepts_health(&health) || !bridge.child.is_alive() {
                    return Err(WARMUP_FAILED);
                }
                return Ok(bridge);
            }
            std::thread::sleep(
                PROBE_INTERVAL.min(deadline.saturating_duration_since(Instant::now())),
            );
        }
        Err(SUPERSEDED)
    }

    pub fn stop(&self) {
        let retired = std::mem::take(&mut *self.state());
        drop(retired);
    }

    pub fn status(&self) -> LocalVoiceBridgeStatus {
        let (selection, endpoint) = {
            let mut state = self.state();
            match state.active() {
                Some(active) => active,
                None => return state.unavailable(),
            }
        };
        let probe = self.io.health(&endpoint);
        let mut state = self.state();
        if !state.is_active(&selection) {
            return state.unavailable();
        }
        match probe {
            Ok(Some(health)) if selection.accepts_health(&health) => LocalVoiceBridgeStatus {
                running: true,
                ready: true,
                state: health.state,
                endpoint: Some(endpoint),
                variant: Some(health.variant),
                avx2_fallback_used: health.avx2_fallback_used,
                last_error: None,
            },
            _ => {
                state.error = Some(WARMUP_FAILED);
                let retired = state.running.take();
                let status = state.unavailable();
                drop(state);
                drop(retired);
                status
            }
        }
    }

    pub fn transcribe_wav(
        &self,
        wav_bytes: Vec<u8>,
        language: Option<&str>,
    ) -> Result<BridgeTranscribeResponse, String> {
        let (selection, endpoint) = self.state().active().ok_or(NOT_RUNNING)?;
        let current = || self.state().is_active(&selection);
        let result = self.io.transcribe(&endpoint, wav_bytes, language, &current);
        let mut state = self.state();
        if !state.is_active(&selection) {
            return Err(SUPERSEDED.into());
        }
        let reply = result?;
        if reply.variant != selection.variant && !selection.accepts_variant(&reply.variant, true) {
            return Err("unexpected voice bridge variant".into());
        }
        Ok(reply)
    }
}

#[cfg(test)]
mod supervisor_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    struct FakeRunner {
        calls: Mutex<Vec<PathBuf>>,
        responses: Mutex<Vec<RuntimeInvocationResult>>,
    }

    impl FakeRunner {
        fn new(responses: Vec<RuntimeInvocationResult>) -> Self {
            Self {
                calls: Mutex::new(Vec::new()),
                responses: Mutex::new(responses),
            }
        }
    }

    impl InferenceRunner for FakeRunner {
        fn invoke(
            &self,
            runtime_path: &Path,
            _model_path: &Path,
            _wav_path: &Path,
            _language: Option<&str>,
        ) -> Result<RuntimeInvocationResult, String> {
            self.calls.lock().unwrap().push(runtime_path.to_path_buf());
            let mut queue = self.responses.lock().unwrap();
            if queue.is_empty() {
                return Ok(RuntimeInvocationResult {
                    exit_code: Some(0),
                    stdout: String::new(),
                    stderr: String::new(),
                });
            }
            Ok(queue.remove(0))
        }
    }

    fn build_tone_wav(duration_ms: u32, amplitude: f32) -> Vec<u8> {
        let rate = 16_000u32;
        let count = (rate * duration_ms / 1000) as usize;
        let samples: Vec<f32> = (0..count)
            .map(|i| {
                let t = i as f32 / rate as f32;
                (2.0 * std::f32::consts::PI * 440.0 * t).sin() * amplitude
            })
            .collect();
        encode_pcm16_wav(rate, &samples)
    }

    #[test]
    fn silence_and_short_audio_return_empty_without_invoking_runtime() {
        let dir = tempfile::tempdir().unwrap();
        let runner = Arc::new(FakeRunner::new(vec![
            // Warmup call
            RuntimeInvocationResult {
                exit_code: Some(0),
                stdout: "Thank you for watching.".into(),
                stderr: String::new(),
            },
            // Should NOT be called for silence or very short clips
            RuntimeInvocationResult {
                exit_code: Some(0),
                stdout: "HALLUCINATION".into(),
                stderr: String::new(),
            },
        ]));
        let cfg = BridgeServerConfig {
            primary_runtime: dir.path().join("whisper-avx2.exe"),
            fallback_runtime: Some(dir.path().join("whisper-noavx2.exe")),
            model_path: dir.path().join("ggml-base.bin"),
            state_path: dir.path().join("state.json"),
            secret: generate_secret_path(),
            variant: "avx2".into(),
        };
        let engine = BridgeEngine::new(&cfg, runner.clone());
        assert!(!engine.is_ready(), "must not be ready before warmup");
        engine.warmup().unwrap();
        assert!(engine.is_ready(), "must be ready after warmup");

        // 1. Pure silence (800ms) -> filtered without invoking inference runtime.
        let silence = build_silence_warmup_wav(800);
        let res_silence = engine.transcribe_wav(&silence, Some("en-US")).unwrap();
        assert_eq!(res_silence.text, "");
        assert!(res_silence.filtered_silence);

        // 2. Very short clip (120ms) -> filtered without invoking inference runtime.
        let short_clip = build_tone_wav(120, 0.4);
        let res_short = engine.transcribe_wav(&short_clip, Some("en-US")).unwrap();
        assert_eq!(res_short.text, "");
        assert!(res_short.filtered_silence);

        // Only the 1 warmup invocation occurred.
        assert_eq!(runner.calls.lock().unwrap().len(), 1);
    }

    #[test]
    fn hallucination_filter_strips_stock_no_speech_phrases() {
        for hallucination in [
            "[BLANK_AUDIO]",
            "(silence)",
            "Thank you for watching.",
            "Thanks for watching.",
            "字幕由社区提供",
            "谢谢观看。",
            "you you you you",
        ] {
            assert_eq!(
                filter_no_speech_artifacts(hallucination),
                "",
                "expected empty string for hallucination {hallucination:?}"
            );
        }
        assert_eq!(
            filter_no_speech_artifacts("your Blender rig"),
            "your Blender rig"
        );
        assert_eq!(
            filter_no_speech_artifacts("you can move it"),
            "you can move it"
        );
        assert_eq!(
            filter_no_speech_artifacts("  Check Maya poleVectorConstraint on hero rig  "),
            "Check Maya poleVectorConstraint on hero rig"
        );
        // Shared personal-agent-core voice kernel: language-aware foreign-script drift,
        // breath fillers, and DCC terms.
        assert_eq!(filter_no_speech_artifacts("मैं ब्रन्दर"), "");
        assert_eq!(
            filter_no_speech_artifacts_for_language("मैं ब्रन्दर", Some("zh-CN")),
            ""
        );
        assert_eq!(
            filter_no_speech_artifacts_for_language("Открой сцену", Some("ru-RU")),
            "Открой сцену"
        );
        assert_eq!(
            filter_no_speech_artifacts_for_language("Открой сцену", Some("en-US")),
            ""
        );
        assert_eq!(filter_no_speech_artifacts("嗯"), "");
        assert_eq!(
            filter_no_speech_artifacts("打开 bl ender 和 ggg mcp"),
            "打开 Blender 和 DCC-MCP"
        );
    }

    #[test]
    fn windows_illegal_instruction_triggers_non_avx2_fallback_and_persists_choice() {
        let dir = tempfile::tempdir().unwrap();
        let avx2_bin = dir.path().join("whisper-avx2.exe");
        let no_avx2_bin = dir.path().join("whisper-noavx2.exe");
        let state_file = dir.path().join("voice-bridge-state.json");

        let runner = Arc::new(FakeRunner::new(vec![
            // First attempt with AVX2 exits with Windows STATUS_ILLEGAL_INSTRUCTION (0xc000001d).
            RuntimeInvocationResult {
                exit_code: Some(WINDOWS_ILLEGAL_INSTRUCTION_EXIT),
                stdout: String::new(),
                stderr: "illegal instruction".into(),
            },
            // Automatic retry with non-AVX2 succeeds.
            RuntimeInvocationResult {
                exit_code: Some(0),
                stdout: String::new(),
                stderr: String::new(),
            },
            // Subsequent utterance directly uses non-AVX2.
            RuntimeInvocationResult {
                exit_code: Some(0),
                stdout: "Inspect Blender rig".into(),
                stderr: String::new(),
            },
        ]));

        let cfg = BridgeServerConfig {
            primary_runtime: avx2_bin.clone(),
            fallback_runtime: Some(no_avx2_bin.clone()),
            model_path: dir.path().join("ggml-base.bin"),
            state_path: state_file.clone(),
            secret: generate_secret_path(),
            variant: "avx2".into(),
        };
        let engine = BridgeEngine::new(&cfg, runner.clone());
        engine.warmup().unwrap();

        let speech = build_tone_wav(600, 0.35);
        let out = engine.transcribe_wav(&speech, Some("en-US")).unwrap();
        assert_eq!(out.text, "Inspect Blender rig");
        assert_eq!(out.variant, "no-avx2");

        let calls = runner.calls.lock().unwrap().clone();
        assert_eq!(
            calls,
            vec![avx2_bin, no_avx2_bin.clone(), no_avx2_bin.clone()]
        );

        let persisted = VoiceBridgePersistedState::load(&state_file);
        assert!(persisted.avx2_failed);
        assert_eq!(persisted.preferred_variant.as_deref(), Some("no-avx2"));

        // A new engine instance remembers the non-AVX2 preference on next launch.
        let runner2 = Arc::new(FakeRunner::new(vec![RuntimeInvocationResult {
            exit_code: Some(0),
            stdout: String::new(),
            stderr: String::new(),
        }]));
        let engine2 = BridgeEngine::new(&cfg, runner2.clone());
        engine2.warmup().unwrap();
        assert_eq!(runner2.calls.lock().unwrap().as_slice(), &[no_avx2_bin]);
    }

    #[test]
    fn loopback_endpoint_enforces_secret_path_origin_and_warmup_readiness() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let dir = tempfile::tempdir().unwrap();
            let runner = Arc::new(FakeRunner::new(vec![
                RuntimeInvocationResult {
                    exit_code: Some(0),
                    stdout: String::new(),
                    stderr: String::new(),
                },
                RuntimeInvocationResult {
                    exit_code: Some(0),
                    stdout: "Export USD Stage".into(),
                    stderr: String::new(),
                },
            ]));
            let secret = generate_secret_path();
            let cfg = BridgeServerConfig {
                primary_runtime: dir.path().join("whisper"),
                fallback_runtime: None,
                model_path: dir.path().join("model.bin"),
                state_path: dir.path().join("state.json"),
                secret: secret.clone(),
                variant: "default".into(),
            };
            let engine = Arc::new(BridgeEngine::new(&cfg, runner));
            let router = build_bridge_router(secret.clone(), Arc::clone(&engine));
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            assert!(addr.ip().is_loopback());

            let server = tokio::spawn(async move {
                let _ = axum::serve(listener, router).await;
            });

            let client = reqwest::Client::builder().no_proxy().build().unwrap();
            let base = format!("http://{addr}");

            // 1. Missing secret path -> 404.
            let no_secret = client.get(format!("{base}/health")).send().await.unwrap();
            assert_eq!(no_secret.status(), StatusCode::NOT_FOUND);

            // 2. Untrusted external Origin -> 403.
            let bad_origin = client
                .get(format!("{base}/{secret}/health"))
                .header("Origin", "https://evil.example.com")
                .send()
                .await
                .unwrap();
            assert_eq!(bad_origin.status(), StatusCode::FORBIDDEN);

            // 3. Before warmup, /health returns 503 with ready=false.
            let before = client
                .get(format!("{base}/{secret}/health"))
                .header("Origin", "http://tauri.localhost")
                .send()
                .await
                .unwrap();
            assert_eq!(before.status(), StatusCode::SERVICE_UNAVAILABLE);
            let before_json: BridgeHealthResponse = before.json().await.unwrap();
            assert!(!before_json.ready);

            // 4. After warmup, /health returns 200 ready=true and /transcribe works.
            engine.warmup().unwrap();
            let after = client
                .get(format!("{base}/{secret}/health"))
                .header("Origin", "http://tauri.localhost")
                .send()
                .await
                .unwrap();
            assert_eq!(after.status(), StatusCode::OK);
            let after_json: BridgeHealthResponse = after.json().await.unwrap();
            assert!(after_json.ready);

            let wav = build_tone_wav(600, 0.35);
            let bad_post = client
                .post(format!("{base}/{secret}/transcribe"))
                .header("Origin", "https://attacker.invalid")
                .body(wav.clone())
                .send()
                .await
                .unwrap();
            assert_eq!(bad_post.status(), StatusCode::FORBIDDEN);

            let ok_post = client
                .post(format!("{base}/{secret}/transcribe"))
                .header("Origin", "http://tauri.localhost")
                .body(wav)
                .send()
                .await
                .unwrap();
            assert_eq!(ok_post.status(), StatusCode::OK);
            let tr: BridgeTranscribeResponse = ok_post.json().await.unwrap();
            assert_eq!(tr.text, "Export USD Stage");

            server.abort();
        });
    }

    #[test]
    fn closing_parent_stdin_pipe_terminates_child_and_bridge() {
        // Spawn a real subprocess whose lifetime is bound to stdin EOF (same pattern used
        // by dcc-voice-bridge's parent watcher) and verify dropping the parent pipe exits it.
        #[cfg(windows)]
        let mut child = {
            use std::os::windows::process::CommandExt;
            Command::new("powershell.exe")
                .args([
                    "-NoLogo",
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    "[Console]::In.ReadToEnd() | Out-Null",
                ])
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .creation_flags(0x08000000)
                .spawn()
                .unwrap()
        };
        #[cfg(not(windows))]
        let mut child = Command::new("sh")
            .args(["-c", "cat >/dev/null"])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();

        let stdin_pipe = child.stdin.take().unwrap();
        assert!(
            matches!(child.try_wait(), Ok(None)),
            "child must be alive while pipe is open"
        );

        // Simulate parent exit by closing stdin pipe.
        drop(stdin_pipe);

        let deadline = Instant::now() + Duration::from_secs(5);
        let exited = loop {
            if matches!(child.try_wait(), Ok(Some(_))) {
                break true;
            }
            if Instant::now() >= deadline {
                let _ = child.kill();
                break false;
            }
            std::thread::sleep(Duration::from_millis(25));
        };
        assert!(
            exited,
            "child process must terminate when parent stdin pipe closes"
        );

        // Also verify `is_trusted_origin` allows expected local origins only.
        let checked = AtomicUsize::new(0);
        for (origin, expected) in [
            (None, true),
            (Some("http://tauri.localhost"), true),
            (Some("tauri://localhost"), true),
            (Some("http://127.0.0.1:4173"), true),
            (Some("https://evil.com"), false),
            (Some("http://127.0.0.1.evil.com"), false),
        ] {
            assert_eq!(is_trusted_origin(origin), expected);
            checked.fetch_add(1, Ordering::Relaxed);
        }
        assert_eq!(checked.load(Ordering::Relaxed), 6);
    }
}
