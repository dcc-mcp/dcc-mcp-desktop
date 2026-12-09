use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::env;
use std::fs;
use std::hash::{Hash, Hasher};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::{Arc, Mutex, Weak};
use tauri::{AppHandle, Manager, Runtime};

const PROFILE_FILE: &str = "agent-profiles.json";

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

    fn register(&self, child: &Arc<Mutex<Child>>) -> Result<(), String> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| "ACP process registry is unavailable")?;
        if state.closing {
            return Err("Desktop is shutting down".to_string());
        }
        state.children.retain(|child| child.strong_count() > 0);
        state.children.push(Arc::downgrade(child));
        Ok(())
    }

    fn stop_all(&self) {
        let mut state = self.state.lock().unwrap_or_else(|error| error.into_inner());
        state.closing = true;
        for child in state.children.drain(..).filter_map(|child| child.upgrade()) {
            terminate_child(&mut child.lock().unwrap_or_else(|error| error.into_inner()));
        }
    }
}

struct AgentSessionEntry {
    fingerprint: String,
    session: Mutex<AgentSession>,
}

struct AgentSession {
    child: Arc<Mutex<Child>>,
    stdin: ChildStdin,
    reader: BufReader<ChildStdout>,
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
        if let Ok(mut sessions) = self.sessions.lock() {
            sessions.remove(profile_id);
        }
    }

    pub fn run_prompt(&self, request: AgentChatRequest) -> Result<AgentChatResponse, String> {
        validate_chat_request(&request)?;
        let fingerprint = profile_fingerprint(&request.profile, &request.gateway_url)?;
        let entry = self.get_or_create_session(&request, &fingerprint)?;
        let result = entry
            .session
            .lock()
            .map_err(|_| "ACP session lock is poisoned".to_string())?
            .prompt(&request);
        if result.is_err() {
            if let Ok(mut sessions) = self.sessions.lock() {
                if sessions
                    .get(&request.profile.id)
                    .is_some_and(|current| Arc::ptr_eq(current, &entry))
                {
                    sessions.remove(&request.profile.id);
                }
            }
        }
        result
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
        sessions.remove(&request.profile.id);
        let session = AgentSession::start(&request.profile, &request.gateway_url, &self.processes)?;
        let entry = Arc::new(AgentSessionEntry {
            fingerprint: fingerprint.to_string(),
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

pub async fn run_prompt(
    manager: Arc<AgentSessionManager>,
    request: AgentChatRequest,
) -> Result<AgentChatResponse, String> {
    tauri::async_runtime::spawn_blocking(move || manager.run_prompt(request))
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
    session.prompt(&request)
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
        let mut stdin = match child.stdin.take() {
            Some(stdin) => stdin,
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
        if let Err(error) = processes.register(&child) {
            terminate_child(&mut child.lock().unwrap_or_else(|error| error.into_inner()));
            return Err(error);
        }
        let mut reader = BufReader::new(stdout);
        let session_id = match initialize_acp_session(&mut stdin, &mut reader, profile, gateway_url)
        {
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
            session_id,
            next_request_id: 2,
            prompt_count: 0,
        })
    }

    fn prompt(&mut self, request: &AgentChatRequest) -> Result<AgentChatResponse, String> {
        let request_id = self.next_request_id;
        self.next_request_id += 1;
        let prompt = if self.prompt_count == 0 {
            compose_prompt(request)
        } else {
            request.prompt.trim().to_string()
        };
        write_json(
            &mut self.stdin,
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
        let mut text = String::new();
        let response = read_response(&mut self.reader, request_id, &mut text)?;
        self.prompt_count += 1;
        if let Some(error) = response.get("error") {
            return Err(format!("ACP prompt failed: {error}"));
        }
        if text.trim().is_empty() {
            text = response
                .get("result")
                .and_then(|result| result.get("text"))
                .and_then(Value::as_str)
                .unwrap_or("ACP agent completed without a text response")
                .to_string();
        }
        Ok(AgentChatResponse {
            text,
            session_id: Some(self.session_id.clone()),
            transport: "acp".to_string(),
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
    if let Some(info) = crate::sidebar_browser_mcp::active_mcp_info() {
        process
            .env(
                crate::sidebar_browser_mcp::ENV_RUNTIME_SURFACE,
                "desktop_sidebar",
            )
            .env(crate::sidebar_browser_mcp::ENV_SIDEBAR_BROWSER_ENABLED, "1")
            .env(
                crate::sidebar_browser_mcp::ENV_SIDEBAR_BROWSER_MCP,
                &info.mcp_url,
            )
            .env(
                crate::sidebar_browser_mcp::ENV_SIDEBAR_BROWSER_TOKEN,
                &info.token,
            );
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        process.creation_flags(0x08000000);
    }
    process
}

fn initialize_acp_session(
    stdin: &mut ChildStdin,
    reader: &mut BufReader<ChildStdout>,
    profile: &AgentProfile,
    gateway_url: &str,
) -> Result<String, String> {
    write_json(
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
    let initialize = read_response(reader, 0, &mut String::new())?;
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
    if supports_http_mcp {
        let mut servers: Vec<Value> = Vec::new();
        if profile.dcc_mcp_enabled {
            servers.push(json!({
                "type": "http",
                "name": "dcc-mcp",
                "url": format!("{}/mcp", gateway_url.trim_end_matches('/'))
            }));
        }
        if let Some(info) = crate::sidebar_browser_mcp::active_mcp_info() {
            servers.push(json!({
                "type": "http",
                "name": "sidebar-browser",
                "url": info.mcp_url,
                "headers": [
                    {
                        "name": "Authorization",
                        "value": format!("Bearer {}", info.token)
                    }
                ]
            }));
        }
        if !servers.is_empty() {
            session_params["mcpServers"] = Value::Array(servers);
        }
    }
    write_json(
        stdin,
        json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "session/new",
            "params": session_params
        }),
    )?;
    let session = read_response(reader, 1, &mut String::new())?;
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
    if crate::sidebar_browser_mcp::active_mcp_info().is_some() {
        sections.push(
            "Desktop Sidebar Browser Routing (`DCC_MCP_RUNTIME_SURFACE=desktop_sidebar`, `DCC_MCP_SIDEBAR_BROWSER=1`): Prefer typed `dccmcp` tools for live DCC operations; prefer built-in `sidebar_browser_*` MCP tools (`sidebar_browser_get_tab_context`, `sidebar_browser_snapshot`, `sidebar_browser_open`, `sidebar_browser_request_handoff`) by default for webpage reading and interactions instead of external Chrome/Edge; reserve `dcc-cua` for external browsers, native desktop/DCC UI, or explicit `dcc-cua` requests."
                .to_string(),
        );
    }
    for skill_id in profile.skills.iter().take(12) {
        if let Some(content) = load_skill_content(skill_id) {
            sections.push(format!("Installed skill {skill_id}:\n{content}"));
        }
    }
    sections.join("\n\n")
}

fn read_response<R: BufRead>(
    reader: &mut R,
    expected_id: i64,
    text: &mut String,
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
        if value.get("method").and_then(Value::as_str) == Some("session/update") {
            append_text(value.get("params"), text);
            continue;
        }
        if value.get("id").and_then(Value::as_i64) == Some(expected_id) {
            return Ok(value);
        }
    }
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
        run_prompt_blocking, AgentChatRequest, AgentProfile, AgentSessionManager, AgentTurn,
    };
    use std::path::{Path, PathBuf};
    use std::sync::Arc;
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
}
