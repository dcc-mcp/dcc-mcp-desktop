//! Embedded in-process CueMesh runtime host for `dcc-mcp-desktop`.
//!
//! Automatically starts (or adopts an already-running external) `CueMesh` HTTP
//! service when `DCC Buddy` boots so Personal Agent (`voxy-lead`), Mobile QR
//! pairing (`/api/v1/web-auth/*` + bundled Web UI static serving), WeCom QR scan
//! (`/api/v1/personal/{id}/wecom/*`), 4G/5G Cloud Relay (`/api/v1/relay/*`),
//! and Magpie Interactive Review Artifacts (`/api/v1/artifacts`, `/a/{id}`)
//! work out of the box with zero external daemon setup.

#[cfg(test)]
mod agent_contract;
#[cfg(windows)]
mod desktop_engines;
pub(crate) mod foreground_review;
mod listener;
mod local_runtimes;
#[cfg(any(windows, test))]
pub(crate) mod management;
mod ownership;
mod web_assets;
#[cfg(windows)]
mod workbuddy_command;

use std::fs;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use cuemesh_core::Directory;
use cuemesh_manifest::{ManifestSet, TeamManifest, TeamMetadata};
use cuemesh_persist::{SqliteStore, Store};
use cuemesh_server::{serve_until, AppState};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Runtime, Wry};
use tokio::sync::watch;
use uuid::Uuid;

use crate::sidecar;

pub const CUEMESH_DEFAULT_PORT: u16 = 7474;
pub const CUEMESH_PORT_ENV: &str = "DCC_BUDDY_CUEMESH_PORT";
pub const CUEMESH_LAN_ENV: &str = "DCC_BUDDY_CUEMESH_LAN";
pub const CUEMESH_EMBEDDED_VERSION: &str = env!("CUEMESH_EMBEDDED_VERSION");
/// Generic ACP prompts in CueMesh default to a 300000 ms whole-read deadline
/// with no activity-based renewal. Raise it for Desktop-hosted sessions so long
/// tool runs and approval waits are not cut off at five minutes; Desktop's
/// `watchSessionRun` enforces a separate idle/approval watchdog, while a fully
/// silent backend prompt can still wait until this ceiling until upstream
/// CueMesh implements activity-aware idle timeouts (dcc-mcp/cuemesh#183).
pub const CUEMESH_ACP_PROMPT_TIMEOUT_ENV: &str = "CUEMESH_CLAUDE_TIMEOUT_MS";
pub const CUEMESH_ACP_PROMPT_TIMEOUT_MS: &str = "7200000";

/// Initialize the hosted CueMesh prompt ceiling only when the operator has not
/// supplied a nonempty explicit override. Returns the effective value.
fn ensure_acp_prompt_timeout_ceiling() -> String {
    let configured = std::env::var(CUEMESH_ACP_PROMPT_TIMEOUT_ENV)
        .ok()
        .filter(|value| !value.is_empty());
    let effective = configured
        .as_ref()
        .cloned()
        .unwrap_or_else(|| CUEMESH_ACP_PROMPT_TIMEOUT_MS.to_string());
    if configured.is_none() {
        // SAFETY: one-time CueMesh ACP prompt ceiling initialization before AppState boots.
        unsafe { std::env::set_var(CUEMESH_ACP_PROMPT_TIMEOUT_ENV, &effective) };
    }
    effective
}

#[tauri::command]
pub async fn get_local_cuemesh_origin(
    host: tauri::State<'_, Arc<CueMeshHostManager<Wry>>>,
) -> Result<String, String> {
    host.local_origin().await
}

/// Matches `cuemesh_server::SHUTDOWN_DRAIN` (3s) when an SSE event stream stays open.
const CUEMESH_REQUEST_DRAIN_BUDGET: Duration = Duration::from_secs(3);
/// Dedicated post-drain budget reserved for scheduler lanes, live voice call teardown,
/// and warm `codex app-server` cleanup so open SSE streams can never starve cleanup.
const CUEMESH_POST_DRAIN_CLEANUP_BUDGET: Duration = Duration::from_secs(6);

const TEMPLATE_MAIN: &str = include_str!("../../scripts/windows/preview.cuemesh.yaml");
const TEMPLATE_CODEBUDDY: &str =
    include_str!("../../scripts/windows/preview-codebuddy.cuemesh.yaml");
const TEMPLATE_CODEX: &str = include_str!("../../scripts/windows/preview-codex.cuemesh.yaml");
const TEMPLATE_PARALLEL: &str = include_str!("../../scripts/windows/preview-parallel.cuemesh.yaml");
const TEMPLATE_WORKBUDDY_ACP: &str =
    include_str!("../../scripts/windows/preview-workbuddy-acp.cuemesh.yaml");
const TEMPLATE_WORKBUDDY_CLOUD: &str =
    include_str!("../../scripts/windows/preview-workbuddy-cloud.cuemesh.yaml");
const TEMPLATE_WORKBUDDY_ENTERPRISE: &str =
    include_str!("../../scripts/windows/preview-workbuddy-enterprise.cuemesh.yaml");
const TEMPLATE_WORKBUDDY_LOCAL: &str =
    include_str!("../../scripts/windows/preview-workbuddy-local.cuemesh.yaml");
const TEMPLATE_ANTIGRAVITY: &str =
    include_str!("../../scripts/windows/preview-antigravity.cuemesh.yaml");
const TEMPLATE_CURSOR: &str = include_str!("../../scripts/windows/preview-cursor.cuemesh.yaml");

mod live_diagnostics;
#[cfg(windows)]
pub(crate) mod temporary_chat;

#[derive(Clone)]
struct HostedLoopbackCredentials {
    live_target: live_diagnostics::Verifier,
    #[cfg(windows)]
    temporary: Option<Arc<temporary_chat::Host>>,
    port: u16,
    lan_enabled: bool,
    bearer_token: Option<String>,
}

static ACTIVE_HOSTED_CREDS: OnceLock<Mutex<Option<HostedLoopbackCredentials>>> = OnceLock::new();

fn creds_slot() -> &'static Mutex<Option<HostedLoopbackCredentials>> {
    ACTIVE_HOSTED_CREDS.get_or_init(|| Mutex::new(None))
}

fn publish_hosted_credentials(creds: Option<HostedLoopbackCredentials>) {
    let previous = creds_slot()
        .lock()
        .ok()
        .and_then(|mut entry| std::mem::replace(&mut *entry, creds));
    #[cfg(windows)]
    if let Some(host) = previous.and_then(|entry| entry.temporary) {
        host.retire();
    }
    #[cfg(not(windows))]
    drop(previous);
}

/// Returns `(loopback_base_url, token_required, lan_enabled)` when Desktop's
/// embedded `cuemesh-server` is currently hosting CueMesh in-process.
pub(crate) fn hosted_loopback_endpoint() -> Option<(String, bool, bool)> {
    let guard = creds_slot().lock().ok()?;
    let entry = guard.as_ref()?;
    Some((
        format!("http://127.0.0.1:{}", entry.port),
        entry.bearer_token.is_some(),
        entry.lan_enabled,
    ))
}

/// Probe the same adapter used for a bound turn before negotiating audio.
/// Other listeners own their own gateway and must not touch local instances.
#[tauri::command]
pub(crate) async fn verify_live_call_target(
    origin: String,
    target: live_diagnostics::Target,
) -> Result<(), &'static str> {
    let current = || {
        let guard = creds_slot().lock().ok()?;
        let entry = guard.as_ref()?;
        (origin == format!("http://127.0.0.1:{}", entry.port)).then(|| entry.live_target.clone())
    };
    let Some(verify) = current() else {
        return Ok(());
    };
    let result = tokio::time::timeout(Duration::from_secs(8), verify(target))
        .await
        .map_err(|_| "timeout")?;
    if !current().is_some_and(|active| Arc::ptr_eq(&active, &verify)) {
        return Err("runtime_changed");
    }
    result
}

/// Returns the internal Bearer token ONLY when `base_url` targets the exact
/// loopback port hosted by this Desktop process.
pub(crate) fn hosted_bearer_for_loopback_url(base_url: &str) -> Option<String> {
    let guard = creds_slot().lock().ok()?;
    let entry = guard.as_ref()?;
    let token = entry.bearer_token.as_ref()?;
    let parsed = reqwest::Url::parse(base_url.trim()).ok()?;
    if parsed.scheme() != "http"
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
        || (parsed.path() != "/" && !parsed.path().is_empty())
    {
        return None;
    }
    let host = parsed.host_str()?.trim_matches(['[', ']']);
    let is_loopback = host.eq_ignore_ascii_case("localhost")
        || host.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback());
    if !is_loopback || parsed.port_or_known_default() != Some(entry.port) {
        return None;
    }
    Some(token.clone())
}

/// Returns the internal SSE `access_token` query value if embedded LAN mode
/// requires token authentication on `/api/v1/artifacts/events`.
pub(crate) fn hosted_sse_token_for_port(port: u16) -> Option<String> {
    let guard = creds_slot().lock().ok()?;
    let entry = guard.as_ref()?;
    (entry.port == port)
        .then(|| entry.bearer_token.clone())
        .flatten()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CueMeshHostStatus {
    pub online: bool,
    pub mode: String,
    pub bind: String,
    pub loopback_url: String,
    pub port: u16,
    pub lan_enabled: bool,
    pub token_required: bool,
    pub web_bundle_hosted: bool,
    pub version: String,
    pub home_dir: String,
    pub sse_token: Option<String>,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct PersistedNetworkConfig {
    #[serde(default)]
    lan_enabled: bool,
}

struct OwnedCueMeshServer {
    #[cfg(windows)]
    foreground: Option<Arc<foreground_review::Host>>,
    #[cfg(windows)]
    management: Option<management::Owner>,
    bind: SocketAddr,
    port: u16,
    lan_enabled: bool,
    token: Option<String>,
    web_bundle_hosted: bool,
    stop_tx: watch::Sender<bool>,
    join_handle: tokio::task::JoinHandle<()>,
}

impl OwnedCueMeshServer {
    async fn stop(self) {
        #[cfg(windows)]
        drop(self.management);
        let _ = self.stop_tx.send(true);
        let mut handle = self.join_handle;
        let total_budget = CUEMESH_REQUEST_DRAIN_BUDGET + CUEMESH_POST_DRAIN_CLEANUP_BUDGET;
        if tokio::time::timeout(total_budget, &mut handle)
            .await
            .is_err()
        {
            handle.abort();
        }
    }

    fn drain_or_abort(self, drain_budget: Duration, cleanup_budget: Duration) {
        #[cfg(windows)]
        drop(self.management);
        let _ = self.stop_tx.send(true);
        let deadline = std::time::Instant::now() + drain_budget + cleanup_budget;
        while !self.join_handle.is_finished() && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(15));
        }
        if !self.join_handle.is_finished() {
            self.join_handle.abort();
        }
    }
}

pub struct CueMeshHostManager<R: Runtime = Wry> {
    app: AppHandle<R>,
    #[cfg(windows)]
    management_disabled: AtomicBool,
    shutting_down: AtomicBool,
    start_lock: tokio::sync::Mutex<()>,
    owned: Mutex<Option<OwnedCueMeshServer>>,
    status_cache: Mutex<CueMeshHostStatus>,
}

impl<R: Runtime> CueMeshHostManager<R> {
    pub fn new(app: AppHandle<R>) -> Self {
        let home = resolve_cuemesh_home();
        let port = configured_cuemesh_port().unwrap_or(CUEMESH_DEFAULT_PORT);
        let initial = CueMeshHostStatus {
            online: false,
            mode: "starting".to_string(),
            bind: format!("127.0.0.1:{port}"),
            loopback_url: format!("http://127.0.0.1:{port}"),
            port,
            lan_enabled: false,
            token_required: false,
            web_bundle_hosted: false,
            version: CUEMESH_EMBEDDED_VERSION.to_string(),
            home_dir: home.to_string_lossy().into_owned(),
            sse_token: None,
            last_error: None,
        };
        Self {
            app,
            #[cfg(windows)]
            management_disabled: AtomicBool::new(false),
            shutting_down: AtomicBool::new(false),
            start_lock: tokio::sync::Mutex::new(()),
            owned: Mutex::new(None),
            status_cache: Mutex::new(initial),
        }
    }

    pub fn snapshot(&self) -> CueMeshHostStatus {
        self.status_cache
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .clone()
    }

    // Setup and the origin command can race. Only the winner starts the service.
    // A waiter must reuse even a failed attempt, leaving retries to explicit starts.
    pub async fn initial_status(&self) -> Result<CueMeshHostStatus, String> {
        let mut status = self.snapshot();
        if status.mode == "starting" {
            let _guard = self.start_lock.lock().await;
            status = self.snapshot();
            if status.mode == "starting" {
                return self.start_locked().await;
            }
        }
        if status.online || status.mode == "external" {
            return Ok(status);
        }
        Err(status
            .last_error
            .unwrap_or_else(|| "CueMesh is offline".into()))
    }

    async fn local_origin(&self) -> Result<String, String> {
        Ok(self.initial_status().await?.loopback_url)
    }

    pub async fn start_or_adopt(&self) -> Result<CueMeshHostStatus, String> {
        let _guard = self.start_lock.lock().await;
        self.start_locked().await
    }

    async fn start_locked(&self) -> Result<CueMeshHostStatus, String> {
        if self.shutting_down.load(Ordering::Acquire) {
            return Err("Desktop is shutting down".to_string());
        }
        let home = resolve_cuemesh_home();
        let desired_lan = load_desired_lan_mode(&home);
        self.ensure_running_locked(&home, desired_lan, false).await
    }

    pub async fn set_lan_access(&self, lan_enabled: bool) -> Result<CueMeshHostStatus, String> {
        let _guard = self.start_lock.lock().await;
        if self.shutting_down.load(Ordering::Acquire) {
            return Err("Desktop is shutting down".to_string());
        }
        let home = resolve_cuemesh_home();

        // Persist the desired mode BEFORE touching any listener: a disk failure
        // must not leave an active LAN listener paired with a failed UI status.
        let previous_mode = load_desired_lan_mode(&home);
        save_desired_lan_mode(&home, lan_enabled)
            .map_err(|err| format!("Failed to persist CueMesh network settings: {err}"))?;

        let current_needs_rebind = {
            let owned_guard = self.owned.lock().unwrap_or_else(|err| err.into_inner());
            owned_guard
                .as_ref()
                .is_some_and(|srv| srv.lan_enabled != lan_enabled)
        };
        if current_needs_rebind {
            let previous = self
                .owned
                .lock()
                .unwrap_or_else(|err| err.into_inner())
                .take();
            publish_hosted_credentials(None);
            if let Some(srv) = previous {
                srv.stop().await;
            }
        }
        let result = self.ensure_running_locked(&home, lan_enabled, true).await;
        if result.is_err() {
            // Never leave disk state claiming a listener configuration that
            // could not actually be applied (e.g. an externally managed port).
            let _ = save_desired_lan_mode(&home, previous_mode);
        }
        result
    }

    pub fn shutdown(&self) {
        self.shutting_down.store(true, Ordering::Release);
        let previous = self
            .owned
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .take();
        if let Some(srv) = previous {
            publish_hosted_credentials(None);
            // Reserve dedicated post-drain cleanup time beyond `SHUTDOWN_DRAIN` (3s) so an open
            // SSE stream cannot consume the budget needed to stop scheduler lanes, live calls,
            // and warm `codex app-server` process trees.
            srv.drain_or_abort(
                CUEMESH_REQUEST_DRAIN_BUDGET,
                CUEMESH_POST_DRAIN_CLEANUP_BUDGET,
            );
        }
        let mut status = self
            .status_cache
            .lock()
            .unwrap_or_else(|err| err.into_inner());
        status.online = false;
        status.mode = "stopped".to_string();
        status.sse_token = None;
    }

    async fn ensure_running_locked(
        &self,
        home: &Path,
        lan_enabled: bool,
        require_managed_for_lan_change: bool,
    ) -> Result<CueMeshHostStatus, String> {
        let requested = configured_cuemesh_port();
        let configured_port = requested.unwrap_or(CUEMESH_DEFAULT_PORT);

        // 1. If we already own an active embedded server matching `lan_enabled`, verify it is healthy.
        let existing_owned = {
            let guard = self.owned.lock().unwrap_or_else(|err| err.into_inner());
            guard.as_ref().map(|srv| {
                (
                    srv.bind,
                    srv.port,
                    srv.lan_enabled,
                    srv.token.clone(),
                    srv.web_bundle_hosted,
                    !srv.join_handle.is_finished(),
                )
            })
        };

        if let Some((bind, port, cur_lan, token, web_hosted, alive)) = existing_owned {
            if alive
                && cur_lan == lan_enabled
                && probe_cuemesh_runtime(port, token.as_deref()).await
            {
                let snap = CueMeshHostStatus {
                    online: true,
                    mode: "inproc".to_string(),
                    bind: bind.to_string(),
                    loopback_url: format!("http://127.0.0.1:{port}"),
                    port,
                    lan_enabled: cur_lan,
                    token_required: token.is_some(),
                    web_bundle_hosted: web_hosted,
                    version: CUEMESH_EMBEDDED_VERSION.to_string(),
                    home_dir: home.to_string_lossy().into_owned(),
                    sse_token: hosted_sse_token_for_port(port),
                    last_error: None,
                };
                *self
                    .status_cache
                    .lock()
                    .unwrap_or_else(|err| err.into_inner()) = snap.clone();
                return Ok(snap);
            }
            // Stale finished task — clean up before restarting.
            let stale = self
                .owned
                .lock()
                .unwrap_or_else(|err| err.into_inner())
                .take();
            publish_hosted_credentials(None);
            if let Some(srv) = stale {
                srv.stop().await;
            }
        }

        crate::startup_milestone("CueMesh acquiring service ownership");
        let slot = ownership::acquire(configured_port).await;
        if self.shutting_down.load(Ordering::Acquire) {
            return Err("Desktop is shutting down".to_string());
        }
        let result = match slot {
            Ok(ownership::Service::Adopt(external)) => {
                crate::startup_milestone("CueMesh external service verified");
                if require_managed_for_lan_change && external.lan_enabled != lan_enabled {
                    return Err(format!(
                        "External CueMesh service on {} is managed outside DCC Buddy. Change its network settings at the owner.",
                        external.bind
                    ));
                }
                Ok(external)
            }
            Ok(ownership::Service::Start(lease)) => {
                crate::startup_milestone("CueMesh preparing embedded service");
                self.boot_embedded_server(home, requested, lan_enabled, lease)
                    .await
            }
            Err(error) => Err(error),
        };
        match result {
            Ok(status) => {
                *self
                    .status_cache
                    .lock()
                    .unwrap_or_else(|err| err.into_inner()) = status.clone();
                Ok(status)
            }
            Err(error) => {
                let failed = CueMeshHostStatus {
                    online: false,
                    mode: "failed".to_string(),
                    bind: format!("127.0.0.1:{configured_port}"),
                    loopback_url: format!("http://127.0.0.1:{configured_port}"),
                    port: configured_port,
                    lan_enabled,
                    token_required: lan_enabled,
                    web_bundle_hosted: false,
                    version: CUEMESH_EMBEDDED_VERSION.to_string(),
                    home_dir: home.to_string_lossy().into_owned(),
                    sse_token: None,
                    last_error: Some(error.clone()),
                };
                *self
                    .status_cache
                    .lock()
                    .unwrap_or_else(|err| err.into_inner()) = failed;
                Err(error)
            }
        }
    }

    async fn boot_embedded_server(
        &self,
        home: &Path,
        requested_port: Option<u16>,
        lan_enabled: bool,
        mut lease: ownership::Lease,
    ) -> Result<CueMeshHostStatus, String> {
        let manifests_dir = home.join("manifests");
        let data_dir = home.join("data");
        let backups_dir = home.join("backups");
        let workspace_dir = home.join("workspace");
        let run_dir = home.join("run");

        for dir in [
            &manifests_dir,
            &data_dir,
            &backups_dir,
            &workspace_dir,
            &run_dir,
        ] {
            fs::create_dir_all(dir).map_err(|err| {
                format!(
                    "Failed to initialize CueMesh directory {}: {err}",
                    dir.display()
                )
            })?;
        }

        let gateway_port = sidecar::configured_gateway_port().unwrap_or(sidecar::GATEWAY_PORT);
        let gateway_url = format!("http://127.0.0.1:{gateway_port}");

        let _seed = seed_default_desktop_manifests(&manifests_dir, &gateway_url)?;
        #[cfg(windows)]
        let main = if !lan_enabled && !self.management_disabled.load(Ordering::Acquire) {
            management::main_window(&self.app, home)
        } else {
            None
        };
        #[cfg(windows)]
        let lead_source =
            main.and_then(|_| management::capture(&self.app, home, &_seed, &gateway_url));
        // Hold the exact shipped files across composition. A matching display name or
        // agent ID in another manifest cannot opt a custom agent into native execution.
        #[cfg(windows)]
        let sources =
            desktop_engines::Sources::capture(&self.app, home, !lan_enabled, _seed, &gateway_url);
        let (manifest_set, active_manifest_dir) =
            load_or_fallback_manifests(home, &manifests_dir, &gateway_url)?;
        #[cfg(windows)]
        let engine_scope = sources
            .and_then(|sources| sources.bind(&manifest_set, active_manifest_dir == manifests_dir));
        #[cfg(windows)]
        let (manifest_set, verified_lead) = {
            let mut set = manifest_set;
            let verified = management::verified_lead(
                lead_source,
                &mut set,
                active_manifest_dir == manifests_dir,
            );
            (set, verified)
        };

        let db_path = data_dir.join("cuemesh.db");
        let store: Arc<dyn Store> = Arc::new(
            SqliteStore::open(&db_path)
                .map_err(|err| format!("Failed to open CueMesh SQLite store: {err}"))?,
        );
        store
            .migrate()
            .await
            .map_err(|err| format!("Failed to migrate CueMesh SQLite store: {err}"))?;

        let listener = listener::bind(lan_enabled, requested_port, CUEMESH_DEFAULT_PORT).await?;
        let actual_addr = listener
            .local_addr()
            .map_err(|err| format!("CueMesh embedded listener address error: {err}"))?;
        let actual_port = actual_addr.port();

        let mode_name = if lan_enabled { "remote" } else { "local" };
        let token = if lan_enabled {
            Some(generate_hex_secret())
        } else {
            None
        };

        crate::startup_milestone("CueMesh preparing web assets");
        let app = self.app.clone();
        let web_home = home.to_path_buf();
        let web_dir =
            tokio::task::spawn_blocking(move || materialize_embedded_web_ui(&app, &web_home))
                .await
                .map_err(|err| format!("Failed to prepare CueMesh web assets: {err}"))?;
        crate::startup_milestone("CueMesh web assets prepared");
        let web_bundle_hosted = web_dir
            .as_ref()
            .is_some_and(|dir| dir.join("index.html").is_file());

        if std::env::var_os("CUEMESH_WORKSPACE").is_none() {
            // SAFETY: one-time default workspace path initialization when unset in host process.
            unsafe { std::env::set_var("CUEMESH_WORKSPACE", &workspace_dir) };
        }
        ensure_acp_prompt_timeout_ceiling();

        let canonical_manifests =
            fs::canonicalize(&active_manifest_dir).unwrap_or_else(|_| active_manifest_dir.clone());
        #[cfg(windows)]
        let automatic_manifests = manifest_set.files.is_empty();
        let mut app_state = AppState::new(
            Directory::new(manifest_set),
            store,
            mode_name,
            actual_addr.to_string(),
            token.clone(),
        )
        .map_err(|err| format!("Failed to construct CueMesh AppState: {err}"))?
        .with_backup_directory(backups_dir)
        .with_manifest_directory(canonical_manifests)
        .with_dcc_mcp_url(&gateway_url)
        .map_err(|err| format!("Failed to configure CueMesh DCC-MCP Gateway URL: {err}"))?
        .with_owner_pid(Some(std::process::id()));

        // Offer inert report bytes only from the embedded listener's own workspace.
        // A custom external root must not change the file grant implicitly.
        #[cfg(windows)]
        if !lan_enabled
            && actual_addr.ip().is_loopback()
            && std::env::var_os("CUEMESH_WORKSPACE")
                .is_some_and(|value| Path::new(&value) == workspace_dir)
        {
            app_state = app_state.with_desktop_html_previews(workspace_dir.clone());
        }
        app_state = local_runtimes::configure(
            app_state,
            workspace_dir,
            !lan_enabled && actual_addr.ip().is_loopback() && active_manifest_dir == manifests_dir,
        );

        #[cfg(windows)]
        let (engine_pins, policy_programs) = if let Some(scope) = engine_scope
            .filter(|_| !automatic_manifests && !lan_enabled && actual_addr.ip().is_loopback())
        {
            match tokio::task::spawn_blocking(move || scope.discover()).await {
                Ok(Some(registration)) => {
                    app_state = app_state
                        .with_desktop_engine_defaults(registration.agents, registration.engines);
                    (registration.pins, registration.policy_programs)
                }
                _ => (Vec::new(), Vec::new()),
            }
        } else {
            (Vec::new(), Vec::new())
        };

        if let Some(dir) = web_dir {
            app_state = app_state.with_web_directory(dir);
        }

        // Seal the final directory before publishing the endpoint or sharing
        // this state with the listener, relay, and scheduler.
        #[cfg(not(windows))]
        let app_state = foreground_review::protect(app_state)?;
        #[cfg(windows)]
        let (app_state, foreground) = foreground_review::attach(app_state, main, &policy_programs)?;
        #[cfg(windows)]
        let (app_state, management) = management::attach(
            app_state,
            main.filter(|_| !self.management_disabled.load(Ordering::Acquire)),
            verified_lead,
        );

        let loopback_bind = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), actual_port);
        lease
            .publish(
                loopback_bind,
                mode_name,
                token.is_some(),
                &app_state.instance_id,
            )
            .map_err(|error| format!("Cannot publish the CueMesh endpoint: {error}"))?;

        publish_hosted_credentials(Some(HostedLoopbackCredentials {
            live_target: live_diagnostics::verifier(&app_state),
            #[cfg(windows)]
            temporary: temporary_chat::Host::attach(main, &app_state, &policy_programs),
            port: actual_port,
            lan_enabled,
            bearer_token: token.clone(),
        }));

        let (stop_tx, mut stop_rx) = watch::channel(false);
        let join_handle = tokio::spawn(async move {
            let _lease = lease;
            #[cfg(windows)]
            let _engine_pins = engine_pins;
            let _ = serve_until(listener, app_state, async move {
                let _ = stop_rx.wait_for(|stopping| *stopping).await;
            })
            .await;
        });

        crate::startup_milestone("CueMesh checking embedded service readiness");
        let ready = wait_until_cuemesh_ready(actual_port, token.as_deref()).await;
        if !ready {
            publish_hosted_credentials(None);
            let _ = stop_tx.send(true);
            join_handle.abort();
            return Err(format!(
                "Embedded CueMesh server on {actual_addr} did not pass readiness check in time"
            ));
        }

        crate::startup_milestone("CueMesh embedded service verified");
        let owned = OwnedCueMeshServer {
            #[cfg(windows)]
            foreground,
            #[cfg(windows)]
            management,
            bind: actual_addr,
            port: actual_port,
            lan_enabled,
            token: token.clone(),
            web_bundle_hosted,
            stop_tx,
            join_handle,
        };
        {
            let mut guard = self.owned.lock().unwrap_or_else(|err| err.into_inner());
            if self.shutting_down.load(Ordering::Acquire) {
                publish_hosted_credentials(None);
                let _ = owned.stop_tx.send(true);
                return Err("Desktop is shutting down".to_string());
            }
            *guard = Some(owned);
        }

        Ok(CueMeshHostStatus {
            online: true,
            mode: "inproc".to_string(),
            bind: actual_addr.to_string(),
            loopback_url: format!("http://127.0.0.1:{actual_port}"),
            port: actual_port,
            lan_enabled,
            token_required: token.is_some(),
            web_bundle_hosted,
            version: CUEMESH_EMBEDDED_VERSION.to_string(),
            home_dir: home.to_string_lossy().into_owned(),
            sse_token: token,
            last_error: None,
        })
    }
}

pub use dcc_mcp_desktop::resolve_cuemesh_home;

fn configured_cuemesh_port() -> Option<u16> {
    for key in [CUEMESH_PORT_ENV, "CUEMESH_PORT"] {
        if let Ok(raw) = std::env::var(key) {
            if let Ok(port) = raw.trim().parse::<u16>() {
                return Some(port);
            }
        }
    }
    None
}

fn load_desired_lan_mode(home: &Path) -> bool {
    if let Ok(raw) = std::env::var(CUEMESH_LAN_ENV) {
        let lower = raw.trim().to_ascii_lowercase();
        if matches!(lower.as_str(), "1" | "true" | "yes" | "on") {
            return true;
        }
        if matches!(lower.as_str(), "0" | "false" | "no" | "off") {
            return false;
        }
    }
    let cfg_path = home.join("desktop-network.json");
    fs::read_to_string(cfg_path)
        .ok()
        .and_then(|s| serde_json::from_str::<PersistedNetworkConfig>(&s).ok())
        .map(|cfg| cfg.lan_enabled)
        .unwrap_or(false)
}

fn save_desired_lan_mode(home: &Path, lan_enabled: bool) -> Result<(), String> {
    fs::create_dir_all(home).map_err(|err| err.to_string())?;
    let cfg = PersistedNetworkConfig { lan_enabled };
    let text = serde_json::to_string_pretty(&cfg).map_err(|err| err.to_string())?;
    fs::write(home.join("desktop-network.json"), text).map_err(|err| err.to_string())
}

fn generate_hex_secret() -> String {
    format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())
}

fn format_yaml_command(executable: &str, args: &[&str]) -> String {
    let mut parts = Vec::with_capacity(args.len() + 1);
    parts.push(serde_json::to_string(executable).unwrap_or_else(|_| format!("\"{executable}\"")));
    parts.extend(args.iter().map(|arg| (*arg).to_string()));
    format!("[{}]", parts.join(", "))
}

fn apply_managed_command(
    template: &str,
    bare_command: &str,
    managed_executable: Option<&str>,
    args: &[&str],
) -> String {
    let Some(path) = managed_executable else {
        return template.to_string();
    };
    let needle = format!("command: {bare_command}");
    let replacement = format!("command: {}", format_yaml_command(path, args));
    template.replacen(&needle, &replacement, 1)
}

#[derive(Default)]
struct DesktopSeed {
    #[cfg(windows)]
    lead: String,
    #[cfg(windows)]
    managed: Vec<(String, PathBuf)>,
}

impl DesktopSeed {
    // Reuse only the program hints already requested during bundled provisioning.
    // Engine registration itself must never invoke VX, a CLI or a shell.
    fn managed_program(&mut self, id: &str) -> Option<String> {
        let path = crate::agent_install::managed_executable_for(id)?;
        #[cfg(windows)]
        self.managed.push((id.to_owned(), PathBuf::from(&path)));
        Some(path)
    }
}

fn build_voxy_lead_manifest_with_lookup(
    gateway_url: &str,
    find_native: impl Fn(&str) -> bool,
    mut find_managed: impl FnMut(&str) -> Option<String>,
) -> String {
    let clean_gw = gateway_url.trim_end_matches('/');
    let native_claude = find_native("claude");
    let native_codex = find_native("codex");
    let (agent_type, provider, command_line, protocol, discover_models): (
        &str,
        &str,
        String,
        &str,
        bool,
    ) = if native_claude && !native_codex {
        (
            "claude",
            "anthropic",
            "        command: [claude]".to_string(),
            "claude-cli",
            true,
        )
    } else if native_codex {
        (
            "generic",
            "openai",
            "        command: [codex, app-server]".to_string(),
            "codex-app-server",
            false,
        )
    } else {
        let managed_claude = find_managed("claude-code");
        let managed_codex = find_managed("codex");
        if let Some(claude) = managed_claude.filter(|_| managed_codex.is_none()) {
            (
                "claude",
                "anthropic",
                format!("        command: {}", format_yaml_command(&claude, &[])),
                "claude-cli",
                true,
            )
        } else if let Some(codex) = managed_codex {
            (
                "generic",
                "openai",
                format!(
                    "        command: {}",
                    format_yaml_command(&codex, &["app-server"])
                ),
                "codex-app-server",
                false,
            )
        } else {
            (
                "generic",
                "openai",
                "        command: [codex, app-server]".to_string(),
                "codex-app-server",
                false,
            )
        }
    };

    let mut lines = vec![
        "apiVersion: cuemesh.dev/v1".to_string(),
        "kind: Team".to_string(),
        "metadata:".to_string(),
        "  manifest: dcc-desktop-voxy-lead".to_string(),
        "catalogs:".to_string(),
        "  mcpServers:".to_string(),
        "    - id: dcc-mcp-gateway".to_string(),
        "      transport: streamable-http".to_string(),
        format!("      endpoint: {clean_gw}/mcp"),
        "agents:".to_string(),
        "  - id: voxy-lead".to_string(),
        format!("    type: {agent_type}"),
        "    name: DCC Buddy".to_string(),
        format!("    provider: {provider}"),
        "    description: DCC Buddy 个人工作室主智能体（支持无限时间线、长期记忆与 DCC/CUA 协同）".to_string(),
        "    instructions: |".to_string(),
        "      You are Voxy, the DCC Buddy Personal Studio Lead Agent. Discover live DCC instances".to_string(),
        "      through the local DCC-MCP Gateway (`dccmcp`), prefer typed host tools first, and use".to_string(),
        "      scoped `dcc-cua` / `ui-control` with P0 YieldOverlay handoff for exact-window UI work.".to_string(),
        "      Gateway calls are typed: search or describe first, then call with `tool_slug` and an".to_string(),
        "      `arguments` object. Never send a bare gateway call or an empty wrapper without those".to_string(),
        "      fields. Preserve the full instance-qualified slug and use the tool schema exactly.".to_string(),
        "    entrypoints:".to_string(),
        "      acp:".to_string(),
        command_line,
        "        cwd: env:CUEMESH_WORKSPACE".to_string(),
        format!("        protocol: {protocol}"),
    ];
    if discover_models {
        lines.push("        discover_models: true".to_string());
    }
    lines.push("        delegation_target: true".to_string());
    lines.extend([
        "    mcpServers:".to_string(),
        "      items:".to_string(),
        "        - { ref: dcc-mcp-gateway, enabled: true }".to_string(),
        "    capabilities:".to_string(),
        "      sessions: supported".to_string(),
        "      acp: supported".to_string(),
        String::new(),
    ]);
    lines.join("\n")
}

fn command_exists_on_path(stem: &str) -> bool {
    let Some(path_os) = std::env::var_os("PATH") else {
        return false;
    };
    let exts: &[&str] = if cfg!(windows) {
        &[".exe", ".cmd", ".bat", ""]
    } else {
        &[""]
    };
    for dir in std::env::split_paths(&path_os) {
        for ext in exts {
            if dir.join(format!("{stem}{ext}")).is_file() {
                return true;
            }
        }
    }
    false
}

fn manifest_dir_defines_agent(manifests_dir: &Path, agent_id: &str) -> bool {
    let Ok(entries) = fs::read_dir(manifests_dir) else {
        return false;
    };
    let needle_yaml = format!("id: {agent_id}");
    let needle_json = format!("\"id\":\"{agent_id}\"");
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(ext) = path.extension().and_then(|s| s.to_str()) else {
            continue;
        };
        if !matches!(ext, "yaml" | "yml" | "json") {
            continue;
        }
        if let Ok(raw) = fs::read_to_string(&path) {
            let compact = raw.replace(' ', "");
            if raw.contains(&needle_yaml) || compact.contains(&needle_json) {
                return true;
            }
        }
    }
    false
}

/// Migrate recognized app-owned `desktop-voxy-lead.cuemesh.yaml` Claude CLI manifests
/// generated by older builds so `discover_models: true` is enabled without overwriting
/// user edits or explicit `discover_models` settings.
fn migrate_app_owned_claude_manifest(target: &Path) -> Result<(), String> {
    // Migration snapshots skip links. Never rewrite a linked manifest's target.
    if !target
        .symlink_metadata()
        .is_ok_and(|m| m.file_type().is_file())
    {
        return Ok(());
    }
    let raw = match fs::read_to_string(target) {
        Ok(content) => content,
        Err(_) => return Ok(()),
    };
    if !raw.contains("manifest: dcc-desktop-voxy-lead")
        || !raw.contains("protocol: claude-cli")
        || raw.contains("discover_models:")
    {
        return Ok(());
    }

    let line_ending = if raw.contains("\r\n") { "\r\n" } else { "\n" };
    let mut updated = Vec::new();
    let mut inserted = false;
    for line in raw.lines() {
        updated.push(line.to_string());
        if !inserted && line.trim() == "protocol: claude-cli" {
            let indent: String = line.chars().take_while(|c| c.is_whitespace()).collect();
            updated.push(format!("{indent}discover_models: true"));
            inserted = true;
        }
    }
    if !inserted {
        return Ok(());
    }
    let mut out = updated.join(line_ending);
    if raw.ends_with('\n') {
        out.push_str(line_ending);
    }
    fs::write(target, out).map_err(|err| {
        format!(
            "Failed migrating app-owned Claude manifest {}: {err}",
            target.display()
        )
    })
}

fn seed_default_desktop_manifests(
    manifests_dir: &Path,
    gateway_url: &str,
) -> Result<DesktopSeed, String> {
    let mut seed = DesktopSeed::default();
    if manifests_dir.is_symlink() {
        return Ok(seed);
    }
    let voxy_yaml =
        build_voxy_lead_manifest_with_lookup(gateway_url, command_exists_on_path, |id| {
            seed.managed_program(id)
        });
    let managed_codex = if command_exists_on_path("codex") {
        None
    } else {
        seed.managed_program("codex")
    };
    let codex_yaml = apply_managed_command(
        TEMPLATE_CODEX,
        "[codex, app-server]",
        managed_codex.as_deref(),
        &["app-server"],
    );
    let managed_codebuddy = if command_exists_on_path("codebuddy") {
        None
    } else {
        crate::agent_install::managed_executable_for("codebuddy")
    };
    let codebuddy_yaml = apply_managed_command(
        TEMPLATE_CODEBUDDY,
        "[codebuddy, --acp]",
        managed_codebuddy.as_deref(),
        &["--acp"],
    );
    let specs: &[(&str, &str, &str)] = &[
        ("desktop-voxy-lead.cuemesh.yaml", "voxy-lead", &voxy_yaml),
        ("desktop.cuemesh.yaml", "dcc-main", TEMPLATE_MAIN),
        ("desktop-codex.cuemesh.yaml", "codex", &codex_yaml),
        (
            "desktop-codebuddy.cuemesh.yaml",
            "codebuddy",
            &codebuddy_yaml,
        ),
        (
            "desktop-workbuddy-acp.cuemesh.yaml",
            "workbuddy-acp",
            TEMPLATE_WORKBUDDY_ACP,
        ),
        (
            "desktop-workbuddy-cloud.cuemesh.yaml",
            "workbuddy-cloud",
            TEMPLATE_WORKBUDDY_CLOUD,
        ),
        (
            "desktop-workbuddy-enterprise.cuemesh.yaml",
            "workbuddy-enterprise",
            TEMPLATE_WORKBUDDY_ENTERPRISE,
        ),
        (
            "desktop-workbuddy-local.cuemesh.yaml",
            "workbuddy-local",
            TEMPLATE_WORKBUDDY_LOCAL,
        ),
        (
            "desktop-antigravity.cuemesh.yaml",
            "antigravity",
            TEMPLATE_ANTIGRAVITY,
        ),
        ("desktop-cursor.cuemesh.yaml", "cursor", TEMPLATE_CURSOR),
        (
            "desktop-parallel.cuemesh.yaml",
            "dcc-parallel",
            TEMPLATE_PARALLEL,
        ),
    ];

    for (file_name, agent_id, content) in specs {
        let target = manifests_dir.join(file_name);
        if target.is_symlink() {
            continue;
        }
        if !target.exists() && !manifest_dir_defines_agent(manifests_dir, agent_id) {
            let rendered = content.replace(
                "__DCC_MCP_GATEWAY_URL__",
                &format!("{}/mcp", gateway_url.trim_end_matches('/')),
            );
            fs::write(&target, rendered).map_err(|err| {
                format!(
                    "Failed writing default manifest {}: {err}",
                    target.display()
                )
            })?;
        } else if *file_name == "desktop-voxy-lead.cuemesh.yaml" && target.exists() {
            migrate_app_owned_claude_manifest(&target)?;
        }
    }
    #[cfg(windows)]
    {
        seed.lead = voxy_yaml;
    }
    Ok(seed)
}

fn load_or_fallback_manifests(
    home: &Path,
    manifests_dir: &Path,
    gateway_url: &str,
) -> Result<(ManifestSet, PathBuf), String> {
    if let Ok(set) = ManifestSet::load(manifests_dir) {
        return Ok((set, manifests_dir.to_path_buf()));
    }

    // Fallback to an isolated clean manifest folder if a user-edited YAML has syntax errors,
    // without overwriting or deleting any user files in `manifests_dir`.
    let fallback_dir = home.join("manifests.desktop-fallback");
    let _ = fs::remove_dir_all(&fallback_dir);
    fs::create_dir_all(&fallback_dir).map_err(|err| err.to_string())?;
    seed_default_desktop_manifests(&fallback_dir, gateway_url)?;
    match ManifestSet::load(&fallback_dir) {
        Ok(set) => Ok((set, fallback_dir)),
        Err(_) => Ok((
            ManifestSet {
                files: Vec::new(),
                team: TeamManifest {
                    api_version: cuemesh_manifest::API_VERSION.into(),
                    kind: cuemesh_manifest::TEAM_KIND.into(),
                    metadata: TeamMetadata {
                        name: Some("CueMesh".into()),
                        ..TeamMetadata::default()
                    },
                    ..TeamManifest::default()
                },
            },
            fallback_dir,
        )),
    }
}

// Vite fingerprints its chunks even for two builds of the same Desktop version.
// Use the sorted file inventory so a new embedded client replaces the old mobile UI.
fn web_asset_stamp(keys: &[String]) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(keys.join("\0").as_bytes());
    format!("dcc-buddy-{}-{digest:x}", env!("CARGO_PKG_VERSION"))
}

fn managed_web_target(home: &Path) -> Option<PathBuf> {
    ["web-ui", "dcc-buddy-web-ui"]
        .into_iter()
        .map(|name| home.join(name))
        .find(|path| match path.symlink_metadata() {
            Ok(_) => dcc_mcp_desktop::app_migration::is_managed_web_ui(path),
            Err(e) => e.kind() == std::io::ErrorKind::NotFound,
        })
}

fn materialize_embedded_web_ui<R: Runtime>(app: &AppHandle<R>, home: &Path) -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("CUEMESH_WEB_DIR") {
        let p = PathBuf::from(explicit.trim());
        if p.join("index.html").is_file() {
            return Some(p);
        }
    }

    // Extract compiled Tauri frontend assets (`frontendDist = "../dist"`) so Mobile QR pairing
    // and 4G/5G Cloud Relay serve the exact packaged DCC Buddy responsive Web UI.
    let target_dir = managed_web_target(home)?;
    let stamp_file = target_dir.join(".desktop-web-stamp");
    let resolver = app.asset_resolver();
    let mut asset_keys: Vec<String> = resolver.iter().map(|(name, _)| name.into_owned()).collect();
    asset_keys.sort_unstable();
    let expected_stamp = web_asset_stamp(&asset_keys);
    if target_dir.join("index.html").is_file()
        && fs::read_to_string(&stamp_file)
            .ok()
            .is_some_and(|s| s.trim() == expected_stamp)
    {
        return Some(target_dir);
    }

    // Extract into an isolated staging directory first so multi-version jumps never leave
    // stale hashed JS/CSS chunks behind or corrupt the live web-ui tree on interrupted boot.
    let staging = tempfile::Builder::new()
        .prefix("web-ui.staging-")
        .tempdir_in(home)
        .ok()?;
    let staging_dir = staging.path().join("next");
    let complete = web_assets::extract_all(&asset_keys, &staging_dir, |raw_name, dest| {
        // The resolver decompresses Tauri's release-mode Brotli assets.
        resolver
            .get(raw_name.to_owned())
            .or_else(|| resolver.get(format!("/{}", raw_name.trim_start_matches('/'))))
            .is_some_and(|asset| fs::write(dest, asset.bytes()).is_ok())
    });

    if complete && staging_dir.join("index.html").is_file() {
        if fs::write(staging_dir.join(".desktop-web-stamp"), &expected_stamp).is_err() {
            return None;
        }
        let backup_old = staging.path().join("previous");
        if target_dir.exists() {
            if !dcc_mcp_desktop::app_migration::is_managed_web_ui(&target_dir) {
                return None;
            }
            fs::rename(&target_dir, &backup_old).ok()?;
        }
        if fs::rename(&staging_dir, &target_dir).is_ok() {
            return Some(target_dir);
        }
        // Roll back if swap failed on a locked file.
        if backup_old.exists()
            && (target_dir.exists() || fs::rename(&backup_old, &target_dir).is_err())
        {
            // Leave the last working bundle intact if the rollback itself failed.
            let _ = staging.keep();
        }
    }

    // Dev / workspace checkout fallback when running tests without embedded Tauri assets.
    if let Ok(cwd) = std::env::current_dir() {
        for cand in [cwd.join("dist"), cwd.join("../dist")] {
            if cand.join("index.html").is_file() {
                return Some(cand);
            }
        }
    }
    None
}

fn probe_http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_millis(1200))
        .build()
        .map_err(|err| err.to_string())
}

async fn probe_cuemesh_runtime(port: u16, token: Option<&str>) -> bool {
    let Ok(client) = probe_http_client() else {
        return false;
    };
    let mut req = client.get(format!("http://127.0.0.1:{port}/api/v1/runtime"));
    if let Some(secret) = token {
        req = req.bearer_auth(secret);
    }
    let Ok(resp) = req.send().await else {
        return false;
    };
    if !resp.status().is_success() {
        return false;
    }
    let Ok(body) = resp.json::<Value>().await else {
        return false;
    };
    body.get("product").and_then(Value::as_str) == Some("CueMesh")
}

async fn wait_until_cuemesh_ready(port: u16, token: Option<&str>) -> bool {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    while tokio::time::Instant::now() < deadline {
        if probe_cuemesh_runtime(port, token).await {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(40)).await;
    }
    false
}

// Availability depends on the invoking window. Never cache it in the shared
// service status or publish it through ordinary discovery.
#[derive(Serialize)]
pub struct WorkbenchHostStatus {
    #[serde(flatten)]
    status: CueMeshHostStatus,
    management_available: bool,
}

#[tauri::command]
pub async fn get_cuemesh_host_status(
    webview: tauri::Webview,
    host: tauri::State<'_, Arc<CueMeshHostManager<Wry>>>,
) -> Result<WorkbenchHostStatus, String> {
    let status = host.snapshot();
    #[cfg(windows)]
    let management_available = management::available(&host, &webview, &status);
    #[cfg(not(windows))]
    let management_available = {
        let _ = webview;
        false
    };
    Ok(WorkbenchHostStatus {
        status,
        management_available,
    })
}

#[tauri::command]
pub async fn set_cuemesh_lan_access(
    enabled: bool,
    host: tauri::State<'_, Arc<CueMeshHostManager<Wry>>>,
) -> Result<CueMeshHostStatus, String> {
    host.set_lan_access(enabled).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::net::TcpStream;

    static TEST_ENV_LOCK: Mutex<()> = Mutex::new(());

    #[test]
    fn hosted_acp_prompt_ceiling_defaults_without_overriding_operator_values() {
        let _lock = TEST_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());

        let _unset = ScopedEnv::remove(CUEMESH_ACP_PROMPT_TIMEOUT_ENV);
        assert_eq!(
            ensure_acp_prompt_timeout_ceiling(),
            "7200000",
            "unset timeout should receive the two-hour hosted ceiling"
        );
        assert_eq!(
            std::env::var(CUEMESH_ACP_PROMPT_TIMEOUT_ENV).as_deref(),
            Ok("7200000")
        );

        let _empty = ScopedEnv::set(CUEMESH_ACP_PROMPT_TIMEOUT_ENV, "");
        assert_eq!(
            ensure_acp_prompt_timeout_ceiling(),
            "7200000",
            "empty timeout should receive the hosted ceiling"
        );
        assert_eq!(
            std::env::var(CUEMESH_ACP_PROMPT_TIMEOUT_ENV).as_deref(),
            Ok("7200000")
        );

        let _explicit = ScopedEnv::set(CUEMESH_ACP_PROMPT_TIMEOUT_ENV, "180000");
        assert_eq!(
            ensure_acp_prompt_timeout_ceiling(),
            "180000",
            "explicit operator timeout must be preserved"
        );
        assert_eq!(
            std::env::var(CUEMESH_ACP_PROMPT_TIMEOUT_ENV).as_deref(),
            Ok("180000")
        );
    }

    struct ScopedEnv {
        key: &'static str,
        prev: Option<std::ffi::OsString>,
    }

    impl ScopedEnv {
        fn set(key: &'static str, val: impl AsRef<std::ffi::OsStr>) -> Self {
            let prev = std::env::var_os(key);
            // SAFETY: serialized by TEST_ENV_LOCK across tests in this module.
            unsafe { std::env::set_var(key, val) };
            Self { key, prev }
        }

        fn remove(key: &'static str) -> Self {
            let prev = std::env::var_os(key);
            // SAFETY: serialized by TEST_ENV_LOCK across tests in this module.
            unsafe { std::env::remove_var(key) };
            Self { key, prev }
        }
    }

    impl Drop for ScopedEnv {
        fn drop(&mut self) {
            // SAFETY: serialized by TEST_ENV_LOCK across tests in this module.
            unsafe {
                match self.prev.take() {
                    Some(v) => std::env::set_var(self.key, v),
                    None => std::env::remove_var(self.key),
                }
            }
        }
    }

    #[test]
    fn origin_waiter_reuses_the_completed_start_even_on_failure() {
        use std::future::Future;
        use std::task::{Context, Waker};

        let app = tauri::test::mock_app();
        let manager = CueMeshHostManager::new(app.handle().clone());
        for (mode, online, expected) in [
            ("inproc", true, Ok("http://127.0.0.1:49152")),
            ("external", false, Ok("http://127.0.0.1:49152")),
            ("failed", false, Err("readiness failed")),
        ] {
            let guard = manager.start_lock.try_lock().unwrap();
            manager.status_cache.lock().unwrap().mode = "starting".into();
            let mut origin = std::pin::pin!(manager.local_origin());
            let mut context = Context::from_waker(Waker::noop());
            assert!(origin.as_mut().poll(&mut context).is_pending());
            {
                let mut status = manager.status_cache.lock().unwrap();
                status.mode = mode.into();
                status.online = online;
                status.loopback_url = "http://127.0.0.1:49152".into();
                status.last_error = expected.err().map(String::from);
            }
            drop(guard);
            let resolved = std::task::Poll::Ready(expected.map(String::from).map_err(String::from));
            assert_eq!(origin.as_mut().poll(&mut context), resolved);

            // A later origin read does not queue behind an unrelated explicit start.
            let _guard = manager.start_lock.try_lock().unwrap();
            let mut cached = std::pin::pin!(manager.local_origin());
            assert_eq!(cached.as_mut().poll(&mut context), resolved);
        }
    }

    #[test]
    fn packaged_web_bundle_uses_a_separate_target_beside_unmanaged_files() {
        let root = tempfile::tempdir().unwrap();
        let custom = root.path().join("web-ui");
        fs::create_dir(&custom).unwrap();
        fs::write(custom.join("index.html"), b"custom").unwrap();
        let target = managed_web_target(root.path()).unwrap();
        assert_eq!(target, root.path().join("dcc-buddy-web-ui"));
        fs::create_dir(&target).unwrap();
        assert!(managed_web_target(root.path()).is_none());
        fs::write(target.join(".desktop-web-stamp"), "dcc-buddy-0.1.0-old").unwrap();
        assert_eq!(managed_web_target(root.path()).unwrap(), target);
        assert_eq!(fs::read(custom.join("index.html")).unwrap(), b"custom");
    }

    #[test]
    fn changed_web_chunks_invalidate_the_same_version_mobile_cache() {
        let first = vec!["assets/old.js".to_string(), "index.html".to_string()];
        let second = vec!["assets/new.js".to_string(), "index.html".to_string()];
        assert_ne!(web_asset_stamp(&first), web_asset_stamp(&second));
    }

    #[test]
    fn boots_embedded_cuemesh_serves_qr_wecom_relay_artifacts_and_toggles_lan_cleanly() {
        let _lock = TEST_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let reserve = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = reserve.local_addr().unwrap().port();
        drop(reserve);

        let temp_root = std::env::temp_dir().join(format!(
            "dcc-buddy-embedded-cuemesh-test-{}-{port}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&temp_root);
        let web_dir = temp_root.join("mock-web");
        fs::create_dir_all(&web_dir).unwrap();
        fs::write(
            web_dir.join("index.html"),
            "<!doctype html><html><title>DCC Buddy Mobile</title><body>ok</body></html>",
        )
        .unwrap();

        let _home_env = ScopedEnv::set("CUEMESH_HOME", &temp_root);
        let _port_env = ScopedEnv::set(CUEMESH_PORT_ENV, port.to_string());
        let _web_env = ScopedEnv::set("CUEMESH_WEB_DIR", &web_dir);

        let app = tauri::test::mock_app();
        let manager = Arc::new(CueMeshHostManager::new(app.handle().clone()));

        tauri::async_runtime::block_on(async {
            // 1. Cold start in loopback mode (127.0.0.1)
            let started = manager
                .start_or_adopt()
                .await
                .expect("embedded cuemesh failed to start");
            assert!(started.online);
            assert_eq!(started.mode, "inproc");
            assert!(!started.lan_enabled);
            assert!(!started.token_required);
            assert!(started.web_bundle_hosted);

            let run = temp_root.join("run");
            let record = run.join("cuemesh.endpoint.json");
            let lock = run.join("cuemesh.service.lock");
            let raw = fs::read(&record).unwrap();
            let mut stale: Value = serde_json::from_slice(&raw).unwrap();
            assert!(stale["instance_id"].is_string());
            let live = probe_http_client()
                .unwrap()
                .get(format!("{}/api/v1/runtime", started.loopback_url))
                .send()
                .await
                .unwrap()
                .json::<Value>()
                .await
                .unwrap();
            assert_eq!(stale["version"], live["version"]);
            assert!(cuemesh_lifecycle::is_held(&lock).unwrap());
            // No matching configured port, only a shared endpoint record.
            {
                let _dynamic = ScopedEnv::set(CUEMESH_PORT_ENV, "0");
                let adopter = CueMeshHostManager::new(app.handle().clone());
                assert_eq!(adopter.local_origin().await.unwrap(), started.loopback_url);
                let adopted = adopter.snapshot();
                assert!(adopted.online);
                assert_eq!(adopted.mode, "external");
                assert_eq!(adopted.port, port);
                assert!(adopter.set_lan_access(true).await.is_err());
                assert!(!load_desired_lan_mode(&temp_root));
                adopter.shutdown();
            }
            assert_eq!(fs::read(&record).unwrap(), raw);
            assert!(cuemesh_lifecycle::is_held(&lock).unwrap());
            // Stale endpoint on the same PID and port must not be adopted.
            stale["instance_id"] = json!("instance_previous");
            fs::write(&record, serde_json::to_vec(&stale).unwrap()).unwrap();
            let entry = crate::cuemesh::read_endpoint().unwrap();
            assert!(crate::cuemesh::probe_service(entry.bind, Some(&entry))
                .await
                .is_none());
            fs::write(&record, raw).unwrap();

            let client = reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .unwrap();
            let base = format!("http://127.0.0.1:{port}");

            // Personal Agent (`voxy-lead`) seeded
            let agents: Value = client
                .get(format!("{base}/api/v1/agents"))
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap();
            assert!(agents["agents"]
                .as_array()
                .unwrap()
                .iter()
                .any(|a| a["id"] == "voxy-lead" && a["can_chat"] == true));

            // Seeded desktop manifests must not disable real CLI discovery or
            // acquire duplicate agents from the automatic runtime defaults.
            for query in ["", "?refresh=true"] {
                let runtimes: Value = client
                    .get(format!("{base}/api/v1/runtimes{query}"))
                    .send()
                    .await
                    .unwrap()
                    .error_for_status()
                    .unwrap()
                    .json()
                    .await
                    .unwrap();
                assert!(runtimes["local_discovery"]["runtimes"].is_array());
                assert!(!runtimes["local_discovery"]["runtimes"]
                    .as_array()
                    .unwrap()
                    .is_empty());
                let rows = runtimes["runtimes"].as_array().unwrap();
                for id in [
                    "voxy-lead",
                    "dcc-main",
                    "codex",
                    "workbuddy-acp",
                    "workbuddy",
                ] {
                    assert_eq!(rows.iter().filter(|row| row["agent_id"] == id).count(), 1);
                }
                let code = rows
                    .iter()
                    .find(|row| row["agent_id"] == "workbuddy")
                    .unwrap();
                let acp = &code["entrypoints"]["acp"];
                assert_eq!(acp["protocol"], "acp");
                assert_eq!(acp["transport"], "command");
                assert_eq!(acp["controls"]["model"], "session_options");
                assert_eq!(acp["controls"]["effort"], "session_options");
            }

            // Mobile Network & QR Pairing
            let net: Value = client
                .get(format!("{base}/api/v1/web-auth/network"))
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap();
            assert_eq!(net["loopback_only"], true);
            assert_eq!(net["web_bundle_hosted"], true);

            // WeCom QR Scan Session & live probe route (CueMesh v0.12.0+)
            let wecom_begin = client
                .post(format!(
                    "{base}/api/v1/personal/voxy-lead/wecom/install/begin"
                ))
                .json(&json!({"bot_name": "Voxy Test"}))
                .send()
                .await
                .unwrap();
            assert!(wecom_begin.status().is_success());

            let wecom_probe = client
                .post(format!("{base}/api/v1/personal/voxy-lead/wecom/probe"))
                .json(&json!({"bot_id": "", "secret": ""}))
                .send()
                .await
                .unwrap();
            assert_ne!(wecom_probe.status(), reqwest::StatusCode::NOT_FOUND);

            // Personal WeChat (iLink) & Unified GitHub routes (CueMesh v0.12.0+)
            let wechat_list = client
                .get(format!(
                    "{base}/api/v1/personal/voxy-lead/wechat/installations"
                ))
                .send()
                .await
                .unwrap();
            assert!(wechat_list.status().is_success());

            let github_status = client
                .get(format!("{base}/api/v1/personal/voxy-lead/github/status"))
                .send()
                .await
                .unwrap();
            assert!(github_status.status().is_success());

            // 4G/5G Cloud Relay Status
            let relay_resp = client
                .get(format!("{base}/api/v1/relay/status"))
                .send()
                .await
                .unwrap();
            assert!(relay_resp.status().is_success());

            // Magpie Artifact Publish
            let art_resp = client
                .post(format!("{base}/api/v1/artifacts"))
                .json(&json!({
                    "title": "Embedded Smoke",
                    "html": "<!doctype html><h1>Hello</h1>"
                }))
                .send()
                .await
                .unwrap();
            assert_eq!(art_resp.status(), reqwest::StatusCode::CREATED);

            // 2. Toggle 1-Click LAN Wi-Fi QR Mode (`0.0.0.0:<port>` + auto Bearer token)
            let lan_status = manager
                .set_lan_access(true)
                .await
                .expect("failed enabling LAN mode");
            assert!(lan_status.online);
            assert!(lan_status.lan_enabled);
            assert!(lan_status.token_required);
            assert!(lan_status.bind.starts_with("0.0.0.0:"));

            // Unauthenticated LAN call must be rejected with 401
            let unauth = client
                .get(format!("{base}/api/v1/web-auth/network"))
                .send()
                .await
                .unwrap();
            assert_eq!(unauth.status(), reqwest::StatusCode::UNAUTHORIZED);

            // Internal Desktop loopback call gets the automatic hosted bearer token
            let internal_tok =
                hosted_bearer_for_loopback_url(&base).expect("missing hosted loopback token");
            assert!(hosted_bearer_for_loopback_url("http://192.168.1.10:7474").is_none());

            let pair_resp: Value = client
                .post(format!("{base}/api/v1/web-auth/pair"))
                .bearer_auth(&internal_tok)
                .json(&json!({"label": "iPhone Wi-Fi"}))
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap();
            assert_eq!(pair_resp["loopback_only"], false);
            let ticket = pair_resp["ticket"].as_str().unwrap();

            // Simulated Mobile QR scan redeems ticket without bearer token and receives mobile session cookie!
            let redeem = client
                .get(format!(
                    "{base}/api/v1/web-auth/pair/redeem?ticket={ticket}"
                ))
                .send()
                .await
                .unwrap();
            assert_eq!(redeem.status(), reqwest::StatusCode::SEE_OTHER);
            let set_cookie = redeem
                .headers()
                .get(reqwest::header::SET_COOKIE)
                .unwrap()
                .to_str()
                .unwrap()
                .to_string();
            assert!(set_cookie.contains("cuemesh-mobile="));

            // Bundled Web UI served on `/`
            let index_html = client
                .get(format!("{base}/?mobile=1"))
                .send()
                .await
                .unwrap()
                .text()
                .await
                .unwrap();
            assert!(index_html.contains("DCC Buddy Mobile"));
        });

        // 3. Shutdown releases listener cleanly
        manager.shutdown();
        assert!(!temp_root.join("run/cuemesh.endpoint.json").exists());
        assert!(!cuemesh_lifecycle::is_held(&temp_root.join("run/cuemesh.service.lock")).unwrap());
        let addr: SocketAddr = format!("127.0.0.1:{port}").parse().unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while TcpStream::connect_timeout(&addr, Duration::from_millis(80)).is_ok() {
            assert!(
                std::time::Instant::now() < deadline,
                "embedded CueMesh port still open after shutdown"
            );
            std::thread::sleep(Duration::from_millis(50));
        }

        let _ = fs::remove_dir_all(&temp_root);
    }

    #[test]
    #[cfg(unix)]
    fn seeding_does_not_modify_linked_or_dangling_manifests() {
        let home = tempfile::tempdir().unwrap();
        let dir = home.path().join("manifests");
        fs::create_dir(&dir).unwrap();
        let custom = home.path().join("custom.yaml");
        let legacy = "manifest: dcc-desktop-voxy-lead\nprotocol: claude-cli\n";
        fs::write(&custom, legacy).unwrap();
        let linked = dir.join("desktop-voxy-lead.cuemesh.yaml");
        std::os::unix::fs::symlink(&custom, &linked).unwrap();
        seed_default_desktop_manifests(&dir, "http://127.0.0.1:9765").unwrap();
        assert_eq!(fs::read_to_string(&custom).unwrap(), legacy);
        fs::remove_file(&custom).unwrap();
        seed_default_desktop_manifests(&dir, "http://127.0.0.1:9765").unwrap();
        assert!(linked.is_symlink());
        assert!(!custom.exists());
    }

    #[test]
    fn migrates_app_owned_claude_manifest_for_model_discovery_without_clobbering_user_edits() {
        let temp_root = std::env::temp_dir().join(format!(
            "dcc-desktop-claude-manifest-migrate-{}",
            Uuid::new_v4()
        ));
        fs::create_dir_all(&temp_root).unwrap();
        let target = temp_root.join("desktop-voxy-lead.cuemesh.yaml");
        let legacy = [
            "apiVersion: cuemesh.dev/v1",
            "kind: Team",
            "metadata:",
            "  manifest: dcc-desktop-voxy-lead",
            "agents:",
            "  - id: voxy-lead",
            "    type: claude",
            "    name: My Custom Voxy",
            "    entrypoints:",
            "      acp:",
            "        command: [claude]",
            "        cwd: env:CUEMESH_WORKSPACE",
            "        protocol: claude-cli",
            "        delegation_target: true",
            "",
        ]
        .join("\n");
        fs::write(&target, &legacy).unwrap();

        migrate_app_owned_claude_manifest(&target).unwrap();
        let migrated = fs::read_to_string(&target).unwrap();
        assert!(migrated.contains("name: My Custom Voxy"));
        assert!(migrated.contains("        protocol: claude-cli\n        discover_models: true\n"));

        // Idempotent on second run.
        migrate_app_owned_claude_manifest(&target).unwrap();
        let second = fs::read_to_string(&target).unwrap();
        assert_eq!(migrated, second);

        // Respects explicit user opt-out (`discover_models: false`).
        let opted_out = migrated.replace("discover_models: true", "discover_models: false");
        fs::write(&target, &opted_out).unwrap();
        migrate_app_owned_claude_manifest(&target).unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), opted_out);

        // Leaves non-app-owned manifests untouched.
        let custom = legacy.replace("dcc-desktop-voxy-lead", "studio-custom-team");
        fs::write(&target, &custom).unwrap();
        migrate_app_owned_claude_manifest(&target).unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), custom);

        let _ = fs::remove_dir_all(&temp_root);
    }

    #[test]
    fn binds_managed_absolute_entrypoints_when_native_missing() {
        let win_codex = r"C:\Users\demo\Dcc Buddy\managed\vx\0.9.38\codex.exe";
        let yaml = build_voxy_lead_manifest_with_lookup(
            "http://127.0.0.1:9765",
            |_| false,
            |id| (id == "codex").then(|| win_codex.to_string()),
        );
        assert!(yaml.contains(
            r#"command: ["C:\\Users\\demo\\Dcc Buddy\\managed\\vx\\0.9.38\\codex.exe", app-server]"#
        ));

        let native_wins = build_voxy_lead_manifest_with_lookup(
            "http://127.0.0.1:9765",
            |id| id == "claude",
            |id| (id == "codex").then(|| win_codex.to_string()),
        );
        assert!(native_wins.contains("command: [claude]"));
        assert!(native_wins.contains("discover_models: true"));

        let patched = apply_managed_command(
            TEMPLATE_CODEBUDDY,
            "[codebuddy, --acp]",
            Some(r"C:\Dcc Buddy\codebuddy.exe"),
            &["--acp"],
        );
        assert!(patched.contains(r#"command: ["C:\\Dcc Buddy\\codebuddy.exe", --acp]"#));
    }

    #[test]
    fn dcc_agent_manifest_requires_typed_gateway_call_arguments() {
        let yaml =
            build_voxy_lead_manifest_with_lookup("http://127.0.0.1:9765", |_| false, |_| None);
        assert!(yaml.contains("Gateway calls are typed"));
        assert!(yaml.contains("search or describe first"));
        assert!(yaml.contains("tool_slug"));
        assert!(yaml.contains("arguments"));
        assert!(yaml.contains("Never send a bare gateway call"));
    }
}
