//! Declarative local voice runtime and model installer.
//!
//! The manifest (`config/voice-runtimes.json`) pins upstream runtime archives
//! and model files by SHA-256 per platform target. Downloads try each configured
//! source in order; a source is accepted only when the downloaded archive and
//! the extracted member both match their pinned checksums. Installation uses a
//! staged file plus an atomic swap so a failed or corrupt download never
//! replaces the previously working runtime.

use std::fs::{self, File};
use std::io::{Cursor, Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

use flate2::read::GzDecoder;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tar::Archive as TarArchive;
use zip::ZipArchive;

const VOICE_PINS: &str = include_str!("../../config/voice-runtimes.json");
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(120);
const USER_AGENT: &str = "dcc-mcp-desktop-voice-runtime/1.0";

/// A pinned downloadable artifact: ordered fallback sources plus the checksums
/// that every candidate must satisfy.
#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq, Eq)]
pub struct ArtifactSpec {
    #[serde(default)]
    pub asset: String,
    #[serde(default)]
    pub sha256: String,
    #[serde(default, rename = "archiveSha256")]
    pub archive_sha256: Option<String>,
    #[serde(default, rename = "archiveMember")]
    pub archive_member: Option<String>,
    #[serde(default)]
    pub sources: Vec<String>,
    #[serde(default)]
    pub size: Option<u64>,
}

/// A platform/guest-specific variant of the runtime.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct VariantSpec {
    pub id: String,
    #[serde(default)]
    pub installable: bool,
    #[serde(flatten)]
    pub artifact: ArtifactSpec,
}

/// Per-target entry describing the platform and its available variants.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct TargetSpec {
    pub os: String,
    pub arch: String,
    #[serde(default)]
    pub supported: bool,
    #[serde(default)]
    pub variants: Vec<VariantSpec>,
}

/// A locally installable speech model.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct ModelSpec {
    pub id: String,
    pub file: String,
    #[serde(flatten)]
    pub artifact: ArtifactSpec,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
pub struct VoiceRuntimeManifest {
    #[serde(default, rename = "schemaVersion")]
    pub schema_version: u32,
    #[serde(default)]
    pub runtime: serde_json::Value,
    #[serde(default)]
    pub targets: std::collections::BTreeMap<String, TargetSpec>,
    #[serde(default)]
    pub models: Vec<ModelSpec>,
}

impl VoiceRuntimeManifest {
    /// The pinned upstream runtime version, e.g. `b5907`.
    pub fn runtime_version(&self) -> &str {
        self.runtime
            .get("version")
            .and_then(|v| v.as_str())
            .unwrap_or("")
    }
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
struct RawManifest {
    #[serde(default, rename = "schemaVersion")]
    schema_version: u32,
    #[serde(default)]
    runtime: serde_json::Value,
    #[serde(default)]
    targets: std::collections::BTreeMap<String, TargetSpec>,
    #[serde(default)]
    models: Vec<ModelSpec>,
}

/// A downloaded artifact that passed all configured checksum gates.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifiedArtifact {
    pub bytes: Vec<u8>,
    pub source: String,
    pub sha256: String,
}

/// Error returned when every configured source is exhausted.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FetchError {
    NoSources,
    Exhausted(Vec<String>),
}

impl std::fmt::Display for FetchError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NoSources => write!(f, "no download sources configured"),
            Self::Exhausted(errors) => write!(f, "all sources failed: {}", errors.join("; ")),
        }
    }
}

impl std::error::Error for FetchError {}

fn normalize_hex(value: &str) -> String {
    value.trim().to_ascii_lowercase()
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:x}", hasher.finalize())
}

/// Validate an artifact in memory without any I/O.
///
/// When `archive_sha256` is set the raw bytes are checked against it and the
/// requested member (if any) is extracted from the archive. Otherwise the raw
/// bytes are checked against `sha256` directly. Every check must pass.
pub fn validate_artifact_bytes(bytes: &[u8], spec: &ArtifactSpec) -> Result<Vec<u8>, String> {
    if let Some(expected_archive) = spec
        .archive_sha256
        .as_ref()
        .filter(|s| !s.trim().is_empty())
    {
        let expected = normalize_hex(expected_archive);
        let actual = sha256_hex(bytes);
        if actual != expected {
            return Err(format!(
                "archive checksum mismatch: expected {}, got {}",
                expected, actual
            ));
        }
        if let Some(member) = spec
            .archive_member
            .as_ref()
            .filter(|s| !s.trim().is_empty())
        {
            let extracted = extract_member(bytes, member)?;
            return check_member_hash(extracted, &spec.sha256);
        }
        return Ok(bytes.to_vec());
    }

    check_member_hash(bytes.to_vec(), &spec.sha256)
}

/// Verify `bytes` against a pinned SHA-256. An empty pin is accepted so archive
/// entries that are fully covered by `archiveSha256` need no second hash.
fn check_member_hash(bytes: Vec<u8>, expected_pin: &str) -> Result<Vec<u8>, String> {
    let expected = normalize_hex(expected_pin);
    if expected.is_empty() {
        return Ok(bytes);
    }
    let actual = sha256_hex(&bytes);
    if actual != expected {
        return Err(format!(
            "checksum mismatch: expected {}, got {}",
            expected, actual
        ));
    }
    Ok(bytes)
}

fn extract_member(bytes: &[u8], member: &str) -> Result<Vec<u8>, String> {
    let is_tar_gz = bytes.starts_with(&[0x1f, 0x8b]);
    let is_zip = bytes.starts_with(b"PK\x03\x04") || bytes.starts_with(b"PK\x05\x06");
    if is_tar_gz {
        let mut archive = TarArchive::new(GzDecoder::new(bytes));
        for entry in archive
            .entries()
            .map_err(|e| format!("invalid tar.gz: {e}"))?
        {
            let mut entry = entry.map_err(|e| format!("invalid tar entry: {e}"))?;
            let path = entry
                .path()
                .map_err(|e| format!("invalid tar entry path: {e}"))?;
            if path.to_string_lossy() == member {
                let mut out = Vec::new();
                entry
                    .read_to_end(&mut out)
                    .map_err(|e| format!("failed to read tar member: {e}"))?;
                return Ok(out);
            }
        }
        return Err(format!("archive member not found: {member}"));
    }
    if is_zip {
        let mut archive =
            ZipArchive::new(Cursor::new(bytes)).map_err(|e| format!("invalid zip: {e}"))?;
        let mut entry = archive
            .by_name(member)
            .map_err(|e| format!("archive member not found: {member}: {e}"))?;
        let mut out = Vec::new();
        entry
            .read_to_end(&mut out)
            .map_err(|e| format!("failed to read zip member: {e}"))?;
        return Ok(out);
    }
    Err("unsupported archive format; expected tar.gz or zip".to_string())
}

/// Fetch and validate an artifact, trying each configured source in order.
///
/// `fetch` receives a source URL and returns the raw downloaded bytes. A source
/// is only accepted if `validate_artifact_bytes` passes; checksum failures are
/// treated like transport failures and the next source is tried. The final
/// member bytes must also match the pinned member `sha256`.
pub fn fetch_verified<F>(spec: &ArtifactSpec, mut fetch: F) -> Result<VerifiedArtifact, FetchError>
where
    F: FnMut(&str) -> Result<Vec<u8>, String>,
{
    if spec.sources.is_empty() {
        return Err(FetchError::NoSources);
    }
    let mut errors = Vec::new();
    for source in &spec.sources {
        let bytes = match fetch(source) {
            Ok(bytes) => bytes,
            Err(err) => {
                errors.push(format!("{source}: {err}"));
                continue;
            }
        };
        match validate_artifact_bytes(&bytes, spec) {
            Ok(member) => {
                return Ok(VerifiedArtifact {
                    sha256: sha256_hex(&member),
                    bytes: member,
                    source: source.clone(),
                });
            }
            Err(err) => errors.push(format!("{source}: {err}")),
        }
    }
    Err(FetchError::Exhausted(errors))
}

fn http_fetch(url: &str) -> Result<Vec<u8>, String> {
    let client = reqwest::blocking::Client::builder()
        .timeout(DOWNLOAD_TIMEOUT)
        .user_agent(USER_AGENT)
        .build()
        .map_err(|e| format!("failed to build HTTP client: {e}"))?;
    let response = client
        .get(url)
        .send()
        .map_err(|e| format!("request failed: {e}"))?;
    if !response.status().is_success() {
        return Err(format!("HTTP {}", response.status()));
    }
    response
        .bytes()
        .map(|b| b.to_vec())
        .map_err(|e| format!("failed to read response body: {e}"))
}

/// The manifest target key for the platform this binary was built for.
pub fn current_target_key() -> &'static str {
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    {
        "x86_64-pc-windows-msvc"
    }
    #[cfg(all(target_os = "windows", target_arch = "aarch64"))]
    {
        "aarch64-pc-windows-msvc"
    }
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        "aarch64-apple-darwin"
    }
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    {
        "x86_64-apple-darwin"
    }
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    {
        "x86_64-unknown-linux-gnu"
    }
    #[cfg(not(any(
        all(target_os = "windows", target_arch = "x86_64"),
        all(target_os = "windows", target_arch = "aarch64"),
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "macos", target_arch = "x86_64"),
        all(target_os = "linux", target_arch = "x86_64"),
    )))]
    {
        "unsupported"
    }
}

/// Load and parse the embedded voice runtime manifest.
pub fn load_manifest() -> Result<VoiceRuntimeManifest, String> {
    let raw: RawManifest = serde_json::from_str(VOICE_PINS)
        .map_err(|e| format!("invalid voice runtime manifest: {e}"))?;
    Ok(VoiceRuntimeManifest {
        schema_version: raw.schema_version,
        runtime: raw.runtime,
        targets: raw.targets,
        models: raw.models,
    })
}

fn select_variant<'a>(target: &'a TargetSpec, variant_id: Option<&str>) -> Option<&'a VariantSpec> {
    match variant_id {
        Some(id) => target.variants.iter().find(|v| v.id == id),
        None => target.variants.iter().find(|v| v.installable),
    }
}

/// Name of the installed file: the archive member base name when present,
/// otherwise the asset name.
fn installed_file_name(spec: &ArtifactSpec) -> String {
    let candidate = spec
        .archive_member
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(&spec.asset);
    Path::new(candidate)
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "voice-runtime".to_string())
}

fn versioned_target_dir(base: &Path, runtime_version: &str, target_key: &str) -> PathBuf {
    let safe_version: String = runtime_version
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let safe_target: String = target_key
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    base.join(format!("voice-{safe_version}-{safe_target}"))
}

/// Install a verified artifact into a versioned directory using a staged write.
///
/// The active file is replaced only after the staged bytes pass the checksum
/// gate, and the previous active file is moved to `<active>.old` first so a
/// failure at any point leaves the previous runtime intact. This mirrors the
/// staging/swap approach used by the sidecar updater.
pub fn install_verified(
    base_dir: &Path,
    target_key: &str,
    runtime_version: &str,
    file_name: &str,
    verified: &VerifiedArtifact,
) -> Result<PathBuf, String> {
    let dir = versioned_target_dir(base_dir, runtime_version, target_key);
    fs::create_dir_all(&dir).map_err(|e| format!("failed to create runtime dir: {e}"))?;
    let active = dir.join(file_name);
    let staged = dir.join(format!("{file_name}.staged"));
    let backup = dir.join(format!("{file_name}.old"));

    let mut file =
        File::create(&staged).map_err(|e| format!("failed to create staged file: {e}"))?;
    file.write_all(&verified.bytes)
        .and_then(|_| file.sync_all())
        .map_err(|e| format!("failed to write staged file: {e}"))?;
    drop(file);

    // Re-verify the bytes actually on disk before touching the active file.
    let staged_bytes = fs::read(&staged).map_err(|e| format!("failed to read staged file: {e}"))?;
    if sha256_hex(&staged_bytes) != verified.sha256 {
        let _ = fs::remove_file(&staged);
        return Err("staged file checksum mismatch; previous runtime untouched".to_string());
    }

    if active.exists() {
        let _ = fs::remove_file(&backup);
        fs::rename(&active, &backup)
            .map_err(|e| format!("failed to back up active runtime: {e}"))?;
    }
    if let Err(err) = fs::rename(&staged, &active) {
        if backup.exists() && !active.exists() {
            let _ = fs::rename(&backup, &active);
        }
        let _ = fs::remove_file(&staged);
        return Err(format!("failed to install staged runtime: {err}"));
    }
    Ok(active)
}

/// Download and install a runtime variant. Returns the installed path.
pub fn ensure_runtime(
    base_dir: &Path,
    target_key: &str,
    runtime_version: &str,
    variant_id: Option<&str>,
    install: bool,
) -> Result<PathBuf, String> {
    let manifest = load_manifest()?;
    let target = manifest
        .targets
        .get(target_key)
        .ok_or_else(|| format!("unsupported platform target: {target_key}"))?;
    if !target.supported {
        return Err(format!(
            "platform target is explicitly unsupported: {target_key}"
        ));
    }
    let variant = select_variant(target, variant_id)
        .ok_or_else(|| format!("no runtime variant for target: {target_key}"))?;
    if !variant.installable || !install {
        return Err(format!(
            "runtime variant '{}' is not runtime-installable on {}",
            variant.id, target_key
        ));
    }
    let file_name = installed_file_name(&variant.artifact);
    let verified = fetch_verified(&variant.artifact, http_fetch)
        .map_err(|e| format!("failed to fetch voice runtime: {e}"))?;
    install_verified(base_dir, target_key, runtime_version, &file_name, &verified)
}

/// Download and install a model file. Returns the installed path.
pub fn ensure_model(
    base_dir: &Path,
    runtime_version: &str,
    model_id: &str,
    install: bool,
) -> Result<PathBuf, String> {
    let manifest = load_manifest()?;
    let model = manifest
        .models
        .iter()
        .find(|m| m.id == model_id)
        .ok_or_else(|| format!("unknown voice model: {model_id}"))?;
    if !install {
        return Err("model installation is not enabled".to_string());
    }
    let verified = fetch_verified(&model.artifact, http_fetch)
        .map_err(|e| format!("failed to fetch voice model: {e}"))?;
    install_verified(base_dir, "models", runtime_version, &model.file, &verified)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use zip::write::{SimpleFileOptions, ZipWriter};

    fn zip_with_member(member: &str, bytes: &[u8]) -> Vec<u8> {
        let mut buf = Vec::new();
        {
            let mut writer = ZipWriter::new(Cursor::new(&mut buf));
            writer
                .start_file(member, SimpleFileOptions::default())
                .unwrap();
            writer.write_all(bytes).unwrap();
            writer.finish().unwrap();
        }
        buf
    }

    fn artifact_with_zip(member: &str, member_bytes: &[u8]) -> ArtifactSpec {
        let archive = zip_with_member(member, member_bytes);
        let archive_hash = sha256_hex(&archive);
        let mut spec = ArtifactSpec {
            asset: "runtime.zip".to_string(),
            sha256: sha256_hex(member_bytes),
            archive_sha256: Some(archive_hash),
            archive_member: Some(member.to_string()),
            sources: vec!["https://primary.example/runtime.zip".to_string()],
            size: None,
        };
        // Stash the archive bytes keyed by source via a test-local map below.
        let _ = &mut spec;
        spec
    }

    #[test]
    fn installed_file_name_prefers_archive_member() {
        let spec = ArtifactSpec {
            asset: "whisper-bin-x64.zip".to_string(),
            archive_member: Some("Release/main.exe".to_string()),
            ..Default::default()
        };
        assert_eq!(installed_file_name(&spec), "main.exe");
        let model = ArtifactSpec {
            asset: "model.bin".to_string(),
            ..Default::default()
        };
        assert_eq!(installed_file_name(&model), "model.bin");
    }

    #[test]
    fn sha256_hex_matches_known_value() {
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn manifest_loads_with_all_declared_targets_and_models() {
        let manifest = load_manifest().expect("manifest should parse");
        assert_eq!(manifest.schema_version, 1);
        assert!(manifest.targets.contains_key("x86_64-pc-windows-msvc"));
        assert!(manifest.targets.contains_key("aarch64-apple-darwin"));
        assert!(manifest.targets.contains_key("x86_64-apple-darwin"));
        assert!(manifest.targets.contains_key("x86_64-unknown-linux-gnu"));
        let win = &manifest.targets["x86_64-pc-windows-msvc"];
        assert!(win.variants.iter().any(|v| v.id == "avx2"));
        assert!(win.variants.iter().any(|v| v.id == "no-avx2"));
        assert!(manifest.models.iter().any(|m| m.id == "ggml-small-q5_1"));
    }

    #[test]
    fn every_declared_checksum_is_valid_hex() {
        let manifest = load_manifest().unwrap();
        let check = |value: &str| {
            assert!(value.len() == 64 && value.chars().all(|c| c.is_ascii_hexdigit()))
        };
        for target in manifest.targets.values() {
            for variant in &target.variants {
                check(&variant.artifact.sha256);
                if let Some(hash) = &variant.artifact.archive_sha256 {
                    check(hash);
                }
            }
        }
        for model in &manifest.models {
            check(&model.artifact.sha256);
            assert!(!model.artifact.sources.is_empty());
        }
    }

    #[test]
    fn direct_artifact_validation_rejects_checksum_mismatch() {
        let spec = ArtifactSpec {
            asset: "model.bin".to_string(),
            sha256: "0".repeat(64),
            archive_sha256: None,
            archive_member: None,
            sources: vec![],
            size: None,
        };
        assert!(validate_artifact_bytes(b"payload", &spec).is_err());
        let good = ArtifactSpec {
            sha256: sha256_hex(b"payload"),
            ..spec
        };
        assert_eq!(
            validate_artifact_bytes(b"payload", &good).unwrap(),
            b"payload"
        );
    }

    #[test]
    fn archive_validation_checks_archive_hash_then_member() {
        let member_bytes = b"verified runtime binary";
        let spec = artifact_with_zip("Release/main.exe", member_bytes);
        let archive = zip_with_member("Release/main.exe", member_bytes);
        assert_eq!(
            validate_artifact_bytes(&archive, &spec).unwrap(),
            member_bytes.to_vec()
        );
        let mut bad_archive = spec.clone();
        bad_archive.archive_sha256 = Some("f".repeat(64));
        assert!(validate_artifact_bytes(&archive, &bad_archive).is_err());
        let mut bad_member = spec.clone();
        bad_member.sha256 = "0".repeat(64);
        assert!(validate_artifact_bytes(&archive, &bad_member).is_err());
    }

    #[test]
    fn source_fallback_first_fails_second_succeeds() {
        let member_bytes = b"runtime-binary";
        let archive = zip_with_member("Release/main.exe", member_bytes);
        let spec = ArtifactSpec {
            sources: vec![
                "https://primary.example/runtime.zip".to_string(),
                "https://mirror.example/runtime.zip".to_string(),
            ],
            ..artifact_with_zip("Release/main.exe", member_bytes)
        };
        let calls = AtomicUsize::new(0);
        let verified = fetch_verified(&spec, |source| {
            calls.fetch_add(1, Ordering::SeqCst);
            if source.contains("primary") {
                return Err("HTTP 503".to_string());
            }
            Ok(archive.clone())
        })
        .expect("second source should succeed");
        assert_eq!(verified.bytes, member_bytes.to_vec());
        assert_eq!(verified.source, "https://mirror.example/runtime.zip");
        assert_eq!(calls.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn source_fallback_rejects_checksum_mismatch_from_every_source() {
        let member_bytes = b"runtime-binary";
        let archive = zip_with_member("Release/main.exe", member_bytes);
        let spec = ArtifactSpec {
            sources: vec![
                "https://primary.example/runtime.zip".to_string(),
                "https://mirror.example/runtime.zip".to_string(),
            ],
            sha256: "0".repeat(64),
            ..artifact_with_zip("Release/main.exe", member_bytes)
        };
        let calls = AtomicUsize::new(0);
        let result = fetch_verified(&spec, |_source| {
            calls.fetch_add(1, Ordering::SeqCst);
            Ok(archive.clone())
        });
        assert!(matches!(result, Err(FetchError::Exhausted(_))));
        assert_eq!(calls.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn no_sources_is_rejected() {
        let spec = ArtifactSpec {
            sources: vec![],
            sha256: sha256_hex(b"x"),
            ..Default::default()
        };
        assert_eq!(
            fetch_verified(&spec, |_| Ok(b"x".to_vec())),
            Err(FetchError::NoSources)
        );
    }

    #[test]
    fn install_keeps_previous_runtime_on_corrupt_staged_file() {
        let dir = std::env::temp_dir().join(format!("voice-runtime-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let active = dir
            .join("voice-b5907-x86_64-pc-windows-msvc")
            .join("whisper-cli");
        fs::create_dir_all(active.parent().unwrap()).unwrap();
        fs::write(&active, b"previous working runtime").unwrap();

        let good = VerifiedArtifact {
            bytes: b"new runtime".to_vec(),
            source: "https://mirror.example/runtime.zip".to_string(),
            sha256: sha256_hex(b"new runtime"),
        };
        let installed = install_verified(
            &dir,
            "x86_64-pc-windows-msvc",
            "b5907",
            "whisper-cli",
            &good,
        )
        .expect("install should succeed");
        assert_eq!(fs::read(&installed).unwrap(), b"new runtime");
        assert_eq!(
            fs::read(active.with_extension("old")).unwrap(),
            b"previous working runtime"
        );

        // A verified artifact whose recorded hash does not match the bytes it
        // carries must be rejected before the active file is touched.
        let bad = VerifiedArtifact {
            bytes: b"corrupt".to_vec(),
            source: "https://mirror.example/runtime.zip".to_string(),
            sha256: "0".repeat(64),
        };
        assert!(
            install_verified(&dir, "x86_64-pc-windows-msvc", "b5907", "whisper-cli", &bad).is_err()
        );
        assert_eq!(fs::read(&active).unwrap(), b"new runtime");
        fs::remove_dir_all(&dir).ok();
    }
}
