#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod agent_install;
mod agent_workspace;
mod app_updater;
mod assay_bridge;
mod browser_webview;
mod client_health;
mod clipboard;
mod commands;
mod computer_control;
#[cfg(windows)]
mod cua_navigation;
mod cuemesh;
mod cuemesh_host;
mod dcc_setup;
mod dcc_viewport;
mod debug_bridge;
mod debug_commands;
mod deep_link;
mod desktop_lifecycle;
mod external_sessions;
#[cfg(windows)]
use dcc_mcp_desktop::embedded_assistant;
use dcc_mcp_desktop::startup_diagnostic;
use desktop_lifecycle::{DesktopLifecycleState, StartupPhase};
mod feed_engine;
mod lan_diagnostics;
mod live_call;
mod live_call_commands;
mod magpie;
mod private_display;
mod private_monitor;
mod provisioner;
mod runtime_update;
mod script_automation;
mod sidecar;
mod skill_exports;
mod skills;
mod tray;
mod voice_runtime;
#[cfg(windows)]
mod voice_surface;
use dcc_mcp_desktop::voice;
mod webview_permissions;
mod window_frame;
mod workbench_bridge;

#[cfg(windows)]
use embedded_assistant::preview::restrict_invoke;

#[cfg(not(windows))]
fn restrict_invoke(
    handler: impl Fn(tauri::ipc::Invoke<Wry>) -> bool + Send + Sync + 'static,
) -> impl Fn(tauri::ipc::Invoke<Wry>) -> bool + Send + Sync + 'static {
    handler
}

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, RunEvent, WindowEvent, Wry};

#[tauri::command]
fn get_migration_status(
    report: tauri::State<'_, Arc<dcc_mcp_desktop::app_migration::MigrationRunReport>>,
) -> dcc_mcp_desktop::app_migration::MigrationRunReport {
    (**report).clone()
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct NativeRecoveryProbe {
    compatible_release: Option<NativeCompatibleRelease>,
    available: bool,
    offline: bool,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct NativeCompatibleRelease {
    version: String,
    download_url: String,
    notes_url: String,
}

/// Fetch the signed Stable manifest in the native HTTP client so the recovery
/// WebView never depends on CORS or the update feed's redirect headers.
#[tauri::command(async)]
async fn probe_compatible_release(required_version: Option<String>) -> NativeRecoveryProbe {
    let running = env!("CARGO_PKG_VERSION");
    let compatibility = dcc_mcp_desktop::app_migration::inspect_profile_compatibility(
        &migration_paths(),
        running,
        None,
    );
    let floor = max_compatible_version(
        required_version.as_deref(),
        compatibility.required_version.as_deref(),
    );
    match probe_native_compatible_release(running, floor.clone()).await {
        NativeProbeOutcome::Verified(_, url) => {
            let version = stable_version_from_release_url(&url).unwrap_or_default();
            let release = NativeCompatibleRelease {
                version: version.clone(),
                download_url: url.clone(),
                notes_url: url,
            };
            NativeRecoveryProbe {
                compatible_release: Some(release),
                available: true,
                offline: false,
            }
        }
        NativeProbeOutcome::NoCompatiblePackage => NativeRecoveryProbe {
            compatible_release: None,
            available: false,
            offline: false,
        },
        NativeProbeOutcome::Unavailable => NativeRecoveryProbe {
            compatible_release: None,
            available: false,
            offline: true,
        },
    }
}

fn startup_milestone(message: &str) {
    static ENTRY: OnceLock<Instant> = OnceLock::new();
    let elapsed = ENTRY.get_or_init(Instant::now).elapsed().as_millis();
    startup_diagnostic(&format!("{message} elapsed_ms={elapsed}"));
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct StartupTiming {
    entry_ms: u64,
    origin_ms: u64,
    render_ms: u64,
    commit_ms: u64,
}

#[derive(Debug, PartialEq, Eq)]
enum StartupSignal {
    Committed,
    LoadFailed,
    Watchdog,
}

struct StartupRevealState {
    signal: mpsc::SyncSender<StartupSignal>,
    fallback: std::sync::Mutex<StartupFallback>,
}

#[derive(Default)]
struct StartupFallback {
    document_loaded: bool,
    expired: bool,
    progress_due: bool,
    progress_shown: bool,
}

impl StartupRevealState {
    // The watchdog may expose index.html's existing #desktop-startup, but
    // never an empty WebView2 controller. Load and timeout can arrive in
    // either order, including a load before Tauri calls setup.
    fn update_fallback(&self, update: impl FnOnce(&mut StartupFallback)) {
        let mut fallback = self
            .fallback
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        update(&mut fallback);
        if fallback.document_loaded && fallback.expired {
            let _ = self.signal.try_send(StartupSignal::Watchdog);
        }
    }
}

// WebView2 pumps native messages while creating a controller. Keep the
// auxiliary builders out of that loop until reveal, then admit one at a time.
struct DeferredWebviews(tokio::sync::Semaphore);

impl DeferredWebviews {
    async fn acquire<R: tauri::Runtime>(
        app: &AppHandle<R>,
    ) -> Option<tokio::sync::SemaphorePermit<'_>> {
        if desktop_lifecycle::is_exiting(app) {
            return None;
        }
        let gate = app.try_state::<Self>()?.inner();
        let permit = gate.0.acquire().await.ok()?;
        (!desktop_lifecycle::is_exiting(app)).then_some(permit)
    }
}

// Tauri creates main before setup, so register the IPC receiver at build time.
fn register_startup_reveal<R: tauri::Runtime>(
    builder: tauri::Builder<R>,
) -> (tauri::Builder<R>, mpsc::Receiver<StartupSignal>) {
    let (signal, receiver) = mpsc::sync_channel(1);
    let builder = builder
        .manage(StartupRevealState {
            signal,
            fallback: Default::default(),
        })
        .manage(DeferredWebviews(tokio::sync::Semaphore::new(0)));
    (builder, receiver)
}

#[tauri::command]
fn complete_startup(
    state: tauri::State<'_, StartupRevealState>,
    timing: Option<StartupTiming>,
    failed: Option<bool>,
) {
    startup_milestone("frontend requested main window reveal");
    if let Some(timing) = timing {
        startup_diagnostic(&format!(
            "main navigation entry_ms={} origin_ms={} render_ms={} commit_ms={}",
            timing.entry_ms, timing.origin_ms, timing.render_ms, timing.commit_ms
        ));
    }
    let signal = if failed == Some(true) {
        StartupSignal::LoadFailed
    } else {
        StartupSignal::Committed
    };
    // Never block IPC on duplicate commits or a late request after timeout.
    let _ = state.signal.try_send(signal);
}

fn is_panel_launch<R: tauri::Runtime>(app: &AppHandle<R>) -> bool {
    app.try_state::<deep_link::Launch>()
        .is_some_and(|mode| *mode == deep_link::Launch::Panel)
}

fn keep_in_tray<R: tauri::Runtime>(app: &AppHandle<R>, signal: &StartupSignal) -> bool {
    is_panel_launch(app)
        && matches!(signal, StartupSignal::Committed)
        && app.get_window("main").is_some()
}

// The loading surface lives in the main document. Show it on slow starts
// without creating a second webview or admitting auxiliary windows early.
fn show_startup_progress<R: tauri::Runtime>(app: &AppHandle<R>) {
    if is_panel_launch(app) {
        return;
    }
    let state = app.state::<StartupRevealState>();
    let ready = {
        let fallback = state
            .fallback
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        fallback.document_loaded
            && fallback.progress_due
            && !fallback.expired
            && !fallback.progress_shown
    };
    if !ready || desktop_lifecycle::is_exiting(app) {
        return;
    }
    let Some(window) = app.get_window("main") else {
        return;
    };
    if matches!(window.is_visible(), Ok(false)) && window.show().is_ok() {
        state.update_fallback(|fallback| fallback.progress_shown = true);
        if let Some(lifecycle) = app.try_state::<Arc<DesktopLifecycleState>>() {
            lifecycle.mark_window_visible(app, true);
        }
        startup_milestone("main startup progress visible");
    }
}

/// Decide the close-request visibility transition. A visible window is handed to the
/// frontend (`ask` / `minimize_to_tray` / `quit_app`), so visibility stays true until it
/// actually hides; only a hide or a failed frontend notification clears the flag.
fn handle_close_requested<R: tauri::Runtime>(window: &tauri::Window<R>) {
    let hidden = if window.is_visible().unwrap_or(false) {
        if window.emit("desktop://close-requested", ()).is_err() {
            window.hide().is_ok()
        } else {
            false
        }
    } else {
        window.hide().is_ok()
    };
    if hidden {
        #[cfg(windows)]
        cuemesh_host::temporary_chat::retire_window();
        if let Some(lifecycle) = window
            .app_handle()
            .try_state::<Arc<DesktopLifecycleState>>()
        {
            lifecycle.mark_window_visible(window.app_handle(), false);
        }
    }
}

/// Publish `Ready` only after window reveal and background starts have completed.
/// A hidden tray-resident window stays healthy at `WindowRevealed`, and a disabled
/// Buddy is ready as soon as the window reveal succeeds. Called both from reveal and
/// from `buddy://status` so a slow daemon spawn still advances the phase.
fn complete_startup_ready<R: tauri::Runtime>(app: &AppHandle<R>, buddy_disabled: bool) {
    if let Some(lifecycle) = app.try_state::<Arc<DesktopLifecycleState>>() {
        lifecycle.complete_startup_ready(app, buddy_disabled);
    }
}

/// Route a completed frontend hide through the native window so lifecycle visibility
/// stays in sync with the actual window state.
#[tauri::command]
fn hide_main_window<R: tauri::Runtime>(window: tauri::Window<R>) -> Result<(), String> {
    if window.label() != "main" {
        return Err("only the main window can be hidden to the tray".to_string());
    }
    window.hide().map_err(|error| error.to_string())?;
    #[cfg(windows)]
    cuemesh_host::temporary_chat::retire_window();
    if let Some(lifecycle) = window
        .app_handle()
        .try_state::<Arc<DesktopLifecycleState>>()
    {
        lifecycle.mark_window_visible(window.app_handle(), false);
    }
    Ok(())
}

fn reveal_main_window<R: tauri::Runtime>(app: &AppHandle<R>, signal: StartupSignal) {
    if desktop_lifecycle::is_exiting(app) {
        return;
    }
    // If the user hid the progress window, a late service response must
    // not reopen it or take focus away from the current application.
    let shown = app
        .state::<StartupRevealState>()
        .fallback
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .progress_shown;
    // An editor asks for the local services. Leave it in front and initialize
    // Desktop in its ordinary tray-resident state until an explicit show request.
    let background = keep_in_tray(app, &signal);
    let mut reveal_failed = false;
    if let Some(window) = app
        .get_window("main")
        .filter(|w| !shown && !background && matches!(w.is_visible(), Ok(false)))
    {
        if window.show().is_ok() {
            startup_milestone(match signal {
                StartupSignal::Committed => "main window revealed by frontend",
                StartupSignal::LoadFailed => "main window revealed after frontend error",
                StartupSignal::Watchdog => "main window revealed by watchdog",
            });
            let _ = window.set_focus();
        } else {
            reveal_failed = true;
            startup_milestone("main window show failed");
        }
    }
    let window = app
        .get_window("main")
        .is_some_and(|w| w.is_visible().unwrap_or(false));
    if let Some(lifecycle) = app.try_state::<Arc<DesktopLifecycleState>>() {
        // `shown` means the user hid the startup progress window to the tray; that
        // hidden state is healthy and must not overwrite visibility with false.
        if !shown {
            lifecycle.mark_window_visible(app, window);
        }
        // A hidden tray-resident window (`shown`) is healthy once reveal has not failed.
        // Only an actual show failure or a missing/invisible main window is unready.
        if reveal_failed || (!shown && !background && !window) {
            desktop_lifecycle::report_unready_startup(
                app,
                "main window is not visible after reveal",
            );
            lifecycle.report_startup_failure(app);
        } else {
            lifecycle.reveal_startup_phase(app);
        }
    }
    complete_startup_ready(app, sidecar::buddy::is_buddy_disabled_by_env());
    // The single startup receiver reaches this point once, including on error
    // or watchdog timeout. No auxiliary WebView is created just by releasing it.
    app.state::<DeferredWebviews>().0.add_permits(1);
}

fn await_startup_reveal<R: tauri::Runtime>(
    app: &AppHandle<R>,
    receiver: mpsc::Receiver<StartupSignal>,
) {
    startup_milestone("main window setup ready");
    // A single receiver owns both the normal reveal and the watchdog fallback.
    if let Ok(signal) = receiver.try_recv() {
        reveal_main_window(app, signal);
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        const PROGRESS_DELAY: Duration = Duration::from_millis(800);
        const WATCHDOG: Duration = Duration::from_secs(6);
        let mut result = receiver.recv_timeout(PROGRESS_DELAY);
        if matches!(result, Err(mpsc::RecvTimeoutError::Timeout)) {
            app.state::<StartupRevealState>()
                .update_fallback(|fallback| fallback.progress_due = true);
            let handle = app.clone();
            let _ = app.run_on_main_thread(move || show_startup_progress(&handle));
            result = receiver.recv_timeout(WATCHDOG - PROGRESS_DELAY);
        }
        let signal = match result {
            Ok(signal) => signal,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                startup_milestone("main window watchdog expired");
                if let Some(lifecycle) = app.try_state::<Arc<DesktopLifecycleState>>() {
                    lifecycle.set_startup_phase(&app, StartupPhase::WindowWatchdog);
                    desktop_lifecycle::report_unready_startup(
                        &app,
                        "main window reveal did not complete within the startup budget",
                    );
                }
                app.state::<StartupRevealState>()
                    .update_fallback(|fallback| fallback.expired = true);
                // A late frontend signal can still win before document load.
                let Ok(signal) = receiver.recv() else { return };
                signal
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => return,
        };
        let handle = app.clone();
        if app
            .run_on_main_thread(move || reveal_main_window(&handle, signal))
            .is_err()
        {
            startup_milestone("main window reveal dispatch failed");
        }
    });
}

fn start_gateway_in_background<R: tauri::Runtime>(
    manager: Arc<sidecar::SidecarManager<R>>,
) -> tauri::async_runtime::JoinHandle<Result<sidecar::SidecarStatus, String>> {
    tauri::async_runtime::spawn_blocking(move || manager.start())
}

fn buddy_status_needs_readiness_report(status: &sidecar::BuddySidecarStatus) -> bool {
    status.mode != "disabled" && status.state != sidecar::SidecarState::Running
}

fn start_buddy_in_background<R: tauri::Runtime>(
    app: AppHandle<R>,
    manager: Arc<sidecar::BuddySidecarManager<R>>,
    lifecycle: Arc<desktop_lifecycle::DesktopLifecycleState>,
) -> tauri::async_runtime::JoinHandle<Result<sidecar::BuddySidecarStatus, String>> {
    tauri::async_runtime::spawn_blocking(move || {
        let res = manager.start_or_adopt();
        match &res {
            Ok(st) => {
                let owned = !st.adopted && st.mode == "bundled";
                lifecycle.register_sidecar(sidecar::BUDDY_SIDECAR, "", st.pid, owned);
                if buddy_status_needs_readiness_report(st) {
                    desktop_lifecycle::report_unready_startup(
                        &app,
                        &format!("agent-buddy daemon not running: {:?}", st.state),
                    );
                }
            }
            Err(error) => desktop_lifecycle::report_unready_startup(
                &app,
                &format!("agent-buddy handshake failed: {error}"),
            ),
        }
        res
    })
}

fn start_cuemesh_in_background<R: tauri::Runtime>(
    manager: Arc<cuemesh_host::CueMeshHostManager<R>>,
) -> tauri::async_runtime::JoinHandle<Result<cuemesh_host::CueMeshHostStatus, String>> {
    tauri::async_runtime::spawn(async move { manager.initial_status().await })
}

#[cfg(windows)]
fn start_portable_launcher() -> Result<bool, String> {
    use std::os::windows::process::CommandExt;
    if std::env::var_os("DCC_MCP_DESKTOP_CUEMESH_TOKEN").is_some() {
        return Ok(false);
    }
    let executable = std::env::current_exe().map_err(|error| error.to_string())?;
    let Some(directory) = executable.parent() else {
        return Ok(false);
    };
    let launcher = directory.join("start-preview.ps1");
    if !launcher.is_file() || !directory.join("cuemesh.exe").is_file() {
        return Ok(false);
    }
    std::process::Command::new("powershell.exe")
        .args([
            "-NoLogo",
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
        ])
        .arg(launcher)
        .current_dir(directory)
        .creation_flags(0x08000000)
        .spawn()
        .map_err(|error| format!("Unable to start the desktop launcher: {error}"))?;
    Ok(true)
}

const OFFICIAL_RELEASES_URL: &str = "https://github.com/dcc-mcp/dcc-mcp-desktop/releases";
const STABLE_MANIFEST_URL: &str =
    "https://github.com/dcc-mcp/dcc-mcp-desktop/releases/latest/download/latest.json";
const GITHUB_RELEASES_API_URL: &str =
    "https://api.github.com/repos/dcc-mcp/dcc-mcp-desktop/releases?per_page=20";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum NativeRecoveryLocale {
    EnUs,
    ZhCn,
    JaJp,
}

impl NativeRecoveryLocale {
    fn from_tag(raw: &str) -> Option<Self> {
        let normalized = raw
            .trim()
            .split(['.', '@'])
            .next()
            .unwrap_or_default()
            .trim();
        let lower = normalized.to_ascii_lowercase();
        if lower.starts_with("zh") {
            Some(Self::ZhCn)
        } else if lower.starts_with("ja") {
            Some(Self::JaJp)
        } else if lower.starts_with("en") {
            Some(Self::EnUs)
        } else {
            None
        }
    }
}

fn detect_native_recovery_locale(
    paths: &dcc_mcp_desktop::app_migration::MigrationRuntimePaths,
) -> NativeRecoveryLocale {
    if let Ok(explicit) = std::env::var("DCC_BUDDY_LOCALE") {
        if let Some(locale) = NativeRecoveryLocale::from_tag(&explicit) {
            return locale;
        }
    }
    for file_name in ["settings.json", "preferences.json"] {
        if let Ok(raw) = std::fs::read_to_string(paths.dcc_buddy_home.join(file_name)) {
            if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&raw) {
                for key in ["locale", "language"] {
                    if let Some(tag) = parsed.get(key).and_then(|v| v.as_str()) {
                        if let Some(locale) = NativeRecoveryLocale::from_tag(tag) {
                            return locale;
                        }
                    }
                }
            }
        }
    }
    for env_key in ["LC_ALL", "LC_MESSAGES", "LANG"] {
        if let Ok(val) = std::env::var(env_key) {
            if let Some(locale) = NativeRecoveryLocale::from_tag(&val) {
                return locale;
            }
        }
    }
    #[cfg(windows)]
    {
        use winreg::{enums::HKEY_CURRENT_USER, RegKey};
        if let Ok(intl) =
            RegKey::predef(HKEY_CURRENT_USER).open_subkey(r"Control Panel\International")
        {
            if let Ok(name) = intl.get_value::<String, _>("LocaleName") {
                if let Some(locale) = NativeRecoveryLocale::from_tag(&name) {
                    return locale;
                }
            }
        }
    }
    NativeRecoveryLocale::EnUs
}

fn native_locale_catalog(locale: NativeRecoveryLocale) -> &'static serde_json::Value {
    static EN_US: OnceLock<serde_json::Value> = OnceLock::new();
    static ZH_CN: OnceLock<serde_json::Value> = OnceLock::new();
    static JA_JP: OnceLock<serde_json::Value> = OnceLock::new();
    match locale {
        NativeRecoveryLocale::EnUs => EN_US.get_or_init(|| {
            serde_json::from_str(include_str!("../../src/locales/en-US.json"))
                .unwrap_or(serde_json::Value::Null)
        }),
        NativeRecoveryLocale::ZhCn => ZH_CN.get_or_init(|| {
            serde_json::from_str(include_str!("../../src/locales/zh-CN.json"))
                .unwrap_or(serde_json::Value::Null)
        }),
        NativeRecoveryLocale::JaJp => JA_JP.get_or_init(|| {
            serde_json::from_str(include_str!("../../src/locales/ja-JP.json"))
                .unwrap_or(serde_json::Value::Null)
        }),
    }
}

fn native_lifecycle_text(locale: NativeRecoveryLocale, key: &str, vars: &[(&str, &str)]) -> String {
    let raw = native_locale_catalog(locale)
        .get("lifecycle")
        .and_then(|ns| ns.get(key))
        .and_then(|v| v.as_str())
        .or_else(|| {
            native_locale_catalog(NativeRecoveryLocale::EnUs)
                .get("lifecycle")
                .and_then(|ns| ns.get(key))
                .and_then(|v| v.as_str())
        })
        .unwrap_or(key);
    let mut rendered = raw.to_string();
    for (name, value) in vars {
        rendered = rendered.replace(&format!("{{{{{name}}}}}"), value);
    }
    rendered
}

fn build_blocked_startup_recovery_message(
    paths: &dcc_mcp_desktop::app_migration::MigrationRuntimePaths,
    running: &'static str,
    error: &str,
) -> String {
    let compatibility =
        dcc_mcp_desktop::app_migration::inspect_profile_compatibility(paths, running, Some(error));
    let locale = detect_native_recovery_locale(paths);
    let required_version = compatibility.required_version.clone();
    let probe = block_on_startup_probe(move || async move {
        probe_native_compatible_release(running, required_version).await
    });
    format_native_recovery_message_for_locale(
        running,
        error,
        compatibility.required_version.as_deref(),
        &probe,
        compatibility.downgrade_detected,
        locale,
    )
}

/// Guide a profile-open failure to a verified compatible Stable release,
/// without downloading, installing, or writing any file into the profile directory.
fn startup_blocked(error: &str) {
    let paths = migration_paths();
    let message = build_blocked_startup_recovery_message(&paths, env!("CARGO_PKG_VERSION"), error);
    report_startup_error(&message);
}

/// Persist portable launcher recovery output only to an explicit scratch file
/// outside `dcc_buddy_home` and `cuemesh_home`, keeping blocked profiles untouched.
#[cfg(any(windows, test))]
fn write_external_portable_recovery_file(
    paths: &dcc_mcp_desktop::app_migration::MigrationRuntimePaths,
    target: &std::path::Path,
    message: &str,
) -> bool {
    let check_inside = |candidate: &std::path::Path, root: &std::path::Path| -> bool {
        if candidate.starts_with(root) {
            return true;
        }
        if let (Some(parent), Ok(canon_root)) = (candidate.parent(), root.canonicalize()) {
            if let Ok(canon_parent) = parent.canonicalize() {
                if canon_parent.starts_with(&canon_root) {
                    return true;
                }
            }
        }
        false
    };
    if check_inside(target, &paths.dcc_buddy_home) || check_inside(target, &paths.cuemesh_home) {
        return false;
    }
    std::fs::write(target, message).is_ok()
}

/// Drive the single-shot async manifest probe during launcher startup, where no
/// Tokio runtime exists yet (the Tauri command itself awaits it on the async runtime).
/// Async `reqwest` needs a reactor and timer, so a plain future poll would panic.
fn block_on_startup_probe<F, Fut>(probe: F) -> NativeProbeOutcome
where
    F: FnOnce() -> Fut + Send + 'static,
    Fut: std::future::Future<Output = NativeProbeOutcome> + Send + 'static,
{
    match std::thread::Builder::new()
        .name("startup-recovery-probe".into())
        .spawn(move || {
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .map_err(|error| error.to_string())?;
            Ok::<NativeProbeOutcome, String>(runtime.block_on(probe()))
        }) {
        Ok(handle) => match handle.join() {
            Ok(Ok(output)) => output,
            Ok(Err(error)) => {
                startup_diagnostic(&format!("startup recovery probe unavailable: {error}"));
                NativeProbeOutcome::Unavailable
            }
            Err(_) => NativeProbeOutcome::Unavailable,
        },
        Err(_) => NativeProbeOutcome::Unavailable,
    }
}

#[derive(serde::Deserialize)]
struct NativeStableManifest {
    version: Option<String>,
    platforms: Option<std::collections::BTreeMap<String, NativeUpdaterPlatform>>,
}

#[derive(serde::Deserialize)]
struct NativeUpdaterPlatform {
    signature: Option<String>,
    url: Option<String>,
}

#[derive(Debug, Clone, serde::Deserialize)]
struct NativeGitHubRelease {
    tag_name: String,
    draft: bool,
    prerelease: bool,
    assets: Vec<NativeGitHubAsset>,
}

#[derive(Debug, Clone, serde::Deserialize)]
struct NativeGitHubAsset {
    name: String,
    state: String,
    size: u64,
}

impl NativeGitHubRelease {
    fn version_text(&self) -> &str {
        self.tag_name
            .strip_prefix('v')
            .or_else(|| self.tag_name.strip_prefix('V'))
            .unwrap_or(&self.tag_name)
    }

    fn canonical_semver(&self) -> Option<dcc_mcp_desktop::app_migration::SimpleSemver> {
        let parsed = dcc_mcp_desktop::app_migration::SimpleSemver::parse(self.version_text())?;
        let canonical = format!("{}.{}.{}", parsed.major, parsed.minor, parsed.patch);
        (!self.draft
            && !self.prerelease
            && parsed.pre.is_none()
            && self.version_text() == canonical)
            .then_some(parsed)
    }

    fn has_uploaded_asset(&self, name: &str) -> bool {
        self.assets
            .iter()
            .any(|asset| asset.name == name && asset.state == "uploaded" && asset.size > 0)
    }

    fn asset_base(&self) -> String {
        format!(
            "https://github.com/dcc-mcp/dcc-mcp-desktop/releases/download/{}/",
            self.tag_name
        )
    }
}

#[derive(Debug, Clone, Copy)]
struct FallbackStableRelease<'a> {
    release: &'a NativeGitHubRelease,
    skipped_newer_tag: bool,
}

fn has_explicit_parseable_floor(required_version: Option<&str>) -> bool {
    required_version
        .map(str::trim)
        .filter(|floor| !floor.is_empty())
        .and_then(dcc_mcp_desktop::app_migration::SimpleSemver::parse)
        .is_some()
}

fn select_fallback_stable_release<'a>(
    releases: &'a [NativeGitHubRelease],
    required_version: Option<&str>,
) -> Option<FallbackStableRelease<'a>> {
    let mut stable: Vec<_> = releases
        .iter()
        .filter_map(|release| Some((release.canonical_semver()?, release)))
        .collect();
    stable.sort_by(|(a, _), (b, _)| b.cmp(a));
    let (_, newest) = stable.first()?;
    if newest
        .assets
        .iter()
        .any(|asset| asset.name == "latest.json")
    {
        return newest
            .has_uploaded_asset("latest.json")
            .then_some(FallbackStableRelease {
                release: newest,
                skipped_newer_tag: false,
            });
    }
    // Never fall back past an unready newer Stable tag unless the profile
    // explicitly declares a parseable minimum compatible version.
    if !has_explicit_parseable_floor(required_version) {
        return None;
    }
    stable
        .into_iter()
        .skip(1)
        .map(|(_, release)| release)
        .find(|release| release.has_uploaded_asset("latest.json"))
        .map(|release| FallbackStableRelease {
            release,
            skipped_newer_tag: true,
        })
}

fn verify_fallback_release_manifest(
    fallback: FallbackStableRelease<'_>,
    manifest: &NativeStableManifest,
    platform: &str,
    running: &str,
    required_version: Option<&str>,
) -> NativeProbeOutcome {
    if fallback.skipped_newer_tag && !has_explicit_parseable_floor(required_version) {
        return NativeProbeOutcome::NoCompatiblePackage;
    }
    let release = fallback.release;
    let manifest_ver = manifest
        .version
        .as_deref()
        .map(str::trim)
        .unwrap_or_default()
        .trim_start_matches(['v', 'V']);
    if manifest_ver != release.version_text() {
        return NativeProbeOutcome::NoCompatiblePackage;
    }
    let outcome = select_native_compatible_release(manifest, platform, running, required_version);
    if !matches!(outcome, NativeProbeOutcome::Verified(_, _)) {
        return outcome;
    }
    let asset_url = manifest
        .platforms
        .as_ref()
        .and_then(|platforms| platforms.get(platform))
        .and_then(|entry| entry.url.as_deref())
        .unwrap_or_default();
    let Some(asset_name) = asset_url
        .strip_prefix(&release.asset_base())
        .filter(|name| !name.is_empty() && !name.contains(['/', '?', '#', '%']))
    else {
        return NativeProbeOutcome::NoCompatiblePackage;
    };
    if !release.has_uploaded_asset(asset_name)
        || !release.has_uploaded_asset(&format!("{asset_name}.sig"))
    {
        return NativeProbeOutcome::NoCompatiblePackage;
    }
    outcome
}

/// Never let a lower floor from the WebView override the native ledger floor,
/// and preserve any unparseable non-empty floor so downstream checks fail closed.
fn max_compatible_version(left: Option<&str>, right: Option<&str>) -> Option<String> {
    use dcc_mcp_desktop::app_migration::SimpleSemver;
    match (left.map(str::trim), right.map(str::trim)) {
        (Some(a), Some(b)) if !a.is_empty() && !b.is_empty() => {
            match (SimpleSemver::parse(a), SimpleSemver::parse(b)) {
                (Some(a_ver), Some(b_ver)) => Some(if a_ver >= b_ver { a } else { b }.to_string()),
                (None, _) => Some(a.to_string()),
                (_, None) => Some(b.to_string()),
            }
        }
        (Some(a), _) if !a.is_empty() => Some(a.to_string()),
        (_, Some(b)) if !b.is_empty() => Some(b.to_string()),
        _ => None,
    }
}

fn stable_platform_key_for(os: &str, arch: &str) -> Option<&'static str> {
    match (os, arch) {
        ("windows", "x86_64") => Some("windows-x86_64"),
        ("windows", "aarch64") => Some("windows-aarch64"),
        ("macos", "aarch64") => Some("darwin-aarch64"),
        ("macos", "x86_64") => Some("darwin-x86_64"),
        ("linux", "x86_64") => Some("linux-x86_64"),
        ("linux", "aarch64") => Some("linux-aarch64"),
        _ => None,
    }
}

fn stable_platform_key() -> Option<&'static str> {
    stable_platform_key_for(std::env::consts::OS, std::env::consts::ARCH)
}

#[derive(Debug, PartialEq, Eq)]
enum NativeProbeOutcome {
    Verified(String, String),
    NoCompatiblePackage,
    Unavailable,
}

/// Classify a manifest version using the same Stable rules as the frontend:
/// exact `major.minor.patch`, newer than `running`, at least `required_version`,
/// signed for this platform, and hosted on the official GitHub release tag.
fn select_native_compatible_release(
    manifest: &NativeStableManifest,
    platform: &str,
    running: &str,
    required_version: Option<&str>,
) -> NativeProbeOutcome {
    use dcc_mcp_desktop::app_migration::SimpleSemver;
    let Some(version) = manifest.version.as_deref().map(str::trim) else {
        return NativeProbeOutcome::NoCompatiblePackage;
    };
    if version.contains(['-', '+']) {
        return NativeProbeOutcome::NoCompatiblePackage;
    }
    let clean = version.trim_start_matches(['v', 'V']);
    let Some(parsed) = SimpleSemver::parse(clean).filter(|v| v.pre.is_none()) else {
        return NativeProbeOutcome::NoCompatiblePackage;
    };
    if SimpleSemver::parse(running).is_some_and(|r| parsed <= r) {
        return NativeProbeOutcome::NoCompatiblePackage;
    }
    // Fail closed when a non-empty minimum floor cannot be parsed: a prerelease
    // or build-metadata floor still describes a real compatibility boundary.
    if let Some(floor) = required_version
        .map(str::trim)
        .filter(|floor| !floor.is_empty())
    {
        match SimpleSemver::parse(floor) {
            Some(floor) if parsed >= floor => {}
            _ => return NativeProbeOutcome::NoCompatiblePackage,
        }
    }
    let platform_entry = manifest
        .platforms
        .as_ref()
        .and_then(|platforms| platforms.get(platform));
    let signed = platform_entry
        .and_then(|entry| entry.signature.as_deref())
        .is_some_and(|signature| !signature.trim().is_empty());
    if !signed {
        return NativeProbeOutcome::NoCompatiblePackage;
    }
    // GitHub release tags may omit the `v` prefix; use the tag from the signed asset URL.
    let asset_url = platform_entry
        .and_then(|entry| entry.url.as_deref())
        .unwrap_or_default();
    let Some(tag) = release_tag_from_asset_url(asset_url) else {
        return NativeProbeOutcome::NoCompatiblePackage;
    };
    let version = tag.trim_start_matches(['v', 'V']);
    if version != clean {
        return NativeProbeOutcome::NoCompatiblePackage;
    }
    let url = format!("https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/{tag}");
    match tauri::Url::parse(&url) {
        Ok(parsed_url)
            if parsed_url.scheme() == "https" && parsed_url.host_str() == Some("github.com") =>
        {
            NativeProbeOutcome::Verified(clean.to_string(), url)
        }
        _ => NativeProbeOutcome::NoCompatiblePackage,
    }
}

/// Derive the exact release tag from a signed Stable platform asset URL.
fn release_tag_from_asset_url(url: &str) -> Option<&str> {
    let rest = url.strip_prefix("https://github.com/dcc-mcp/dcc-mcp-desktop/releases/")?;
    let (kind, tag) = rest.split_once('/')?;
    if kind != "tag" && kind != "download" {
        return None;
    }
    let tag = tag.split('/').next()?;
    if tag.is_empty()
        || tag.len() > 64
        || !tag.bytes().all(|c| {
            c.is_ascii_alphanumeric()
                || c == b'.'
                || c == b'-'
                || c == b'_'
                || c == b'v'
                || c == b'V'
        })
    {
        return None;
    }
    if tag.contains('+') {
        return None;
    }
    let clean = tag.trim_start_matches(['v', 'V']);
    if clean.contains('-') {
        return None;
    }
    dcc_mcp_desktop::app_migration::SimpleSemver::parse(clean)
        .filter(|parsed| parsed.pre.is_none())
        .map(|_| tag)
}

fn stable_version_from_release_url(url: &str) -> Option<String> {
    let tag = release_tag_from_asset_url(url)?;
    Some(tag.trim_start_matches(['v', 'V']).to_string())
}

async fn probe_native_compatible_release(
    running: &'static str,
    required_version: Option<String>,
) -> NativeProbeOutcome {
    let Some(platform) = stable_platform_key() else {
        return NativeProbeOutcome::Unavailable;
    };
    let required_version = required_version.as_deref();
    let Ok(client) = reqwest::Client::builder()
        .https_only(true)
        .user_agent("dcc-buddy-startup-recovery")
        .timeout(Duration::from_secs(8))
        .build()
    else {
        return NativeProbeOutcome::Unavailable;
    };
    let Ok(response) = client.get(STABLE_MANIFEST_URL).send().await else {
        return NativeProbeOutcome::Unavailable;
    };
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        // Release Please can cut a Stable Latest tag before `latest.json` finishes uploading.
        // Fall back only to a complete, signed Stable tag that still meets the required floor.
        let Ok(releases_resp) = client.get(GITHUB_RELEASES_API_URL).send().await else {
            return NativeProbeOutcome::NoCompatiblePackage;
        };
        let Ok(releases_resp) = releases_resp.error_for_status() else {
            return NativeProbeOutcome::NoCompatiblePackage;
        };
        let Ok(releases) = releases_resp.json::<Vec<NativeGitHubRelease>>().await else {
            return NativeProbeOutcome::NoCompatiblePackage;
        };
        let Some(fallback) = select_fallback_stable_release(&releases, required_version) else {
            return NativeProbeOutcome::NoCompatiblePackage;
        };
        let Ok(manifest_resp) = client
            .get(format!("{}latest.json", fallback.release.asset_base()))
            .send()
            .await
        else {
            return NativeProbeOutcome::NoCompatiblePackage;
        };
        let Ok(manifest_resp) = manifest_resp.error_for_status() else {
            return NativeProbeOutcome::NoCompatiblePackage;
        };
        let Ok(manifest) = manifest_resp.json::<NativeStableManifest>().await else {
            return NativeProbeOutcome::NoCompatiblePackage;
        };
        return verify_fallback_release_manifest(
            fallback,
            &manifest,
            platform,
            running,
            required_version,
        );
    }
    let Ok(response) = response.error_for_status() else {
        return NativeProbeOutcome::Unavailable;
    };
    let Ok(manifest) = response.json::<NativeStableManifest>().await else {
        return NativeProbeOutcome::Unavailable;
    };
    select_native_compatible_release(&manifest, platform, running, required_version)
}

fn format_native_recovery_message_for_locale(
    running: &str,
    error: &str,
    required_version: Option<&str>,
    probe: &NativeProbeOutcome,
    downgrade_detected: bool,
    locale: NativeRecoveryLocale,
) -> String {
    let title = native_lifecycle_text(locale, "nativeRecoveryTitle", &[]);
    let current = native_lifecycle_text(locale, "currentVersion", &[("version", running)]);
    let preserved = native_lifecycle_text(
        locale,
        if downgrade_detected {
            "preserveData"
        } else {
            "preserveDataMigration"
        },
        &[],
    );
    let mut message = format!("{title}\n{current}\n\n{error}\n\n{preserved}");
    if let Some(version) = required_version.map(str::trim).filter(|v| !v.is_empty()) {
        let clean = version.trim_start_matches(['v', 'V']);
        let min_line = native_lifecycle_text(locale, "minCompatibleVersion", &[("version", clean)]);
        message.push_str(&format!("\n{min_line}"));
    } else {
        let unknown_line = native_lifecycle_text(locale, "minCompatibleVersionUnknown", &[]);
        message.push_str(&format!("\n{unknown_line}"));
    }
    match probe {
        NativeProbeOutcome::Verified(version, url) => {
            let verified_line =
                native_lifecycle_text(locale, "verifiedCompatibleVersion", &[("version", version)]);
            let download_line =
                native_lifecycle_text(locale, "downloadReleaseUrl", &[("url", url)]);
            message.push_str(&format!("\n\n{verified_line}\n{download_line}"));
        }
        NativeProbeOutcome::NoCompatiblePackage => {
            let unavail = native_lifecycle_text(locale, "recoveryUnavailable", &[]);
            let rel_label = native_lifecycle_text(locale, "releasesPage", &[]);
            message.push_str(&format!(
                "\n\n{unavail}\n{rel_label}: {OFFICIAL_RELEASES_URL}"
            ));
        }
        NativeProbeOutcome::Unavailable => {
            let offline = native_lifecycle_text(locale, "recoveryOffline", &[]);
            let rel_label = native_lifecycle_text(locale, "releasesPage", &[]);
            message.push_str(&format!(
                "\n\n{offline}\n{rel_label}: {OFFICIAL_RELEASES_URL}"
            ));
        }
    }
    message
}

fn report_startup_error(message: &str) {
    startup_diagnostic(message);
    eprintln!("{message}");
    #[cfg(windows)]
    if !desktop_lifecycle::is_isolated_mode() {
        use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};
        let text: Vec<u16> = message.encode_utf16().chain([0]).collect();
        let title: Vec<u16> = "DCC Buddy".encode_utf16().chain([0]).collect();
        // SAFETY: Both NUL-terminated buffers live through the synchronous call.
        unsafe {
            MessageBoxW(
                std::ptr::null_mut(),
                text.as_ptr(),
                title.as_ptr(),
                MB_OK | MB_ICONERROR,
            );
        }
    }
}

fn migration_paths() -> dcc_mcp_desktop::app_migration::MigrationRuntimePaths {
    dcc_mcp_desktop::app_migration::MigrationRuntimePaths::for_current_host(Some(
        include_str!("../../config/sidecars.json").to_string(),
    ))
}

#[cfg(windows)]
fn prepare_portable_profile() -> Result<(), String> {
    let paths = migration_paths();
    if std::env::var_os("DCC_BUDDY_HOME").is_none()
        || paths.cuemesh_home != paths.dcc_buddy_home.join("CueMesh")
        || std::env::var_os("CUEMESH_DATABASE_URL").as_deref()
            != Some(paths.cuemesh_home.join("cue.db").as_os_str())
    {
        return Err("Missing portable profile paths".into());
    }
    dcc_mcp_desktop::app_migration::open_profile(&paths, env!("CARGO_PKG_VERSION"))?;
    Ok(())
}

fn is_virtual_monitor_launch(args: impl IntoIterator<Item = std::ffi::OsString>) -> bool {
    args.into_iter().nth(1).as_deref() == Some(std::ffi::OsStr::new("--virtual-monitor"))
}

/// Emit recovery guidance for a failed portable profile gate without a Tauri
/// runtime, dialogs, or writes into the blocked user profile directory.
#[cfg(windows)]
fn portable_gate_blocked(error: &str) {
    startup_diagnostic(error);
    let paths = migration_paths();
    let message = build_blocked_startup_recovery_message(&paths, env!("CARGO_PKG_VERSION"), error);
    startup_diagnostic(&message);
    eprintln!("{message}");
    if let Some(out_path) = std::env::var_os("DCC_BUDDY_PORTABLE_RECOVERY_FILE") {
        let _ = write_external_portable_recovery_file(
            &paths,
            std::path::Path::new(&out_path),
            &message,
        );
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
fn run() {
    let Ok(launch) = deep_link::Launch::from_args(std::env::args_os()) else {
        startup_diagnostic("Rejected invalid DCC Buddy launch URI");
        return;
    };
    if launch != deep_link::Launch::Ordinary {
        startup_milestone("accepted Desktop activation");
        if desktop_lifecycle::wake_running_desktop(launch) {
            startup_milestone("delegated Desktop activation");
            return;
        }
        #[cfg(windows)]
        prepare_protocol_profile(launch);
    }
    #[cfg(windows)]
    if std::env::args_os().nth(1).as_deref()
        == Some(std::ffi::OsStr::new("--prepare-portable-profile"))
    {
        // No Tauri runtime or dialogs here. The launcher reports a failed gate.
        if let Err(error) = prepare_portable_profile() {
            portable_gate_blocked(&error);
            std::process::exit(1);
        }
        return;
    }
    let virtual_monitor = is_virtual_monitor_launch(std::env::args_os());
    #[cfg(windows)]
    if !virtual_monitor {
        match start_portable_launcher() {
            Ok(true) => return,
            Ok(false) => {}
            Err(error) => return startup_blocked(&error),
        }
    }
    #[cfg(windows)]
    let cua_token = if virtual_monitor {
        None
    } else {
        cua_navigation::take_token()
    };
    let context = tauri::generate_context!();
    if virtual_monitor {
        if let Err(error) = private_monitor::run(context) {
            startup_diagnostic(&error.to_string());
            eprintln!("{error}");
            std::process::exit(1);
        }
        return;
    }
    #[cfg(windows)]
    let mut context = context;
    #[cfg(windows)]
    let (isolated_profile, browser_root) = match configure_webview_profiles(&mut context) {
        Ok(profiles) => profiles,
        Err(error) => {
            let message = format!("Unable to configure WebView2 profiles: {error}");
            startup_diagnostic(&message);
            eprintln!("{message}");
            return;
        }
    };
    #[cfg(not(windows))]
    let browser_root = browser_webview::default_profile_root();
    if std::env::var_os("DCC_MCP_DESKTOP_VERSION").is_none() {
        // SAFETY: called during single-threaded startup before Tauri/Tokio spawns worker threads.
        unsafe { std::env::set_var("DCC_MCP_DESKTOP_VERSION", env!("CARGO_PKG_VERSION")) };
    }
    #[cfg(windows)]
    window_frame::configure_debug_cdp(&mut context);
    let _ = window_frame::ensure_windows_headless_console();
    let lifecycle_state = match desktop_lifecycle::bootstrap_single_instance(launch) {
        desktop_lifecycle::SingleInstanceBootstrap::Primary(state) => state,
        desktop_lifecycle::SingleInstanceBootstrap::DelegatedToRunningPeer => return,
        desktop_lifecycle::SingleInstanceBootstrap::PeerWakeupFailed(error) => {
            report_startup_error(&format!(
                "{error}\n\nThe existing instance was left running. Try reopening DCC Buddy."
            ));
            std::process::exit(1);
        }
    };
    startup_milestone("single-instance election acquired");

    // Tauri can create configured WebViews before setup. Gate both windows and
    // background writers after single-instance election and before building the app.
    let (_profile_lease, migration_report) = match dcc_mcp_desktop::app_migration::open_profile(
        &migration_paths(),
        &context.package_info().version.to_string(),
    ) {
        Ok(profile) => profile,
        Err(error) => {
            desktop_lifecycle::report_unready_startup_on_bootstrap(
                StartupPhase::ProfileOpen.as_str(),
                &error.to_string(),
            );
            return startup_blocked(&error);
        }
    };
    startup_milestone("profile_open complete");
    startup_milestone(&format!(
        "disk migration complete schema={} steps={}",
        migration_report.current_schema_version,
        migration_report.steps_applied.len(),
    ));
    let (builder, startup_receiver) = register_startup_reveal(tauri::Builder::default());
    let builder = builder.manage(Arc::new(migration_report)).manage(launch);
    let builder = if std::env::var_os("DCC_MCP_DESKTOP_STARTUP_LOG").is_some() {
        builder.plugin(
            tauri::plugin::Builder::<Wry>::new("startup-milestones")
                .on_webview_ready(|webview| match webview.label() {
                    "main" => startup_milestone("main webview created"),
                    "tray" => startup_milestone("tray webview created"),
                    "pet" => startup_milestone("pet webview created"),
                    _ => {}
                })
                .build(),
        )
    } else {
        builder
    };
    #[cfg(windows)]
    let builder = embedded_assistant::preview::register(builder);

    let was_minimized = Arc::new(AtomicBool::new(false));
    let was_minimized_for_events = Arc::clone(&was_minimized);

    let builder = builder
        .manage(Arc::clone(&lifecycle_state))
        .manage(dcc_mcp_desktop::voice_manager())
        .manage(browser_webview::EmbeddedBrowserState::new(browser_root))
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_shell::init());
    // The portable preview is replaced by its verified distribution, never by
    // a public stable/nightly installer. Do not expose the direct updater plugin.
    let builder = if app_updater::is_managed_preview(&context.config().identifier) {
        builder
    } else {
        builder.plugin(tauri_plugin_updater::Builder::new().build())
    };
    let app = builder
        .on_page_load(|webview, payload| {
            if webview.label() == "main" {
                #[cfg(windows)]
                if matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                    cuemesh_host::temporary_chat::retire_window();
                    cuemesh_host::management::navigation(webview, payload.url());
                }
                webview
                    .state::<StartupRevealState>()
                    .update_fallback(|fallback| {
                        fallback.document_loaded =
                            matches!(payload.event(), tauri::webview::PageLoadEvent::Finished);
                    });
                if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                    let app = webview.app_handle();
                    let handle = app.clone();
                    let _ = app.run_on_main_thread(move || show_startup_progress(&handle));
                }
                startup_milestone(match payload.event() {
                    tauri::webview::PageLoadEvent::Started => "main navigation started",
                    tauri::webview::PageLoadEvent::Finished => "main navigation finished",
                });
            } else if webview.label() == browser_webview::EMBEDDED_BROWSER_LABEL {
                #[cfg(not(target_os = "windows"))]
                {
                    let loading = matches!(payload.event(), tauri::webview::PageLoadEvent::Started);
                    browser_webview::report_page_load(webview.app_handle(), loading);
                }
            }
        })
        .on_window_event(move |window, event| {
            if desktop_lifecycle::is_draining(window.app_handle()) {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    // Keep the parent alive until the child WebView has closed and services have drained.
                    api.prevent_close();
                }
                return;
            }
            if window.label() == "main" {
                match event {
                    WindowEvent::Resized(size) => {
                        if size.width == 0 || size.height == 0 {
                            was_minimized_for_events.store(true, Ordering::SeqCst);
                        } else if was_minimized_for_events.swap(false, Ordering::SeqCst) {
                            if let Some(ww) = window.app_handle().get_webview_window("main") {
                                window_frame::refresh_webview2_after_restore(&ww);
                            }
                        }
                    }
                    WindowEvent::Focused(true) => {
                        if was_minimized_for_events.swap(false, Ordering::SeqCst)
                            || !window.is_minimized().unwrap_or(true)
                        {
                            if let Some(ww) = window.app_handle().get_webview_window("main") {
                                window_frame::refresh_webview2_after_restore(&ww);
                            }
                        }
                    }
                    WindowEvent::ScaleFactorChanged { .. } => {
                        if let Some(ww) = window.app_handle().get_webview_window("main") {
                            let app = window.app_handle();
                            let _ = app.run_on_main_thread(move || {
                                window_frame::fit_window_to_monitor(&ww);
                                window_frame::refresh_webview2_after_restore(&ww);
                            });
                        }
                    }
                    WindowEvent::CloseRequested { api, .. } => {
                        if desktop_lifecycle::is_exiting(window.app_handle()) {
                            return;
                        }
                        api.prevent_close();
                        handle_close_requested(window);
                    }
                    _ => {}
                }
            }
        })
        .setup(move |app| {
            startup_milestone("tauri setup entered");
            lifecycle_state.set_startup_phase(app.handle(), StartupPhase::SetupEntered);
            desktop_lifecycle::attach_app_handle(app.handle(), &lifecycle_state);

            let script_runtime =
                script_automation::ScriptAutomationRuntime::new(app.handle().clone());
            app.manage(Arc::clone(&script_runtime));
            let _script_scheduler = script_runtime.start_scheduler();

            let manager = Arc::new(sidecar::SidecarManager::new(app.handle().clone()));
            app.manage(Arc::clone(&manager));
            manager.ensure_guardian();
            lifecycle_state.set_startup_phase(app.handle(), StartupPhase::GatewayStarting);
            let lifecycle_for_gw = Arc::clone(&lifecycle_state);
            let app_for_gw = app.handle().clone();
            let gw_task = start_gateway_in_background(manager);
            let _initial_start = tauri::async_runtime::spawn(async move {
                match gw_task.await {
                    Ok(Ok(ref st)) => {
                        let owned = st.mode != "external" && st.mode != "stopped";
                        lifecycle_for_gw.register_sidecar("dcc-mcp-gateway", "", st.pid, owned);
                    }
                    Ok(Err(error)) => desktop_lifecycle::report_unready_startup(
                        &app_for_gw,
                        &format!("gateway startup failed: {error}"),
                    ),
                    Err(error) => desktop_lifecycle::report_unready_startup(
                        &app_for_gw,
                        &format!("gateway startup task failed: {error}"),
                    ),
                }
            });

            lifecycle_state.set_startup_phase(app.handle(), StartupPhase::BuddyStarting);
            let buddy_manager = Arc::new(sidecar::BuddySidecarManager::new(app.handle().clone()));
            app.manage(Arc::clone(&buddy_manager));
            let _initial_buddy = start_buddy_in_background(
                app.handle().clone(),
                Arc::clone(&buddy_manager),
                Arc::clone(&lifecycle_state),
            );

            let cuemesh_manager =
                Arc::new(cuemesh_host::CueMeshHostManager::new(app.handle().clone()));
            #[cfg(windows)]
            if cua_token.is_some() {
                cuemesh_manager.disable_management();
            }
            app.manage(Arc::clone(&cuemesh_manager));
            lifecycle_state.set_startup_phase(app.handle(), StartupPhase::CueMeshStarting);
            #[cfg(windows)]
            let panel_owner = Arc::downgrade(&cuemesh_manager);
            let _initial_cuemesh = start_cuemesh_in_background(cuemesh_manager);
            app.manage(Arc::new(magpie::MagpieManager::new(app.handle().clone())));
            #[cfg(windows)]
            embedded_assistant::start(
                app.handle(),
                window_frame::fit_window_to_monitor,
                move || {
                    let manager = panel_owner.upgrade()?;
                    let status = manager.snapshot();
                    (status.online
                        && status.web_bundle_hosted
                        && status.mode == "inproc"
                        && !status.token_required
                        && !status.lan_enabled
                        && status.port != 0
                        && status.loopback_url == format!("http://127.0.0.1:{}", status.port))
                    .then_some(status.port)
                },
            );
            app.manage(Arc::new(agent_workspace::AgentSessionManager::default()));
            app.manage(live_call::LiveCallState::default());
            if !desktop_lifecycle::is_isolated_mode() {
                debug_bridge::ensure_development_default();
            }
            tray::install(app.handle())?;
            if let Some(window) = app.get_webview_window("main") {
                #[cfg(windows)]
                if let Some(token) = cua_token {
                    cua_navigation::start(&window, token);
                }
                webview_permissions::install(&window);
                window_frame::install_windows_maximize_fix(&window);
                window_frame::install_webview2_recovery(&window);
                window_frame::fit_window_to_monitor(&window);
            }
            lifecycle_state.set_startup_phase(app.handle(), StartupPhase::WindowConfigured);
            await_startup_reveal(app.handle(), startup_receiver);
            // `Ready` is published by `complete_startup_ready` only when reveal and
            // background starts have both finished; its invariants are enforced in
            // `DesktopLifecycleState` so it can never precede an active window or daemon.
            complete_startup_ready(app.handle(), buddy_manager.is_disabled());

            Ok(())
        })
        .invoke_handler(restrict_invoke(tauri::generate_handler![
            #[cfg(windows)]
            cua_navigation::cua_navigation_claim,
            #[cfg(windows)]
            cua_navigation::cua_navigation_reply,
            commands::sync_assistant_preferences,
            commands::get_gateway_status,
            commands::get_gateway_logs,
            commands::get_buddy_status,
            commands::ensure_magpie_web,
            commands::get_buddy_logs,
            commands::query_buddy_snapshot,
            commands::emit_buddy_daemon_event,
            commands::start_gateway,
            commands::stop_gateway,
            commands::restart_gateway,
            commands::switch_gateway_profile,
            commands::list_gateway_profiles,
            commands::register_gateway_profile,
            commands::list_local_dcc_instances,
            commands::search_dcc_tools,
            commands::describe_dcc_tool,
            commands::load_dcc_skill,
            commands::call_dcc_tool,
            commands::scan_local_agents,
            commands::list_agent_install_plans,
            commands::install_agent_via_vx,
            commands::provision_agent,
            commands::scan_dcc_installations,
            commands::install_dcc_bridge,
            dcc_setup::inspect_dcc_setup,
            dcc_setup::configure_dcc_setup,
            dcc_setup::install_dcc_adapter,
            commands::install_dcc_software,
            commands::uninstall_dcc_software,
            commands::list_marketplace_sources,
            commands::sync_marketplace_source,
            commands::search_marketplace_skills,
            commands::list_installed_marketplace_skills,
            commands::install_marketplace_skill,
            commands::open_main_window,
            hide_main_window,
            commands::open_main_cuemesh_location,
            commands::quit_app,
            commands::list_agent_profiles,
            commands::save_agent_profile,
            commands::delete_agent_profile,
            commands::list_agent_skills,
            commands::run_agent_prompt,
            commands::respond_agent_permission,
            commands::cancel_agent_prompt,
            commands::reset_agent_session,
            cuemesh::cuemesh_request,
            cuemesh::cuemesh_discover,
            cuemesh_host::get_cuemesh_host_status,
            #[cfg(windows)]
            cuemesh_host::management::desktop_management,
            #[cfg(windows)]
            cuemesh_host::foreground_review::host::desktop_foreground_policy,
            #[cfg(windows)]
            cuemesh_host::temporary_chat::temporary_chat,
            cuemesh_host::verify_live_call_target,
            cuemesh_host::get_local_cuemesh_origin,
            cuemesh_host::set_cuemesh_lan_access,
            lan_diagnostics::diagnose_lan_access,
            cuemesh::open_workbuddy_consent,
            cuemesh::workbuddy_http_auth_action_status,
            cuemesh::open_workbuddy_http_auth_action,
            skill_exports::export_agent_skill,
            computer_control::computer_control_get_settings,
            computer_control::computer_control_save_settings,
            computer_control::computer_control_list_apps,
            computer_control::computer_control_browser_status,
            computer_control::computer_control_install_browser_host,
            commands::check_dcc_cua_update,
            commands::update_dcc_cua,
            commands::get_component_versions,
            commands::get_voice_runtime_manifest,
            #[cfg(windows)]
            voice_surface::open_voice_control,
            commands::install_local_voice_runtime,
            commands::get_local_voice_status,
            commands::set_local_voice_enabled,
            commands::remove_local_voice_runtime,
            commands::transcribe_local_voice,
            commands::check_ecosystem_updates,
            commands::upgrade_ecosystem_component,
            commands::list_durable_handoffs,
            commands::upsert_delegated_handoff,
            app_updater::check_desktop_app_update,
            app_updater::install_desktop_app_update,
            app_updater::prepare_for_desktop_update,
            app_updater::consume_post_update_handoff,
            get_migration_status,
            probe_compatible_release,
            browser_webview::sync_embedded_browser,
            browser_webview::prefetch_embedded_browser,
            browser_webview::embedded_browser_action,
            browser_webview::embedded_browser_agent_op,
            browser_webview::clear_embedded_browser_data,
            browser_webview::get_browser_auth_status,
            browser_webview::download_browser_url,
            clipboard::read_clipboard_files,
            dcc_viewport::get_dcc_viewport_stream_url,
            dcc_viewport::list_running_dcc_windows,
            dcc_viewport::capture_dcc_live_frame,
            dcc_viewport::wake_dcc_window_behind,
            dcc_viewport::snap_dcc_window,
            dcc_viewport::send_dcc_viewport_input,
            private_display::private_display_scopes,
            private_display::private_display_showcase,
            private_display::private_display_list,
            private_display::private_display_frame,
            private_display::private_display_control,
            complete_startup,
            browser_webview::launch_shared_cdp_browser,
            workbench_bridge::get_ecosystem_status,
            workbench_bridge::start_ecosystem_service,
            workbench_bridge::list_progressive_skills,
            workbench_bridge::hydrate_skill,
            workbench_bridge::emit_buddy_event,
            workbench_bridge::trigger_p0_capture_gate,
            workbench_bridge::toggle_pet_window,
            workbench_bridge::discover_live_dccs,
            workbench_bridge::register_gateway_dcc_endpoint,
            workbench_bridge::deregister_gateway_dcc_endpoint,
            workbench_bridge::open_external_url,
            workbench_bridge::reveal_path_in_explorer,
            workbench_bridge::open_path_in_os,
            workbench_bridge::inspect_library_file,
            workbench_bridge::cuemesh_workbench_fetch,
            workbench_bridge::verify_dcc_setup_host,
            workbench_bridge::discover_host_models,
            workbench_bridge::pick_project_folder,
            workbench_bridge::inspect_git_project,
            voice::start_native_voice,
            voice::finish_native_voice,
            voice::cancel_native_voice,
            voice::stop_native_voice,
            live_call_commands::live_call_start,
            live_call_commands::live_call_speak,
            live_call_commands::live_call_stop,
            live_call_commands::live_call_capabilities,
            client_health::report_client_issue,
            debug_commands::debug_bridge_status,
            debug_commands::set_debug_bridge,
            debug_commands::restart_app,
            feed_engine::get_feed,
            feed_engine::refresh_feed,
            feed_engine::update_feed_preferences,
            feed_engine::toggle_feed_like,
            feed_engine::list_bot_bindings,
            feed_engine::save_bot_binding,
            feed_engine::delete_bot_binding,
            feed_engine::dispatch_feed_to_channels,
            script_automation::script_automation_list,
            script_automation::script_automation_upsert,
            script_automation::script_automation_delete,
            script_automation::script_automation_set_enabled,
            script_automation::script_automation_run_now,
            script_automation::script_automation_logs,
            script_automation::script_automation_channels,
            assay_bridge::get_assay_telemetry_snapshot,
            assay_bridge::set_assay_hook_mode,
            assay_bridge::get_live_pr_statuses,
            external_sessions::list_live_external_sessions,
            external_sessions::read_live_external_session,
            external_sessions::resolve_workspace_context,
            external_sessions::resume_external_session,
        ]))
        .build(context)
        .unwrap_or_else(|error| {
            desktop_lifecycle::report_unready_startup_on_bootstrap(
                StartupPhase::Failed.as_str(),
                &format!("tauri setup failed: {error}"),
            );
            panic!("error while building dcc-mcp-desktop: {error}");
        });

    startup_milestone("tauri initialized");
    let on_event = |app: &AppHandle<Wry>, event| match event {
        RunEvent::ExitRequested { api, .. } if desktop_lifecycle::is_draining(app) => {
            api.prevent_exit();
        }
        RunEvent::Exit => {
            desktop_lifecycle::shutdown_all_subsystems(app, sidecarkit::ShutdownReason::AdminStop)
        }
        _ => {}
    };
    #[cfg(windows)]
    if let Some(profile) = isolated_profile {
        // App::run exits directly. Release this instance's profile only after
        // the event loop has finished tearing down its WebView2 controllers.
        let code = app.run_return(on_event);
        drop(profile);
        std::process::exit(code);
    }
    app.run(on_event);
}

fn main() {
    if std::env::var_os("DCC_MCP_DESKTOP_STARTUP_LOG").is_some() {
        std::panic::set_hook(Box::new(|panic| startup_diagnostic(&panic.to_string())));
        startup_milestone("desktop entry");
    }
    run();
}

#[cfg(windows)]
mod isolated_profile {
    mod owned;
    #[cfg(test)]
    mod tests;
    mod worker;

    use owned::Directory;
    use std::io;
    use std::path::{Path, PathBuf};
    use std::time::{Duration, Instant};

    pub(super) struct Profile(Directory);

    impl Profile {
        pub(super) fn create() -> io::Result<Self> {
            worker::run_if_requested();
            Self::create_in(std::env::temp_dir())
        }

        fn create_in(parent: PathBuf) -> io::Result<Self> {
            Directory::create_in(parent).map(Self)
        }

        pub(super) fn path(&self) -> &Path {
            self.0.path()
        }
    }

    impl Drop for Profile {
        fn drop(&mut self) {
            // run_return is followed by process::exit. A detached thread
            // would die before WebView2 releases its last profile locks.
            let deadline = Instant::now() + Duration::from_millis(75);
            match self.0.remove_once(deadline) {
                Ok(()) => super::startup_diagnostic(
                    "isolated WebView2 profile cleanup complete attempts=1",
                ),
                Err(error)
                    if worker::transient(&error) || error.kind() == io::ErrorKind::TimedOut =>
                {
                    match worker::start(&self.0) {
                        Ok(child) => super::startup_diagnostic(&format!(
                            "isolated WebView2 profile cleanup deferred worker_pid={}",
                            child.id()
                        )),
                        Err(error) => super::startup_diagnostic(&format!(
                            "isolated WebView2 profile cleanup could not defer: {error}"
                        )),
                    }
                }
                Err(error) => super::startup_diagnostic(&format!(
                    "isolated WebView2 profile cleanup failed: {error}"
                )),
            }
        }
    }
}

#[cfg(windows)]
fn prepare_protocol_profile(launch: deep_link::Launch) {
    if launch != deep_link::Launch::Ordinary {
        // A ShellExecute child inherits the editor's WebView2 folder. Sharing
        // it with a different set of browser options fails with 0x8007139F.
        // Limit the change to this new Desktop process before any WebViews.
        std::env::remove_var("WEBVIEW2_USER_DATA_FOLDER");
    }
}

#[cfg(windows)]
fn configure_webview_profiles<R: tauri::Runtime>(
    context: &mut tauri::Context<R>,
) -> std::io::Result<(Option<isolated_profile::Profile>, std::path::PathBuf)> {
    use tauri::utils::config::{AppDirectoriesOverride, AppDirectoryOverrides};

    // Only a temporary profile owns a cleanup guard. A restart without the
    // protocol arguments must reuse the same persistent login directories.
    let temporary = desktop_lifecycle::is_isolated_mode()
        .then(isolated_profile::Profile::create)
        .transpose()?;
    let (root, desktop) = if let Some(profile) = &temporary {
        (profile.path().to_path_buf(), profile.path().join("desktop"))
    } else {
        let home = dcc_mcp_desktop::resolve_dcc_buddy_home();
        let explicit = ["DCC_BUDDY_HOME", "DCC_BUDDY_DATA_DIR"]
            .iter()
            .any(|key| std::env::var_os(key).is_some_and(|value| !value.is_empty()));
        if !explicit {
            // Preserve Tauri's installed main profile and the existing sidebar account.
            return Ok((None, home));
        }
        if !home.is_absolute() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "DCC Buddy profile root must be absolute",
            ));
        }
        let desktop = home.join("webview2").join("desktop");
        (home, desktop)
    };
    // The process override takes precedence over both Tauri data directories.
    std::env::remove_var("WEBVIEW2_USER_DATA_FOLDER");
    context.config_mut().app.app_directories_override =
        Some(AppDirectoriesOverride::Directories(AppDirectoryOverrides {
            local_data: Some(desktop),
            ..Default::default()
        }));
    Ok((temporary, root))
}

#[cfg(test)]
mod startup_lifecycle_tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::{Ipv4Addr, TcpListener, TcpStream};
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::mpsc::{self, Receiver};
    use std::sync::{Mutex, MutexGuard};
    use std::thread::{self, JoinHandle};
    use std::time::Duration;

    static ENV_LOCK: Mutex<()> = Mutex::new(());
    const INSTANCE_ID: &str = "desktop-startup-lifecycle-fixture";

    #[test]
    fn watchdog_requires_a_loaded_main_document_in_either_order() {
        for timeout_first in [false, true] {
            let (builder, receiver) = register_startup_reveal(tauri::test::mock_builder());
            let app = builder
                .build(tauri::test::mock_context(tauri::test::noop_assets()))
                .unwrap();
            let state = app.state::<StartupRevealState>();
            state.update_fallback(|fallback| {
                fallback.document_loaded = !timeout_first;
                fallback.expired = timeout_first;
            });
            assert_eq!(receiver.try_recv(), Err(mpsc::TryRecvError::Empty));
            state.update_fallback(|fallback| {
                fallback.document_loaded = true;
                fallback.expired = true;
            });
            assert_eq!(receiver.try_recv(), Ok(StartupSignal::Watchdog));
        }
    }

    #[test]
    fn startup_progress_preserves_commit_signal_and_auxiliary_gate() {
        let (builder, receiver) = register_startup_reveal(tauri::test::mock_builder());
        let app = builder
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let state = app.state::<StartupRevealState>();
        state.update_fallback(|fallback| fallback.document_loaded = true);
        state.update_fallback(|fallback| fallback.progress_shown = true);
        assert!(app.state::<DeferredWebviews>().0.try_acquire().is_err());
        assert_eq!(receiver.try_recv(), Err(mpsc::TryRecvError::Empty));
        complete_startup(app.state(), None, None);
        await_startup_reveal(app.handle(), receiver);
        assert_eq!(app.state::<DeferredWebviews>().0.available_permits(), 1);
    }

    #[test]
    fn watchdog_never_displaces_a_queued_frontend_commit() {
        let (builder, receiver) = register_startup_reveal(tauri::test::mock_builder());
        let app = builder
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let state = app.state::<StartupRevealState>();
        state.update_fallback(|fallback| fallback.expired = true);
        complete_startup(app.state(), None, None);
        state.update_fallback(|fallback| fallback.document_loaded = true);
        assert_eq!(receiver.try_recv(), Ok(StartupSignal::Committed));
        assert_eq!(receiver.try_recv(), Err(mpsc::TryRecvError::Empty));
    }

    #[test]
    fn auxiliary_builders_wait_for_reveal_and_exclude_one_another() {
        let (builder, receiver) = register_startup_reveal(tauri::test::mock_builder());
        let app = builder
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let gate = app.state::<DeferredWebviews>();
        complete_startup(app.state(), None, None);
        assert!(gate.0.try_acquire().is_err());
        await_startup_reveal(app.handle(), receiver);
        let permit = gate.0.try_acquire().unwrap();
        assert!(gate.0.try_acquire().is_err());
        drop(permit);
        gate.0.close();
        assert!(tauri::async_runtime::block_on(DeferredWebviews::acquire(app.handle())).is_none());
    }

    #[cfg(windows)]
    #[test]
    fn isolated_webviews_ignore_inherited_profiles_and_separate_browser_data() {
        let _lock = ENV_LOCK.lock().unwrap_or_else(|error| error.into_inner());
        let user = tempfile::tempdir().unwrap();
        let _user = EnvVarGuard::set("USERPROFILE", user.path());
        let _home = EnvVarGuard::set("DCC_BUDDY_HOME", user.path().join("persistent"));
        let _folder = EnvVarGuard::set("WEBVIEW2_USER_DATA_FOLDER", user.path());
        let _isolated = EnvVarGuard::set(desktop_lifecycle::DESKTOP_ISOLATED_ENV, "1");
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        let (profile, root) = configure_webview_profiles(&mut context).unwrap();
        let profile = profile.unwrap();
        assert!(std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").is_none());
        let app = tauri::test::mock_builder()
            .manage(browser_webview::EmbeddedBrowserState::new(root))
            .build(context)
            .unwrap();
        assert_eq!(
            app.path().app_local_data_dir().unwrap(),
            profile.path().join("desktop")
        );
        let status = browser_webview::get_browser_auth_status(app.state());
        assert_eq!(
            PathBuf::from(status.persistent_profile_dir),
            profile.path().join("browser-profile")
        );
        assert_eq!(
            PathBuf::from(status.cdp_shared_profile_dir),
            profile.path().join("cdp-chrome-profile")
        );
        assert!(!status.webview_cookies_present);
        assert!(!user.path().join(".dcc-buddy").exists());
        assert!(!user.path().join("persistent").exists());
        let mut second =
            tauri::test::mock_context::<tauri::test::MockRuntime, _>(tauri::test::noop_assets());
        let (other, other_root) = configure_webview_profiles(&mut second).unwrap();
        assert_eq!(other.as_ref().unwrap().path(), other_root);
        assert_ne!(profile.path(), other_root);
    }

    #[cfg(windows)]
    #[test]
    fn protocol_and_restart_share_only_the_selected_buddy_profile() {
        let _lock = ENV_LOCK.lock().unwrap_or_else(|error| error.into_inner());
        let _isolated = EnvVarGuard::set(desktop_lifecycle::DESKTOP_ISOLATED_ENV, "0");
        let user = tempfile::tempdir().unwrap();
        let _user = EnvVarGuard::set("USERPROFILE", user.path());
        let data = user.path().join("data");
        let _data = EnvVarGuard::set("DCC_BUDDY_DATA_DIR", &data);
        let home = user.path().join("home");
        for (configured, root) in [(home.as_path(), &home), (std::path::Path::new(""), &data)] {
            let _home = EnvVarGuard::set("DCC_BUDDY_HOME", configured);
            for launch in [
                deep_link::Launch::Show,
                deep_link::Launch::Panel,
                deep_link::Launch::Ordinary,
            ] {
                let _editor =
                    EnvVarGuard::set("WEBVIEW2_USER_DATA_FOLDER", user.path().join("editor"));
                prepare_protocol_profile(launch);
                let mut context = tauri::test::mock_context(tauri::test::noop_assets());
                let (temporary, selected) = configure_webview_profiles(&mut context).unwrap();
                assert!(temporary.is_none());
                assert!(std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").is_none());
                let app = tauri::test::mock_builder().build(context).unwrap();
                assert_eq!(
                    app.path().app_local_data_dir().unwrap(),
                    root.join("webview2/desktop")
                );
                let browser = browser_webview::EmbeddedBrowserState::new(selected);
                let _changed = EnvVarGuard::set("DCC_BUDDY_HOME", user.path().join("other"));
                assert_eq!(browser.browser_profile_dir(), root.join("browser-profile"));
                for id in ["chrome", "edge"] {
                    assert_eq!(
                        browser.cdp_profile_dir(id),
                        root.join(format!("cdp-{id}-profile"))
                    );
                }
            }
        }
        assert!(!user.path().join(".dcc-buddy").exists());
    }

    #[cfg(windows)]
    #[test]
    fn invalid_explicit_profile_cannot_fall_back_to_a_shared_directory() {
        let _lock = ENV_LOCK.lock().unwrap_or_else(|error| error.into_inner());
        let _isolated = EnvVarGuard::set(desktop_lifecycle::DESKTOP_ISOLATED_ENV, "0");
        let _home = EnvVarGuard::set("DCC_BUDDY_HOME", "relative-profile");
        let mut context =
            tauri::test::mock_context::<tauri::test::MockRuntime, _>(tauri::test::noop_assets());
        assert!(matches!(
            configure_webview_profiles(&mut context),
            Err(error) if error.kind() == std::io::ErrorKind::InvalidInput
        ));
    }

    #[cfg(windows)]
    #[test]
    fn normal_startup_preserves_the_configured_webview_folder() {
        let _lock = ENV_LOCK.lock().unwrap_or_else(|error| error.into_inner());
        let user = tempfile::tempdir().unwrap();
        let _user = EnvVarGuard::set("USERPROFILE", user.path());
        let _home = EnvVarGuard::set("DCC_BUDDY_HOME", "");
        let _data = EnvVarGuard::set("DCC_BUDDY_DATA_DIR", "");
        let _isolated = EnvVarGuard::set(desktop_lifecycle::DESKTOP_ISOLATED_ENV, "0");
        let _folder = EnvVarGuard::set("WEBVIEW2_USER_DATA_FOLDER", "existing-profile");
        prepare_protocol_profile(deep_link::Launch::Ordinary);
        let mut context =
            tauri::test::mock_context::<tauri::test::MockRuntime, _>(tauri::test::noop_assets());
        let (temporary, root) = configure_webview_profiles(&mut context).unwrap();
        assert!(temporary.is_none());
        assert_eq!(root, user.path().join(".dcc-buddy"));
        assert!(context.config().app.app_directories_override.is_none());
        assert_eq!(
            std::env::var("WEBVIEW2_USER_DATA_FOLDER").unwrap(),
            "existing-profile"
        );
        prepare_protocol_profile(deep_link::Launch::Show);
        let (temporary, protocol_root) = configure_webview_profiles(&mut context).unwrap();
        assert!(temporary.is_none());
        assert_eq!(protocol_root, root);
        assert!(context.config().app.app_directories_override.is_none());
        assert!(std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").is_none());
    }

    #[test]
    fn main_commit_survives_before_tauri_setup_and_keeps_the_first_signal() {
        let (builder, receiver) = register_startup_reveal(tauri::test::mock_builder());
        // build() installs the command state. The Ready event has not run setup yet.
        let app = builder
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let timing = serde_json::from_value(serde_json::json!({
            "entryMs": 8, "originMs": 10, "renderMs": 32, "commitMs": 41
        }))
        .unwrap();
        complete_startup(app.state(), Some(timing), None);
        complete_startup(app.state(), None, Some(true));

        assert_eq!(receiver.try_recv(), Ok(StartupSignal::Committed));
        assert_eq!(receiver.try_recv(), Err(mpsc::TryRecvError::Empty));
    }

    #[test]
    fn startup_error_wakes_the_waiter_without_reporting_a_commit() {
        let (builder, receiver) = register_startup_reveal(tauri::test::mock_builder());
        let app = builder
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        assert_eq!(receiver.try_recv(), Err(mpsc::TryRecvError::Empty));
        complete_startup(app.state(), None, Some(true));
        assert_eq!(
            receiver.recv_timeout(Duration::ZERO),
            Ok(StartupSignal::LoadFailed)
        );
    }

    struct FakeGateway {
        port: u16,
        seen: Receiver<()>,
        stop: Arc<AtomicBool>,
        server: Option<JoinHandle<()>>,
    }

    impl FakeGateway {
        fn start(response_delay: Duration) -> Self {
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
            listener.set_nonblocking(true).unwrap();
            let port = listener.local_addr().unwrap().port();
            let (seen_tx, seen) = mpsc::channel();
            let stop = Arc::new(AtomicBool::new(false));
            let server_stop = Arc::clone(&stop);
            let server = thread::spawn(move || {
                while !server_stop.load(Ordering::Acquire) {
                    let (mut stream, _) = match listener.accept() {
                        Ok(connection) => connection,
                        Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                            thread::sleep(Duration::from_millis(2));
                            continue;
                        }
                        Err(error) => panic!("fake gateway accept failed: {error}"),
                    };
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                    let mut request = [0_u8; 4096];
                    let Ok(read) = stream.read(&mut request) else {
                        continue;
                    };
                    if read == 0 {
                        continue;
                    }
                    let _ = seen_tx.send(());
                    thread::sleep(response_delay);
                    let body = serde_json::json!({
                        "ok": true,
                        "service": "dcc-mcp-gateway",
                        "version": "test",
                        "gateway": {
                            "current": {
                                "name": "startup-lifecycle-fixture",
                                "pid": 42,
                                "host": "127.0.0.1",
                                "port": port,
                                "instance_id": INSTANCE_ID
                            }
                        }
                    })
                    .to_string();
                    let response = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = stream.write_all(response.as_bytes());
                }
            });
            Self {
                port,
                seen,
                stop,
                server: Some(server),
            }
        }

        fn wait_until_requested(&self) {
            self.seen
                .recv_timeout(Duration::from_secs(2))
                .expect("gateway start never reached the fixture");
        }
    }

    impl Drop for FakeGateway {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::Release);
            let _ = TcpStream::connect_timeout(
                &(Ipv4Addr::LOCALHOST, self.port).into(),
                Duration::from_millis(100),
            );
            if let Some(server) = self.server.take() {
                let _ = server.join();
            }
        }
    }

    struct EnvVarGuard {
        key: &'static str,
        previous: Option<std::ffi::OsString>,
    }

    impl EnvVarGuard {
        fn set(key: &'static str, value: impl AsRef<std::ffi::OsStr>) -> Self {
            let previous = std::env::var_os(key);
            // SAFETY: lifecycle tests hold ENV_LOCK and restore both variables on drop.
            unsafe { std::env::set_var(key, value) };
            Self { key, previous }
        }
    }

    impl Drop for EnvVarGuard {
        fn drop(&mut self) {
            // SAFETY: lifecycle tests hold ENV_LOCK and restore both variables on drop.
            unsafe {
                match self.previous.take() {
                    Some(value) => std::env::set_var(self.key, value),
                    None => std::env::remove_var(self.key),
                }
            }
        }
    }

    struct LifecycleFixture<'scope> {
        // Borrow the caller's lock so both environment guards are restored before unlock.
        _env_lock: &'scope MutexGuard<'static, ()>,
        _port: EnvVarGuard,
        _registry: EnvVarGuard,
        registry_dir: PathBuf,
        gateway: FakeGateway,
        app: tauri::App<tauri::test::MockRuntime>,
    }

    impl<'scope> LifecycleFixture<'scope> {
        fn new(env_lock: &'scope MutexGuard<'static, ()>, response_delay: Duration) -> Self {
            let gateway = FakeGateway::start(response_delay);
            let registry_dir = std::env::temp_dir().join(format!(
                "dcc-desktop-startup-lifecycle-{}-{}",
                std::process::id(),
                gateway.port
            ));
            let _ = std::fs::remove_dir_all(&registry_dir);
            std::fs::create_dir_all(&registry_dir).unwrap();
            std::fs::write(
                registry_dir.join("services.json"),
                serde_json::json!([{
                    "dcc_type": "__gateway__",
                    "instance_id": INSTANCE_ID,
                    "port": gateway.port,
                    "pid": 42
                }])
                .to_string(),
            )
            .unwrap();
            let port = EnvVarGuard::set(sidecar::GATEWAY_PORT_ENV, gateway.port.to_string());
            let registry = EnvVarGuard::set("DCC_MCP_REGISTRY_DIR", &registry_dir);
            Self {
                _env_lock: env_lock,
                _port: port,
                _registry: registry,
                registry_dir,
                gateway,
                app: tauri::test::mock_app(),
            }
        }

        fn manager(&self) -> Arc<sidecar::SidecarManager<tauri::test::MockRuntime>> {
            Arc::new(sidecar::SidecarManager::new(self.app.handle().clone()))
        }
    }

    impl Drop for LifecycleFixture<'_> {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.registry_dir);
        }
    }

    #[test]
    fn repeated_background_start_reuses_the_active_gateway() {
        let env_lock = ENV_LOCK.lock().unwrap_or_else(|error| error.into_inner());
        let fixture = LifecycleFixture::new(&env_lock, Duration::ZERO);
        let manager = fixture.manager();

        let first =
            tauri::async_runtime::block_on(start_gateway_in_background(Arc::clone(&manager)))
                .expect("first background task panicked")
                .expect("first background start failed");
        let second =
            tauri::async_runtime::block_on(start_gateway_in_background(Arc::clone(&manager)))
                .expect("second background task panicked")
                .expect("repeated background start failed");

        assert_eq!(first.state, sidecar::SidecarState::Running);
        assert_eq!(second.state, sidecar::SidecarState::Running);
        assert_eq!(second.mode, "external");
        assert_eq!(manager.shutdown().state, sidecar::SidecarState::Stopped);
    }

    #[test]
    fn shutdown_wins_while_start_is_observing_and_blocks_later_starts() {
        let env_lock = ENV_LOCK.lock().unwrap_or_else(|error| error.into_inner());
        let fixture = LifecycleFixture::new(&env_lock, Duration::from_millis(500));
        let manager = fixture.manager();
        let first_start = start_gateway_in_background(Arc::clone(&manager));
        fixture.gateway.wait_until_requested();

        let shutdown_manager = Arc::clone(&manager);
        let shutdown = thread::spawn(move || shutdown_manager.shutdown());
        thread::sleep(Duration::from_millis(50));

        let first_status = tauri::async_runtime::block_on(first_start)
            .expect("initial background task panicked")
            .expect("initial background start failed");
        let shutdown_status = shutdown.join().expect("shutdown task panicked");
        let later_start = manager.start().expect_err("start succeeded after shutdown");

        assert_eq!(first_status.state, sidecar::SidecarState::Running);
        assert_eq!(shutdown_status.state, sidecar::SidecarState::Stopped);
        assert_eq!(later_start, "Desktop is shutting down");
    }

    #[test]
    fn starts_restarts_and_stops_inproc_gateway_without_spawning_sidecar() {
        let _env_lock = ENV_LOCK.lock().unwrap_or_else(|error| error.into_inner());
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);

        let registry_dir = std::env::temp_dir().join(format!(
            "dcc-desktop-inproc-gateway-{}-{port}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&registry_dir);
        std::fs::create_dir_all(&registry_dir).unwrap();

        let _port = EnvVarGuard::set(sidecar::GATEWAY_PORT_ENV, port.to_string());
        let _mode = EnvVarGuard::set(sidecar::GATEWAY_MODE_ENV, "inproc");
        let _database = EnvVarGuard::set(
            "DCC_MCP_GATEWAY_ADMIN_DB",
            registry_dir.join("gateway-admin.sqlite"),
        );
        let _registry = EnvVarGuard::set("DCC_MCP_REGISTRY_DIR", &registry_dir);
        let _remote_port = EnvVarGuard::set("DCC_MCP_REMOTE_PORT", "0");

        let app = tauri::test::mock_app();
        let manager = Arc::new(sidecar::SidecarManager::new(app.handle().clone()));

        let started =
            tauri::async_runtime::block_on(start_gateway_in_background(Arc::clone(&manager)))
                .expect("background task panicked")
                .expect("in-process gateway failed to start");
        assert_eq!(started.state, sidecar::SidecarState::Running);
        assert_eq!(started.mode, "inproc");
        assert_eq!(started.binary, sidecar::INPROC_GATEWAY_BINARY);
        assert_eq!(started.pid, Some(std::process::id()));

        let assert_gateway_identity = || {
            let inspection = manager.inspect();
            assert_eq!(inspection.status.port, port);
            assert_eq!(
                inspection.status.registry.configured_dir.as_deref(),
                Some(registry_dir.to_string_lossy().as_ref())
            );
            assert!(
                inspection.health.verified,
                "in-process gateway identity and FileRegistry sentinel must agree: {:?}",
                inspection
            );
            assert_eq!(inspection.health.pid, Some(std::process::id()));
        };
        assert_gateway_identity();

        let restarted = manager
            .restart()
            .expect("in-process gateway restart failed");
        assert_eq!(restarted.state, sidecar::SidecarState::Running);
        assert_eq!(restarted.mode, "inproc");
        assert_gateway_identity();

        let stopped = manager.shutdown();
        assert_eq!(stopped.state, sidecar::SidecarState::Stopped);

        let address = (Ipv4Addr::LOCALHOST, port).into();
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while TcpStream::connect_timeout(&address, Duration::from_millis(100)).is_ok() {
            assert!(
                std::time::Instant::now() < deadline,
                "in-process gateway is still listening after shutdown"
            );
            thread::sleep(Duration::from_millis(50));
        }

        let _ = std::fs::remove_dir_all(&registry_dir);
    }

    #[test]
    #[ignore = "requires an isolated copy of the test executable and real gateway sidecar"]
    fn starts_and_stops_the_bundled_gateway_without_a_window() {
        let _env_lock = ENV_LOCK.lock().unwrap_or_else(|error| error.into_inner());
        let registry = std::env::var_os("DCC_MCP_HEADLESS_GATEWAY_TEST_DIR")
            .expect("an isolated test registry directory is required");
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let _port = EnvVarGuard::set(sidecar::GATEWAY_PORT_ENV, port.to_string());
        let _database = EnvVarGuard::set(
            "DCC_MCP_GATEWAY_ADMIN_DB",
            PathBuf::from(&registry).join("gateway-admin.sqlite"),
        );
        let _registry = EnvVarGuard::set("DCC_MCP_REGISTRY_DIR", registry);
        let _remote_port = EnvVarGuard::set("DCC_MCP_REMOTE_PORT", "0");
        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_shell::init())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let manager = Arc::new(sidecar::SidecarManager::new(app.handle().clone()));
        app.manage(Arc::clone(&manager));
        let result =
            tauri::async_runtime::block_on(start_gateway_in_background(Arc::clone(&manager)))
                .expect("background task panicked");
        let inspection = manager.inspect();
        let logs = manager.logs();
        let stopped = manager.shutdown();
        if result.is_err() || !inspection.health.verified {
            eprintln!(
                "headless gateway result: {result:?}; inspection: {inspection:?}; logs: {logs:?}"
            );
        }
        assert_eq!(result.unwrap().state, sidecar::SidecarState::Running);
        assert!(
            inspection.health.verified,
            "gateway identity and registry must agree"
        );
        assert!(
            !logs
                .iter()
                .any(|entry| entry.message.contains("gateway admin SQLite unavailable")),
            "the isolated gateway admin database must initialize"
        );
        assert_eq!(stopped.state, sidecar::SidecarState::Stopped);
        let address = (Ipv4Addr::LOCALHOST, port).into();
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while TcpStream::connect_timeout(&address, Duration::from_millis(100)).is_ok() {
            assert!(
                std::time::Instant::now() < deadline,
                "owned gateway is still listening after shutdown"
            );
            thread::sleep(Duration::from_millis(50));
        }
    }

    #[test]
    #[ignore = "requires an isolated copy of the test executable without the gateway sidecar"]
    fn missing_bundled_gateway_remains_failed_after_status_refresh() {
        let _env_lock = ENV_LOCK.lock().unwrap_or_else(|error| error.into_inner());
        let registry = std::env::var_os("DCC_MCP_HEADLESS_GATEWAY_TEST_DIR")
            .expect("an isolated test registry directory is required");
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let _port = EnvVarGuard::set(sidecar::GATEWAY_PORT_ENV, port.to_string());
        let _mode = EnvVarGuard::set(sidecar::GATEWAY_MODE_ENV, "sidecar");
        let _registry = EnvVarGuard::set("DCC_MCP_REGISTRY_DIR", registry);
        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_shell::init())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let manager = Arc::new(sidecar::SidecarManager::new(app.handle().clone()));
        app.manage(Arc::clone(&manager));
        let error = manager
            .start()
            .expect_err("gateway sidecar should be absent");
        assert!(error.contains("failed to start gateway sidecar"));
        let status = manager.inspect().status;
        assert_eq!(status.state, sidecar::SidecarState::Failed);
        assert_eq!(status.last_error.as_deref(), Some(error.as_str()));
        assert_eq!(manager.stop().state, sidecar::SidecarState::Stopped);
    }

    #[test]
    #[ignore = "requires an isolated test executable in place of the gateway sidecar"]
    fn gateway_start_timeout_remains_failed_after_status_refresh() {
        let _env_lock = ENV_LOCK.lock().unwrap_or_else(|error| error.into_inner());
        let registry = std::env::var_os("DCC_MCP_HEADLESS_GATEWAY_TEST_DIR")
            .expect("an isolated test registry directory is required");
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let _port = EnvVarGuard::set(sidecar::GATEWAY_PORT_ENV, port.to_string());
        let _mode = EnvVarGuard::set(sidecar::GATEWAY_MODE_ENV, "sidecar");
        let _registry = EnvVarGuard::set("DCC_MCP_REGISTRY_DIR", registry);
        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_shell::init())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let manager = Arc::new(sidecar::SidecarManager::new(app.handle().clone()));
        app.manage(Arc::clone(&manager));
        let error = manager
            .start()
            .expect_err("fake gateway must not become ready");
        assert!(error.contains("did not become ready"));
        let status = manager.inspect().status;
        assert_eq!(status.state, sidecar::SidecarState::Failed);
        assert_eq!(status.last_error.as_deref(), Some(error.as_str()));
        assert_eq!(manager.stop().state, sidecar::SidecarState::Stopped);
    }

    #[test]
    fn panel_launch_keeps_the_editor_in_front_until_an_explicit_show() {
        let (builder, _receiver) = register_startup_reveal(tauri::test::mock_builder());
        let app = builder
            .manage(deep_link::Launch::Panel)
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let lifecycle = Arc::new(DesktopLifecycleState::new(None));
        app.manage(Arc::clone(&lifecycle));
        let main = tauri::WindowBuilder::new(&app, "main")
            .visible(false)
            .build()
            .unwrap();
        // MockRuntime::is_visible always returns true, including after hide().
        // Exercise the actual reveal policy and startup state transitions here.
        assert!(keep_in_tray(app.handle(), &StartupSignal::Committed));
        assert!(!keep_in_tray(app.handle(), &StartupSignal::LoadFailed));
        assert!(!keep_in_tray(app.handle(), &StartupSignal::Watchdog));
        app.state::<StartupRevealState>()
            .update_fallback(|fallback| {
                fallback.document_loaded = true;
                fallback.progress_due = true;
            });
        show_startup_progress(app.handle());
        assert!(
            !app.state::<StartupRevealState>()
                .fallback
                .lock()
                .unwrap()
                .progress_shown
        );
        reveal_main_window(app.handle(), StartupSignal::Committed);
        assert_eq!(app.state::<DeferredWebviews>().0.available_permits(), 1);
        assert_ne!(
            lifecycle.startup_snapshot().phase,
            StartupPhase::Failed.as_str()
        );
        assert!(lifecycle.activate_existing_window(app.handle()));
        assert!(main.is_visible().unwrap());
    }

    #[test]
    fn close_requested_keeps_window_visible_until_the_frontend_hides_it() {
        use tauri::Listener;
        let (builder, _receiver) = register_startup_reveal(tauri::test::mock_builder());
        let app = builder
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let lifecycle = Arc::new(DesktopLifecycleState::new(None));
        app.manage(Arc::clone(&lifecycle));
        lifecycle.set_startup_phase(app.handle(), StartupPhase::WindowRevealed);
        lifecycle.mark_window_visible(app.handle(), true);
        let close_notified = Arc::new(AtomicBool::new(false));
        let captured = Arc::clone(&close_notified);
        app.listen("desktop://close-requested", move |_| {
            captured.store(true, Ordering::SeqCst);
        });
        let window = tauri::WindowBuilder::new(&app, "main").build().unwrap();
        assert!(window.is_visible().unwrap_or(false));
        lifecycle.mark_daemon_ready(app.handle(), true, false);
        handle_close_requested(&window);
        assert!(close_notified.load(Ordering::SeqCst));
        assert!(lifecycle.startup_snapshot().window_visible);
        hide_main_window(window).unwrap();
        assert!(!lifecycle.startup_snapshot().window_visible);
        assert_eq!(
            lifecycle.startup_snapshot().phase,
            StartupPhase::WindowRevealed.as_str()
        );
        crate::tray::show_main_window(app.handle());
        assert!(lifecycle.startup_snapshot().window_visible);
        assert_eq!(
            lifecycle.startup_snapshot().phase,
            StartupPhase::Ready.as_str()
        );
    }

    #[test]
    fn reveal_accepts_a_hidden_tray_resident_window_and_reports_real_failures() {
        use tauri::Listener;
        let (builder, _receiver) = register_startup_reveal(tauri::test::mock_builder());
        let app = builder
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let lifecycle = Arc::new(DesktopLifecycleState::new(None));
        app.manage(Arc::clone(&lifecycle));
        app.manage(DeferredWebviews(tokio::sync::Semaphore::new(1)));
        let unready = Arc::new(std::sync::Mutex::new(Vec::<serde_json::Value>::new()));
        let captured = Arc::clone(&unready);
        app.listen("desktop://startup-unready", move |event| {
            if let Ok(payload) = serde_json::from_str::<serde_json::Value>(event.payload()) {
                captured.lock().unwrap().push(payload);
            }
        });

        // User hid the startup progress window: no main window exists in the mock
        // runtime, but this is a healthy hidden instance, not a startup failure.
        app.state::<StartupRevealState>()
            .update_fallback(|fallback| fallback.progress_shown = true);
        reveal_main_window(app.handle(), StartupSignal::Committed);
        assert_eq!(
            lifecycle.startup_snapshot().phase,
            StartupPhase::WindowRevealed.as_str()
        );
        assert!(unready.lock().unwrap().is_empty());

        // A missing main window without a user hide is still reported as unready.
        app.state::<StartupRevealState>()
            .update_fallback(|fallback| fallback.progress_shown = false);
        reveal_main_window(app.handle(), StartupSignal::Committed);
        assert_eq!(
            lifecycle.startup_snapshot().phase,
            StartupPhase::Failed.as_str()
        );
        assert_eq!(unready.lock().unwrap().len(), 1);
    }

    #[test]
    fn disabled_buddy_status_does_not_report_startup_unready() {
        let mut status = sidecar::BuddySidecarStatus {
            state: sidecar::SidecarState::Stopped,
            mode: "disabled".to_string(),
            ..sidecar::BuddySidecarStatus::disabled("test-endpoint".to_string())
        };
        assert!(!buddy_status_needs_readiness_report(&status));
        status.state = sidecar::SidecarState::Running;
        assert!(!buddy_status_needs_readiness_report(&status));
        status.mode = "bundled".to_string();
        status.state = sidecar::SidecarState::Stopped;
        assert!(buddy_status_needs_readiness_report(&status));
    }

    #[test]
    fn startup_ready_requires_reveal_and_daemon_and_updates_on_regressions() {
        let (builder, _receiver) = register_startup_reveal(tauri::test::mock_builder());
        let app = builder
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let lifecycle = Arc::new(DesktopLifecycleState::new(None));
        app.manage(Arc::clone(&lifecycle));
        app.manage(DeferredWebviews(tokio::sync::Semaphore::new(1)));

        // Simulate the user having hidden the startup progress window to the tray:
        // a hidden window is healthy, and reveal must not claim Ready before Buddy.
        app.state::<StartupRevealState>()
            .update_fallback(|fallback| fallback.progress_shown = true);
        lifecycle.set_startup_phase(app.handle(), StartupPhase::WindowConfigured);
        let window = tauri::WindowBuilder::new(app.handle(), "main")
            .build()
            .unwrap();
        lifecycle.mark_window_visible(app.handle(), true);
        reveal_main_window(app.handle(), StartupSignal::Committed);
        assert_eq!(
            lifecycle.startup_snapshot().phase,
            StartupPhase::WindowRevealed.as_str()
        );
        assert!(!lifecycle.startup_snapshot().daemon_ready);
        assert!(lifecycle.startup_snapshot().window_visible);
        window.hide().unwrap();

        // Once the daemon reports Running, the reveal path can complete startup.
        lifecycle.mark_daemon_ready(app.handle(), true, false);
        complete_startup_ready(app.handle(), false);
        let ready = lifecycle.startup_snapshot();
        assert_eq!(ready.phase, StartupPhase::Ready.as_str());
        assert!(ready.window_visible);
        assert!(ready.daemon_ready);

        // A normal tray hide returns to the healthy hidden-resident phase without
        // reporting failure, and a later daemon stop keeps that healthy phase.
        lifecycle.mark_window_visible(app.handle(), false);
        let after_hide = lifecycle.startup_snapshot();
        assert_eq!(after_hide.phase, StartupPhase::WindowRevealed.as_str());
        assert!(after_hide.daemon_ready);
        assert!(!after_hide.window_visible);
        lifecycle.mark_daemon_ready(app.handle(), false, false);
        assert_eq!(
            lifecycle.startup_snapshot().phase,
            StartupPhase::WindowRevealed.as_str()
        );

        // Tray restoration through the real tray path re-enters Ready.
        lifecycle.mark_window_visible(app.handle(), true);
        lifecycle.mark_daemon_ready(app.handle(), true, false);
        crate::tray::show_main_window(app.handle());
        assert_eq!(
            lifecycle.startup_snapshot().phase,
            StartupPhase::Ready.as_str()
        );
    }

    #[test]
    fn late_reveal_after_watchdog_and_failed_startup_recovers_to_ready() {
        let (builder, _receiver) = register_startup_reveal(tauri::test::mock_builder());
        let app = builder
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let lifecycle = Arc::new(DesktopLifecycleState::new(None));
        app.manage(Arc::clone(&lifecycle));
        app.manage(DeferredWebviews(tokio::sync::Semaphore::new(1)));
        let _window = tauri::WindowBuilder::new(app.handle(), "main")
            .build()
            .unwrap();
        lifecycle.set_startup_phase(app.handle(), StartupPhase::WindowConfigured);
        lifecycle.mark_window_visible(app.handle(), true);

        // Watchdog fires while the daemon is already running and no further
        // `buddy://status` emission will arrive.
        lifecycle.set_startup_phase(app.handle(), StartupPhase::WindowWatchdog);
        lifecycle.mark_daemon_ready(app.handle(), true, false);
        reveal_main_window(app.handle(), StartupSignal::Committed);
        assert_eq!(
            lifecycle.startup_snapshot().phase,
            StartupPhase::Ready.as_str()
        );

        // A startup failure followed by a successful tray reveal also recovers.
        lifecycle.report_startup_failure(app.handle());
        lifecycle.mark_window_visible(app.handle(), true);
        crate::tray::show_main_window(app.handle());
        assert_eq!(
            lifecycle.startup_snapshot().phase,
            StartupPhase::Ready.as_str()
        );
    }

    #[test]
    fn hidden_progress_reveal_does_not_commit_ready() {
        let (builder, _receiver) = register_startup_reveal(tauri::test::mock_builder());
        let app = builder
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let lifecycle = Arc::new(DesktopLifecycleState::new(None));
        app.manage(Arc::clone(&lifecycle));
        app.manage(DeferredWebviews(tokio::sync::Semaphore::new(1)));
        lifecycle.set_startup_phase(app.handle(), StartupPhase::WindowConfigured);
        app.state::<StartupRevealState>()
            .update_fallback(|fallback| fallback.progress_shown = true);
        reveal_main_window(app.handle(), StartupSignal::Committed);

        // `window_visible` stayed false because the user hid the progress window.
        lifecycle.mark_daemon_ready(app.handle(), true, false);
        complete_startup_ready(app.handle(), false);
        let snapshot = lifecycle.startup_snapshot();
        assert_eq!(snapshot.phase, StartupPhase::WindowRevealed.as_str());
        assert!(!snapshot.window_visible);
        assert!(snapshot.daemon_ready);
    }

    #[test]
    fn daemon_supervisor_loss_regresses_ready_to_revealed() {
        let app = tauri::test::mock_app();
        let lifecycle = Arc::new(DesktopLifecycleState::new(None));
        app.manage(Arc::clone(&lifecycle));
        lifecycle.set_startup_phase(app.handle(), StartupPhase::WindowConfigured);
        lifecycle.mark_window_visible(app.handle(), true);
        lifecycle.set_startup_phase(app.handle(), StartupPhase::Failed);

        let running = sidecar::BuddySidecarStatus {
            state: sidecar::SidecarState::Running,
            mode: "bundled".to_string(),
            ..sidecar::BuddySidecarStatus::disabled("test-endpoint".to_string())
        };
        sidecar::buddy::emit_buddy_status_for_test(app.handle(), &running);
        assert_eq!(
            lifecycle.startup_snapshot().phase,
            StartupPhase::Ready.as_str()
        );

        // A stopped status from a supervised daemon must regress the phase so the
        // snapshot never shows `ready` with `daemon_ready=false`.
        let stopped = sidecar::BuddySidecarStatus::stopped_after_live_probe_failed(
            "test-endpoint".to_string(),
            Some("127.0.0.1:49888".to_string()),
        );
        sidecar::buddy::emit_buddy_status_for_test(app.handle(), &stopped);
        let snapshot = lifecycle.startup_snapshot();
        assert_eq!(snapshot.phase, StartupPhase::WindowRevealed.as_str());
        assert!(!snapshot.daemon_ready);
    }

    #[test]
    fn hiding_the_window_never_clears_a_failed_startup_phase() {
        let (builder, _receiver) = register_startup_reveal(tauri::test::mock_builder());
        let app = builder
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let lifecycle = Arc::new(DesktopLifecycleState::new(None));
        app.manage(Arc::clone(&lifecycle));
        lifecycle.set_startup_phase(app.handle(), StartupPhase::WindowRevealed);
        let window = tauri::WindowBuilder::new(&app, "main").build().unwrap();
        lifecycle.mark_window_visible(app.handle(), true);
        lifecycle.report_startup_failure(app.handle());

        hide_main_window(window).unwrap();
        assert!(!lifecycle.startup_snapshot().window_visible);
        assert_eq!(
            lifecycle.startup_snapshot().phase,
            StartupPhase::Failed.as_str()
        );
    }

    #[test]
    fn failed_daemon_probe_recovers_when_a_live_handshake_succeeds() {
        let app = tauri::test::mock_app();
        let lifecycle = Arc::new(DesktopLifecycleState::new(None));
        app.manage(Arc::clone(&lifecycle));
        lifecycle.set_startup_phase(app.handle(), StartupPhase::WindowConfigured);
        lifecycle.mark_window_visible(app.handle(), true);
        lifecycle.set_startup_phase(app.handle(), StartupPhase::Failed);

        // A disabled Buddy status is not a live handshake and cannot clear the failure.
        let disabled = sidecar::BuddySidecarStatus::disabled("test-endpoint".to_string());
        sidecar::buddy::emit_buddy_status_for_test(app.handle(), &disabled);
        assert_eq!(
            lifecycle.startup_snapshot().phase,
            StartupPhase::Failed.as_str()
        );

        // A verified Running handshake restores the reveal phase, then Ready.
        let running = sidecar::BuddySidecarStatus {
            state: sidecar::SidecarState::Running,
            mode: "bundled".to_string(),
            ..sidecar::BuddySidecarStatus::disabled("test-endpoint".to_string())
        };
        sidecar::buddy::emit_buddy_status_for_test(app.handle(), &running);
        assert_eq!(
            lifecycle.startup_snapshot().phase,
            StartupPhase::Ready.as_str()
        );
        assert!(lifecycle.startup_snapshot().daemon_ready);
    }

    #[test]
    fn async_daemon_ready_and_disabled_buddy_advance_startup_to_ready() {
        let (builder, _receiver) = register_startup_reveal(tauri::test::mock_builder());
        let app = builder
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let lifecycle = Arc::new(DesktopLifecycleState::new(None));
        app.manage(Arc::clone(&lifecycle));
        app.manage(DeferredWebviews(tokio::sync::Semaphore::new(1)));
        lifecycle.set_startup_phase(app.handle(), StartupPhase::WindowConfigured);
        app.state::<StartupRevealState>()
            .update_fallback(|fallback| fallback.progress_shown = true);
        // `show_startup_progress` already made the progress window visible.
        lifecycle.mark_window_visible(app.handle(), true);

        // Window reveals before the background Buddy start completes.
        reveal_main_window(app.handle(), StartupSignal::Committed);
        assert_eq!(
            lifecycle.startup_snapshot().phase,
            StartupPhase::WindowRevealed.as_str()
        );

        // A late Running status must advance the phase without another reveal.
        let running = sidecar::BuddySidecarStatus {
            state: sidecar::SidecarState::Running,
            mode: "bundled".to_string(),
            ..sidecar::BuddySidecarStatus::disabled("test-endpoint".to_string())
        };
        sidecar::buddy::emit_buddy_status_for_test(app.handle(), &running);
        let ready = lifecycle.startup_snapshot();
        assert_eq!(ready.phase, StartupPhase::Ready.as_str());
        assert!(ready.daemon_ready);
    }

    #[test]
    fn disabled_buddy_is_ready_without_fabricating_daemon_ready() {
        let (builder, _receiver) = register_startup_reveal(tauri::test::mock_builder());
        let app = builder
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let lifecycle = Arc::new(DesktopLifecycleState::new(None));
        app.manage(Arc::clone(&lifecycle));
        app.manage(DeferredWebviews(tokio::sync::Semaphore::new(1)));
        lifecycle.set_startup_phase(app.handle(), StartupPhase::WindowConfigured);
        app.state::<StartupRevealState>()
            .update_fallback(|fallback| fallback.progress_shown = true);
        lifecycle.mark_window_visible(app.handle(), true);
        reveal_main_window(app.handle(), StartupSignal::Committed);

        let disabled = sidecar::BuddySidecarStatus::disabled("test-endpoint".to_string());
        sidecar::buddy::emit_buddy_status_for_test(app.handle(), &disabled);
        let snapshot = lifecycle.startup_snapshot();
        assert_eq!(snapshot.phase, StartupPhase::Ready.as_str());
        assert!(!snapshot.daemon_ready);
    }

    #[test]
    fn set_startup_phase_ready_never_fabricates_readiness_flags() {
        let (builder, _receiver) = register_startup_reveal(tauri::test::mock_builder());
        let app = builder
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let lifecycle = Arc::new(DesktopLifecycleState::new(None));
        app.manage(Arc::clone(&lifecycle));
        lifecycle.set_startup_phase(app.handle(), StartupPhase::Ready);
        let snapshot = lifecycle.startup_snapshot();
        assert_ne!(snapshot.phase, StartupPhase::Ready.as_str());
        assert!(!snapshot.window_visible);
        assert!(!snapshot.daemon_ready);

        // Even with a real daemon handshake, `Ready` cannot skip `WindowRevealed`.
        lifecycle.mark_daemon_ready(app.handle(), true, false);
        lifecycle.complete_startup_ready(app.handle(), false);
        assert_eq!(
            lifecycle.startup_snapshot().phase,
            StartupPhase::Electing.as_str()
        );
    }

    #[test]
    fn transitional_daemon_and_window_updates_do_not_fail_startup() {
        use tauri::Listener;
        let app = tauri::test::mock_app();
        let lifecycle = Arc::new(DesktopLifecycleState::new(None));
        app.manage(Arc::clone(&lifecycle));
        let unready = Arc::new(std::sync::Mutex::new(Vec::<serde_json::Value>::new()));
        let captured = Arc::clone(&unready);
        app.listen("desktop://startup-unready", move |event| {
            if let Ok(payload) = serde_json::from_str::<serde_json::Value>(event.payload()) {
                captured.lock().unwrap().push(payload);
            }
        });

        for phase in [
            StartupPhase::SetupEntered,
            StartupPhase::GatewayStarting,
            StartupPhase::BuddyStarting,
            StartupPhase::WindowConfigured,
        ] {
            lifecycle.set_startup_phase(app.handle(), phase);
            lifecycle.mark_daemon_ready(app.handle(), false, false);
            lifecycle.mark_window_visible(app.handle(), false);
            let snapshot = lifecycle.startup_snapshot();
            assert_eq!(snapshot.phase, phase.as_str());
            assert!(!snapshot.daemon_ready);
            assert!(!snapshot.window_visible);
        }
        assert!(unready.lock().unwrap().is_empty());
    }

    #[test]
    fn native_recovery_message_distinguishes_missing_offline_locales_and_unknown_floor() {
        let missing = format_native_recovery_message_for_locale(
            "0.1.17",
            "Newer DCC Buddy data detected. Startup stopped.",
            None,
            &NativeProbeOutcome::NoCompatiblePackage,
            true,
            NativeRecoveryLocale::EnUs,
        );
        assert!(missing.contains("v0.1.17"));
        assert!(missing.contains("A verified compatible package is not published yet."));
        assert!(missing.contains("Required version: unknown"));
        assert!(missing.contains(OFFICIAL_RELEASES_URL));
        assert!(missing.contains("Your existing data is untouched."));

        let offline_zh = format_native_recovery_message_for_locale(
            "0.1.17",
            "Newer DCC Buddy data detected. Startup stopped.",
            Some("0.1.19"),
            &NativeProbeOutcome::Unavailable,
            true,
            NativeRecoveryLocale::ZhCn,
        );
        assert!(offline_zh.contains("v0.1.17"));
        assert!(offline_zh.contains("0.1.19"));
        assert!(offline_zh.contains(OFFICIAL_RELEASES_URL));
        assert_ne!(offline_zh, missing);
        let expected_zh_offline =
            native_lifecycle_text(NativeRecoveryLocale::ZhCn, "recoveryOffline", &[]);
        let expected_zh_unavail =
            native_lifecycle_text(NativeRecoveryLocale::ZhCn, "recoveryUnavailable", &[]);
        assert!(offline_zh.contains(&expected_zh_offline));
        assert!(!offline_zh.contains(&expected_zh_unavail));

        let verified_unknown_floor = format_native_recovery_message_for_locale(
            "0.1.17",
            "Newer DCC Buddy data detected. Startup stopped.",
            None,
            &NativeProbeOutcome::Verified(
                "0.1.18".into(),
                "https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/v0.1.18".into(),
            ),
            true,
            NativeRecoveryLocale::EnUs,
        );
        assert!(verified_unknown_floor.contains("Required version: unknown"));
        assert!(verified_unknown_floor.contains("Verified release: v0.1.18"));
        assert!(verified_unknown_floor.contains("releases/tag/v0.1.18"));
        assert!(!verified_unknown_floor.contains("not published yet"));

        let partial_migration_ja = format_native_recovery_message_for_locale(
            "0.1.17",
            "Migration interrupted.",
            None,
            &NativeProbeOutcome::NoCompatiblePackage,
            false,
            NativeRecoveryLocale::JaJp,
        );
        assert!(partial_migration_ja.contains(&native_lifecycle_text(
            NativeRecoveryLocale::JaJp,
            "preserveDataMigration",
            &[],
        )));
    }

    #[test]
    fn platform_keys_and_404_fallback_cover_all_architectures_and_prevent_profile_writes() {
        assert_eq!(
            stable_platform_key_for("windows", "x86_64"),
            Some("windows-x86_64")
        );
        assert_eq!(
            stable_platform_key_for("windows", "aarch64"),
            Some("windows-aarch64")
        );
        assert_eq!(
            stable_platform_key_for("macos", "aarch64"),
            Some("darwin-aarch64")
        );
        assert_eq!(
            stable_platform_key_for("macos", "x86_64"),
            Some("darwin-x86_64")
        );
        assert_eq!(
            stable_platform_key_for("linux", "x86_64"),
            Some("linux-x86_64")
        );
        assert_eq!(
            stable_platform_key_for("linux", "aarch64"),
            Some("linux-aarch64")
        );

        // When v0.1.19 Latest has no latest.json yet, fallback inspects v0.1.18 if complete,
        // and rejects v0.1.18 if the profile requires v0.1.19 or if .sig is missing.
        let releases = vec![
            NativeGitHubRelease {
                tag_name: "v0.1.19".into(),
                draft: false,
                prerelease: false,
                assets: vec![],
            },
            NativeGitHubRelease {
                tag_name: "v0.1.18".into(),
                draft: false,
                prerelease: false,
                assets: vec![
                    NativeGitHubAsset {
                        name: "latest.json".into(),
                        state: "uploaded".into(),
                        size: 512,
                    },
                    NativeGitHubAsset {
                        name: "DCC.Buddy_0.1.18_x64-setup.exe".into(),
                        state: "uploaded".into(),
                        size: 4096,
                    },
                    NativeGitHubAsset {
                        name: "DCC.Buddy_0.1.18_x64-setup.exe.sig".into(),
                        state: "uploaded".into(),
                        size: 128,
                    },
                ],
            },
        ];
        let manifest: NativeStableManifest = serde_json::from_value(serde_json::json!({
            "version": "0.1.18",
            "platforms": {
                "windows-x86_64": {
                    "signature": "c2ln",
                    "url": "https://github.com/dcc-mcp/dcc-mcp-desktop/releases/download/v0.1.18/DCC.Buddy_0.1.18_x64-setup.exe"
                }
            }
        }))
        .unwrap();
        // When the required floor is unknown or unparseable, skipping an unready newer
        // Stable tag (v0.1.19) must not recommend an older tag (v0.1.18).
        for unknown_or_invalid in [None, Some(""), Some("   "), Some("not-a-version")] {
            assert!(
                select_fallback_stable_release(&releases, unknown_or_invalid).is_none(),
                "must not fall back to older tag for floor: {unknown_or_invalid:?}",
            );
            assert_eq!(
                verify_fallback_release_manifest(
                    FallbackStableRelease {
                        release: &releases[1],
                        skipped_newer_tag: true,
                    },
                    &manifest,
                    "windows-x86_64",
                    "0.1.17",
                    unknown_or_invalid,
                ),
                NativeProbeOutcome::NoCompatiblePackage,
                "verify must fail closed when newer tag was skipped for floor: {unknown_or_invalid:?}",
            );
        }

        let picked = select_fallback_stable_release(&releases, Some("0.1.18")).unwrap();
        assert_eq!(picked.release.tag_name, "v0.1.18");
        assert!(picked.skipped_newer_tag);
        assert_eq!(
            verify_fallback_release_manifest(
                picked,
                &manifest,
                "windows-x86_64",
                "0.1.17",
                Some("0.1.18"),
            ),
            NativeProbeOutcome::Verified(
                "0.1.18".into(),
                "https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/v0.1.18".into(),
            ),
        );
        let picked_higher = select_fallback_stable_release(&releases, Some("0.1.19")).unwrap();
        assert_eq!(
            verify_fallback_release_manifest(
                picked_higher,
                &manifest,
                "windows-x86_64",
                "0.1.17",
                Some("0.1.19"),
            ),
            NativeProbeOutcome::NoCompatiblePackage,
        );

        // When the newest Stable tag itself has uploaded assets (no newer tag skipped),
        // an unknown floor still verifies that newest tag.
        let newest_ready = vec![releases[1].clone()];
        let picked_newest = select_fallback_stable_release(&newest_ready, None).unwrap();
        assert_eq!(picked_newest.release.tag_name, "v0.1.18");
        assert!(!picked_newest.skipped_newer_tag);
        assert_eq!(
            verify_fallback_release_manifest(
                picked_newest,
                &manifest,
                "windows-x86_64",
                "0.1.17",
                None,
            ),
            NativeProbeOutcome::Verified(
                "0.1.18".into(),
                "https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/v0.1.18".into(),
            ),
        );

        // External recovery helper refuses paths inside dcc_buddy_home or cuemesh_home.
        let tmp = tempfile::tempdir().unwrap();
        let dcc_home = tmp.path().join("dcc-home");
        let cuemesh_home = tmp.path().join("cuemesh-home");
        let out_dir = tmp.path().join("scratch");
        std::fs::create_dir_all(&dcc_home).unwrap();
        std::fs::create_dir_all(&cuemesh_home).unwrap();
        std::fs::create_dir_all(&out_dir).unwrap();
        let paths = dcc_mcp_desktop::app_migration::MigrationRuntimePaths {
            dcc_buddy_home: dcc_home.clone(),
            cuemesh_home: cuemesh_home.clone(),
            legacy_cuemesh_home: None,
            user_bin_dir: None,
            bundled_bin_dir: None,
            sidecar_pins_json: None,
        };
        assert!(!write_external_portable_recovery_file(
            &paths,
            &dcc_home.join("startup-recovery.txt"),
            "blocked"
        ));
        assert!(!write_external_portable_recovery_file(
            &paths,
            &cuemesh_home.join("startup-recovery.txt"),
            "blocked"
        ));
        assert!(!dcc_home.join("startup-recovery.txt").exists());
        assert!(!cuemesh_home.join("startup-recovery.txt").exists());
        let external_file = out_dir.join("recovery.txt");
        assert!(write_external_portable_recovery_file(
            &paths,
            &external_file,
            "blocked"
        ));
        assert_eq!(std::fs::read_to_string(&external_file).unwrap(), "blocked");
    }

    #[test]
    fn startup_probe_runs_async_reqwest_without_a_tokio_runtime() {
        // The launcher calls startup_blocked before Tauri initializes its runtime.
        // A raw-waker poll of an async reqwest future panics there; the startup
        // probe must provide a reactor and timer on a runtime-free thread.
        let outcome = block_on_startup_probe(|| {
            probe_native_compatible_release("0.1.17", Some("0.1.18".into()))
        });
        // Accept any valid probe outcome so the test does not depend on whether
        // the live GitHub Latest release already meets the required version.
        assert!(matches!(
            outcome,
            NativeProbeOutcome::Verified(_, _)
                | NativeProbeOutcome::Unavailable
                | NativeProbeOutcome::NoCompatiblePackage
        ));
    }

    #[test]
    fn native_release_selection_enforces_stable_floor_signature_and_asset_tag() {
        let asset = "https://github.com/dcc-mcp/dcc-mcp-desktop/releases/download/v0.1.18/dcc-buddy_0.1.18_x64.msi.zip";
        let signed = serde_json::json!({
            "version": "0.1.18",
            "platforms": { "windows-x86_64": { "signature": "c2ln", "url": asset } }
        });
        let manifest: NativeStableManifest = serde_json::from_value(signed).unwrap();
        assert_eq!(
            select_native_compatible_release(&manifest, "windows-x86_64", "0.1.17", Some("0.1.18")),
            NativeProbeOutcome::Verified(
                "0.1.18".into(),
                "https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/v0.1.18".into(),
            ),
        );
        assert_eq!(
            select_native_compatible_release(&manifest, "windows-x86_64", "0.1.17", Some("0.1.19")),
            NativeProbeOutcome::NoCompatiblePackage,
        );
        assert_eq!(
            select_native_compatible_release(&manifest, "windows-x86_64", "0.1.18", None),
            NativeProbeOutcome::NoCompatiblePackage,
        );
        assert_eq!(
            select_native_compatible_release(&manifest, "darwin-aarch64", "0.1.17", None),
            NativeProbeOutcome::NoCompatiblePackage,
        );

        // A release tag without the `v` prefix is preserved from the asset URL.
        let unprefixed: NativeStableManifest = serde_json::from_value(serde_json::json!({
            "version": "0.1.18",
            "platforms": {
                "windows-x86_64": {
                    "signature": "c2ln",
                    "url": "https://github.com/dcc-mcp/dcc-mcp-desktop/releases/download/0.1.18/app.zip"
                }
            }
        }))
        .unwrap();
        assert_eq!(
            select_native_compatible_release(&unprefixed, "windows-x86_64", "0.1.17", None),
            NativeProbeOutcome::Verified(
                "0.1.18".into(),
                "https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/0.1.18".into(),
            ),
        );

        // A mismatched or unsigned asset cannot produce a download target.
        let mismatched: NativeStableManifest = serde_json::from_value(serde_json::json!({
            "version": "0.1.18",
            "platforms": { "windows-x86_64": { "signature": "c2ln", "url": asset.replace("v0.1.18", "v0.1.16") } }
        }))
        .unwrap();
        assert_eq!(
            select_native_compatible_release(&mismatched, "windows-x86_64", "0.1.17", None),
            NativeProbeOutcome::NoCompatiblePackage,
        );
        let unsigned: NativeStableManifest = serde_json::from_value(serde_json::json!({
            "version": "0.1.18",
            "platforms": { "windows-x86_64": { "url": asset } }
        }))
        .unwrap();
        assert_eq!(
            select_native_compatible_release(&unsigned, "windows-x86_64", "0.1.17", None),
            NativeProbeOutcome::NoCompatiblePackage,
        );

        let prerelease: NativeStableManifest = serde_json::from_value(serde_json::json!({
            "version": "0.1.18-nightly.1",
            "platforms": { "windows-x86_64": { "signature": "c2ln", "url": asset } }
        }))
        .unwrap();
        assert_eq!(
            select_native_compatible_release(&prerelease, "windows-x86_64", "0.1.17", None),
            NativeProbeOutcome::NoCompatiblePackage,
        );

        // Only exact major.minor.patch strings pass; SimpleSemver alone strips
        // `+build` and tolerates a trailing `-`.
        for version in ["0.1.18+meta", "0.1.18-", "v0.1.18+build"] {
            let loose: NativeStableManifest = serde_json::from_value(serde_json::json!({
                "version": version,
                "platforms": { "windows-x86_64": { "signature": "c2ln", "url": asset } }
            }))
            .unwrap();
            assert_eq!(
                select_native_compatible_release(&loose, "windows-x86_64", "0.1.17", None),
                NativeProbeOutcome::NoCompatiblePackage,
                "rejected version: {version}",
            );
        }
        // Floor strings may carry prerelease or build metadata; they must still
        // gate candidate releases instead of silently disabling the floor check.
        for floor in ["0.2.0+meta", "0.1.19-rc.1", "not-a-version"] {
            assert_eq!(
                select_native_compatible_release(
                    &manifest,
                    "windows-x86_64",
                    "0.1.17",
                    Some(floor),
                ),
                NativeProbeOutcome::NoCompatiblePackage,
                "floor must reject 0.1.18: {floor}",
            );
        }
        assert_eq!(
            select_native_compatible_release(
                &manifest,
                "windows-x86_64",
                "0.1.17",
                Some("0.1.18+meta"),
            ),
            NativeProbeOutcome::Verified(
                "0.1.18".into(),
                "https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/v0.1.18".into(),
            ),
        );
        assert_eq!(
            max_compatible_version(Some("0.1.17"), Some("0.1.19")),
            Some("0.1.19".into()),
        );
        assert_eq!(
            max_compatible_version(Some("0.1.19"), None),
            Some("0.1.19".into()),
        );
        assert_eq!(max_compatible_version(None, None), None);
        for (left, right, expected_invalid) in [
            (Some("not-a-version"), Some("0.1.18"), "not-a-version"),
            (Some("0.1.18"), Some("not-a-version"), "not-a-version"),
            (Some("bad-left"), Some("bad-right"), "bad-left"),
        ] {
            let combined = max_compatible_version(left, right);
            assert_eq!(combined.as_deref(), Some(expected_invalid));
            assert_eq!(
                select_native_compatible_release(
                    &manifest,
                    "windows-x86_64",
                    "0.1.17",
                    combined.as_deref(),
                ),
                NativeProbeOutcome::NoCompatiblePackage,
                "dual-floor invalid value must fail closed: ({left:?}, {right:?})",
            );
        }
    }

    #[test]
    fn stable_version_is_extracted_from_release_tag_url() {
        assert_eq!(
            stable_version_from_release_url(
                "https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/v0.1.18"
            ),
            Some("0.1.18".into()),
        );
        assert_eq!(
            stable_version_from_release_url(
                "https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/0.1.18"
            ),
            Some("0.1.18".into()),
        );
        assert_eq!(
            stable_version_from_release_url(
                "https://github.com/dcc-mcp/dcc-mcp-desktop/releases/tag/v0.1.18-nightly.1"
            ),
            None,
        );
        assert_eq!(
            stable_version_from_release_url("https://evil.example/releases/tag/v0.1.18"),
            None,
        );
    }

    #[test]
    fn virtual_monitor_launch_requires_leading_flag() {
        let args = |items: &[&str]| {
            items
                .iter()
                .map(std::ffi::OsString::from)
                .collect::<Vec<_>>()
        };
        assert!(is_virtual_monitor_launch(args(&[
            "dcc-mcp-desktop",
            "--virtual-monitor",
        ])));
        assert!(is_virtual_monitor_launch(args(&[
            "dcc-mcp-desktop",
            "--virtual-monitor",
            "--extra",
        ])));
        assert!(!is_virtual_monitor_launch(args(&["dcc-mcp-desktop"])));
        assert!(!is_virtual_monitor_launch(args(&[
            "dcc-mcp-desktop",
            "--prepare-portable-profile",
            "--virtual-monitor",
        ])));
    }
}
