//! Single-responsibility Tauri v2 Desktop Client Auto-Updater (`app_updater`).
//!
//! Supports:
//! - Runtime switching between `stable` (`latest.json`) and `nightly` (`latest-nightly.json`)
//!   GitHub Releases signed update streams.
//! - Real-time byte-accurate download progress events (`desktop://updater-progress`).
//! - Windows checks the bundled DCC-CUA image before download and after verification.
//!   A busy host stays running and the user can recheck after its sessions finish.
//! - Graceful pre-install shutdown of managed sidecars (`dcc-mcp-server`, `agent-buddy-daemon`,
//!   ACP agent sessions, native voice) before Windows NSIS/MSI or macOS/Linux bundle replacement
//!   to release managed child binary handles before replacement.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, Url, Wry};
use tauri_plugin_updater::UpdaterExt;

#[cfg(windows)]
mod resident;
mod stable_manifest;

pub const STABLE_UPDATER_ENDPOINT: &str =
    "https://github.com/dcc-mcp/dcc-mcp-desktop/releases/latest/download/latest.json";
pub const NIGHTLY_UPDATER_ENDPOINT: &str =
    "https://github.com/dcc-mcp/dcc-mcp-desktop/releases/download/nightly/latest-nightly.json";
pub const UPDATER_PROGRESS_EVENT: &str = "desktop://updater-progress";
const MANAGED_PREVIEW_UPDATE_ERROR: &str =
    "Portable Preview updates are managed by the preview distribution. Obtain a new verified preview archive.";

/// Match the identifier embedded by the portable build, not mutable environment
/// or user-selected channel. The installed client retains its existing updater.
pub fn is_managed_preview(identifier: &str) -> bool {
    identifier == "dev.dcc-mcp.desktop.preview-managed"
}

fn require_installed_updater(identifier: &str) -> Result<(), String> {
    if is_managed_preview(identifier) {
        Err(MANAGED_PREVIEW_UPDATE_ERROR.to_owned())
    } else {
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ReleaseChannel {
    Stable,
    Nightly,
}

impl ReleaseChannel {
    pub fn parse(raw: Option<&str>) -> Self {
        match raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
            Some("nightly") | Some("preview") | Some("canary") => Self::Nightly,
            _ => Self::Stable,
        }
    }

    pub fn endpoint_url(self) -> Url {
        let raw = match self {
            Self::Stable => STABLE_UPDATER_ENDPOINT,
            Self::Nightly => NIGHTLY_UPDATER_ENDPOINT,
        };
        Url::parse(raw).expect("static HTTPS updater endpoint is valid")
    }
}

/// Copy only bounded human-facing text from the exact manifest Tauri selected.
/// Keep `notes` intact for older releases/clients; this metadata never selects
/// an update endpoint, overrides a signature, or triggers installation.
fn localized_notes(manifest: &serde_json::Value) -> Option<BTreeMap<String, String>> {
    let translations = manifest.get("notes_i18n")?.as_object()?;
    let mut notes = BTreeMap::new();
    for locale in ["en-US", "zh-CN", "ja-JP"] {
        if let Some(text) = translations.get(locale).and_then(|s| s.as_str()) {
            if text.len() <= 16 * 1024 && !text.trim().is_empty() {
                notes.insert(locale.to_owned(), text.trim().to_owned());
            }
        }
    }
    (!notes.is_empty()).then_some(notes)
}

const REPO_SLUG: &str = "dcc-mcp/dcc-mcp-desktop";

fn parse_manifest_bridge_hint(
    manifest: &serde_json::Value,
) -> (
    Option<String>,
    Option<dcc_mcp_desktop::app_migration::BridgeReleaseHint>,
) {
    let min_direct = manifest
        .get("min_direct_from")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 64)
        .map(ToString::to_string);
    let bridge = manifest.get("bridge_release").and_then(|obj| {
        let version = obj.get("version")?.as_str()?.trim();
        let url = obj.get("url")?.as_str()?.trim();
        if version.is_empty() || !url.starts_with("https://") {
            return None;
        }
        Some(dcc_mcp_desktop::app_migration::BridgeReleaseHint {
            version: version.to_string(),
            url: url.to_string(),
            notes: obj
                .get("notes")
                .and_then(|n| n.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty() && s.len() <= 1024),
        })
    });
    (min_direct, bridge)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopUpdateCheckResult {
    pub channel: ReleaseChannel,
    pub endpoint: String,
    pub current_version: String,
    pub available: bool,
    pub available_version: Option<String>,
    pub notes: Option<String>,
    pub notes_i18n: Option<BTreeMap<String, String>>,
    pub pub_date: Option<String>,
    pub download_url: Option<String>,
    pub target: Option<String>,
    pub no_release_published: bool,
    pub error: Option<String>,
    pub is_multi_version_jump: bool,
    pub direct_upgrade_supported: bool,
    pub bridge_required_version: Option<String>,
    pub bridge_download_url: Option<String>,
    pub compare_changelog_url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopUpdateProgressPayload {
    pub phase: String,
    pub version: String,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub percent: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PostUpdateHandoff {
    pub from_version: String,
    pub to_version: String,
    pub updated_at_ms: u64,
}

fn update_handoff_path() -> PathBuf {
    dcc_mcp_desktop::resolve_cuemesh_home()
        .join("data")
        .join("update-handoff.json")
}

fn write_update_handoff_marker(
    path: &std::path::Path,
    from_version: &str,
    to_version: &str,
) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let updated_at_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let payload = PostUpdateHandoff {
        from_version: from_version.to_string(),
        to_version: to_version.to_string(),
        updated_at_ms,
    };
    let bytes = serde_json::to_vec(&payload)?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, bytes)?;
    std::fs::rename(&tmp, path)
}

/// Preserve the unresolved outcome across crashes and repeated launches of
/// the old binary. Only the installed target consumes the one-shot handoff.
#[tauri::command]
pub fn consume_post_update_handoff(
    app: AppHandle<Wry>,
) -> Result<Option<PostUpdateHandoff>, String> {
    if is_managed_preview(&app.config().identifier) {
        return Ok(None);
    }
    read_update_handoff(
        &update_handoff_path(),
        &app.package_info().version.to_string(),
    )
    .map_err(|_| "Could not verify the last update. Check for updates manually.".into())
}

fn read_update_handoff(
    path: &std::path::Path,
    running_version: &str,
) -> std::io::Result<Option<PostUpdateHandoff>> {
    let raw = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let handoff = serde_json::from_slice::<PostUpdateHandoff>(&raw)?;
    if handoff.to_version == running_version {
        let _ = std::fs::remove_file(path);
        Ok(Some(handoff))
    } else {
        Ok((handoff.from_version == running_version).then_some(handoff))
    }
}

/// On Windows, neither WiX MSI (`/passive`) nor all NSIS passive upgrade paths
/// guarantee relaunching the desktop client after replacing the executable.
/// Spawn a detached, hidden helper that waits for the current PID to exit and
/// for the installer to settle, then starts the updated binary if no newer
/// instance is already running. `sidecarkit` single-instance election ensures
/// zero duplicate windows even if NSIS also relaunches the app.
#[cfg(windows)]
fn windows_relaunch_script(old_pid: u32, exe_path: &std::path::Path, target: &str) -> String {
    let escaped_exe = exe_path.to_string_lossy().replace('\'', "''");
    let exe_stem = exe_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("dcc-mcp-desktop")
        .replace('\'', "''");

    format!(
        concat!(
            "$oldPid = {old_pid}; ",
            "$exe = '{escaped_exe}'; ",
            "$stem = '{exe_stem}'; ",
            "$target = '{target}'; ",
            "$deadline = (Get-Date).AddSeconds(120); ",
            "while ((Get-Date) -lt $deadline) {{ ",
            "  if (-not (Get-Process -Id $oldPid -ErrorAction SilentlyContinue)) {{ break }} ",
            "  Start-Sleep -Milliseconds 300 ",
            "}}; ",
            "if (Get-Process -Id $oldPid -ErrorAction SilentlyContinue) {{ exit 1 }}; ",
            "Start-Sleep -Milliseconds 1500; ",
            "$readyDeadline = (Get-Date).AddSeconds(90); ",
            "while ((Get-Date) -lt $readyDeadline) {{ ",
            "  $peers = Get-Process -Name $stem -ErrorAction SilentlyContinue | Where-Object {{ $_.Path -eq $exe }}; ",
            "  if ($peers) {{ exit 0 }}; ",
            "  if (Test-Path -LiteralPath $exe) {{ ",
            "    try {{ ",
            "      $fs = [System.IO.File]::Open($exe, 'Open', 'Read', 'Read'); ",
            "      $fs.Close(); ",
            "      $observed = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($exe).ProductVersion; ",
            "      if ($observed -ceq $target) {{ Start-Process -FilePath $exe -ErrorAction Stop; exit 0 }} ",
            "    }} catch {{ }} ",
            "  }}; ",
            "  Start-Sleep -Milliseconds 500 ",
            "}}"
        ),
        old_pid = old_pid,
        escaped_exe = escaped_exe,
        exe_stem = exe_stem,
        target = target.replace('\'', "''"),
    )
}

#[cfg(windows)]
fn spawn_windows_post_update_relaunch_helper(
    old_pid: u32,
    exe_path: &std::path::Path,
    target: &str,
) {
    use std::os::windows::process::CommandExt;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const DETACHED_PROCESS: u32 = 0x0000_0008;
    let script = windows_relaunch_script(old_pid, exe_path, target);

    let _ = std::process::Command::new("powershell.exe")
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-WindowStyle",
            "Hidden",
            "-ExecutionPolicy",
            "Bypass",
            "-Command",
            &script,
        ])
        .creation_flags(CREATE_NO_WINDOW | DETACHED_PROCESS)
        .spawn();
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopUpdateInstallResult {
    pub installed: bool,
    pub version: String,
    pub restarting: bool,
}

pub fn is_unreleased_endpoint_error(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    lower.contains("404")
        || lower.contains("not found")
        || lower.contains("valid release json")
        || lower.contains("release not found")
}

/// Shut down all managed sidecar daemons, embedded child WebView2, CueMesh host,
/// and release the `sidecarkit` single-instance lock so Windows NSIS/MSI and Unix
/// bundle replacement never encounter locked binaries or active peer locks.
pub fn shutdown_managed_subsystems(app: &AppHandle<Wry>) {
    crate::desktop_lifecycle::shutdown_all_subsystems(app, sidecarkit::ShutdownReason::AdminStop);
}

fn build_channel_updater(
    app: &AppHandle<Wry>,
    channel: ReleaseChannel,
    restart_after_install: bool,
    #[cfg(windows)] cua_reservation_slot: resident::ReservationSlot,
) -> Result<tauri_plugin_updater::Updater, String> {
    let endpoint = channel.endpoint_url();
    let app_for_exit = app.clone();
    let mut builder = app
        .updater_builder()
        .endpoints(vec![endpoint])
        .map_err(|e| e.to_string())?
        .timeout(Duration::from_secs(15))
        .restart_after_install(restart_after_install)
        .on_before_exit(move || {
            shutdown_managed_subsystems(&app_for_exit);
            app_for_exit.cleanup_before_exit();
            // Release the non-truncating sidecar reservation only after verify
            // and extract finish, immediately before the installer launches.
            #[cfg(windows)]
            cua_reservation_slot.release();
        });

    if channel == ReleaseChannel::Nightly {
        builder = builder.version_comparator(|current, remote| remote.version > current);
    }

    builder.build().map_err(|e| e.to_string())
}

async fn check_channel(
    updater: &tauri_plugin_updater::Updater,
    channel: ReleaseChannel,
) -> Result<Option<tauri_plugin_updater::Update>, String> {
    match updater.check().await {
        Err(tauri_plugin_updater::Error::ReleaseNotFound) if channel == ReleaseChannel::Stable => {
            stable_manifest::check_fallback(updater).await
        }
        result => result.map_err(|e| e.to_string()),
    }
}

fn managed_preview_update_check(
    channel: ReleaseChannel,
    current_version: String,
) -> DesktopUpdateCheckResult {
    DesktopUpdateCheckResult {
        channel,
        endpoint: String::new(),
        current_version,
        available: false,
        available_version: None,
        notes: None,
        notes_i18n: None,
        pub_date: None,
        download_url: None,
        target: None,
        no_release_published: false,
        error: Some(MANAGED_PREVIEW_UPDATE_ERROR.to_owned()),
        is_multi_version_jump: false,
        direct_upgrade_supported: false,
        bridge_required_version: None,
        bridge_download_url: None,
        compare_changelog_url: None,
    }
}

#[tauri::command]
pub async fn check_desktop_app_update(
    app: AppHandle<Wry>,
    channel: Option<String>,
) -> DesktopUpdateCheckResult {
    let parsed_channel = ReleaseChannel::parse(channel.as_deref());
    let current_version = app.package_info().version.to_string();
    if is_managed_preview(&app.config().identifier) {
        return managed_preview_update_check(parsed_channel, current_version);
    }
    let endpoint = parsed_channel.endpoint_url().to_string();

    let updater = match build_channel_updater(
        &app,
        parsed_channel,
        true,
        #[cfg(windows)]
        resident::ReservationSlot::default(),
    ) {
        Ok(u) => u,
        Err(err) => {
            return DesktopUpdateCheckResult {
                channel: parsed_channel,
                endpoint,
                current_version,
                available: false,
                available_version: None,
                notes: None,
                notes_i18n: None,
                pub_date: None,
                download_url: None,
                target: None,
                no_release_published: false,
                error: Some(err),
                is_multi_version_jump: false,
                direct_upgrade_supported: true,
                bridge_required_version: None,
                bridge_download_url: None,
                compare_changelog_url: None,
            };
        }
    };

    match check_channel(&updater, parsed_channel).await {
        Ok(Some(update)) => {
            let (min_direct, bridge_hint) = parse_manifest_bridge_hint(&update.raw_json);
            let eval = dcc_mcp_desktop::app_migration::evaluate_upgrade_path(
                &current_version,
                &update.version,
                min_direct.as_deref(),
                bridge_hint.as_ref(),
                REPO_SLUG,
            );
            DesktopUpdateCheckResult {
                channel: parsed_channel,
                endpoint,
                current_version,
                available: true,
                available_version: Some(update.version),
                notes_i18n: localized_notes(&update.raw_json),
                notes: update.body,
                pub_date: update.date.map(|d| d.to_string()),
                download_url: Some(update.download_url.to_string()),
                target: Some(update.target),
                no_release_published: false,
                error: None,
                is_multi_version_jump: eval.is_multi_version_jump,
                direct_upgrade_supported: eval.direct_upgrade_supported,
                bridge_required_version: eval.bridge_required_version,
                bridge_download_url: eval.bridge_download_url,
                compare_changelog_url: eval.compare_changelog_url,
            }
        }
        Ok(None) => DesktopUpdateCheckResult {
            channel: parsed_channel,
            endpoint,
            current_version,
            available: false,
            available_version: None,
            notes: None,
            notes_i18n: None,
            pub_date: None,
            download_url: None,
            target: None,
            no_release_published: false,
            error: None,
            is_multi_version_jump: false,
            direct_upgrade_supported: true,
            bridge_required_version: None,
            bridge_download_url: None,
            compare_changelog_url: None,
        },
        Err(msg) => {
            let unreleased =
                parsed_channel == ReleaseChannel::Nightly && is_unreleased_endpoint_error(&msg);
            DesktopUpdateCheckResult {
                channel: parsed_channel,
                endpoint,
                current_version,
                available: false,
                available_version: None,
                notes: None,
                notes_i18n: None,
                pub_date: None,
                download_url: None,
                target: None,
                no_release_published: unreleased,
                error: if unreleased { None } else { Some(msg) },
                is_multi_version_jump: false,
                direct_upgrade_supported: true,
                bridge_required_version: None,
                bridge_download_url: None,
                compare_changelog_url: None,
            }
        }
    }
}

fn require_previewed_version(expected: &str, actual: &str) -> Result<(), String> {
    if !expected.is_empty() && expected == actual {
        Ok(())
    } else {
        Err("The available version changed. Check for updates again before installing.".to_owned())
    }
}

#[tauri::command]
pub async fn install_desktop_app_update(
    app: AppHandle<Wry>,
    channel: Option<String>,
    expected_version: String,
    restart_after_install: Option<bool>,
) -> Result<DesktopUpdateInstallResult, String> {
    require_installed_updater(&app.config().identifier)?;
    let parsed_channel = ReleaseChannel::parse(channel.as_deref());
    let should_restart = restart_after_install.unwrap_or(true);
    #[cfg(windows)]
    let cua_reservation_slot = resident::ReservationSlot::default();
    let updater = build_channel_updater(
        &app,
        parsed_channel,
        should_restart,
        #[cfg(windows)]
        cua_reservation_slot.clone(),
    )?;

    let Some(update) = check_channel(&updater, parsed_channel).await? else {
        return Err("No update is currently available on the selected channel.".to_string());
    };

    require_previewed_version(&expected_version, &update.version)?;
    let running_ver = app.package_info().version.to_string();
    let (min_direct, bridge_hint) = parse_manifest_bridge_hint(&update.raw_json);
    let upgrade_eval = dcc_mcp_desktop::app_migration::evaluate_upgrade_path(
        &running_ver,
        &update.version,
        min_direct.as_deref(),
        bridge_hint.as_ref(),
        REPO_SLUG,
    );
    if !upgrade_eval.direct_upgrade_supported {
        let bridge = upgrade_eval
            .bridge_required_version
            .as_deref()
            .unwrap_or("an intermediate version");
        return Err(format!(
            "Direct upgrade from v{running_ver} to v{} requires installing bridge release v{bridge} first.",
            update.version
        ));
    }
    // Avoid downloading a full installer when a resident image is already busy.
    // Preflight is read-only so a failed download never removes the sidecar.
    #[cfg(windows)]
    resident::check_bundled_cua()?;

    let target_version = update.version.clone();
    let mut downloaded: u64 = 0;
    let emit_app = app.clone();
    let emit_ver = target_version.clone();

    let _ = app.emit(
        UPDATER_PROGRESS_EVENT,
        DesktopUpdateProgressPayload {
            phase: "downloading".to_string(),
            version: target_version.clone(),
            downloaded_bytes: 0,
            total_bytes: None,
            percent: 1,
        },
    );

    let verified_bytes = update
        .download(
            move |chunk_len, content_length| {
                downloaded = downloaded.saturating_add(chunk_len as u64);
                let percent = match content_length.filter(|len| *len > 0) {
                    Some(total) => ((downloaded.saturating_mul(95)) / total).clamp(1, 95) as u8,
                    None => 50,
                };
                let _ = emit_app.emit(
                    UPDATER_PROGRESS_EVENT,
                    DesktopUpdateProgressPayload {
                        phase: "downloading".to_string(),
                        version: emit_ver.clone(),
                        downloaded_bytes: downloaded,
                        total_bytes: content_length,
                        percent,
                    },
                );
            },
            || {},
        )
        .await
        .map_err(|e| e.to_string())?;

    // A resident host can start during the download and is not necessarily ours.
    // Reject before recording a handoff, arming a restart, or stopping any work.
    // Keep the reservation stored in the updater's `on_before_exit` slot so it
    // stays held through signature verification and extraction.
    #[cfg(windows)]
    cua_reservation_slot.store(resident::reserve_bundled_cua()?);

    // Persist a post-update handoff marker so the relaunched client immediately
    // re-syncs Gateway, CueMesh, and already-running DCC instances.
    let current_version = app.package_info().version.to_string();
    if write_update_handoff_marker(&update_handoff_path(), &current_version, &target_version)
        .is_err()
    {
        #[cfg(windows)]
        cua_reservation_slot.restore();
        return Err(
            "Cannot save update progress. Check disk space and permissions, then retry.".to_owned(),
        );
    }

    let _ = app.emit(
        UPDATER_PROGRESS_EVENT,
        DesktopUpdateProgressPayload {
            phase: "installing".to_string(),
            version: target_version.clone(),
            downloaded_bytes: 0,
            total_bytes: None,
            percent: 98,
        },
    );

    // On Windows, arm a detached relaunch watchdog before tearing down and invoking
    // the OS installer so both NSIS passive and WiX MSI upgrades reliably reopen the app.
    #[cfg(windows)]
    if should_restart {
        if let Ok(exe_path) = std::env::current_exe() {
            spawn_windows_post_update_relaunch_helper(
                std::process::id(),
                &exe_path,
                &target_version,
            );
        }
    }

    // Release managed sidecars before launching OS installer replacement.
    shutdown_managed_subsystems(&app);

    if let Err(err) = update.install(verified_bytes) {
        #[cfg(windows)]
        cua_reservation_slot.restore();
        return Err(format!("Failed to apply verified update: {err}"));
    }

    let _ = app.emit(
        UPDATER_PROGRESS_EVENT,
        DesktopUpdateProgressPayload {
            phase: "ready".to_string(),
            version: target_version.clone(),
            downloaded_bytes: 0,
            total_bytes: None,
            percent: 100,
        },
    );

    #[cfg(not(windows))]
    if should_restart {
        app.restart();
    }

    #[cfg(windows)]
    if should_restart {
        let exit_app = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(250));
            exit_app.exit(0);
        });
    }

    Ok(DesktopUpdateInstallResult {
        installed: true,
        version: target_version,
        restarting: should_restart,
    })
}

#[tauri::command]
pub fn prepare_for_desktop_update(app: AppHandle<Wry>) -> Result<(), String> {
    require_installed_updater(&app.config().identifier)?;
    #[cfg(windows)]
    resident::check_bundled_cua()?;
    shutdown_managed_subsystems(&app);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn managed_preview_has_no_public_updater_target_for_any_requested_channel() {
        let identifier = "dev.dcc-mcp.desktop.preview-managed";
        assert!(is_managed_preview(identifier));
        assert_eq!(
            require_installed_updater(identifier).unwrap_err(),
            MANAGED_PREVIEW_UPDATE_ERROR
        );
        for raw in [
            None,
            Some("stable"),
            Some("nightly"),
            Some("preview"),
            Some("canary"),
        ] {
            let response =
                managed_preview_update_check(ReleaseChannel::parse(raw), "0.1.20".into());
            assert_eq!(response.current_version, "0.1.20");
            assert!(response.endpoint.is_empty());
            assert!(!response.available);
            assert!(!response.direct_upgrade_supported);
            assert!(!response.no_release_published);
            assert!(response.available_version.is_none());
            assert!(response.download_url.is_none());
            assert!(response.bridge_download_url.is_none());
            assert!(response.compare_changelog_url.is_none());
            assert_eq!(
                response.error.as_deref(),
                Some(MANAGED_PREVIEW_UPDATE_ERROR)
            );
        }
        let installed: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let installed_identifier = installed["identifier"].as_str().unwrap();
        assert!(!is_managed_preview(installed_identifier));
        assert!(require_installed_updater(installed_identifier).is_ok());
        assert_eq!(
            ReleaseChannel::Stable.endpoint_url().as_str(),
            STABLE_UPDATER_ENDPOINT
        );
        assert_eq!(
            ReleaseChannel::Nightly.endpoint_url().as_str(),
            NIGHTLY_UPDATER_ENDPOINT
        );
    }

    #[test]
    fn unconfirmed_handoff_survives_until_the_new_binary_starts() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("handoff.json");
        assert!(read_update_handoff(&path, "1.0.0").unwrap().is_none());
        std::fs::write(&path, b"{").unwrap();
        assert!(read_update_handoff(&path, "1.0.0").is_err());
        assert!(write_update_handoff_marker(&path.join("blocked"), "1.0.0", "2.0.0").is_err());
        write_update_handoff_marker(&path, "1.0.0", "2.0.0").unwrap();
        let marker = read_update_handoff(&path, "1.0.0").unwrap().unwrap();
        assert_eq!(marker.to_version, "2.0.0");
        for _ in 0..2 {
            assert_eq!(
                read_update_handoff(&path, "1.0.0").unwrap().unwrap(),
                marker
            );
        }
        assert!(read_update_handoff(&path, "0.9.0").unwrap().is_none());
        assert_eq!(
            read_update_handoff(&path, "2.0.0").unwrap().unwrap(),
            marker
        );
        assert!(!path.exists());
    }
    #[cfg(windows)]
    #[test]
    fn relaunch_waits_for_the_selected_version_without_launching_a_real_app() {
        use std::os::windows::process::CommandExt;
        let fixture = tempfile::NamedTempFile::new().unwrap().into_temp_path();
        let script = windows_relaunch_script(42, &fixture, "2.0.0").replace(
            "[System.Diagnostics.FileVersionInfo]::GetVersionInfo($exe).ProductVersion",
            "(Read-FixtureVersion)",
        );
        let stubs = r#"
            $script:attempt = 0
            function Get-Process { return $null }
            $script:sleeps = 0
            function Start-Sleep { $script:sleeps++; if ($script:sleeps -gt 3) { exit 9 } }
            function Read-FixtureVersion {
                $script:attempt++
                if ($script:attempt -eq 1) { return '1.0.0' }
                return '2.0.0'
            }
            function Start-Process { Write-Output "launch-attempt-$script:attempt" }
        "#;
        let output = std::process::Command::new("powershell.exe")
            .creation_flags(0x0800_0000)
            .args(["-NoLogo", "-NoProfile", "-NonInteractive", "-Command"])
            .arg(format!("{stubs}\n{script}"))
            .output()
            .unwrap();
        assert!(output.status.success());
        assert_eq!(
            String::from_utf8_lossy(&output.stdout).trim(),
            "launch-attempt-2"
        );
    }

    // No windows, production profile or installer. Use the actual updater plugin's public
    // builder on Tauri's mock runtime, with its ordinary HTTPS and SemVer policies intact.
    fn metadata_app(version: &str) -> tauri::App<tauri::test::MockRuntime> {
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        context.package_info_mut().version = version.parse().unwrap();
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        context
            .config_mut()
            .plugins
            .0
            .insert("updater".into(), config["plugins"]["updater"].clone());
        tauri::test::mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .build(context)
            .unwrap()
    }

    // Restored metadata is not proof that any package is authentic or installable. Stop at
    // selection/preview (the plugin still enforces signed version binding on restoration).
    fn assert_localized_restore(metadata: serde_json::Value) {
        let app = metadata_app("0.0.0");
        let updater = app
            .updater_builder()
            .target("windows-x86_64")
            .configure_client(|_| panic!("restoring a manifest must not make a network request"))
            .build()
            .unwrap();
        let update = updater.restore_update(metadata.clone()).unwrap().unwrap();
        assert_eq!(Some(update.version.as_str()), metadata["version"].as_str());
        assert_eq!(update.body.as_deref(), metadata["notes"].as_str());
        assert!(update.body.as_ref().is_some_and(|n| !n.trim().is_empty()));
        assert_eq!(update.raw_json, metadata);
        let authored = metadata["notes_i18n"].as_object().unwrap();
        let presented = localized_notes(&update.raw_json).unwrap();
        assert_eq!(presented.len(), authored.len());
        for (locale, note) in authored {
            assert_eq!(presented[locale], note.as_str().unwrap().trim());
        }
        assert_eq!(update.target, "windows-x86_64");
    }

    #[test]
    fn restores_offline_multilingual_metadata_through_tauri_updater() {
        assert_localized_restore(serde_json::json!({
            "version": "1.0.0", "notes": "## Updates\n- Native preview",
            "notes_i18n": {"en-US":"## Updates\n- Native preview", "zh-CN":"## 更新\n- 本地预览", "ja-JP":"## 更新\n- プレビュー"},
            "platforms": {"windows-x86_64": {"url": "https://example.invalid/not-a-package", "signature": "fixture-only"}}
        }));
    }

    /// Point DCC_MCP_QA_UPDATER_MANIFEST at a producer-generated static JSON containing
    /// authored notes, a future version (>0.0.0) and a Windows x64 entry. No network I/O.
    #[test]
    #[ignore = "requires an explicitly supplied producer-generated local manifest"]
    fn restores_author_supplied_manifest_without_downloading_package() {
        let path = std::env::var_os("DCC_MCP_QA_UPDATER_MANIFEST").expect("supply manifest path");
        let bytes = std::fs::read(path).unwrap();
        assert_localized_restore(serde_json::from_slice(&bytes).unwrap());
    }

    /// Opt-in read-only HTTPS regression; never run as a required offline CI check. Select
    /// only the published v0.1.3 metadata from GitHub, not the installer it references.
    #[test]
    #[ignore = "requires network access to the official immutable v0.1.3 release manifest"]
    fn checks_published_legacy_manifest_without_downloading_package() {
        const MANIFEST: &str =
            "https://github.com/dcc-mcp/dcc-mcp-desktop/releases/download/v0.1.3/latest.json";
        let app = metadata_app("0.1.2");
        let updater = app
            .updater_builder()
            .target("windows-x86_64")
            .endpoints(vec![MANIFEST.parse().unwrap()])
            .unwrap()
            .timeout(Duration::from_secs(20))
            .build()
            .unwrap();
        let update = tauri::async_runtime::block_on(updater.check())
            .unwrap()
            .unwrap();
        assert_eq!(update.version, "0.1.3");
        assert!(update.body.as_ref().is_some_and(|n| !n.trim().is_empty()));
        assert_eq!(update.body.as_deref(), update.raw_json["notes"].as_str());
        assert!(localized_notes(&update.raw_json).is_none());
    }

    #[test]
    fn do_not_install_an_unseen_replacement_version() {
        assert!(require_previewed_version("0.1.4", "0.1.4").is_ok());
        assert!(require_previewed_version("0.1.4", "0.1.5").is_err());
        assert!(require_previewed_version("0.1.4", "0.1.4-beta.1").is_err());
        assert!(require_previewed_version("", "0.1.4").is_err());
    }

    #[test]
    fn localized_notes_copy_only_authored_bounded_text() {
        let manifest = serde_json::json!({"version": "0.1.3", "notes": "legacy",
            "notes_i18n": {"en-US": "  Notes  ", "zh-CN": "中文", "ja-JP": "あ".repeat(5500),
                "unexpected-locale": "must not pass"}});
        let result = localized_notes(&manifest).unwrap();
        assert_eq!(result.len(), 2);
        assert_eq!(result["en-US"], "Notes");
        assert_eq!(result["zh-CN"], "中文");
        assert_eq!(manifest["notes"], "legacy");
    }

    #[test]
    fn malformed_or_legacy_manifest_does_not_fabricate_translations() {
        for manifest in [
            serde_json::json!({"notes": "legacy"}),
            serde_json::json!({"notes_i18n": ["not a map"]}),
            serde_json::json!({"notes_i18n": {"zh-CN": 123, "ja-JP": " \n"}}),
        ] {
            assert!(localized_notes(&manifest).is_none());
        }
    }

    #[test]
    fn resolves_stable_and_nightly_https_endpoints() {
        assert_eq!(ReleaseChannel::parse(None), ReleaseChannel::Stable);
        assert_eq!(
            ReleaseChannel::parse(Some("stable")),
            ReleaseChannel::Stable
        );
        assert_eq!(
            ReleaseChannel::parse(Some("NIGHTLY")),
            ReleaseChannel::Nightly
        );
        assert_eq!(
            ReleaseChannel::Stable.endpoint_url().as_str(),
            STABLE_UPDATER_ENDPOINT
        );
        assert_eq!(
            ReleaseChannel::Nightly.endpoint_url().as_str(),
            NIGHTLY_UPDATER_ENDPOINT
        );
    }

    #[test]
    fn classifies_unreleased_github_404_distinctly_from_network_or_signature_errors() {
        assert!(is_unreleased_endpoint_error(
            "Could not fetch a valid release JSON from the remote"
        ));
        assert!(is_unreleased_endpoint_error(
            "HTTP status client error (404 Not Found)"
        ));
        assert!(!is_unreleased_endpoint_error(
            "signature verification failed"
        ));
    }

    #[test]
    fn fallback_is_bound_to_an_uploaded_package_on_the_exact_stable_tag() {
        let app = metadata_app("0.1.0");
        let updater = app
            .updater_builder()
            .target("windows-x86_64")
            .configure_client(|_| panic!("offline fixture"))
            .build()
            .unwrap();
        let base = format!("https://github.com/{REPO_SLUG}/releases/download/v0.1.13");
        let assets = ["latest.json", "buddy.exe", "buddy.exe.sig"]
            .map(|name| serde_json::json!({"name":name, "state":"uploaded", "size":1024}));
        let release = serde_json::from_value(serde_json::json!({
            "tag_name": "v0.1.13", "draft": false, "prerelease": false,
            "assets": assets
        }))
        .unwrap();
        let manifest = serde_json::json!({
            "version":"0.1.13", "min_direct_from":"0.1.2",
            "platforms":{"windows-x86_64":{"signature":"invalid", "url":format!("{base}/buddy.exe")}}
        });
        let restored = stable_manifest::restore(&updater, &release, manifest.clone())
            .unwrap()
            .unwrap();
        assert!(restored.verify(b"unsigned synthetic package").is_err());
        let bare = serde_json::from_value(serde_json::json!({
            "tag_name": "0.1.13", "draft": false, "prerelease": false, "assets": assets
        }))
        .unwrap();
        assert!(stable_manifest::restore(&updater, &bare, manifest.clone()).is_err());
        let mut bare_manifest = manifest.clone();
        bare_manifest["platforms"]["windows-x86_64"]["url"] =
            format!("https://github.com/{REPO_SLUG}/releases/download/0.1.13/buddy.exe").into();
        let bare_update = stable_manifest::restore(&updater, &bare, bare_manifest)
            .unwrap()
            .unwrap();
        assert_eq!(bare_update.version, "0.1.13");
        assert!(bare_update.verify(b"unsigned synthetic package").is_err());
        assert_eq!(
            parse_manifest_bridge_hint(&restored.raw_json).0.as_deref(),
            Some("0.1.2")
        );
        let current = metadata_app("0.1.13");
        let current = current
            .updater_builder()
            .target("windows-x86_64")
            .build()
            .unwrap();
        assert!(
            stable_manifest::restore(&current, &release, manifest.clone())
                .unwrap()
                .is_none()
        );
        for url in [
            "https://example.invalid/buddy.exe".to_owned(),
            format!("{base}/missing.exe"),
            format!("{base}/../v0.1.12/buddy.exe"),
        ] {
            let mut bad = manifest.clone();
            bad["platforms"]["windows-x86_64"]["url"] = url.into();
            assert!(stable_manifest::restore(&updater, &release, bad).is_err());
        }
        let mut invalid_floor = manifest.clone();
        invalid_floor["min_direct_from"] = "broken".into();
        assert!(stable_manifest::restore(&updater, &release, invalid_floor).is_err());
        let mut bad = manifest.clone();
        bad["bridge_release"] =
            serde_json::json!({"version":"0.1.2","url":"https://example.invalid/"});
        assert!(stable_manifest::restore(&updater, &release, bad).is_err());
        let mut bad = manifest;
        bad["version"] = "0.2.0".into();
        assert!(stable_manifest::restore(&updater, &release, bad).is_err());
    }
}
