//! Versioned, ordered, idempotent cross-version migration engine for DCC Buddy.
//!
//! Guarantees that jumping directly across arbitrary skipped releases
//! (for example `0.1.0` -> `0.2.0`, skipping 5-10 intermediate versions) succeeds
//! in a single startup pass without requiring step-by-step intermediate installs:
//!
//! 1. **Persistent Ledger** (`<dcc_buddy_home>/migrations/state-ledger.json`):
//!    tracks `schema_version`, `last_app_version`, `first_installed_version`,
//!    and every applied migration record with atomic write-and-rename commits.
//! 2. **Automatic Pre-Upgrade Backup Snapshot**: before mutating disk state or
//!    running SQLite migrations across a version or schema jump, snapshots
//!    critical user data (`cuemesh.db`, `manifests/`, config files, ledger)
//!    into `<dcc_buddy_home>/backups/pre-upgrade-<from>-to-<to>-<ts>/` with
//!    bounded retention (newest 5 snapshots kept).
//! 3. **Ordered Forward-Chain Runner (`0 -> 1 -> 2 -> ... -> N`)**: every
//!    migration is numbered, idempotent, and commits its ledger checkpoint
//!    atomically so interrupted boots resume safely from the last committed step.
//! 4. **Downgrade Safety Guard**: running an older binary against a newer
//!    `schema_version` never corrupts or overwrites the ledger; instead it
//!    flags `downgrade_detected = true` and preserves on-disk state.

mod files;

use files::{copy_snapshot_file, ensure_directory, sync_directory};
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// Current disk schema version owned by this binary.
/// Bump by +1 whenever adding a new ordered migration step below.
pub const CURRENT_DISK_SCHEMA_VERSION: u32 = 3;

/// Keep the newest N pre-upgrade snapshots so disk usage stays bounded across years of upgrades.
pub const MAX_PRE_UPGRADE_BACKUPS: usize = 5;

const LEDGER_REL_DIR: &str = "migrations";
const LEDGER_FILE_NAME: &str = "state-ledger.json";
const CUEMESH_GUARD_FILE: &str = ".dcc-buddy-data-version";
const BACKUPS_REL_DIR: &str = "backups";
const PRE_UPGRADE_PREFIX: &str = "pre-upgrade-";

/// Lightweight SemVer representation (major.minor.patch[-pre]) used for upgrade & bridge comparisons.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SimpleSemver {
    pub major: u64,
    pub minor: u64,
    pub patch: u64,
    pub pre: Option<String>,
}

impl SimpleSemver {
    pub fn parse(raw: &str) -> Option<Self> {
        let trimmed = raw.trim().trim_start_matches('v').trim_start_matches('V');
        let without_build = trimmed.split('+').next()?.trim();
        let (core, pre) = match without_build.split_once('-') {
            Some((c, p)) if !p.trim().is_empty() => (c, Some(p.trim().to_string())),
            Some((c, _)) => (c, None),
            None => (without_build, None),
        };
        let mut parts = core.split('.');
        let major = parts.next()?.parse::<u64>().ok()?;
        let minor = parts.next()?.parse::<u64>().ok()?;
        let patch = parts.next()?.parse::<u64>().ok()?;
        if parts.next().is_some() {
            return None;
        }
        Some(Self {
            major,
            minor,
            patch,
            pre,
        })
    }
}

// Numeric identifiers precede text. Compare digit counts before bytes to avoid
// overflowing an integer when a prerelease contains a long build number.
fn prerelease_key(identifier: &str) -> (bool, usize, &str) {
    if identifier.bytes().all(|c| c.is_ascii_digit()) {
        (false, identifier.len(), identifier)
    } else {
        (true, 0, identifier)
    }
}

impl Ord for SimpleSemver {
    fn cmp(&self, other: &Self) -> Ordering {
        (self.major, self.minor, self.patch)
            .cmp(&(other.major, other.minor, other.patch))
            .then_with(|| match (&self.pre, &other.pre) {
                (None, None) => Ordering::Equal,
                (None, Some(_)) => Ordering::Greater,
                (Some(_), None) => Ordering::Less,
                (Some(a), Some(b)) => a
                    .split('.')
                    .map(prerelease_key)
                    .cmp(b.split('.').map(prerelease_key)),
            })
    }
}

impl PartialOrd for SimpleSemver {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

/// Optional intermediate bridge release specification carried inside `latest.json`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BridgeReleaseHint {
    pub version: String,
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
}

/// Decision produced when evaluating an upgrade from `current_version` to `target_version`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpgradePathEvaluation {
    pub is_multi_version_jump: bool,
    pub direct_upgrade_supported: bool,
    pub min_direct_from: Option<String>,
    pub bridge_required_version: Option<String>,
    pub bridge_download_url: Option<String>,
    pub compare_changelog_url: Option<String>,
}

/// Evaluate whether `current_version` can jump directly to `target_version` in one shot,
/// or whether a future release explicitly declared a `min_direct_from` bridge requirement.
pub fn evaluate_upgrade_path(
    current_version: &str,
    target_version: &str,
    min_direct_from: Option<&str>,
    bridge_release: Option<&BridgeReleaseHint>,
    repo_slug: &str,
) -> UpgradePathEvaluation {
    let cur = SimpleSemver::parse(current_version);
    let tgt = SimpleSemver::parse(target_version);

    let is_multi_version_jump = match (&cur, &tgt) {
        (Some(c), Some(t)) => {
            t.major > c.major
                || (t.major == c.major && t.minor > c.minor)
                || (t.major == c.major
                    && t.minor == c.minor
                    && t.patch.saturating_sub(c.patch) >= 2)
        }
        _ => false,
    };

    let clean_min = min_direct_from
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);

    let below_direct_floor = match (&cur, clean_min.as_deref().and_then(SimpleSemver::parse)) {
        (Some(c), Some(floor)) => *c < floor,
        _ => false,
    };

    let (direct_upgrade_supported, bridge_required_version, bridge_download_url) =
        if below_direct_floor {
            let bridge_ver = bridge_release
                .map(|b| b.version.clone())
                .or_else(|| clean_min.clone());
            let bridge_url = bridge_release.map(|b| b.url.clone()).or_else(|| {
                bridge_ver
                    .as_deref()
                    .map(|v| format!("https://github.com/{repo_slug}/releases/tag/v{v}"))
            });
            (false, bridge_ver, bridge_url)
        } else {
            (true, None, None)
        };

    let compare_changelog_url = match (&cur, &tgt) {
        (Some(_), Some(_)) if current_version.trim() != target_version.trim() => Some(format!(
            "https://github.com/{repo_slug}/compare/v{}...v{}",
            current_version.trim().trim_start_matches('v'),
            target_version.trim().trim_start_matches('v'),
        )),
        _ => None,
    };

    UpgradePathEvaluation {
        is_multi_version_jump,
        direct_upgrade_supported,
        min_direct_from: clean_min,
        bridge_required_version,
        bridge_download_url,
        compare_changelog_url,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AppliedMigrationRecord {
    pub id: u32,
    pub name: String,
    pub introduced_in: String,
    pub from_app_version: String,
    pub to_app_version: String,
    pub applied_at_ms: u64,
    pub summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StateLedger {
    pub schema_version: u32,
    pub last_app_version: String,
    pub first_installed_version: String,
    pub last_migrated_at_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_backup_dir: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending_app_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending_cuemesh_home: Option<PathBuf>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending_backup_digest: Option<String>,
    #[serde(default)]
    pub pending_sidecars: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub migration_id: Option<String>,
    #[serde(default)]
    pub applied_migrations: Vec<AppliedMigrationRecord>,
}

/// Diagnostic report exposed to UI/settings and startup logs via `get_migration_status`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MigrationRunReport {
    pub current_app_version: String,
    pub previous_app_version: Option<String>,
    pub previous_schema_version: u32,
    pub current_schema_version: u32,
    pub is_first_install: bool,
    pub upgraded_across_versions: bool,
    pub downgrade_detected: bool,
    pub backup_dir: Option<String>,
    pub steps_applied: Vec<AppliedMigrationRecord>,
    pub warnings: Vec<String>,
    pub error: Option<String>,
}

/// Environment inputs injected into the migration engine so production runs and isolated tests
/// execute the exact same code paths without touching the host user's real directories.
#[derive(Debug, Clone)]
pub struct MigrationRuntimePaths {
    pub dcc_buddy_home: PathBuf,
    pub cuemesh_home: PathBuf,
    pub legacy_cuemesh_home: Option<PathBuf>,
    pub user_bin_dir: Option<PathBuf>,
    pub bundled_bin_dir: Option<PathBuf>,
    pub sidecar_pins_json: Option<String>,
}

impl MigrationRuntimePaths {
    pub fn for_current_host(sidecar_pins_json: Option<String>) -> Self {
        let dcc_buddy_home = crate::resolve_dcc_buddy_home();
        let cuemesh_home = crate::resolve_cuemesh_home();
        if std::env::var_os("CUEMESH_DATABASE_URL").as_deref()
            == Some(cuemesh_home.join("cue.db").as_os_str())
        {
            // A portable service owns its own store. Never import the installed
            // account's legacy DB or retire its user-bin overrides here.
            return Self {
                dcc_buddy_home,
                cuemesh_home,
                legacy_cuemesh_home: None,
                user_bin_dir: None,
                bundled_bin_dir: None,
                sidecar_pins_json: None,
            };
        }
        let home_dir = if cfg!(windows) {
            std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))
        } else {
            std::env::var_os("HOME")
        }
        .map(PathBuf::from);
        let legacy_cuemesh_home = home_dir.as_ref().map(|h| h.join(".cuemesh"));

        #[cfg(windows)]
        let user_bin_dir = std::env::var_os("LOCALAPPDATA")
            .map(|d| PathBuf::from(d).join("dcc-mcp").join("bin"))
            .or_else(|| home_dir.as_ref().map(|h| h.join(".dcc-mcp").join("bin")));
        #[cfg(not(windows))]
        let user_bin_dir = home_dir.as_ref().map(|h| h.join(".dcc-mcp").join("bin"));

        let bundled_bin_dir = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(Path::to_path_buf));

        Self {
            dcc_buddy_home,
            cuemesh_home,
            legacy_cuemesh_home,
            user_bin_dir,
            bundled_bin_dir,
            sidecar_pins_json,
        }
    }
}

#[derive(Default)]
struct StepContext<'a> {
    backup: Option<&'a Path>,
    pending_sidecars: bool,
}

struct MigrationStep {
    id: u32,
    name: &'static str,
    introduced_in: &'static str,
    apply: fn(&MigrationRuntimePaths, &str, &mut StepContext<'_>) -> Result<String, String>,
}

const MIGRATION_STEPS: &[MigrationStep] = &[
    MigrationStep {
        id: 1,
        name: "normalize_legacy_layout_and_stale_temps",
        introduced_in: "0.1.0",
        apply: step_1_normalize_legacy_layout,
    },
    MigrationStep {
        id: 2,
        name: "reconcile_user_bin_sidecars_against_bundled_pins",
        introduced_in: "0.1.10",
        apply: step_2_reconcile_user_bin_sidecars,
    },
    MigrationStep {
        id: 3,
        name: "prune_orphaned_web_ui_on_version_jump",
        introduced_in: "0.2.0",
        apply: step_3_prune_orphaned_web_ui,
    },
];

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn ledger_path(dcc_buddy_home: &Path) -> PathBuf {
    dcc_buddy_home.join(LEDGER_REL_DIR).join(LEDGER_FILE_NAME)
}

fn write_json_atomic<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(value).map_err(|e| format!("serialize failed: {e}"))?;
    files::write_atomic(path, &bytes).map_err(|e| format!("persist {}: {e}", path.display()))
}

fn copy_manifests(src: &Path, dst: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let to = dst.join(entry.file_name());
        let kind = entry.file_type()?;
        if kind.is_dir() {
            copy_manifests(&entry.path(), &to)?;
        } else if kind.is_file() {
            copy_snapshot_file(&entry.path(), &to)?;
        }
    }
    sync_directory(dst)
}

fn sanitize_version_token(ver: &str) -> String {
    ver.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect()
}

fn config_files(home: &Path) -> std::io::Result<Vec<PathBuf>> {
    let mut files = Vec::new();
    if home.try_exists()? {
        for entry in fs::read_dir(home)? {
            let entry = entry?;
            // Root preferences are read and saved through links by their owners.
            // Snapshot the regular file contents, never the link itself.
            let path = entry.path();
            if path.extension().is_some_and(|ext| ext == "json") {
                match fs::metadata(&path) {
                    Ok(meta) if meta.is_file() => files.push(path),
                    Ok(_) => {}
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                    Err(error) => return Err(error),
                }
            }
        }
    }
    Ok(files)
}

fn database_source(paths: &MigrationRuntimePaths) -> std::io::Result<Option<PathBuf>> {
    for home in std::iter::once(&paths.cuemesh_home).chain(&paths.legacy_cuemesh_home) {
        let db = home.join("data/cuemesh.db");
        if db.try_exists()? {
            return Ok(Some(db));
        }
    }
    Ok(None)
}

fn has_existing_user_state(paths: &MigrationRuntimePaths) -> std::io::Result<bool> {
    Ok(database_source(paths)?.is_some()
        || paths.cuemesh_home.join("cue.db").try_exists()?
        || paths.cuemesh_home.join(CUEMESH_GUARD_FILE).try_exists()?
        || paths.cuemesh_home.join("manifests").try_exists()?
        || paths.dcc_buddy_home.join("feed").try_exists()?
        || !config_files(&paths.dcc_buddy_home)?.is_empty())
}

fn snapshot_files(paths: &MigrationRuntimePaths, snapshot: &Path) -> std::io::Result<()> {
    let data = snapshot.join("cuemesh-data");
    let portable = paths.cuemesh_home.join("cue.db");
    for (db, name) in [
        (database_source(paths)?, "cuemesh.db"),
        (portable.try_exists()?.then_some(portable), "cue.db"),
    ] {
        let Some(db) = db else { continue };
        fs::create_dir_all(&data)?;
        // The SQLite backup API includes committed WAL frames in one self-contained file.
        let source =
            rusqlite::Connection::open_with_flags(&db, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
                .map_err(std::io::Error::other)?;
        let copy = data.join(name);
        source
            .backup(rusqlite::MAIN_DB, &copy, None)
            .map_err(std::io::Error::other)?;
        fs::File::options().write(true).open(copy)?.sync_all()?;
    }
    // The desktop ledger can be older than a store shared with another profile.
    let floor = paths.cuemesh_home.join(CUEMESH_GUARD_FILE);
    if let Some(mut version) = CueMeshGuard::read(&floor).map_err(std::io::Error::other)? {
        fs::create_dir_all(&data)?;
        // Recovery copies need the compatibility floor, never a live profile claim.
        version.pending_owner = None;
        version.pending_id = None;
        files::write_atomic(
            &data.join(CUEMESH_GUARD_FILE),
            &serde_json::to_vec_pretty(&version)?,
        )?;
    }
    if data.try_exists()? {
        sync_directory(&data)?;
    }
    let manifests = paths.cuemesh_home.join("manifests");
    if manifests.try_exists()? {
        copy_manifests(&manifests, &snapshot.join("manifests"))?;
    }
    for path in config_files(&paths.dcc_buddy_home)? {
        copy_snapshot_file(
            &path,
            &snapshot.join(path.file_name().expect("directory entry")),
        )?;
    }
    let ledger = ledger_path(&paths.dcc_buddy_home);
    if ledger.try_exists()? {
        let mut record: StateLedger = serde_json::from_slice(&fs::read(&ledger)?)?;
        // A refreshed snapshot can follow an interrupted reservation. Do not
        // bind a recovery copy to an in-flight operation in the original home.
        record.pending_app_version = None;
        record.pending_cuemesh_home = None;
        record.pending_backup_digest = None;
        files::write_atomic(
            &snapshot.join(LEDGER_FILE_NAME),
            &serde_json::to_vec_pretty(&record)?,
        )?;
    }
    sync_directory(snapshot)
}

/// Publish only complete snapshots. Failed copies never count towards retention.
pub fn create_pre_upgrade_backup(
    paths: &MigrationRuntimePaths,
    from_version: &str,
    to_version: &str,
) -> Result<Option<PathBuf>, String> {
    let backups_root = paths.dcc_buddy_home.join(BACKUPS_REL_DIR);
    ensure_directory(&backups_root).map_err(|e| format!("create backups directory: {e}"))?;
    let staging = tempfile::tempdir_in(&backups_root).map_err(|e| e.to_string())?;
    snapshot_files(paths, staging.path()).map_err(|e| format!("pre-upgrade snapshot: {e}"))?;
    let from = sanitize_version_token(from_version);
    let to = sanitize_version_token(to_version);
    // Tildes cannot occur in a sanitized version. Keep the established
    // spelling for ordinary versions and disambiguate prerelease labels.
    let separator = if from.contains("-to-") || to.contains("-to-") {
        "~to~"
    } else {
        "-to-"
    };
    let snapshot_dir = backups_root.join(format!(
        "{PRE_UPGRADE_PREFIX}{from}{separator}{to}-{}",
        now_epoch_ms()
    ));
    files::publish_snapshot(staging.path(), &snapshot_dir)
        .map_err(|e| format!("publish migration backup: {e}"))?;
    Ok(Some(snapshot_dir))
}

fn backup_timestamp(name: &str) -> Option<u64> {
    fn valid(token: &str) -> bool {
        let part =
            |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
        let version = token.replacen('_', "+", 1);
        let Some(parsed) = SimpleSemver::parse(&version) else {
            return false;
        };
        let core = format!("{}.{}.{}", parsed.major, parsed.minor, parsed.patch);
        let label = match version.split_once('+') {
            Some((label, build)) if build.split('.').all(part) => label,
            Some(_) => return false,
            None => version.as_str(),
        };
        label == core
            || label
                .strip_prefix(&format!("{core}-"))
                .is_some_and(|pre| pre.split('.').all(part))
    }
    let (versions, timestamp) = name.strip_prefix(PRE_UPGRADE_PREFIX)?.rsplit_once('-')?;
    let recognized = if let Some((from, to)) = versions.split_once("~to~") {
        valid(from) && valid(to)
    } else {
        // Legacy names may contain the separator in either version.
        versions.match_indices('-').any(|(i, _)| {
            versions[i..]
                .strip_prefix("-to-")
                .is_some_and(|to| valid(&versions[..i]) && valid(to))
        })
    };
    recognized.then_some(timestamp.parse().ok()?)
}

fn prune_old_pre_upgrade_backups(backups_root: &Path, keep: usize, active: Option<&Path>) {
    let Ok(active) = active.map(Path::canonicalize).transpose() else {
        return;
    };
    let Ok(entries) = fs::read_dir(backups_root) else {
        return;
    };
    let mut dirs = Vec::new();
    let mut found_active = false;
    for entry in entries.flatten() {
        let Some(timestamp) = backup_timestamp(&entry.file_name().to_string_lossy()) else {
            continue;
        };
        if !entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            continue;
        }
        let path = entry.path();
        let Ok(identity) = path.canonicalize() else {
            return;
        };
        if active.as_ref() == Some(&identity) {
            found_active = true;
        } else {
            dirs.push((timestamp, path));
        }
    }
    if active.is_some() && !found_active {
        return;
    }
    dirs.sort_unstable();
    let keep_others = keep.saturating_sub(usize::from(found_active));
    let remove_count = dirs.len().saturating_sub(keep_others);
    for (_, old_dir) in dirs.into_iter().take(remove_count) {
        let _ = fs::remove_dir_all(old_dir);
    }
}

/// Create owned directories and publish a complete legacy import without replacing user data.
fn step_1_normalize_legacy_layout(
    paths: &MigrationRuntimePaths,
    _running_version: &str,
    context: &mut StepContext<'_>,
) -> Result<String, String> {
    for dir in [
        paths.dcc_buddy_home.join(LEDGER_REL_DIR),
        paths.dcc_buddy_home.join(BACKUPS_REL_DIR),
        paths.dcc_buddy_home.join("logs"),
        paths.cuemesh_home.join("data"),
        paths.cuemesh_home.join("manifests"),
        paths.cuemesh_home.join("backups"),
        paths.cuemesh_home.join("workspace"),
        paths.cuemesh_home.join("run"),
    ] {
        ensure_directory(&dir)
            .map_err(|e| format!("ensure directory {} failed: {e}", dir.display()))?;
    }

    let data = paths.cuemesh_home.join("data");
    let target = data.join("cuemesh.db");
    if !target.try_exists().map_err(|e| e.to_string())? {
        if let Some(source) = context
            .backup
            .map(|dir| dir.join("cuemesh-data/cuemesh.db"))
        {
            if source.try_exists().map_err(|e| e.to_string())? {
                files::copy_new(&source, &target)
                    .map_err(|e| format!("import legacy database: {e}"))?;
                return Ok("canonical dirs ready; imported legacy database".to_string());
            }
        }
    }
    // A prior attempt may have published the DB and failed to flush the
    // directory. Retrying must still establish durability before step 1 commits.
    sync_directory(&data).map_err(|e| format!("flush database directory: {e}"))?;
    Ok("canonical dirs ready".to_string())
}

#[derive(Deserialize)]
struct SidecarPinsFile {
    binaries: Vec<SidecarPinEntry>,
}

#[derive(Deserialize)]
struct SidecarPinEntry {
    name: String,
    #[serde(rename = "releaseTag")]
    release_tag: String,
}

fn exe_name_for_platform(stem: &str) -> String {
    if cfg!(windows) && !stem.ends_with(".exe") {
        format!("{stem}.exe")
    } else {
        stem.to_string()
    }
}

/// Runtime Update and migration can run under different desktop profiles but
/// replace files in the same per-user binary directory.
fn try_claim_sidecar_directory(dir: &Path) -> Result<Option<fs::File>, String> {
    fs::create_dir_all(dir).map_err(|e| format!("prepare sidecar directory: {e}"))?;
    let file = fs::File::options()
        .create(true)
        .write(true)
        .truncate(false)
        .open(dir.join(".dcc-buddy-sidecars.lock"))
        .map_err(|e| format!("open sidecar lock: {e}"))?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(fs::TryLockError::WouldBlock) => Ok(None),
        Err(fs::TryLockError::Error(error)) => Err(format!("lock sidecar directory: {error}")),
    }
}

pub fn claim_sidecar_directory(dir: &Path) -> Result<fs::File, String> {
    try_claim_sidecar_directory(dir)?
        .ok_or_else(|| "Sidecar update in progress. Retry after it finishes.".into())
}

fn stale_override(
    binary: &Path,
    stamp: &Path,
    bundled: &SimpleSemver,
) -> std::io::Result<Option<SimpleSemver>> {
    let binary_meta = binary.symlink_metadata()?;
    let stamp_meta = stamp.symlink_metadata()?;
    if !binary_meta.file_type().is_file()
        || !stamp_meta.file_type().is_file()
        || binary_meta.modified()? > stamp_meta.modified()?
    {
        return Ok(None);
    }
    Ok(SimpleSemver::parse(&fs::read_to_string(stamp)?).filter(|v| v < bundled))
}

fn inspect_override(
    context: &mut StepContext<'_>,
    binary: &Path,
    stamp: &Path,
    bundled: &SimpleSemver,
) -> Option<SimpleSemver> {
    match stale_override(binary, stamp, bundled) {
        Ok(version) => version,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(_) => {
            context.pending_sidecars = true;
            None
        }
    }
}

/// Step 2: Retire stale user-bin sidecar overrides that are strictly older than the bundled
/// sidecars shipped in this upgraded release so jumping versions never leaves stale daemons
/// shadowing newer bundled binaries.
fn step_2_reconcile_user_bin_sidecars(
    paths: &MigrationRuntimePaths,
    running_version: &str,
    context: &mut StepContext<'_>,
) -> Result<String, String> {
    context.pending_sidecars = false;
    let (Some(user_bin), Some(pins_raw)) = (
        paths.user_bin_dir.as_ref(),
        paths.sidecar_pins_json.as_deref(),
    ) else {
        return Ok("skipped (no user_bin_dir or sidecar pins)".to_string());
    };
    match user_bin.try_exists() {
        Ok(false) => return Ok("skipped (user_bin_dir does not exist)".to_string()),
        Err(error) => {
            context.pending_sidecars = true;
            return Ok(format!("deferred reconciliation: {error}"));
        }
        Ok(true) => {}
    }

    let parsed: SidecarPinsFile =
        serde_json::from_str(pins_raw).map_err(|e| format!("parse sidecars.json failed: {e}"))?;

    let mut retired = Vec::new();
    for entry in parsed.binaries {
        let Some(bundled_ver) = SimpleSemver::parse(&entry.release_tag) else {
            continue;
        };
        let bin_name = exe_name_for_platform(&entry.name);
        let user_binary = user_bin.join(&bin_name);
        let stamp_path = user_bin.join(format!("{}.version", entry.name));
        let bundled_exists = paths
            .bundled_bin_dir
            .as_ref()
            .is_some_and(|dir| dir.join(&bin_name).is_file());
        if !bundled_exists
            || inspect_override(context, &user_binary, &stamp_path, &bundled_ver).is_none()
        {
            continue;
        }
        // Check once without writes, then revalidate under the updater's lock.
        let _lease = match try_claim_sidecar_directory(user_bin) {
            Ok(Some(lease)) => lease,
            Ok(None) => {
                context.pending_sidecars = true;
                return Ok("deferred reconciliation during a runtime update".into());
            }
            Err(error) => {
                context.pending_sidecars = true;
                return Ok(format!("deferred reconciliation: {error}"));
            }
        };
        if let Some(u_ver) = inspect_override(context, &user_binary, &stamp_path, &bundled_ver) {
            let retire_dir = paths
                .dcc_buddy_home
                .join(BACKUPS_REL_DIR)
                .join("retired-sidecars")
                .join(sanitize_version_token(running_version));
            files::retire_sidecar(&user_binary, &stamp_path, &retire_dir)
                .map_err(|e| format!("retire {bin_name}: {e}"))?;
            retired.push(format!(
                "{} ({}.{}.{} < {})",
                entry.name, u_ver.major, u_ver.minor, u_ver.patch, entry.release_tag
            ));
        }
    }

    if context.pending_sidecars {
        Ok("deferred unreadable sidecar overrides".to_string())
    } else if retired.is_empty() {
        Ok("no stale user-bin sidecars found".to_string())
    } else {
        Ok(format!("retired stale sidecars: {}", retired.join(", ")))
    }
}

pub fn is_managed_web_ui(dir: &Path) -> bool {
    dir.symlink_metadata()
        .is_ok_and(|meta| meta.file_type().is_dir())
        && fs::read_to_string(dir.join(".desktop-web-stamp"))
            .is_ok_and(|s| s.trim().starts_with("dcc-buddy-"))
}

/// Step 3: Remove stale extracted `web-ui` directory when its `.desktop-web-stamp` belongs to
/// an older app version so `materialize_embedded_web_ui` re-extracts a clean zero-orphan bundle.
fn step_3_prune_orphaned_web_ui(
    paths: &MigrationRuntimePaths,
    running_version: &str,
    _context: &mut StepContext<'_>,
) -> Result<String, String> {
    let web_ui_dir = paths.cuemesh_home.join("web-ui");
    if !web_ui_dir.is_dir() {
        return Ok("web-ui dir absent; fresh extraction will run".to_string());
    }
    let stamp_file = web_ui_dir.join(".desktop-web-stamp");
    let expected_prefix = format!("dcc-buddy-{running_version}-");
    if !is_managed_web_ui(&web_ui_dir) {
        return Ok("preserved unrecognized web-ui directory".to_string());
    }
    if fs::read_to_string(&stamp_file).is_ok_and(|s| s.trim().starts_with(&expected_prefix)) {
        return Ok("web-ui stamp matches running version".to_string());
    }

    if let Err(error) = fs::remove_dir_all(&web_ui_dir) {
        // Generated assets have their own staged refresh in CueMesh. A busy
        // cache must not prevent a profile or an explicit web directory opening.
        return Ok(format!("deferred web cache refresh to CueMesh: {error}"));
    }
    Ok(format!(
        "pruned stale web-ui for clean v{running_version} extraction"
    ))
}

/// Keep both claims alive until the desktop and its writers have exited. The
/// instance election can be bypassed by isolated mode or fail independently.
pub struct ProfileLease {
    _desktop: fs::File,
    _cuemesh: Option<fs::File>,
}

fn claim_directory(home: &Path, reserved: bool) -> Result<fs::File, String> {
    ensure_directory(home).map_err(|e| format!("create profile directory: {e}"))?;
    let mut options = fs::File::options();
    if reserved {
        // The Windows launcher holds read-share-only handles for both paths
        // while no Rust process owns the exclusive lock between launches.
        options.read(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            options.share_mode(windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ);
        }
    } else {
        options.create(true).write(true).truncate(false);
    }
    let lock = options
        .open(home.join(".dcc-buddy-profile.lock"))
        .map_err(|e| format!("open profile lock: {e}"))?;
    lock.try_lock().map_err(|e| {
        format!("Cannot lock the profile. Close other DCC Buddy instances and retry. {e}")
    })?;
    Ok(lock)
}

pub fn open_profile(
    paths: &MigrationRuntimePaths,
    running_version: &str,
) -> Result<(ProfileLease, MigrationRunReport), String> {
    let reserved = cfg!(windows)
        && std::env::var_os("DCC_BUDDY_PORTABLE_RESERVATION").as_deref()
            == Some(paths.dcc_buddy_home.as_os_str())
        && paths.cuemesh_home == paths.dcc_buddy_home.join("CueMesh");
    let desktop = claim_directory(&paths.dcc_buddy_home, reserved)?;
    ensure_directory(&paths.cuemesh_home).map_err(|e| format!("prepare CueMesh home: {e}"))?;
    let desktop_home = paths
        .dcc_buddy_home
        .canonicalize()
        .map_err(|e| e.to_string())?;
    let cuemesh_home = paths
        .cuemesh_home
        .canonicalize()
        .map_err(|e| e.to_string())?;
    let lease = ProfileLease {
        _desktop: desktop,
        _cuemesh: (cuemesh_home != desktop_home)
            .then(|| claim_directory(&paths.cuemesh_home, reserved))
            .transpose()?,
    };
    let report = run_startup_migrations(paths, running_version);
    report.ensure_ready()?;
    Ok((lease, report))
}

/// Run all pending disk migrations sequentially (`previous_schema_version + 1 ..= CURRENT_DISK_SCHEMA_VERSION`)
/// in a single startup pass. Safe for direct multi-version jumps (e.g. `0.1.0 -> 0.2.0`),
/// idempotent on repeat startups, and protective against accidental downgrades.
fn run_startup_migrations(
    paths: &MigrationRuntimePaths,
    running_version: &str,
) -> MigrationRunReport {
    let mut report = MigrationRunReport {
        current_app_version: running_version.to_string(),
        previous_app_version: None,
        previous_schema_version: 0,
        current_schema_version: 0,
        is_first_install: false,
        upgraded_across_versions: false,
        downgrade_detected: false,
        backup_dir: None,
        steps_applied: Vec::new(),
        warnings: Vec::new(),
        error: None,
    };
    report.error = migrate(paths, &mut report).err();
    report
}

/// Read-only description of a startup blocked by newer user data, used only
/// to render recovery guidance. Never writes to the ledger, guard, or database.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileCompatibility {
    pub downgrade_detected: bool,
    pub required_version: Option<String>,
    pub source: Option<String>,
}

/// Inspect on-disk compatibility hints without opening or mutating the profile.
/// The minimum compatible version is reported only when a ledger, guard, or
/// explicit DCC Buddy compatibility error states it; an unknown floor is never guessed.
pub fn inspect_profile_compatibility(
    paths: &MigrationRuntimePaths,
    running_version: &str,
    native_error: Option<&str>,
) -> ProfileCompatibility {
    let mut required: Option<String> = None;
    let mut source: Option<String> = None;
    let mut downgrade_detected = false;
    let running = SimpleSemver::parse(running_version);

    if let Ok(raw) = fs::read_to_string(ledger_path(&paths.dcc_buddy_home)) {
        if let Ok(value) = serde_json::from_str::<serde_json::Value>(&raw) {
            for key in [
                "last_app_version",
                "lastAppVersion",
                "pending_app_version",
                "pendingAppVersion",
                "min_compatible_app_version",
                "minCompatibleAppVersion",
            ] {
                if let Some(text) = value.get(key).and_then(|v| v.as_str()) {
                    consider_profile_version_floor(
                        &running,
                        &mut required,
                        &mut source,
                        &mut downgrade_detected,
                        text,
                        "desktop-ledger",
                    );
                }
            }
            if value
                .get("schema_version")
                .or_else(|| value.get("schemaVersion"))
                .and_then(|v| v.as_u64())
                .is_some_and(|v| v > CURRENT_DISK_SCHEMA_VERSION as u64)
            {
                downgrade_detected = true;
            }
        }
    }

    let guard_path = paths.cuemesh_home.join(CUEMESH_GUARD_FILE);
    if let Ok(raw) = fs::read_to_string(&guard_path) {
        if let Ok(value) = serde_json::from_str::<serde_json::Value>(&raw) {
            for key in [
                "app_version",
                "appVersion",
                "min_compatible_app_version",
                "minCompatibleAppVersion",
            ] {
                if let Some(text) = value.get(key).and_then(|v| v.as_str()) {
                    consider_profile_version_floor(
                        &running,
                        &mut required,
                        &mut source,
                        &mut downgrade_detected,
                        text,
                        "cuemesh-guard",
                    );
                }
            }
            if value
                .get("schema_version")
                .or_else(|| value.get("schemaVersion"))
                .and_then(|v| v.as_u64())
                .is_some_and(|v| v > CURRENT_DISK_SCHEMA_VERSION as u64)
            {
                downgrade_detected = true;
            }
        }
    }

    if let Some(message) = native_error {
        let lower = message.to_ascii_lowercase();
        if lower.contains("newer")
            || lower.contains("downgrade")
            || lower.contains("cannot open this profile")
            || lower.contains("cannot open the existing dcc buddy data")
            || lower.contains("unsupported schema")
        {
            downgrade_detected = true;
        }
        for hint in extract_explicit_dcc_buddy_versions(message) {
            consider_profile_version_floor(
                &running,
                &mut required,
                &mut source,
                &mut downgrade_detected,
                &hint,
                "native-error",
            );
        }
    }

    ProfileCompatibility {
        downgrade_detected,
        required_version: required,
        source,
    }
}

fn consider_profile_version_floor(
    running: &Option<SimpleSemver>,
    required: &mut Option<String>,
    source: &mut Option<String>,
    downgrade_detected: &mut bool,
    raw_version: &str,
    candidate_source: &str,
) {
    let Some(running) = running else { return };
    let Some(parsed) = SimpleSemver::parse(raw_version) else {
        return;
    };
    if parsed > *running {
        *downgrade_detected = true;
        let outranks_current = required.as_ref().is_none_or(|current| {
            SimpleSemver::parse(current).is_none_or(|current_ver| parsed > current_ver)
        });
        if outranks_current {
            *required = Some(
                raw_version
                    .trim()
                    .trim_start_matches(['v', 'V'])
                    .to_string(),
            );
            *source = Some(candidate_source.into());
        }
    }
}

/// Extract only explicit DCC Buddy version floors from an error string so
/// unrelated SQLite, WebView, or OS versions are never misreported as required.
fn extract_explicit_dcc_buddy_versions(message: &str) -> Vec<String> {
    let mut versions = Vec::new();
    for line in message.lines() {
        let trimmed = line.trim();
        if !trimmed.is_empty()
            && !trimmed.contains(char::is_whitespace)
            && SimpleSemver::parse(trimmed).is_some()
        {
            versions.push(trimmed.trim_start_matches(['v', 'V']).to_string());
            continue;
        }
        let lower = trimmed.to_ascii_lowercase();
        for prefix in [
            "dcc buddy v",
            "dcc buddy ",
            "minimum compatible version:",
            "required version:",
            "requires version ",
            "created by version ",
        ] {
            let mut search = lower.as_str();
            let mut offset = 0usize;
            while let Some(pos) = search.find(prefix) {
                let start = offset + pos + prefix.len();
                let tail = trimmed[start..].trim_start();
                let token = tail
                    .split_whitespace()
                    .next()
                    .unwrap_or_default()
                    .trim_matches(|c: char| {
                        !c.is_ascii_alphanumeric() && c != '.' && c != '-' && c != '+'
                    });
                if !token.is_empty() && SimpleSemver::parse(token).is_some() {
                    versions.push(token.trim_start_matches(['v', 'V']).to_string());
                }
                offset = start;
                search = &lower[offset..];
            }
        }
    }
    versions
}

impl MigrationRunReport {
    pub fn ensure_ready(&self) -> Result<(), String> {
        if let Some(error) = &self.error {
            return Err(error.clone());
        }
        if self.downgrade_detected || self.current_schema_version != CURRENT_DISK_SCHEMA_VERSION {
            return Err(
                "This version cannot open the existing DCC Buddy data. Install the latest version."
                    .into(),
            );
        }
        Ok(())
    }
}

/// A CueMesh home may be shared across independent desktop ledgers. Keep
/// only the compatibility floor and in-flight owner beside the data.
#[derive(Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct CueMeshGuard {
    app_version: String,
    schema_version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    cuemesh_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pending_owner: Option<PathBuf>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pending_id: Option<String>,
}

impl CueMeshGuard {
    // Only a durable completion with the same operation ID can release
    // another profile's abandoned claim. Never modify the owner's ledger.
    fn owner_finished(&self, owner: &Path) -> bool {
        let Some(id) = self.pending_id.as_deref() else {
            return false;
        };
        if !owner.is_absolute() || id.is_empty() {
            return false;
        }
        let path = ledger_path(owner);
        if !path
            .symlink_metadata()
            .is_ok_and(|m| m.file_type().is_file())
        {
            return false;
        }
        let Some(record) = fs::read(path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<StateLedger>(&bytes).ok())
        else {
            return false;
        };
        record.migration_id.as_deref() == Some(id)
            && record.pending_app_version.is_none()
            && record.last_app_version == self.app_version
            && record.schema_version >= self.schema_version
            && sync_directory(&owner.join(LEDGER_REL_DIR)).is_ok()
    }

    fn read(path: &Path) -> Result<Option<Self>, String> {
        match fs::read(path) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map(Some)
                .map_err(|e| format!("Invalid CueMesh version guard: {e}")),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(format!("Cannot read CueMesh version guard: {e}")),
        }
    }
}

fn migrate(paths: &MigrationRuntimePaths, report: &mut MigrationRunReport) -> Result<(), String> {
    migrate_with_cuemesh_version(paths, env!("CUEMESH_EMBEDDED_VERSION"), report)
}

fn migrate_with_cuemesh_version(
    paths: &MigrationRuntimePaths,
    running_cuemesh: &str,
    report: &mut MigrationRunReport,
) -> Result<(), String> {
    let running = &report.current_app_version;
    let version = SimpleSemver::parse(running).ok_or("Invalid application version")?;
    let lpath = ledger_path(&paths.dcc_buddy_home);
    // Older Windows builds unlinked the ledger before renaming this exact temp file.
    let legacy_temp = lpath.with_extension("json.tmp");
    let recover_temp = !lpath.try_exists().map_err(|e| e.to_string())?
        && legacy_temp.try_exists().map_err(|e| e.to_string())?;
    let mut ledger: StateLedger = match fs::read(if recover_temp { &legacy_temp } else { &lpath }) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map_err(|e| format!("Cannot parse migration ledger: {e}"))?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            report.is_first_install = !has_existing_user_state(paths).map_err(|e| e.to_string())?;
            let initial = if report.is_first_install {
                running.as_str()
            } else {
                "0.1.0-legacy"
            };
            StateLedger {
                schema_version: 0,
                last_app_version: initial.to_owned(),
                first_installed_version: initial.to_owned(),
                last_migrated_at_ms: now_epoch_ms(),
                last_backup_dir: None,
                pending_app_version: None,
                pending_cuemesh_home: None,
                pending_backup_digest: None,
                pending_sidecars: false,
                migration_id: None,
                applied_migrations: Vec::new(),
            }
        }
        Err(e) => return Err(format!("Cannot read migration ledger: {e}")),
    };

    if !report.is_first_install {
        report.previous_app_version = Some(ledger.last_app_version.clone());
    }
    report.previous_schema_version = ledger.schema_version;
    report.current_schema_version = ledger.schema_version;
    report.backup_dir.clone_from(&ledger.last_backup_dir);
    let previous = SimpleSemver::parse(&ledger.last_app_version).ok_or("Invalid ledger version")?;
    let pending = ledger
        .pending_app_version
        .as_deref()
        .map(|v| SimpleSemver::parse(v).ok_or("Invalid pending version"))
        .transpose()?;
    let guard_path = paths.cuemesh_home.join(CUEMESH_GUARD_FILE);
    let mut shared = CueMeshGuard::read(&guard_path)?;
    let shared_version = shared
        .as_ref()
        .map(|g| SimpleSemver::parse(&g.app_version).ok_or("Invalid shared CueMesh version"))
        .transpose()?;
    if ledger.schema_version > CURRENT_DISK_SCHEMA_VERSION
        || shared
            .as_ref()
            .is_some_and(|g| g.schema_version > CURRENT_DISK_SCHEMA_VERSION)
        || shared_version.as_ref().is_some_and(|v| v > &version)
        || previous > version
        || pending.as_ref().is_some_and(|target| target > &version)
    {
        report.downgrade_detected = true;
        report
            .warnings
            .push("Newer DCC Buddy data detected. Startup stopped.".into());
        return Ok(());
    }
    report.upgraded_across_versions = version > previous;
    let current_cuemesh = SimpleSemver::parse(running_cuemesh);
    let previous_cuemesh = shared
        .as_ref()
        .and_then(|g| g.cuemesh_version.as_deref())
        .and_then(|raw| SimpleSemver::parse(raw).map(|parsed| (raw.to_owned(), parsed)));
    let has_cuemesh_db = database_source(paths).map_err(|e| e.to_string())?.is_some()
        || paths
            .cuemesh_home
            .join("cue.db")
            .try_exists()
            .map_err(|e| e.to_string())?;
    let cuemesh_upgraded = has_cuemesh_db
        && match (&previous_cuemesh, &current_cuemesh) {
            (Some((_, prev)), Some(cur)) => cur > prev,
            (None, _) => true,
            _ => false,
        };
    let recorded_cuemesh_version = match (&previous_cuemesh, &current_cuemesh) {
        (Some((prev_raw, prev)), Some(cur)) if prev > cur => Some(prev_raw.clone()),
        (_, Some(_)) => Some(running_cuemesh.to_owned()),
        (Some((prev_raw, _)), None) => Some(prev_raw.clone()),
        (None, None) => None,
    };
    let owner = paths
        .dcc_buddy_home
        .canonicalize()
        .map_err(|e| format!("identify desktop home: {e}"))?;
    if let Some(existing) = shared.as_mut() {
        if let Some(other) = existing
            .pending_owner
            .as_ref()
            .filter(|path| *path != &owner)
        {
            if !existing.owner_finished(other) {
                return Err(
                    "Resume the interrupted CueMesh upgrade with its original desktop profile."
                        .into(),
                );
            }
            existing.pending_owner = None;
            existing.pending_id = None;
            write_json_atomic(&guard_path, existing)?;
        }
    }
    let mut guard = CueMeshGuard {
        app_version: running.clone(),
        schema_version: CURRENT_DISK_SCHEMA_VERSION,
        cuemesh_version: recorded_cuemesh_version,
        pending_owner: None,
        pending_id: None,
    };
    if recover_temp {
        write_json_atomic(&lpath, &ledger)?;
        let _ = fs::remove_file(legacy_temp);
    }
    // Older builds could finish the desktop ledger before releasing the shared
    // owner. Clear that completed claim without advancing the shared version.
    if let Some(existing) = shared.as_mut() {
        if existing.pending_owner.is_some()
            && pending.is_none()
            && ledger.schema_version >= existing.schema_version
            && shared_version.as_ref().is_some_and(|v| previous >= *v)
        {
            existing.pending_owner = None;
            existing.pending_id = None;
            write_json_atomic(&guard_path, existing)?;
        }
    }
    if ledger.schema_version == CURRENT_DISK_SCHEMA_VERSION
        && !report.upgraded_across_versions
        && !cuemesh_upgraded
        && pending.is_none()
        && shared_version.as_ref().is_none_or(|v| v >= &version)
        && shared
            .as_ref()
            .is_none_or(|g| g.schema_version >= CURRENT_DISK_SCHEMA_VERSION)
    {
        if shared.as_ref() != Some(&guard) {
            write_json_atomic(&guard_path, &guard)?;
        } else {
            // A previous replacement may have been visible before its sync failed.
            sync_directory(&paths.cuemesh_home)
                .map_err(|e| format!("flush shared version guard: {e}"))?;
        }
        // Retry deferred maintenance independently of user-data migrations.
        if ledger.pending_sidecars {
            let mut context = StepContext::default();
            match step_2_reconcile_user_bin_sidecars(paths, running, &mut context) {
                Ok(note) if context.pending_sidecars => report.warnings.push(note),
                Err(error) => report.warnings.push(error),
                Ok(_) => {
                    ledger.pending_sidecars = false;
                    if let Err(error) = write_json_atomic(&lpath, &ledger) {
                        report
                            .warnings
                            .push(format!("Could not clear the sidecar retry flag: {error}"));
                    }
                }
            }
        }
        return Ok(());
    }

    // Persist the original snapshot reference before the first mutation. Even a failed
    // first step can be retried without rotating away the only pre-upgrade copy.
    ensure_directory(&paths.cuemesh_home).map_err(|e| format!("prepare CueMesh home: {e}"))?;
    let home = paths
        .cuemesh_home
        .canonicalize()
        .map_err(|e| format!("identify CueMesh home: {e}"))?;
    if pending.is_some() && ledger.pending_cuemesh_home.as_ref() != Some(&home) {
        return Err("The pending upgrade belongs to a different CueMesh home. Reopen the original profile to resume.".into());
    }
    // A pending desktop record alone does not reserve a shared home. If
    // interrupted between the two writes, another profile could have added
    // sessions. Snapshot those changes before proceeding with a new claim.
    let resume = pending.is_some()
        && shared.as_ref().is_some_and(|g| {
            g.pending_owner.as_ref() == Some(&owner) && g.pending_id == ledger.migration_id
        });
    if !resume && !report.is_first_install {
        let snapshot = create_pre_upgrade_backup(paths, &ledger.last_app_version, running)?;
        ledger.last_backup_dir = snapshot.map(|p| p.to_string_lossy().into_owned());
        report.backup_dir.clone_from(&ledger.last_backup_dir);
    }
    let backup = report.backup_dir.as_deref().map(Path::new);
    let digest = backup
        .map(files::snapshot_digest)
        .transpose()
        .map_err(|e| format!("Cannot verify migration backup: {e}"))?;
    if resume && digest != ledger.pending_backup_digest {
        return Err("The pending migration backup has changed. Keep the profile intact and recover a complete copy.".into());
    }
    // Commit the snapshot reference before advancing the shared floor. Both
    // records must be durable before a disk step can mutate the profile.
    if !resume || ledger.migration_id.is_none() {
        ledger.migration_id = Some(uuid::Uuid::new_v4().to_string());
    }
    ledger.pending_app_version = Some(running.clone());
    ledger.pending_cuemesh_home = Some(home);
    ledger.pending_backup_digest = digest;
    write_json_atomic(&lpath, &ledger)?;
    guard.pending_owner = Some(owner);
    guard.pending_id.clone_from(&ledger.migration_id);
    write_json_atomic(&guard_path, &guard)?;
    let mut context = StepContext {
        backup,
        pending_sidecars: ledger.pending_sidecars,
    };
    for step in MIGRATION_STEPS {
        if step.id <= ledger.schema_version {
            continue;
        }
        if step.id != ledger.schema_version + 1 {
            return Err(format!("Missing migration before step {}", step.id));
        }
        let summary = (step.apply)(paths, running, &mut context)
            .map_err(|e| format!("Migration #{} ({}) failed: {e}", step.id, step.name))?;
        let record = AppliedMigrationRecord {
            id: step.id,
            name: step.name.to_string(),
            introduced_in: step.introduced_in.to_string(),
            from_app_version: ledger.last_app_version.clone(),
            to_app_version: running.clone(),
            applied_at_ms: now_epoch_ms(),
            summary,
        };
        ledger.schema_version = step.id;
        ledger.pending_sidecars = context.pending_sidecars;
        ledger.last_migrated_at_ms = record.applied_at_ms;
        ledger.applied_migrations.push(record.clone());
        write_json_atomic(&lpath, &ledger)?;
        report.current_schema_version = step.id;
        report.steps_applied.push(record);
    }

    // Bundled versions can change independently of the data schema.
    if report.upgraded_across_versions {
        if report.previous_schema_version >= 2 {
            step_2_reconcile_user_bin_sidecars(paths, running, &mut context)?;
        }
        if report.previous_schema_version >= 3 {
            step_3_prune_orphaned_web_ui(paths, running, &mut context)?;
        }
    }

    // Keep the pending checkpoint until rotation has run so interruption retries it.
    prune_old_pre_upgrade_backups(
        &paths.dcc_buddy_home.join(BACKUPS_REL_DIR),
        MAX_PRE_UPGRADE_BACKUPS,
        backup,
    );
    ledger.last_app_version.clone_from(running);
    ledger.pending_app_version = None;
    ledger.pending_cuemesh_home = None;
    ledger.pending_backup_digest = None;
    ledger.pending_sidecars = context.pending_sidecars;
    ledger.last_migrated_at_ms = now_epoch_ms();
    // A new writer can only enter after the owner has stopped reusing its
    // pre-upgrade snapshot. The operation ID proves completion after a crash.
    write_json_atomic(&lpath, &ledger)?;
    guard.pending_owner = None;
    guard.pending_id = None;
    write_json_atomic(&guard_path, &guard)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "dcc-buddy-migration-{tag}-{}-{}",
            std::process::id(),
            now_epoch_ms()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn direct_jump_from_legacy_0_1_0_to_0_2_0_runs_all_migrations_creates_backup_and_retires_stale_sidecars(
    ) {
        let root = temp_root("jump-010-to-020");
        let dcc_home = root.join("dcc-buddy");
        let cuemesh_home = dcc_home.join("cuemesh");
        let user_bin = root.join("user-bin");
        let bundled_bin = root.join("bundled-bin");

        // Simulate an unversioned 0.1.0 installation on disk (no state-ledger.json).
        fs::create_dir_all(cuemesh_home.join("data")).unwrap();
        fs::create_dir_all(cuemesh_home.join("manifests")).unwrap();
        fs::create_dir_all(cuemesh_home.join("web-ui/assets")).unwrap();
        fs::create_dir_all(&user_bin).unwrap();
        fs::create_dir_all(&bundled_bin).unwrap();

        let db = rusqlite::Connection::open(cuemesh_home.join("data/cuemesh.db")).unwrap();
        db.execute_batch(
            "PRAGMA journal_mode=WAL; CREATE TABLE prefs(v); INSERT INTO prefs VALUES(17);",
        )
        .unwrap();
        assert!(cuemesh_home.join("data/cuemesh.db-wal").is_file());
        fs::write(cuemesh_home.join("manifests/default.json"), b"{\"v\":1}").unwrap();
        fs::write(
            cuemesh_home.join("web-ui/.desktop-web-stamp"),
            "dcc-buddy-0.1.0-abc",
        )
        .unwrap();
        fs::write(cuemesh_home.join("web-ui/assets/old-chunk.js"), b"old").unwrap();

        // Simulate an older user-bin sidecar override (0.10.0) shadowed against newer bundled 0.22.5.
        let srv_name = exe_name_for_platform("dcc-mcp-server");
        fs::write(user_bin.join(&srv_name), b"old-sidecar").unwrap();
        fs::write(user_bin.join("dcc-mcp-server.version"), "0.10.0").unwrap();
        fs::write(bundled_bin.join(&srv_name), b"new-bundled-sidecar").unwrap();

        let pins = serde_json::json!({
            "binaries": [{ "name": "dcc-mcp-server", "releaseTag": "v0.22.5" }]
        })
        .to_string();

        let paths = MigrationRuntimePaths {
            dcc_buddy_home: dcc_home.clone(),
            cuemesh_home: cuemesh_home.clone(),
            legacy_cuemesh_home: None,
            user_bin_dir: Some(user_bin.clone()),
            bundled_bin_dir: Some(bundled_bin.clone()),
            sidecar_pins_json: Some(pins),
        };

        let report = run_startup_migrations(&paths, "0.2.0");
        assert!(
            report.error.is_none(),
            "unexpected error: {:?}",
            report.error
        );
        assert!(!report.is_first_install);
        assert!(report.upgraded_across_versions);
        assert!(!report.downgrade_detected);
        assert_eq!(report.previous_schema_version, 0);
        assert_eq!(report.current_schema_version, CURRENT_DISK_SCHEMA_VERSION);
        assert_eq!(report.steps_applied.len(), MIGRATION_STEPS.len());

        // Pre-upgrade backup must preserve original 0.1.0 SQLite DB.
        let bdir = PathBuf::from(report.backup_dir.expect("backup dir should exist"));
        let snapshot = rusqlite::Connection::open(bdir.join("cuemesh-data/cuemesh.db")).unwrap();
        assert_eq!(
            snapshot
                .query_row("SELECT v FROM prefs", [], |row| row.get::<_, i32>(0))
                .unwrap(),
            17
        );
        drop(snapshot);
        drop(db);
        assert!(!user_bin.join(&srv_name).exists());
        assert!(dcc_home
            .join("backups/retired-sidecars/0.2.0")
            .join(&srv_name)
            .is_file());
        assert!(!cuemesh_home.join("web-ui").exists());

        // Second boot on 0.2.0 must be completely idempotent (0 migrations, 0 new backups).
        let second = run_startup_migrations(&paths, "0.2.0");
        assert!(second.steps_applied.is_empty());
        assert!(!second.upgraded_across_versions);
        assert_eq!(second.current_schema_version, CURRENT_DISK_SCHEMA_VERSION);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn failed_backup_or_invalid_ledger_blocks_changes() {
        let root = tempfile::tempdir().unwrap();
        let paths = fixture(root.path());
        fs::create_dir_all(paths.cuemesh_home.join("data")).unwrap();
        fs::write(paths.cuemesh_home.join("data/cuemesh.db"), b"original").unwrap();
        fs::write(root.path().join("backups"), b"blocked").unwrap();
        let ledger = ledger_path(root.path());
        assert!(run_startup_migrations(&paths, "0.2.0").error.is_some());
        assert!(!ledger.exists());
        assert!(!paths.cuemesh_home.join("workspace").exists());

        fs::remove_file(root.path().join("backups")).unwrap();
        fs::create_dir_all(ledger.parent().unwrap()).unwrap();
        fs::write(&ledger, "{truncated").unwrap();
        assert!(run_startup_migrations(&paths, "0.2.0").error.is_some());
        assert_eq!(fs::read_to_string(ledger).unwrap(), "{truncated");
        assert!(!root.path().join("backups").exists());
    }

    fn fixture(root: &Path) -> MigrationRuntimePaths {
        MigrationRuntimePaths {
            dcc_buddy_home: root.into(),
            cuemesh_home: root.join("cuemesh"),
            legacy_cuemesh_home: None,
            user_bin_dir: None,
            bundled_bin_dir: None,
            sidecar_pins_json: None,
        }
    }

    #[test]
    fn interrupted_upgrade_reuses_original_backup_and_resumes_at_failed_step() {
        let root = tempfile::tempdir().unwrap();
        let mut paths = fixture(root.path());
        paths.user_bin_dir = Some(root.path().to_owned());
        paths.sidecar_pins_json = Some("invalid pins".into());
        fs::write(root.path().join("settings.json"), b"original").unwrap();
        let first = run_startup_migrations(&paths, "0.2.0");
        assert!(first.error.is_some());
        assert_eq!(first.current_schema_version, 1);
        let snapshot = PathBuf::from(first.backup_dir.unwrap());
        assert_eq!(
            fs::read(snapshot.join("settings.json")).unwrap(),
            b"original"
        );
        assert!(run_startup_migrations(&paths, "0.1.9").downgrade_detected);
        paths.sidecar_pins_json = None;
        let resumed = run_startup_migrations(&paths, "0.2.0");
        assert_eq!(resumed.steps_applied[0].id, 2);
        assert_eq!(resumed.backup_dir.as_deref(), snapshot.to_str());
        let ledger = ledger_path(root.path());
        let before = fs::read(&ledger).unwrap();
        assert!(run_startup_migrations(&paths, "0.1.9").downgrade_detected);
        assert_eq!(fs::read(&ledger).unwrap(), before);
        assert!(run_startup_migrations(&paths, "0.2.0")
            .steps_applied
            .is_empty());
        assert_eq!(fs::read(ledger).unwrap(), before);
    }

    #[test]
    fn imports_legacy_wal_without_modifying_the_source_and_recovers_windows_checkpoint() {
        let root = tempfile::tempdir().unwrap();
        let mut paths = fixture(root.path());
        let legacy = root.path().join("legacy");
        fs::create_dir_all(legacy.join("data")).unwrap();
        let source = rusqlite::Connection::open(legacy.join("data/cuemesh.db")).unwrap();
        source
            .execute_batch(
                "PRAGMA journal_mode=WAL; CREATE TABLE prefs(v); INSERT INTO prefs VALUES(42);",
            )
            .unwrap();
        paths.legacy_cuemesh_home = Some(legacy);
        let report = run_startup_migrations(&paths, "0.2.0");
        report.ensure_ready().unwrap();
        let imported =
            rusqlite::Connection::open(paths.cuemesh_home.join("data/cuemesh.db")).unwrap();
        for db in [&source, &imported] {
            assert_eq!(
                db.query_row("SELECT v FROM prefs", [], |row| row.get::<_, i32>(0))
                    .unwrap(),
                42
            );
        }
        let ledger = ledger_path(root.path());
        let temp = ledger.with_extension("json.tmp");
        fs::rename(&ledger, &temp).unwrap();
        assert!(run_startup_migrations(&paths, "0.1.8")
            .ensure_ready()
            .is_err());
        assert!(temp.is_file());
        let recovered = run_startup_migrations(&paths, "0.2.0");
        recovered.ensure_ready().unwrap();
        assert!(recovered.steps_applied.is_empty());
        assert_eq!(recovered.backup_dir, report.backup_dir);
        assert!(ledger.is_file());
    }

    #[test]
    fn failed_copy_or_checkpoint_never_marks_data_ready() {
        let root = tempfile::tempdir().unwrap();
        let paths = fixture(root.path());
        fs::create_dir_all(paths.cuemesh_home.join("data")).unwrap();
        fs::write(
            paths.cuemesh_home.join("data/cuemesh.db"),
            b"not a database",
        )
        .unwrap();
        assert!(run_startup_migrations(&paths, "0.2.0")
            .ensure_ready()
            .is_err());
        assert!(!ledger_path(root.path()).exists());
        assert_eq!(
            fs::read_dir(root.path().join("backups")).unwrap().count(),
            0
        );
        fs::remove_file(paths.cuemesh_home.join("data/cuemesh.db")).unwrap();
        fs::write(root.path().join(LEDGER_REL_DIR), b"blocked").unwrap();
        assert!(run_startup_migrations(&paths, "0.2.0")
            .ensure_ready()
            .is_err());
        assert!(!paths.cuemesh_home.join("workspace").exists());
    }

    #[test]
    fn migration_preserves_unowned_files() {
        let root = tempfile::tempdir().unwrap();
        let paths = fixture(root.path());
        for file in ["data/customer.json.tmp", "web-ui/user.html"] {
            let path = paths.cuemesh_home.join(file);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, b"user").unwrap();
        }
        assert!(run_startup_migrations(&paths, "0.2.0").error.is_none());
        for file in ["data/customer.json.tmp", "web-ui/user.html"] {
            assert_eq!(fs::read(paths.cuemesh_home.join(file)).unwrap(), b"user");
        }
    }

    #[test]
    fn retry_refuses_a_different_cuemesh_home_or_a_damaged_snapshot() {
        let root = tempfile::tempdir().unwrap();
        let paths = fixture(root.path());
        fs::create_dir_all(paths.cuemesh_home.join("data")).unwrap();
        let live = paths.cuemesh_home.join("data/cuemesh.db");
        rusqlite::Connection::open(&live)
            .unwrap()
            .execute_batch("CREATE TABLE sessions(id); INSERT INTO sessions VALUES(7);")
            .unwrap();
        let blocker = paths.cuemesh_home.join("workspace");
        fs::write(&blocker, b"blocked").unwrap();
        let failed = run_startup_migrations(&paths, "0.2.0");
        assert!(failed.error.is_some());
        assert_eq!(failed.current_schema_version, 0);
        let snapshot = PathBuf::from(failed.backup_dir.unwrap()).join("cuemesh-data/cuemesh.db");
        let ledger = ledger_path(root.path());
        let before = fs::read(&ledger).unwrap();
        fs::remove_file(blocker).unwrap();
        let mut other = paths.clone();
        other.cuemesh_home = root.path().join("new-home");
        assert!(open_profile(&other, "0.2.0").is_err());
        assert!(!other.cuemesh_home.join("data/cuemesh.db").exists());
        let saved = fs::read(&snapshot).unwrap();
        fs::write(&snapshot, vec![0; saved.len()]).unwrap();
        assert!(open_profile(&paths, "0.2.0").is_err());
        fs::remove_file(&snapshot).unwrap();
        assert!(open_profile(&paths, "0.2.0").is_err());
        assert_eq!(fs::read(&ledger).unwrap(), before);
        fs::write(&snapshot, saved).unwrap();
        assert!(open_profile(&paths, "0.2.0").is_ok());
    }

    #[test]
    fn equivalent_homes_share_one_lock_and_distinct_ledgers_respect_the_cuemesh_floor() {
        let root = tempfile::tempdir().unwrap();
        let mut paths = fixture(root.path());
        fs::create_dir(root.path().join("alias")).unwrap();
        paths.cuemesh_home = root.path().join("alias").join("..");
        #[cfg(unix)]
        {
            let link = root.path().join("link");
            std::os::unix::fs::symlink(root.path(), &link).unwrap();
            paths.cuemesh_home = link;
        }
        let (lease, _) = open_profile(&paths, "0.2.0").unwrap();
        let other_root = tempfile::tempdir().unwrap();
        let mut other = fixture(other_root.path());
        other.cuemesh_home = root.path().into();
        assert!(open_profile(&other, "0.3.0").is_err());
        drop(lease);
        assert!(open_profile(&other, "0.1.10").is_err());
        assert!(!ledger_path(other_root.path()).exists());
        drop(open_profile(&other, "0.3.0").unwrap());
        assert!(open_profile(&paths, "0.2.0").is_err());
        assert!(open_profile(&paths, "0.3.0").is_ok());
    }

    #[test]
    fn isolated_restore_keeps_the_shared_version_floor_even_with_an_older_desktop_ledger() {
        let first = tempfile::tempdir().unwrap();
        let second = tempfile::tempdir().unwrap();
        let restored = tempfile::tempdir().unwrap();
        let paths = fixture(first.path());
        let mut other = fixture(second.path());
        other.cuemesh_home.clone_from(&paths.cuemesh_home);
        drop(open_profile(&paths, "0.1.14").unwrap());
        let db = paths.cuemesh_home.join("data/cuemesh.db");
        rusqlite::Connection::open(db)
            .unwrap()
            .execute_batch("CREATE TABLE sessions(id);")
            .unwrap();
        drop(open_profile(&other, "0.2.0").unwrap());
        let (_, report) = open_profile(&paths, "0.3.0").unwrap();
        let snapshot = PathBuf::from(report.backup_dir.unwrap());
        let copy = fixture(restored.path());
        fs::create_dir_all(copy.cuemesh_home.join("data")).unwrap();
        fs::create_dir_all(restored.path().join(LEDGER_REL_DIR)).unwrap();
        fs::copy(
            snapshot.join(LEDGER_FILE_NAME),
            ledger_path(restored.path()),
        )
        .unwrap();
        fs::copy(
            snapshot.join("cuemesh-data/cuemesh.db"),
            copy.cuemesh_home.join("data/cuemesh.db"),
        )
        .unwrap();
        fs::copy(
            snapshot.join("cuemesh-data").join(CUEMESH_GUARD_FILE),
            copy.cuemesh_home.join(CUEMESH_GUARD_FILE),
        )
        .unwrap();
        assert!(open_profile(&copy, "0.1.14").is_err());
        assert!(open_profile(&copy, "0.2.0").is_ok());
    }

    #[test]
    #[cfg(unix)]
    fn linked_preferences_are_backed_up_as_independent_regular_files() {
        let root = tempfile::tempdir().unwrap();
        let paths = fixture(root.path());
        let target = root.path().join("shared-settings");
        fs::write(&target, b"original").unwrap();
        std::os::unix::fs::symlink(&target, root.path().join("feed-preferences.json")).unwrap();
        std::os::unix::fs::symlink(
            root.path().join("missing"),
            root.path().join("dangling.json"),
        )
        .unwrap();
        let (_, report) = open_profile(&paths, "0.2.0").unwrap();
        let backup = PathBuf::from(report.backup_dir.unwrap());
        assert!(!backup.join("dangling.json").exists());
        let copy = backup.join("feed-preferences.json");
        fs::write(target, b"changed").unwrap();
        assert!(!copy.is_symlink());
        assert_eq!(fs::read(copy).unwrap(), b"original");
    }

    #[test]
    fn pending_retry_republishes_both_records_before_retrying_the_first_step() {
        let root = tempfile::tempdir().unwrap();
        let paths = fixture(root.path());
        fs::create_dir_all(&paths.cuemesh_home).unwrap();
        fs::write(paths.cuemesh_home.join("workspace"), b"blocked").unwrap();
        assert!(open_profile(&paths, "0.2.0").is_err());
        let ledger = ledger_path(root.path());
        let guard = paths.cuemesh_home.join(CUEMESH_GUARD_FILE);
        let prior_ledger = root.path().join("prior-ledger");
        let prior_guard = root.path().join("prior-guard");
        fs::hard_link(&ledger, &prior_ledger).unwrap();
        fs::hard_link(&guard, &prior_guard).unwrap();
        assert!(open_profile(&paths, "0.2.0").is_err());
        // Old file handles must no longer reference either live checkpoint.
        fs::write(prior_ledger, b"old").unwrap();
        fs::write(prior_guard, b"old").unwrap();
        assert!(CueMeshGuard::read(&guard)
            .unwrap()
            .unwrap()
            .pending_owner
            .is_some());
        let pending: StateLedger = serde_json::from_slice(&fs::read(ledger).unwrap()).unwrap();
        assert_eq!(pending.pending_app_version.as_deref(), Some("0.2.0"));
    }

    #[test]
    fn an_interrupted_finalization_does_not_export_a_live_owner_to_recovery() {
        let root = tempfile::tempdir().unwrap();
        let paths = fixture(root.path());
        drop(open_profile(&paths, "0.2.0").unwrap());
        let guard_path = paths.cuemesh_home.join(CUEMESH_GUARD_FILE);
        let mut prior = CueMeshGuard::read(&guard_path).unwrap().unwrap();
        prior.pending_owner = Some(root.path().canonicalize().unwrap());
        write_json_atomic(&guard_path, &prior).unwrap();
        let (_, report) = open_profile(&paths, "0.3.0").unwrap();
        let saved = PathBuf::from(report.backup_dir.unwrap())
            .join("cuemesh-data")
            .join(CUEMESH_GUARD_FILE);
        let floor = CueMeshGuard::read(&saved).unwrap().unwrap();
        assert_eq!(floor.app_version, "0.2.0");
        assert_eq!(floor.schema_version, CURRENT_DISK_SCHEMA_VERSION);
        assert!(floor.pending_owner.is_none());
    }

    #[test]
    fn a_failed_runtime_update_leaves_retirement_for_the_next_same_version_launch() {
        let root = tempfile::tempdir().unwrap();
        let mut paths = fixture(root.path());
        let user = root.path().join("user");
        let bundled = root.path().join("bundle");
        fs::create_dir(&bundled).unwrap();
        let lease = claim_sidecar_directory(&user).unwrap();
        let name = exe_name_for_platform("tool");
        fs::write(bundled.join(&name), b"new").unwrap();
        fs::write(user.join(&name), b"old").unwrap();
        fs::write(user.join("tool.version"), "0.1.0").unwrap();
        paths.user_bin_dir = Some(user.clone());
        paths.bundled_bin_dir = Some(bundled);
        paths.sidecar_pins_json =
            Some(r#"{"binaries":[{"name":"tool","releaseTag":"0.2.0"}]}"#.into());
        drop(open_profile(&paths, "0.2.0").unwrap());
        let ledger = ledger_path(root.path());
        let pending = fs::read(&ledger).unwrap();
        assert!(
            serde_json::from_slice::<StateLedger>(&pending)
                .unwrap()
                .pending_sidecars
        );
        drop(lease);
        let lock = user.join(".dcc-buddy-sidecars.lock");
        fs::remove_file(&lock).unwrap();
        fs::create_dir(&lock).unwrap();
        drop(open_profile(&paths, "0.2.0").unwrap());
        assert_eq!(fs::read(&ledger).unwrap(), pending);
        assert!(user.join(&name).is_file());
        fs::remove_dir(lock).unwrap();
        // An unreadable stamp must not turn deferred work into a successful check.
        fs::write(user.join("tool.version"), [0xff]).unwrap();
        drop(open_profile(&paths, "0.2.0").unwrap());
        assert_eq!(fs::read(&ledger).unwrap(), pending);
        assert!(user.join(&name).is_file());
        fs::write(user.join("tool.version"), "0.1.0").unwrap();
        let (_, report) = open_profile(&paths, "0.2.0").unwrap();
        assert!(report.steps_applied.is_empty());
        assert!(!user.join(&name).exists());
        assert_eq!(
            fs::read(
                root.path()
                    .join("backups/retired-sidecars/0.2.0")
                    .join(name)
            )
            .unwrap(),
            b"old"
        );
        let ready = fs::read(&ledger).unwrap();
        assert!(
            !serde_json::from_slice::<StateLedger>(&ready)
                .unwrap()
                .pending_sidecars
        );
        drop(open_profile(&paths, "0.2.0").unwrap());
        assert_eq!(fs::read(ledger).unwrap(), ready);
    }

    #[test]
    fn interrupted_shared_publication_rechecks_sessions_written_by_another_profile() {
        let first = tempfile::tempdir().unwrap();
        let second = tempfile::tempdir().unwrap();
        let a = fixture(first.path());
        let mut b = fixture(second.path());
        b.cuemesh_home.clone_from(&a.cuemesh_home);
        drop(open_profile(&a, "0.2.0").unwrap());
        let db_path = a.cuemesh_home.join("data/cuemesh.db");
        let db = rusqlite::Connection::open(&db_path).unwrap();
        db.execute_batch("CREATE TABLE sessions(id); INSERT INTO sessions VALUES(1);")
            .unwrap();
        // A stopped after committing intent but before acquiring a shared claim.
        let lpath = ledger_path(first.path());
        let mut record: StateLedger = serde_json::from_slice(&fs::read(&lpath).unwrap()).unwrap();
        let early = create_pre_upgrade_backup(&a, "0.2.0", "0.3.0")
            .unwrap()
            .unwrap();
        record.migration_id = Some(uuid::Uuid::new_v4().to_string());
        record.pending_app_version = Some("0.3.0".into());
        record.pending_cuemesh_home = Some(a.cuemesh_home.canonicalize().unwrap());
        record.pending_backup_digest = Some(files::snapshot_digest(&early).unwrap());
        record.last_backup_dir = Some(early.to_string_lossy().into_owned());
        write_json_atomic(&lpath, &record).unwrap();
        drop(open_profile(&b, "0.3.0").unwrap());
        db.execute_batch("INSERT INTO sessions VALUES(2);").unwrap();
        drop(db);
        let (_, report) = open_profile(&a, "0.4.0").unwrap();
        let saved = PathBuf::from(report.backup_dir.unwrap());
        assert_ne!(saved, early);
        let snapshot = rusqlite::Connection::open_with_flags(
            saved.join("cuemesh-data/cuemesh.db"),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .unwrap();
        assert_eq!(
            snapshot
                .query_row("SELECT COUNT(*) FROM sessions", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            2
        );
        let recovery: StateLedger =
            serde_json::from_slice(&fs::read(saved.join(LEDGER_FILE_NAME)).unwrap()).unwrap();
        assert!(recovery.pending_app_version.is_none());
    }

    #[test]
    fn another_profile_can_release_only_a_provably_completed_shared_claim() {
        let first = tempfile::tempdir().unwrap();
        let second = tempfile::tempdir().unwrap();
        let a = fixture(first.path());
        let mut b = fixture(second.path());
        b.cuemesh_home.clone_from(&a.cuemesh_home);
        drop(open_profile(&a, "0.3.0").unwrap());
        let owner_path = ledger_path(first.path());
        let original = fs::read(&owner_path).unwrap();
        let mut record: StateLedger = serde_json::from_slice(&original).unwrap();
        let path = a.cuemesh_home.join(CUEMESH_GUARD_FILE);
        let mut guard = CueMeshGuard::read(&path).unwrap().unwrap();
        guard.pending_owner = Some(first.path().canonicalize().unwrap());
        guard.pending_id = Some("unrelated-operation".into());
        write_json_atomic(&path, &guard).unwrap();
        assert!(open_profile(&b, "0.3.0").is_err());
        guard.pending_id.clone_from(&record.migration_id);
        write_json_atomic(&path, &guard).unwrap();
        record.pending_app_version = Some("0.3.0".into());
        write_json_atomic(&owner_path, &record).unwrap();
        assert!(open_profile(&b, "0.3.0").is_err());
        fs::write(&owner_path, &original).unwrap();
        drop(open_profile(&b, "0.3.0").unwrap());
        assert_eq!(fs::read(&owner_path).unwrap(), original);
        assert!(CueMeshGuard::read(&path)
            .unwrap()
            .unwrap()
            .pending_owner
            .is_none());
    }

    #[cfg(windows)]
    #[test]
    fn failure_to_clear_optional_maintenance_does_not_block_readiness() {
        use std::os::windows::fs::OpenOptionsExt;
        let root = tempfile::tempdir().unwrap();
        let paths = fixture(root.path());
        drop(open_profile(&paths, "0.2.0").unwrap());
        let path = ledger_path(root.path());
        let mut ledger: StateLedger = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        ledger.pending_sidecars = true;
        write_json_atomic(&path, &ledger).unwrap();
        let locked = fs::File::options()
            .read(true)
            .share_mode(1)
            .open(&path)
            .unwrap();
        let (_, report) = open_profile(&paths, "0.2.0").unwrap();
        assert!(!report.warnings.is_empty());
        assert!(
            serde_json::from_slice::<StateLedger>(&fs::read(&path).unwrap())
                .unwrap()
                .pending_sidecars
        );
        drop(locked);
        drop(open_profile(&paths, "0.2.0").unwrap());
        assert!(
            !serde_json::from_slice::<StateLedger>(&fs::read(path).unwrap())
                .unwrap()
                .pending_sidecars
        );
    }

    #[test]
    fn rotation_understands_ambiguous_legacy_names_and_pins_aliases() {
        let root = tempfile::tempdir().unwrap();
        let paths = fixture(root.path());
        let active =
            create_pre_upgrade_backup(&paths, "0.1.0-alpha-to-beta", "0.2.0+from-to-build")
                .unwrap()
                .unwrap();
        let backups = active.parent().unwrap();
        assert!(active
            .file_name()
            .unwrap()
            .to_string_lossy()
            .contains("~to~"));
        let legacy =
            backups.join("pre-upgrade-0.1.1-alpha-to-beta-to-0.2.0-from-to-next-9999999999999");
        fs::create_dir(&legacy).unwrap();
        let alternate = backups.join("alias");
        fs::create_dir(&alternate).unwrap();
        prune_old_pre_upgrade_backups(backups, 1, Some(&backups.join("missing")));
        assert!(legacy.is_dir() && active.is_dir());
        let alias = alternate.join("..").join(active.file_name().unwrap());
        prune_old_pre_upgrade_backups(backups, 1, Some(&alias));
        assert!(active.is_dir() && !legacy.exists());
        assert!(alternate.is_dir());
    }

    #[test]
    fn an_interrupted_shared_upgrade_requires_the_original_owner() {
        let root = tempfile::tempdir().unwrap();
        let paths = fixture(root.path());
        fs::create_dir_all(&paths.cuemesh_home).unwrap();
        let blocker = paths.cuemesh_home.join("workspace");
        fs::write(&blocker, "blocked").unwrap();
        assert!(open_profile(&paths, "0.2.0").is_err());
        fs::remove_file(&blocker).unwrap();
        let other_root = tempfile::tempdir().unwrap();
        let mut other = fixture(other_root.path());
        other.cuemesh_home.clone_from(&paths.cuemesh_home);
        assert!(open_profile(&other, "0.2.0").is_err());
        drop(open_profile(&paths, "0.2.0").unwrap());
        assert!(open_profile(&other, "0.2.0").is_ok());
    }

    #[test]
    fn retirement_cannot_remove_an_override_while_runtime_update_owns_the_bin_directory() {
        let root = tempfile::tempdir().unwrap();
        let mut paths = fixture(root.path());
        let user = root.path().join("user");
        let bundled = root.path().join("bundled");
        fs::create_dir(&bundled).unwrap();
        let lock = claim_sidecar_directory(&user).unwrap();
        let name = exe_name_for_platform("tool");
        fs::write(bundled.join(&name), b"bundled").unwrap();
        fs::write(user.join(&name), b"current").unwrap();
        let stamp = user.join("tool.version");
        fs::write(&stamp, "0.1.0").unwrap();
        paths.user_bin_dir = Some(user.clone());
        paths.bundled_bin_dir = Some(bundled);
        paths.sidecar_pins_json =
            Some(r#"{"binaries":[{"name":"tool","releaseTag":"0.2.0"}]}"#.into());
        let (_, report) = open_profile(&paths, "0.2.0").unwrap();
        assert!(report.steps_applied[1].summary.contains("runtime update"));
        assert_eq!(fs::read(user.join(&name)).unwrap(), b"current");
        fs::write(user.join(&name), b"successor").unwrap();
        fs::File::options()
            .write(true)
            .open(&stamp)
            .unwrap()
            .set_modified(UNIX_EPOCH)
            .unwrap();
        drop(lock);
        drop(open_profile(&paths, "0.2.0").unwrap());
        assert_eq!(fs::read(user.join(name)).unwrap(), b"successor");
    }

    #[cfg(windows)]
    #[test]
    fn a_locked_web_cache_does_not_block_the_desktop() {
        use std::os::windows::fs::OpenOptionsExt;
        let root = tempfile::tempdir().unwrap();
        let paths = fixture(root.path());
        drop(open_profile(&paths, "0.1.10").unwrap());
        let cache = paths.cuemesh_home.join("web-ui");
        fs::create_dir(&cache).unwrap();
        fs::write(cache.join(".desktop-web-stamp"), "dcc-buddy-0.1.10-stale").unwrap();
        fs::write(cache.join("index.html"), b"stale").unwrap();
        let _locked = fs::File::options()
            .read(true)
            .share_mode(0)
            .open(cache.join("index.html"))
            .unwrap();
        assert!(open_profile(&paths, "0.1.14").is_ok());
    }

    #[test]
    fn profile_ownership_covers_shared_desktop_or_cuemesh_paths_until_release() {
        let root = tempfile::tempdir().unwrap();
        let first = fixture(root.path());
        let (lease, _) = open_profile(&first, "0.2.0").unwrap();
        let before = fs::read(ledger_path(root.path())).unwrap();
        assert!(open_profile(&first, "0.3.0").is_err());
        let mut second = fixture(&root.path().join("other"));
        second.cuemesh_home.clone_from(&first.cuemesh_home);
        assert!(open_profile(&second, "0.3.0").is_err());
        assert_eq!(fs::read(ledger_path(root.path())).unwrap(), before);
        assert!(!ledger_path(&second.dcc_buddy_home).exists());
        drop(lease);
        assert!(open_profile(&first, "0.2.0").is_ok());
    }

    #[test]
    fn portable_wal_snapshot_is_distinct_from_the_embedded_database() {
        let root = tempfile::tempdir().unwrap();
        let paths = fixture(root.path());
        fs::create_dir_all(&paths.cuemesh_home).unwrap();
        let portable = rusqlite::Connection::open(paths.cuemesh_home.join("cue.db")).unwrap();
        portable.execute_batch("PRAGMA journal_mode=WAL; CREATE TABLE sessions(id); INSERT INTO sessions VALUES(77);").unwrap();
        let (_, report) = open_profile(&paths, "0.1.14").unwrap();
        assert!(!report.is_first_install);
        let backup = PathBuf::from(report.backup_dir.unwrap()).join("cuemesh-data");
        let db = rusqlite::Connection::open_with_flags(
            backup.join("cue.db"),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .unwrap();
        assert_eq!(
            db.query_row("SELECT id FROM sessions", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            77
        );
        assert!(!paths.cuemesh_home.join("data/cuemesh.db").exists());
        fs::copy(
            backup.join("cue.db"),
            paths.cuemesh_home.join("data/cuemesh.db"),
        )
        .unwrap();
        let (_, next) = open_profile(&paths, "0.2.0").unwrap();
        let backup = PathBuf::from(next.backup_dir.unwrap()).join("cuemesh-data");
        assert!(backup.join("cue.db").is_file());
        assert!(backup.join("cuemesh.db").is_file());
    }

    #[test]
    fn rotation_recognizes_encoded_builds_and_preserves_unrelated_directories() {
        let root = tempfile::tempdir().unwrap();
        let name = sanitize_version_token("0.2.0+build.13");
        let old = root
            .path()
            .join(format!("{PRE_UPGRADE_PREFIX}0.1.0-to-{name}-1"));
        let recent = root
            .path()
            .join(format!("{PRE_UPGRADE_PREFIX}{name}-to-0.3.0-2"));
        let custom = root
            .path()
            .join(format!("{PRE_UPGRADE_PREFIX}my-notes-to-0.3.0-1"));
        for dir in [&old, &recent, &custom] {
            fs::create_dir(dir).unwrap();
        }
        prune_old_pre_upgrade_backups(root.path(), 1, None);
        assert!(!old.exists());
        assert!(recent.exists() && custom.exists());
    }

    #[test]
    fn prerelease_upgrades_use_semver_for_completed_and_interrupted_launches() {
        let root = tempfile::tempdir().unwrap();
        let paths = fixture(root.path());
        run_startup_migrations(&paths, "0.2.0-rc.9")
            .ensure_ready()
            .unwrap();
        run_startup_migrations(&paths, "0.2.0-rc.10")
            .ensure_ready()
            .unwrap();
        let path = ledger_path(root.path());
        let before = fs::read(&path).unwrap();
        assert!(run_startup_migrations(&paths, "0.2.0-rc.9").downgrade_detected);
        run_startup_migrations(&paths, "0.2.0-rc.10+rebuild")
            .ensure_ready()
            .unwrap();
        assert_eq!(fs::read(&path).unwrap(), before);

        let mut ledger: StateLedger = serde_json::from_slice(&before).unwrap();
        ledger.last_app_version = "0.2.0-rc.8".into();
        ledger.pending_app_version = Some("0.2.0-rc.10".into());
        ledger.pending_cuemesh_home = Some(paths.cuemesh_home.canonicalize().unwrap());
        ledger.pending_backup_digest = ledger
            .last_backup_dir
            .as_deref()
            .map(Path::new)
            .map(files::snapshot_digest)
            .transpose()
            .unwrap();
        write_json_atomic(&path, &ledger).unwrap();
        assert!(run_startup_migrations(&paths, "0.2.0-rc.9").downgrade_detected);
        run_startup_migrations(&paths, "0.2.0")
            .ensure_ready()
            .unwrap();
        let ordered = [
            "alpha",
            "alpha.1",
            "alpha.10",
            "alpha.100000000000000000000",
            "alpha.beta",
            "beta",
            "rc.1",
        ];
        for pair in ordered.windows(2) {
            let parse = |id| SimpleSemver::parse(&format!("1.0.0-{id}")).unwrap();
            assert!(parse(pair[0]) < parse(pair[1]));
        }
    }

    #[test]
    fn upgrade_downgrade_and_reopen_preserve_new_sessions_and_settings() {
        let root = tempfile::tempdir().unwrap();
        let paths = fixture(root.path());
        let data = paths.cuemesh_home.join("data");
        fs::create_dir_all(&data).unwrap();
        let db_path = data.join("cuemesh.db");
        let settings = root.path().join("settings.json");
        let db = rusqlite::Connection::open(&db_path).unwrap();
        db.execute_batch("CREATE TABLE sessions(id TEXT); INSERT INTO sessions VALUES('old');")
            .unwrap();
        drop(db);
        fs::write(&settings, r#"{"value":"old"}"#).unwrap();
        let upgraded = run_startup_migrations(&paths, "0.2.0");
        upgraded.ensure_ready().unwrap();
        let backup = PathBuf::from(upgraded.backup_dir.unwrap());
        let db = rusqlite::Connection::open(&db_path).unwrap();
        db.execute("INSERT INTO sessions VALUES('new')", [])
            .unwrap();
        drop(db);
        fs::write(&settings, r#"{"value":"new"}"#).unwrap();
        let ledger = ledger_path(root.path());
        let before = fs::read(&ledger).unwrap();
        let db_before = fs::read(&db_path).unwrap();
        let older = run_startup_migrations(&paths, "0.1.10");
        assert_eq!(older.previous_schema_version, CURRENT_DISK_SCHEMA_VERSION);
        assert!(older.downgrade_detected && older.ensure_ready().is_err());
        assert_eq!(fs::read(&ledger).unwrap(), before);
        assert_eq!(fs::read(&db_path).unwrap(), db_before);
        let reopened = run_startup_migrations(&paths, "0.2.0");
        reopened.ensure_ready().unwrap();
        assert!(reopened.steps_applied.is_empty());
        assert_eq!(fs::read(ledger).unwrap(), before);
        assert_eq!(fs::read_to_string(&settings).unwrap(), r#"{"value":"new"}"#);
        assert_eq!(
            fs::read_to_string(backup.join("settings.json")).unwrap(),
            r#"{"value":"old"}"#
        );
        for (path, expected) in [(db_path, 2), (backup.join("cuemesh-data/cuemesh.db"), 1)] {
            let db = rusqlite::Connection::open_with_flags(
                path,
                rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
            )
            .unwrap();
            assert_eq!(
                db.query_row("SELECT COUNT(*) FROM sessions", [], |row| row
                    .get::<_, i32>(0))
                    .unwrap(),
                expected
            );
        }
    }

    #[test]
    fn windows_installers_and_the_updater_disallow_in_place_downgrades() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(config["bundle"]["windows"]["allowDowngrades"], false);
        assert_ne!(config["plugins"]["updater"]["allowDowngrades"], true);
    }

    #[test]
    fn downgrade_guard_preserves_newer_ledger_without_mutating_state() {
        let root = temp_root("downgrade-guard");
        let dcc_home = root.join("dcc-buddy");
        let cuemesh_home = dcc_home.join("cuemesh");
        fs::create_dir_all(dcc_home.join(LEDGER_REL_DIR)).unwrap();

        let future_ledger = StateLedger {
            schema_version: CURRENT_DISK_SCHEMA_VERSION + 10,
            last_app_version: "0.2.0".to_string(),
            first_installed_version: "0.1.0".to_string(),
            last_migrated_at_ms: 12345,
            last_backup_dir: None,
            pending_app_version: None,
            pending_cuemesh_home: None,
            pending_backup_digest: None,
            pending_sidecars: false,
            migration_id: None,
            applied_migrations: Vec::new(),
        };
        write_json_atomic(&ledger_path(&dcc_home), &future_ledger).unwrap();

        let paths = MigrationRuntimePaths {
            dcc_buddy_home: dcc_home.clone(),
            cuemesh_home,
            legacy_cuemesh_home: None,
            user_bin_dir: None,
            bundled_bin_dir: None,
            sidecar_pins_json: None,
        };

        let report = run_startup_migrations(&paths, "0.2.0");
        assert!(report.downgrade_detected);
        assert!(report.ensure_ready().is_err());
        assert!(report.steps_applied.is_empty());
        assert!(!report.warnings.is_empty());

        // Ledger on disk must remain untouched at future schema_version.
        let persisted: StateLedger =
            serde_json::from_slice(&fs::read(ledger_path(&dcc_home)).unwrap()).unwrap();
        assert_eq!(persisted.schema_version, CURRENT_DISK_SCHEMA_VERSION + 10);
        assert_eq!(persisted.last_app_version, "0.2.0");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn evaluate_upgrade_path_supports_direct_jump_and_enforces_optional_bridge_floor() {
        let direct = evaluate_upgrade_path("0.1.0", "0.2.0", None, None, "dcc-mcp/dcc-mcp-desktop");
        assert!(direct.is_multi_version_jump);
        assert!(direct.direct_upgrade_supported);
        assert!(direct.bridge_required_version.is_none());
        assert_eq!(
            direct.compare_changelog_url.as_deref(),
            Some("https://github.com/dcc-mcp/dcc-mcp-desktop/compare/v0.1.0...v0.2.0")
        );

        let bridged = evaluate_upgrade_path(
            "0.1.0",
            "0.5.0",
            Some("0.2.0"),
            Some(&BridgeReleaseHint {
                version: "0.2.0".to_string(),
                url: "https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/v0.2.0".to_string(),
                notes: Some("Required bridge release".to_string()),
            }),
            "dcc-mcp/dcc-mcp-desktop",
        );
        assert!(bridged.is_multi_version_jump);
        assert!(!bridged.direct_upgrade_supported);
        assert_eq!(bridged.bridge_required_version.as_deref(), Some("0.2.0"));
        assert_eq!(
            bridged.bridge_download_url.as_deref(),
            Some("https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/v0.2.0")
        );

        // Client already at or above floor jumps directly to 0.5.0.
        let eligible = evaluate_upgrade_path(
            "0.2.0",
            "0.5.0",
            Some("0.2.0"),
            None,
            "dcc-mcp/dcc-mcp-desktop",
        );
        assert!(eligible.direct_upgrade_supported);
        assert!(eligible.bridge_required_version.is_none());
    }

    #[test]
    fn backup_rotation_keeps_only_newest_max_snapshots() {
        let root = temp_root("backup-rotation");
        let backups = root.join("backups");
        fs::create_dir_all(&backups).unwrap();
        for i in 1..=8u64 {
            fs::create_dir_all(
                backups.join(format!("{PRE_UPGRADE_PREFIX}0.1.{i}-to-0.2.0-{}", 1000 + i)),
            )
            .unwrap();
        }
        let active = backups.join(format!("{PRE_UPGRADE_PREFIX}0.1.1-to-0.2.0-1001"));
        prune_old_pre_upgrade_backups(&backups, MAX_PRE_UPGRADE_BACKUPS, Some(&active));
        let remaining: Vec<String> = fs::read_dir(&backups)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        assert_eq!(remaining.len(), MAX_PRE_UPGRADE_BACKUPS);
        assert!(active.is_dir());
        assert!(!remaining.iter().any(|n| n.ends_with("-1002")));
        assert!(!remaining.iter().any(|n| n.ends_with("-1003")));
        assert!(remaining.iter().any(|n| n.ends_with("-1008")));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn inspect_profile_compatibility_preserves_fixture_bytes_and_ignores_unrelated_versions() {
        let root = temp_root("inspect-compatibility-zero-write");
        let dcc_home = root.join("dcc-buddy");
        let cuemesh_home = dcc_home.join("cuemesh");
        fs::create_dir_all(dcc_home.join(LEDGER_REL_DIR)).unwrap();
        fs::create_dir_all(cuemesh_home.join("data")).unwrap();

        let db_path = cuemesh_home.join("data").join("cuemesh.db");
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute("CREATE TABLE sessions (id TEXT PRIMARY KEY)", [])
            .unwrap();
        conn.execute("INSERT INTO sessions (id) VALUES ('s-newer-1')", [])
            .unwrap();
        drop(conn);

        let ledger_file = ledger_path(&dcc_home);
        let newer_ledger = StateLedger {
            schema_version: CURRENT_DISK_SCHEMA_VERSION,
            last_app_version: "0.1.19".to_string(),
            first_installed_version: "0.1.0".to_string(),
            last_migrated_at_ms: 99999,
            last_backup_dir: None,
            pending_app_version: None,
            pending_cuemesh_home: None,
            pending_backup_digest: None,
            pending_sidecars: false,
            migration_id: None,
            applied_migrations: Vec::new(),
        };
        write_json_atomic(&ledger_file, &newer_ledger).unwrap();
        let settings_file = dcc_home.join("settings.json");
        fs::write(&settings_file, r#"{"locale":"zh-CN","theme":"dark"}"#).unwrap();

        let ledger_before = fs::read(&ledger_file).unwrap();
        let db_before = fs::read(&db_path).unwrap();
        let settings_before = fs::read(&settings_file).unwrap();

        let paths = MigrationRuntimePaths {
            dcc_buddy_home: dcc_home.clone(),
            cuemesh_home: cuemesh_home.clone(),
            legacy_cuemesh_home: None,
            user_bin_dir: None,
            bundled_bin_dir: None,
            sidecar_pins_json: None,
        };

        let err = match open_profile(&paths, "0.1.17") {
            Ok(_) => panic!("expected newer profile to block older open_profile"),
            Err(error) => error,
        };
        let compat = inspect_profile_compatibility(&paths, "0.1.17", Some(&err));
        assert!(compat.downgrade_detected);
        assert_eq!(compat.required_version.as_deref(), Some("0.1.19"));
        assert_eq!(compat.source.as_deref(), Some("desktop-ledger"));

        assert_eq!(fs::read(&ledger_file).unwrap(), ledger_before);
        assert_eq!(fs::read(&db_path).unwrap(), db_before);
        assert_eq!(fs::read(&settings_file).unwrap(), settings_before);
        assert!(!cuemesh_home.join("data").join("cuemesh.db-wal").exists());
        assert!(!dcc_home.join("startup-recovery.txt").exists());

        // Unrelated SQLite, OS, or WebView versions in error text must never be guessed as floor.
        let empty_paths = MigrationRuntimePaths {
            dcc_buddy_home: root.join("empty-dcc"),
            cuemesh_home: root.join("empty-cuemesh"),
            legacy_cuemesh_home: None,
            user_bin_dir: None,
            bundled_bin_dir: None,
            sidecar_pins_json: None,
        };
        let noisy = inspect_profile_compatibility(
            &empty_paths,
            "0.1.17",
            Some("SQLite 3.45.1 failed on Windows 10.0.22631 with WebView2 124.0.2478"),
        );
        assert!(!noisy.downgrade_detected);
        assert_eq!(noisy.required_version, None);

        let explicit = inspect_profile_compatibility(
            &empty_paths,
            "0.1.17",
            Some("Profile created by version v0.1.20; cannot open this profile."),
        );
        assert!(explicit.downgrade_detected);
        assert_eq!(explicit.required_version.as_deref(), Some("0.1.20"));
        assert_eq!(explicit.source.as_deref(), Some("native-error"));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn cuemesh_version_upgrade_creates_backup_even_when_app_version_is_unchanged() {
        let root = tempfile::tempdir().unwrap();
        let paths = fixture(root.path());
        let data = paths.cuemesh_home.join("data");
        fs::create_dir_all(&data).unwrap();
        let db_path = data.join("cuemesh.db");
        let db = rusqlite::Connection::open(&db_path).unwrap();
        db.execute_batch("CREATE TABLE sessions(id TEXT); INSERT INTO sessions VALUES('v1');")
            .unwrap();
        drop(db);

        let run_with_cuemesh = |app_ver: &str, cuemesh_ver: &str| {
            let mut report = MigrationRunReport {
                current_app_version: app_ver.to_string(),
                previous_app_version: None,
                previous_schema_version: 0,
                current_schema_version: 0,
                is_first_install: false,
                upgraded_across_versions: false,
                downgrade_detected: false,
                backup_dir: None,
                steps_applied: Vec::new(),
                warnings: Vec::new(),
                error: None,
            };
            let res = migrate_with_cuemesh_version(&paths, cuemesh_ver, &mut report);
            assert!(res.is_ok(), "migration failed: {res:?}");
            report
        };

        // Initial upgrade to app 0.1.17 with embedded CueMesh 0.14.1.
        let initial = run_with_cuemesh("0.1.17", "0.14.1");
        let initial_backup = initial.backup_dir.expect("initial backup");
        let guard_path = paths.cuemesh_home.join(CUEMESH_GUARD_FILE);
        assert_eq!(
            CueMeshGuard::read(&guard_path)
                .unwrap()
                .unwrap()
                .cuemesh_version
                .as_deref(),
            Some("0.14.1")
        );

        // Mutate DB after 0.14.1 started, then launch same app version with CueMesh 0.17.0.
        let db = rusqlite::Connection::open(&db_path).unwrap();
        db.execute("INSERT INTO sessions VALUES('v2')", []).unwrap();
        drop(db);
        std::thread::sleep(std::time::Duration::from_millis(5));

        let upgraded = run_with_cuemesh("0.1.17", "0.17.0");
        assert!(!upgraded.upgraded_across_versions);
        assert!(upgraded.steps_applied.is_empty());
        let upgrade_backup = upgraded.backup_dir.expect("backup for CueMesh upgrade");
        assert_ne!(upgrade_backup, initial_backup);
        let snapshot = rusqlite::Connection::open_with_flags(
            PathBuf::from(&upgrade_backup).join("cuemesh-data/cuemesh.db"),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .unwrap();
        assert_eq!(
            snapshot
                .query_row("SELECT COUNT(*) FROM sessions", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            2
        );
        assert_eq!(
            CueMeshGuard::read(&guard_path)
                .unwrap()
                .unwrap()
                .cuemesh_version
                .as_deref(),
            Some("0.17.0")
        );

        // Re-opening with the same CueMesh version does not take another backup.
        let steady = run_with_cuemesh("0.1.17", "0.17.0");
        assert_eq!(steady.backup_dir.as_deref(), Some(upgrade_backup.as_str()));

        // Opening with an older CueMesh version neither snapshots nor lowers the guard.
        let older = run_with_cuemesh("0.1.17", "0.14.1");
        assert_eq!(older.backup_dir.as_deref(), Some(upgrade_backup.as_str()));
        assert_eq!(
            CueMeshGuard::read(&guard_path)
                .unwrap()
                .unwrap()
                .cuemesh_version
                .as_deref(),
            Some("0.17.0")
        );

        // Legacy guard written without cuemeshVersion also triggers a snapshot.
        let mut legacy_guard = CueMeshGuard::read(&guard_path).unwrap().unwrap();
        legacy_guard.cuemesh_version = None;
        write_json_atomic(&guard_path, &legacy_guard).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(5));
        let legacy = run_with_cuemesh("0.1.17", "0.17.0");
        let legacy_backup = legacy.backup_dir.expect("backup for legacy guard");
        assert_ne!(legacy_backup, upgrade_backup);
        assert_eq!(
            CueMeshGuard::read(&guard_path)
                .unwrap()
                .unwrap()
                .cuemesh_version
                .as_deref(),
            Some("0.17.0")
        );
    }
}
