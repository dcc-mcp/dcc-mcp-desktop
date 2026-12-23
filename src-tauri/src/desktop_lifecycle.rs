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

use sidecarkit::{
    BootstrapOutcome, ControlTransport, ElectionPolicy, EndpointLayout, IpcKitControlTransport,
    ManagedSidecarGroup, ServiceSpec, ShutdownReason, SidecarRuntime, WakeupCallback,
};
use tauri::{AppHandle, Manager, Runtime, Wry};

pub const DESKTOP_SERVICE_NAME: &str = "dcc-mcp-desktop";
pub const DESKTOP_PROTOCOL_MAJOR: u32 = 1;
pub const DESKTOP_ISOLATED_ENV: &str = "DCC_MCP_DESKTOP_ISOLATED";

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
}

impl DesktopLifecycleState {
    pub fn new(runtime: Option<Box<SidecarRuntime>>) -> Self {
        Self {
            runtime: Mutex::new(runtime),
            sidecar_group: ManagedSidecarGroup::new().ok(),
            shutting_down: AtomicBool::new(false),
            subsystems_cleaned: AtomicBool::new(false),
        }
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
            crate::tray::show_main_window(app);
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
        Ok(BootstrapOutcome::Adopted(_)) | Ok(BootstrapOutcome::YieldToNewer(_)) => {
            let transport = IpcKitControlTransport::new();
            peer_wakeup_outcome(transport.request_wakeup(
                &layout.control_endpoint,
                Some("show_main".to_string()),
                Duration::from_millis(900),
            ))
        }
        Err(_) => {
            // Never brick desktop startup if a transient filesystem permission error occurs in temp/runtime dir.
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

/// On Windows, pre-`0.1.3` clients lacked `sidecarkit` and hid invisibly on window close without
/// holding `dcc-mcp-desktop-v1.lock`. When the real `dcc-mcp-desktop.exe` binary wins the global
/// `sidecarkit` session lock (`SIDECARKIT_RUNTIME_DIR` unset), any other `dcc-mcp-desktop.exe`
/// PID in the current user session is guaranteed to be a legacy pre-`sidecarkit` zombie.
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
        let script = format!(
            "Get-Process -Name 'dcc-mcp-desktop' -ErrorAction SilentlyContinue | Where-Object {{ $_.Id -ne {self_pid} }} | Select-Object -ExpandProperty Id"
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
        let mut evicted_any = false;
        for line in String::from_utf8_lossy(&output.stdout).lines() {
            if let Ok(legacy_pid) = line.trim().parse::<u32>() {
                if legacy_pid != 0
                    && legacy_pid != self_pid
                    && sidecarkit::terminate_process_tree(legacy_pid).unwrap_or(false)
                {
                    evicted_any = true;
                }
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
}
