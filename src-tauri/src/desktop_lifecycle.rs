//! Unified desktop single-instance takeover and multi-subsystem graceful shutdown
//! powered by `sidecarkit` `0.3.0`.
//!
//! Coordinates:
//! 1. Version- and `exe_hash`-aware single-instance election (`SidecarRuntime::start_with_wakeup`)
//!    so newer desktop installers or rebuilt dev packages automatically evict older running
//!    clients while same-version launches wake up the existing main window via `ipckit`.
//! 2. Safe eviction of legacy pre-`sidecarkit` (`<= 0.1.2`) invisible `dcc-mcp-desktop` processes
//!    on Windows upgrade when holding the global session lock.
//! 3. `ManagedSidecarGroup` + deterministic 4-step exit pipeline:
//!    - Step 1: Close embedded native child WebView2 (`browser_webview::destroy_embedded_browser`)
//!    - Step 2: Gracefully drain embedded `CueMeshHostManager` (`cuemesh_server::serve_until`)
//!    - Step 3: Shut down owned `BuddySidecarManager`, owned `SidecarManager`, `AgentSessionManager`
//!      process trees, `VoiceManager` process tree, and `ManagedSidecarGroup`
//!    - Step 4: Drop `SidecarRuntime` (immediately releasing the OS lock & control pipe) before
//!      invoking `app.exit(code)`

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use sidecarkit::{
    BootstrapOutcome, ControlTransport, ElectionPolicy, EndpointLayout, IpcKitControlTransport,
    ManagedSidecarGroup, ServiceSpec, ShutdownReason, SidecarRuntime, WakeupCallback,
};
use tauri::{AppHandle, Emitter, Manager, Runtime, Wry};

pub const DESKTOP_SERVICE_NAME: &str = "dcc-mcp-desktop";
pub const DESKTOP_PROTOCOL_MAJOR: u32 = 1;
pub const DESKTOP_ISOLATED_ENV: &str = "DCC_MCP_DESKTOP_ISOLATED";

/// Bounded, non-secret startup phase hints for diagnostics and wakeup activation.
/// Never store paths, PIDs, or raw OS errors here: these travel through IPC and logs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StartupPhase {
    Electing,
    ProfileOpen,
    SetupEntered,
    WindowConfigured,
    GatewayStarting,
    BuddyStarting,
    CueMeshStarting,
    WindowRevealed,
    Ready,
    WindowWatchdog,
    Failed,
}

impl StartupPhase {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Electing => "electing",
            Self::ProfileOpen => "profile_open",
            Self::SetupEntered => "setup_entered",
            Self::WindowConfigured => "window_configured",
            Self::GatewayStarting => "gateway_starting",
            Self::BuddyStarting => "buddy_starting",
            Self::CueMeshStarting => "cuemesh_starting",
            Self::WindowRevealed => "window_revealed",
            Self::Ready => "ready",
            Self::WindowWatchdog => "window_watchdog",
            Self::Failed => "failed",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StartupPhaseSnapshot {
    pub phase: String,
    pub window_visible: bool,
    pub daemon_ready: bool,
}

/// Strip control characters and bound diagnostic detail before it reaches logs, IPC, or UI.
pub fn sanitize_startup_detail(detail: &str) -> String {
    detail
        .chars()
        .filter(|c| !c.is_control())
        .take(240)
        .collect()
}

static WAKEUP_APP_HANDLE: OnceLock<AppHandle<Wry>> = OnceLock::new();

pub enum SingleInstanceBootstrap {
    /// Proceed with starting Tauri and attach this `DesktopLifecycleState` to `app.manage(...)`.
    Primary(Arc<DesktopLifecycleState>),
    /// Existing instance acknowledged the wakeup request; exit `0` immediately.
    DelegatedToRunningPeer,
    /// Keep the existing instance intact but report why activation could not be requested.
    PeerWakeupFailed(String),
}

pub struct DesktopLifecycleState {
    runtime: Mutex<Option<Box<SidecarRuntime>>>,
    sidecar_group: Option<ManagedSidecarGroup>,
    shutting_down: AtomicBool,
    subsystems_cleaned: AtomicBool,
    startup_phase: Mutex<StartupPhase>,
    window_visible: AtomicBool,
    daemon_ready: AtomicBool,
}

impl DesktopLifecycleState {
    pub fn new(runtime: Option<Box<SidecarRuntime>>) -> Self {
        Self {
            runtime: Mutex::new(runtime),
            sidecar_group: ManagedSidecarGroup::new().ok(),
            shutting_down: AtomicBool::new(false),
            subsystems_cleaned: AtomicBool::new(false),
            startup_phase: Mutex::new(StartupPhase::Electing),
            window_visible: AtomicBool::new(false),
            daemon_ready: AtomicBool::new(false),
        }
    }

    /// Update the startup phase. Direct transitions to `Ready` are rejected so callers
    /// must go through `complete_startup_ready`, which checks the phase and readiness flags.
    /// Regression phases (`Failed`, `WindowWatchdog`) are never overwritten by routine
    /// progress updates; recovery requires a verified reveal (`reveal_startup_phase`) or
    /// a live daemon handshake.
    pub fn set_startup_phase<R: Runtime>(&self, app: &AppHandle<R>, phase: StartupPhase) {
        {
            let mut current = self
                .startup_phase
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if phase == StartupPhase::Ready
                || matches!(
                    *current,
                    StartupPhase::Failed | StartupPhase::WindowWatchdog
                )
            {
                return;
            }
            *current = phase;
        }
        crate::startup_diagnostic(&format!("startup_phase={}", phase.as_str()));
        self.emit_startup_snapshot(app);
    }

    /// Recover from `Failed` / `WindowWatchdog` after a verified window reveal.
    /// Only callers that confirmed the main window is actually visible may use this;
    /// routine startup progress must keep using `set_startup_phase`.
    pub fn reveal_startup_phase<R: Runtime>(&self, app: &AppHandle<R>) {
        {
            let mut current = self
                .startup_phase
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            *current = StartupPhase::WindowRevealed;
        }
        crate::startup_diagnostic(&format!(
            "startup_phase={}",
            StartupPhase::WindowRevealed.as_str()
        ));
        self.emit_startup_snapshot(app);
    }

    /// Complete startup once the window has been revealed and the daemon has either
    /// completed a live handshake or Buddy is explicitly disabled. The phase check,
    /// visibility, the readiness flags, and the `Ready` commit all happen under one
    /// lock so a concurrent daemon or visibility update cannot commit a stale `Ready`.
    pub fn complete_startup_ready<R: Runtime>(&self, app: &AppHandle<R>, buddy_disabled: bool) {
        let advanced = {
            let mut current = self
                .startup_phase
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if *current != StartupPhase::WindowRevealed
                || !self.window_visible.load(Ordering::Relaxed)
                || !(self.daemon_ready.load(Ordering::Relaxed) || buddy_disabled)
            {
                false
            } else {
                *current = StartupPhase::Ready;
                true
            }
        };
        if advanced {
            crate::startup_diagnostic(&format!("startup_phase={}", StartupPhase::Ready.as_str()));
            self.emit_startup_snapshot(app);
        }
    }

    /// Reconcile the startup phase after an observed daemon handshake. A verified
    /// `Running` handshake recovers a previously failed startup as long as the window
    /// requirement also holds; disabled Buddy is not a live handshake. When a supervised
    /// daemon becomes unready, a hidden tray resident returns to `WindowRevealed` so a
    /// later recovery handshake can advance it back to `Ready`; disabled Buddy emits do
    /// not shake the phase.
    pub fn mark_daemon_ready<R: Runtime>(
        &self,
        app: &AppHandle<R>,
        ready: bool,
        buddy_disabled: bool,
    ) {
        let mut current = self
            .startup_phase
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        self.daemon_ready.store(ready, Ordering::Release);
        if matches!(
            *current,
            StartupPhase::Failed | StartupPhase::WindowWatchdog
        ) && ready
        {
            *current = if self.window_visible.load(Ordering::Relaxed) {
                StartupPhase::WindowRevealed
            } else {
                StartupPhase::WindowConfigured
            };
        } else if !ready && !buddy_disabled && *current == StartupPhase::Ready {
            *current = StartupPhase::WindowRevealed;
        }
        drop(current);
        self.emit_startup_snapshot(app);
    }

    /// Record an observed visibility change. A tray hide after `Ready` returns to
    /// `WindowRevealed` (healthy hidden resident), while `Failed` is never cleared by
    /// a visibility update; recovery requires a live daemon handshake or reveal.
    pub fn mark_window_visible<R: Runtime>(&self, app: &AppHandle<R>, visible: bool) {
        let mut current = self
            .startup_phase
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        self.window_visible.store(visible, Ordering::Release);
        if !visible && *current == StartupPhase::Ready {
            *current = StartupPhase::WindowRevealed;
        }
        drop(current);
        self.emit_startup_snapshot(app);
    }

    /// Mark the main window as missing during wakeup activation, which is an actual
    /// startup failure rather than an intentional tray hide.
    pub fn mark_window_missing<R: Runtime>(&self, app: &AppHandle<R>) {
        self.report_startup_failure(app);
    }

    /// Commit an explicit startup failure. Only a real reveal or a live daemon
    /// handshake can recover from it.
    pub fn report_startup_failure<R: Runtime>(&self, app: &AppHandle<R>) {
        let mut current = self
            .startup_phase
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        self.window_visible.store(false, Ordering::Release);
        *current = StartupPhase::Failed;
        drop(current);
        self.emit_startup_snapshot(app);
    }

    pub fn startup_snapshot(&self) -> StartupPhaseSnapshot {
        StartupPhaseSnapshot {
            phase: self
                .startup_phase
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .as_str()
                .to_string(),
            window_visible: self.window_visible.load(Ordering::Relaxed),
            daemon_ready: self.daemon_ready.load(Ordering::Relaxed),
        }
    }

    fn emit_startup_snapshot<R: Runtime>(&self, app: &AppHandle<R>) {
        let _ = app.emit("desktop://startup-phase", self.startup_snapshot());
    }

    /// Activate this instance's own main window on an explicit second launch.
    /// Returns `true` only when a visible window was confirmed; a resident but
    /// non-ready instance cannot silently claim to be healthy.
    pub fn activate_existing_window<R: Runtime>(&self, app: &AppHandle<R>) -> bool {
        let Some(window) = app.get_window("main") else {
            self.mark_window_missing(app);
            crate::startup_diagnostic("wakeup_activation=no_main_window");
            report_unready_startup(app, "main window is missing on wakeup activation");
            return false;
        };
        crate::tray::show_main_window(app);
        let visible =
            window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(false);
        self.mark_window_visible(app, visible);
        crate::startup_diagnostic(&format!(
            "wakeup_activation={} window_visible={} phase={}",
            if visible { "ok" } else { "unavailable" },
            visible,
            self.startup_snapshot().phase
        ));
        if !visible {
            report_unready_startup(app, "main window is not visible after wakeup activation");
        }
        visible
    }

    pub fn is_shutting_down(&self) -> bool {
        self.shutting_down.load(Ordering::Acquire)
    }

    pub fn mark_shutting_down(&self) {
        self.shutting_down.store(true, Ordering::Release);
    }

    pub fn register_sidecar(
        &self,
        service: &str,
        control_endpoint: &str,
        pid: Option<u32>,
        owned: bool,
    ) {
        if let Some(ref group) = self.sidecar_group {
            group.register_endpoint(service, control_endpoint, pid, owned);
        }
    }

    pub fn shutdown_sidecar_group(&self, reason: ShutdownReason) {
        if let Some(ref group) = self.sidecar_group {
            let _ = group.shutdown_all(reason, Duration::from_millis(600));
        }
    }

    /// Explicitly drops the active `SidecarRuntime`, stopping the `ipckit` control server
    /// and unlocking the OS single-instance lock file immediately before process exit.
    pub fn release_instance_lock(&self) {
        let taken = self
            .runtime
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take();
        drop(taken);
    }
}

pub fn desktop_service_spec() -> Result<ServiceSpec, String> {
    ServiceSpec::parse(
        DESKTOP_SERVICE_NAME,
        env!("CARGO_PKG_VERSION"),
        DESKTOP_PROTOCOL_MAJOR,
    )
    .map_err(|err| format!("invalid desktop ServiceSpec: {err}"))
}

pub fn desktop_election_policy() -> ElectionPolicy {
    ElectionPolicy {
        drain_timeout: Duration::from_millis(2500),
        lock_acquire_timeout: Duration::from_millis(4500),
        force_kill_on_timeout: true,
        dev_takeover: true,
        ..ElectionPolicy::default()
    }
}

pub(crate) fn is_isolated_mode() -> bool {
    std::env::var(DESKTOP_ISOLATED_ENV)
        .ok()
        .is_some_and(|raw| matches!(raw.trim(), "1" | "true" | "TRUE" | "yes" | "YES"))
}

/// Elect single-instance ownership via `sidecarkit` before building the Tauri application.
pub fn bootstrap_single_instance() -> SingleInstanceBootstrap {
    if is_isolated_mode() {
        return SingleInstanceBootstrap::Primary(Arc::new(DesktopLifecycleState::new(None)));
    }

    let Ok(spec) = desktop_service_spec() else {
        return SingleInstanceBootstrap::Primary(Arc::new(DesktopLifecycleState::new(None)));
    };
    let policy = desktop_election_policy();
    let layout = EndpointLayout::resolve(&spec);

    let wakeup_cb: WakeupCallback = Arc::new(|payload| {
        if let Some(app) = WAKEUP_APP_HANDLE.get() {
            if let Some(state) = app.try_state::<Arc<DesktopLifecycleState>>() {
                state.activate_existing_window(app);
            } else {
                crate::tray::show_main_window(app);
            }
            if let Some(route) = payload.filter(|r| !r.trim().is_empty() && r != "show_main") {
                let _ = tauri::Emitter::emit(app, "open-main-route", route);
            }
        }
    });

    match SidecarRuntime::start_with_wakeup(spec, &policy, Some(wakeup_cb)) {
        Ok(BootstrapOutcome::Running(runtime)) => {
            sidecarkit::cleanup_old_binary();
            evict_legacy_pre_sidecarkit_peers();
            SingleInstanceBootstrap::Primary(Arc::new(DesktopLifecycleState::new(Some(runtime))))
        }
        Ok(BootstrapOutcome::Adopted(peer)) | Ok(BootstrapOutcome::YieldToNewer(peer)) => {
            let transport = IpcKitControlTransport::new();
            let result = transport.request_wakeup(
                &layout.control_endpoint,
                Some("show_main".to_string()),
                Duration::from_millis(900),
            );
            crate::startup_diagnostic(&format!(
                "single_instance_delegated version={} protocol={} wakeup_requested={}",
                sanitize_startup_detail(&peer.version.to_string()),
                peer.protocol_major,
                matches!(result, Ok(true))
            ));
            peer_wakeup_outcome(result)
        }
        Err(error) => {
            // Never brick desktop startup if a transient filesystem permission error occurs in temp/runtime dir.
            crate::startup_diagnostic(&format!(
                "single_instance_election_degraded: {}",
                sanitize_startup_detail(&error.to_string())
            ));
            SingleInstanceBootstrap::Primary(Arc::new(DesktopLifecycleState::new(None)))
        }
    }
}

fn peer_wakeup_outcome(result: sidecarkit::Result<bool>) -> SingleInstanceBootstrap {
    match result {
        Ok(true) => SingleInstanceBootstrap::DelegatedToRunningPeer,
        Ok(false) => SingleInstanceBootstrap::PeerWakeupFailed(
            "The running DCC Buddy instance rejected the window activation request.".into(),
        ),
        Err(error) => SingleInstanceBootstrap::PeerWakeupFailed(format!(
            "Could not request window activation from the running DCC Buddy instance: {error}"
        )),
    }
}

/// Report a startup-blocked phase before the Tauri `AppHandle` exists.
pub fn report_unready_startup_on_bootstrap(phase: &str, detail: &str) {
    let sanitized = sanitize_startup_detail(detail);
    crate::startup_diagnostic(&format!(
        "startup_unready phase={phase} window_visible=false daemon_ready=false detail={sanitized}"
    ));
}

/// Emit a bounded, sanitized readiness report when the resident instance cannot confirm
/// a visible window or a live daemon handshake, so failures name the specific phase.
pub fn report_unready_startup<R: Runtime>(app: &AppHandle<R>, detail: &str) {
    let sanitized = sanitize_startup_detail(detail);
    let snapshot = app
        .try_state::<Arc<DesktopLifecycleState>>()
        .map(|st| st.startup_snapshot())
        .unwrap_or(StartupPhaseSnapshot {
            phase: StartupPhase::Failed.as_str().to_string(),
            window_visible: false,
            daemon_ready: false,
        });
    crate::startup_diagnostic(&format!(
        "startup_unready phase={} window_visible={} daemon_ready={} detail={}",
        snapshot.phase, snapshot.window_visible, snapshot.daemon_ready, sanitized
    ));
    let _ = app.emit(
        "desktop://startup-unready",
        serde_json::json!({
            "phase": snapshot.phase,
            "windowVisible": snapshot.window_visible,
            "daemonReady": snapshot.daemon_ready,
            "detail": sanitized,
        }),
    );
}

/// Register the live `AppHandle<Wry>` so `Wakeup` IPC requests focus the main window and
/// `EvictedByNewer` / `DevTakeover` shutdown signals run the 4-step graceful exit pipeline.
pub fn attach_app_handle(app: &AppHandle<Wry>, state: &Arc<DesktopLifecycleState>) {
    let _ = WAKEUP_APP_HANDLE.set(app.clone());

    let maybe_signal = state
        .runtime
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .as_ref()
        .map(|rt| rt.shutdown_signal());

    if let Some(signal) = maybe_signal {
        let app_for_evict = app.clone();
        let state_for_evict = Arc::clone(state);
        let _ = std::thread::Builder::new()
            .name("dcc-desktop-sidecarkit-eviction".to_string())
            .spawn(move || {
                let reason = signal.wait_blocking();
                if state_for_evict.is_shutting_down() {
                    return;
                }
                let code = signal.recommended_exit_code();
                spawn_teardown_deadline_watchdog(code);
                shutdown_all_subsystems(&app_for_evict, reason);
                spawn_exit_watchdog(code);
                app_for_evict.exit(code);
            });
    }
}

pub fn is_exiting<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.try_state::<Arc<DesktopLifecycleState>>()
        .is_some_and(|st| st.is_shutting_down())
}

/// Idempotent 4-step subsystem teardown (Steps 1..=3 + instance lock release).
/// Safe to invoke from `quit_app`, Tray `"quit"`, `app_updater`, `sidecarkit` eviction,
/// and `RunEvent::Exit`.
pub fn shutdown_all_subsystems<R: Runtime>(app: &AppHandle<R>, reason: ShutdownReason) {
    if let Some(lifecycle) = app.try_state::<Arc<DesktopLifecycleState>>() {
        lifecycle.mark_shutting_down();
        if lifecycle.subsystems_cleaned.swap(true, Ordering::AcqRel) {
            lifecycle.release_instance_lock();
            return;
        }
    }

    // Remove our discovery entry before shutting down transport dependencies.
    #[cfg(windows)]
    dcc_mcp_desktop::embedded_assistant::shutdown(app);

    // Step 1: Close embedded native child WebView2 before parent window / profile teardown.
    crate::browser_webview::destroy_embedded_browser(app);

    // Step 2: Gracefully stop embedded in-process CueMesh server & withdraw endpoint discovery.
    if let Some(cuemesh) = app.try_state::<Arc<crate::cuemesh_host::CueMeshHostManager<R>>>() {
        cuemesh.shutdown();
    }

    // Step 3: Stop owned sidecars & child process trees (never touching external/adopted daemons).
    if let Some(buddy) = app.try_state::<Arc<crate::sidecar::BuddySidecarManager<R>>>() {
        buddy.shutdown();
    }
    if let Some(gateway) = app.try_state::<Arc<crate::sidecar::SidecarManager<R>>>() {
        gateway.shutdown();
    }
    if let Some(magpie) = app.try_state::<Arc<crate::magpie::MagpieManager<R>>>() {
        magpie.shutdown();
    }
    if let Some(sessions) = app.try_state::<Arc<crate::agent_workspace::AgentSessionManager>>() {
        sessions.stop_all();
    }
    if let Some(voice) = app.try_state::<Arc<crate::voice::VoiceManager>>() {
        voice.stop_all();
    }
    if let Some(live_calls) = app.try_state::<crate::live_call::LiveCallState>() {
        live_calls.stop_all();
    }

    // Step 4: Sweep ManagedSidecarGroup and release the SidecarRuntime instance lock immediately.
    if let Some(lifecycle) = app.try_state::<Arc<DesktopLifecycleState>>() {
        lifecycle.shutdown_sidecar_group(reason);
        lifecycle.release_instance_lock();
    }
}

/// Install a hard upper bound across the full teardown sequence on explicit exit/eviction
/// so no single stalled subsystem can prevent process exit indefinitely.
fn spawn_teardown_deadline_watchdog(exit_code: i32) {
    #[cfg(not(test))]
    {
        static TEARDOWN_ARMED: AtomicBool = AtomicBool::new(false);
        if TEARDOWN_ARMED.swap(true, Ordering::AcqRel) {
            return;
        }
        let _ = std::thread::Builder::new()
            .name("dcc-desktop-teardown-watchdog".to_string())
            .spawn(move || {
                std::thread::sleep(Duration::from_secs(15));
                std::process::exit(exit_code);
            });
    }
    #[cfg(test)]
    let _ = exit_code;
}

/// Install a single bounded exit-deadline watchdog after subsystems are torn down so a stalled
/// WebView2/tray message pump can never leave `dcc-mcp-desktop.exe` running as a background zombie.
fn spawn_exit_watchdog(exit_code: i32) {
    #[cfg(not(test))]
    {
        static ARMED: AtomicBool = AtomicBool::new(false);
        if ARMED.swap(true, Ordering::AcqRel) {
            return;
        }
        let _ = std::thread::Builder::new()
            .name("dcc-desktop-exit-watchdog".to_string())
            .spawn(move || {
                std::thread::sleep(Duration::from_millis(2500));
                std::process::exit(exit_code);
            });
    }
    #[cfg(test)]
    let _ = exit_code;
}

/// Execute the complete 4-step graceful exit pipeline and terminate the Tauri event loop.
pub fn perform_graceful_app_exit<R: Runtime>(app: &AppHandle<R>, exit_code: i32) {
    spawn_teardown_deadline_watchdog(exit_code);
    shutdown_all_subsystems(app, ShutdownReason::AdminStop);
    spawn_exit_watchdog(exit_code);
    app.exit(exit_code);
}

#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, Clone, Deserialize)]
struct LegacyPeerCandidate {
    pid: u32,
    session_id: Option<u32>,
    path: Option<String>,
    file_version: Option<String>,
}

#[cfg_attr(not(windows), allow(dead_code))]
fn normalize_windows_exe_path(path: &str) -> String {
    let trimmed = path.trim();
    let without_verbatim = trimmed.strip_prefix(r"\\?\").unwrap_or(trimmed);
    without_verbatim.replace('/', "\\").to_ascii_lowercase()
}

#[cfg_attr(not(windows), allow(dead_code))]
fn parse_semver_triplet(raw: &str) -> Option<(u64, u64, u64)> {
    let mut parts = raw.trim().split('.');
    let major = parts.next()?.trim().parse::<u64>().ok()?;
    let minor = parts.next()?.trim().parse::<u64>().ok()?;
    let patch_raw = parts.next()?.trim();
    let patch_digits: String = patch_raw
        .chars()
        .take_while(|c| c.is_ascii_digit())
        .collect();
    if patch_digits.is_empty() {
        return None;
    }
    let patch = patch_digits.parse::<u64>().ok()?;
    Some((major, minor, patch))
}

#[cfg_attr(not(windows), allow(dead_code))]
fn is_legacy_pre_sidecarkit_peer(
    candidate: &LegacyPeerCandidate,
    self_pid: u32,
    self_session_id: u32,
    current_exe_path: &str,
) -> bool {
    if candidate.pid == 0 || candidate.pid == self_pid {
        return false;
    }
    if candidate.session_id != Some(self_session_id) {
        return false;
    }
    let Some(path) = candidate.path.as_deref().filter(|p| !p.trim().is_empty()) else {
        return false;
    };
    if normalize_windows_exe_path(path) != normalize_windows_exe_path(current_exe_path) {
        return false;
    }
    let Some(version) = candidate.file_version.as_deref() else {
        return false;
    };
    let Some(triplet) = parse_semver_triplet(version) else {
        return false;
    };
    triplet < (0, 1, 3)
}

#[cfg_attr(not(windows), allow(dead_code))]
fn select_legacy_pre_sidecarkit_peers(
    candidates: &[LegacyPeerCandidate],
    self_pid: u32,
    self_session_id: u32,
    current_exe_path: &str,
) -> Vec<u32> {
    candidates
        .iter()
        .filter(|candidate| {
            is_legacy_pre_sidecarkit_peer(candidate, self_pid, self_session_id, current_exe_path)
        })
        .map(|candidate| candidate.pid)
        .collect()
}

/// On Windows, pre-`0.1.3` clients lacked `sidecarkit` and hid invisibly on window close without
/// holding `dcc-mcp-desktop-v1.lock`. When the real `dcc-mcp-desktop.exe` binary wins the global
/// `sidecarkit` session lock (`SIDECARKIT_RUNTIME_DIR` unset), only evict another process when we
/// can confirm it belongs to the same user session, runs from the exact same executable path, and
/// reports a pre-`sidecarkit` version (`< 0.1.3`). Isolated portable previews and unreadable peers
/// are never terminated.
fn evict_legacy_pre_sidecarkit_peers() {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;

        if std::env::var_os("SIDECARKIT_RUNTIME_DIR").is_some() || is_isolated_mode() {
            return;
        }
        let Ok(current_exe) = std::env::current_exe() else {
            return;
        };
        let is_production_desktop_exe = current_exe
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|name| name.eq_ignore_ascii_case("dcc-mcp-desktop.exe"));
        if !is_production_desktop_exe {
            // Never run during `cargo test` (`dcc_mcp_desktop-<hash>.exe`).
            return;
        }

        let self_pid = std::process::id();
        let current_exe_str = current_exe.to_string_lossy().into_owned();
        let script = format!(
            "$self = Get-Process -Id {self_pid} -ErrorAction SilentlyContinue; \
if ($null -eq $self) {{ exit 0 }}; \
$items = @(Get-Process -Name 'dcc-mcp-desktop' -ErrorAction SilentlyContinue | \
Where-Object {{ $_.Id -ne $self.Id }} | \
ForEach-Object {{ \
$path = $null; $ver = $null; \
try {{ $path = $_.Path }} catch {{}}; \
try {{ $vi = $_.MainModule.FileVersionInfo; if ($null -ne $vi) {{ $ver = if ($vi.FileVersion) {{ $vi.FileVersion }} else {{ $vi.ProductVersion }} }} }} catch {{}}; \
[pscustomobject]@{{ pid = [uint32]$_.Id; session_id = [uint32]$_.SessionId; path = $path; file_version = $ver }} \
}}); \
[pscustomobject]@{{ self_session_id = [uint32]$self.SessionId; candidates = $items }} | ConvertTo-Json -Depth 3 -Compress"
        );
        let Ok(output) = std::process::Command::new("powershell.exe")
            .args([
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                &script,
            ])
            .creation_flags(sidecarkit::WINDOWS_CREATE_NO_WINDOW)
            .output()
        else {
            return;
        };
        if !output.status.success() {
            return;
        }

        #[derive(Deserialize)]
        struct ProbeResult {
            self_session_id: u32,
            candidates: Vec<LegacyPeerCandidate>,
        }

        let stdout = String::from_utf8_lossy(&output.stdout);
        let trimmed = stdout.trim();
        if trimmed.is_empty() {
            return;
        }
        let Ok(probe) = serde_json::from_str::<ProbeResult>(trimmed) else {
            return;
        };

        let mut evicted_any = false;
        for legacy_pid in select_legacy_pre_sidecarkit_peers(
            &probe.candidates,
            self_pid,
            probe.self_session_id,
            &current_exe_str,
        ) {
            if sidecarkit::terminate_process_tree(legacy_pid).unwrap_or(false) {
                evicted_any = true;
            }
        }
        if evicted_any {
            std::thread::sleep(Duration::from_millis(350));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::Listener;

    #[test]
    fn peer_wakeup_acknowledgment_is_required_for_successful_delegation() {
        assert!(matches!(
            peer_wakeup_outcome(Ok(true)),
            SingleInstanceBootstrap::DelegatedToRunningPeer
        ));
        assert!(matches!(
            peer_wakeup_outcome(Ok(false)),
            SingleInstanceBootstrap::PeerWakeupFailed(message) if message.contains("rejected")
        ));
        assert!(matches!(
            peer_wakeup_outcome(Err(sidecarkit::SidecarError::Transport("timeout".into()))),
            SingleInstanceBootstrap::PeerWakeupFailed(message) if message.contains("timeout")
        ));
    }

    #[test]
    fn desktop_service_spec_parses_package_version() {
        let spec = desktop_service_spec().expect("valid desktop ServiceSpec");
        assert_eq!(spec.name, DESKTOP_SERVICE_NAME);
        assert_eq!(spec.protocol_major, DESKTOP_PROTOCOL_MAJOR);
    }

    #[test]
    fn election_policy_enables_dev_takeover_and_bounded_drain() {
        let policy = desktop_election_policy();
        assert!(policy.dev_takeover);
        assert!(policy.force_kill_on_timeout);
        assert!(policy.drain_timeout <= Duration::from_secs(3));
    }

    #[test]
    fn shutdown_all_subsystems_is_idempotent_on_mock_runtime() {
        let app = tauri::test::mock_app();
        let state = Arc::new(DesktopLifecycleState::new(None));
        state.register_sidecar("external-gateway", "", Some(99999), false);
        app.manage(Arc::clone(&state));

        assert!(!is_exiting(app.handle()));
        shutdown_all_subsystems(app.handle(), ShutdownReason::AdminStop);
        assert!(is_exiting(app.handle()));

        // Second invocation must short-circuit cleanly without panicking.
        shutdown_all_subsystems(app.handle(), ShutdownReason::AdminStop);
        assert!(state.is_shutting_down());
    }

    #[test]
    fn startup_phase_snapshot_reports_readiness_separately_from_process_liveness() {
        let app = tauri::test::mock_app();
        let state = Arc::new(DesktopLifecycleState::new(None));
        app.manage(Arc::clone(&state));

        let initial = state.startup_snapshot();
        assert_eq!(initial.phase, StartupPhase::Electing.as_str());
        assert!(!initial.window_visible);
        assert!(!initial.daemon_ready);

        state.set_startup_phase(app.handle(), StartupPhase::WindowConfigured);
        state.mark_daemon_ready(app.handle(), true, false);
        let snapshot = state.startup_snapshot();
        assert_eq!(snapshot.phase, StartupPhase::WindowConfigured.as_str());
        assert!(snapshot.daemon_ready);
        assert!(!snapshot.window_visible);

        state.set_startup_phase(app.handle(), StartupPhase::WindowRevealed);
        assert_eq!(
            state.startup_snapshot().phase,
            StartupPhase::WindowRevealed.as_str()
        );
    }

    #[test]
    fn wakeup_activation_rejects_a_resident_instance_without_a_main_window() {
        let app = tauri::test::mock_app();
        let state = Arc::new(DesktopLifecycleState::new(None));
        app.manage(Arc::clone(&state));
        state.set_startup_phase(app.handle(), StartupPhase::WindowConfigured);
        state.mark_window_visible(app.handle(), true);
        state.set_startup_phase(app.handle(), StartupPhase::WindowRevealed);

        state.mark_daemon_ready(app.handle(), true, false);
        state.complete_startup_ready(app.handle(), false);
        assert_eq!(state.startup_snapshot().phase, StartupPhase::Ready.as_str());

        let unready_events = Arc::new(Mutex::new(Vec::<serde_json::Value>::new()));
        let captured = Arc::clone(&unready_events);
        app.listen("desktop://startup-unready", move |event| {
            if let Ok(payload) = serde_json::from_str::<serde_json::Value>(event.payload()) {
                captured.lock().unwrap().push(payload);
            }
        });

        assert!(!state.activate_existing_window(app.handle()));
        assert!(!state.startup_snapshot().window_visible);
        assert_eq!(
            state.startup_snapshot().phase,
            StartupPhase::Failed.as_str()
        );
        let events = unready_events.lock().unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["phase"], "failed");
        assert_eq!(events[0]["windowVisible"], false);
        assert!(events[0]["detail"]
            .as_str()
            .is_some_and(|detail| detail.contains("missing")));
    }

    #[test]
    fn sanitize_startup_detail_bounds_and_strips_control_characters() {
        let raw = format!("value=demo\r\n\u{0007}{}", "x".repeat(400));
        let sanitized = sanitize_startup_detail(&raw);
        assert_eq!(sanitized.chars().count(), 240);
        assert!(!sanitized.chars().any(char::is_control));
        assert!(sanitized.contains("value=demo"));
    }

    #[test]
    fn verified_reveal_recovers_watchdog_and_failed_phases() {
        let app = tauri::test::mock_app();
        let state = Arc::new(DesktopLifecycleState::new(None));
        app.manage(Arc::clone(&state));

        for (daemon_ready, buddy_disabled) in [(true, false), (false, true)] {
            state.set_startup_phase(app.handle(), StartupPhase::WindowConfigured);
            state.mark_window_visible(app.handle(), true);
            state.mark_daemon_ready(app.handle(), daemon_ready, buddy_disabled);
            state.set_startup_phase(app.handle(), StartupPhase::WindowWatchdog);
            assert_eq!(
                state.startup_snapshot().phase,
                StartupPhase::WindowWatchdog.as_str()
            );

            // Routine phase updates must not clear the watchdog state.
            state.set_startup_phase(app.handle(), StartupPhase::WindowConfigured);
            assert_eq!(
                state.startup_snapshot().phase,
                StartupPhase::WindowWatchdog.as_str()
            );

            // A verified reveal recovers into Ready with either a live handshake or
            // an explicitly disabled Buddy.
            state.reveal_startup_phase(app.handle());
            state.complete_startup_ready(app.handle(), buddy_disabled);
            let snapshot = state.startup_snapshot();
            assert_eq!(snapshot.phase, StartupPhase::Ready.as_str());
            assert!(snapshot.window_visible);
            assert_eq!(snapshot.daemon_ready, daemon_ready);

            state.report_startup_failure(app.handle());
            state.mark_window_visible(app.handle(), true);
            state.reveal_startup_phase(app.handle());
            state.complete_startup_ready(app.handle(), buddy_disabled);
            assert_eq!(state.startup_snapshot().phase, StartupPhase::Ready.as_str());
        }
    }

    #[test]
    fn hidden_startup_reveal_never_commits_ready() {
        let app = tauri::test::mock_app();
        let state = Arc::new(DesktopLifecycleState::new(None));
        app.manage(Arc::clone(&state));

        state.set_startup_phase(app.handle(), StartupPhase::WindowConfigured);
        state.mark_daemon_ready(app.handle(), true, false);
        state.reveal_startup_phase(app.handle());
        state.complete_startup_ready(app.handle(), false);
        let snapshot = state.startup_snapshot();
        assert_eq!(snapshot.phase, StartupPhase::WindowRevealed.as_str());
        assert!(!snapshot.window_visible);
        assert!(snapshot.daemon_ready);

        // The same guard holds when Buddy is disabled.
        state.complete_startup_ready(app.handle(), true);
        assert_eq!(
            state.startup_snapshot().phase,
            StartupPhase::WindowRevealed.as_str()
        );

        state.mark_window_visible(app.handle(), true);
        state.complete_startup_ready(app.handle(), false);
        assert_eq!(state.startup_snapshot().phase, StartupPhase::Ready.as_str());
    }

    #[test]
    fn supervisor_loss_returns_ready_to_revealed_unless_buddy_disabled() {
        let app = tauri::test::mock_app();
        let state = Arc::new(DesktopLifecycleState::new(None));
        app.manage(Arc::clone(&state));

        state.set_startup_phase(app.handle(), StartupPhase::WindowConfigured);
        state.mark_window_visible(app.handle(), true);
        state.mark_daemon_ready(app.handle(), true, false);
        state.reveal_startup_phase(app.handle());
        state.complete_startup_ready(app.handle(), false);
        assert_eq!(state.startup_snapshot().phase, StartupPhase::Ready.as_str());

        // Supervised daemon dies: phase must not report Ready with daemon_ready=false.
        state.mark_daemon_ready(app.handle(), false, false);
        let lost = state.startup_snapshot();
        assert_eq!(lost.phase, StartupPhase::WindowRevealed.as_str());
        assert!(!lost.daemon_ready);

        // A subsequent handshake can advance back to Ready.
        state.mark_daemon_ready(app.handle(), true, false);
        state.complete_startup_ready(app.handle(), false);
        assert_eq!(state.startup_snapshot().phase, StartupPhase::Ready.as_str());

        // Disabled Buddy status emissions must not shake a healthy Ready phase.
        state.mark_daemon_ready(app.handle(), false, true);
        let disabled = state.startup_snapshot();
        assert_eq!(disabled.phase, StartupPhase::Ready.as_str());
        assert!(!disabled.daemon_ready);
    }

    #[test]
    fn legacy_peer_eviction_skips_portable_previews_and_unknown_owners() {
        let installed = r"C:\Program Files\DCC Buddy\dcc-mcp-desktop.exe";
        let candidates = vec![
            // Self PID must never be selected.
            LegacyPeerCandidate {
                pid: 100,
                session_id: Some(1),
                path: Some(installed.into()),
                file_version: Some("0.1.2".into()),
            },
            // Portable preview from another folder (preview started before installed client).
            LegacyPeerCandidate {
                pid: 201,
                session_id: Some(1),
                path: Some(r"D:\Downloads\preview\dcc-mcp-desktop.exe".into()),
                file_version: Some("0.1.18".into()),
            },
            // Portable preview even if it carried an older version number.
            LegacyPeerCandidate {
                pid: 202,
                session_id: Some(1),
                path: Some(r"D:\Downloads\old-preview\dcc-mcp-desktop.exe".into()),
                file_version: Some("0.1.2".into()),
            },
            // Isolated preview launched from the exact same modern binary.
            LegacyPeerCandidate {
                pid: 203,
                session_id: Some(1),
                path: Some(installed.into()),
                file_version: Some("0.1.18.0".into()),
            },
            // Different user session.
            LegacyPeerCandidate {
                pid: 204,
                session_id: Some(2),
                path: Some(installed.into()),
                file_version: Some("0.1.2".into()),
            },
            // Unreadable path or version (fail closed).
            LegacyPeerCandidate {
                pid: 205,
                session_id: Some(1),
                path: None,
                file_version: Some("0.1.2".into()),
            },
            LegacyPeerCandidate {
                pid: 206,
                session_id: Some(1),
                path: Some(installed.into()),
                file_version: None,
            },
            LegacyPeerCandidate {
                pid: 207,
                session_id: Some(1),
                path: Some(installed.into()),
                file_version: Some("unknown".into()),
            },
            // Same installation, same session, pre-sidecarkit version (legacy zombie).
            LegacyPeerCandidate {
                pid: 301,
                session_id: Some(1),
                path: Some(r"\\?\c:/program files/dcc buddy/dcc-mcp-desktop.exe".into()),
                file_version: Some("0.1.2.0".into()),
            },
            LegacyPeerCandidate {
                pid: 302,
                session_id: Some(1),
                path: Some(installed.into()),
                file_version: Some("0.1.0-beta.1".into()),
            },
            // Exact boundary: 0.1.3 introduced sidecarkit and must not be force-evicted.
            LegacyPeerCandidate {
                pid: 303,
                session_id: Some(1),
                path: Some(installed.into()),
                file_version: Some("0.1.3".into()),
            },
        ];

        assert_eq!(
            select_legacy_pre_sidecarkit_peers(&candidates, 100, 1, installed),
            vec![301, 302]
        );
    }

    #[test]
    fn parse_semver_triplet_handles_windows_file_version_strings() {
        assert_eq!(parse_semver_triplet("0.1.2"), Some((0, 1, 2)));
        assert_eq!(parse_semver_triplet("0.1.2.0"), Some((0, 1, 2)));
        assert_eq!(parse_semver_triplet("0.1.18-nightly.1"), Some((0, 1, 18)));
        assert_eq!(parse_semver_triplet("0.1"), None);
        assert_eq!(parse_semver_triplet("not-a-version"), None);
    }
}
