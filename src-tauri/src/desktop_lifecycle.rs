//! Unified desktop single-instance takeover and multi-subsystem graceful shutdown
//! powered by `sidecarkit` `0.3.0`.
//!
//! Coordinates:
//! 1. Version- and `exe_hash`-aware single-instance election (`SidecarRuntime::start_with_wakeup`)
//!    so newer desktop installers or rebuilt dev packages automatically evict older running
//!    clients while same-version launches wake up the existing main window via `ipckit`.
//! 2. Safe eviction of legacy pre-`sidecarkit` (`<= 0.1.2`) invisible `dcc-mcp-desktop` processes
//!    on Windows upgrade when holding the global session lock.
//! 3. Explicit exits hide all owned windows and retire child WebViews on the event thread.
//!    A single worker stops owned services, releases the election lease and exits Tauri.
//!    The updater can synchronously join the very same teardown.

use crate::deep_link::Launch;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::{Arc, Mutex, Once, OnceLock};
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
static SHOW_PENDING: AtomicBool = AtomicBool::new(false);

struct ExitGate {
    intent: AtomicU8,
    frontend: Once,
    services: Once,
}

impl Default for ExitGate {
    fn default() -> Self {
        Self {
            intent: AtomicU8::new(Self::RUNNING),
            frontend: Once::new(),
            services: Once::new(),
        }
    }
}

impl ExitGate {
    const RUNNING: u8 = 0;
    const STOPPING: u8 = 1;
    const QUITTING: u8 = 2;

    fn claim_quit(&self) -> bool {
        self.intent.swap(Self::QUITTING, Ordering::AcqRel) != Self::QUITTING
    }

    fn mark_stopping(&self) {
        let _ = self.intent.compare_exchange(
            Self::RUNNING,
            Self::STOPPING,
            Ordering::AcqRel,
            Ordering::Acquire,
        );
    }

    fn is_exiting(&self) -> bool {
        self.intent.load(Ordering::Acquire) != Self::RUNNING
    }

    fn is_draining(&self) -> bool {
        self.is_exiting() && !self.services.is_completed()
    }

    fn prepare(&self, close: impl FnOnce()) {
        self.frontend.call_once(close);
    }

    fn drain(&self, stop: impl FnOnce(), release: impl FnOnce()) {
        self.mark_stopping();
        // Another updater hook must observe completion before replacing files.
        // In particular, a losing caller must never take the election lease.
        self.services.call_once(|| {
            stop();
            release();
        });
    }
}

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
    exit: ExitGate,
    event_thread: OnceLock<std::thread::ThreadId>,
    startup_phase: Mutex<StartupPhase>,
    window_visible: AtomicBool,
    daemon_ready: AtomicBool,
}

impl DesktopLifecycleState {
    pub fn new(runtime: Option<Box<SidecarRuntime>>) -> Self {
        Self {
            runtime: Mutex::new(runtime),
            sidecar_group: ManagedSidecarGroup::new().ok(),
            exit: ExitGate::default(),
            event_thread: OnceLock::new(),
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
        if self.is_shutting_down() {
            return;
        }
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
            if self.is_shutting_down()
                || *current != StartupPhase::WindowRevealed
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
        let visible = visible && !self.is_shutting_down();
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
        if self.is_shutting_down() {
            return false;
        }
        let Some(window) = app.get_window("main") else {
            self.mark_window_missing(app);
            crate::startup_diagnostic("wakeup_activation=no_main_window");
            report_unready_startup(app, "main window is missing on wakeup activation");
            return false;
        };
        crate::tray::show_main_window(app);
        if self.is_shutting_down() {
            return false;
        }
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
        self.exit.is_exiting()
    }

    fn on_event_thread(&self) -> bool {
        self.event_thread
            .get()
            .is_none_or(|id| *id == std::thread::current().id())
    }

    pub fn mark_shutting_down(&self) {
        self.exit.mark_stopping();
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
    fn release_instance_lock(&self) {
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

// Sidecarkit's wakeup callback has no return value. A transport ACK during a
// drain therefore cannot prove that the old process actually showed a window.
// Keep the Windows handoff signal until the OS releases the entire process,
// including the profile lease that outlives Tauri's final event.
#[cfg(windows)]
mod relaunch {
    use super::*;
    use sha2::{Digest, Sha256};
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use windows_sys::Win32::Foundation::WAIT_OBJECT_0;
    use windows_sys::Win32::System::Threading::{
        CreateEventW, OpenEventW, SetEvent, WaitForSingleObject,
    };

    static OWNER: OnceLock<OwnedHandle> = OnceLock::new();

    fn name(layout: &EndpointLayout) -> Vec<u16> {
        let key = Sha256::digest(layout.control_endpoint.as_bytes());
        format!("Local\\DccBuddy.Exit.{key:x}")
            .encode_utf16()
            .chain([0])
            .collect()
    }

    pub(super) fn install(layout: &EndpointLayout) {
        let name = name(layout);
        // SAFETY: The name is NUL-terminated. The event is manual reset and
        // initially unsignaled. It has the default process security descriptor.
        let handle = unsafe { CreateEventW(std::ptr::null(), 1, 0, name.as_ptr()) };
        if !handle.is_null() {
            // SAFETY: CreateEventW returned a new handle owned by this process.
            let _ = OWNER.set(unsafe { OwnedHandle::from_raw_handle(handle) });
        }
    }

    pub(super) fn announce() {
        if let Some(handle) = OWNER.get() {
            // SAFETY: OWNER keeps this event valid for the process lifetime.
            unsafe { SetEvent(handle.as_raw_handle()) };
        }
    }

    pub(super) fn observe(layout: &EndpointLayout) -> Option<OwnedHandle> {
        const SYNCHRONIZE: u32 = 0x0010_0000;
        let name = name(layout);
        // SAFETY: name lives through the call. Only wait access is requested.
        let handle = unsafe { OpenEventW(SYNCHRONIZE, 0, name.as_ptr()) };
        if handle.is_null() {
            return None;
        }
        // SAFETY: This new handle is owned and closed exactly once by the caller.
        Some(unsafe { OwnedHandle::from_raw_handle(handle) })
    }

    pub(super) fn draining(handle: &OwnedHandle) -> bool {
        // SAFETY: Non-blocking query of a borrowed event handle.
        unsafe { WaitForSingleObject(handle.as_raw_handle(), 0) == WAIT_OBJECT_0 }
    }

    pub(super) fn active(layout: &EndpointLayout) -> bool {
        observe(layout).as_ref().is_some_and(draining)
    }
}

fn after_previous_exit(
    deadline: std::time::Instant,
    mut elect: impl FnMut() -> Option<SingleInstanceBootstrap>,
) -> SingleInstanceBootstrap {
    loop {
        if let Some(result) = elect() {
            return result;
        }
        if std::time::Instant::now() >= deadline {
            return SingleInstanceBootstrap::PeerWakeupFailed(
                "DCC Buddy is still closing. Try opening it again shortly.".into(),
            );
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// Try the existing owner before constructing WebView resources, hashing the
/// executable for election or running a portable launcher. A miss still elects.
pub(crate) fn wake_running_desktop(launch: Launch) -> bool {
    if is_isolated_mode() || launch == Launch::Ordinary {
        return false;
    }
    let Ok(spec) = desktop_service_spec() else {
        return false;
    };
    let layout = EndpointLayout::resolve(&spec);
    activate_peer(&layout, launch)
}

fn activate_peer(layout: &EndpointLayout, launch: Launch) -> bool {
    #[cfg(windows)]
    let peer_exit = relaunch::observe(layout);
    #[cfg(windows)]
    if peer_exit.as_ref().is_some_and(relaunch::draining) {
        return false;
    }
    let accepted = IpcKitControlTransport::new().request_wakeup(
        &layout.control_endpoint,
        Some(launch.wakeup().into()),
        Duration::from_millis(350),
    );
    #[cfg(windows)]
    if peer_exit.as_ref().is_some_and(relaunch::draining) || relaunch::active(layout) {
        return false;
    }
    matches!(accepted, Ok(true))
}

fn deliver_show_request() {
    // An activation may arrive after election but before Tauri setup. The
    // store-before-check and the swap by both paths prevent a lost wakeup.
    let Some(app) = WAKEUP_APP_HANDLE.get().filter(|app| !is_exiting(app)) else {
        return;
    };
    if !SHOW_PENDING.swap(false, Ordering::AcqRel) {
        return;
    }
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let state = handle.state::<Arc<DesktopLifecycleState>>();
        state.activate_existing_window(&handle);
    });
}

/// Elect single-instance ownership via `sidecarkit` before building the Tauri application.
pub(crate) fn bootstrap_single_instance(launch: Launch) -> SingleInstanceBootstrap {
    if is_isolated_mode() {
        return SingleInstanceBootstrap::Primary(Arc::new(DesktopLifecycleState::new(None)));
    }

    after_previous_exit(std::time::Instant::now() + Duration::from_secs(18), || {
        try_election(launch)
    })
}

fn try_election(launch: Launch) -> Option<SingleInstanceBootstrap> {
    let Ok(spec) = desktop_service_spec() else {
        return Some(SingleInstanceBootstrap::Primary(Arc::new(
            DesktopLifecycleState::new(None),
        )));
    };
    let mut policy = desktop_election_policy();
    if launch != Launch::Ordinary {
        policy.dev_takeover = false;
        policy.force_kill_on_timeout = false;
    }
    let layout = EndpointLayout::resolve(&spec);
    #[cfg(windows)]
    if relaunch::active(&layout) {
        return None;
    }

    let wakeup_cb: WakeupCallback = Arc::new(|payload| {
        // No arbitrary navigation over the control pipe. A panel uses its
        // own authenticated bootstrap and cannot replace a user's draft.
        if matches!(payload.as_deref(), Some("show_main") | None) {
            SHOW_PENDING.store(true, Ordering::Release);
            deliver_show_request();
        }
    });

    Some(
        match SidecarRuntime::start_with_wakeup(spec, &policy, Some(wakeup_cb)) {
            Ok(BootstrapOutcome::Running(runtime)) => {
                // An upgrade can have requested the old owner's eviction during
                // election. Never inherit its signaled event or open its profile.
                #[cfg(windows)]
                if relaunch::active(&layout) {
                    return None;
                }
                #[cfg(windows)]
                relaunch::install(&layout);
                sidecarkit::cleanup_old_binary();
                if launch == Launch::Ordinary {
                    evict_legacy_pre_sidecarkit_peers();
                }
                SingleInstanceBootstrap::Primary(Arc::new(DesktopLifecycleState::new(Some(
                    runtime,
                ))))
            }
            Ok(BootstrapOutcome::Adopted(peer)) | Ok(BootstrapOutcome::YieldToNewer(peer)) => {
                // Keep the observed handle only for the duration of the ACK. Drop it
                // before polling again so it cannot extend the old signal's lifetime.
                #[cfg(windows)]
                let peer_exit = relaunch::observe(&layout);
                let transport = IpcKitControlTransport::new();
                let result = transport.request_wakeup(
                    &layout.control_endpoint,
                    Some(launch.wakeup().into()),
                    Duration::from_millis(900),
                );
                #[cfg(windows)]
                if peer_exit.as_ref().is_some_and(relaunch::draining) || relaunch::active(&layout) {
                    return None;
                }
                crate::startup_diagnostic(&format!(
                    "single_instance_delegated version={} protocol={} wakeup_requested={}",
                    sanitize_startup_detail(&peer.version.to_string()),
                    peer.protocol_major,
                    matches!(result, Ok(true))
                ));
                peer_wakeup_outcome(result)
            }
            Err(error) => {
                #[cfg(windows)]
                if relaunch::active(&layout) {
                    return None;
                }
                if launch != Launch::Ordinary {
                    return Some(SingleInstanceBootstrap::PeerWakeupFailed(
                        "DCC Buddy could not confirm ownership of the running Desktop.".into(),
                    ));
                }
                // Never brick desktop startup if a transient filesystem permission error occurs in temp/runtime dir.
                crate::startup_diagnostic(&format!(
                    "single_instance_election_degraded: {}",
                    sanitize_startup_detail(&error.to_string())
                ));
                SingleInstanceBootstrap::Primary(Arc::new(DesktopLifecycleState::new(None)))
            }
        },
    )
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
    let _ = state.event_thread.set(std::thread::current().id());
    let _ = WAKEUP_APP_HANDLE.set(app.clone());
    deliver_show_request();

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
                request_exit(&app_for_evict, code, reason);
            });
    }
}

pub fn is_exiting<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.try_state::<Arc<DesktopLifecycleState>>()
        .is_some_and(|st| st.is_shutting_down())
}

pub fn is_draining<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.try_state::<Arc<DesktopLifecycleState>>()
        .is_some_and(|state| state.exit.is_draining())
}

fn hide_owned_windows<R: Runtime>(
    app: &AppHandle<R>,
    mut hide: impl FnMut(&tauri::Window<R>) -> bool,
) {
    // The main window may have a child WebView and no WebviewWindow wrapper.
    // Hide the main surface first, including any native child, then all auxiliaries.
    let mut windows = app.windows();
    let main = windows.remove("main");
    let mut failed = false;
    for window in main.into_iter().chain(windows.into_values()) {
        if !hide(&window) {
            failed = true;
        }
    }
    if failed {
        crate::startup_diagnostic("desktop exit could not hide every owned window");
    }
    if let Some(state) = app.try_state::<Arc<DesktopLifecycleState>>() {
        state.mark_window_visible(app, false);
    }
}

fn close_frontend<R: Runtime>(app: &AppHandle<R>) {
    if let Some(gate) = app.try_state::<crate::DeferredWebviews>() {
        gate.0.close();
    }
    crate::browser_webview::destroy_embedded_browser(app);
}

fn prepare_frontend<R: Runtime>(app: &AppHandle<R>, state: &DesktopLifecycleState) {
    if state.exit.frontend.is_completed() {
        return;
    }
    if state.on_event_thread() {
        state.exit.prepare(|| close_frontend(app));
        return;
    }
    // The installer can enter from a blocking worker. Dispatch COM cleanup before
    // taking the service guard, so a simultaneous RunEvent::Exit can finish it too.
    let handle = app.clone();
    if app
        .run_on_main_thread(move || {
            let state = handle.state::<Arc<DesktopLifecycleState>>();
            state.exit.prepare(|| close_frontend(&handle));
        })
        .is_ok()
    {
        state.exit.frontend.wait();
    } else {
        crate::startup_diagnostic("desktop teardown event loop unavailable");
    }
}

/// Synchronous barrier for the updater and final event-loop cleanup. Explicit
/// quit calls this on a blocking worker after hiding and closing the child view.
pub fn shutdown_all_subsystems<R: Runtime>(app: &AppHandle<R>, reason: ShutdownReason) {
    let Some(state) = app.try_state::<Arc<DesktopLifecycleState>>() else {
        close_frontend(app);
        stop_owned_services(app);
        return;
    };
    state.mark_shutting_down();
    prepare_frontend(app, &state);
    state.exit.drain(
        || {
            stop_owned_services(app);
            state.shutdown_sidecar_group(reason);
        },
        || state.release_instance_lock(),
    );
}

fn stop_owned_services<R: Runtime>(app: &AppHandle<R>) {
    #[cfg(windows)]
    dcc_mcp_desktop::embedded_assistant::shutdown(app);
    if let Some(runtime) = app.try_state::<Arc<crate::script_automation::ScriptAutomationRuntime>>()
    {
        runtime.shutdown();
    }

    // Withdraw the host and finish its bounded drain before retiring its dependencies.
    if let Some(cuemesh) = app.try_state::<Arc<crate::cuemesh_host::CueMeshHostManager<R>>>() {
        cuemesh.shutdown();
    }

    // Each manager retains its existing owned-versus-adopted process checks.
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

fn hide_then_drain(
    hide: impl FnOnce(),
    close: impl FnOnce(),
    drain: impl FnOnce() + Send + 'static,
) {
    hide();
    close();
    let _worker = tauri::async_runtime::spawn_blocking(drain);
}

fn drain_and_exit<R: Runtime>(app: AppHandle<R>, reason: ShutdownReason, code: i32) {
    shutdown_all_subsystems(&app, reason);
    spawn_exit_watchdog(code);
    app.exit(code);
}

fn request_exit<R: Runtime>(app: &AppHandle<R>, exit_code: i32, reason: ShutdownReason) {
    let state = app.state::<Arc<DesktopLifecycleState>>();
    if !state.exit.claim_quit() {
        return;
    }
    #[cfg(windows)]
    relaunch::announce();
    spawn_teardown_deadline_watchdog(exit_code);
    let handle = app.clone();
    let begin = move || {
        let worker = handle.clone();
        hide_then_drain(
            || hide_owned_windows(&handle, |window| window.hide().is_ok()),
            || prepare_frontend(&handle, &handle.state::<Arc<DesktopLifecycleState>>()),
            move || drain_and_exit(worker, reason, exit_code),
        );
    };
    if state.on_event_thread() {
        begin();
    } else if app.run_on_main_thread(begin).is_err() {
        // The event loop can disappear during eviction. Still drain owned work
        // instead of issuing an exit that our own in-flight guard would veto.
        crate::startup_diagnostic("desktop exit dispatch unavailable");
        let handle = app.clone();
        let _worker = tauri::async_runtime::spawn_blocking(move || {
            drain_and_exit(handle, ShutdownReason::AdminStop, exit_code);
        });
    }
}

/// Both confirmed frontend quit and the tray's explicit Quit use one exit owner.
pub fn perform_graceful_app_exit<R: Runtime>(app: &AppHandle<R>, exit_code: i32) {
    request_exit(app, exit_code, ShutdownReason::AdminStop);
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
mod exit_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::Listener;

    #[test]
    fn protocol_launch_reuses_one_control_pipe_without_forwarding_an_external_target() {
        use sidecarkit::{ControlServer, ShutdownSignal};
        let root = tempfile::tempdir().unwrap();
        let endpoint = if cfg!(windows) {
            format!(r"\\.\pipe\buddy-launch-test-{}", uuid::Uuid::new_v4())
        } else {
            root.path()
                .join("launch.sock")
                .to_string_lossy()
                .into_owned()
        };
        let spec = desktop_service_spec()
            .unwrap()
            .with_endpoint(endpoint)
            .with_runtime_dir(root.path());
        let layout = spec.layout();
        let (sender, receiver) = std::sync::mpsc::channel();
        let _owner = ControlServer::start_with_wakeup(
            &layout.control_endpoint,
            spec.current_identity(),
            ShutdownSignal::new(),
            Some(Arc::new(move |payload| {
                sender.send(payload).unwrap();
            })),
        )
        .unwrap();
        for mode in [Launch::Panel, Launch::Panel, Launch::Show] {
            assert!(activate_peer(&layout, mode));
            let command = receiver
                .recv_timeout(Duration::from_secs(2))
                .unwrap()
                .unwrap();
            assert_eq!(
                command,
                if mode == Launch::Panel {
                    "panel_ready"
                } else {
                    "show_main"
                }
            );
        }
        assert!(receiver.try_recv().is_err());
    }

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
