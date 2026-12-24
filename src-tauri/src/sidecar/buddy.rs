use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime};

use agent_buddy_client::BuddyClient;
use agent_buddy_protocol::{
    config_env, config_flag, resolve_discovery_path, resolve_endpoint, BuddyEvent, DaemonSnapshot,
    DEFAULT_HTTP_ADDR, ENV_DISABLE, ENV_HTTP_ADDR,
};
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;

use super::lifecycle::GatewayLifecycleGuard;
use super::{
    executable_path, terminate_owned_processes, timestamp, SidecarLog, SidecarState, MAX_LOG_LINES,
    PROBE_TIMEOUT, READY_TIMEOUT,
};

pub const BUDDY_SIDECAR: &str = "agent-buddy-daemon";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BuddySidecarStatus {
    pub state: SidecarState,
    pub mode: String,
    pub adopted: bool,
    pub pid: Option<u32>,
    pub version: Option<String>,
    pub protocol_version: Option<u32>,
    pub endpoint: String,
    pub http_addr: Option<String>,
    pub ws_url: Option<String>,
    pub sse_url: Option<String>,
    pub snapshot_url: Option<String>,
    pub started_at: Option<String>,
    pub last_error: Option<String>,
    pub binary: String,
}

impl BuddySidecarStatus {
    fn stopped(endpoint: String) -> Self {
        Self {
            state: SidecarState::Stopped,
            mode: "stopped".to_string(),
            adopted: false,
            pid: None,
            version: None,
            protocol_version: None,
            endpoint,
            http_addr: None,
            ws_url: None,
            sse_url: None,
            snapshot_url: None,
            started_at: None,
            last_error: None,
            binary: BUDDY_SIDECAR.to_string(),
        }
    }

    /// Mark a previously running daemon as stopped without discarding its HTTP endpoint.
    /// `query_snapshot` still needs `snapshot_url` for the HTTP fallback when IPC fails.
    fn stopped_keeping_http(endpoint: String, http_addr: Option<String>) -> Self {
        let (ws_url, sse_url, snapshot_url) = match http_addr.as_deref() {
            Some(addr) => {
                let (ws, sse, snap) = build_stream_urls(addr);
                (Some(ws), Some(sse), Some(snap))
            }
            None => (None, None, None),
        };
        Self {
            http_addr,
            ws_url,
            sse_url,
            snapshot_url,
            ..Self::stopped(endpoint)
        }
    }

    pub(crate) fn stopped_after_live_probe_failed(
        endpoint: String,
        http_addr: Option<String>,
    ) -> Self {
        let mut status = Self::stopped_keeping_http(endpoint, http_addr);
        status.mode = "stopped".to_string();
        status
    }

    pub(crate) fn disabled(endpoint: String) -> Self {
        Self {
            mode: "disabled".to_string(),
            ..Self::stopped(endpoint)
        }
    }

    fn failed(endpoint: String, error: String) -> Self {
        Self {
            state: SidecarState::Failed,
            mode: "failed".to_string(),
            last_error: Some(error),
            ..Self::stopped(endpoint)
        }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
pub struct BuddyDiscoveryFile {
    #[serde(default)]
    pub pid: Option<u32>,
    #[serde(default)]
    pub endpoint: Option<String>,
    #[serde(default)]
    pub http_addr: Option<String>,
    #[serde(default)]
    pub ws_url: Option<String>,
    #[serde(default)]
    pub sse_url: Option<String>,
    #[serde(default)]
    pub snapshot_url: Option<String>,
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub protocol_version: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BuddyProbeInfo {
    pub pid: Option<u32>,
    pub version: Option<String>,
    pub protocol_version: Option<u32>,
    pub http_addr: Option<String>,
}

pub fn is_buddy_disabled_by_env() -> bool {
    config_flag(ENV_DISABLE)
}

pub fn default_discovery_path() -> Option<PathBuf> {
    Some(resolve_discovery_path())
}

#[cfg(test)]
fn test_discovery_path(dir: &std::ffi::OsStr) -> PathBuf {
    PathBuf::from(dir).join("buddy-daemon.json")
}

/// Bound startup metadata reads so an oversized or stalled discovery file cannot block setup.
pub fn read_discovery_file(path: &Path) -> Option<BuddyDiscoveryFile> {
    const MAX_DISCOVERY_BYTES: u64 = 64 * 1024;
    let file = std::fs::File::open(path).ok()?;
    use std::io::Read as _;
    let mut reader = std::io::BufReader::new(file).take(MAX_DISCOVERY_BYTES);
    let mut contents = String::new();
    reader.read_to_string(&mut contents).ok()?;
    serde_json::from_str::<BuddyDiscoveryFile>(&contents).ok()
}

pub fn build_stream_urls(http_addr: &str) -> (String, String, String) {
    let base = http_addr
        .trim()
        .trim_start_matches("http://")
        .trim_start_matches("https://")
        .trim_end_matches('/');
    (
        format!("ws://{base}/v1/ws"),
        format!("http://{base}/v1/events"),
        format!("http://{base}/v1/snapshot"),
    )
}

fn takeover_requested() -> bool {
    config_flag("AGENT_BUDDY_TAKEOVER") || config_flag("AGENT_BUDDY_DEV_TAKEOVER")
}

#[cfg(test)]
fn parse_reported_version(output: &str) -> Option<String> {
    let token = output.split_whitespace().last()?.trim_start_matches('v');
    parse_semver(token)?;
    Some(token.to_string())
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum SemverPreId {
    Numeric(u64),
    AlphaNumeric(String),
}

impl Ord for SemverPreId {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        match (self, other) {
            (Self::Numeric(a), Self::Numeric(b)) => a.cmp(b),
            (Self::Numeric(_), Self::AlphaNumeric(_)) => std::cmp::Ordering::Less,
            (Self::AlphaNumeric(_), Self::Numeric(_)) => std::cmp::Ordering::Greater,
            (Self::AlphaNumeric(a), Self::AlphaNumeric(b)) => a.cmp(b),
        }
    }
}

impl PartialOrd for SemverPreId {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ParsedSemver {
    major: u64,
    minor: u64,
    patch: u64,
    pre: Vec<SemverPreId>,
}

impl Ord for ParsedSemver {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        (self.major, self.minor, self.patch)
            .cmp(&(other.major, other.minor, other.patch))
            .then_with(|| match (self.pre.is_empty(), other.pre.is_empty()) {
                (true, true) => std::cmp::Ordering::Equal,
                // SemVer 2.0.0: normal release ranks higher than any prerelease.
                (true, false) => std::cmp::Ordering::Greater,
                (false, true) => std::cmp::Ordering::Less,
                (false, false) => self.pre.cmp(&other.pre),
            })
    }
}

impl PartialOrd for ParsedSemver {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}

fn parse_semver(version: &str) -> Option<ParsedSemver> {
    let trimmed = version.trim().trim_start_matches('v');
    let without_build = trimmed.split('+').next()?;
    let (core, pre_str) = match without_build.split_once('-') {
        Some((core, pre)) => (core, Some(pre)),
        None => (without_build, None),
    };
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next()?.parse::<u64>().ok()?;
    let patch = parts.next()?.parse::<u64>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    let pre = match pre_str {
        Some("") => return None,
        Some(raw) => raw
            .split('.')
            .map(|id| {
                if id.is_empty() {
                    return None;
                }
                if id.bytes().all(|b| b.is_ascii_digit()) {
                    id.parse::<u64>().ok().map(SemverPreId::Numeric)
                } else if id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
                    Some(SemverPreId::AlphaNumeric(id.to_string()))
                } else {
                    None
                }
            })
            .collect::<Option<Vec<_>>>()?,
        None => Vec::new(),
    };
    Some(ParsedSemver {
        major,
        minor,
        patch,
        pre,
    })
}

fn is_newer_semver(candidate: &str, running: &str) -> bool {
    match (parse_semver(candidate), parse_semver(running)) {
        (Some(cand), Some(live)) => cand > live,
        _ => false,
    }
}

fn should_upgrade_live_buddy(
    bundled_version: Option<&str>,
    running_version: Option<&str>,
    force_takeover: bool,
) -> bool {
    if force_takeover {
        return true;
    }
    match (bundled_version, running_version) {
        (Some(cand), Some(live)) => is_newer_semver(cand, live),
        _ => false,
    }
}

fn query_bundled_version(executable: &Path) -> Option<String> {
    crate::runtime_update::probe_binary_version_bounded(executable)
}

/// Prefer a newer user-upgraded `agent-buddy-daemon` / `dcc-buddy-daemon` in
/// the canonical user bin directory over the bundled sidecar when present.
pub(crate) fn resolve_preferred_buddy_executable() -> Result<(PathBuf, Option<String>, bool), String>
{
    let bundled_exe = executable_path(BUDDY_SIDECAR)?;
    let bundled_ver = query_bundled_version(&bundled_exe);
    let mut best = (bundled_exe, bundled_ver.clone(), true);

    for candidate in
        crate::runtime_update::user_bin_candidates(&["agent-buddy-daemon", "dcc-buddy-daemon"])
    {
        if !candidate.is_file() {
            continue;
        }
        let Some(cand_ver) = query_bundled_version(&candidate) else {
            continue;
        };
        let is_better = match best.1.as_deref() {
            Some(cur) => is_newer_semver(&cand_ver, cur),
            None => true,
        };
        if is_better {
            best = (candidate, Some(cand_ver), false);
        }
    }
    Ok(best)
}

fn build_bundled_daemon_args(endpoint: &str, http_addr_override: Option<&str>) -> Vec<String> {
    let http_addr = http_addr_override
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("127.0.0.1:0");
    vec![
        "daemon".to_string(),
        "--endpoint".to_string(),
        endpoint.to_string(),
        "--http-addr".to_string(),
        http_addr.to_string(),
        "--no-guardian".to_string(),
    ]
}

fn resolve_http_addr(
    pong_http_addr: Option<String>,
    discovery: Option<&BuddyDiscoveryFile>,
    endpoint: &str,
) -> Option<String> {
    if let Some(addr) = pong_http_addr.filter(|value| !value.trim().is_empty()) {
        return Some(addr);
    }
    if let Some(file) = discovery {
        let endpoint_matches = file
            .endpoint
            .as_deref()
            .is_none_or(|found| found.trim() == endpoint.trim());
        if endpoint_matches {
            if let Some(addr) = file
                .http_addr
                .as_deref()
                .filter(|value| !value.trim().is_empty())
            {
                return Some(addr.to_string());
            }
        }
    }
    config_env(ENV_HTTP_ADDR)
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .or_else(|| Some(DEFAULT_HTTP_ADDR.to_string()))
}

fn probe_live_buddy(endpoint: &str, discovery_path: Option<&Path>) -> Option<BuddyProbeInfo> {
    let client = BuddyClient::try_connect_to(endpoint);
    if !client.is_connected() {
        return None;
    }
    let pong = client.ping(PROBE_TIMEOUT)?;
    let discovery = discovery_path.and_then(read_discovery_file);
    let http_addr = resolve_http_addr(pong.http_addr, discovery.as_ref(), endpoint);
    Some(BuddyProbeInfo {
        pid: Some(pong.pid),
        version: Some(pong.version),
        protocol_version: Some(pong.protocol_version),
        http_addr,
    })
}

fn adopted_status(
    endpoint: &str,
    probe: BuddyProbeInfo,
    started_at: Option<String>,
) -> BuddySidecarStatus {
    let (ws_url, sse_url, snapshot_url) = match probe.http_addr.as_deref() {
        Some(addr) => {
            let (ws, sse, snap) = build_stream_urls(addr);
            (Some(ws), Some(sse), Some(snap))
        }
        None => (None, None, None),
    };
    BuddySidecarStatus {
        state: SidecarState::Running,
        mode: "adopted".to_string(),
        adopted: true,
        pid: probe.pid,
        version: probe.version,
        protocol_version: probe.protocol_version,
        endpoint: endpoint.to_string(),
        http_addr: probe.http_addr,
        ws_url,
        sse_url,
        snapshot_url,
        started_at,
        last_error: None,
        binary: BUDDY_SIDECAR.to_string(),
    }
}

fn bundled_status(
    endpoint: &str,
    pid: u32,
    probe: BuddyProbeInfo,
    started_at: String,
) -> BuddySidecarStatus {
    let (ws_url, sse_url, snapshot_url) = match probe.http_addr.as_deref() {
        Some(addr) => {
            let (ws, sse, snap) = build_stream_urls(addr);
            (Some(ws), Some(sse), Some(snap))
        }
        None => (None, None, None),
    };
    BuddySidecarStatus {
        state: SidecarState::Running,
        mode: "bundled".to_string(),
        adopted: false,
        pid: Some(pid),
        version: probe.version,
        protocol_version: probe.protocol_version,
        endpoint: endpoint.to_string(),
        http_addr: probe.http_addr,
        ws_url,
        sse_url,
        snapshot_url,
        started_at: Some(started_at),
        last_error: None,
        binary: BUDDY_SIDECAR.to_string(),
    }
}

struct BuddyRuntimeState {
    status: BuddySidecarStatus,
    child: Option<CommandChild>,
    lifecycle: Option<GatewayLifecycleGuard>,
    emitter: Option<BuddyClient>,
    generation: u64,
    logs: VecDeque<SidecarLog>,
}

pub struct BuddySidecarManager<R: Runtime> {
    app: AppHandle<R>,
    state: Arc<Mutex<BuddyRuntimeState>>,
    lifecycle_lock: Mutex<()>,
    shutting_down: AtomicBool,
}

impl<R: Runtime> BuddySidecarManager<R> {
    pub fn new(app: AppHandle<R>) -> Self {
        let endpoint = resolve_endpoint();
        if !is_buddy_disabled_by_env() {
            Self::inspect_discovery(&endpoint, None);
        }
        let initial = if is_buddy_disabled_by_env() {
            BuddySidecarStatus::disabled(endpoint)
        } else {
            BuddySidecarStatus::stopped(endpoint)
        };
        Self {
            app,
            lifecycle_lock: Mutex::new(()),
            shutting_down: AtomicBool::new(false),
            state: Arc::new(Mutex::new(BuddyRuntimeState {
                status: initial,
                child: None,
                lifecycle: None,
                emitter: None,
                generation: 0,
                logs: VecDeque::new(),
            })),
        }
    }

    /// Log discovery metadata liveness and version as a bounded startup diagnostic only.
    /// A stale PID is never treated as a healthy daemon; `start_or_adopt()` still requires
    /// a real handshake before reporting readiness or adoption.
    fn inspect_discovery(endpoint: &str, path: Option<&Path>) {
        let owned;
        let path = match path {
            Some(path) => path,
            None => {
                let Some(default_path) = default_discovery_path() else {
                    return;
                };
                owned = default_path;
                owned.as_path()
            }
        };
        let Some(discovery) = read_discovery_file(path) else {
            crate::startup_diagnostic("buddy_discovery file_unreadable");
            return;
        };
        let pid_alive = discovery
            .pid
            .map(|pid| pid != 0 && sidecarkit::is_pid_alive(pid))
            .unwrap_or(false);
        let version = discovery
            .version
            .as_deref()
            .map(crate::desktop_lifecycle::sanitize_startup_detail)
            .unwrap_or_else(|| "unknown".to_string());
        let endpoint_match = discovery
            .endpoint
            .as_deref()
            .is_some_and(|found| found == endpoint);
        let stale = discovery
            .pid
            .is_some_and(|pid| pid != 0 && pid != std::process::id() && !pid_alive);
        crate::startup_diagnostic(&format!(
            "buddy_discovery pid_present={} pid_alive={} version={} endpoint_match={}",
            discovery.pid.is_some(),
            pid_alive,
            version,
            endpoint_match,
        ));
        if stale {
            crate::startup_diagnostic(
                "buddy_discovery_stale_pid: daemon handshake required before adoption",
            );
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
        let _ = self.app.emit("buddy://log", &log);
    }

    pub fn is_disabled(&self) -> bool {
        is_buddy_disabled_by_env()
    }

    pub fn inspect(&self) -> BuddySidecarStatus {
        let _guard = lock(&self.lifecycle_lock);
        let endpoint = resolve_endpoint();
        if is_buddy_disabled_by_env() {
            let mut state = lock(&self.state);
            state.status = BuddySidecarStatus::disabled(endpoint);
            emit_buddy_status(&self.app, &state.status);
            return state.status.clone();
        }

        let discovery_path = default_discovery_path();
        let probe = probe_live_buddy(&endpoint, discovery_path.as_deref());

        let mut state = lock(&self.state);
        let previous = state.status.clone();
        if state.child.is_some() {
            if let Some(info) = probe {
                let pid = state.status.pid.or(info.pid).unwrap_or(0);
                let started_at = state.status.started_at.clone().unwrap_or_else(timestamp);
                state.status = bundled_status(&endpoint, pid, info, started_at);
            } else {
                // The supervised child failed its live daemon probe: clear daemon_ready
                // until a real handshake succeeds again, while keeping HTTP fallback URLs.
                state.status = BuddySidecarStatus::stopped_after_live_probe_failed(
                    endpoint,
                    state.status.http_addr.clone(),
                );
            }
        } else if let Some(info) = probe {
            let started_at = state.status.started_at.clone();
            state.status = adopted_status(&endpoint, info, started_at);
        } else if state.status.state != SidecarState::Failed {
            state.status =
                BuddySidecarStatus::stopped_keeping_http(endpoint, state.status.http_addr.clone());
        }
        if state.status != previous {
            emit_buddy_status(&self.app, &state.status);
        }
        state.status.clone()
    }

    pub fn start_or_adopt(&self) -> Result<BuddySidecarStatus, String> {
        self.start_or_adopt_inner(false)
    }

    /// Start the preferred daemon and explicitly replace an adopted older
    /// daemon when the user has authorized an ecosystem update.
    pub fn restart_for_upgrade(&self) -> Result<BuddySidecarStatus, String> {
        self.start_or_adopt_inner(true)
    }

    fn start_or_adopt_inner(&self, force_takeover: bool) -> Result<BuddySidecarStatus, String> {
        let _guard = lock(&self.lifecycle_lock);
        if self.shutting_down.load(Ordering::Acquire) {
            return Err("Desktop is shutting down".to_string());
        }
        let endpoint = resolve_endpoint();
        if is_buddy_disabled_by_env() {
            let mut state = lock(&self.state);
            state.status = BuddySidecarStatus::disabled(endpoint);
            emit_buddy_status(&self.app, &state.status);
            return Ok(state.status.clone());
        }

        let discovery_path = default_discovery_path();
        let mut replacing_pid = None;
        if let Some(info) = probe_live_buddy(&endpoint, discovery_path.as_deref()) {
            let child_status = {
                let mut state = lock(&self.state);
                if state.child.is_some() {
                    let pid = state.status.pid.or(info.pid).unwrap_or(0);
                    let started_at = state.status.started_at.clone().unwrap_or_else(timestamp);
                    state.status = bundled_status(&endpoint, pid, info.clone(), started_at);
                    emit_buddy_status(&self.app, &state.status);
                    Some(state.status.clone())
                } else {
                    None
                }
            };
            if let Some(status) = child_status {
                return Ok(status);
            }
            let preferred_ver = resolve_preferred_buddy_executable()
                .ok()
                .and_then(|(_, ver, _)| ver);
            if should_upgrade_live_buddy(
                preferred_ver.as_deref(),
                info.version.as_deref(),
                force_takeover || takeover_requested(),
            ) {
                replacing_pid = info.pid;
                self.push_log(
                    "buddy",
                    format!(
                        "replacing older running agent-buddy-daemon {:?} (pid {:?}) with newer {:?}",
                        info.version, info.pid, preferred_ver
                    ),
                );
            } else {
                let mut state = lock(&self.state);
                state.status = adopted_status(&endpoint, info, Some(timestamp()));
                emit_buddy_status(&self.app, &state.status);
                return Ok(state.status.clone());
            }
        }

        let (stale_child, stale_lifecycle) = {
            let mut state = lock(&self.state);
            let child = state.child.take();
            let lifecycle = state.lifecycle.take();
            state.status = BuddySidecarStatus {
                state: SidecarState::Starting,
                mode: "bundled".to_string(),
                ..BuddySidecarStatus::stopped(endpoint.clone())
            };
            emit_buddy_status(&self.app, &state.status);
            (child, lifecycle)
        };
        if stale_child.is_some() || stale_lifecycle.is_some() {
            terminate_owned_processes(stale_child, stale_lifecycle, false)?;
        }

        self.spawn_bundled(&endpoint, discovery_path.as_deref(), replacing_pid)
    }

    fn spawn_bundled(
        &self,
        endpoint: &str,
        discovery_path: Option<&Path>,
        replacing_pid: Option<u32>,
    ) -> Result<BuddySidecarStatus, String> {
        let (expected_executable, _, use_bundled_sidecar) = resolve_preferred_buddy_executable()?;
        let spawn_started_at = SystemTime::now();
        let mut command = if use_bundled_sidecar {
            self.app
                .shell()
                .sidecar(BUDDY_SIDECAR)
                .map_err(|error| format!("agent-buddy-daemon sidecar is not configured: {error}"))?
        } else {
            self.app.shell().command(&expected_executable)
        };
        let configured_http = config_env(ENV_HTTP_ADDR);
        let args = build_bundled_daemon_args(endpoint, configured_http.as_deref());
        command = command
            .args(&args)
            .set_process_group(true)
            .kill_on_drop(true);
        if replacing_pid.is_some() {
            // Newer Agent Buddy releases use this inherited flag to evict the
            // old single-instance owner instead of being silently adopted by it.
            command = command.env("AGENT_BUDDY_TAKEOVER", "1");
        }
        let (receiver, child) = command
            .spawn()
            .map_err(|error| format!("failed to start agent-buddy-daemon sidecar: {error}"))?;
        let spawn_finished_at = SystemTime::now();
        let pid = child.pid();
        let lifecycle = match GatewayLifecycleGuard::attach(
            pid,
            &expected_executable,
            spawn_started_at,
            spawn_finished_at,
        ) {
            Ok(guard) => guard,
            Err(attach_error) => {
                let _ = child.kill();
                let message = format!(
                    "failed to bind agent-buddy-daemon sidecar to its Desktop lifecycle: {attach_error}"
                );
                return self.fail(endpoint, message);
            }
        };

        let started_at = timestamp();
        let spawn_generation = {
            let mut state = lock(&self.state);
            state.generation = state.generation.wrapping_add(1);
            state.child = Some(child);
            state.lifecycle = Some(lifecycle);
            state.status.pid = Some(pid);
            state.status.started_at = Some(started_at.clone());
            state.status.last_error = None;
            emit_buddy_status(&self.app, &state.status);
            state.generation
        };

        let app_for_logs = self.app.clone();
        let endpoint_for_events = endpoint.to_string();
        let discovery_for_events = discovery_path.map(Path::to_path_buf);
        let (tx, mut rx) = tauri::async_runtime::channel(64);
        tauri::async_runtime::spawn(async move {
            while let Some(event) = rx.recv().await {
                let evicted_or_adopted = matches!(
                    event,
                    CommandEvent::Terminated(ref payload)
                        if payload.code == Some(sidecarkit::EXIT_EVICTED) || payload.code == Some(0)
                );
                let entry = match event {
                    CommandEvent::Stdout(bytes) | CommandEvent::Stderr(bytes) => Some((
                        "buddy".to_string(),
                        String::from_utf8_lossy(&bytes).trim_end().to_string(),
                    )),
                    CommandEvent::Terminated(payload) => Some((
                        "buddy".to_string(),
                        format!("agent-buddy-daemon exited: {payload:?}"),
                    )),
                    CommandEvent::Error(error) => Some((
                        "buddy".to_string(),
                        format!("agent-buddy-daemon error: {error}"),
                    )),
                    _ => None,
                };
                if let Some((stream, message)) = entry {
                    let log = SidecarLog {
                        timestamp: timestamp(),
                        stream,
                        message,
                    };
                    let manager = app_for_logs.state::<Arc<BuddySidecarManager<R>>>();
                    {
                        let mut state = lock(&manager.state);
                        state.logs.push_back(log.clone());
                        while state.logs.len() > MAX_LOG_LINES {
                            state.logs.pop_front();
                        }
                    }
                    let _ = app_for_logs.emit("buddy://log", &log);
                    if evicted_or_adopted {
                        let still_current = lock(&manager.state).generation == spawn_generation;
                        if !still_current {
                            continue;
                        }
                        let replacement =
                            probe_live_buddy(&endpoint_for_events, discovery_for_events.as_deref());
                        let mut state = lock(&manager.state);
                        if state.generation == spawn_generation {
                            state.child = None;
                            state.lifecycle = None;
                            if let Some(info) = replacement {
                                state.status =
                                    adopted_status(&endpoint_for_events, info, Some(timestamp()));
                            } else {
                                state.status = BuddySidecarStatus::stopped_after_live_probe_failed(
                                    endpoint_for_events.clone(),
                                    state.status.http_addr.clone(),
                                );
                            }
                            emit_buddy_status(&app_for_logs, &state.status);
                        }
                    }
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

        let deadline = Instant::now() + READY_TIMEOUT;
        while Instant::now() < deadline {
            if self.shutting_down.load(Ordering::Acquire) {
                let _ = self.stop_inner();
                return Err("Desktop is shutting down".to_string());
            }
            {
                let state = lock(&self.state);
                if state.generation == spawn_generation
                    && state.child.is_none()
                    && state.status.adopted
                    && state.status.state == SidecarState::Running
                {
                    return Ok(state.status.clone());
                }
            }
            if let Some(info) = probe_live_buddy(endpoint, discovery_path) {
                let is_spawned_child =
                    info.pid == Some(pid) || (info.pid.is_none() && replacing_pid.is_none());
                if is_spawned_child {
                    let already_adopted = {
                        let state = lock(&self.state);
                        (state.generation == spawn_generation
                            && state.child.is_none()
                            && state.status.adopted
                            && state.status.state == SidecarState::Running)
                            .then(|| state.status.clone())
                    };
                    if let Some(adopted) = already_adopted {
                        return Ok(adopted);
                    }
                    self.push_log(
                        "buddy",
                        format!(
                            "agent-buddy-daemon ready on {endpoint} (http={})",
                            info.http_addr.as_deref().unwrap_or("unknown")
                        ),
                    );
                    let mut state = lock(&self.state);
                    if state.generation == spawn_generation
                        && state.child.is_none()
                        && state.status.adopted
                        && state.status.state == SidecarState::Running
                    {
                        return Ok(state.status.clone());
                    }
                    state.status = bundled_status(endpoint, pid, info, started_at);
                    emit_buddy_status(&self.app, &state.status);
                    return Ok(state.status.clone());
                } else if replacing_pid.is_none_or(|old| info.pid != Some(old)) {
                    let mut state = lock(&self.state);
                    if state.generation == spawn_generation && state.child.is_none() {
                        if !(state.status.adopted && state.status.state == SidecarState::Running) {
                            state.status = adopted_status(endpoint, info, Some(timestamp()));
                            emit_buddy_status(&self.app, &state.status);
                        }
                        return Ok(state.status.clone());
                    }
                }
            }
            std::thread::sleep(Duration::from_millis(150));
        }

        let _ = self.stop_inner();
        self.fail(
            endpoint,
            format!("agent-buddy-daemon did not become ready on {endpoint}"),
        )
    }

    pub fn emit_daemon_event(&self, event: BuddyEvent) -> Result<bool, String> {
        if is_buddy_disabled_by_env() {
            return Ok(false);
        }
        let endpoint = {
            let state = lock(&self.state);
            if state.status.endpoint.trim().is_empty() {
                resolve_endpoint()
            } else {
                state.status.endpoint.clone()
            }
        };
        let client = {
            let mut state = lock(&self.state);
            let existing_ok = state
                .emitter
                .as_ref()
                .is_some_and(BuddyClient::is_connected);
            if !existing_ok {
                let fresh = BuddyClient::try_connect_to(&endpoint);
                if fresh.is_connected() {
                    state.emitter = Some(fresh.clone());
                    Some(fresh)
                } else {
                    state.emitter = None;
                    None
                }
            } else {
                state.emitter.clone()
            }
        };
        match client {
            Some(c) => Ok(c.emit(event)),
            None => Ok(false),
        }
    }

    pub fn query_snapshot(&self, session: Option<String>) -> Result<DaemonSnapshot, String> {
        let status = self.inspect();
        if status.mode == "disabled" {
            return Err("agent-buddy is disabled by AGENT_BUDDY_DISABLE".to_string());
        }
        let client = BuddyClient::try_connect_to(&status.endpoint);
        if client.is_connected() {
            if let Some(snapshot) = client.query(session.as_deref(), PROBE_TIMEOUT) {
                return Ok(snapshot);
            }
        }
        if let Some(snapshot_url) = status.snapshot_url.as_deref() {
            return fetch_http_snapshot(snapshot_url, session.as_deref());
        }
        Err(format!(
            "agent-buddy-daemon is not reachable on {}",
            status.endpoint
        ))
    }

    pub fn stop_for_upgrade(&self) -> BuddySidecarStatus {
        let _guard = lock(&self.lifecycle_lock);
        self.stop_inner()
    }

    pub fn shutdown(&self) -> BuddySidecarStatus {
        self.shutting_down.store(true, Ordering::Release);
        let _guard = lock(&self.lifecycle_lock);
        self.stop_inner()
    }

    fn stop_inner(&self) -> BuddySidecarStatus {
        let endpoint = resolve_endpoint();
        let (child, lifecycle, was_adopted) = {
            let mut state = lock(&self.state);
            state.generation = state.generation.wrapping_add(1);
            (
                state.child.take(),
                state.lifecycle.take(),
                state.status.adopted,
            )
        };
        if was_adopted || (child.is_none() && lifecycle.is_none()) {
            let mut state = lock(&self.state);
            state.status = BuddySidecarStatus::stopped(endpoint);
            emit_buddy_status(&self.app, &state.status);
            return state.status.clone();
        }
        let cleanup_result = terminate_owned_processes(child, lifecycle, false);
        let mut state = lock(&self.state);
        state.status = match cleanup_result {
            Ok(()) => BuddySidecarStatus::stopped(endpoint),
            Err(error) => BuddySidecarStatus::failed(
                endpoint,
                format!("owned agent-buddy-daemon cleanup failed: {error}"),
            ),
        };
        emit_buddy_status(&self.app, &state.status);
        state.status.clone()
    }

    fn fail(&self, endpoint: &str, error: String) -> Result<BuddySidecarStatus, String> {
        let mut state = lock(&self.state);
        state.status = BuddySidecarStatus::failed(endpoint.to_string(), error.clone());
        emit_buddy_status(&self.app, &state.status);
        Err(error)
    }
}

fn fetch_http_snapshot(
    snapshot_url: &str,
    session: Option<&str>,
) -> Result<DaemonSnapshot, String> {
    let client = Client::builder()
        .connect_timeout(PROBE_TIMEOUT)
        .timeout(PROBE_TIMEOUT)
        .build()
        .map_err(|error| error.to_string())?;
    let mut url = snapshot_url.to_string();
    if let Some(session_id) = session.filter(|s| !s.trim().is_empty()) {
        url.push_str("?session=");
        url.push_str(session_id.trim());
    }
    let response = client
        .get(&url)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        return Err(format!("agent-buddy snapshot HTTP {}", response.status()));
    }
    response
        .json::<DaemonSnapshot>()
        .map_err(|error| error.to_string())
}

fn emit_buddy_status<R: Runtime>(app: &AppHandle<R>, status: &BuddySidecarStatus) {
    if let Some(lifecycle) = app.try_state::<Arc<crate::desktop_lifecycle::DesktopLifecycleState>>()
    {
        // `daemon_ready` reflects a real Running handshake only; a disabled Buddy
        // is exempted from the readiness prerequisite in `complete_startup_ready`.
        lifecycle.mark_daemon_ready(
            app,
            status.state == SidecarState::Running,
            status.mode == "disabled",
        );
        crate::complete_startup_ready(app, status.mode == "disabled");
    }
    let _ = app.emit("buddy://status", status);
}

#[cfg(test)]
pub(crate) fn emit_buddy_status_for_test<R: Runtime>(
    app: &AppHandle<R>,
    status: &BuddySidecarStatus,
) {
    emit_buddy_status(app, status);
}

fn lock<T>(state: &Mutex<T>) -> MutexGuard<'_, T> {
    state.lock().unwrap_or_else(|error| error.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::desktop_lifecycle::StartupPhase;
    use std::io::{Read, Write};
    use std::net::{Ipv4Addr, TcpListener};

    #[test]
    fn resolves_http_addr_from_pong_then_discovery_file() {
        let discovery = BuddyDiscoveryFile {
            pid: Some(1234),
            endpoint: Some(r"\\.\pipe\agent-buddy-v1".to_string()),
            http_addr: Some("127.0.0.1:49888".to_string()),
            ..BuddyDiscoveryFile::default()
        };
        assert_eq!(
            resolve_http_addr(
                Some("127.0.0.1:50123".to_string()),
                Some(&discovery),
                r"\\.\pipe\agent-buddy-v1"
            ),
            Some("127.0.0.1:50123".to_string())
        );
        assert_eq!(
            resolve_http_addr(None, Some(&discovery), r"\\.\pipe\agent-buddy-v1"),
            Some("127.0.0.1:49888".to_string())
        );
    }

    #[test]
    fn adopted_status_marks_adopted_and_builds_stream_urls() {
        let status = adopted_status(
            r"\\.\pipe\agent-buddy-v1",
            BuddyProbeInfo {
                pid: Some(9001),
                version: Some("0.3.0".to_string()),
                protocol_version: Some(2),
                http_addr: Some("127.0.0.1:9770".to_string()),
            },
            Some("100".to_string()),
        );
        assert_eq!(status.state, SidecarState::Running);
        assert_eq!(status.mode, "adopted");
        assert!(status.adopted);
        assert_eq!(status.pid, Some(9001));
        assert_eq!(status.ws_url.as_deref(), Some("ws://127.0.0.1:9770/v1/ws"));
        assert_eq!(
            status.sse_url.as_deref(),
            Some("http://127.0.0.1:9770/v1/events")
        );
        assert_eq!(
            status.snapshot_url.as_deref(),
            Some("http://127.0.0.1:9770/v1/snapshot")
        );
    }

    #[test]
    fn shutdown_on_adopted_manager_does_not_fail_or_require_child() {
        let app = tauri::test::mock_app();
        let manager = BuddySidecarManager::new(app.handle().clone());
        {
            let mut state = lock(&manager.state);
            state.status = adopted_status(
                r"\\.\pipe\agent-buddy-v1",
                BuddyProbeInfo {
                    pid: Some(4242),
                    version: Some("0.3.0".to_string()),
                    protocol_version: Some(2),
                    http_addr: Some("127.0.0.1:9770".to_string()),
                },
                Some("10".to_string()),
            );
        }
        let stopped = manager.shutdown();
        assert_eq!(stopped.state, SidecarState::Stopped);
        assert!(!stopped.adopted);
    }

    #[test]
    fn fetch_http_snapshot_parses_v2_daemon_snapshot() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let body = serde_json::json!({
            "protocol_version": 2,
            "seq": 7,
            "timestamp_ms": 1733320000000_u64,
            "yielded": false,
            "active_focus": {
                "app": "maya",
                "hwnd": 1024,
                "label": "persp"
            },
            "sessions": [{
                "session": "lead-1",
                "role": "lead",
                "label": "Maya Lead",
                "dcc_type": "maya",
                "status": "busy",
                "detail": "Exporting FBX",
                "progress": 0.5,
                "orav_phase": "act",
                "orav_ok": null,
                "spawned_at_ms": 1733319990000_u64,
                "updated_at_ms": 1733320000000_u64
            }],
            "recent_events": []
        })
        .to_string();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut req = [0_u8; 2048];
            let _ = stream.read(&mut req);
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            stream.write_all(resp.as_bytes()).unwrap();
        });

        let snapshot =
            fetch_http_snapshot(&format!("http://127.0.0.1:{port}/v1/snapshot"), None).unwrap();
        server.join().unwrap();
        assert_eq!(snapshot.protocol_version, 2);
        assert_eq!(snapshot.seq, 7);
        assert_eq!(snapshot.sessions.len(), 1);
        assert_eq!(snapshot.sessions[0].session, "lead-1");
    }

    #[test]
    fn bundled_daemon_args_forward_endpoint_and_optional_http_addr() {
        assert_eq!(
            build_bundled_daemon_args(r"\\.\pipe\agent-buddy-qa", Some("127.0.0.1:53220")),
            vec![
                "daemon",
                "--endpoint",
                r"\\.\pipe\agent-buddy-qa",
                "--http-addr",
                "127.0.0.1:53220",
                "--no-guardian"
            ]
        );
        assert_eq!(
            build_bundled_daemon_args("/tmp/buddy.sock", None),
            vec![
                "daemon",
                "--endpoint",
                "/tmp/buddy.sock",
                "--http-addr",
                "127.0.0.1:0",
                "--no-guardian"
            ]
        );
    }

    #[test]
    fn parse_reported_version_handles_prefixed_and_bare_semver() {
        assert_eq!(
            parse_reported_version("agent-buddy-daemon 0.4.0\n").as_deref(),
            Some("0.4.0")
        );
        assert_eq!(parse_reported_version("v0.3.1").as_deref(), Some("0.3.1"));
        assert_eq!(parse_reported_version("invalid"), None);
    }

    #[test]
    fn stopped_keeping_http_preserves_fallback_without_reporting_running() {
        let status = BuddySidecarStatus::stopped_keeping_http(
            resolve_endpoint(),
            Some("127.0.0.1:49888".to_string()),
        );
        assert_eq!(status.state, SidecarState::Stopped);
        assert_eq!(status.mode, "stopped");
        assert!(status.http_addr.is_some());
        assert!(status.snapshot_url.is_some());

        let app = tauri::test::mock_app();
        let lifecycle = Arc::new(crate::desktop_lifecycle::DesktopLifecycleState::new(None));
        app.manage(Arc::clone(&lifecycle));
        lifecycle.set_startup_phase(app.handle(), StartupPhase::WindowRevealed);
        emit_buddy_status_for_test(app.handle(), &status);
        let snapshot = lifecycle.startup_snapshot();
        assert_eq!(snapshot.phase, StartupPhase::WindowRevealed.as_str());
        assert!(!snapshot.daemon_ready);
    }

    #[test]
    fn stopped_after_live_probe_failed_keeps_http_fallback() {
        let status = BuddySidecarStatus::stopped_after_live_probe_failed(
            resolve_endpoint(),
            Some("127.0.0.1:49888".to_string()),
        );
        assert_eq!(status.state, SidecarState::Stopped);
        assert_eq!(status.mode, "stopped");
        assert_eq!(
            status.snapshot_url.as_deref(),
            Some("http://127.0.0.1:49888/v1/snapshot")
        );
    }

    #[test]
    fn discovery_read_is_bounded_and_diagnostics_sanitize_version() {
        let temp = std::env::temp_dir().join(format!(
            "dcc-buddy-discovery-diag-{}-{}",
            std::process::id(),
            timestamp()
        ));
        let _ = std::fs::create_dir_all(&temp);
        let log = temp.join("startup-diag.log");
        let discovery = test_discovery_path(temp.as_os_str());
        std::fs::write(
            &discovery,
            serde_json::json!({
                "pid": null,
                "version": "0.3.9\r\n\u{0007}injected",
                "endpoint": "\\\\.\\pipe\\agent-buddy-v1"
            })
            .to_string(),
        )
        .unwrap();

        // Process-wide startup log env is set only while this test holds the lock,
        // and restored on drop so other tests in the same binary are unaffected.
        struct LogEnvGuard(Option<std::ffi::OsString>);
        impl Drop for LogEnvGuard {
            fn drop(&mut self) {
                unsafe {
                    match self.0.take() {
                        Some(value) => std::env::set_var("DCC_MCP_DESKTOP_STARTUP_LOG", value),
                        None => std::env::remove_var("DCC_MCP_DESKTOP_STARTUP_LOG"),
                    }
                }
            }
        }
        static DIAG_ENV_LOCK: Mutex<()> = Mutex::new(());
        let _env_guard = DIAG_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let _log_env = LogEnvGuard(std::env::var_os("DCC_MCP_DESKTOP_STARTUP_LOG"));
        unsafe { std::env::set_var("DCC_MCP_DESKTOP_STARTUP_LOG", &log) };

        BuddySidecarManager::<tauri::Wry>::inspect_discovery(&resolve_endpoint(), Some(&discovery));
        let contents = std::fs::read_to_string(&log).unwrap_or_default();
        assert!(contents.contains("pid_present=false pid_alive=false"));
        assert!(!contents.contains("pid_present=false pid_alive=true"));
        assert!(contents.contains("version=0.3.9injected"));
        assert!(!contents.contains('\u{0007}'));
        drop(_log_env);
        drop(_env_guard);

        std::fs::write(
            &discovery,
            serde_json::json!({
                "pid": std::process::id(),
                "version": "x".repeat(100 * 1024),
                "endpoint": "\\\\.\\pipe\\agent-buddy-v1"
            })
            .to_string(),
        )
        .unwrap();
        assert!(read_discovery_file(&discovery).is_none());
        std::fs::write(&discovery, "{}").unwrap();
        assert!(read_discovery_file(&discovery).is_some());
        let _ = std::fs::remove_dir_all(&temp);
    }

    #[test]
    fn version_upgrade_policy_compares_semver_and_takeover() {
        assert!(should_upgrade_live_buddy(
            Some("0.4.0"),
            Some("0.3.0"),
            false
        ));
        assert!(!should_upgrade_live_buddy(
            Some("0.3.0"),
            Some("0.3.0"),
            false
        ));
        assert!(!should_upgrade_live_buddy(
            Some("0.2.0"),
            Some("0.3.0"),
            false
        ));
        assert!(!should_upgrade_live_buddy(None, Some("0.3.0"), false));
        assert!(should_upgrade_live_buddy(
            Some("0.3.0"),
            Some("0.3.0"),
            true
        ));
        assert!(should_upgrade_live_buddy(
            Some("0.4.0"),
            Some("0.4.0-rc.1"),
            false
        ));
        assert!(!should_upgrade_live_buddy(
            Some("0.4.0-rc.1"),
            Some("0.4.0"),
            false
        ));
        assert!(should_upgrade_live_buddy(
            Some("0.4.0-beta.11"),
            Some("0.4.0-beta.2"),
            false
        ));
        assert!(!should_upgrade_live_buddy(
            Some("0.4.0+build.2"),
            Some("0.4.0+build.1"),
            false
        ));
    }
}
