//! Declarative local voice runtime and model installer.
//!
//! The manifest (`config/voice-runtimes.json`) pins upstream runtime archives
//! and model files by SHA-256 per platform target. Downloads try each configured
//! source in order; a source is accepted only when the archive and every member
//! of the runtime file set match their pinned checksums. Installation stages the
//! complete file set in a sibling directory and swaps it in atomically, so a
//! failed download, checksum error, or interrupted install never leaves the
//! previously working runtime missing.

use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File};
use std::io::{Cursor, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use flate2::read::GzDecoder;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tar::Archive as TarArchive;
use zip::ZipArchive;

const VOICE_PINS: &str = include_str!("../../config/voice-runtimes.json");
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(120);
const USER_AGENT: &str = "dcc-mcp-desktop-voice-runtime/1.0";
/// Upper bound on a single download when the manifest declares no size.
const DEFAULT_MAX_RESPONSE_BYTES: u64 = 256 * 1024 * 1024;
/// Upper bound on the total extracted runtime file set.
const MAX_ARTIFACT_TOTAL_BYTES: u64 = 512 * 1024 * 1024;
/// Extra slack over the pinned archive size allowed for a response body.
const DOWNLOAD_SIZE_SLACK: u64 = 1024 * 1024;

/// Serializes all installs so no two concurrent calls race on a staging path.
static INSTALL_LOCK: Mutex<()> = Mutex::new(());

/// A pinned member of an installable runtime archive.
#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq, Eq)]
pub struct ArtifactFileSpec {
    /// Path of the member inside the archive.
    pub member: String,
    /// Installed file name (basename only).
    pub name: String,
    /// SHA-256 of the uncompressed member.
    pub sha256: String,
    /// Expected member size in bytes.
    #[serde(default)]
    pub size: u64,
    /// The main executable of the runtime set.
    #[serde(default)]
    pub primary: bool,
    /// Whether to grant execute permission on Unix after install.
    #[serde(default)]
    pub executable: bool,
}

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
    #[serde(default, rename = "archiveSize")]
    pub archive_size: Option<u64>,
    #[serde(default)]
    pub sources: Vec<String>,
    #[serde(default)]
    pub size: Option<u64>,
    /// Complete set of members that form a runnable runtime. Empty for models.
    #[serde(default)]
    pub files: Vec<ArtifactFileSpec>,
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
    pub targets: BTreeMap<String, TargetSpec>,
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
    targets: BTreeMap<String, TargetSpec>,
    #[serde(default)]
    models: Vec<ModelSpec>,
}

/// One verified member of an artifact set, ready to be staged on disk.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifiedFile {
    pub name: String,
    pub bytes: Vec<u8>,
    pub sha256: String,
    pub executable: bool,
    pub primary: bool,
}

/// A downloaded artifact that passed every configured checksum gate.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifiedArtifact {
    pub files: Vec<VerifiedFile>,
    pub source: String,
}

impl VerifiedArtifact {
    fn primary(&self) -> Option<&VerifiedFile> {
        self.files
            .iter()
            .find(|f| f.primary)
            .or_else(|| self.files.first())
    }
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

/// Outcome of the optional model step, preserving partial-success semantics.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum ModelInstallResult {
    NotRequested,
    Installed { model_id: String, path: String },
    Failed { model_id: String, error: String },
}

/// Structured result of a local voice runtime install.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct InstallVoiceRuntimeReport {
    pub runtime_path: String,
    pub runtime_version: String,
    pub variant: String,
    pub target: String,
    pub model: ModelInstallResult,
}

fn normalize_hex(value: &str) -> String {
    value.trim().to_ascii_lowercase()
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:x}", hasher.finalize())
}

fn verify_hash(bytes: &[u8], expected_pin: &str, label: &str) -> Result<String, String> {
    let expected = normalize_hex(expected_pin);
    if expected.is_empty() {
        return Err(format!("{label}: missing pinned SHA-256"));
    }
    let actual = sha256_hex(bytes);
    if actual != expected {
        return Err(format!(
            "{label} checksum mismatch: expected {}, got {}",
            expected, actual
        ));
    }
    Ok(actual)
}

/// Verify `bytes` against a pinned SHA-256. An empty pin is accepted only for
/// the legacy single-member path where the archive hash fully covers the file.
fn check_member_hash(bytes: Vec<u8>, expected_pin: &str) -> Result<Vec<u8>, String> {
    if normalize_hex(expected_pin).is_empty() {
        return Ok(bytes);
    }
    verify_hash(&bytes, expected_pin, "member")?;
    Ok(bytes)
}

/// Extract the requested members from a tar.gz or zip archive, preserving the
/// order of `files`. Only wanted members are decompressed.
fn extract_members(bytes: &[u8], files: &[ArtifactFileSpec]) -> Result<Vec<Vec<u8>>, String> {
    let is_tar_gz = bytes.starts_with(&[0x1f, 0x8b]);
    let is_zip = bytes.starts_with(b"PK\x03\x04") || bytes.starts_with(b"PK\x05\x06");

    if is_tar_gz {
        let mut archive = TarArchive::new(GzDecoder::new(bytes));
        let mut found: HashMap<String, Vec<u8>> = HashMap::new();
        for entry in archive
            .entries()
            .map_err(|e| format!("invalid tar.gz: {e}"))?
        {
            let mut entry = entry.map_err(|e| format!("invalid tar entry: {e}"))?;
            let path = entry
                .path()
                .map_err(|e| format!("invalid tar entry path: {e}"))?;
            let path = path.to_string_lossy().into_owned();
            if files.iter().any(|f| f.member == path) {
                let mut out = Vec::new();
                entry
                    .read_to_end(&mut out)
                    .map_err(|e| format!("failed to read tar member: {e}"))?;
                found.insert(path, out);
            }
        }
        return files
            .iter()
            .map(|f| {
                found
                    .remove(&f.member)
                    .ok_or_else(|| format!("archive member not found: {}", f.member))
            })
            .collect();
    }

    if is_zip {
        let mut archive =
            ZipArchive::new(Cursor::new(bytes)).map_err(|e| format!("invalid zip: {e}"))?;
        let mut out = Vec::with_capacity(files.len());
        for f in files {
            let mut entry = archive
                .by_name(&f.member)
                .map_err(|e| format!("archive member not found: {}: {e}", f.member))?;
            let mut data = Vec::new();
            entry
                .read_to_end(&mut data)
                .map_err(|e| format!("failed to read zip member: {e}"))?;
            out.push(data);
        }
        return Ok(out);
    }

    Err("unsupported archive format; expected tar.gz or zip".to_string())
}

/// Extract a single member for the legacy (pre-file-set) schema.
fn extract_member(bytes: &[u8], member: &str) -> Result<Vec<u8>, String> {
    let spec = ArtifactFileSpec {
        member: member.to_string(),
        name: member.to_string(),
        ..Default::default()
    };
    extract_members(bytes, std::slice::from_ref(&spec))?
        .into_iter()
        .next()
        .ok_or_else(|| format!("archive member not found: {member}"))
}

/// Names that should carry the Unix execute bit when no explicit flag exists.
fn legacy_executable_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    !lower.ends_with(".exe")
        && !lower.ends_with(".dll")
        && !lower.ends_with(".bin")
        && !lower.ends_with(".so")
        && !lower.contains('.')
}

/// Validate an artifact in memory without any I/O.
///
/// For the file-set schema the archive hash is checked first, then every pinned
/// member is extracted and independently verified (hash and size). For the
/// legacy single-member schema the archive hash and one member hash are checked.
pub fn validate_artifact_bytes(
    bytes: &[u8],
    spec: &ArtifactSpec,
) -> Result<Vec<VerifiedFile>, String> {
    if let Some(expected_archive) = spec
        .archive_sha256
        .as_ref()
        .filter(|s| !s.trim().is_empty())
    {
        verify_hash(bytes, expected_archive, "archive")?;
    }

    if !spec.files.is_empty() {
        let mut total: u64 = 0;
        let extracted = extract_members(bytes, &spec.files)?;
        let mut out = Vec::with_capacity(spec.files.len());
        for (file_spec, data) in spec.files.iter().zip(extracted) {
            if file_spec.size > 0 && data.len() as u64 != file_spec.size {
                return Err(format!(
                    "member {} size mismatch: expected {}, got {}",
                    file_spec.name,
                    file_spec.size,
                    data.len()
                ));
            }
            total = total.saturating_add(data.len() as u64);
            if total > MAX_ARTIFACT_TOTAL_BYTES {
                return Err("runtime file set exceeds the total size limit".to_string());
            }
            let hash = verify_hash(&data, &file_spec.sha256, &file_spec.name)?;
            out.push(VerifiedFile {
                name: safe_file_name(&file_spec.name),
                bytes: data,
                sha256: hash,
                executable: file_spec.executable,
                primary: file_spec.primary,
            });
        }
        if !out.iter().any(|f| f.primary) {
            return Err("runtime file set has no primary executable".to_string());
        }
        return Ok(out);
    }

    let member_data = match spec
        .archive_member
        .as_ref()
        .filter(|s| !s.trim().is_empty())
    {
        Some(member) => extract_member(bytes, member)?,
        None => bytes.to_vec(),
    };
    if let Some(expected_size) = spec.size {
        if expected_size > 0 && member_data.len() as u64 != expected_size {
            return Err(format!(
                "member size mismatch: expected {}, got {}",
                expected_size,
                member_data.len()
            ));
        }
    }
    let data = check_member_hash(member_data, &spec.sha256)?;
    let name = installed_file_name(spec);
    let executable = legacy_executable_name(&name);
    let hash = sha256_hex(&data);
    Ok(vec![VerifiedFile {
        name,
        bytes: data,
        sha256: hash,
        executable,
        primary: true,
    }])
}

/// Fetch and validate an artifact, trying each configured source in order.
///
/// `fetch` receives a source URL and returns the raw downloaded bytes. A source
/// is only accepted if `validate_artifact_bytes` passes; checksum failures are
/// treated like transport failures and the next source is tried.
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
            Ok(files) => {
                return Ok(VerifiedArtifact {
                    files,
                    source: source.clone(),
                });
            }
            Err(err) => errors.push(format!("{source}: {err}")),
        }
    }
    Err(FetchError::Exhausted(errors))
}

/// Reject a response whose announced or received body size exceeds the limit.
fn enforce_body_limit(content_length: Option<u64>, received: u64, max: u64) -> Result<(), String> {
    if let Some(len) = content_length {
        if len > max {
            return Err(format!(
                "response Content-Length {} exceeds limit {max}",
                len
            ));
        }
    }
    if received > max {
        return Err(format!("response body exceeds limit {max}"));
    }
    Ok(())
}

fn max_download_bytes(spec: &ArtifactSpec) -> u64 {
    spec.archive_size
        .or(spec.size)
        .unwrap_or(DEFAULT_MAX_RESPONSE_BYTES)
        .saturating_add(DOWNLOAD_SIZE_SLACK)
        .min(DEFAULT_MAX_RESPONSE_BYTES)
}

pub(crate) fn http_fetch(url: &str, max_bytes: u64) -> Result<Vec<u8>, String> {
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
    let content_length = response.content_length();
    enforce_body_limit(content_length, 0, max_bytes)?;
    let mut bytes = Vec::new();
    let received = response
        .take(max_bytes.saturating_add(1))
        .read_to_end(&mut bytes)
        .map_err(|e| format!("failed to read response body: {e}"))?;
    enforce_body_limit(content_length, received as u64, max_bytes)?;
    Ok(bytes)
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

fn select_installable_variant<'a>(
    manifest: &'a VoiceRuntimeManifest,
    target_key: &str,
    variant_id: Option<&str>,
) -> Result<&'a VariantSpec, String> {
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
    if !variant.installable {
        return Err(format!(
            "runtime variant '{}' is not runtime-installable on {}",
            variant.id, target_key
        ));
    }
    Ok(variant)
}

/// Installed basename for the legacy single-member schema.
fn installed_file_name(spec: &ArtifactSpec) -> String {
    let candidate = spec
        .archive_member
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(&spec.asset);
    safe_file_name(
        Path::new(candidate)
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| "voice-runtime".to_string())
            .as_str(),
    )
}

/// Only a basename is ever written below the install directory.
fn safe_file_name(name: &str) -> String {
    Path::new(name)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .filter(|n| !n.is_empty())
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

fn sibling(dir: &Path, suffix: &str) -> PathBuf {
    let name = dir.file_name().unwrap_or_default().to_string_lossy();
    dir.with_file_name(format!("{name}{suffix}"))
}

/// Restore an active version from a `.old` backup left by an interrupted
/// install. Called before downloading so an offline retry can recover the
/// previously working runtime without network access.
fn recover_active(dir: &Path) {
    let backup = sibling(dir, ".old");
    if !dir.exists() && backup.exists() {
        let _ = fs::rename(&backup, dir);
    }
}

#[cfg(unix)]
fn apply_unix_permissions(path: &Path, executable: bool) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    let mode = if executable { 0o755 } else { 0o644 };
    fs::set_permissions(path, fs::Permissions::from_mode(mode))
        .map_err(|e| format!("failed to set permissions: {e}"))
}

#[cfg(not(unix))]
fn apply_unix_permissions(_path: &Path, _executable: bool) -> Result<(), String> {
    Ok(())
}

/// The installed directory and its primary executable.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InstalledArtifact {
    pub dir: PathBuf,
    pub primary: PathBuf,
}

/// Stage a verified file set and atomically swap it into place.
///
/// All members are written to a sibling `.staging` directory, re-verified on
/// disk, and given Unix execute bits where required. A previous active version
/// is moved to `.old` and restored if the final swap fails. An interrupted prior
/// run that left no active directory but a `.old` backup is recovered first.
/// A process-wide mutex serializes installs that share these paths.
pub fn install_artifact_set(
    base_dir: &Path,
    dir_key: &str,
    runtime_version: &str,
    verified: &VerifiedArtifact,
) -> Result<InstalledArtifact, String> {
    let _guard = INSTALL_LOCK
        .lock()
        .map_err(|e| format!("voice runtime install lock poisoned: {e}"))?;

    let dir = versioned_target_dir(base_dir, runtime_version, dir_key);
    let staging = sibling(&dir, ".staging");
    let backup = sibling(&dir, ".old");

    fs::create_dir_all(base_dir).map_err(|e| format!("failed to create base dir: {e}"))?;

    // Recover from an interrupted install that left the active dir missing.
    recover_active(&dir);

    if staging.exists() {
        let _ = fs::remove_dir_all(&staging);
    }
    fs::create_dir_all(&staging).map_err(|e| format!("failed to create staging dir: {e}"))?;

    for file in &verified.files {
        let target = staging.join(safe_file_name(&file.name));
        let mut out = File::create(&target)
            .map_err(|e| format!("failed to create staged file {}: {e}", file.name))?;
        out.write_all(&file.bytes)
            .and_then(|_| out.sync_all())
            .map_err(|e| format!("failed to write staged file {}: {e}", file.name))?;
        drop(out);
        apply_unix_permissions(&target, file.executable)?;
        let on_disk = fs::read(&target)
            .map_err(|e| format!("failed to read staged file {}: {e}", file.name))?;
        if sha256_hex(&on_disk) != file.sha256 {
            let _ = fs::remove_dir_all(&staging);
            return Err(format!("staged file checksum mismatch: {}", file.name));
        }
    }

    let primary_name = verified
        .primary()
        .map(|f| safe_file_name(&f.name))
        .ok_or_else(|| "verified artifact has no files".to_string())?;

    if dir.exists() {
        let _ = fs::remove_dir_all(&backup);
        fs::rename(&dir, &backup).map_err(|e| format!("failed to back up active runtime: {e}"))?;
    }
    if let Err(err) = fs::rename(&staging, &dir) {
        if backup.exists() && !dir.exists() {
            let _ = fs::rename(&backup, &dir);
        }
        let _ = fs::remove_dir_all(&staging);
        return Err(format!("failed to install staged runtime: {err}"));
    }
    // The new version is live; the old backup is no longer needed.
    let _ = fs::remove_dir_all(&backup);

    Ok(InstalledArtifact {
        primary: dir.join(primary_name),
        dir,
    })
}

/// Download and install a runtime variant. Returns its primary executable.
pub fn ensure_runtime(
    base_dir: &Path,
    target_key: &str,
    runtime_version: &str,
    variant_id: Option<&str>,
    install: bool,
) -> Result<PathBuf, String> {
    if !install {
        return Err("runtime installation is not enabled".to_string());
    }
    // Recover a previous version before touching the network; a failed/offline
    // retry should still leave the last working runtime in place.
    recover_active(&versioned_target_dir(base_dir, runtime_version, target_key));

    let manifest = load_manifest()?;
    let variant = select_installable_variant(&manifest, target_key, variant_id)?;
    let max = max_download_bytes(&variant.artifact);
    let verified = fetch_verified(&variant.artifact, |source| http_fetch(source, max))
        .map_err(|e| format!("failed to fetch voice runtime: {e}"))?;
    let installed = install_artifact_set(base_dir, target_key, runtime_version, &verified)?;
    Ok(installed.primary)
}

/// Download and install a model file. Returns the installed file path.
pub fn ensure_model(
    base_dir: &Path,
    runtime_version: &str,
    model_id: &str,
    install: bool,
) -> Result<PathBuf, String> {
    if !install {
        return Err("model installation is not enabled".to_string());
    }
    recover_active(&versioned_target_dir(base_dir, runtime_version, "models"));

    let manifest = load_manifest()?;
    let model = manifest
        .models
        .iter()
        .find(|m| m.id == model_id)
        .ok_or_else(|| format!("unknown voice model: {model_id}"))?;
    let max = max_download_bytes(&model.artifact);
    let verified = fetch_verified(&model.artifact, |source| http_fetch(source, max))
        .map_err(|e| format!("failed to fetch voice model: {e}"))?;
    let installed = install_artifact_set(base_dir, "models", runtime_version, &verified)?;
    Ok(installed.primary)
}

/// Install the pinned runtime and, optionally, a model.
///
/// The runtime is installed atomically first. A model failure is reported in the
/// result rather than aborting the command, so the caller can distinguish a
/// successful runtime install from a partial one and retry offline.
pub fn install_local(
    base_dir: &Path,
    variant_id: Option<&str>,
    model_id: Option<&str>,
) -> Result<InstallVoiceRuntimeReport, String> {
    let manifest = load_manifest()?;
    let version = manifest.runtime_version().to_string();
    let target = current_target_key();
    let variant = select_installable_variant(&manifest, target, variant_id)?;

    let runtime_path = ensure_runtime(base_dir, target, &version, Some(&variant.id), true)?;
    let model = match model_id {
        None => ModelInstallResult::NotRequested,
        Some(id) => match ensure_model(base_dir, &version, id, true) {
            Ok(path) => ModelInstallResult::Installed {
                model_id: id.to_string(),
                path: path.to_string_lossy().into_owned(),
            },
            Err(error) => ModelInstallResult::Failed {
                model_id: id.to_string(),
                error,
            },
        },
    };

    Ok(InstallVoiceRuntimeReport {
        runtime_path: runtime_path.to_string_lossy().into_owned(),
        runtime_version: version,
        variant: variant.id.clone(),
        target: target.to_string(),
        model,
    })
}

/// Summary of an available local speech model from the declarative manifest.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalVoiceModelSummary {
    pub id: String,
    pub file: String,
    pub size_bytes: u64,
    pub installed: bool,
    pub path: Option<String>,
}

/// Combined install, enablement, and bridge health snapshot returned to Settings UI (#99).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalVoiceStatusSnapshot {
    pub supported: bool,
    pub target: String,
    pub runtime_id: String,
    pub runtime_version: String,
    pub runtime_size_bytes: u64,
    pub installed: bool,
    pub runtime_path: Option<String>,
    pub variant: Option<String>,
    pub enabled: bool,
    pub selected_model: Option<String>,
    pub models: Vec<LocalVoiceModelSummary>,
    pub bridge: dcc_mcp_desktop::voice_bridge::LocalVoiceBridgeStatus,
}

/// Path to the persisted enablement / AVX2 fallback state file.
pub fn state_file_path(base_dir: &Path) -> PathBuf {
    base_dir.join("voice-bridge-state.json")
}

/// Inspect installed local voice runtime, models, and bridge state without performing network I/O.
pub fn inspect_local_status(base_dir: &Path) -> Result<LocalVoiceStatusSnapshot, String> {
    let manifest = load_manifest()?;
    let version = manifest.runtime_version().to_string();
    let runtime_id = manifest
        .runtime
        .get("id")
        .and_then(|v| v.as_str())
        .unwrap_or("whisper.cpp")
        .to_string();
    let target = current_target_key().to_string();
    let persisted =
        dcc_mcp_desktop::voice_bridge::VoiceBridgePersistedState::load(&state_file_path(base_dir));

    let preferred_variant = persisted.preferred_variant.as_deref();
    let selected_variant = select_installable_variant(&manifest, &target, preferred_variant)
        .or_else(|_| select_installable_variant(&manifest, &target, None))
        .ok();

    let runtime_size_bytes = selected_variant
        .map(|v| v.artifact.archive_size.or(v.artifact.size).unwrap_or(0))
        .unwrap_or(0);

    let runtime_dir = versioned_target_dir(base_dir, &version, &target);
    let runtime_primary_name = selected_variant.map(|v| {
        v.artifact
            .files
            .iter()
            .find(|f| f.primary)
            .map(|f| safe_file_name(&f.name))
            .unwrap_or_else(|| installed_file_name(&v.artifact))
    });
    let runtime_path = runtime_primary_name
        .map(|name| runtime_dir.join(name))
        .filter(|p| p.is_file());

    let models_dir = versioned_target_dir(base_dir, &version, "models");
    let models: Vec<LocalVoiceModelSummary> = manifest
        .models
        .iter()
        .map(|m| {
            let file_name = safe_file_name(&m.file);
            let candidate = models_dir.join(&file_name);
            let exists = candidate.is_file();
            LocalVoiceModelSummary {
                id: m.id.clone(),
                file: file_name,
                size_bytes: m.artifact.size.or(m.artifact.archive_size).unwrap_or(0),
                installed: exists,
                path: exists.then(|| candidate.to_string_lossy().into_owned()),
            }
        })
        .collect();

    let selected_model = persisted
        .selected_model
        .clone()
        .or_else(|| models.iter().find(|m| m.installed).map(|m| m.id.clone()))
        .or_else(|| models.first().map(|m| m.id.clone()));

    let has_selected_model = selected_model
        .as_deref()
        .and_then(|id| models.iter().find(|m| m.id == id))
        .is_some_and(|m| m.installed);
    let installed = runtime_path.is_some() && has_selected_model;

    Ok(LocalVoiceStatusSnapshot {
        supported: selected_variant.is_some(),
        target,
        runtime_id,
        runtime_version: version,
        runtime_size_bytes,
        installed,
        runtime_path: runtime_path.map(|p| p.to_string_lossy().into_owned()),
        variant: selected_variant.map(|v| v.id.clone()),
        enabled: installed && persisted.enabled,
        selected_model,
        models,
        bridge: dcc_mcp_desktop::voice_bridge::VoiceBridgeSupervisor::shared().status(),
    })
}

/// Resolve verified installed runtime and model paths required to start the voice bridge.
pub fn resolve_installed_paths(
    base_dir: &Path,
    model_id: Option<&str>,
) -> Result<(PathBuf, Option<PathBuf>, PathBuf, String), String> {
    let status = inspect_local_status(base_dir)?;
    let primary = status
        .runtime_path
        .map(PathBuf::from)
        .filter(|p| p.is_file())
        .ok_or_else(|| "local voice runtime is not installed".to_owned())?;
    let chosen_model_id = model_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or(status.selected_model.as_deref())
        .ok_or_else(|| "no local voice model selected".to_owned())?;
    let model = status
        .models
        .iter()
        .find(|m| m.id == chosen_model_id && m.installed)
        .and_then(|m| m.path.as_ref())
        .map(PathBuf::from)
        .filter(|p| p.is_file())
        .ok_or_else(|| format!("local voice model '{chosen_model_id}' is not installed"))?;
    let variant = status.variant.unwrap_or_else(|| "default".to_owned());
    // Both AVX2 and non-AVX2 variants share the pinned release binary with runtime dispatch;
    // keep the fallback handle explicitly populated so 0xc000001d recovery always has a target.
    let fallback = Some(primary.clone());
    Ok((primary, fallback, model, variant))
}

/// Remove installed local voice runtime, models, and persisted enablement cleanly.
pub fn remove_local_install(base_dir: &Path) -> Result<(), String> {
    let _guard = INSTALL_LOCK
        .lock()
        .map_err(|_| "voice runtime install lock poisoned".to_owned())?;
    dcc_mcp_desktop::voice_bridge::VoiceBridgeSupervisor::shared().stop();
    if base_dir.exists() {
        fs::remove_dir_all(base_dir)
            .map_err(|e| format!("failed to remove local voice runtime directory: {e}"))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use zip::write::{SimpleFileOptions, ZipWriter};

    fn zip_with_members(members: &[(&str, &[u8])]) -> Vec<u8> {
        let mut buf = Vec::new();
        {
            let mut writer = ZipWriter::new(Cursor::new(&mut buf));
            for (name, bytes) in members {
                writer
                    .start_file(*name, SimpleFileOptions::default())
                    .unwrap();
                writer.write_all(bytes).unwrap();
            }
            writer.finish().unwrap();
        }
        buf
    }

    fn file_spec(
        member: &str,
        name: &str,
        bytes: &[u8],
        executable: bool,
        primary: bool,
    ) -> ArtifactFileSpec {
        ArtifactFileSpec {
            member: member.to_string(),
            name: name.to_string(),
            sha256: sha256_hex(bytes),
            size: bytes.len() as u64,
            primary,
            executable,
        }
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "voice-runtime-test-{}-{}-{}",
            tag,
            std::process::id(),
            AtomicUsize::new(0).fetch_add(1, Ordering::SeqCst)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn installed_file_name_prefers_archive_member() {
        let spec = ArtifactSpec {
            asset: "whisper-bin-x64.zip".to_string(),
            archive_member: Some("Release/whisper-cli.exe".to_string()),
            ..Default::default()
        };
        assert_eq!(installed_file_name(&spec), "whisper-cli.exe");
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
                if variant.installable {
                    assert!(!variant.artifact.files.is_empty());
                    assert!(variant.artifact.files.iter().any(|f| f.primary));
                    for f in &variant.artifact.files {
                        check(&f.sha256);
                        assert!(f.size > 0);
                        assert!(!f.name.contains('/'));
                    }
                }
            }
        }
        for model in &manifest.models {
            check(&model.artifact.sha256);
            assert!(!model.artifact.sources.is_empty());
        }
    }

    #[test]
    fn windows_and_linux_primary_hashes_match_upstream() {
        let manifest = load_manifest().unwrap();
        let win = &manifest.targets["x86_64-pc-windows-msvc"].variants[0];
        assert_eq!(
            win.artifact.sha256,
            "5d6dfed3346283b7deda6059540903c9fcffb438bdb9691dbbef8703215e74ab"
        );
        assert_eq!(win.artifact.files.len(), 13);
        let linux = &manifest.targets["x86_64-unknown-linux-gnu"].variants[0];
        assert_eq!(
            linux.artifact.sha256,
            "83dc7b79be42a240583f83ee7f8ebfe7b5e06b527a8f217c18a1d4101d215dff"
        );
        assert!(linux
            .artifact
            .files
            .iter()
            .any(|f| f.name == "libwhisper.so.1" && !f.executable));
        assert!(linux
            .artifact
            .files
            .iter()
            .any(|f| f.name == "whisper-cli" && f.executable));
    }

    #[test]
    fn direct_artifact_validation_rejects_checksum_mismatch() {
        let spec = ArtifactSpec {
            asset: "model.bin".to_string(),
            sha256: "0".repeat(64),
            size: Some(7),
            ..Default::default()
        };
        assert!(validate_artifact_bytes(b"payload", &spec).is_err());
        let good = ArtifactSpec {
            sha256: sha256_hex(b"payload"),
            ..spec
        };
        let files = validate_artifact_bytes(b"payload", &good).unwrap();
        assert_eq!(files[0].bytes, b"payload");
        assert!(!files[0].executable);
    }

    #[test]
    fn archive_validation_checks_archive_hash_and_every_member() {
        let cli = b"whisper-cli binary";
        let dll = b"whisper.dll binary";
        let archive = zip_with_members(&[
            ("Release/whisper-cli.exe", cli),
            ("Release/whisper.dll", dll),
        ]);
        let spec = ArtifactSpec {
            asset: "runtime.zip".to_string(),
            archive_sha256: Some(sha256_hex(&archive)),
            files: vec![
                file_spec(
                    "Release/whisper-cli.exe",
                    "whisper-cli.exe",
                    cli,
                    true,
                    true,
                ),
                file_spec("Release/whisper.dll", "whisper.dll", dll, false, false),
            ],
            sources: vec!["https://primary.example/runtime.zip".to_string()],
            ..Default::default()
        };
        let files = validate_artifact_bytes(&archive, &spec).unwrap();
        assert_eq!(files.len(), 2);
        assert_eq!(files[0].name, "whisper-cli.exe");
        assert!(files[0].executable);
        assert_eq!(files[1].bytes, dll);

        let mut bad_archive = spec.clone();
        bad_archive.archive_sha256 = Some("f".repeat(64));
        assert!(validate_artifact_bytes(&archive, &bad_archive).is_err());

        let mut bad_member = spec.clone();
        bad_member.files[1].sha256 = "0".repeat(64);
        assert!(validate_artifact_bytes(&archive, &bad_member).is_err());

        let mut missing = spec;
        missing.files[1].member = "Release/absent.dll".to_string();
        assert!(validate_artifact_bytes(&archive, &missing).is_err());
    }

    #[test]
    fn source_fallback_first_fails_second_succeeds() {
        let cli = b"runtime binary";
        let archive = zip_with_members(&[("Release/whisper-cli.exe", cli)]);
        let spec = ArtifactSpec {
            sources: vec![
                "https://primary.example/runtime.zip".to_string(),
                "https://mirror.example/runtime.zip".to_string(),
            ],
            files: vec![file_spec(
                "Release/whisper-cli.exe",
                "whisper-cli.exe",
                cli,
                true,
                true,
            )],
            ..Default::default()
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
        assert_eq!(verified.files[0].bytes, cli.to_vec());
        assert_eq!(verified.source, "https://mirror.example/runtime.zip");
        assert_eq!(calls.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn source_fallback_rejects_checksum_mismatch_from_every_source() {
        let cli = b"runtime binary";
        let archive = zip_with_members(&[("Release/whisper-cli.exe", cli)]);
        let mut bad = file_spec(
            "Release/whisper-cli.exe",
            "whisper-cli.exe",
            cli,
            true,
            true,
        );
        bad.sha256 = "0".repeat(64);
        let spec = ArtifactSpec {
            sources: vec![
                "https://primary.example/runtime.zip".to_string(),
                "https://mirror.example/runtime.zip".to_string(),
            ],
            files: vec![bad],
            ..Default::default()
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

    fn verified_set(cli_bytes: &[u8], dll_bytes: &[u8]) -> VerifiedArtifact {
        VerifiedArtifact {
            source: "https://mirror.example/runtime.zip".to_string(),
            files: vec![
                VerifiedFile {
                    name: "whisper-cli.exe".to_string(),
                    bytes: cli_bytes.to_vec(),
                    sha256: sha256_hex(cli_bytes),
                    executable: true,
                    primary: true,
                },
                VerifiedFile {
                    name: "whisper.dll".to_string(),
                    bytes: dll_bytes.to_vec(),
                    sha256: sha256_hex(dll_bytes),
                    executable: false,
                    primary: false,
                },
            ],
        }
    }

    #[test]
    fn install_swaps_complete_file_set_and_rejects_corrupt_staged_file() {
        let dir = temp_dir("swap");
        let installed = install_artifact_set(
            &dir,
            "x86_64-pc-windows-msvc",
            "b5907",
            &verified_set(b"new cli", b"new dll"),
        )
        .unwrap();
        assert_eq!(fs::read(&installed.primary).unwrap(), b"new cli");
        assert_eq!(
            fs::read(installed.dir.join("whisper.dll")).unwrap(),
            b"new dll"
        );

        let mut corrupt = verified_set(b"corrupt", b"dll");
        corrupt.files[0].sha256 = "0".repeat(64);
        assert!(install_artifact_set(&dir, "x86_64-pc-windows-msvc", "b5907", &corrupt,).is_err());
        assert_eq!(fs::read(&installed.primary).unwrap(), b"new cli");
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn install_restores_previous_version_when_active_is_missing() {
        let dir = temp_dir("recover");
        let first = install_artifact_set(
            &dir,
            "x86_64-pc-windows-msvc",
            "b5907",
            &verified_set(b"working cli", b"working dll"),
        )
        .unwrap();
        let active = first.dir.clone();
        let backup = sibling(&active, ".old");

        // Simulate an interrupted install: active is gone, old version in backup.
        fs::write(active.join("whisper-cli.exe"), b"last working cli").unwrap();
        fs::rename(&active, &backup).unwrap();
        assert!(!active.exists());

        // An offline retry restores the previous version before any download.
        recover_active(&active);
        assert!(active.exists());
        assert!(!backup.exists());
        assert_eq!(
            fs::read(active.join("whisper-cli.exe")).unwrap(),
            b"last working cli"
        );
        fs::remove_dir_all(&dir).ok();
    }

    #[cfg(unix)]
    #[test]
    fn install_sets_executable_bit_only_on_executables() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp_dir("perm");
        let installed =
            install_artifact_set(&dir, "linux", "b5907", &verified_set(b"cli", b"dll")).unwrap();
        let cli_mode = fs::metadata(&installed.primary)
            .unwrap()
            .permissions()
            .mode();
        let dll_mode = fs::metadata(installed.dir.join("whisper.dll"))
            .unwrap()
            .permissions()
            .mode();
        assert_ne!(cli_mode & 0o111, 0);
        assert_eq!(dll_mode & 0o111, 0);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn body_limit_rejects_oversized_response() {
        assert!(enforce_body_limit(Some(100), 0, 200).is_ok());
        assert!(enforce_body_limit(Some(300), 0, 200).is_err());
        assert!(enforce_body_limit(None, 201, 200).is_err());
        assert!(enforce_body_limit(None, 199, 200).is_ok());
    }
}
