use std::collections::VecDeque;
use std::env;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;

pub mod buddy;
mod lifecycle;

pub use buddy::{BuddySidecarManager, BuddySidecarStatus, BUDDY_SIDECAR};
use lifecycle::GatewayLifecycleGuard;

pub const GATEWAY_HOST: &str = "127.0.0.1";
pub const GATEWAY_PORT: u16 = 9_765;
pub const GATEWAY_PORT_ENV: &str = "DCC_MCP_GATEWAY_PORT";
pub const GATEWAY_MODE_ENV: &str = "DCC_MCP_DESKTOP_GATEWAY_MODE";
pub const GATEWAY_SIDECAR: &str = "dcc-mcp-server";
pub const INPROC_GATEWAY_BINARY: &str = "dcc-mcp-sdk";
pub const CLI_SIDECAR: &str = "dccmcp";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GatewayLaunchMode {
    InProcess,
    Sidecar,
}

impl GatewayLaunchMode {
    fn mode_label(self) -> &'static str {
        match self {
            Self::InProcess => "inproc",
            Self::Sidecar => "bundled",
        }
    }

    fn binary_label(self) -> &'static str {
        match self {
            Self::InProcess => INPROC_GATEWAY_BINARY,
            Self::Sidecar => GATEWAY_SIDECAR,
        }
    }
}

pub(super) const MAX_LOG_LINES: usize = 200;
pub(super) const READY_TIMEOUT: Duration = Duration::from_secs(15);
pub(super) const PROBE_TIMEOUT: Duration = Duration::from_millis(900);

#[derive(Debug, Clone)]
pub struct CliOutput {
    pub success: bool,
    pub stdout: String,
    pub stderr: String,
}

pub async fn run_cli<R: Runtime>(app: &AppHandle<R>, args: &[String]) -> Result<CliOutput, String> {
    let output = app
        .shell()
        .sidecar(CLI_SIDECAR)
        .map_err(|error| format!("bundled {CLI_SIDECAR} is not configured: {error}"))?
        .args(args)
        .env("DCC_MCP_CLI_AUTO_UPDATE", "false")
        .env("DCC_MCP_CLI_NO_UPDATE_MAINTENANCE", "true")
        .output()
        .await
        .map_err(|error| format!("failed to run {CLI_SIDECAR}: {error}"))?;
    Ok(CliOutput {
        success: output.status.success(),
        stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SidecarState {
    Stopped,
    Starting,
    Running,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SidecarStatus {
    pub state: SidecarState,
    pub mode: String,
    pub pid: Option<u32>,
    pub started_at: Option<String>,
    pub last_error: Option<String>,
    pub binary: String,
    pub host: String,
    pub port: u16,
    pub registry: GatewayRegistryStatus,
}

#[derive(Debug, Clone, Serialize)]
pub struct SidecarLog {
    pub timestamp: String,
    pub stream: String,
    pub message: String,
}

impl SidecarStatus {
    fn stopped() -> Self {
        Self::stopped_for(GATEWAY_HOST, GATEWAY_PORT)
    }

    fn stopped_for(host: &str, port: u16) -> Self {
        Self {
            state: SidecarState::Stopped,
            mode: "stopped".to_string(),
            pid: None,
            started_at: None,
            last_error: None,
            binary: GATEWAY_SIDECAR.to_string(),
            host: host.to_string(),
            port,
            registry: GatewayRegistryStatus::not_applicable(None),
        }
    }

    fn configuration_failed(error: String) -> Self {
        Self {
            state: SidecarState::Failed,
            mode: "configuration".to_string(),
            port: 0,
            last_error: Some(error),
            ..Self::stopped()
        }
    }

    fn failed_for(host: &str, port: u16, launch_mode: GatewayLaunchMode, error: String) -> Self {
        Self {
            state: SidecarState::Failed,
            mode: launch_mode.mode_label().to_string(),
            binary: launch_mode.binary_label().to_string(),
            last_error: Some(error),
            ..Self::stopped_for(host, port)
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GatewayRegistryState {
    NotApplicable,
    Pending,
    Confirmed,
    Mismatch,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct GatewayRegistryStatus {
    pub state: GatewayRegistryState,
    pub configured_dir: Option<String>,
    pub reported_pid: Option<u32>,
    pub reported_instance_id: Option<String>,
    pub registered_pid: Option<u32>,
    pub registered_instance_id: Option<String>,
    pub registered_sentinel_path: Option<String>,
    pub message: String,
}

impl GatewayRegistryStatus {
    fn not_applicable(configured_dir: Option<&Path>) -> Self {
        Self {
            state: GatewayRegistryState::NotApplicable,
            configured_dir: configured_dir.map(path_string),
            reported_pid: None,
            reported_instance_id: None,
            registered_pid: None,
            registered_instance_id: None,
            registered_sentinel_path: None,
            message: "No gateway listener is available for registry verification.".to_string(),
        }
    }

    fn pending(configured_dir: &Path) -> Self {
        Self {
            state: GatewayRegistryState::Pending,
            configured_dir: Some(path_string(configured_dir)),
            reported_pid: None,
            reported_instance_id: None,
            registered_pid: None,
            registered_instance_id: None,
            registered_sentinel_path: None,
            message: "Waiting for the gateway identity and registry entry.".to_string(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GatewayArguments {
    pub host: String,
    pub port: u16,
    pub remote_port: u16,
    pub registry_dir: PathBuf,
    pub launch_mode: GatewayLaunchMode,
}

impl GatewayArguments {
    pub fn for_app<R: Runtime>(app: &AppHandle<R>) -> Result<Self, String> {
        let registry_dir = match env::var_os("DCC_MCP_REGISTRY_DIR") {
            Some(value) => PathBuf::from(value),
            None => {
                let home_var = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
                let home = match env::var_os(home_var).filter(|value| !value.is_empty()) {
                    Some(value) => PathBuf::from(value),
                    None => app
                        .path()
                        .home_dir()
                        .map_err(|error| format!("failed to resolve user home: {error}"))?,
                };
                shared_registry_dir(home)?
            }
        };
        let port = configured_gateway_port()?;
        let launch_mode = configured_gateway_launch_mode()?;
        Ok(Self {
            host: GATEWAY_HOST.to_string(),
            port,
            remote_port: configured_remote_port(),
            registry_dir,
            launch_mode,
        })
    }

    pub fn to_command_args(&self) -> Vec<String> {
        vec![
            "gateway".to_string(),
            "--host".to_string(),
            self.host.clone(),
            "--port".to_string(),
            self.port.to_string(),
            "--remote-port".to_string(),
            self.remote_port.to_string(),
            "--registry-dir".to_string(),
            self.registry_dir.to_string_lossy().into_owned(),
            "--gateway-persist".to_string(),
            "--name".to_string(),
            "dcc-mcp-desktop".to_string(),
        ]
    }
}

fn shared_registry_dir(home: PathBuf) -> Result<PathBuf, String> {
    if !home.is_absolute() {
        return Err("user home must be absolute; set DCC_MCP_REGISTRY_DIR".to_string());
    }
    Ok(home.join(".dcc-mcp").join("registry-live"))
}

fn configured_remote_port() -> u16 {
    env::var("DCC_MCP_REMOTE_PORT")
        .ok()
        .and_then(|value| value.parse::<u16>().ok())
        .unwrap_or(0)
}

pub(crate) fn configured_gateway_launch_mode() -> Result<GatewayLaunchMode, String> {
    match env::var(GATEWAY_MODE_ENV) {
        Ok(value) => parse_gateway_launch_mode(Some(&value)),
        Err(env::VarError::NotPresent) => parse_gateway_launch_mode(None),
        Err(env::VarError::NotUnicode(_)) => {
            Err(format!("{GATEWAY_MODE_ENV} must be 'inproc' or 'sidecar'"))
        }
    }
}

fn parse_gateway_launch_mode(value: Option<&str>) -> Result<GatewayLaunchMode, String> {
    let Some(raw) = value.map(str::trim).filter(|raw| !raw.is_empty()) else {
        return Ok(GatewayLaunchMode::InProcess);
    };
    match raw.to_ascii_lowercase().as_str() {
        "inproc" | "in-process" | "in_process" | "embedded" => Ok(GatewayLaunchMode::InProcess),
        "sidecar" | "bundled" => Ok(GatewayLaunchMode::Sidecar),
        _ => Err(format!(
            "{GATEWAY_MODE_ENV} must be 'inproc' or 'sidecar', got '{raw}'"
        )),
    }
}

pub(crate) fn configured_gateway_port() -> Result<u16, String> {
    match env::var(GATEWAY_PORT_ENV) {
        Ok(value) => parse_gateway_port(Some(&value)),
        Err(env::VarError::NotPresent) => parse_gateway_port(None),
        Err(env::VarError::NotUnicode(_)) => Err(format!(
            "{GATEWAY_PORT_ENV} must contain a decimal TCP port from 1 to 65535"
        )),
    }
}

fn parse_gateway_port(value: Option<&str>) -> Result<u16, String> {
    let Some(value) = value else {
        return Ok(GATEWAY_PORT);
    };
    if value.is_empty() || !value.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(format!(
            "{GATEWAY_PORT_ENV} must contain a decimal TCP port from 1 to 65535"
        ));
    }
    value
        .parse::<u16>()
        .ok()
        .filter(|port| *port != 0)
        .ok_or_else(|| {
            format!("{GATEWAY_PORT_ENV} must contain a decimal TCP port from 1 to 65535")
        })
}

fn path_string(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

#[derive(Debug, Clone, Deserialize, Default)]
struct GatewayHealthPayload {
    #[serde(default)]
    ok: Option<bool>,
    #[serde(default)]
    service: Option<String>,
    #[serde(default)]
    version: Option<String>,
    #[serde(default)]
    gateway: Option<GatewayHealthRole>,
}

#[derive(Debug, Clone, Deserialize, Default)]
struct GatewayHealthRole {
    #[serde(default)]
    current: Option<GatewayHealthCurrent>,
}

#[derive(Debug, Clone, Deserialize, Default)]
struct GatewayHealthCurrent {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    pid: Option<u32>,
    #[serde(default)]
    host: Option<String>,
    #[serde(default)]
    port: Option<u16>,
    #[serde(default)]
    instance_id: Option<String>,
    #[serde(default)]
    version: Option<String>,
}

impl GatewayHealthPayload {
    fn describes_gateway(&self) -> bool {
        self.ok != Some(false)
            && (self.service.as_deref() == Some("dcc-mcp-gateway")
                || self
                    .gateway
                    .as_ref()
                    .and_then(|value| value.current.as_ref())
                    .is_some())
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct GatewayIdentity {
    name: Option<String>,
    pid: u32,
    host: Option<String>,
    port: Option<u16>,
    instance_id: String,
    version: Option<String>,
}

impl GatewayHealthCurrent {
    fn identity(&self) -> Option<GatewayIdentity> {
        let instance_id = self.instance_id.as_deref()?.trim();
        if instance_id.is_empty() {
            return None;
        }
        Some(GatewayIdentity {
            name: self.name.clone(),
            pid: self.pid?,
            host: self.host.clone(),
            port: self.port,
            instance_id: instance_id.to_string(),
            version: self.version.clone(),
        })
    }
}

#[derive(Debug, Clone, Deserialize)]
struct GatewayRegistryRow {
    dcc_type: String,
    instance_id: String,
    #[serde(default)]
    port: Option<u16>,
    #[serde(default)]
    pid: Option<u32>,
    #[serde(default)]
    sentinel_path: Option<PathBuf>,
}

#[derive(Debug, Clone)]
struct GatewayObservation {
    listener_present: bool,
    version: Option<String>,
    identity: Option<GatewayIdentity>,
    registry: GatewayRegistryStatus,
}

impl GatewayObservation {
    fn unreachable(configured_dir: &Path) -> Self {
        Self {
            listener_present: false,
            version: None,
            identity: None,
            registry: GatewayRegistryStatus::not_applicable(Some(configured_dir)),
        }
    }

    fn health(&self) -> GatewayHealth {
        if !self.listener_present {
            return GatewayHealth::offline();
        }
        let verified = self.registry.state == GatewayRegistryState::Confirmed;
        GatewayHealth {
            reachable: true,
            verified,
            status: if verified { "ok" } else { "unverified" }.to_string(),
            version: self
                .identity
                .as_ref()
                .and_then(|identity| identity.version.clone())
                .or_else(|| self.version.clone()),
            pid: self.identity.as_ref().map(|identity| identity.pid),
            instance_id: self
                .identity
                .as_ref()
                .map(|identity| identity.instance_id.clone()),
        }
    }
}

fn observe_gateway(args: &GatewayArguments) -> GatewayObservation {
    if !gateway_is_reachable_on(&args.host, args.port) {
        return GatewayObservation::unreachable(&args.registry_dir);
    }

    let client = match Client::builder()
        .connect_timeout(PROBE_TIMEOUT)
        .timeout(PROBE_TIMEOUT)
        .build()
    {
        Ok(client) => client,
        Err(error) => {
            return unverified_observation(
                &args.registry_dir,
                None,
                format!("Gateway HTTP probe could not be created: {error}"),
            );
        }
    };

    let base_url = format!("http://{}:{}", args.host, args.port);
    let mut root_version = None;
    let mut last_error = None;
    for path in ["/admin/api/health", "/v1/debug/health"] {
        match fetch_gateway_health(&client, &format!("{base_url}{path}")) {
            Ok(payload) if payload.describes_gateway() => {
                root_version = root_version.or_else(|| payload.version.clone());
                if let Some(mut identity) = payload
                    .gateway
                    .as_ref()
                    .and_then(|role| role.current.as_ref())
                    .and_then(GatewayHealthCurrent::identity)
                {
                    identity.host.get_or_insert_with(|| args.host.clone());
                    identity.port.get_or_insert(args.port);
                    if identity.host.as_deref() != Some(args.host.as_str())
                        || identity.port != Some(args.port)
                    {
                        last_error = Some(format!(
                            "{path} reported endpoint {}:{}, expected {}:{}",
                            identity.host.as_deref().unwrap_or("unknown"),
                            identity
                                .port
                                .map(|port| port.to_string())
                                .unwrap_or_else(|| "unknown".to_string()),
                            args.host,
                            args.port
                        ));
                        continue;
                    }
                    let registry = verify_registry(&args.registry_dir, &identity);
                    return GatewayObservation {
                        listener_present: true,
                        version: identity.version.clone().or(root_version),
                        identity: Some(identity),
                        registry,
                    };
                }
                last_error = Some(format!(
                    "{path} responded, but did not expose both gateway.current.pid and gateway.current.instance_id"
                ));
            }
            Ok(_) => {
                last_error = Some(format!(
                    "{path} returned JSON without gateway identity fields"
                ));
            }
            Err(error) => last_error = Some(format!("{path}: {error}")),
        }
    }

    if let Ok(payload) = fetch_gateway_health(&client, &format!("{base_url}/health")) {
        if payload.describes_gateway() {
            root_version = root_version.or_else(|| payload.version.clone());
        }
    }

    unverified_observation(
        &args.registry_dir,
        root_version,
        last_error.unwrap_or_else(|| {
            "The listener did not expose a recognized dcc-mcp gateway identity contract".to_string()
        }),
    )
}

fn fetch_gateway_health(client: &Client, url: &str) -> Result<GatewayHealthPayload, String> {
    let response = client
        .get(url)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        return Err(format!("HTTP {}", response.status()));
    }
    response.json().map_err(|error| error.to_string())
}

fn unverified_observation(
    configured_dir: &Path,
    version: Option<String>,
    detail: String,
) -> GatewayObservation {
    GatewayObservation {
        listener_present: true,
        version,
        identity: None,
        registry: GatewayRegistryStatus {
            state: GatewayRegistryState::Unknown,
            configured_dir: Some(path_string(configured_dir)),
            reported_pid: None,
            reported_instance_id: None,
            registered_pid: None,
            registered_instance_id: None,
            registered_sentinel_path: None,
            message: format!(
                "Gateway identity could not be verified against {}: {detail}",
                path_string(configured_dir)
            ),
        },
    }
}

fn verify_registry(configured_dir: &Path, identity: &GatewayIdentity) -> GatewayRegistryStatus {
    let services_path = configured_dir.join("services.json");
    let rows = match std::fs::read_to_string(&services_path) {
        Ok(contents) => match serde_json::from_str::<Vec<GatewayRegistryRow>>(&contents) {
            Ok(rows) => rows,
            Err(error) => {
                return registry_unknown(
                    configured_dir,
                    identity,
                    format!(
                        "Gateway registration file {} is not valid JSON: {error}",
                        path_string(&services_path)
                    ),
                );
            }
        },
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Vec::new(),
        Err(error) => {
            return registry_unknown(
                configured_dir,
                identity,
                format!(
                    "Gateway registration file {} could not be read: {error}",
                    path_string(&services_path)
                ),
            );
        }
    };

    let candidate = rows.iter().find(|row| {
        row.dcc_type == "__gateway__" && identity.port.is_none_or(|port| row.port == Some(port))
    });
    let matching = rows.iter().find(|row| {
        row.dcc_type == "__gateway__"
            && row.pid == Some(identity.pid)
            && row.instance_id == identity.instance_id
            && identity.port.is_none_or(|port| row.port == Some(port))
    });

    if let Some(row) = matching {
        if let Some(sentinel_path) = row.sentinel_path.as_deref() {
            if sentinel_is_outside_registry(configured_dir, sentinel_path) {
                return registry_unknown(
                    configured_dir,
                    identity,
                    format!(
                        "Gateway sentinel {} is outside configured registry directory {}",
                        path_string(sentinel_path),
                        path_string(configured_dir)
                    ),
                );
            }
        }
        return GatewayRegistryStatus {
            state: GatewayRegistryState::Confirmed,
            configured_dir: Some(path_string(configured_dir)),
            reported_pid: Some(identity.pid),
            reported_instance_id: Some(identity.instance_id.clone()),
            registered_pid: row.pid,
            registered_instance_id: Some(row.instance_id.clone()),
            registered_sentinel_path: row.sentinel_path.as_deref().map(path_string),
            message: format!(
                "Gateway PID {} and instance {} match the registration in {}.",
                identity.pid,
                identity.instance_id,
                path_string(configured_dir)
            ),
        };
    }

    GatewayRegistryStatus {
        state: GatewayRegistryState::Mismatch,
        configured_dir: Some(path_string(configured_dir)),
        reported_pid: Some(identity.pid),
        reported_instance_id: Some(identity.instance_id.clone()),
        registered_pid: candidate.and_then(|row| row.pid),
        registered_instance_id: candidate.map(|row| row.instance_id.clone()),
        registered_sentinel_path: candidate
            .and_then(|row| row.sentinel_path.as_deref())
            .map(path_string),
        message: format!(
            "Gateway at {}:{} reports PID {} / instance {}, but that gateway is not registered in {}. Desktop did not reuse or stop it.",
            identity.host.as_deref().unwrap_or(GATEWAY_HOST),
            identity.port.unwrap_or(GATEWAY_PORT),
            identity.pid,
            identity.instance_id,
            path_string(configured_dir)
        ),
    }
}

fn registry_unknown(
    configured_dir: &Path,
    identity: &GatewayIdentity,
    message: String,
) -> GatewayRegistryStatus {
    GatewayRegistryStatus {
        state: GatewayRegistryState::Unknown,
        configured_dir: Some(path_string(configured_dir)),
        reported_pid: Some(identity.pid),
        reported_instance_id: Some(identity.instance_id.clone()),
        registered_pid: None,
        registered_instance_id: None,
        registered_sentinel_path: None,
        message,
    }
}

fn sentinel_is_outside_registry(configured_dir: &Path, sentinel_path: &Path) -> bool {
    let (Ok(configured_dir), Ok(sentinel_path)) = (
        std::fs::canonicalize(configured_dir),
        std::fs::canonicalize(sentinel_path),
    ) else {
        return false;
    };
    !sentinel_path.starts_with(configured_dir)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct GatewayHealth {
    pub reachable: bool,
    pub verified: bool,
    pub status: String,
    pub version: Option<String>,
    pub pid: Option<u32>,
    pub instance_id: Option<String>,
}

impl GatewayHealth {
    fn offline() -> Self {
        Self {
            reachable: false,
            verified: false,
            status: "offline".to_string(),
            version: None,
            pid: None,
            instance_id: None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct GatewayInspection {
    pub status: SidecarStatus,
    pub health: GatewayHealth,
}

#[derive(Debug, Clone, Copy)]
pub struct GatewayLauncher;

impl GatewayLauncher {
    fn executable_path(command: &str) -> Result<PathBuf, String> {
        executable_path(command)
    }

    fn spawn<R: Runtime>(
        app: &AppHandle<R>,
        args: &GatewayArguments,
    ) -> Result<(CommandChild, u32, GatewayLifecycleGuard), String> {
        let command_args = args.to_command_args();
        let expected_executable = Self::executable_path(GATEWAY_SIDECAR)?;
        let spawn_started_at = SystemTime::now();
        let (receiver, child) = app
            .shell()
            .sidecar(GATEWAY_SIDECAR)
            .map_err(|error| format!("gateway sidecar is not configured: {error}"))?
            .args(&command_args)
            .set_process_group(true)
            .kill_on_drop(true)
            .spawn()
            .map_err(|error| format!("failed to start gateway sidecar: {error}"))?;
        let spawn_finished_at = SystemTime::now();
        let pid = child.pid();
        let lifecycle = match GatewayLifecycleGuard::attach(
            pid,
            &expected_executable,
            spawn_started_at,
            spawn_finished_at,
        ) {
            Ok(lifecycle) => lifecycle,
            Err(attach_error) => {
                // CommandChild::kill waits for the direct child after terminating its shell job.
                let cleanup_error = child.kill().err();
                return Err(match cleanup_error {
                    Some(cleanup_error) => format!(
                        "failed to bind gateway sidecar to its Desktop lifecycle: {attach_error}; cleanup of PID {pid} also failed: {cleanup_error}"
                    ),
                    None => format!(
                        "failed to bind gateway sidecar to its Desktop lifecycle: {attach_error}; the newly spawned PID {pid} was terminated"
                    ),
                });
            }
        };
        let app_for_logs = app.clone();
        let (tx, mut rx) = tauri::async_runtime::channel(64);
        tauri::async_runtime::spawn(async move {
            while let Some(event) = rx.recv().await {
                let entry = match event {
                    CommandEvent::Stdout(bytes) | CommandEvent::Stderr(bytes) => Some((
                        "gateway".to_string(),
                        String::from_utf8_lossy(&bytes).trim_end().to_string(),
                    )),
                    CommandEvent::Terminated(payload) => Some((
                        "gateway".to_string(),
                        format!("gateway process exited: {payload:?}"),
                    )),
                    CommandEvent::Error(error) => Some((
                        "gateway".to_string(),
                        format!("gateway process error: {error}"),
                    )),
                    _ => None,
                };
                if let Some((stream, message)) = entry {
                    let log = SidecarLog {
                        timestamp: timestamp(),
                        stream,
                        message,
                    };
                    let manager = app_for_logs.state::<Arc<SidecarManager<R>>>();
                    let mut state = lock(&manager.state);
                    state.logs.push_back(log.clone());
                    while state.logs.len() > MAX_LOG_LINES {
                        state.logs.pop_front();
                    }
                    let _ = app_for_logs.emit("gateway://log", &log);
                }
            }
        });
        tauri::async_runtime::spawn(async move {
            let mut receiver = receiver;
            while let Some(event) = receiver.recv().await {
                let is_terminal =
                    matches!(event, CommandEvent::Terminated(_) | CommandEvent::Error(_));
                if tx.send(event).await.is_err() || is_terminal {
                    break;
                }
            }
        });
        Ok((child, pid, lifecycle))
    }
}

enum InprocStartOutcome {
    Hosted(OwnedInprocGateway),
    AttachedExisting(GatewayObservation),
}

struct OwnedInprocGateway {
    gateway_abort: Option<tokio::task::AbortHandle>,
    challenger_abort: Option<tokio::task::AbortHandle>,
    listener_aborts: Vec<tokio::task::AbortHandle>,
    supervisor: Option<tokio::task::JoinHandle<()>>,
    sentinel_key: Option<dcc_mcp_sdk::transport::discovery::types::ServiceKey>,
    registry: Arc<dcc_mcp_sdk::transport::discovery::file_registry::FileRegistry>,
}

impl OwnedInprocGateway {
    fn start(
        args: &GatewayArguments,
        shutting_down: &AtomicBool,
    ) -> Result<InprocStartOutcome, String> {
        let deadline = Instant::now() + READY_TIMEOUT;
        loop {
            if shutting_down.load(Ordering::Acquire) {
                return Err("Desktop is shutting down".to_string());
            }
            match Self::try_start_once(args)? {
                Some(hosted) => return Ok(InprocStartOutcome::Hosted(hosted)),
                None => {
                    let observation = observe_gateway(args);
                    if observation.listener_present {
                        return Ok(InprocStartOutcome::AttachedExisting(observation));
                    }
                    if Instant::now() >= deadline {
                        return Err(format!(
                            "in-process gateway could not bind or attach on {}:{}",
                            args.host, args.port
                        ));
                    }
                    std::thread::sleep(Duration::from_millis(250));
                }
            }
        }
    }

    fn try_start_once(args: &GatewayArguments) -> Result<Option<Self>, String> {
        let config = dcc_mcp_gateway::GatewayConfig {
            host: args.host.clone(),
            gateway_port: args.port,
            remote_gateway_port: args.remote_port,
            server_name: "dcc-mcp-gateway".to_string(),
            gateway_name: Some("dcc-mcp-desktop".to_string()),
            registry_dir: Some(args.registry_dir.clone()),
            adapter_dcc: Some("gateway".to_string()),
            admin_enabled: true,
            admin_path: "/admin".to_string(),
            gateway_persist: true,
            gateway_idle_timeout_secs: 0,
            ..dcc_mcp_gateway::GatewayConfig::default()
        };
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        tauri::async_runtime::spawn(async move {
            let result = async move {
                let runner = dcc_mcp_gateway::GatewayRunner::new(config)
                    .map_err(|error| format!("failed to initialize in-process gateway: {error}"))?;
                let outcome = runner
                    .run_election()
                    .await
                    .map_err(|error| format!("failed to start in-process gateway: {error}"))?;
                if outcome.is_gateway {
                    Ok(Some(Self {
                        gateway_abort: outcome.gateway_abort,
                        challenger_abort: outcome.challenger_abort,
                        listener_aborts: outcome.listener_aborts,
                        supervisor: outcome.gateway_supervisor,
                        sentinel_key: outcome.sentinel_key,
                        registry: runner.registry,
                    }))
                } else {
                    for abort in outcome.listener_aborts {
                        abort.abort();
                    }
                    if let Some(abort) = outcome.gateway_abort {
                        abort.abort();
                    }
                    if let Some(abort) = outcome.challenger_abort {
                        abort.abort();
                    }
                    if let Some(key) = outcome.sentinel_key {
                        let _ = runner.registry.deregister(&key);
                    }
                    Ok(None)
                }
            }
            .await;
            let _ = tx.send(result);
        });
        rx.recv_timeout(READY_TIMEOUT)
            .map_err(|error| format!("in-process gateway startup timed out: {error}"))?
    }

    fn shutdown(mut self, host: &str, port: u16) -> Result<(), String> {
        let mut errors = Vec::new();
        for abort in self.listener_aborts.drain(..) {
            abort.abort();
        }
        if let Some(abort) = self.gateway_abort.take() {
            abort.abort();
        }
        if let Some(abort) = self.challenger_abort.take() {
            abort.abort();
        }
        if let Some(key) = self.sentinel_key.take() {
            if let Err(error) = self.registry.deregister(&key) {
                errors.push(format!(
                    "failed to deregister in-process gateway sentinel: {error}"
                ));
            }
        }
        if let Some(supervisor) = self.supervisor.take() {
            let (tx, rx) = std::sync::mpsc::sync_channel(1);
            tauri::async_runtime::spawn(async move {
                let _ = tokio::time::timeout(Duration::from_secs(2), supervisor).await;
                let _ = tx.send(());
            });
            let _ = rx.recv_timeout(Duration::from_secs(3));
        }
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline && gateway_port_open_fast(host, port) {
            std::thread::sleep(Duration::from_millis(25));
        }
        if gateway_port_open_fast(host, port) {
            errors.push(format!(
                "in-process gateway listener on {host}:{port} remained open after shutdown"
            ));
        }
        if errors.is_empty() {
            Ok(())
        } else {
            Err(errors.join("; "))
        }
    }
}

impl Drop for OwnedInprocGateway {
    fn drop(&mut self) {
        for abort in self.listener_aborts.drain(..) {
            abort.abort();
        }
        if let Some(abort) = self.gateway_abort.take() {
            abort.abort();
        }
        if let Some(abort) = self.challenger_abort.take() {
            abort.abort();
        }
        if let Some(key) = self.sentinel_key.take() {
            let _ = self.registry.deregister(&key);
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum GatewayGuardianAction {
    Noop,
    /// Our in-process gateway yielded to a higher-version external gateway;
    /// release our finished handle without touching the new listener and adopt it.
    AdoptExternal,
    /// No gateway is listening (either an adopted external gateway exited or our
    /// in-process gateway stopped unexpectedly); start in-process gateway to protect
    /// service continuity.
    RecoverInproc,
}

fn plan_gateway_guardian_action(
    user_stopped: bool,
    has_owned_inproc: bool,
    inproc_supervisor_finished: bool,
    has_owned_child: bool,
    current_mode: &str,
    listener_present: bool,
) -> GatewayGuardianAction {
    if user_stopped || has_owned_child {
        return GatewayGuardianAction::Noop;
    }
    if has_owned_inproc {
        if !inproc_supervisor_finished {
            return GatewayGuardianAction::Noop;
        }
        return if listener_present {
            GatewayGuardianAction::AdoptExternal
        } else {
            GatewayGuardianAction::RecoverInproc
        };
    }
    if current_mode == "external" && !listener_present {
        return GatewayGuardianAction::RecoverInproc;
    }
    GatewayGuardianAction::Noop
}

struct RuntimeState {
    status: SidecarStatus,
    inproc: Option<OwnedInprocGateway>,
    child: Option<CommandChild>,
    lifecycle: Option<GatewayLifecycleGuard>,
    logs: VecDeque<SidecarLog>,
}

pub struct SidecarManager<R: Runtime> {
    app: AppHandle<R>,
    state: Arc<Mutex<RuntimeState>>,
    lifecycle: Mutex<()>,
    shutting_down: AtomicBool,
    user_stopped: AtomicBool,
    guardian_started: AtomicBool,
}

impl<R: Runtime> SidecarManager<R> {
    pub fn new(app: AppHandle<R>) -> Self {
        Self {
            app,
            lifecycle: Mutex::new(()),
            shutting_down: AtomicBool::new(false),
            user_stopped: AtomicBool::new(false),
            guardian_started: AtomicBool::new(false),
            state: Arc::new(Mutex::new(RuntimeState {
                status: SidecarStatus::stopped(),
                inproc: None,
                child: None,
                lifecycle: None,
                logs: VecDeque::new(),
            })),
        }
    }

    /// Start the background continuity guardian once.
    ///
    /// - If a higher-version external Gateway evicts our in-process Gateway, we
    ///   yield cleanly and adopt the external Gateway without interrupting it.
    /// - When an adopted external Gateway later exits, we protectively start our
    ///   in-process Gateway so DCC hosts and CueMesh never lose service continuity.
    pub fn ensure_guardian(self: &Arc<Self>) {
        if self.guardian_started.swap(true, Ordering::AcqRel) {
            return;
        }
        let manager = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(4));
            interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            // Skip immediate first tick so startup completes before probing.
            interval.tick().await;
            loop {
                interval.tick().await;
                if manager.shutting_down.load(Ordering::Acquire) {
                    break;
                }
                let manager_for_tick = Arc::clone(&manager);
                let _ = tauri::async_runtime::spawn_blocking(move || {
                    manager_for_tick.guardian_tick();
                })
                .await;
            }
        });
    }

    fn guardian_tick(&self) {
        if self.shutting_down.load(Ordering::Acquire)
            || self.user_stopped.load(Ordering::Acquire)
        {
            return;
        }
        let Ok(_guard) = self.lifecycle.try_lock() else {
            return;
        };
        let Ok(args) = GatewayArguments::for_app(&self.app) else {
            return;
        };
        if args.launch_mode != GatewayLaunchMode::InProcess {
            return;
        }

        let (has_inproc, inproc_finished, has_child, current_mode) = {
            let state = lock(&self.state);
            let finished = state
                .inproc
                .as_ref()
                .and_then(|g| g.supervisor.as_ref())
                .is_some_and(|handle| handle.is_finished());
            (
                state.inproc.is_some(),
                finished,
                state.child.is_some(),
                state.status.mode.clone(),
            )
        };

        let should_probe = (has_inproc && inproc_finished) || current_mode == "external";
        if !should_probe {
            return;
        }

        let observation = observe_gateway(&args);
        let action = plan_gateway_guardian_action(
            self.user_stopped.load(Ordering::Acquire),
            has_inproc,
            inproc_finished,
            has_child,
            &current_mode,
            observation.listener_present,
        );

        match action {
            GatewayGuardianAction::Noop => {}
            GatewayGuardianAction::AdoptExternal => {
                self.push_log(
                    "gateway",
                    "in-process gateway yielded to external gateway; adopting external instance",
                );
                let mut state = lock(&self.state);
                // Drop our yielded handle without shutting down the external listener.
                let _ = state.inproc.take();
                state.status = if observation.registry.state == GatewayRegistryState::Confirmed {
                    external_status(&observation, &args)
                } else {
                    unverified_external_status(&observation, &args)
                };
                emit_status(&self.app, &state.status);
            }
            GatewayGuardianAction::RecoverInproc => {
                self.push_log(
                    "gateway",
                    "external or previous gateway is no longer listening; recovering in-process gateway",
                );
                {
                    let mut state = lock(&self.state);
                    let _ = state.inproc.take();
                }
                let _ = self.start_inproc(&args);
            }
        }
    }

    pub fn logs(&self) -> Vec<SidecarLog> {
        lock(&self.state).logs.iter().cloned().collect()
    }

    fn push_log(&self, stream: &str, message: impl Into<String>) {
        let log = SidecarLog {
            timestamp: timestamp(),
            stream: stream.to_string(),
            message: message.into(),
        };
        let mut state = lock(&self.state);
        state.logs.push_back(log.clone());
        while state.logs.len() > MAX_LOG_LINES {
            state.logs.pop_front();
        }
        drop(state);
        let _ = self.app.emit("gateway://log", &log);
    }

    pub fn inspect(&self) -> GatewayInspection {
        let _lifecycle = lock(&self.lifecycle);
        let args = match GatewayArguments::for_app(&self.app) {
            Ok(args) => args,
            Err(error) => return self.configuration_failure(error),
        };
        let observation = observe_gateway(&args);

        let status = {
            let mut state = lock(&self.state);
            let previous = state.status.clone();
            if state.inproc.is_some() || state.child.is_some() {
                state.status.registry = observation.registry.clone();
                if observation.registry.state == GatewayRegistryState::Confirmed {
                    state.status.state = SidecarState::Running;
                    state.status.last_error = None;
                } else if state.status.state == SidecarState::Running {
                    state.status.state = SidecarState::Failed;
                    state.status.last_error = Some(observation.registry.message.clone());
                }
            } else if observation.registry.state == GatewayRegistryState::Confirmed {
                state.status = external_status(&observation, &args);
            } else if observation.listener_present {
                state.status = unverified_external_status(&observation, &args);
            } else if state.status.state == SidecarState::Failed {
                state.status.registry = observation.registry.clone();
            } else {
                state.status = SidecarStatus::stopped_for(&args.host, args.port);
                state.status.registry = observation.registry.clone();
            }
            if state.status != previous {
                emit_status(&self.app, &state.status);
            }
            state.status.clone()
        };

        GatewayInspection {
            status,
            health: observation.health(),
        }
    }

    pub fn start(&self) -> Result<SidecarStatus, String> {
        self.user_stopped.store(false, Ordering::Release);
        let _lifecycle = lock(&self.lifecycle);
        self.start_inner()
    }

    fn start_inner(&self) -> Result<SidecarStatus, String> {
        if self.shutting_down.load(Ordering::Acquire) {
            return Err("Desktop is shutting down".to_string());
        }
        let args = match GatewayArguments::for_app(&self.app) {
            Ok(args) => args,
            Err(error) => return self.fail_configuration(error),
        };
        let observation = observe_gateway(&args);
        if observation.listener_present {
            let mut state = lock(&self.state);
            if state.inproc.is_some() || state.child.is_some() {
                return Ok(state.status.clone());
            }
            state.status = if observation.registry.state == GatewayRegistryState::Confirmed {
                external_status(&observation, &args)
            } else {
                unverified_external_status(&observation, &args)
            };
            emit_status(&self.app, &state.status);
            return Ok(state.status.clone());
        }

        let (stale_inproc, stale_child, stale_lifecycle) = {
            let mut state = lock(&self.state);
            let inproc = state.inproc.take();
            let child = state.child.take();
            let lifecycle = state.lifecycle.take();
            state.status = SidecarStatus {
                state: SidecarState::Starting,
                mode: args.launch_mode.mode_label().to_string(),
                binary: args.launch_mode.binary_label().to_string(),
                registry: GatewayRegistryStatus::pending(&args.registry_dir),
                ..SidecarStatus::stopped_for(&args.host, args.port)
            };
            emit_status(&self.app, &state.status);
            (inproc, child, lifecycle)
        };
        if let Some(inproc) = stale_inproc {
            if let Err(error) = inproc.shutdown(&args.host, args.port) {
                return self.fail(
                    &args,
                    format!("stale in-process gateway could not be stopped: {error}"),
                );
            }
        }
        if stale_child.is_some() || stale_lifecycle.is_some() {
            if let Err(error) = terminate_owned_processes(stale_child, stale_lifecycle, true) {
                return self.fail(
                    &args,
                    format!("stale owned gateway could not be terminated: {error}"),
                );
            }
        }

        if let Err(error) = std::fs::create_dir_all(&args.registry_dir) {
            return self.fail(
                &args,
                format!("failed to create gateway registry directory: {error}"),
            );
        }

        match args.launch_mode {
            GatewayLaunchMode::InProcess => self.start_inproc(&args),
            GatewayLaunchMode::Sidecar => self.start_sidecar(&args),
        }
    }

    fn start_inproc(&self, args: &GatewayArguments) -> Result<SidecarStatus, String> {
        self.push_log(
            "gateway",
            format!(
                "starting in-process gateway via dcc-mcp-sdk on {}:{}",
                args.host, args.port
            ),
        );
        match OwnedInprocGateway::start(args, &self.shutting_down) {
            Ok(InprocStartOutcome::Hosted(inproc)) => {
                {
                    let mut state = lock(&self.state);
                    state.inproc = Some(inproc);
                    state.status.pid = Some(std::process::id());
                    state.status.started_at = Some(timestamp());
                    state.status.last_error = None;
                    emit_status(&self.app, &state.status);
                }
                self.finish_owned_startup(args)
            }
            Ok(InprocStartOutcome::AttachedExisting(observation)) => {
                let mut state = lock(&self.state);
                state.status = if observation.registry.state == GatewayRegistryState::Confirmed {
                    external_status(&observation, args)
                } else {
                    unverified_external_status(&observation, args)
                };
                emit_status(&self.app, &state.status);
                Ok(state.status.clone())
            }
            Err(error) => self.fail(args, error),
        }
    }

    fn start_sidecar(&self, args: &GatewayArguments) -> Result<SidecarStatus, String> {
        let (child, pid, lifecycle) = match GatewayLauncher::spawn(&self.app, args) {
            Ok(result) => result,
            Err(error) => return self.fail(args, error),
        };

        {
            let mut state = lock(&self.state);
            state.child = Some(child);
            state.lifecycle = Some(lifecycle);
            state.status.pid = Some(pid);
            state.status.started_at = Some(timestamp());
            state.status.last_error = None;
            emit_status(&self.app, &state.status);
        }

        self.finish_owned_startup(args)
    }

    fn finish_owned_startup(&self, args: &GatewayArguments) -> Result<SidecarStatus, String> {
        match wait_until_ready(READY_TIMEOUT, &self.shutting_down, args) {
            Ok(observation) => {
                if args.launch_mode == GatewayLaunchMode::InProcess {
                    self.push_log(
                        "gateway",
                        format!("in-process gateway ready on {}:{}", args.host, args.port),
                    );
                }
                let mut state = lock(&self.state);
                state.status.state = SidecarState::Running;
                state.status.registry = observation.registry;
                state.status.last_error = None;
                emit_status(&self.app, &state.status);
                Ok(state.status.clone())
            }
            Err(error) => {
                let cleanup = self.stop_inner();
                if let Some(cleanup_error) = cleanup.last_error {
                    return self.fail(
                        args,
                        format!("{error}; owned gateway cleanup also failed: {cleanup_error}"),
                    );
                }
                self.fail(args, error)
            }
        }
    }

    pub fn stop(&self) -> SidecarStatus {
        self.user_stopped.store(true, Ordering::Release);
        let _lifecycle = lock(&self.lifecycle);
        self.stop_inner()
    }

    pub fn shutdown(&self) -> SidecarStatus {
        self.shutting_down.store(true, Ordering::Release);
        self.stop()
    }

    fn stop_inner(&self) -> SidecarStatus {
        let args = GatewayArguments::for_app(&self.app);
        let stopped = args
            .as_ref()
            .map(|args| SidecarStatus::stopped_for(&args.host, args.port))
            .unwrap_or_else(|error| SidecarStatus::configuration_failed(error.clone()));
        let (inproc, child, lifecycle, previous_mode, previous_binary) = {
            let mut state = lock(&self.state);
            (
                state.inproc.take(),
                state.child.take(),
                state.lifecycle.take(),
                state.status.mode.clone(),
                state.status.binary.clone(),
            )
        };
        let host = args
            .as_ref()
            .map(|item| item.host.as_str())
            .unwrap_or(GATEWAY_HOST);
        let port = args.as_ref().map(|item| item.port).unwrap_or(GATEWAY_PORT);
        let had_inproc = inproc.is_some();
        let inproc_result = match inproc {
            Some(handle) => handle.shutdown(host, port),
            None => Ok(()),
        };
        let sidecar_result = terminate_owned_processes(child, lifecycle, true);
        if had_inproc && inproc_result.is_ok() {
            self.push_log("gateway", "in-process gateway stopped");
        }
        let cleanup_error = match (inproc_result, sidecar_result) {
            (Err(inproc_err), Err(sidecar_err)) => Some(format!("{inproc_err}; {sidecar_err}")),
            (Err(inproc_err), Ok(())) => Some(inproc_err),
            (Ok(()), Err(sidecar_err)) => Some(sidecar_err),
            (Ok(()), Ok(())) => None,
        };
        let mut state = lock(&self.state);
        state.status = match cleanup_error {
            None => stopped,
            Some(error) => SidecarStatus {
                state: SidecarState::Failed,
                mode: if previous_mode == "stopped" {
                    "inproc".to_string()
                } else {
                    previous_mode
                },
                binary: previous_binary,
                last_error: Some(format!("owned gateway cleanup failed: {error}")),
                ..stopped
            },
        };
        emit_status(&self.app, &state.status);
        state.status.clone()
    }

    pub fn restart(&self) -> Result<SidecarStatus, String> {
        let _lifecycle = lock(&self.lifecycle);
        let stopped = self.stop_inner();
        if stopped.state == SidecarState::Failed {
            return Err(stopped
                .last_error
                .unwrap_or_else(|| "failed to stop gateway before restart".to_string()));
        }
        self.start_inner()
    }

    fn fail(&self, args: &GatewayArguments, error: String) -> Result<SidecarStatus, String> {
        let mut state = lock(&self.state);
        state.status =
            SidecarStatus::failed_for(&args.host, args.port, args.launch_mode, error.clone());
        emit_status(&self.app, &state.status);
        Err(error)
    }

    fn fail_configuration(&self, error: String) -> Result<SidecarStatus, String> {
        let mut state = lock(&self.state);
        state.status = SidecarStatus::configuration_failed(error.clone());
        emit_status(&self.app, &state.status);
        Err(error)
    }

    fn configuration_failure(&self, error: String) -> GatewayInspection {
        let status = {
            let mut state = lock(&self.state);
            state.status = SidecarStatus::configuration_failed(error);
            emit_status(&self.app, &state.status);
            state.status.clone()
        };
        GatewayInspection {
            status,
            health: GatewayHealth::offline(),
        }
    }
}

fn external_status(observation: &GatewayObservation, args: &GatewayArguments) -> SidecarStatus {
    SidecarStatus {
        state: SidecarState::Running,
        mode: "external".to_string(),
        pid: None,
        started_at: None,
        last_error: None,
        binary: GATEWAY_SIDECAR.to_string(),
        host: args.host.clone(),
        port: args.port,
        registry: observation.registry.clone(),
    }
}

fn unverified_external_status(
    observation: &GatewayObservation,
    args: &GatewayArguments,
) -> SidecarStatus {
    SidecarStatus {
        state: SidecarState::Running,
        mode: "external".to_string(),
        pid: None,
        started_at: None,
        last_error: Some(observation.registry.message.clone()),
        binary: GATEWAY_SIDECAR.to_string(),
        host: args.host.clone(),
        port: args.port,
        registry: observation.registry.clone(),
    }
}

pub(super) fn executable_path(command: &str) -> Result<PathBuf, String> {
    let executable = std::env::current_exe()
        .map_err(|error| format!("failed to resolve the Desktop executable: {error}"))?;
    let executable_dir = executable
        .parent()
        .ok_or_else(|| "the Desktop executable has no parent directory".to_string())?;
    let base_dir = if executable_dir.ends_with("deps") {
        executable_dir.parent().unwrap_or(executable_dir)
    } else {
        executable_dir
    };
    #[cfg_attr(not(windows), allow(unused_mut))]
    let mut command_path = base_dir.join(command);

    #[cfg(windows)]
    if command_path
        .extension()
        .is_none_or(|extension| extension != "exe")
    {
        command_path.as_mut_os_string().push(".exe");
    }

    Ok(command_path)
}

pub(super) fn terminate_owned_processes(
    mut child: Option<CommandChild>,
    lifecycle: Option<GatewayLifecycleGuard>,
    graceful: bool,
) -> Result<(), String> {
    if graceful {
        if let Some(child) = child.as_mut() {
            let _ = child.write("shutdown\n".as_bytes());
        }
    }

    let lifecycle_error = lifecycle
        .and_then(|lifecycle| lifecycle.terminate())
        .and_then(Result::err);
    let child_error = child.and_then(|child| child.kill().err());

    match (lifecycle_error, child_error) {
        (Some(lifecycle_error), Some(child_error)) => Err(format!(
            "lifecycle job termination failed: {lifecycle_error}; child termination failed: {child_error}"
        )),
        (None, Some(child_error)) => Err(format!("child termination failed: {child_error}")),
        (Some(lifecycle_error), None) => Err(format!(
            "lifecycle job termination failed: {lifecycle_error}"
        )),
        (None, None) => Ok(()),
    }
}

fn lock<T>(state: &Mutex<T>) -> MutexGuard<'_, T> {
    state.lock().unwrap_or_else(|error| error.into_inner())
}

fn emit_status<R: Runtime>(app: &AppHandle<R>, status: &SidecarStatus) {
    let _ = app.emit("gateway://status", status);
}

pub(super) fn timestamp() -> String {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
        .to_string()
}

fn gateway_is_reachable_on(host: &str, port: u16) -> bool {
    gateway_connect_with_timeout(host, port, PROBE_TIMEOUT)
}

fn gateway_port_open_fast(host: &str, port: u16) -> bool {
    gateway_connect_with_timeout(host, port, Duration::from_millis(100))
}

fn gateway_connect_with_timeout(host: &str, port: u16, timeout: Duration) -> bool {
    let address = match host.parse::<IpAddr>() {
        Ok(IpAddr::V4(address)) => SocketAddr::new(IpAddr::V4(address), port),
        Ok(IpAddr::V6(address)) => SocketAddr::new(IpAddr::V6(address), port),
        Err(_) => SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port),
    };
    TcpStream::connect_timeout(&address, timeout).is_ok()
}

fn wait_until_ready(
    timeout: Duration,
    shutting_down: &AtomicBool,
    args: &GatewayArguments,
) -> Result<GatewayObservation, String> {
    let mut last_message = String::from("gateway identity and registry entry are not ready");
    let timeout_message = format!(
        "gateway sidecar did not become ready on {}:{}",
        args.host, args.port
    );
    wait_for_gateway(timeout, shutting_down, &timeout_message, || {
        let observation = observe_gateway(args);
        if observation.registry.state == GatewayRegistryState::Confirmed {
            Some(observation)
        } else {
            last_message = observation.registry.message;
            None
        }
    })
    .map_err(|error| {
        if error == "Desktop is shutting down" {
            error
        } else {
            format!("{error}; {last_message}")
        }
    })
}

fn wait_for_gateway<T>(
    timeout: Duration,
    shutting_down: &AtomicBool,
    timeout_message: &str,
    mut candidate: impl FnMut() -> Option<T>,
) -> Result<T, String> {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if shutting_down.load(Ordering::Acquire) {
            return Err("Desktop is shutting down".to_string());
        }
        if let Some(candidate) = candidate() {
            return Ok(candidate);
        }
        std::thread::sleep(Duration::from_millis(250));
    }
    Err(timeout_message.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    #[test]
    fn shutdown_interrupts_gateway_startup_wait() {
        let shutting_down = Arc::new(AtomicBool::new(false));
        let worker_flag = Arc::clone(&shutting_down);
        let (started_tx, started_rx) = std::sync::mpsc::channel();
        let worker = std::thread::spawn(move || {
            wait_for_gateway(
                Duration::from_secs(15),
                &worker_flag,
                "test timeout",
                || {
                    let _ = started_tx.send(());
                    Option::<()>::None
                },
            )
        });
        started_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        let shutdown_started = Instant::now();
        shutting_down.store(true, Ordering::Release);
        assert_eq!(
            worker.join().unwrap().unwrap_err(),
            "Desktop is shutting down"
        );
        assert!(shutdown_started.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn registry_defaults_to_the_shared_dcc_mcp_location() {
        let home = std::env::temp_dir().join("desktop-registry-contract");
        assert_eq!(
            shared_registry_dir(home.clone()).unwrap(),
            home.join(".dcc-mcp").join("registry-live")
        );
        assert!(shared_registry_dir(PathBuf::from("relative")).is_err());
    }

    #[test]
    fn gateway_port_is_optional_and_strictly_validated() {
        assert_eq!(parse_gateway_port(None), Ok(GATEWAY_PORT));
        assert_eq!(parse_gateway_port(Some("19865")), Ok(19_865));
        assert_eq!(parse_gateway_port(Some("1")), Ok(1));
        assert_eq!(parse_gateway_port(Some("65535")), Ok(65_535));
        for invalid in ["", "0", "65536", "-1", "+9765", " 9765", "9765 ", "97a"] {
            assert!(parse_gateway_port(Some(invalid)).is_err(), "{invalid}");
        }
    }

    #[test]
    fn gateway_observation_uses_the_configured_port_for_probe_and_identity() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let body = serde_json::json!({
            "status": "ok",
            "service": "dcc-mcp-gateway",
            "version": "0.22.1",
            "gateway": {
                "current": {
                    "name": "dcc-mcp-desktop",
                    "pid": 42,
                    "host": GATEWAY_HOST,
                    "port": port,
                    "instance_id": "custom-port-gateway"
                }
            }
        })
        .to_string();
        let server = std::thread::spawn(move || {
            for _ in 0..2 {
                let (mut stream, _) = listener.accept().unwrap();
                let mut request = [0_u8; 4096];
                let _ = stream.read(&mut request);
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                stream.write_all(response.as_bytes()).unwrap();
            }
        });

        let registry_dir = std::env::temp_dir().join(format!(
            "dcc-mcp-desktop-custom-port-{}-{port}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&registry_dir);
        std::fs::create_dir_all(&registry_dir).unwrap();
        std::fs::write(
            registry_dir.join("services.json"),
            serde_json::json!([{
                "dcc_type": "__gateway__",
                "instance_id": "custom-port-gateway",
                "port": port,
                "pid": 42
            }])
            .to_string(),
        )
        .unwrap();
        let args = GatewayArguments {
            host: GATEWAY_HOST.to_string(),
            port,
            remote_port: 0,
            registry_dir: registry_dir.clone(),
            launch_mode: GatewayLaunchMode::InProcess,
        };

        let observation = observe_gateway(&args);
        server.join().unwrap();
        assert!(observation.listener_present);
        assert_eq!(
            observation.registry.state,
            GatewayRegistryState::Confirmed,
            "{}",
            observation.registry.message
        );
        assert_eq!(
            observation
                .identity
                .as_ref()
                .and_then(|identity| identity.port),
            Some(port)
        );

        std::fs::remove_dir_all(registry_dir).unwrap();
    }

    #[test]
    fn public_health_contract_exposes_gateway_identity() {
        let payload: GatewayHealthPayload = serde_json::from_str(
            r#"{
                "status":"ok",
                "version":"0.22.1",
                "gateway":{
                    "current":{
                        "name":"dcc-mcp-desktop",
                        "pid":85664,
                        "host":"127.0.0.1",
                        "port":9765,
                        "instance_id":"bca0e91e-b025-4833-b10e-52dc98f3ddb0"
                    }
                }
            }"#,
        )
        .unwrap();
        let identity = payload
            .gateway
            .as_ref()
            .and_then(|gateway| gateway.current.as_ref())
            .and_then(GatewayHealthCurrent::identity)
            .unwrap();
        assert_eq!(identity.pid, 85664);
        assert_eq!(identity.instance_id, "bca0e91e-b025-4833-b10e-52dc98f3ddb0");
    }

    #[test]
    fn registry_match_requires_pid_and_instance_id() {
        let registry_dir = std::env::temp_dir().join(format!(
            "dcc-mcp-desktop-registry-match-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&registry_dir);
        std::fs::create_dir_all(registry_dir.join("locks")).unwrap();
        let sentinel = registry_dir.join("locks").join("gateway.lock");
        std::fs::write(&sentinel, "").unwrap();
        std::fs::write(
            registry_dir.join("services.json"),
            serde_json::json!([{
                "dcc_type": "__gateway__",
                "instance_id": "gateway-instance",
                "port": GATEWAY_PORT,
                "pid": 42,
                "sentinel_path": sentinel
            }])
            .to_string(),
        )
        .unwrap();

        let matched = verify_registry(
            &registry_dir,
            &GatewayIdentity {
                name: Some("dcc-mcp-desktop".to_string()),
                pid: 42,
                host: Some(GATEWAY_HOST.to_string()),
                port: Some(GATEWAY_PORT),
                instance_id: "gateway-instance".to_string(),
                version: Some("0.22.1".to_string()),
            },
        );
        assert_eq!(matched.state, GatewayRegistryState::Confirmed);

        let mismatched = verify_registry(
            &registry_dir,
            &GatewayIdentity {
                name: Some("dcc-mcp-desktop".to_string()),
                pid: 42,
                host: Some(GATEWAY_HOST.to_string()),
                port: Some(GATEWAY_PORT),
                instance_id: "different-instance".to_string(),
                version: Some("0.22.1".to_string()),
            },
        );
        assert_eq!(mismatched.state, GatewayRegistryState::Mismatch);
        assert_eq!(mismatched.registered_pid, Some(42));
        assert_eq!(
            mismatched.registered_instance_id.as_deref(),
            Some("gateway-instance")
        );

        let unverified_status = unverified_external_status(
            &GatewayObservation {
                listener_present: true,
                version: Some("0.22.1".to_string()),
                identity: Some(GatewayIdentity {
                    name: Some("dcc-mcp-desktop".to_string()),
                    pid: 42,
                    host: Some(GATEWAY_HOST.to_string()),
                    port: Some(GATEWAY_PORT),
                    instance_id: "different-instance".to_string(),
                    version: Some("0.22.1".to_string()),
                }),
                registry: mismatched,
            },
            &GatewayArguments {
                host: GATEWAY_HOST.to_string(),
                port: 19_865,
                remote_port: 0,
                registry_dir: registry_dir.clone(),
                launch_mode: GatewayLaunchMode::InProcess,
            },
        );
        assert_eq!(unverified_status.state, SidecarState::Running);
        assert_eq!(unverified_status.mode, "external");
        assert_eq!(unverified_status.port, 19_865);

        std::fs::write(
            registry_dir.join("services.json"),
            serde_json::json!([{
                "dcc_type": "__gateway__",
                "instance_id": "legacy-gateway",
                "port": GATEWAY_PORT,
                "pid": 7
            }])
            .to_string(),
        )
        .unwrap();
        let legacy_without_sentinel = verify_registry(
            &registry_dir,
            &GatewayIdentity {
                name: Some("legacy-gateway".to_string()),
                pid: 7,
                host: Some(GATEWAY_HOST.to_string()),
                port: Some(GATEWAY_PORT),
                instance_id: "legacy-gateway".to_string(),
                version: Some("0.20.53".to_string()),
            },
        );
        assert_eq!(
            legacy_without_sentinel.state,
            GatewayRegistryState::Confirmed
        );

        std::fs::remove_dir_all(registry_dir).unwrap();
    }

    #[test]
    fn gateway_arguments_use_the_core_contract() {
        let args = GatewayArguments {
            host: GATEWAY_HOST.to_string(),
            port: GATEWAY_PORT,
            remote_port: 0,
            registry_dir: PathBuf::from("C:/dcc-mcp/gateway-registry"),
            launch_mode: GatewayLaunchMode::InProcess,
        };
        assert_eq!(
            args.to_command_args(),
            vec![
                "gateway",
                "--host",
                "127.0.0.1",
                "--port",
                "9765",
                "--remote-port",
                "0",
                "--registry-dir",
                "C:/dcc-mcp/gateway-registry",
                "--gateway-persist",
                "--name",
                "dcc-mcp-desktop",
            ]
        );
    }

    #[test]
    fn configured_gateway_port_is_used_by_command_status_and_wait_contracts() {
        let args = GatewayArguments {
            host: GATEWAY_HOST.to_string(),
            port: 19_865,
            remote_port: 7_001,
            registry_dir: PathBuf::from("C:/dcc-mcp/gateway-registry"),
            launch_mode: GatewayLaunchMode::InProcess,
        };
        let command = args.to_command_args();
        assert_eq!(command[4], "19865");
        assert_eq!(command[6], "7001");

        let status = SidecarStatus::stopped_for(&args.host, args.port);
        assert_eq!(status.port, 19_865);
        assert_eq!(status.mode, "stopped");
        let failed = SidecarStatus::failed_for(
            &args.host,
            args.port,
            GatewayLaunchMode::InProcess,
            "fixture failure".into(),
        );
        assert_eq!(failed.state, SidecarState::Failed);
        assert_eq!(failed.mode, "inproc");
        assert_eq!(failed.binary, INPROC_GATEWAY_BINARY);
        assert_eq!(failed.port, 19_865);
        let sidecar_failed = SidecarStatus::failed_for(
            &args.host,
            args.port,
            GatewayLaunchMode::Sidecar,
            "sidecar failure".into(),
        );
        assert_eq!(sidecar_failed.mode, "bundled");
        assert_eq!(sidecar_failed.binary, GATEWAY_SIDECAR);
        let invalid = SidecarStatus::configuration_failed("invalid port".into());
        assert_eq!(invalid.state, SidecarState::Failed);
        assert_eq!(invalid.port, 0);

        let timeout = format!(
            "gateway sidecar did not become ready on {}:{}",
            args.host, args.port
        );
        let shutting_down = AtomicBool::new(false);
        assert_eq!(
            wait_for_gateway(Duration::ZERO, &shutting_down, &timeout, || {
                Option::<()>::None
            }),
            Err(timeout)
        );
    }

    #[test]
    fn gateway_launch_mode_defaults_to_inproc_and_validates_overrides() {
        assert_eq!(
            parse_gateway_launch_mode(None),
            Ok(GatewayLaunchMode::InProcess)
        );
        for value in [
            "",
            "inproc",
            "INPROC",
            "in-process",
            "in_process",
            "embedded",
        ] {
            assert_eq!(
                parse_gateway_launch_mode(Some(value)),
                Ok(GatewayLaunchMode::InProcess),
                "{value}"
            );
        }
        for value in ["sidecar", "SIDECAR", "bundled"] {
            assert_eq!(
                parse_gateway_launch_mode(Some(value)),
                Ok(GatewayLaunchMode::Sidecar),
                "{value}"
            );
        }
        assert!(parse_gateway_launch_mode(Some("invalid-mode")).is_err());
    }

    #[test]
    fn inproc_gateway_shutdown_reports_error_when_port_remains_bound() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let registry_dir = std::env::temp_dir().join(format!(
            "dcc-mcp-desktop-shutdown-open-port-{}-{port}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&registry_dir);
        let registry = Arc::new(
            dcc_mcp_sdk::transport::discovery::file_registry::FileRegistry::new(&registry_dir)
                .unwrap(),
        );
        let handle = OwnedInprocGateway {
            gateway_abort: None,
            challenger_abort: None,
            listener_aborts: Vec::new(),
            supervisor: None,
            sentinel_key: None,
            registry,
        };
        let error = handle
            .shutdown(GATEWAY_HOST, port)
            .expect_err("open listener should fail shutdown verification");
        assert!(error.contains("remained open after shutdown"), "{error}");
        drop(listener);
        let _ = std::fs::remove_dir_all(&registry_dir);
    }

    #[test]
    fn gateway_guardian_handles_eviction_adoption_and_protective_recovery() {
        // 1. Healthy owned in-process gateway -> do nothing
        assert_eq!(
            plan_gateway_guardian_action(false, true, false, false, "inproc", true),
            GatewayGuardianAction::Noop
        );
        // 2. Owned in-process gateway yielded to a higher-version external gateway -> adopt external
        assert_eq!(
            plan_gateway_guardian_action(false, true, true, false, "inproc", true),
            GatewayGuardianAction::AdoptExternal
        );
        // 3. Owned in-process gateway exited and nothing is listening -> recover in-process
        assert_eq!(
            plan_gateway_guardian_action(false, true, true, false, "inproc", false),
            GatewayGuardianAction::RecoverInproc
        );
        // 4. Adopted external gateway is still alive -> stay attached
        assert_eq!(
            plan_gateway_guardian_action(false, false, false, false, "external", true),
            GatewayGuardianAction::Noop
        );
        // 5. Adopted external gateway later exits -> protectively start in-process gateway
        assert_eq!(
            plan_gateway_guardian_action(false, false, false, false, "external", false),
            GatewayGuardianAction::RecoverInproc
        );
        // 6. User explicitly stopped gateway -> guardian stays quiet
        assert_eq!(
            plan_gateway_guardian_action(true, false, false, false, "external", false),
            GatewayGuardianAction::Noop
        );
    }

    #[test]
    fn log_buffer_is_bounded() {
        let mut logs = VecDeque::new();
        for index in 0..(MAX_LOG_LINES + 5) {
            logs.push_back(index);
            while logs.len() > MAX_LOG_LINES {
                logs.pop_front();
            }
        }
        assert_eq!(logs.len(), MAX_LOG_LINES);
        assert_eq!(logs.front(), Some(&5));
    }
}
