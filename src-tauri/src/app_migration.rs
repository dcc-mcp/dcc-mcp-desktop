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

impl Ord for SimpleSemver {
    fn cmp(&self, other: &Self) -> Ordering {
        (self.major, self.minor, self.patch)
            .cmp(&(other.major, other.minor, other.patch))
            .then_with(|| match (&self.pre, &other.pre) {
                (None, None) => Ordering::Equal,
                (None, Some(_)) => Ordering::Greater,
                (Some(_), None) => Ordering::Less,
                (Some(a), Some(b)) => a.cmp(b),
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

struct MigrationStep {
    id: u32,
    name: &'static str,
    introduced_in: &'static str,
    apply: fn(&MigrationRuntimePaths, &str, Option<&Path>) -> Result<String, String>,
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
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("create dir {} failed: {e}", parent.display()))?;
    }
    let bytes = serde_json::to_vec_pretty(value).map_err(|e| format!("serialize failed: {e}"))?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, bytes).map_err(|e| format!("write temp {} failed: {e}", tmp.display()))?;
    // On Windows, fs::rename may fail if target exists; remove-then-rename after temp flush.
    #[cfg(windows)]
    if path.exists() {
        let _ = fs::remove_file(path);
    }
    fs::rename(&tmp, path).map_err(|e| format!("rename to {} failed: {e}", path.display()))
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<usize, String> {
    if !src.is_dir() {
        return Ok(0);
    }
    fs::create_dir_all(dst).map_err(|e| format!("create {} failed: {e}", dst.display()))?;
    let mut copied = 0usize;
    let entries = fs::read_dir(src).map_err(|e| format!("read {} failed: {e}", src.display()))?;
    for entry in entries.flatten() {
        let from = entry.path();
        let to = dst.join(entry.file_name());
        if from.is_dir() {
            copied += copy_dir_recursive(&from, &to)?;
        } else if from.is_file() {
            fs::copy(&from, &to)
                .map_err(|e| format!("copy {} -> {} failed: {e}", from.display(), to.display()))?;
            copied += 1;
        }
    }
    Ok(copied)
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

fn has_existing_user_state(paths: &MigrationRuntimePaths) -> bool {
    paths.cuemesh_home.join("data").join("cuemesh.db").is_file()
        || paths.cuemesh_home.join("manifests").is_dir()
        || paths.dcc_buddy_home.join("feed").is_dir()
        || paths
            .legacy_cuemesh_home
            .as_ref()
            .is_some_and(|p| p.join("data").join("cuemesh.db").is_file())
}

/// Snapshot critical persistent data prior to executing migrations across a version jump.
pub fn create_pre_upgrade_backup(
    paths: &MigrationRuntimePaths,
    from_version: &str,
    to_version: &str,
) -> Result<Option<PathBuf>, String> {
    if !has_existing_user_state(paths) && !ledger_path(&paths.dcc_buddy_home).is_file() {
        return Ok(None);
    }
    let backups_root = paths.dcc_buddy_home.join(BACKUPS_REL_DIR);
    fs::create_dir_all(&backups_root)
        .map_err(|e| format!("create backups dir {} failed: {e}", backups_root.display()))?;

    let stamp = now_epoch_ms();
    let folder_name = format!(
        "{PRE_UPGRADE_PREFIX}{}-to-{}-{stamp}",
        sanitize_version_token(from_version),
        sanitize_version_token(to_version),
    );
    let snapshot_dir = backups_root.join(folder_name);
    fs::create_dir_all(&snapshot_dir)
        .map_err(|e| format!("create snapshot {} failed: {e}", snapshot_dir.display()))?;

    let mut copied_files = 0usize;

    // 1. Copy SQLite DB (+ WAL/SHM side files if present).
    let data_dir = paths.cuemesh_home.join("data");
    for db_name in ["cuemesh.db", "cuemesh.db-wal", "cuemesh.db-shm"] {
        let src = data_dir.join(db_name);
        if src.is_file() {
            let dst_dir = snapshot_dir.join("cuemesh-data");
            let _ = fs::create_dir_all(&dst_dir);
            if fs::copy(&src, dst_dir.join(db_name)).is_ok() {
                copied_files += 1;
            }
        }
    }

    // 2. Copy manifests and existing ledger.
    let manifests_src = paths.cuemesh_home.join("manifests");
    if manifests_src.is_dir() {
        copied_files += copy_dir_recursive(&manifests_src, &snapshot_dir.join("manifests"))?;
    }
    let existing_ledger = ledger_path(&paths.dcc_buddy_home);
    if existing_ledger.is_file()
        && fs::copy(&existing_ledger, snapshot_dir.join(LEDGER_FILE_NAME)).is_ok()
    {
        copied_files += 1;
    }

    // 3. Copy lightweight JSON configuration files at root of dcc_buddy_home if present.
    if let Ok(entries) = fs::read_dir(&paths.dcc_buddy_home) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_file() && path.extension().and_then(|e| e.to_str()) == Some("json") {
                if let Some(name) = path.file_name() {
                    if fs::copy(&path, snapshot_dir.join(name)).is_ok() {
                        copied_files += 1;
                    }
                }
            }
        }
    }

    if copied_files == 0 {
        let _ = fs::remove_dir_all(&snapshot_dir);
        return Ok(None);
    }

    prune_old_pre_upgrade_backups(&backups_root, MAX_PRE_UPGRADE_BACKUPS);
    Ok(Some(snapshot_dir))
}

fn prune_old_pre_upgrade_backups(backups_root: &Path, keep: usize) {
    let Ok(entries) = fs::read_dir(backups_root) else {
        return;
    };
    let mut dirs: Vec<(String, PathBuf)> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            (path.is_dir() && name.starts_with(PRE_UPGRADE_PREFIX)).then_some((name, path))
        })
        .collect();
    if dirs.len() <= keep {
        return;
    }
    // Sort lexicographically by timestamp suffix (ascending), then remove oldest excess entries.
    dirs.sort_by(|a, b| {
        let ts_a =
            a.0.rsplit('-')
                .next()
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or(0);
        let ts_b =
            b.0.rsplit('-')
                .next()
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or(0);
        ts_a.cmp(&ts_b).then_with(|| a.0.cmp(&b.0))
    });
    let remove_count = dirs.len().saturating_sub(keep);
    for (_, old_dir) in dirs.into_iter().take(remove_count) {
        let _ = fs::remove_dir_all(old_dir);
    }
}

/// Step 1: Ensure canonical directory layout exists, clean interrupted `.json.tmp` debris,
/// and non-destructively import a legacy `~/.cuemesh/data/cuemesh.db` when the new root is empty.
fn step_1_normalize_legacy_layout(
    paths: &MigrationRuntimePaths,
    _running_version: &str,
    _backup_dir: Option<&Path>,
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
        fs::create_dir_all(&dir)
            .map_err(|e| format!("ensure directory {} failed: {e}", dir.display()))?;
    }

    let mut cleaned_temps = 0usize;
    for scan_dir in [
        paths.cuemesh_home.join("data"),
        paths.dcc_buddy_home.join(LEDGER_REL_DIR),
    ] {
        if let Ok(entries) = fs::read_dir(scan_dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                let is_tmp = p
                    .file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.ends_with(".json.tmp"));
                if is_tmp && p.is_file() && fs::remove_file(&p).is_ok() {
                    cleaned_temps += 1;
                }
            }
        }
    }

    let mut imported_legacy_db = false;
    let target_db = paths.cuemesh_home.join("data").join("cuemesh.db");
    if !target_db.is_file() {
        if let Some(legacy_root) = paths.legacy_cuemesh_home.as_ref() {
            if legacy_root != &paths.cuemesh_home {
                let legacy_db = legacy_root.join("data").join("cuemesh.db");
                if legacy_db.is_file() {
                    fs::copy(&legacy_db, &target_db).map_err(|e| {
                        format!(
                            "copy legacy db {} -> {} failed: {e}",
                            legacy_db.display(),
                            target_db.display()
                        )
                    })?;
                    imported_legacy_db = true;
                }
            }
        }
    }

    Ok(format!(
        "canonical dirs ready; cleaned_tmp={cleaned_temps}; imported_legacy_db={imported_legacy_db}"
    ))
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

/// Step 2: Retire stale user-bin sidecar overrides that are strictly older than the bundled
/// sidecars shipped in this upgraded release so jumping versions never leaves stale daemons
/// shadowing newer bundled binaries.
fn step_2_reconcile_user_bin_sidecars(
    paths: &MigrationRuntimePaths,
    running_version: &str,
    _backup_dir: Option<&Path>,
) -> Result<String, String> {
    let (Some(user_bin), Some(pins_raw)) = (
        paths.user_bin_dir.as_ref(),
        paths.sidecar_pins_json.as_deref(),
    ) else {
        return Ok("skipped (no user_bin_dir or sidecar pins)".to_string());
    };
    if !user_bin.is_dir() {
        return Ok("skipped (user_bin_dir does not exist)".to_string());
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
        if !user_binary.is_file() {
            continue;
        }
        // Only retire a user override if a newer bundled copy actually exists next to the executable
        // OR when bundled_bin_dir is configured and contains the sidecar.
        let bundled_exists = paths
            .bundled_bin_dir
            .as_ref()
            .is_some_and(|dir| dir.join(&bin_name).is_file());
        if !bundled_exists {
            continue;
        }

        // Read companion `.version` stamp if available (fast, zero subprocess spawn during boot).
        let stamp_path = user_bin.join(format!("{}.version", entry.name));
        let user_ver = fs::read_to_string(&stamp_path)
            .ok()
            .and_then(|s| SimpleSemver::parse(&s));

        if let Some(u_ver) = user_ver {
            if u_ver < bundled_ver {
                let retire_dir = paths
                    .dcc_buddy_home
                    .join(BACKUPS_REL_DIR)
                    .join("retired-sidecars")
                    .join(sanitize_version_token(running_version));
                fs::create_dir_all(&retire_dir)
                    .map_err(|e| format!("create retire dir failed: {e}"))?;
                let dst = retire_dir.join(&bin_name);
                #[cfg(windows)]
                if dst.exists() {
                    let _ = fs::remove_file(&dst);
                }
                if fs::rename(&user_binary, &dst).is_ok() {
                    let _ = fs::remove_file(&stamp_path);
                    retired.push(format!(
                        "{} ({}.{}.{} < {})",
                        entry.name, u_ver.major, u_ver.minor, u_ver.patch, entry.release_tag
                    ));
                }
            }
        }
    }

    if retired.is_empty() {
        Ok("no stale user-bin sidecars found".to_string())
    } else {
        Ok(format!("retired stale sidecars: {}", retired.join(", ")))
    }
}

/// Step 3: Remove stale extracted `web-ui` directory when its `.desktop-web-stamp` belongs to
/// an older app version so `materialize_embedded_web_ui` re-extracts a clean zero-orphan bundle.
fn step_3_prune_orphaned_web_ui(
    paths: &MigrationRuntimePaths,
    running_version: &str,
    _backup_dir: Option<&Path>,
) -> Result<String, String> {
    let web_ui_dir = paths.cuemesh_home.join("web-ui");
    if !web_ui_dir.is_dir() {
        return Ok("web-ui dir absent; fresh extraction will run".to_string());
    }
    let stamp_file = web_ui_dir.join(".desktop-web-stamp");
    let expected_prefix = format!("dcc-buddy-{running_version}-");
    let matches_current = fs::read_to_string(&stamp_file)
        .ok()
        .is_some_and(|s| s.trim().starts_with(&expected_prefix));

    if matches_current {
        return Ok("web-ui stamp matches running version".to_string());
    }

    fs::remove_dir_all(&web_ui_dir)
        .map_err(|e| format!("remove stale web-ui {} failed: {e}", web_ui_dir.display()))?;
    Ok(format!(
        "pruned stale web-ui for clean v{running_version} extraction"
    ))
}

/// Run all pending disk migrations sequentially (`previous_schema_version + 1 ..= CURRENT_DISK_SCHEMA_VERSION`)
/// in a single startup pass. Safe for direct multi-version jumps (e.g. `0.1.0 -> 0.2.0`),
/// idempotent on repeat startups, and protective against accidental downgrades.
pub fn run_startup_migrations(
    paths: &MigrationRuntimePaths,
    running_version: &str,
) -> MigrationRunReport {
    let lpath = ledger_path(&paths.dcc_buddy_home);
    let existing_ledger: Option<StateLedger> = fs::read(&lpath)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok());

    let mut warnings = Vec::new();

    // Downgrade safety guard: never overwrite or mutate disk state created by a newer schema.
    if let Some(ref ledger) = existing_ledger {
        if ledger.schema_version > CURRENT_DISK_SCHEMA_VERSION {
            warnings.push(format!(
                "Disk schema v{} is newer than this binary (supports up to v{}); skipped migrations to prevent data loss.",
                ledger.schema_version, CURRENT_DISK_SCHEMA_VERSION
            ));
            return MigrationRunReport {
                current_app_version: running_version.to_string(),
                previous_app_version: Some(ledger.last_app_version.clone()),
                previous_schema_version: ledger.schema_version,
                current_schema_version: CURRENT_DISK_SCHEMA_VERSION,
                is_first_install: false,
                upgraded_across_versions: false,
                downgrade_detected: true,
                backup_dir: ledger.last_backup_dir.clone(),
                steps_applied: Vec::new(),
                warnings,
                error: None,
            };
        }
    }

    let is_first_install = existing_ledger.is_none() && !has_existing_user_state(paths);
    let previous_schema_version = existing_ledger
        .as_ref()
        .map(|l| l.schema_version)
        .unwrap_or(0);
    let previous_app_version = existing_ledger
        .as_ref()
        .map(|l| l.last_app_version.clone())
        .or_else(|| (!is_first_install).then(|| "0.1.0-legacy".to_string()));

    let app_version_changed = previous_app_version
        .as_deref()
        .is_some_and(|prev| prev != running_version);
    let upgraded_across_versions = match (
        previous_app_version
            .as_deref()
            .and_then(SimpleSemver::parse),
        SimpleSemver::parse(running_version),
    ) {
        (Some(prev), Some(curr)) => curr > prev,
        (None, Some(_)) => !is_first_install,
        _ => app_version_changed,
    };

    let needs_schema_upgrade = previous_schema_version < CURRENT_DISK_SCHEMA_VERSION;

    // Create a pre-upgrade backup snapshot whenever either app version or schema advances
    // on an existing installation.
    let backup_path = if !is_first_install && (needs_schema_upgrade || upgraded_across_versions) {
        match create_pre_upgrade_backup(
            paths,
            previous_app_version.as_deref().unwrap_or("legacy"),
            running_version,
        ) {
            Ok(dir) => dir,
            Err(err) => {
                warnings.push(format!("Pre-upgrade backup skipped: {err}"));
                None
            }
        }
    } else {
        None
    };

    let mut ledger = existing_ledger.unwrap_or_else(|| StateLedger {
        schema_version: 0,
        last_app_version: previous_app_version
            .clone()
            .unwrap_or_else(|| running_version.to_string()),
        first_installed_version: previous_app_version
            .clone()
            .unwrap_or_else(|| running_version.to_string()),
        last_migrated_at_ms: now_epoch_ms(),
        last_backup_dir: None,
        applied_migrations: Vec::new(),
    });

    if let Some(ref bdir) = backup_path {
        ledger.last_backup_dir = Some(bdir.to_string_lossy().to_string());
    }

    let mut steps_applied = Vec::new();
    let mut failure: Option<String> = None;

    for step in MIGRATION_STEPS {
        if step.id <= ledger.schema_version {
            continue;
        }
        match (step.apply)(paths, running_version, backup_path.as_deref()) {
            Ok(summary) => {
                let record = AppliedMigrationRecord {
                    id: step.id,
                    name: step.name.to_string(),
                    introduced_in: step.introduced_in.to_string(),
                    from_app_version: previous_app_version
                        .clone()
                        .unwrap_or_else(|| running_version.to_string()),
                    to_app_version: running_version.to_string(),
                    applied_at_ms: now_epoch_ms(),
                    summary,
                };
                ledger.schema_version = step.id;
                ledger.last_migrated_at_ms = record.applied_at_ms;
                ledger.applied_migrations.push(record.clone());
                steps_applied.push(record);
                // Checkpoint ledger after every single migration step so partial runs resume safely.
                if let Err(err) = write_json_atomic(&lpath, &ledger) {
                    warnings.push(format!(
                        "Failed to checkpoint ledger after step {}: {err}",
                        step.id
                    ));
                }
            }
            Err(err) => {
                failure = Some(format!(
                    "Migration #{} ({}) failed: {err}",
                    step.id, step.name
                ));
                break;
            }
        }
    }

    // Even when schema_version was already current, prune stale web-ui across patch jumps.
    if failure.is_none() && upgraded_across_versions && !steps_applied.iter().any(|s| s.id == 3) {
        if let Err(err) =
            step_3_prune_orphaned_web_ui(paths, running_version, backup_path.as_deref())
        {
            warnings.push(format!("Post-upgrade web-ui refresh warning: {err}"));
        }
    }

    if failure.is_none() {
        ledger.last_app_version = running_version.to_string();
        ledger.last_migrated_at_ms = now_epoch_ms();
        if let Err(err) = write_json_atomic(&lpath, &ledger) {
            warnings.push(format!("Failed to persist final migration ledger: {err}"));
        }
    }

    MigrationRunReport {
        current_app_version: running_version.to_string(),
        previous_app_version,
        previous_schema_version,
        current_schema_version: ledger.schema_version,
        is_first_install,
        upgraded_across_versions,
        downgrade_detected: false,
        backup_dir: backup_path
            .map(|p| p.to_string_lossy().to_string())
            .or(ledger.last_backup_dir),
        steps_applied,
        warnings,
        error: failure,
    }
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

        fs::write(cuemesh_home.join("data/cuemesh.db"), b"SQLITE-0.1.0-DATA").unwrap();
        fs::write(cuemesh_home.join("data/interrupted.json.tmp"), b"{}").unwrap();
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
        assert_eq!(
            fs::read(bdir.join("cuemesh-data/cuemesh.db")).unwrap(),
            b"SQLITE-0.1.0-DATA"
        );
        // Stale temp cleaned, stale user-bin sidecar retired, stale web-ui pruned.
        assert!(!cuemesh_home.join("data/interrupted.json.tmp").exists());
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
    fn downgrade_guard_preserves_newer_ledger_without_mutating_state() {
        let root = temp_root("downgrade-guard");
        let dcc_home = root.join("dcc-buddy");
        let cuemesh_home = dcc_home.join("cuemesh");
        fs::create_dir_all(dcc_home.join(LEDGER_REL_DIR)).unwrap();

        let future_ledger = StateLedger {
            schema_version: CURRENT_DISK_SCHEMA_VERSION + 10,
            last_app_version: "0.9.0".to_string(),
            first_installed_version: "0.1.0".to_string(),
            last_migrated_at_ms: 12345,
            last_backup_dir: None,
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
        assert!(report.steps_applied.is_empty());
        assert!(!report.warnings.is_empty());

        // Ledger on disk must remain untouched at future schema_version.
        let persisted: StateLedger =
            serde_json::from_slice(&fs::read(ledger_path(&dcc_home)).unwrap()).unwrap();
        assert_eq!(persisted.schema_version, CURRENT_DISK_SCHEMA_VERSION + 10);
        assert_eq!(persisted.last_app_version, "0.9.0");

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
        prune_old_pre_upgrade_backups(&backups, MAX_PRE_UPGRADE_BACKUPS);
        let remaining: Vec<String> = fs::read_dir(&backups)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        assert_eq!(remaining.len(), MAX_PRE_UPGRADE_BACKUPS);
        assert!(!remaining.iter().any(|n| n.ends_with("-1001")));
        assert!(!remaining.iter().any(|n| n.ends_with("-1003")));
        assert!(remaining.iter().any(|n| n.ends_with("-1008")));

        let _ = fs::remove_dir_all(&root);
    }
}
