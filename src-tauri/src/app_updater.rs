//! Single-responsibility Tauri v2 Desktop Client Auto-Updater (`app_updater`).
//!
//! Supports:
//! - Runtime switching between `stable` (`latest.json`) and `nightly` (`latest-nightly.json`)
//!   GitHub Releases signed update streams.
//! - Real-time byte-accurate download progress events (`desktop://updater-progress`).
//! - Graceful pre-install shutdown of managed sidecars (`dcc-mcp-server`, `agent-buddy-daemon`,
//!   ACP agent sessions, native voice) before Windows NSIS/MSI or macOS/Linux bundle replacement
//!   so open child binary handles never block installer file replacement.

use serde::Serialize;
use std::collections::BTreeMap;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Url, Wry};
use tauri_plugin_updater::UpdaterExt;

pub const STABLE_UPDATER_ENDPOINT: &str =
    "https://github.com/dcc-mcp/dcc-mcp-desktop/releases/latest/download/latest.json";
pub const NIGHTLY_UPDATER_ENDPOINT: &str =
    "https://github.com/dcc-mcp/dcc-mcp-desktop/releases/download/nightly/latest-nightly.json";
pub const UPDATER_PROGRESS_EVENT: &str = "desktop://updater-progress";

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
        });

    if channel == ReleaseChannel::Nightly {
        builder = builder.version_comparator(|current, remote| remote.version > current);
    }

    builder.build().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn check_desktop_app_update(
    app: AppHandle<Wry>,
    channel: Option<String>,
) -> DesktopUpdateCheckResult {
    let parsed_channel = ReleaseChannel::parse(channel.as_deref());
    let endpoint = parsed_channel.endpoint_url().to_string();
    let current_version = app.package_info().version.to_string();

    let updater = match build_channel_updater(&app, parsed_channel, true) {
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
            };
        }
    };

    match updater.check().await {
        Ok(Some(update)) => DesktopUpdateCheckResult {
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
        },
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
        },
        Err(err) => {
            let msg = err.to_string();
            let unreleased = is_unreleased_endpoint_error(&msg);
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
    let parsed_channel = ReleaseChannel::parse(channel.as_deref());
    let should_restart = restart_after_install.unwrap_or(true);
    let updater = build_channel_updater(&app, parsed_channel, should_restart)?;

    let Some(update) = updater.check().await.map_err(|e| e.to_string())? else {
        return Err("No update is currently available on the selected channel.".to_string());
    };

    require_previewed_version(&expected_version, &update.version)?;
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

    let finish_app = app.clone();
    let finish_ver = target_version.clone();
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
            move || {
                let _ = finish_app.emit(
                    UPDATER_PROGRESS_EVENT,
                    DesktopUpdateProgressPayload {
                        phase: "installing".to_string(),
                        version: finish_ver,
                        downloaded_bytes: 0,
                        total_bytes: None,
                        percent: 98,
                    },
                );
            },
        )
        .await
        .map_err(|e| e.to_string())?;

    // Release managed sidecars before launching OS installer replacement.
    shutdown_managed_subsystems(&app);

    update
        .install(verified_bytes)
        .map_err(|e| format!("Failed to apply verified update: {e}"))?;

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

    Ok(DesktopUpdateInstallResult {
        installed: true,
        version: target_version,
        restarting: should_restart,
    })
}

#[tauri::command]
pub fn prepare_for_desktop_update(app: AppHandle<Wry>) {
    shutdown_managed_subsystems(&app);
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
