use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::env;
use std::fs;
use std::hash::{Hash, Hasher};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::{Arc, Condvar, Mutex, Weak};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, Runtime};
use uuid::Uuid;

const PROFILE_FILE: &str = "agent-profiles.json";
pub const ACP_PERMISSION_REQUEST_EVENT: &str = "acp-permission-request";
const CANCEL_TIMEOUT: Duration = Duration::from_secs(5);
const PERMISSION_TIMEOUT: Duration = Duration::from_secs(300);

type PermissionNotifier<'a> =
    dyn Fn(&AcpPermissionRequestEvent) -> Result<(), String> + Send + Sync + 'a;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentProfile {
    pub id: String,
    pub name: String,
    pub description: String,
    pub transport: String,
    pub command: Option<String>,
    pub args: Vec<String>,
    pub endpoint: Option<String>,
    pub model: Option<String>,
    pub system_prompt: String,
    pub skills: Vec<String>,
    pub dcc_mcp_enabled: bool,
    pub enabled: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct AgentSkill {
    pub id: String,
    pub name: String,
    pub description: String,
    pub source: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AgentChatRequest {
    pub profile: AgentProfile,
    pub prompt: String,
    pub gateway_url: String,
    #[serde(default)]
    pub history: Vec<AgentTurn>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AgentTurn {
    pub role: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct AgentChatResponse {
    pub text: String,
    pub session_id: Option<String>,
    pub transport: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stop_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AcpPermissionRequestEvent {
    pub request_id: String,
    pub profile_id: String,
    pub session_id: String,
    pub tool_call: Value,
    pub options: Value,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum AcpPermissionDecision {
    Selected {
        #[serde(rename = "optionId", alias = "option_id")]
        option_id: String,
    },
    Cancelled,
}

impl AcpPermissionDecision {
    fn into_rpc_outcome(self) -> Value {
        match self {
            Self::Selected { option_id } => json!({
                "outcome": "selected",
                "optionId": option_id,
            }),
            Self::Cancelled => json!({ "outcome": "cancelled" }),
        }
    }
}

#[derive(Default)]
pub struct AgentSessionManager {
    sessions: Mutex<HashMap<String, Arc<AgentSessionEntry>>>,
    processes: ProcessRegistry,
}

#[derive(Default)]
struct ProcessRegistry {
    state: Mutex<ProcessRegistryState>,
}

#[derive(Default)]
struct ProcessRegistryState {
    closing: bool,
    children: Vec<Weak<Mutex<Child>>>,
    controls: Vec<Weak<SessionControl>>,
}

#[derive(Default)]
struct SessionControl {
    state: Mutex<SessionControlState>,
    cv: Condvar,
}

#[derive(Default)]
struct SessionControlState {
    in_flight: bool,
    turn_seq: u64,
    cancel_requested: bool,
    closing: bool,
    close_reason: Option<String>,
    pending: HashMap<String, PendingPermission>,
}

impl SessionControlState {
    fn is_turn_active(&self, target_turn: u64) -> bool {
        self.in_flight && self.turn_seq == target_turn && !self.closing
    }
}

struct PendingPermission {
    valid_option_ids: Vec<String>,
    decision: Option<AcpPermissionDecision>,
}

struct InFlightGuard<'a> {
    control: &'a SessionControl,
}

impl Drop for InFlightGuard<'_> {
    fn drop(&mut self) {
        let mut state = self
            .control
            .state
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        state.in_flight = false;
        state.cancel_requested = false;
        state.pending.clear();
        self.control.cv.notify_all();
    }
}

impl SessionControl {
    fn begin_close(&self, reason: &str) {
        let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
        state.closing = true;
        if state.close_reason.is_none() {
            state.close_reason = Some(reason.to_string());
        }
        for pending in state.pending.values_mut() {
            if pending.decision.is_none() {
                pending.decision = Some(AcpPermissionDecision::Cancelled);
            }
        }
        self.cv.notify_all();
    }
}

impl ProcessRegistry {
    fn ensure_open(&self) -> Result<(), String> {
        let state = self
            .state
            .lock()
            .map_err(|_| "ACP process registry is unavailable")?;
        if state.closing {
            return Err("Desktop is shutting down".to_string());
        }
        Ok(())
    }

    fn register(
        &self,
        child: &Arc<Mutex<Child>>,
        control: &Arc<SessionControl>,
    ) -> Result<(), String> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| "ACP process registry is unavailable")?;
        if state.closing {
            return Err("Desktop is shutting down".to_string());
        }
        state.children.retain(|child| child.strong_count() > 0);
        state.children.push(Arc::downgrade(child));
        state.controls.retain(|control| control.strong_count() > 0);
        state.controls.push(Arc::downgrade(control));
        Ok(())
    }

    fn stop_all(&self) {
        let (children, controls) = {
            let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
            state.closing = true;
            let children = state
                .children
                .drain(..)
                .filter_map(|child| child.upgrade())
                .collect::<Vec<_>>();
            let controls = state
                .controls
                .drain(..)
                .filter_map(|control| control.upgrade())
                .collect::<Vec<_>>();
            (children, controls)
        };
        for control in controls {
            control.begin_close("Desktop is shutting down");
        }
        for child in children {
            terminate_child(&mut child.lock().unwrap_or_else(|error| error.into_inner()));
        }
    }
}

struct AgentSessionEntry {
    fingerprint: String,
    session_id: String,
    stdin: Arc<Mutex<ChildStdin>>,
    child: Arc<Mutex<Child>>,
    control: Arc<SessionControl>,
    session: Mutex<AgentSession>,
}

struct AgentSession {
    child: Arc<Mutex<Child>>,
    stdin: Arc<Mutex<ChildStdin>>,
    reader: BufReader<ChildStdout>,
    control: Arc<SessionControl>,
    session_id: String,
    next_request_id: i64,
    prompt_count: usize,
}

impl Drop for AgentSession {
    fn drop(&mut self) {
        terminate_child(&mut self.child.lock().unwrap_or_else(|error| error.into_inner()));
    }
}

impl AgentSessionManager {
    pub fn stop_all(&self) {
        self.processes.stop_all();
        if let Ok(mut sessions) = self.sessions.lock() {
            sessions.clear();
        }
    }

    pub fn close(&self, profile_id: &str) {
        let removed = self
            .sessions
            .lock()
            .ok()
            .and_then(|mut sessions| sessions.remove(profile_id));
        if let Some(entry) = removed {
            entry.control.begin_close("ACP session was closed");
        }
    }

    #[cfg(test)]
    pub fn run_prompt(&self, request: AgentChatRequest) -> Result<AgentChatResponse, String> {
        self.run_prompt_inner(request, None, PERMISSION_TIMEOUT)
    }

    pub fn run_prompt_with_permission_notifier<F>(
        &self,
        request: AgentChatRequest,
        on_permission: F,
    ) -> Result<AgentChatResponse, String>
    where
        F: Fn(&AcpPermissionRequestEvent) -> Result<(), String> + Send + Sync,
    {
        self.run_prompt_inner(request, Some(&on_permission), PERMISSION_TIMEOUT)
    }

    pub fn respond_permission(
        &self,
        request_id: &str,
        decision: AcpPermissionDecision,
    ) -> Result<(), String> {
        if request_id.trim().is_empty() {
            return Err("permission request id cannot be empty".to_string());
        }
        let entries = self
            .sessions
            .lock()
            .map_err(|_| "ACP session registry lock is poisoned".to_string())?
            .values()
            .cloned()
            .collect::<Vec<_>>();
        for entry in entries {
            let mut state = entry
                .control
                .state
                .lock()
                .map_err(|_| "ACP session control lock is poisoned".to_string())?;
            if !state.pending.contains_key(request_id) {
                continue;
            }
            if state.closing || state.cancel_requested {
                return Err(format!(
                    "permission request {request_id} is no longer active"
                ));
            }
            if let AcpPermissionDecision::Selected { ref option_id } = decision {
                if option_id.trim().is_empty() {
                    return Err("permission optionId cannot be empty".to_string());
                }
                let pending = state.pending.get(request_id).expect("checked key exists");
                if !pending.valid_option_ids.is_empty()
                    && !pending.valid_option_ids.contains(option_id)
                {
                    return Err(format!("unknown permission optionId: {option_id}"));
                }
            }
            let pending = state
                .pending
                .get_mut(request_id)
                .expect("checked key exists");
            if pending.decision.is_some() {
                return Err(format!(
                    "permission request {request_id} was already resolved"
                ));
            }
            pending.decision = Some(decision);
            entry.control.cv.notify_all();
            return Ok(());
        }
        Err(format!(
            "unknown or already-resolved permission request: {request_id}"
        ))
    }

    pub fn cancel_turn(&self, profile_id: &str) -> Result<bool, String> {
        self.cancel_turn_with_timeout(profile_id, CANCEL_TIMEOUT)
    }

    fn cancel_turn_with_timeout(
        &self,
        profile_id: &str,
        timeout: Duration,
    ) -> Result<bool, String> {
        if profile_id.trim().is_empty() {
            return Err("agent profile id cannot be empty".to_string());
        }
        let Some(entry) = self
            .sessions
            .lock()
            .map_err(|_| "ACP session registry lock is poisoned".to_string())?
            .get(profile_id)
            .cloned()
        else {
            return Ok(false);
        };

        let target_turn = {
            let mut state = entry
                .control
                .state
                .lock()
                .map_err(|_| "ACP session control lock is poisoned".to_string())?;
            if !state.in_flight {
                return Ok(false);
            }
            state.cancel_requested = true;
            for pending in state.pending.values_mut() {
                if pending.decision.is_none() {
                    pending.decision = Some(AcpPermissionDecision::Cancelled);
                }
            }
            state.turn_seq
        };

        if let Err(error) = write_json_locked(
            &entry.stdin,
            json!({
                "jsonrpc": "2.0",
                "method": "session/cancel",
                "params": {
                    "sessionId": entry.session_id
                }
            }),
        ) {
            entry.control.begin_close("ACP session/cancel write failed");
            terminate_child(
                &mut entry
                    .child
                    .lock()
                    .unwrap_or_else(|error| error.into_inner()),
            );
            self.evict_if_current(profile_id, &entry);
            return Err(error);
        }

        // Notify after writing session/cancel so the agent observes cancellation before
        // pending permission requests receive their cancelled outcomes.
        entry.control.cv.notify_all();

        let state = entry
            .control
            .state
            .lock()
            .map_err(|_| "ACP session control lock is poisoned".to_string())?;
        let (mut state, wait_result) = entry
            .control
            .cv
            .wait_timeout_while(state, timeout, |state| state.is_turn_active(target_turn))
            .map_err(|_| "ACP session control lock is poisoned".to_string())?;
        if wait_result.timed_out() && state.is_turn_active(target_turn) {
            state.closing = true;
            if state.close_reason.is_none() {
                state.close_reason = Some("ACP turn cancellation timed out".to_string());
            }
            for pending in state.pending.values_mut() {
                if pending.decision.is_none() {
                    pending.decision = Some(AcpPermissionDecision::Cancelled);
                }
            }
            entry.control.cv.notify_all();
            drop(state);
            terminate_child(
                &mut entry
                    .child
                    .lock()
                    .unwrap_or_else(|error| error.into_inner()),
            );
            self.evict_if_current(profile_id, &entry);
            return Err(
                "ACP agent did not respond to session/cancel in time; session was terminated"
                    .to_string(),
            );
        }
        Ok(true)
    }

    fn run_prompt_inner(
        &self,
        request: AgentChatRequest,
        on_permission: Option<&PermissionNotifier<'_>>,
        permission_timeout: Duration,
    ) -> Result<AgentChatResponse, String> {
        validate_chat_request(&request)?;
        let fingerprint = profile_fingerprint(&request.profile, &request.gateway_url)?;
        let entry = self.get_or_create_session(&request, &fingerprint)?;
        let result = entry
            .session
            .lock()
            .map_err(|_| "ACP session lock is poisoned".to_string())?
            .prompt(&request, on_permission, permission_timeout);
        if result.is_err() {
            self.evict_if_current(&request.profile.id, &entry);
        }
        result
    }

    fn evict_if_current(&self, profile_id: &str, entry: &Arc<AgentSessionEntry>) {
        if let Ok(mut sessions) = self.sessions.lock() {
            if sessions
                .get(profile_id)
                .is_some_and(|current| Arc::ptr_eq(current, entry))
            {
                sessions.remove(profile_id);
            }
        }
    }

    fn get_or_create_session(
        &self,
        request: &AgentChatRequest,
        fingerprint: &str,
    ) -> Result<Arc<AgentSessionEntry>, String> {
        let mut sessions = self
            .sessions
            .lock()
            .map_err(|_| "ACP session registry lock is poisoned".to_string())?;
        self.processes.ensure_open()?;
        if let Some(entry) = sessions.get(&request.profile.id) {
            if entry.fingerprint == fingerprint {
                return Ok(Arc::clone(entry));
            }
        }
        if let Some(removed) = sessions.remove(&request.profile.id) {
            removed
                .control
                .begin_close("ACP session configuration changed");
        }
        let session = AgentSession::start(&request.profile, &request.gateway_url, &self.processes)?;
        let entry = Arc::new(AgentSessionEntry {
            fingerprint: fingerprint.to_string(),
            session_id: session.session_id.clone(),
            stdin: Arc::clone(&session.stdin),
            child: Arc::clone(&session.child),
            control: Arc::clone(&session.control),
            session: Mutex::new(session),
        });
        sessions.insert(request.profile.id.clone(), Arc::clone(&entry));
        Ok(entry)
    }
}

pub fn list_profiles<R: Runtime>(app: &AppHandle<R>) -> Result<Vec<AgentProfile>, String> {
    let path = profile_path(app)?;
    if !path.exists() {
        return Ok(Vec::new());
    }
    let content = fs::read_to_string(&path)
        .map_err(|error| format!("failed to read {}: {error}", path.display()))?;
    serde_json::from_str(&content)
        .map_err(|error| format!("failed to parse {}: {error}", path.display()))
}

pub fn save_profile<R: Runtime>(
    app: &AppHandle<R>,
    profile: AgentProfile,
) -> Result<Vec<AgentProfile>, String> {
    validate_profile(&profile)?;
    let mut profiles = list_profiles(app)?;
    if let Some(existing) = profiles.iter_mut().find(|item| item.id == profile.id) {
        *existing = profile;
    } else {
        profiles.push(profile);
    }
    write_profiles(app, &profiles)?;
    Ok(profiles)
}

pub fn delete_profile<R: Runtime>(
    app: &AppHandle<R>,
    profile_id: String,
) -> Result<Vec<AgentProfile>, String> {
    if profile_id.trim().is_empty() {
        return Err("agent profile id cannot be empty".to_string());
    }
    let profiles = list_profiles(app)?
        .into_iter()
        .filter(|profile| profile.id != profile_id)
        .collect::<Vec<_>>();
    write_profiles(app, &profiles)?;
    Ok(profiles)
}

pub fn list_skills() -> Vec<AgentSkill> {
    let mut skills = Vec::new();
    for (source, root) in skill_roots() {
        collect_skills(&root, &source, &mut skills);
    }
    skills.sort_by(|left, right| left.name.cmp(&right.name));
    skills.dedup_by(|left, right| left.id == right.id);
    skills
}

pub async fn run_prompt<R: Runtime>(
    manager: Arc<AgentSessionManager>,
    app: AppHandle<R>,
    request: AgentChatRequest,
) -> Result<AgentChatResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        manager.run_prompt_with_permission_notifier(request, move |event| {
            app.emit(ACP_PERMISSION_REQUEST_EVENT, event)
                .map_err(|error| format!("failed to emit ACP permission request: {error}"))
        })
    })
    .await
    .map_err(|error| format!("agent task failed to join: {error}"))?
}

#[cfg(test)]
fn run_prompt_blocking(request: AgentChatRequest) -> Result<AgentChatResponse, String> {
    validate_chat_request(&request)?;
    let mut session = AgentSession::start(
        &request.profile,
        &request.gateway_url,
        &ProcessRegistry::default(),
    )?;
    session.prompt(&request, None, PERMISSION_TIMEOUT)
}

impl AgentSession {
    fn start(
        profile: &AgentProfile,
        gateway_url: &str,
        processes: &ProcessRegistry,
    ) -> Result<Self, String> {
        let command = profile
            .command
            .as_deref()
            .filter(|value| !value.trim().is_empty())
            .ok_or_else(|| "ACP agent command is empty".to_string())?;
        let mut child = build_agent_command(command, &profile.args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| format!("failed to start ACP agent {command}: {error}"))?;
        let stdin = match child.stdin.take() {
            Some(stdin) => Arc::new(Mutex::new(stdin)),
            None => {
                terminate_child(&mut child);
                return Err("ACP agent stdin is unavailable".to_string());
            }
        };
        let stdout = match child.stdout.take() {
            Some(stdout) => stdout,
            None => {
                terminate_child(&mut child);
                return Err("ACP agent stdout is unavailable".to_string());
            }
        };
        let child = Arc::new(Mutex::new(child));
        let control = Arc::new(SessionControl::default());
        if let Err(error) = processes.register(&child, &control) {
            terminate_child(&mut child.lock().unwrap_or_else(|error| error.into_inner()));
            return Err(error);
        }
        let mut reader = BufReader::new(stdout);
        let session_id = match initialize_acp_session(&stdin, &mut reader, profile, gateway_url) {
            Ok(session_id) => session_id,
            Err(error) => {
                terminate_child(&mut child.lock().unwrap_or_else(|error| error.into_inner()));
                return Err(error);
            }
        };
        Ok(Self {
            child,
            stdin,
            reader,
            control,
            session_id,
            next_request_id: 2,
            prompt_count: 0,
        })
    }

    fn prompt(
        &mut self,
        request: &AgentChatRequest,
        on_permission: Option<&PermissionNotifier<'_>>,
        permission_timeout: Duration,
    ) -> Result<AgentChatResponse, String> {
        let request_id = self.next_request_id;
        self.next_request_id += 1;
        let prompt = if self.prompt_count == 0 {
            compose_prompt(request)
        } else {
            request.prompt.trim().to_string()
        };
        {
            let state = self
                .control
                .state
                .lock()
                .map_err(|_| "ACP session control lock is poisoned".to_string())?;
            if state.closing {
                return Err(state
                    .close_reason
                    .clone()
                    .unwrap_or_else(|| "ACP session is closing".to_string()));
            }
        }
        write_json_locked(
            &self.stdin,
            json!({
                "jsonrpc": "2.0",
                "id": request_id,
                "method": "session/prompt",
                "params": {
                    "sessionId": self.session_id,
                    "prompt": [{"type": "text", "text": prompt}]
                }
            }),
        )?;
        {
            let mut state = self
                .control
                .state
                .lock()
                .map_err(|_| "ACP session control lock is poisoned".to_string())?;
            if state.closing {
                return Err(state
                    .close_reason
                    .clone()
                    .unwrap_or_else(|| "ACP session is closing".to_string()));
            }
            state.turn_seq = state.turn_seq.wrapping_add(1);
            state.in_flight = true;
            state.cancel_requested = false;
            state.pending.clear();
        }
        let _in_flight_guard = InFlightGuard {
            control: &self.control,
        };
        let mut text = String::new();
        let permission_ctx = on_permission.map(|notifier| PermissionContext {
            profile_id: &request.profile.id,
            session_id: &self.session_id,
            control: &self.control,
            on_permission: notifier,
            timeout: permission_timeout,
        });
        let response = read_response(
            &mut self.reader,
            &self.stdin,
            request_id,
            &mut text,
            permission_ctx.as_ref(),
        )?;
        self.prompt_count += 1;
        if let Some(error) = response.get("error") {
            return Err(format!("ACP prompt failed: {error}"));
        }
        let stop_reason = response
            .get("result")
            .and_then(|result| result.get("stopReason"))
            .and_then(Value::as_str)
            .map(ToOwned::to_owned);
        if text.trim().is_empty() {
            text = response
                .get("result")
                .and_then(|result| result.get("text"))
                .and_then(Value::as_str)
                .unwrap_or(if stop_reason.as_deref() == Some("cancelled") {
                    "ACP prompt cancelled"
                } else {
                    "ACP agent completed without a text response"
                })
                .to_string();
        }
        Ok(AgentChatResponse {
            text,
            session_id: Some(self.session_id.clone()),
            transport: "acp".to_string(),
            stop_reason,
        })
    }
}

fn terminate_child(child: &mut Child) {
    if matches!(child.try_wait(), Ok(Some(_))) {
        return;
    }
    let _ = sidecarkit::terminate_process_tree(child.id());
    let _ = child.kill();
    let _ = child.wait();
}

fn build_agent_command(command: &str, args: &[String]) -> Command {
    let is_windows_script = cfg!(windows)
        && Path::new(command)
            .extension()
            .and_then(|extension| extension.to_str())
            .is_some_and(|extension| {
                matches!(extension.to_ascii_lowercase().as_str(), "cmd" | "bat")
            });
    let mut process = if is_windows_script {
        let mut process = Command::new("cmd");
        process.args(["/D", "/C", command]);
        process
    } else {
        Command::new(command)
    };
    process.args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        process.creation_flags(0x08000000);
    }
    process
}

fn initialize_acp_session(
    stdin: &Arc<Mutex<ChildStdin>>,
    reader: &mut BufReader<ChildStdout>,
    profile: &AgentProfile,
    gateway_url: &str,
) -> Result<String, String> {
    write_json_locked(
        stdin,
        json!({
            "jsonrpc": "2.0",
            "id": 0,
            "method": "initialize",
            "params": {
                "protocolVersion": 1,
                "clientCapabilities": {},
                "clientInfo": {
                    "name": "dcc-mcp-desktop",
                    "version": env!("CARGO_PKG_VERSION")
                }
            }
        }),
    )?;
    let initialize = read_response(reader, stdin, 0, &mut String::new(), None)?;
    if let Some(error) = initialize.get("error") {
        return Err(format!("ACP initialize failed: {error}"));
    }
    let supports_http_mcp = initialize
        .get("result")
        .and_then(|result| result.get("agentCapabilities"))
        .and_then(|capabilities| capabilities.get("mcpCapabilities"))
        .and_then(|capabilities| capabilities.get("http"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let mut session_params = json!({
        "cwd": std::env::current_dir()
            .unwrap_or_else(|_| PathBuf::from("."))
            .to_string_lossy(),
        "mcpServers": []
    });
    let system_prompt = build_system_prompt(profile);
    if !system_prompt.trim().is_empty() {
        session_params["systemPrompt"] = json!({
            "mode": "append",
            "content": [{"type": "text", "text": system_prompt}]
        });
    }
    if profile.dcc_mcp_enabled && supports_http_mcp {
        session_params["mcpServers"] = json!([{
            "type": "http",
            "name": "dcc-mcp",
            "url": format!("{}/mcp", gateway_url.trim_end_matches('/'))
        }]);
    }
    write_json_locked(
        stdin,
        json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "session/new",
            "params": session_params
        }),
    )?;
    let session = read_response(reader, stdin, 1, &mut String::new(), None)?;
    if let Some(error) = session.get("error") {
        return Err(format!("ACP session creation failed: {error}"));
    }
    let session_id = session
        .get("result")
        .and_then(|result| result.get("sessionId"))
        .and_then(Value::as_str)
        .map(ToOwned::to_owned)
        .ok_or_else(|| "ACP session/new returned no sessionId".to_string())?;
    Ok(session_id)
}

fn validate_chat_request(request: &AgentChatRequest) -> Result<(), String> {
    if request.profile.transport != "acp" {
        return Err(format!(
            "transport {} is handled by the desktop stream client",
            request.profile.transport
        ));
    }
    if request.prompt.trim().is_empty() {
        return Err("agent prompt cannot be empty".to_string());
    }
    Ok(())
}

fn profile_fingerprint(profile: &AgentProfile, gateway_url: &str) -> Result<String, String> {
    let serialized = serde_json::to_string(&(profile, gateway_url))
        .map_err(|error| format!("failed to fingerprint ACP profile: {error}"))?;
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    serialized.hash(&mut hasher);
    Ok(format!("{:016x}", hasher.finish()))
}

fn compose_prompt(request: &AgentChatRequest) -> String {
    let mut output = String::new();
    for turn in request.history.iter().rev().take(24).rev() {
        let text = turn.text.trim();
        if text.is_empty() {
            continue;
        }
        output.push_str(match turn.role.as_str() {
            "assistant" => "Assistant",
            _ => "User",
        });
        output.push_str(":\n");
        output.push_str(text);
        output.push_str("\n\n");
    }
    if !output.is_empty() {
        output.insert_str(0, "Conversation context:\n");
        output.push_str("Current request:\n");
    }
    output.push_str(request.prompt.trim());
    output
}

fn build_system_prompt(profile: &AgentProfile) -> String {
    let mut sections = Vec::new();
    if !profile.system_prompt.trim().is_empty() {
        sections.push(profile.system_prompt.trim().to_string());
    }
    for skill_id in profile.skills.iter().take(12) {
        if let Some(content) = load_skill_content(skill_id) {
            sections.push(format!("Installed skill {skill_id}:\n{content}"));
        }
    }
    sections.join("\n\n")
}

struct PermissionContext<'a> {
    profile_id: &'a str,
    session_id: &'a str,
    control: &'a SessionControl,
    on_permission: &'a PermissionNotifier<'a>,
    timeout: Duration,
}

fn read_response<R: BufRead>(
    reader: &mut R,
    stdin: &Arc<Mutex<ChildStdin>>,
    expected_id: i64,
    text: &mut String,
    permission_ctx: Option<&PermissionContext<'_>>,
) -> Result<Value, String> {
    let mut line = String::new();
    loop {
        line.clear();
        let bytes = reader
            .read_line(&mut line)
            .map_err(|error| format!("failed to read ACP response: {error}"))?;
        if bytes == 0 {
            return Err("ACP agent closed stdout before the expected response".to_string());
        }
        let value: Value = match serde_json::from_str(line.trim()) {
            Ok(value) => value,
            Err(_) => continue,
        };
        let method = value.get("method").and_then(Value::as_str);
        if method == Some("session/update") {
            append_text(value.get("params"), text);
            continue;
        }
        if method == Some("session/request_permission") {
            if let Some(rpc_id) = value.get("id").filter(|id| !id.is_null()).cloned() {
                handle_permission_request(stdin, rpc_id, value.get("params"), permission_ctx)?;
                continue;
            }
        }
        if method.is_none() && value.get("id").and_then(Value::as_i64) == Some(expected_id) {
            return Ok(value);
        }
    }
}

fn handle_permission_request(
    stdin: &Arc<Mutex<ChildStdin>>,
    rpc_id: Value,
    params: Option<&Value>,
    permission_ctx: Option<&PermissionContext<'_>>,
) -> Result<(), String> {
    let Some(ctx) = permission_ctx else {
        return write_permission_response(stdin, rpc_id, AcpPermissionDecision::Cancelled);
    };
    let tool_call = params
        .and_then(|params| params.get("toolCall"))
        .cloned()
        .unwrap_or(Value::Null);
    let options = params
        .and_then(|params| params.get("options"))
        .cloned()
        .unwrap_or_else(|| json!([]));
    let valid_option_ids = options
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| item.get("optionId").and_then(Value::as_str))
        .map(ToOwned::to_owned)
        .collect::<Vec<_>>();
    let session_id = params
        .and_then(|params| params.get("sessionId"))
        .and_then(Value::as_str)
        .unwrap_or(ctx.session_id)
        .to_string();

    let request_id = Uuid::new_v4().to_string();
    {
        let mut state = ctx
            .control
            .state
            .lock()
            .map_err(|_| "ACP session control lock is poisoned".to_string())?;
        if state.closing {
            let reason = state
                .close_reason
                .clone()
                .unwrap_or_else(|| "ACP session is closing".to_string());
            drop(state);
            let _ = write_permission_response(stdin, rpc_id, AcpPermissionDecision::Cancelled);
            return Err(reason);
        }
        if state.cancel_requested {
            drop(state);
            return write_permission_response(stdin, rpc_id, AcpPermissionDecision::Cancelled);
        }
        state.pending.insert(
            request_id.clone(),
            PendingPermission {
                valid_option_ids,
                decision: None,
            },
        );
    }

    let event = AcpPermissionRequestEvent {
        request_id: request_id.clone(),
        profile_id: ctx.profile_id.to_string(),
        session_id,
        tool_call,
        options,
    };
    if (ctx.on_permission)(&event).is_err() {
        if let Ok(mut state) = ctx.control.state.lock() {
            state.pending.remove(&request_id);
        }
        return write_permission_response(stdin, rpc_id, AcpPermissionDecision::Cancelled);
    }

    let (decision, closing_reason) = {
        let state = ctx
            .control
            .state
            .lock()
            .map_err(|_| "ACP session control lock is poisoned".to_string())?;
        let (mut state, _) = ctx
            .control
            .cv
            .wait_timeout_while(state, ctx.timeout, |state| {
                !state.closing
                    && !state.cancel_requested
                    && state
                        .pending
                        .get(&request_id)
                        .and_then(|pending| pending.decision.as_ref())
                        .is_none()
            })
            .map_err(|_| "ACP session control lock is poisoned".to_string())?;
        let decision = resolve_permission_decision(
            state
                .pending
                .remove(&request_id)
                .and_then(|pending| pending.decision),
            state.cancel_requested,
        );
        let closing_reason = state.closing.then(|| {
            state
                .close_reason
                .clone()
                .unwrap_or_else(|| "ACP session is closing".to_string())
        });
        (decision, closing_reason)
    };

    if let Some(reason) = closing_reason {
        let _ = write_permission_response(stdin, rpc_id, AcpPermissionDecision::Cancelled);
        return Err(reason);
    }
    write_permission_response(stdin, rpc_id, decision)
}

fn resolve_permission_decision(
    decision: Option<AcpPermissionDecision>,
    cancel_requested: bool,
) -> AcpPermissionDecision {
    if cancel_requested {
        AcpPermissionDecision::Cancelled
    } else {
        decision.unwrap_or(AcpPermissionDecision::Cancelled)
    }
}

fn write_permission_response(
    stdin: &Arc<Mutex<ChildStdin>>,
    rpc_id: Value,
    decision: AcpPermissionDecision,
) -> Result<(), String> {
    write_json_locked(
        stdin,
        json!({
            "jsonrpc": "2.0",
            "id": rpc_id,
            "result": {
                "outcome": decision.into_rpc_outcome()
            }
        }),
    )
}

fn append_text(value: Option<&Value>, output: &mut String) {
    let Some(value) = value else { return };
    if let Some(text) = value.get("text").and_then(Value::as_str) {
        output.push_str(text);
    }
    if let Some(content) = value.get("content") {
        if let Some(text) = content.get("text").and_then(Value::as_str) {
            output.push_str(text);
        }
    }
    if let Some(update) = value.get("update") {
        append_text(Some(update), output);
    }
}

fn write_json_locked(writer: &Arc<Mutex<ChildStdin>>, value: Value) -> Result<(), String> {
    let mut guard = writer
        .lock()
        .map_err(|_| "ACP agent stdin lock is poisoned".to_string())?;
    write_json(&mut *guard, value)
}

fn write_json(writer: &mut impl Write, value: Value) -> Result<(), String> {
    serde_json::to_writer(&mut *writer, &value)
        .map_err(|error| format!("failed to encode ACP request: {error}"))?;
    writer
        .write_all(b"\n")
        .map_err(|error| format!("failed to write ACP request: {error}"))?;
    writer
        .flush()
        .map_err(|error| format!("failed to flush ACP request: {error}"))
}

fn validate_profile(profile: &AgentProfile) -> Result<(), String> {
    if profile.id.trim().is_empty() || profile.name.trim().is_empty() {
        return Err("agent profile id and name are required".to_string());
    }
    if !matches!(profile.transport.as_str(), "acp" | "stream" | "mcp") {
        return Err(format!(
            "unsupported agent transport: {}",
            profile.transport
        ));
    }
    if profile.transport == "acp"
        && profile
            .command
            .as_deref()
            .map(str::trim)
            .unwrap_or_default()
            .is_empty()
    {
        return Err("ACP profiles require a command".to_string());
    }
    if profile.transport == "stream"
        && profile
            .endpoint
            .as_deref()
            .map(str::trim)
            .unwrap_or_default()
            .is_empty()
    {
        return Err("stream profiles require an endpoint".to_string());
    }
    Ok(())
}

fn profile_path<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    app.path()
        .app_local_data_dir()
        .map(|path| path.join(PROFILE_FILE))
        .map_err(|error| format!("failed to resolve agent profile directory: {error}"))
}

fn write_profiles<R: Runtime>(app: &AppHandle<R>, profiles: &[AgentProfile]) -> Result<(), String> {
    let path = profile_path(app)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("failed to create {}: {error}", parent.display()))?;
    }
    let temporary = path.with_extension("json.tmp");
    let content = serde_json::to_string_pretty(profiles)
        .map_err(|error| format!("failed to serialize agent profiles: {error}"))?;
    fs::write(&temporary, content)
        .map_err(|error| format!("failed to write {}: {error}", temporary.display()))?;
    fs::rename(&temporary, &path)
        .map_err(|error| format!("failed to replace {}: {error}", path.display()))
}

fn skill_roots() -> Vec<(String, PathBuf)> {
    let home = env::var("USERPROFILE")
        .or_else(|_| env::var("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."));
    let mut roots = vec![
        ("dcc-mcp".to_string(), home.join(".dcc-mcp/skills")),
        ("codex".to_string(), home.join(".codex/skills")),
        ("claude".to_string(), home.join(".claude/skills")),
    ];
    if let Ok(registry) = env::var("DCC_MCP_REGISTRY_DIR") {
        roots.push((
            "registry".to_string(),
            PathBuf::from(registry).join("skills"),
        ));
    }
    roots
}

fn load_skill_content(skill_id: &str) -> Option<String> {
    let (source, name) = skill_id.split_once(':')?;
    if name.is_empty() || name.contains(['/', '\\']) || name == "." || name == ".." {
        return None;
    }
    let root = skill_roots()
        .into_iter()
        .find_map(|(candidate_source, root)| (candidate_source == source).then_some(root))?;
    let content = fs::read_to_string(root.join(name).join("SKILL.md")).ok()?;
    Some(content.chars().take(8_000).collect())
}

fn collect_skills(root: &Path, source: &str, output: &mut Vec<AgentSkill>) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|value| value.to_str()) else {
            continue;
        };
        let description = fs::read_to_string(path.join("SKILL.md"))
            .ok()
            .and_then(|content| {
                content
                    .lines()
                    .find(|line| !line.trim().is_empty())
                    .map(str::to_string)
            })
            .unwrap_or_else(|| "Local skill".to_string());
        output.push(AgentSkill {
            id: format!("{source}:{name}"),
            name: name.to_string(),
            description,
            source: source.to_string(),
        });
    }
}

#[cfg(test)]
mod tests {
    use super::{
        resolve_permission_decision, run_prompt_blocking, AcpPermissionDecision,
        AcpPermissionRequestEvent, AgentChatRequest, AgentProfile, AgentSessionManager, AgentTurn,
        SessionControlState,
    };
    use std::path::{Path, PathBuf};
    use std::sync::{mpsc, Arc};
    use std::time::{Duration, Instant};

    fn fixture_request(fixture: &Path, prompt: &str) -> AgentChatRequest {
        AgentChatRequest {
            profile: AgentProfile {
                id: "fixture".to_string(),
                name: "ACP Fixture".to_string(),
                description: String::new(),
                transport: "acp".to_string(),
                command: Some("node".to_string()),
                args: vec![fixture.to_string_lossy().into_owned()],
                endpoint: None,
                model: None,
                system_prompt: "Answer briefly.".to_string(),
                skills: Vec::new(),
                dcc_mcp_enabled: true,
                enabled: true,
                created_at: String::new(),
                updated_at: String::new(),
            },
            prompt: prompt.to_string(),
            gateway_url: "http://127.0.0.1:9765".to_string(),
            history: vec![AgentTurn {
                role: "user".to_string(),
                text: "previous task".to_string(),
            }],
        }
    }

    #[test]
    fn acp_fixture_round_trip_returns_streamed_text() {
        let fixture = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("tests")
            .join("fixtures")
            .join("acp-fixture.mjs");
        let response = run_prompt_blocking(fixture_request(&fixture, "continue the task"))
            .expect("ACP fixture should complete a request");

        assert_eq!(response.text, "fixture response");
        assert_eq!(response.session_id.as_deref(), Some("fixture-session"));
    }

    #[test]
    fn absolute_managed_style_entrypoint_round_trips_without_shell_resolution() {
        let fixture = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("tests")
            .join("fixtures")
            .join("acp-fixture.mjs");
        let node = crate::provisioner::agents::find_command("node")
            .expect("the test toolchain must provide node");
        let mut request = fixture_request(&fixture, "absolute entrypoint");
        request.profile.command = Some(node.to_string_lossy().into_owned());
        request.profile.args = vec![
            fixture.to_string_lossy().into_owned(),
            "--fixture-arg".into(),
        ];
        let response =
            run_prompt_blocking(request).expect("absolute ACP entrypoint should complete");
        assert_eq!(response.text, "fixture response");
        assert_eq!(response.session_id.as_deref(), Some("fixture-session"));
    }

    #[test]
    fn acp_manager_reuses_the_same_process_session() {
        let fixture = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("tests")
            .join("fixtures")
            .join("acp-fixture.mjs");
        let manager = AgentSessionManager::default();
        let first = manager
            .run_prompt(fixture_request(&fixture, "first request"))
            .expect("first ACP request should complete");
        let second = manager
            .run_prompt(fixture_request(&fixture, "second request"))
            .expect("second ACP request should complete");

        assert_eq!(first.session_id, second.session_id);
        assert_eq!(second.text, "fixture response");
        manager.stop_all();
    }

    #[test]
    fn shutdown_terminates_an_agent_stalled_during_initialization() {
        let manager = Arc::new(AgentSessionManager::default());
        let mut request = fixture_request(Path::new("unused"), "test");
        request.profile.args = vec![
            "-e".to_string(),
            "process.stdin.resume(); setInterval(() => {}, 1000)".to_string(),
        ];
        let worker_manager = Arc::clone(&manager);
        let worker = std::thread::spawn(move || worker_manager.run_prompt(request));
        // Process startup is fixture setup; the five-second shutdown assertion below
        // remains independent of a slow or heavily loaded test host.
        let deadline = Instant::now() + Duration::from_secs(60);
        let child = loop {
            let child = manager
                .processes
                .state
                .lock()
                .unwrap()
                .children
                .first()
                .and_then(|child| child.upgrade());
            if let Some(child) = child {
                break child;
            }
            if worker.is_finished() {
                panic!(
                    "fixture exited before registry startup: {:?}",
                    worker.join().unwrap()
                );
            }
            assert!(Instant::now() < deadline, "fixture did not start");
            std::thread::sleep(Duration::from_millis(10));
        };
        let started = Instant::now();
        manager.stop_all();
        assert!(started.elapsed() < Duration::from_secs(5));
        assert!(worker.join().unwrap().is_err());
        assert!(child.lock().unwrap().try_wait().unwrap().is_some());
        assert!(manager
            .run_prompt(fixture_request(Path::new("unused"), "retry"))
            .is_err());
    }

    #[test]
    fn shutdown_terminates_an_agent_stalled_during_a_prompt() {
        let fixture = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("tests")
            .join("fixtures")
            .join("acp-fixture.mjs");
        let manager = Arc::new(AgentSessionManager::default());
        let mut request = fixture_request(&fixture, "wait for response");
        request.profile.args.push("--stall-prompt".to_string());
        let worker_manager = Arc::clone(&manager);
        let worker = std::thread::spawn(move || worker_manager.run_prompt(request));
        // Wait for the fixture to reach the prompt before measuring shutdown.
        let deadline = Instant::now() + Duration::from_secs(60);
        let child = loop {
            let busy = manager
                .sessions
                .try_lock()
                .ok()
                .and_then(|sessions| {
                    sessions
                        .get("fixture")
                        .map(|entry| entry.session.try_lock().is_err())
                })
                .unwrap_or(false);
            if busy {
                break manager.processes.state.lock().unwrap().children[0]
                    .upgrade()
                    .unwrap();
            }
            if worker.is_finished() {
                panic!(
                    "fixture exited before entering its prompt: {:?}",
                    worker.join().unwrap()
                );
            }
            assert!(
                Instant::now() < deadline,
                "fixture did not enter its prompt"
            );
            std::thread::sleep(Duration::from_millis(10));
        };
        let started = Instant::now();
        manager.stop_all();
        assert!(started.elapsed() < Duration::from_secs(5));
        assert!(worker.join().unwrap().is_err());
        assert!(child.lock().unwrap().try_wait().unwrap().is_some());
    }

    fn fixture_path() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("tests")
            .join("fixtures")
            .join("acp-fixture.mjs")
    }

    fn wait_until_in_flight(manager: &AgentSessionManager, profile_id: &str) -> u32 {
        let deadline = Instant::now() + Duration::from_secs(60);
        loop {
            let pid = manager.sessions.lock().ok().and_then(|sessions| {
                let entry = sessions.get(profile_id)?;
                let in_flight = entry.control.state.lock().ok()?.in_flight;
                if in_flight {
                    Some(entry.child.lock().ok()?.id())
                } else {
                    None
                }
            });
            if let Some(pid) = pid {
                return pid;
            }
            assert!(
                Instant::now() < deadline,
                "fixture did not enter in-flight prompt state"
            );
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    fn wait_for_permission(
        rx: &mpsc::Receiver<AcpPermissionRequestEvent>,
    ) -> AcpPermissionRequestEvent {
        rx.recv_timeout(Duration::from_secs(60))
            .expect("fixture should emit session/request_permission")
    }

    #[test]
    fn acp_permission_request_approves_and_rejects_duplicate_or_unknown_ids() {
        let fixture = fixture_path();
        let manager = Arc::new(AgentSessionManager::default());
        let mut request = fixture_request(&fixture, "run guarded tool");
        request
            .profile
            .args
            .push("--request-permission".to_string());

        let (tx, rx) = mpsc::channel();
        let worker_manager = Arc::clone(&manager);
        let worker = std::thread::spawn(move || {
            worker_manager.run_prompt_with_permission_notifier(request, move |event| {
                tx.send(event.clone()).map_err(|error| error.to_string())
            })
        });

        let event = wait_for_permission(&rx);
        assert_eq!(event.profile_id, "fixture");
        assert_eq!(event.session_id, "fixture-session");
        assert!(event.options.as_array().is_some_and(|opts| opts.len() == 2));

        assert!(manager
            .respond_permission("missing-id", AcpPermissionDecision::Cancelled)
            .is_err());
        assert!(manager
            .respond_permission(
                &event.request_id,
                AcpPermissionDecision::Selected {
                    option_id: "bogus".to_string(),
                },
            )
            .is_err());

        manager
            .respond_permission(
                &event.request_id,
                AcpPermissionDecision::Selected {
                    option_id: "allow_once".to_string(),
                },
            )
            .expect("approving pending permission should succeed");
        assert!(manager
            .respond_permission(&event.request_id, AcpPermissionDecision::Cancelled)
            .is_err());

        let response = worker
            .join()
            .unwrap()
            .expect("approved permission turn should complete");
        assert_eq!(response.text, "permission approved");
        assert_eq!(response.stop_reason.as_deref(), Some("end_turn"));
        assert_eq!(response.session_id.as_deref(), Some("fixture-session"));
        manager.stop_all();
    }

    #[test]
    fn acp_permission_request_supports_reject_and_cancel_outcomes() {
        let fixture = fixture_path();
        for (decision, expected_text, expected_stop) in [
            (
                AcpPermissionDecision::Selected {
                    option_id: "reject_once".to_string(),
                },
                "permission rejected",
                "end_turn",
            ),
            (
                AcpPermissionDecision::Cancelled,
                "permission cancelled",
                "cancelled",
            ),
        ] {
            let manager = Arc::new(AgentSessionManager::default());
            let mut request = fixture_request(&fixture, "run guarded tool");
            request
                .profile
                .args
                .push("--request-permission".to_string());
            let (tx, rx) = mpsc::channel();
            let worker_manager = Arc::clone(&manager);
            let worker = std::thread::spawn(move || {
                worker_manager.run_prompt_with_permission_notifier(request, move |event| {
                    tx.send(event.clone()).map_err(|error| error.to_string())
                })
            });

            let event = wait_for_permission(&rx);
            manager
                .respond_permission(&event.request_id, decision)
                .expect("responding to pending permission should succeed");

            let response = worker
                .join()
                .unwrap()
                .expect("rejected/cancelled permission turn should complete");
            assert_eq!(response.text, expected_text);
            assert_eq!(response.stop_reason.as_deref(), Some(expected_stop));
            manager.stop_all();
        }
    }

    #[test]
    fn acp_permission_request_fails_closed_without_interactive_handler() {
        let fixture = fixture_path();
        let manager = AgentSessionManager::default();
        let mut request = fixture_request(&fixture, "headless guarded tool");
        request
            .profile
            .args
            .push("--request-permission".to_string());

        let headless = manager
            .run_prompt(request.clone())
            .expect("headless permission turn should fail closed instead of hanging");
        assert_eq!(headless.text, "permission cancelled");
        assert_eq!(headless.stop_reason.as_deref(), Some("cancelled"));

        let notifier_err = manager
            .run_prompt_with_permission_notifier(request, |_| Err("emit failed".to_string()))
            .expect("notifier failure should fail closed instead of hanging");
        assert_eq!(notifier_err.text, "permission cancelled");
        assert_eq!(notifier_err.stop_reason.as_deref(), Some("cancelled"));
        manager.stop_all();
    }

    #[test]
    fn acp_cancel_turn_unblocks_stalled_prompt_and_reuses_session() {
        let fixture = fixture_path();
        let manager = Arc::new(AgentSessionManager::default());
        let mut first_request = fixture_request(&fixture, "long turn");
        first_request
            .profile
            .args
            .push("--cancellable-prompt".to_string());
        let second_request = first_request.clone();

        assert!(!manager.cancel_turn("fixture").unwrap());

        let worker_manager = Arc::clone(&manager);
        let worker = std::thread::spawn(move || worker_manager.run_prompt(first_request));
        let first_pid = wait_until_in_flight(&manager, "fixture");

        let started = Instant::now();
        assert!(manager
            .cancel_turn("fixture")
            .expect("cancel_turn should succeed"));
        assert!(started.elapsed() < Duration::from_secs(5));

        let cancelled = worker
            .join()
            .unwrap()
            .expect("cancelled turn should finish cleanly");
        assert_eq!(cancelled.stop_reason.as_deref(), Some("cancelled"));
        assert_eq!(cancelled.session_id.as_deref(), Some("fixture-session"));

        assert!(!manager.cancel_turn("fixture").unwrap());

        let followup = manager
            .run_prompt(second_request)
            .expect("follow-up turn should reuse the live ACP session");
        let second_pid = manager
            .sessions
            .lock()
            .unwrap()
            .get("fixture")
            .unwrap()
            .child
            .lock()
            .unwrap()
            .id();
        assert_eq!(followup.session_id, cancelled.session_id);
        assert_eq!(followup.text, "fixture response");
        assert_eq!(followup.stop_reason.as_deref(), Some("end_turn"));
        assert_eq!(first_pid, second_pid);
        manager.stop_all();
    }

    #[test]
    fn acp_cancel_turn_cancels_pending_permission_and_reuses_session() {
        let fixture = fixture_path();
        let manager = Arc::new(AgentSessionManager::default());
        let mut first_request = fixture_request(&fixture, "guarded turn");
        first_request
            .profile
            .args
            .push("--request-permission".to_string());
        first_request
            .profile
            .args
            .push("--cancellable-prompt".to_string());
        let second_request = first_request.clone();

        let (tx, rx) = mpsc::channel();
        let worker_manager = Arc::clone(&manager);
        let worker = std::thread::spawn(move || {
            worker_manager.run_prompt_with_permission_notifier(first_request, move |event| {
                tx.send(event.clone()).map_err(|error| error.to_string())
            })
        });

        let event = wait_for_permission(&rx);
        let first_pid = wait_until_in_flight(&manager, "fixture");

        let started = Instant::now();
        assert!(manager
            .cancel_turn("fixture")
            .expect("cancel_turn should cancel pending permission"));
        assert!(started.elapsed() < Duration::from_secs(5));
        assert!(manager
            .respond_permission(&event.request_id, AcpPermissionDecision::Cancelled)
            .is_err());

        let cancelled = worker
            .join()
            .unwrap()
            .expect("cancelled permission turn should finish cleanly");
        assert_eq!(cancelled.stop_reason.as_deref(), Some("cancelled"));
        assert_eq!(cancelled.text, "permission cancelled");

        let followup = manager
            .run_prompt(second_request)
            .expect("follow-up turn should reuse the same ACP session");
        let second_pid = manager
            .sessions
            .lock()
            .unwrap()
            .get("fixture")
            .unwrap()
            .child
            .lock()
            .unwrap()
            .id();
        assert_eq!(followup.session_id, cancelled.session_id);
        assert_eq!(followup.text, "fixture response");
        assert_eq!(first_pid, second_pid);
        manager.stop_all();
    }

    #[test]
    fn acp_cancel_turn_times_out_and_evicts_unresponsive_session() {
        let fixture = fixture_path();
        let manager = Arc::new(AgentSessionManager::default());
        let mut request = fixture_request(&fixture, "unresponsive turn");
        request
            .profile
            .args
            .push("--cancellable-prompt".to_string());
        request.profile.args.push("--ignore-cancel".to_string());

        let worker_manager = Arc::clone(&manager);
        let worker = std::thread::spawn(move || worker_manager.run_prompt(request));
        let _ = wait_until_in_flight(&manager, "fixture");
        let child = Arc::clone(
            &manager
                .sessions
                .lock()
                .unwrap()
                .get("fixture")
                .unwrap()
                .child,
        );

        let err = manager
            .cancel_turn_with_timeout("fixture", Duration::from_millis(250))
            .expect_err("unresponsive cancel should fail after timeout");
        assert!(err.contains("did not respond to session/cancel"));
        assert!(worker.join().unwrap().is_err());
        assert!(child.lock().unwrap().try_wait().unwrap().is_some());
        assert!(!manager.sessions.lock().unwrap().contains_key("fixture"));
    }

    #[test]
    fn shutdown_unblocks_pending_permission_within_five_seconds() {
        let fixture = fixture_path();
        let manager = Arc::new(AgentSessionManager::default());
        let mut request = fixture_request(&fixture, "await permission during shutdown");
        request
            .profile
            .args
            .push("--request-permission".to_string());

        let (tx, rx) = mpsc::channel();
        let worker_manager = Arc::clone(&manager);
        let worker = std::thread::spawn(move || {
            worker_manager.run_prompt_with_permission_notifier(request, move |event| {
                tx.send(event.clone()).map_err(|error| error.to_string())
            })
        });

        let _event = wait_for_permission(&rx);
        let child = Arc::clone(
            &manager
                .sessions
                .lock()
                .unwrap()
                .get("fixture")
                .unwrap()
                .child,
        );

        let started = Instant::now();
        manager.stop_all();
        assert!(started.elapsed() < Duration::from_secs(5));
        assert!(worker.join().unwrap().is_err());
        assert!(child.lock().unwrap().try_wait().unwrap().is_some());
    }

    #[test]
    fn cancel_turn_predicate_ignores_subsequent_turn_after_sequence_advances() {
        let mut state = SessionControlState {
            in_flight: true,
            turn_seq: 1,
            cancel_requested: true,
            closing: false,
            close_reason: None,
            pending: Default::default(),
        };
        assert!(state.is_turn_active(1));

        state.in_flight = false;
        assert!(!state.is_turn_active(1));

        // A queued second turn starts before the waiter wakes up.
        state.turn_seq = state.turn_seq.wrapping_add(1);
        state.in_flight = true;
        state.cancel_requested = false;
        assert!(!state.is_turn_active(1));
        assert!(state.is_turn_active(2));

        state.closing = true;
        assert!(!state.is_turn_active(2));
    }

    #[test]
    fn permission_decision_overrides_selected_to_cancelled_when_cancel_requested() {
        let selected = AcpPermissionDecision::Selected {
            option_id: "allow_once".to_string(),
        };
        assert_eq!(
            resolve_permission_decision(Some(selected.clone()), false),
            selected
        );
        assert_eq!(
            resolve_permission_decision(Some(selected), true),
            AcpPermissionDecision::Cancelled
        );
        assert_eq!(
            resolve_permission_decision(None, false),
            AcpPermissionDecision::Cancelled
        );
    }
}
