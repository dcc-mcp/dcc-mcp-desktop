use reqwest::{redirect::Policy, Client, Method, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::OnceLock;
use std::time::Duration;
mod workspace;
use std::{
    collections::{BTreeMap, BTreeSet},
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    path::PathBuf,
};

const MAX_RUN_SKILL_IDS: usize = 16;
const WORKBUDDY_HTTP_AUTH_TIMEOUT: Duration = Duration::from_secs(130);
const WORKBUDDY_HTTP_RUNTIME_START_TIMEOUT: Duration = Duration::from_secs(90);
const MAX_WORKBUDDY_HTTP_ERROR_BODY: usize = 4096;
const WORKBUDDY_HTTP_RUNTIME_ERROR_PREFIX: &str = "workbuddy_runtime:";

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Request {
    Agents,
    Workspace(workspace::Read),
    CreateAgent {
        template_id: String,
        profile: AgentProfile,
    },
    EnterpriseConnection {
        id: String,
    },
    UpdateEnterpriseConnection {
        id: String,
        agent_url: String,
        session_id: String,
        token: String,
    },
    ClearEnterpriseConnection {
        id: String,
    },
    WorkbuddyCloudConnection {
        id: String,
    },
    UpdateWorkbuddyCloudConnection {
        id: String,
        task_id: String,
        access_token: String,
        #[serde(default)]
        delegated_acp_host: Option<String>,
    },
    ClearWorkbuddyCloudConnection {
        id: String,
    },
    WorkbuddyHttpAuth(WorkbuddyHttpAuthRequest),
    StartWorkbuddyHttpAuth(StartWorkbuddyHttpAuthRequest),
    CancelWorkbuddyHttpAuth(CancelWorkbuddyHttpAuthRequest),
    WorkbuddyHttpRuntime(WorkbuddyHttpRuntimeRequest),
    StartWorkbuddyHttpRuntime(WorkbuddyHttpRuntimeRequest),
    StopWorkbuddyHttpRuntime(WorkbuddyHttpRuntimeRequest),
    WorkbuddyLocalStatus,
    WorkbuddyLocalConfigure {
        client_id: String,
        client_secret: Option<String>,
        redirect_uri: String,
    },
    WorkbuddyLocalClear,
    WorkbuddyLocalAuthorize,
    WorkbuddyLocalCancelAuthorization,
    WorkbuddyLocalExchange {
        state: String,
        code: String,
    },
    WorkbuddyLocalOnline,
    WorkbuddyLocalHistory {
        limit: u32,
        offset: u64,
    },
    WorkbuddyLocalSend {
        session_id: String,
        content: String,
    },
    Subagents {
        session_id: String,
    },
    StartSubagents {
        session_id: String,
        proposal_id: String,
    },
    AssignSubagent {
        session_id: String,
        key: String,
        recipient: SubagentRecipient,
        #[serde(default)]
        options: Option<SubagentAssignmentOptions>,
        dcc_source_run_id: Option<String>,
    },
    Runtimes,
    Runs,
    Sessions,
    TeamWorkflows,
    TeamRuns,
    Bots,
    SaveBot {
        id: String,
        revision: i64,
        config: Value,
    },
    BotSchedules {
        id: String,
    },
    SaveBotSchedule {
        id: String,
        schedule_id: String,
        revision: i64,
        config: Value,
    },
    StartBot {
        id: String,
        key: String,
    },
    TeamRun {
        id: String,
    },
    StartTeamRun {
        id: String,
        instance_id: String,
        input: Value,
        key: String,
    },
    CancelTeamRun {
        id: String,
    },
    Messages {
        session_id: String,
    },
    Events {
        session_id: String,
        after: i64,
    },
    CreateSession {
        agent_id: String,
    },
    ForkSession(SessionForkRequest),
    SessionPolicy(SessionPolicyRequest),
    SessionAcpOptions {
        session_id: String,
    },
    SetSessionAcpOption {
        session_id: String,
        config_id: String,
        value: String,
    },
    UploadImage {
        session_id: String,
        name: String,
        mime_type: String,
        data: String,
    },
    ReferenceImage {
        session_id: String,
        id: String,
    },
    CreateRun {
        session_id: String,
        content: String,
        key: String,
        #[serde(default)]
        options: Option<Value>,
        #[serde(default)]
        context: Option<Value>,
    },
    Options {
        id: String,
    },
    DccInstances,
    DccContext {
        instance_id: String,
    },
    DccSkills {
        instance_id: String,
    },
    LoadDccSkill {
        instance_id: String,
        name: String,
    },
    StudioInstances {
        id: String,
    },
    StudioScene {
        id: String,
        instance_id: String,
    },
    StudioPreview {
        id: String,
        instance_id: String,
    },
    DccPlan {
        session_id: String,
    },
    ApprovePlan {
        session_id: String,
        message_id: String,
        instance_id: String,
    },
    Run {
        id: String,
    },
    CancelRun {
        id: String,
    },
    DecideRunApproval {
        run_id: String,
        approval_id: String,
        option_id: String,
    },
    Inbox {
        view: String,
        cursor: Option<String>,
        item_kind: Option<String>,
    },
    ReadInbox {
        id: String,
        through: i64,
    },
    UpdateInbox {
        id: String,
        revision: i64,
        pinned: Option<bool>,
        archived: Option<bool>,
    },
    Agent {
        id: String,
    },
    AgentSkills {
        id: String,
    },
    AgentPlugins {
        id: String,
    },
    SetAgentPlugin {
        id: String,
        plugin_id: String,
        enabled: bool,
    },
    PluginSearch {
        q: String,
        cursor: Option<String>,
    },
    InstalledPlugins,
    RegisterPlugin {
        id: String,
        version: String,
        endpoint: String,
    },
    ConnectPlugin {
        agent_id: String,
        plugin_id: String,
    },
    DisconnectPlugin {
        id: String,
    },
    UpdateAgent {
        id: String,
        revision: i64,
        profile: AgentProfile,
    },
    Preferences,
    UpdatePreferences {
        revision: i64,
        theme: String,
        locale: String,
    },
    Providers,
    CheckProvider {
        id: String,
    },
    Operation {
        id: String,
    },
    Connections,
}

fn request_timeout(request: &Request) -> Option<Duration> {
    match request {
        Request::StudioPreview { .. } => Some(Duration::from_secs(70)),
        Request::StartWorkbuddyHttpAuth(_) => Some(WORKBUDDY_HTTP_AUTH_TIMEOUT),
        Request::StartWorkbuddyHttpRuntime(_) => Some(WORKBUDDY_HTTP_RUNTIME_START_TIMEOUT),
        _ => None,
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct AgentProfile {
    name: String,
    avatar: String,
    description: String,
    instructions: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SessionForkRequest {
    session_id: String,
    agent_id: String,
    key: String,
    #[serde(default)]
    through_seq: Option<i64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WorkbuddyHttpAuthRequest {
    id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StartWorkbuddyHttpAuthRequest {
    id: String,
    method_id: WorkbuddyHttpAuthMethod,
    attempt_id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CancelWorkbuddyHttpAuthRequest {
    id: String,
    attempt_id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WorkbuddyHttpRuntimeRequest {
    id: String,
}

#[derive(Clone, Copy, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "lowercase")]
enum WorkbuddyHttpAuthMethod {
    External,
    Internal,
    Ioa,
}

#[derive(Clone, Copy, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
enum WorkbuddyHttpAuthStatus {
    Unknown,
    SessionVerified,
    Cancelled,
    CancellationRequested,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct WorkbuddyHttpAuthResponse {
    status: WorkbuddyHttpAuthStatus,
    #[serde(default)]
    methods: Vec<WorkbuddyHttpAuthMethod>,
}

#[derive(Clone, Copy, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
enum WorkbuddyHttpRuntimeStage {
    Installed,
    Starting,
    Initialized,
    UnsupportedInstallation,
    UnsupportedPlatform,
}

#[derive(Clone, Copy, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
enum WorkbuddyHttpRuntimeLogin {
    Unknown,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct WorkbuddyHttpRuntimeStatus {
    stage: WorkbuddyHttpRuntimeStage,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    supported_version: Option<String>,
    login: WorkbuddyHttpRuntimeLogin,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WorkbuddyHttpRuntimeErrorEnvelope {
    error: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum WorkbuddyHttpRuntimeFailureCode {
    UnsupportedInstallation,
    UnsupportedPlatform,
    RuntimeEnvironmentUnavailable,
    SignatureVerificationFailed,
    RuntimePreparationFailed,
    ProcessStartFailed,
    ProcessExited,
    ListenerVerificationFailed,
    ListenerTimeout,
    AcpInitializationFailed,
}

impl WorkbuddyHttpRuntimeFailureCode {
    fn as_str(self) -> &'static str {
        match self {
            Self::UnsupportedInstallation => "unsupported_installation",
            Self::UnsupportedPlatform => "unsupported_platform",
            Self::RuntimeEnvironmentUnavailable => "runtime_environment_unavailable",
            Self::SignatureVerificationFailed => "signature_verification_failed",
            Self::RuntimePreparationFailed => "runtime_preparation_failed",
            Self::ProcessStartFailed => "process_start_failed",
            Self::ProcessExited => "process_exited",
            Self::ListenerVerificationFailed => "listener_verification_failed",
            Self::ListenerTimeout => "listener_timeout",
            Self::AcpInitializationFailed => "acp_initialization_failed",
        }
    }
}

#[derive(Deserialize, Serialize)]
struct SessionForkResponse {
    session: SessionForkSession,
    source_session_id: String,
    copied_messages: u64,
    created: bool,
}

#[derive(Deserialize, Serialize)]
struct SessionForkSession {
    id: String,
    agent_id: String,
    updated_at: String,
    #[serde(default)]
    title: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SubagentRecipient {
    agent_id: String,
    label: String,
    task: String,
    instructions: String,
    skill_ids: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SubagentAssignmentOptions {
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    effort: Option<String>,
}

fn subagent_assignment_body(
    key: &str,
    recipient: &SubagentRecipient,
    options: Option<&SubagentAssignmentOptions>,
    dcc_source_run_id: Option<&str>,
) -> Value {
    let mut body = json!({"key":key,"recipient":{
        "agent_id":recipient.agent_id,"label":recipient.label,"task":recipient.task,
        "instructions":recipient.instructions,"skill_ids":recipient.skill_ids
    }});
    if let Some(options) = options {
        let mut values = serde_json::Map::new();
        if let Some(model) = options
            .model
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            values.insert("model".into(), json!(model));
        }
        if let Some(effort) = options
            .effort
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            values.insert("effort".into(), json!(effort));
        }
        if !values.is_empty() {
            body["options"] = Value::Object(values);
        }
    }
    if let Some(source_run_id) = dcc_source_run_id {
        body["dcc_source_run_id"] = json!(source_run_id);
    }
    body
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SessionPolicyRequest {
    session_id: String,
    agent_id: String,
}

impl SessionPolicyRequest {
    fn validate(&self, base: &Url, authenticated: bool) -> Result<(), String> {
        if !loopback_url(base) && (base.scheme() != "https" || !authenticated) {
            return Err("policy_forbidden".into());
        }
        if self.session_id.starts_with("draft:")
            || [&self.session_id, &self.agent_id].iter().any(|id| {
                !valid_resource_id(id) || id.len() > 256 || id.contains(['/', '\\', '?', '#', '%'])
            })
        {
            return Err("policy_stale".into());
        }
        Ok(())
    }

    // Use one immutable service origin and credential for all three reads. Only a
    // missing policy route on a verified open session can identify a legacy server.
    async fn read(&self, base: &Url, token: Option<&str>) -> Result<Reply, String> {
        self.validate(base, token.is_some())?;
        let client = http_client()?;
        let get = |parts: &[&str]| {
            let mut url = base.clone();
            url.path_segments_mut()
                .expect("validated HTTP service URL")
                .pop_if_empty()
                .extend(["api", "v1"])
                .extend(parts);
            let request = client
                .get(url)
                .timeout(Duration::from_secs(8))
                .header("Accept", "application/json")
                .header("Cache-Control", "no-store");
            match token {
                Some(value) => request.bearer_auth(value),
                None => request,
            }
        };
        let (account, index, policy) = tokio::try_join!(
            get(&["accounts", "me"]).send(),
            get(&["sessions"]).send(),
            get(&["sessions", &self.session_id, "policy"]).send()
        )
        .map_err(|_| "policy_unavailable")?;
        let status = policy.status().as_u16();
        for code in [account.status().as_u16(), index.status().as_u16(), status] {
            match code {
                401 | 403 => return Err("policy_forbidden".into()),
                409 => return Err("policy_conflict".into()),
                _ => {}
            }
        }
        if !account.status().is_success() || !index.status().is_success() {
            return Err("policy_unavailable".into());
        }
        let (account, index) = tokio::try_join!(account.json::<Value>(), index.json::<Value>())
            .map_err(|_| "policy_unavailable")?;
        let sessions = index["sessions"].as_array().ok_or("policy_stale")?;
        let mut matching = sessions.iter().filter(|s| s["id"] == self.session_id);
        let owner = matching.next().ok_or("policy_stale")?;
        if matching.next().is_some()
            || owner["agent_id"] != self.agent_id
            || owner["status"] != "open"
        {
            return Err("policy_stale".into());
        }
        let mut record = match status {
            200 => policy
                .json::<Value>()
                .await
                .map_err(|_| "policy_unavailable")?,
            404 | 405 | 501 => Value::Null,
            _ => return Err("policy_unavailable".into()),
        };
        if let Some(fields) = record.as_object_mut() {
            fields.retain(|key, _| {
                matches!(
                    key.as_str(),
                    "account_id"
                        | "session_id"
                        | "revision"
                        | "provider"
                        | "sync_state"
                        | "capabilities"
                        | "desired"
                        | "configured"
                        | "effective"
                        | "proven_callable"
                        | "revoked"
                        | "last_source"
                )
            });
        }
        Ok(Reply {
            data: json!({
                "account": {"account_id": account["account_id"], "subject_id": account["subject_id"]},
                "session": {"id": owner["id"], "agent_id": owner["agent_id"], "status": owner["status"],
                    "account_id": owner["account_id"]},
                "policy_status": status, "policy": record
            }),
            revision: None,
        })
    }
}

fn validate_run_options(options: Option<&Value>) -> Result<Value, String> {
    let Some(options) = options else {
        return Ok(json!({}));
    };
    let object = options
        .as_object()
        .ok_or_else(|| "CueMesh run options must be an object".to_string())?;
    if object
        .get("permission_mode")
        .is_some_and(|value| !matches!(value.as_str(), Some("approval" | "workspace-write")))
    {
        return Err("Unsupported desktop permission mode".into());
    }
    let Some(skill_ids) = object.get("skill_ids") else {
        return Ok(options.clone());
    };
    let skill_ids = skill_ids
        .as_array()
        .ok_or_else(|| "CueMesh run Skill IDs must be an array of strings".to_string())?;
    if skill_ids.len() > MAX_RUN_SKILL_IDS {
        return Err(format!(
            "CueMesh run Skill IDs must contain at most {MAX_RUN_SKILL_IDS} entries"
        ));
    }

    let mut seen = BTreeSet::new();
    for skill_id in skill_ids {
        let skill_id = skill_id
            .as_str()
            .filter(|value| {
                !value.is_empty() && value.trim() == *value && !value.chars().any(char::is_control)
            })
            .ok_or_else(|| {
                "CueMesh run Skill IDs must be non-empty untrimmed strings".to_string()
            })?;
        if !seen.insert(skill_id) {
            return Err("CueMesh run Skill IDs must be unique".into());
        }
    }
    Ok(options.clone())
}

fn workbuddy_cloud_connection_body(
    task_id: &str,
    access_token: &str,
    delegated_acp_host: Option<&str>,
) -> Value {
    let mut body = json!({"task_id":task_id,"access_token":access_token});
    if let Some(host) = delegated_acp_host {
        body["delegated_acp_host"] = json!(host);
    }
    body
}

fn valid_resource_id(id: &str) -> bool {
    !id.is_empty()
        && id != "."
        && id != ".."
        && id.trim() == id
        && !id.chars().any(char::is_control)
}

fn valid_workbuddy_http_agent_id(id: &str) -> bool {
    id.len() <= 200 && valid_resource_id(id)
}

fn valid_workbuddy_http_auth_attempt_id(attempt_id: &str) -> bool {
    let bytes = attempt_id.as_bytes();
    bytes.len() == 36
        && bytes.iter().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => *byte == b'-',
            _ => byte.is_ascii_hexdigit(),
        })
        && bytes.iter().any(|byte| *byte != b'0' && *byte != b'-')
}

fn sanitize_workbuddy_http_auth_response(request: &Request, value: Value) -> Result<Value, String> {
    let response = serde_json::from_value::<WorkbuddyHttpAuthResponse>(value)
        .map_err(|_| "Invalid CueMesh JSON response".to_string())?;
    let unique_methods = response.methods.iter().copied().collect::<BTreeSet<_>>();
    if unique_methods.len() != response.methods.len() {
        return Err("Invalid CueMesh JSON response".into());
    }
    let valid = match request {
        Request::WorkbuddyHttpAuth(_) => response.status == WorkbuddyHttpAuthStatus::Unknown,
        Request::StartWorkbuddyHttpAuth(start) => match response.status {
            WorkbuddyHttpAuthStatus::SessionVerified => response.methods.contains(&start.method_id),
            WorkbuddyHttpAuthStatus::Cancelled => true,
            WorkbuddyHttpAuthStatus::Unknown | WorkbuddyHttpAuthStatus::CancellationRequested => {
                false
            }
        },
        Request::CancelWorkbuddyHttpAuth(_) => false,
        _ => false,
    };
    if !valid {
        return Err("Invalid CueMesh JSON response".into());
    }
    serde_json::to_value(response).map_err(|_| "Invalid CueMesh JSON response".into())
}

fn valid_workbuddy_http_version(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b".-_+".contains(&byte))
}

fn sanitize_workbuddy_http_runtime_response(value: Value) -> Result<Value, String> {
    let status = serde_json::from_value::<WorkbuddyHttpRuntimeStatus>(value)
        .map_err(|_| "Invalid CueMesh JSON response".to_string())?;
    let valid_versions = status
        .version
        .as_deref()
        .is_none_or(valid_workbuddy_http_version)
        && status
            .supported_version
            .as_deref()
            .is_none_or(valid_workbuddy_http_version);
    let valid_shape = match status.stage {
        WorkbuddyHttpRuntimeStage::Initialized => {
            status.version.is_some() && status.supported_version.is_none()
        }
        WorkbuddyHttpRuntimeStage::Installed
        | WorkbuddyHttpRuntimeStage::UnsupportedInstallation => {
            status.version.is_none() && status.supported_version.is_some()
        }
        WorkbuddyHttpRuntimeStage::Starting | WorkbuddyHttpRuntimeStage::UnsupportedPlatform => {
            status.version.is_none() && status.supported_version.is_none()
        }
    };
    if status.login != WorkbuddyHttpRuntimeLogin::Unknown || !valid_versions || !valid_shape {
        return Err("Invalid CueMesh JSON response".into());
    }
    serde_json::to_value(status).map_err(|_| "Invalid CueMesh JSON response".into())
}

fn map_workbuddy_http_runtime_error(message: &str) -> Option<WorkbuddyHttpRuntimeFailureCode> {
    if message == "adapter capability is unsupported: Installed WorkBuddy launcher requires Windows"
    {
        return Some(WorkbuddyHttpRuntimeFailureCode::UnsupportedPlatform);
    }
    let stage = message.strip_prefix("WorkBuddy service: ")?;
    Some(match stage {
        "supported lite bundle is missing"
        | "invalid bundle location"
        | "could not read installed lite bundle"
        | "installed lite bundle does not match the supported build"
        | "installed executable version is unsupported" => {
            WorkbuddyHttpRuntimeFailureCode::UnsupportedInstallation
        }
        "required Windows system utility is missing" => {
            WorkbuddyHttpRuntimeFailureCode::RuntimeEnvironmentUnavailable
        }
        "publisher verification timed out"
        | "could not verify the installed publisher"
        | "installed executable signature is not valid"
        | "installed publisher does not match Tencent"
        | "Windows publisher verification did not complete" => {
            WorkbuddyHttpRuntimeFailureCode::SignatureVerificationFailed
        }
        "cannot create an isolated profile"
        | "cannot reserve a loopback port"
        | "cannot initialize the isolated profile" => {
            WorkbuddyHttpRuntimeFailureCode::RuntimePreparationFailed
        }
        "owned process could not start" => WorkbuddyHttpRuntimeFailureCode::ProcessStartFailed,
        "process exited during startup" | "owned process exited before listening" => {
            WorkbuddyHttpRuntimeFailureCode::ProcessExited
        }
        "failed to check listener ownership" => {
            WorkbuddyHttpRuntimeFailureCode::ListenerVerificationFailed
        }
        "owned loopback listener timed out" => WorkbuddyHttpRuntimeFailureCode::ListenerTimeout,
        "listener is owned but authenticated ACP initialization failed" => {
            WorkbuddyHttpRuntimeFailureCode::AcpInitializationFailed
        }
        _ => return None,
    })
}

fn workbuddy_http_runtime_failure_from_body(
    body: &[u8],
) -> Option<WorkbuddyHttpRuntimeFailureCode> {
    if body.len() > MAX_WORKBUDDY_HTTP_ERROR_BODY {
        return None;
    }
    let envelope = serde_json::from_slice::<WorkbuddyHttpRuntimeErrorEnvelope>(body).ok()?;
    map_workbuddy_http_runtime_error(&envelope.error)
}

async fn bounded_workbuddy_http_error_body(mut response: reqwest::Response) -> Option<Vec<u8>> {
    if response
        .content_length()
        .is_some_and(|length| length > MAX_WORKBUDDY_HTTP_ERROR_BODY as u64)
    {
        return None;
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if body.len().saturating_add(chunk.len()) > MAX_WORKBUDDY_HTTP_ERROR_BODY {
            return None;
        }
        body.extend_from_slice(&chunk);
    }
    Some(body)
}

fn workbuddy_http_runtime_failure_error(code: WorkbuddyHttpRuntimeFailureCode) -> String {
    format!("{WORKBUDDY_HTTP_RUNTIME_ERROR_PREFIX}{}", code.as_str())
}

fn valid_fork_identifier(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 200
        && value == value.trim()
        && value != "."
        && value != ".."
        && !value.chars().any(char::is_control)
}

fn sanitize_session_fork_response(
    source_session_id: &str,
    target_agent_id: &str,
    value: Value,
) -> Result<Value, String> {
    let response = serde_json::from_value::<SessionForkResponse>(value)
        .map_err(|_| "Invalid CueMesh JSON response".to_string())?;
    if response.source_session_id != source_session_id
        || !valid_fork_identifier(&response.session.id)
        || response.session.id == source_session_id
        || response.session.agent_id != target_agent_id
        || response.session.updated_at.trim().is_empty()
        || response.session.updated_at.chars().any(char::is_control)
        || response.copied_messages > 1000
    {
        return Err("Invalid CueMesh session fork response".into());
    }
    serde_json::to_value(response).map_err(|_| "Invalid CueMesh JSON response".to_string())
}

fn valid_plugin_identifier(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 150
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-._/+".contains(&byte))
        && !matches!(value, "__proto__" | "constructor" | "prototype")
}

fn plugin_endpoint(value: &str) -> Result<String, String> {
    let endpoint = Url::parse(value).map_err(|_| "Invalid MCP plugin endpoint".to_string())?;
    if value.len() > 2048
        || endpoint.scheme() != "https"
        || endpoint.host().is_none()
        || !endpoint.username().is_empty()
        || endpoint.password().is_some()
        || endpoint.query().is_some()
        || endpoint.fragment().is_some()
    {
        return Err("Invalid MCP plugin endpoint".into());
    }
    Ok(endpoint.to_string())
}

fn valid_plugin_search_query(value: &str) -> bool {
    let value = value.trim();
    (3..=100).contains(&value.chars().count()) && !value.chars().any(char::is_control)
}

#[derive(Deserialize, Serialize)]
struct PluginRegistration {
    id: String,
    version: String,
    endpoint: String,
}

#[derive(Deserialize, Serialize)]
struct InstalledPluginsResponse {
    plugins: BTreeMap<String, PluginRegistration>,
}

#[derive(Deserialize, Serialize)]
struct PluginSearchResponse {
    source: PluginSearchSource,
    plugins: Vec<PluginSearchEntry>,
    next_cursor: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum PluginSearchSource {
    #[serde(rename = "mcp-registry")]
    McpRegistry,
}

#[derive(Deserialize, Serialize)]
struct PluginSearchEntry {
    id: String,
    name: String,
    description: Option<String>,
    version: String,
    review: PluginReview,
    remotes: Vec<PluginSearchRemote>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum PluginReview {
    Community,
}

#[derive(Deserialize, Serialize)]
struct PluginSearchRemote {
    transport: PluginRemoteTransport,
    endpoint: String,
    host: Option<String>,
    #[serde(default)]
    declared_headers: Vec<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum PluginRemoteTransport {
    StreamableHttp,
}

#[derive(Deserialize, Serialize)]
struct PluginConnectionResponse {
    id: String,
    enabled: bool,
    #[serde(default)]
    agent_id: Option<String>,
    #[serde(default)]
    plugin_id: Option<String>,
}

fn valid_declared_header_name(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value.bytes().all(|byte| {
            byte.is_ascii_alphanumeric()
                || matches!(
                    byte,
                    b'!' | b'#'
                        | b'$'
                        | b'%'
                        | b'&'
                        | b'\''
                        | b'*'
                        | b'+'
                        | b'-'
                        | b'.'
                        | b'^'
                        | b'_'
                        | b'`'
                        | b'|'
                        | b'~'
                )
        })
}

fn validate_plugin_registration(
    mut registration: PluginRegistration,
) -> Result<PluginRegistration, String> {
    if !valid_plugin_identifier(&registration.id) || !valid_plugin_identifier(&registration.version)
    {
        return Err("Invalid CueMesh JSON response".into());
    }
    registration.endpoint = plugin_endpoint(&registration.endpoint)
        .map_err(|_| "Invalid CueMesh JSON response".to_string())?;
    Ok(registration)
}

fn sanitize_plugin_response(request: &Request, value: Value) -> Result<Value, String> {
    match request {
        Request::PluginSearch { .. } => {
            let mut response = serde_json::from_value::<PluginSearchResponse>(value)
                .map_err(|_| "Invalid CueMesh JSON response".to_string())?;
            if response
                .next_cursor
                .as_ref()
                .is_some_and(|cursor| cursor.len() > 4096)
            {
                return Err("Invalid CueMesh JSON response".into());
            }
            response.plugins.retain(|plugin| {
                valid_plugin_identifier(&plugin.id)
                    && valid_plugin_identifier(&plugin.version)
                    && !plugin.remotes.is_empty()
            });
            for plugin in &mut response.plugins {
                for remote in &mut plugin.remotes {
                    remote.endpoint = plugin_endpoint(&remote.endpoint)
                        .map_err(|_| "Invalid CueMesh JSON response".to_string())?;
                    remote.host = Url::parse(&remote.endpoint)
                        .ok()
                        .and_then(|url| url.host_str().map(ToOwned::to_owned));
                    if remote
                        .declared_headers
                        .iter()
                        .any(|header| !valid_declared_header_name(header))
                    {
                        return Err("Invalid CueMesh JSON response".into());
                    }
                }
            }
            serde_json::to_value(response).map_err(|_| "Invalid CueMesh JSON response".to_string())
        }
        Request::InstalledPlugins => {
            let mut response = serde_json::from_value::<InstalledPluginsResponse>(value)
                .map_err(|_| "Invalid CueMesh JSON response".to_string())?;
            let plugins = std::mem::take(&mut response.plugins)
                .into_iter()
                .map(|(key, registration)| {
                    if key != registration.id {
                        return Err("Invalid CueMesh JSON response".to_string());
                    }
                    Ok((key, validate_plugin_registration(registration)?))
                })
                .collect::<Result<BTreeMap<_, _>, String>>()?;
            response.plugins = plugins;
            serde_json::to_value(response).map_err(|_| "Invalid CueMesh JSON response".to_string())
        }
        Request::RegisterPlugin { .. } => {
            let registration = serde_json::from_value::<PluginRegistration>(value)
                .map_err(|_| "Invalid CueMesh JSON response".to_string())?;
            serde_json::to_value(validate_plugin_registration(registration)?)
                .map_err(|_| "Invalid CueMesh JSON response".to_string())
        }
        Request::ConnectPlugin { .. } => {
            let mut connection = serde_json::from_value::<PluginConnectionResponse>(value)
                .map_err(|_| "Invalid CueMesh JSON response".to_string())?;
            if !valid_resource_id(&connection.id) {
                return Err("Invalid CueMesh JSON response".into());
            }
            connection.agent_id = connection.agent_id.filter(|value| valid_resource_id(value));
            connection.plugin_id = connection
                .plugin_id
                .filter(|value| valid_plugin_identifier(value));
            serde_json::to_value(connection)
                .map_err(|_| "Invalid CueMesh JSON response".to_string())
        }
        Request::DisconnectPlugin { .. } => Ok(Value::Null),
        _ => Ok(value),
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum WorkbuddyCloudStatusSource {
    Memory,
    Environment,
    Unconfigured,
    Disabled,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum WorkbuddyCloudStatusConnection {
    Unverified,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum WorkbuddyCloudStatusLogin {
    Unknown,
}

#[derive(Deserialize, Serialize)]
struct WorkbuddyCloudConnectionStatus {
    source: WorkbuddyCloudStatusSource,
    configured: bool,
    can_submit: bool,
    connection: WorkbuddyCloudStatusConnection,
    login: WorkbuddyCloudStatusLogin,
}

fn sanitize_workbuddy_cloud_connection_response(value: Value) -> Result<Value, String> {
    let status = serde_json::from_value::<WorkbuddyCloudConnectionStatus>(value)
        .map_err(|_| "Invalid CueMesh JSON response".to_string())?;
    serde_json::to_value(status).map_err(|_| "Invalid CueMesh JSON response".to_string())
}

#[derive(Serialize)]
pub struct Reply {
    data: Value,
    revision: Option<i64>,
}

impl Reply {
    /// Consume the reply and expose its payload to callers that dispatch CueMesh
    /// operations on behalf of background subsystems (e.g. script automations).
    pub fn into_data(self) -> Value {
        self.data
    }
}

#[derive(Deserialize)]
pub(crate) struct EndpointRecord {
    product: String,
    pub(crate) pid: u32,
    #[serde(default)]
    instance_id: Option<String>,
    pub(crate) bind: SocketAddr,
    token_required: bool,
}

#[derive(Serialize)]
pub struct DiscoveredEndpoint {
    pub(crate) base_url: String,
    pub(crate) token_required: bool,
    pub(crate) managed_preview: bool,
}

/// Shared with the CLI. DCC Buddy keeps its manifests and SQLite data in its
/// own application directory unless the caller specifies CUEMESH_HOME.
pub(crate) fn service_run_dir() -> Option<PathBuf> {
    std::env::var_os("CUEMESH_HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            let user = if cfg!(windows) {
                std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))
            } else {
                std::env::var_os("HOME")
            };
            user.map(|path| PathBuf::from(path).join(".cuemesh"))
        })
        .map(|home| home.join("run"))
}

pub(crate) fn read_endpoint() -> Option<EndpointRecord> {
    let file = service_run_dir()?.join("cuemesh.endpoint.json");
    let entry: EndpointRecord = serde_json::from_slice(&std::fs::read(file).ok()?).ok()?;
    (entry.product == "CueMesh" && entry.pid > 0 && is_adoptable_bind(entry.bind)).then_some(entry)
}

/// A published bind is adoptable when it has a concrete port and is either a
/// loopback address or a wildcard. The CLI publishes wildcard binds for its
/// LAN mode; the local address is always reachable over loopback, so both
/// forms are valid discovery hints.
pub(crate) fn is_adoptable_bind(bind: SocketAddr) -> bool {
    let ip = bind.ip();
    bind.port() != 0
        && (ip.is_loopback()
            || ip == IpAddr::V4(Ipv4Addr::UNSPECIFIED)
            || ip == IpAddr::V6(Ipv6Addr::UNSPECIFIED))
}

/// Map a published bind (loopback or wildcard) to the loopback address used
/// to probe and talk to the local service. Adoption never caches a wildcard
/// address in the discovery record.
pub(crate) fn loopback_probe_addr(bind: SocketAddr) -> SocketAddr {
    if bind.ip().is_loopback() {
        bind
    } else {
        SocketAddr::new(
            if bind.is_ipv4() {
                IpAddr::V4(Ipv4Addr::LOCALHOST)
            } else {
                IpAddr::V6(Ipv6Addr::LOCALHOST)
            },
            bind.port(),
        )
    }
}

fn preview_token(base_url: &str, endpoint: Option<&EndpointRecord>) -> Option<String> {
    std::env::var_os("CUEMESH_HOME").filter(|value| !value.is_empty())?;
    let endpoint = endpoint?;
    if !preview_endpoint_matches(base_url, endpoint) {
        return None;
    }
    std::env::var("DCC_MCP_DESKTOP_CUEMESH_TOKEN")
        .ok()
        .filter(|token| token.len() == 64 && token.bytes().all(|byte| byte.is_ascii_hexdigit()))
}

fn preview_endpoint_matches(base_url: &str, endpoint: &EndpointRecord) -> bool {
    endpoint.token_required
        && is_adoptable_bind(endpoint.bind)
        && base_url.trim().trim_end_matches('/')
            == format!("http://{}", loopback_probe_addr(endpoint.bind))
}

pub(crate) fn preview_bearer_for_base_url(base_url: &str) -> Option<String> {
    crate::cuemesh_host::hosted_bearer_for_loopback_url(base_url).or_else(|| {
        let endpoint = read_endpoint();
        preview_token(base_url, endpoint.as_ref())
    })
}

#[cfg(test)]
mod preview_tests {
    use super::{
        cuemesh_request, fetch_workbuddy_http_action, is_adoptable_bind, literal_loopback_url,
        loopback_probe_addr, map_workbuddy_http_runtime_error, preview_endpoint_matches,
        probe_service, request_timeout, sanitize_plugin_response,
        sanitize_workbuddy_cloud_connection_response, sanitize_workbuddy_http_auth_response,
        sanitize_workbuddy_http_runtime_response, service_url, subagent_assignment_body,
        workbuddy_consent_url, workbuddy_http_action_url, CancelWorkbuddyHttpAuthRequest,
        EndpointRecord, Request, StartWorkbuddyHttpAuthRequest, SubagentAssignmentOptions,
        SubagentRecipient, WorkbuddyHttpAuthMethod, WorkbuddyHttpAuthRequest,
        WorkbuddyHttpRuntimeFailureCode, WorkbuddyHttpRuntimeRequest,
    };
    use serde_json::{json, Value};
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpStream;

    fn read_loopback_request(reader: &mut BufReader<TcpStream>) -> (String, String, Vec<u8>) {
        let mut request_line = String::new();
        reader.read_line(&mut request_line).unwrap();
        let mut headers = String::new();
        loop {
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            if line == "\r\n" || line.is_empty() {
                break;
            }
            headers.push_str(&line);
        }
        let content_length = headers
            .lines()
            .find_map(|line| {
                line.to_ascii_lowercase()
                    .strip_prefix("content-length:")
                    .and_then(|value| value.trim().parse::<usize>().ok())
            })
            .unwrap_or(0);
        let mut body = vec![0; content_length];
        reader.read_exact(&mut body).unwrap();
        (request_line.trim_end().to_string(), headers, body)
    }

    fn write_loopback_response(reader: &mut BufReader<TcpStream>, status: &str, body: &str) {
        write!(
            reader.get_mut(),
            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        )
        .unwrap();
        reader.get_mut().write_all(body.as_bytes()).unwrap();
    }

    #[test]
    fn a_preview_token_matches_only_the_private_loopback_endpoint() {
        let mut endpoint = EndpointRecord {
            instance_id: None,
            product: "CueMesh".into(),
            pid: 1,
            bind: "127.0.0.1:17342".parse().unwrap(),
            token_required: true,
        };
        assert!(preview_endpoint_matches(
            "http://127.0.0.1:17342/",
            &endpoint
        ));
        assert!(!preview_endpoint_matches(
            "http://127.0.0.1:7474",
            &endpoint
        ));
        assert!(!preview_endpoint_matches("https://example.org", &endpoint));
        assert!(!preview_endpoint_matches(
            "http://127.0.0.1:17342/proxy",
            &endpoint
        ));
        endpoint.token_required = false;
        assert!(!preview_endpoint_matches(
            "http://127.0.0.1:17342",
            &endpoint
        ));
    }

    #[test]
    fn wildcard_published_binds_are_adopted_only_over_loopback() {
        for raw in ["0.0.0.0:7474", "[::]:7474", "127.0.0.1:7474", "[::1]:7474"] {
            let bind: std::net::SocketAddr = raw.parse().unwrap();
            assert!(is_adoptable_bind(bind), "{raw}");
            let probed = loopback_probe_addr(bind);
            assert!(probed.ip().is_loopback(), "{raw} -> {probed}");
            assert_eq!(probed.port(), bind.port());
        }
        for raw in ["192.168.1.10:7474", "0.0.0.0:0", "8.8.8.8:7474"] {
            let bind: std::net::SocketAddr = raw.parse().unwrap();
            assert!(!is_adoptable_bind(bind), "{raw}");
        }
        // A wildcard record matches the loopback preview URL, never the raw bind.
        let wildcard = EndpointRecord {
            instance_id: None,
            product: "CueMesh".into(),
            pid: 1,
            bind: "0.0.0.0:17342".parse().unwrap(),
            token_required: true,
        };
        assert!(preview_endpoint_matches(
            "http://127.0.0.1:17342",
            &wildcard
        ));
        assert!(!preview_endpoint_matches("http://0.0.0.0:17342", &wildcard));
    }

    /// A minimal loopback HTTP fixture that answers each request from a queue.
    fn serve_once(
        responses: Vec<(&'static str, &'static str)>,
    ) -> (String, std::thread::JoinHandle<()>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = std::thread::spawn(move || {
            for (status, body) in responses {
                let (mut stream, _) = listener.accept().unwrap();
                let mut buf = [0u8; 2048];
                let _ = stream.read(&mut buf).unwrap();
                let response = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                stream.write_all(response.as_bytes()).unwrap();
            }
        });
        (format!("http://{addr}"), handle)
    }

    #[test]
    fn probe_never_adopts_a_foreign_listener_on_401() {
        // A foreign listener answers every status probe with 401. Even though
        // the discovery record says token_required=false, Desktop must not
        // treat it as an adoptable locked CueMesh service.
        let (base, server) = serve_once(vec![("401 Unauthorized", r#"{"error":"unauthorized"}"#)]);
        let bind: std::net::SocketAddr = base.trim_start_matches("http://").parse().unwrap();
        let entry = EndpointRecord {
            instance_id: None,
            product: "CueMesh".into(),
            pid: 424242,
            bind,
            token_required: false,
        };
        let probe = tauri::async_runtime::block_on(probe_service(bind, Some(&entry)));
        assert!(
            probe.is_none(),
            "a 401 foreign listener must never be adopted"
        );
        server.join().unwrap();
    }

    #[test]
    fn probe_checks_identity_before_token_required_401() {
        // daemon/status returns 401 (no credential for a token-protected
        // service) -> no adoption without proof of ownership. A foreign
        // listener that always 401s must not be taken over.
        let (base, server) = serve_once(vec![("401 Unauthorized", r#"{"error":"unauthorized"}"#)]);
        let bind: std::net::SocketAddr = base.trim_start_matches("http://").parse().unwrap();
        let entry = EndpointRecord {
            instance_id: Some("owned-instance".into()),
            product: "CueMesh".into(),
            pid: std::process::id(),
            bind,
            token_required: true,
        };
        let probe = tauri::async_runtime::block_on(probe_service(bind, Some(&entry)));
        assert!(probe.is_none());
        server.join().unwrap();
    }

    #[test]
    fn probe_adopts_wildcard_record_over_loopback_with_verified_identity() {
        // A CueMesh listener whose daemon/status proves PID + instance on a
        // wildcard bind is adopted over loopback, never at the wildcard addr.
        let (base, server) = serve_once(vec![
            (
                "200 OK",
                r#"{"product":"CueMesh","pid":424242,"instance_id":"wildcard-instance","bind":"0.0.0.0:7474"}"#,
            ),
            (
                "200 OK",
                r#"{"product":"CueMesh","api_version":"v1","instance_id":"wildcard-instance","version":"0.8.1","bind":"0.0.0.0:7474"}"#,
            ),
        ]);
        let probe_port: u16 = base
            .trim_start_matches("http://")
            .rsplit(':')
            .next()
            .unwrap()
            .parse()
            .unwrap();
        let wildcard: std::net::SocketAddr = format!("0.0.0.0:{probe_port}").parse().unwrap();
        let entry = EndpointRecord {
            instance_id: Some("wildcard-instance".into()),
            product: "CueMesh".into(),
            pid: 424242,
            bind: wildcard,
            token_required: false,
        };
        let probe = tauri::async_runtime::block_on(probe_service(wildcard, Some(&entry)))
            .expect("verified wildcard service must be adopted");
        assert_eq!(
            probe.endpoint.base_url,
            format!("http://127.0.0.1:{probe_port}")
        );
        assert!(!probe.endpoint.base_url.contains("0.0.0.0"));
        server.join().unwrap();
    }

    #[test]
    fn credential_configuration_requires_a_literal_loopback_host() {
        assert!(literal_loopback_url(
            &reqwest::Url::parse("http://127.0.0.1:1234").unwrap()
        ));
        assert!(literal_loopback_url(
            &reqwest::Url::parse("http://[::1]:1234").unwrap()
        ));
        assert!(!literal_loopback_url(
            &reqwest::Url::parse("http://localhost:1234").unwrap()
        ));
        assert!(!literal_loopback_url(
            &reqwest::Url::parse("https://example.com").unwrap()
        ));
    }

    #[test]
    fn workbuddy_http_actions_allow_only_bounded_official_https_origins() {
        assert_eq!(
            workbuddy_http_action_url("https://www.workbuddy.cn/login?state=fixture")
                .unwrap()
                .host_str(),
            Some("www.workbuddy.cn")
        );
        for value in [
            "http://www.workbuddy.cn/login",
            "https://www.workbuddy.cn.evil.test/login",
            "https://evil@www.workbuddy.cn/login",
            "https://www.workbuddy.cn:9443/login",
            "https://www.workbuddy.cn/login#token",
        ] {
            assert!(workbuddy_http_action_url(value).is_err());
        }
        assert!(workbuddy_http_action_url(&format!(
            "https://www.workbuddy.cn/{}",
            "a".repeat(4097)
        ))
        .is_err());
    }

    #[test]
    fn workbuddy_http_action_reads_only_the_matching_authenticated_loopback_attempt() {
        tauri::async_runtime::block_on(async {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let address = listener.local_addr().unwrap();
            let server = std::thread::spawn(move || {
                let (stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(stream);
                let (line, headers, _) = read_loopback_request(&mut reader);
                assert_eq!(line, "GET /api/v1/agents/agent-1/workbuddy-http/auth/550e8400-e29b-41d4-a716-446655440000/action HTTP/1.1");
                assert!(headers
                    .to_ascii_lowercase()
                    .contains("authorization: bearer fixture-token"));
                write_loopback_response(
                    &mut reader,
                    "200 OK",
                    r#"{"authorization_url":"https://www.workbuddy.cn/login?state=fixture"}"#,
                );
            });
            let action = fetch_workbuddy_http_action(
                &format!("http://{address}"),
                Some("fixture-token".into()),
                "agent-1",
                "550e8400-e29b-41d4-a716-446655440000",
            )
            .await
            .unwrap()
            .unwrap();
            assert_eq!(action.host_str(), Some("www.workbuddy.cn"));
            server.join().unwrap();
            assert!(fetch_workbuddy_http_action(
                "https://example.org",
                Some("fixture-token".into()),
                "agent-1",
                "550e8400-e29b-41d4-a716-446655440000"
            )
            .await
            .is_err());
            assert!(
                fetch_workbuddy_http_action("http://127.0.0.1:1", None, "agent-1", "invalid")
                    .await
                    .is_err()
            );
        });
    }

    #[test]
    fn workbuddy_http_action_handles_pending_and_rejects_untrusted_responses() {
        tauri::async_runtime::block_on(async {
            for (body, is_pending) in [
                (r#"{"authorization_url":null}"#, true),
                (
                    r#"{"authorization_url":"https://attacker.example/"}"#,
                    false,
                ),
                (r#"{"authorization_url":null,"unexpected":"secret"}"#, false),
            ] {
                let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
                let address = listener.local_addr().unwrap();
                let server = std::thread::spawn(move || {
                    let (stream, _) = listener.accept().unwrap();
                    let mut reader = BufReader::new(stream);
                    let _ = read_loopback_request(&mut reader);
                    write_loopback_response(&mut reader, "200 OK", body);
                });
                let result = fetch_workbuddy_http_action(
                    &format!("http://{address}"),
                    Some("fixture-token".into()),
                    "agent-1",
                    "550e8400-e29b-41d4-a716-446655440000",
                )
                .await;
                if is_pending {
                    assert!(matches!(result, Ok(None)));
                } else {
                    assert!(result.is_err());
                }
                server.join().unwrap();
            }
        });
    }

    #[test]
    fn workbuddy_http_auth_is_strict_and_only_start_uses_the_long_timeout() {
        const ATTEMPT_ID: &str = "550e8400-e29b-41d4-a716-446655440000";
        let discover = Request::WorkbuddyHttpAuth(WorkbuddyHttpAuthRequest {
            id: "agent-1".into(),
        });
        let start = Request::StartWorkbuddyHttpAuth(StartWorkbuddyHttpAuthRequest {
            id: "agent-1".into(),
            method_id: WorkbuddyHttpAuthMethod::Internal,
            attempt_id: ATTEMPT_ID.into(),
        });
        let cancel = Request::CancelWorkbuddyHttpAuth(CancelWorkbuddyHttpAuthRequest {
            id: "agent-1".into(),
            attempt_id: ATTEMPT_ID.into(),
        });
        assert_eq!(request_timeout(&discover), None);
        assert_eq!(
            request_timeout(&start),
            Some(std::time::Duration::from_secs(130))
        );
        assert_eq!(request_timeout(&cancel), None);

        for invalid in [
            json!({"kind":"start_workbuddy_http_auth","id":"agent-1","method_id":"password","attempt_id":ATTEMPT_ID}),
            json!({"kind":"start_workbuddy_http_auth","id":"agent-1","method_id":"internal","attempt_id":ATTEMPT_ID,"token":"must-not-be-accepted"}),
            json!({"kind":"cancel_workbuddy_http_auth","id":"agent-1","attempt_id":ATTEMPT_ID,"password":"must-not-be-accepted"}),
        ] {
            assert!(serde_json::from_value::<Request>(invalid).is_err());
        }
    }

    #[test]
    fn workbuddy_http_auth_accepts_only_filtered_status_and_methods() {
        const ATTEMPT_ID: &str = "550e8400-e29b-41d4-a716-446655440000";
        let discover = Request::WorkbuddyHttpAuth(WorkbuddyHttpAuthRequest {
            id: "agent-1".into(),
        });
        assert_eq!(
            sanitize_workbuddy_http_auth_response(
                &discover,
                json!({"status":"unknown","methods":["external","internal","ioa"]}),
            )
            .unwrap(),
            json!({"status":"unknown","methods":["external","internal","ioa"]})
        );
        for invalid in [
            json!({"status":"session_verified","methods":["external"]}),
            json!({"status":"unknown","methods":["external","external"]}),
            json!({"status":"unknown","methods":["password"]}),
            json!({"status":"unknown","methods":["external"],"access_token":"must-not-be-forwarded"}),
        ] {
            assert_eq!(
                sanitize_workbuddy_http_auth_response(&discover, invalid).unwrap_err(),
                "Invalid CueMesh JSON response"
            );
        }

        let start = Request::StartWorkbuddyHttpAuth(StartWorkbuddyHttpAuthRequest {
            id: "agent-1".into(),
            method_id: WorkbuddyHttpAuthMethod::Internal,
            attempt_id: ATTEMPT_ID.into(),
        });
        assert_eq!(
            sanitize_workbuddy_http_auth_response(
                &start,
                json!({"status":"session_verified","methods":["internal"]}),
            )
            .unwrap(),
            json!({"status":"session_verified","methods":["internal"]})
        );
        assert!(sanitize_workbuddy_http_auth_response(
            &start,
            json!({"status":"session_verified","methods":["external"]}),
        )
        .is_err());
        assert!(sanitize_workbuddy_http_auth_response(
            &start,
            json!({"status":"cancellation_requested","methods":["internal"]}),
        )
        .is_err());
    }

    #[test]
    fn workbuddy_http_auth_requires_authenticated_literal_loopback_and_valid_ids() {
        let discover = || {
            Request::WorkbuddyHttpAuth(WorkbuddyHttpAuthRequest {
                id: "agent-1".into(),
            })
        };
        for (url, token) in [
            ("http://127.0.0.1:1", None),
            ("http://localhost:1", Some("gateway-token")),
            ("https://example.test", Some("gateway-token")),
        ] {
            let error = tauri::async_runtime::block_on(cuemesh_request(
                url.into(),
                token.map(str::to_owned),
                discover(),
            ))
            .err()
            .unwrap();
            assert!(error.contains("authenticated local CueMesh service"));
        }
        for id in ["", ".", "..", " agent", "agent ", "agent\nagent"] {
            let error = tauri::async_runtime::block_on(cuemesh_request(
                "http://127.0.0.1:1".into(),
                Some("gateway-token".into()),
                Request::WorkbuddyHttpAuth(WorkbuddyHttpAuthRequest { id: id.into() }),
            ))
            .err()
            .unwrap();
            assert_eq!(error, "A valid CueMesh Agent ID is required");
        }
        for attempt_id in [
            "00000000-0000-0000-0000-000000000000",
            "not-a-uuid",
            "550e8400e29b41d4a716446655440000",
        ] {
            let error = tauri::async_runtime::block_on(cuemesh_request(
                "http://127.0.0.1:1".into(),
                Some("gateway-token".into()),
                Request::StartWorkbuddyHttpAuth(StartWorkbuddyHttpAuthRequest {
                    id: "agent-1".into(),
                    method_id: WorkbuddyHttpAuthMethod::Internal,
                    attempt_id: attempt_id.into(),
                }),
            ))
            .err()
            .unwrap();
            assert_eq!(
                error,
                "A valid WorkBuddy authentication attempt ID is required"
            );
        }
    }

    #[test]
    fn workbuddy_http_auth_maps_empty_accepted_cancel_while_start_is_pending() {
        use std::net::TcpListener;
        use std::sync::mpsc;

        const AGENT_ID: &str = "agent-1";
        const ATTEMPT_ID: &str = "550e8400-e29b-41d4-a716-446655440000";
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let (start_received, start_ready) = mpsc::channel();
        let server = std::thread::spawn(move || {
            let mut captured = Vec::new();

            let (stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream);
            let discover = read_loopback_request(&mut reader);
            write_loopback_response(
                &mut reader,
                "200 OK",
                r#"{"status":"unknown","methods":["external","internal"]}"#,
            );
            captured.push(discover);

            let (stream, _) = listener.accept().unwrap();
            let mut started = BufReader::new(stream);
            let start = read_loopback_request(&mut started);
            captured.push(start);
            start_received.send(()).unwrap();

            let (stream, _) = listener.accept().unwrap();
            let mut cancelled = BufReader::new(stream);
            let cancel = read_loopback_request(&mut cancelled);
            write_loopback_response(&mut cancelled, "202 Accepted", "");
            captured.push(cancel);

            write_loopback_response(
                &mut started,
                "200 OK",
                r#"{"status":"cancelled","methods":[]}"#,
            );
            captured
        });

        let base_url = format!("http://{address}");
        let call = |request| {
            tauri::async_runtime::block_on(cuemesh_request(
                base_url.clone(),
                Some("gateway-token".into()),
                request,
            ))
        };
        assert_eq!(
            call(Request::WorkbuddyHttpAuth(WorkbuddyHttpAuthRequest {
                id: AGENT_ID.into()
            }))
            .unwrap()
            .data,
            json!({"status":"unknown","methods":["external","internal"]})
        );

        let start_base_url = base_url.clone();
        let pending_start = std::thread::spawn(move || {
            tauri::async_runtime::block_on(cuemesh_request(
                start_base_url,
                Some("gateway-token".into()),
                Request::StartWorkbuddyHttpAuth(StartWorkbuddyHttpAuthRequest {
                    id: AGENT_ID.into(),
                    method_id: WorkbuddyHttpAuthMethod::Internal,
                    attempt_id: ATTEMPT_ID.into(),
                }),
            ))
        });
        start_ready
            .recv_timeout(std::time::Duration::from_secs(5))
            .unwrap();
        assert!(!pending_start.is_finished());
        let cancelled = call(Request::CancelWorkbuddyHttpAuth(
            CancelWorkbuddyHttpAuthRequest {
                id: AGENT_ID.into(),
                attempt_id: ATTEMPT_ID.into(),
            },
        ))
        .unwrap();
        assert_eq!(
            cancelled.data,
            json!({"status":"cancellation_requested","methods":[]})
        );
        let start = pending_start.join().unwrap().unwrap();
        assert_eq!(start.data, json!({"status":"cancelled","methods":[]}));

        let captured = server.join().unwrap();
        let auth_path = format!("/api/v1/agents/{AGENT_ID}/workbuddy-http/auth");
        assert_eq!(captured[0].0, format!("GET {auth_path} HTTP/1.1"));
        assert_eq!(captured[1].0, format!("POST {auth_path} HTTP/1.1"));
        assert_eq!(
            captured[2].0,
            format!("DELETE {auth_path}/{ATTEMPT_ID} HTTP/1.1")
        );
        assert!(captured[1]
            .1
            .to_ascii_lowercase()
            .contains("authorization: bearer gateway-token"));
        assert_eq!(
            serde_json::from_slice::<Value>(&captured[1].2).unwrap(),
            json!({"method_id":"internal","attempt_id":ATTEMPT_ID})
        );
        assert!(captured[0].2.is_empty());
        assert!(captured[2].2.is_empty());
    }

    #[test]
    fn workbuddy_http_runtime_operations_are_strict_and_only_start_has_a_long_timeout() {
        let status = Request::WorkbuddyHttpRuntime(WorkbuddyHttpRuntimeRequest {
            id: "agent-1".into(),
        });
        let start = Request::StartWorkbuddyHttpRuntime(WorkbuddyHttpRuntimeRequest {
            id: "agent-1".into(),
        });
        let stop = Request::StopWorkbuddyHttpRuntime(WorkbuddyHttpRuntimeRequest {
            id: "agent-1".into(),
        });
        assert_eq!(request_timeout(&status), None);
        assert_eq!(
            request_timeout(&start),
            Some(std::time::Duration::from_secs(90))
        );
        assert_eq!(request_timeout(&stop), None);
        for invalid in [
            json!({"kind":"workbuddy_http_runtime","id":"agent-1","token":"must-not-be-accepted"}),
            json!({"kind":"start_workbuddy_http_runtime","id":"agent-1","password":"must-not-be-accepted"}),
            json!({"kind":"stop_workbuddy_http_runtime","id":"agent-1","endpoint":"http://127.0.0.1"}),
        ] {
            assert!(serde_json::from_value::<Request>(invalid).is_err());
        }
    }

    #[test]
    fn workbuddy_http_runtime_accepts_only_safe_stage_shapes() {
        for (input, expected) in [
            (
                json!({"stage":"initialized","version":"5.12.1","login":"unknown"}),
                json!({"stage":"initialized","version":"5.12.1","login":"unknown"}),
            ),
            (
                json!({"stage":"starting","login":"unknown"}),
                json!({"stage":"starting","login":"unknown"}),
            ),
            (
                json!({"stage":"installed","supported_version":"5.12.1","login":"unknown"}),
                json!({"stage":"installed","supported_version":"5.12.1","login":"unknown"}),
            ),
            (
                json!({"stage":"unsupported_installation","supported_version":"5.12.1","login":"unknown"}),
                json!({"stage":"unsupported_installation","supported_version":"5.12.1","login":"unknown"}),
            ),
            (
                json!({"stage":"unsupported_platform","login":"unknown"}),
                json!({"stage":"unsupported_platform","login":"unknown"}),
            ),
        ] {
            assert_eq!(
                sanitize_workbuddy_http_runtime_response(input).unwrap(),
                expected
            );
        }
        for invalid in [
            json!({"stage":"initialized","login":"unknown"}),
            json!({"stage":"installed","login":"unknown"}),
            json!({"stage":"starting","version":"5.12.1","login":"unknown"}),
            json!({"stage":"initialized","version":"5.12.1","login":"authenticated"}),
            json!({"stage":"initialized","version":"5.12.1","login":"unknown","password":"must-not-be-forwarded"}),
        ] {
            assert_eq!(
                sanitize_workbuddy_http_runtime_response(invalid).unwrap_err(),
                "Invalid CueMesh JSON response"
            );
        }
    }

    #[test]
    fn workbuddy_http_runtime_uses_authenticated_literal_loopback_and_maps_empty_stop() {
        use std::net::TcpListener;

        const AGENT_ID: &str = "managed-workbuddy";
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let mut captured = Vec::new();
            for (status, body) in [
                (
                    "200 OK",
                    r#"{"stage":"installed","supported_version":"5.12.1","login":"unknown"}"#,
                ),
                (
                    "200 OK",
                    r#"{"stage":"initialized","version":"5.12.1","login":"unknown"}"#,
                ),
                ("204 No Content", ""),
            ] {
                let (stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(stream);
                let request = read_loopback_request(&mut reader);
                write_loopback_response(&mut reader, status, body);
                captured.push(request);
            }
            captured
        });

        let base_url = format!("http://{address}");
        let call = |request| {
            tauri::async_runtime::block_on(cuemesh_request(
                base_url.clone(),
                Some("gateway-token".into()),
                request,
            ))
        };
        assert_eq!(
            call(Request::WorkbuddyHttpRuntime(WorkbuddyHttpRuntimeRequest {
                id: AGENT_ID.into()
            }))
            .unwrap()
            .data,
            json!({"stage":"installed","supported_version":"5.12.1","login":"unknown"})
        );
        assert_eq!(
            call(Request::StartWorkbuddyHttpRuntime(
                WorkbuddyHttpRuntimeRequest {
                    id: AGENT_ID.into()
                }
            ))
            .unwrap()
            .data,
            json!({"stage":"initialized","version":"5.12.1","login":"unknown"})
        );
        assert_eq!(
            call(Request::StopWorkbuddyHttpRuntime(
                WorkbuddyHttpRuntimeRequest {
                    id: AGENT_ID.into()
                }
            ))
            .unwrap()
            .data,
            Value::Null
        );

        let captured = server.join().unwrap();
        let path = format!("/api/v1/agents/{AGENT_ID}/workbuddy-http/runtime");
        assert_eq!(captured[0].0, format!("GET {path} HTTP/1.1"));
        assert_eq!(captured[1].0, format!("POST {path} HTTP/1.1"));
        assert_eq!(captured[2].0, format!("DELETE {path} HTTP/1.1"));
        for (_, headers, body) in &captured {
            assert!(headers
                .to_ascii_lowercase()
                .contains("authorization: bearer gateway-token"));
            assert!(body.is_empty());
        }
    }

    #[test]
    fn workbuddy_http_runtime_rejects_untrusted_gateways_and_invalid_ids() {
        let status = || {
            Request::WorkbuddyHttpRuntime(WorkbuddyHttpRuntimeRequest {
                id: "agent-1".into(),
            })
        };
        for (url, token) in [
            ("http://127.0.0.1:1", None),
            ("http://localhost:1", Some("gateway-token")),
            ("https://example.test", Some("gateway-token")),
        ] {
            let error = tauri::async_runtime::block_on(cuemesh_request(
                url.into(),
                token.map(str::to_owned),
                status(),
            ))
            .err()
            .unwrap();
            assert_eq!(
                error,
                "WorkBuddy HTTP runtime management requires an authenticated local CueMesh service"
            );
        }
        for id in [
            "".to_string(),
            ".".into(),
            "..".into(),
            " agent".into(),
            "agent ".into(),
            "agent\nagent".into(),
            "a".repeat(201),
        ] {
            let error = tauri::async_runtime::block_on(cuemesh_request(
                "http://127.0.0.1:1".into(),
                Some("gateway-token".into()),
                Request::WorkbuddyHttpRuntime(WorkbuddyHttpRuntimeRequest { id }),
            ))
            .err()
            .unwrap();
            assert_eq!(error, "A valid CueMesh Agent ID is required");
        }
    }

    #[test]
    fn workbuddy_http_runtime_maps_only_exact_fixed_stage_errors() {
        for (message, expected) in [
            (
                "WorkBuddy service: supported lite bundle is missing",
                WorkbuddyHttpRuntimeFailureCode::UnsupportedInstallation,
            ),
            (
                "adapter capability is unsupported: Installed WorkBuddy launcher requires Windows",
                WorkbuddyHttpRuntimeFailureCode::UnsupportedPlatform,
            ),
            (
                "WorkBuddy service: required Windows system utility is missing",
                WorkbuddyHttpRuntimeFailureCode::RuntimeEnvironmentUnavailable,
            ),
            (
                "WorkBuddy service: installed executable signature is not valid",
                WorkbuddyHttpRuntimeFailureCode::SignatureVerificationFailed,
            ),
            (
                "WorkBuddy service: cannot reserve a loopback port",
                WorkbuddyHttpRuntimeFailureCode::RuntimePreparationFailed,
            ),
            (
                "WorkBuddy service: owned process could not start",
                WorkbuddyHttpRuntimeFailureCode::ProcessStartFailed,
            ),
            (
                "WorkBuddy service: owned process exited before listening",
                WorkbuddyHttpRuntimeFailureCode::ProcessExited,
            ),
            (
                "WorkBuddy service: failed to check listener ownership",
                WorkbuddyHttpRuntimeFailureCode::ListenerVerificationFailed,
            ),
            (
                "WorkBuddy service: owned loopback listener timed out",
                WorkbuddyHttpRuntimeFailureCode::ListenerTimeout,
            ),
            (
                "WorkBuddy service: listener is owned but authenticated ACP initialization failed",
                WorkbuddyHttpRuntimeFailureCode::AcpInitializationFailed,
            ),
        ] {
            assert_eq!(map_workbuddy_http_runtime_error(message), Some(expected));
        }
        for unknown in [
            "WorkBuddy service: supported lite bundle is missing ",
            "WorkBuddy service: failed at C:/Users/private tokens.txt",
            "prefix WorkBuddy service: owned loopback listener timed out",
            "adapter capability is unsupported: some future platform",
        ] {
            assert_eq!(map_workbuddy_http_runtime_error(unknown), None);
        }
    }

    #[test]
    fn workbuddy_http_runtime_error_transport_never_reflects_unknown_body_details() {
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let mut captured = Vec::new();
            for (status, body) in [
                (
                    "502 Bad Gateway",
                    r#"{"error":"WorkBuddy service: owned loopback listener timed out"}"#,
                ),
                (
                    "502 Bad Gateway",
                    r#"{"error":"WorkBuddy service: owned loopback listener timed out","path":"C:/Users/private"}"#,
                ),
                (
                    "502 Bad Gateway",
                    r#"{"error":"WorkBuddy service: failed at C:/Users/private token=must-not-leak"}"#,
                ),
            ] {
                let (stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(stream);
                let request = read_loopback_request(&mut reader);
                write_loopback_response(&mut reader, status, body);
                captured.push(request);
            }
            captured
        });

        let base_url = format!("http://{address}");
        let call = || {
            tauri::async_runtime::block_on(cuemesh_request(
                base_url.clone(),
                Some("gateway-token".into()),
                Request::StartWorkbuddyHttpRuntime(WorkbuddyHttpRuntimeRequest {
                    id: "managed-workbuddy".into(),
                }),
            ))
            .err()
            .unwrap()
        };
        assert_eq!(call(), "workbuddy_runtime:listener_timeout");
        for error in [call(), call()] {
            assert_eq!(
                error,
                "CueMesh WorkBuddy runtime returned HTTP 502 Bad Gateway"
            );
            for private in ["C:/Users/private", "must-not-leak", "token"] {
                assert!(!error.contains(private));
            }
        }
        assert_eq!(server.join().unwrap().len(), 3);
    }

    #[test]
    fn remote_tokens_require_https_and_urls_cannot_embed_credentials() {
        assert!(service_url("http://192.0.2.1:7474", true).is_err());
        assert!(service_url("https://cue.example.test/proxy", true).is_ok());
        assert!(service_url("http://127.0.0.1:7474", true).is_ok());
        for invalid in [
            "https://token@cue.example.test",
            "https://cue.example.test?token=secret",
            "https://cue.example.test/#token",
        ] {
            assert!(service_url(invalid, true).is_err());
        }
    }

    #[test]
    fn workbuddy_consent_opens_only_the_official_authorization_endpoint() {
        assert!(
            workbuddy_consent_url("https://www.workbuddy.cn/openapi/v2/authorize?state=abc")
                .is_ok()
        );
        for url in [
            "https://www.workbuddy.cn.evil.example/openapi/v2/authorize",
            "https://www.workbuddy.cn:444/openapi/v2/authorize",
            "https://www.workbuddy.cn/openapi/v2/other",
            "https://user@www.workbuddy.cn/openapi/v2/authorize",
            "https://www.workbuddy.cn/openapi/v2/authorize#fragment",
            "http://www.workbuddy.cn/openapi/v2/authorize",
        ] {
            assert!(workbuddy_consent_url(url).is_err(), "{url}");
        }
    }

    #[test]
    fn enterprise_settings_send_only_to_an_authenticated_literal_loopback_gateway() {
        use std::io::{BufRead, BufReader, Read, Write};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(std::time::Duration::from_secs(10)))
                .unwrap();
            let mut reader = BufReader::new(stream);
            let mut headers = String::new();
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if line == "\r\n" || line.is_empty() {
                    break;
                }
                headers.push_str(&line);
            }
            let length = headers
                .lines()
                .find_map(|line| {
                    line.to_ascii_lowercase()
                        .strip_prefix("content-length:")
                        .and_then(|value| value.trim().parse::<usize>().ok())
                })
                .unwrap();
            let mut body = vec![0; length];
            reader.read_exact(&mut body).unwrap();
            let response = r#"{"transport":"workbuddy-enterprise-acp","configured":true}"#;
            write!(reader.get_mut(), "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", response.len(), response).unwrap();
            (
                headers,
                serde_json::from_slice::<serde_json::Value>(&body).unwrap(),
            )
        });
        let input = || Request::UpdateEnterpriseConnection {
            id: "enterprise".into(),
            agent_url: "https://example.ma.workbuddy.cn".into(),
            session_id: "fixture-session".into(),
            token: "fixture-secret".into(),
        };
        let result = tauri::async_runtime::block_on(cuemesh_request(
            format!("http://{address}"),
            Some("gateway-token".into()),
            input(),
        ))
        .unwrap();
        assert_eq!(result.data["configured"], true);
        let (headers, body) = server.join().unwrap();
        assert!(headers
            .starts_with("PUT /api/v1/agents/enterprise/workbuddy-enterprise/connection HTTP/1.1"));
        assert!(headers
            .to_ascii_lowercase()
            .contains("authorization: bearer gateway-token"));
        assert_eq!(body["session_id"], "fixture-session");
        assert_eq!(body["token"], "fixture-secret");
        for (url, token) in [
            ("http://127.0.0.1:1", None),
            ("http://localhost:1", Some("gateway-token")),
            ("https://example.com", Some("gateway-token")),
        ] {
            assert!(tauri::async_runtime::block_on(cuemesh_request(
                url.into(),
                token.map(str::to_owned),
                input()
            ))
            .is_err());
        }
    }

    #[test]
    fn workbuddy_cloud_connection_uses_an_authenticated_isolated_loopback_fixture() {
        use std::net::TcpListener;

        const AGENT_ID: &str = "agent/../cloud ?#";
        const ACCESS_TOKEN: &str = "fixture-cloud-access-token";
        const TASK_ID: &str = "fixture-cloud-task";
        const DELEGATED_HOST: &str = "https://delegated.example.test";
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let responses = [
            (
                "200 OK",
                r#"{"source":"memory","configured":true,"can_submit":true,"connection":"unverified","login":"unknown","access_token":"fixture-cloud-access-token","request":{"task_id":"fixture-cloud-task","access_token":"fixture-cloud-access-token","delegated_acp_host":"https://delegated.example.test"}}"#,
            ),
            (
                "200 OK",
                r#"{"source":"memory","configured":true,"can_submit":true,"connection":"unverified","login":"unknown","access_token":"fixture-cloud-access-token","task_id":"fixture-cloud-task","delegated_acp_host":"https://delegated.example.test","echo":{"access_token":"fixture-cloud-access-token","task_id":"fixture-cloud-task","delegated_acp_host":"https://delegated.example.test"}}"#,
            ),
            (
                "200 OK",
                r#"{"source":"unconfigured","configured":false,"can_submit":false,"connection":"unverified","login":"unknown"}"#,
            ),
            (
                "200 OK",
                r#"{"source":"memory","configured":true,"can_submit":true,"connection":"unverified","login":"unknown"}"#,
            ),
            (
                "500 Internal Server Error",
                r#"{"error":"fixture-cloud-access-token fixture-cloud-task https://delegated.example.test","request_body":{"task_id":"fixture-cloud-task","access_token":"fixture-cloud-access-token"}}"#,
            ),
            (
                "200 OK",
                r#"{"source":"memory","configured":true,"can_submit":true,"connection":"verified","login":"unknown"}"#,
            ),
            (
                "200 OK",
                r#"{"source":{"access_token":"fixture-cloud-access-token","task_id":"fixture-cloud-task"},"configured":true,"can_submit":true,"connection":"unverified","login":"unknown"}"#,
            ),
        ];
        let server = std::thread::spawn(move || {
            let mut captured = Vec::new();
            for (status, response_body) in responses {
                let (stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(std::time::Duration::from_secs(10)))
                    .unwrap();
                let mut reader = BufReader::new(stream);
                let request = read_loopback_request(&mut reader);
                write_loopback_response(&mut reader, status, response_body);
                captured.push(request);
            }
            captured
        });

        let base_url = format!("http://{address}");
        let call = |request: Request| {
            tauri::async_runtime::block_on(cuemesh_request(
                base_url.clone(),
                Some("gateway-token".into()),
                request,
            ))
        };
        let update = |delegated_acp_host: Option<&str>| Request::UpdateWorkbuddyCloudConnection {
            id: AGENT_ID.into(),
            task_id: TASK_ID.into(),
            access_token: ACCESS_TOKEN.into(),
            delegated_acp_host: delegated_acp_host.map(str::to_owned),
        };

        let configured_status = json!({
            "source": "memory",
            "configured": true,
            "can_submit": true,
            "connection": "unverified",
            "login": "unknown"
        });
        let cleared_status = json!({
            "source": "unconfigured",
            "configured": false,
            "can_submit": false,
            "connection": "unverified",
            "login": "unknown"
        });

        let put = call(update(Some(DELEGATED_HOST))).unwrap();
        assert_eq!(put.data, configured_status);
        assert!(put.data.get("request").is_none());
        assert!(!put.data.to_string().contains(ACCESS_TOKEN));

        let get = call(Request::WorkbuddyCloudConnection {
            id: AGENT_ID.into(),
        })
        .unwrap();
        assert_eq!(get.data, configured_status);
        assert!(!get.data.to_string().contains(ACCESS_TOKEN));

        let delete = call(Request::ClearWorkbuddyCloudConnection {
            id: AGENT_ID.into(),
        })
        .unwrap();
        assert_eq!(delete.data, cleared_status);

        let put_without_host = call(update(None)).unwrap();
        assert_eq!(put_without_host.data, configured_status);
        assert!(!put_without_host.data.to_string().contains(ACCESS_TOKEN));

        let error = call(update(None)).err().unwrap();
        assert_eq!(
            error,
            "CueMesh connection settings returned HTTP 500 Internal Server Error"
        );
        for _ in 0..2 {
            assert_eq!(
                call(update(None)).err().unwrap(),
                "Invalid CueMesh JSON response"
            );
        }

        let captured = server.join().unwrap();
        assert_eq!(captured.len(), 7);
        let expected_path = "/api/v1/agents/agent%2F..%2Fcloud%20%3F%23/workbuddy-cloud/connection";
        assert_eq!(captured[0].0, format!("PUT {expected_path} HTTP/1.1"));
        assert_eq!(captured[1].0, format!("GET {expected_path} HTTP/1.1"));
        assert_eq!(captured[2].0, format!("DELETE {expected_path} HTTP/1.1"));
        assert_eq!(captured[3].0, format!("PUT {expected_path} HTTP/1.1"));
        assert_eq!(captured[4].0, format!("PUT {expected_path} HTTP/1.1"));
        assert_eq!(captured[5].0, format!("PUT {expected_path} HTTP/1.1"));
        assert_eq!(captured[6].0, format!("PUT {expected_path} HTTP/1.1"));
        assert!(captured[0]
            .1
            .to_ascii_lowercase()
            .contains("content-type: application/json"));
        for (_, headers, _) in &captured {
            assert!(headers
                .to_ascii_lowercase()
                .contains("authorization: bearer gateway-token"));
        }
        assert_eq!(
            serde_json::from_slice::<Value>(&captured[0].2).unwrap(),
            json!({
                "task_id": TASK_ID,
                "access_token": ACCESS_TOKEN,
                "delegated_acp_host": DELEGATED_HOST
            })
        );
        assert!(captured[1].2.is_empty());
        assert!(captured[2].2.is_empty());
        let body_without_host = serde_json::from_slice::<Value>(&captured[3].2).unwrap();
        assert_eq!(body_without_host["task_id"], TASK_ID);
        assert_eq!(body_without_host["access_token"], ACCESS_TOKEN);
        assert!(body_without_host.get("delegated_acp_host").is_none());

        let endpoint = base_url.clone();
        for (url, credential) in [
            (endpoint.as_str(), None),
            ("http://localhost:1", Some("gateway-token")),
            ("https://example.test", Some("gateway-token")),
            ("https://example.test", None),
        ] {
            let error = tauri::async_runtime::block_on(cuemesh_request(
                url.into(),
                credential.map(str::to_owned),
                Request::WorkbuddyCloudConnection {
                    id: "fixture-agent".into(),
                },
            ))
            .err()
            .unwrap();
            assert_eq!(
                error,
                "WorkBuddy connection settings require an authenticated local CueMesh service"
            );
        }
        for id in ["", ".", "..", " agent", "agent ", "agent\nagent"] {
            let error = tauri::async_runtime::block_on(cuemesh_request(
                endpoint.clone(),
                Some("gateway-token".into()),
                Request::WorkbuddyCloudConnection { id: id.into() },
            ))
            .err()
            .unwrap();
            assert_eq!(error, "A valid CueMesh resource ID is required");
        }
    }

    #[test]
    fn workbuddy_cloud_status_accepts_only_the_typed_backend_contract() {
        for source in ["memory", "environment", "unconfigured", "disabled"] {
            let expected = json!({
                "source": source,
                "configured": true,
                "can_submit": true,
                "connection": "unverified",
                "login": "unknown"
            });
            let mut input = expected.clone();
            input["access_token"] = json!("must-not-be-forwarded");
            input["echo"] = json!({"task_id": "must-not-be-forwarded"});
            assert_eq!(
                sanitize_workbuddy_cloud_connection_response(input).unwrap(),
                expected
            );
        }

        for invalid in [
            json!({"source":"remote","configured":true,"can_submit":true,"connection":"unverified","login":"unknown"}),
            json!({"source":{"access_token":"secret"},"configured":true,"can_submit":true,"connection":"unverified","login":"unknown"}),
            json!({"source":"memory","configured":"true","can_submit":true,"connection":"unverified","login":"unknown"}),
            json!({"source":"memory","configured":true,"can_submit":1,"connection":"unverified","login":"unknown"}),
            json!({"source":"memory","configured":true,"can_submit":true,"connection":"verified","login":"unknown"}),
            json!({"source":"memory","configured":true,"can_submit":true,"connection":"unverified","login":"signed_in"}),
            json!({"source":"memory","configured":true,"can_submit":true,"connection":"unverified"}),
        ] {
            assert_eq!(
                sanitize_workbuddy_cloud_connection_response(invalid).unwrap_err(),
                "Invalid CueMesh JSON response"
            );
        }
    }

    #[test]
    fn subagent_assignment_keeps_dcc_source_optional_and_explicit() {
        let recipient = SubagentRecipient {
            agent_id: "reviewer".into(),
            label: "reviewer".into(),
            task: "Review the draft".into(),
            instructions: String::new(),
            skill_ids: Vec::new(),
        };
        let ordinary = subagent_assignment_body("ordinary", &recipient, None, None);
        assert!(ordinary.get("dcc_source_run_id").is_none());
        let read_only =
            subagent_assignment_body("read-only", &recipient, None, Some("source-run-1"));
        assert_eq!(read_only["dcc_source_run_id"], "source-run-1");
    }

    #[test]
    fn subagent_assignment_options_are_optional_and_only_send_selected_values() {
        let recipient = SubagentRecipient {
            agent_id: "reviewer".into(),
            label: "reviewer".into(),
            task: "Review the draft".into(),
            instructions: String::new(),
            skill_ids: Vec::new(),
        };
        let legacy = subagent_assignment_body("legacy", &recipient, None, None);
        assert!(legacy.get("options").is_none());

        let options = SubagentAssignmentOptions {
            model: Some(" claude-sonnet ".into()),
            effort: Some(" high ".into()),
        };
        let explicit = subagent_assignment_body("explicit", &recipient, Some(&options), None);
        assert_eq!(
            explicit["options"],
            json!({"model":"claude-sonnet","effort":"high"})
        );

        let empty = SubagentAssignmentOptions {
            model: Some(" ".into()),
            effort: None,
        };
        let empty = subagent_assignment_body("empty", &recipient, Some(&empty), None);
        assert!(empty.get("options").is_none());
    }

    #[test]
    fn explicit_subagent_assignment_uses_the_assign_contract() {
        use std::io::{BufRead, BufReader, Read, Write};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(std::time::Duration::from_secs(10)))
                .unwrap();
            let mut reader = BufReader::new(stream);
            let mut headers = String::new();
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if line == "\r\n" || line.is_empty() {
                    break;
                }
                headers.push_str(&line);
            }
            let length = headers
                .lines()
                .find_map(|line| {
                    line.to_ascii_lowercase()
                        .strip_prefix("content-length:")
                        .and_then(|value| value.trim().parse::<usize>().ok())
                })
                .unwrap();
            let mut body = vec![0; length];
            reader.read_exact(&mut body).unwrap();
            let response = r#"{"children":[{"proposal_id":"assignment_fixture","agent_id":"reviewer","session_id":"child-session","run_id":"child-run","label":"reviewer","status":"queued"}]}"#;
            write!(reader.get_mut(), "HTTP/1.1 202 Accepted\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", response.len(), response).unwrap();
            (
                headers,
                serde_json::from_slice::<serde_json::Value>(&body).unwrap(),
            )
        });
        let result = tauri::async_runtime::block_on(cuemesh_request(
            format!("http://{address}"),
            Some("gateway-token".into()),
            Request::AssignSubagent {
                session_id: "parent-session".into(),
                key: "desktop-handoff-fixture".into(),
                recipient: SubagentRecipient {
                    agent_id: "reviewer".into(),
                    label: "reviewer".into(),
                    task: "Review the draft".into(),
                    instructions: String::new(),
                    skill_ids: Vec::new(),
                },
                options: Some(SubagentAssignmentOptions {
                    model: Some("claude-sonnet".into()),
                    effort: Some("high".into()),
                }),
                dcc_source_run_id: Some("source-run-fixture".into()),
            },
        ))
        .unwrap();
        assert_eq!(result.data["children"][0]["session_id"], "child-session");
        let (headers, body) = server.join().unwrap();
        assert!(
            headers.starts_with("POST /api/v1/sessions/parent-session/subagents/assign HTTP/1.1")
        );
        assert!(headers
            .to_ascii_lowercase()
            .contains("authorization: bearer gateway-token"));
        assert!(!headers.to_ascii_lowercase().contains("idempotency-key:"));
        assert_eq!(
            body,
            serde_json::json!({
                "key":"desktop-handoff-fixture",
                "recipient":{
                    "agent_id":"reviewer","label":"reviewer","task":"Review the draft",
                    "instructions":"","skill_ids":[]
                },
                "options":{"model":"claude-sonnet","effort":"high"},
                "dcc_source_run_id":"source-run-fixture"
            })
        );
    }

    #[test]
    fn mcp_plugin_registration_and_agent_binding_use_contract_routes() {
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let responses = [
            (
                "200 OK",
                r#"{"source":"mcp-registry","plugins":[],"next_cursor":null}"#,
            ),
            (
                "200 OK",
                r#"{"plugins":{"example.org/tool":{"id":"example.org/tool","version":"1.0.0","endpoint":"https://example.test/mcp"}}}"#,
            ),
            (
                "200 OK",
                r#"{"id":"example.org/tool","version":"1.0.0","endpoint":"https://example.test/mcp"}"#,
            ),
            (
                "200 OK",
                r#"{"id":"connection-1","enabled":true,"agent_id":"agent/a","plugin_id":"example.org/tool"}"#,
            ),
            ("204 No Content", ""),
        ];
        let server = std::thread::spawn(move || {
            let mut captured = Vec::new();
            for (status, response_body) in responses {
                let (stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(std::time::Duration::from_secs(10)))
                    .unwrap();
                let mut reader = BufReader::new(stream);
                let request = read_loopback_request(&mut reader);
                write_loopback_response(&mut reader, status, response_body);
                captured.push(request);
            }
            captured
        });
        let base_url = format!("http://{address}");
        let call = |request: Request| {
            tauri::async_runtime::block_on(cuemesh_request(
                base_url.clone(),
                Some("gateway-token".into()),
                request,
            ))
        };

        assert_eq!(
            call(Request::PluginSearch {
                q: "mcp plugin".into(),
                cursor: Some("cursor/next".into()),
            })
            .unwrap()
            .data["source"],
            "mcp-registry"
        );
        assert_eq!(
            call(Request::InstalledPlugins).unwrap().data["plugins"]["example.org/tool"]["version"],
            "1.0.0"
        );
        assert_eq!(
            call(Request::RegisterPlugin {
                id: "example.org/tool".into(),
                version: "1.0.0".into(),
                endpoint: "https://example.test/mcp".into(),
            })
            .unwrap()
            .data["id"],
            "example.org/tool"
        );
        assert_eq!(
            call(Request::ConnectPlugin {
                agent_id: "agent/a".into(),
                plugin_id: "example.org/tool".into(),
            })
            .unwrap()
            .data["id"],
            "connection-1"
        );
        assert_eq!(
            call(Request::DisconnectPlugin {
                id: "connection/1".into(),
            })
            .unwrap()
            .data,
            Value::Null
        );

        let captured = server.join().unwrap();
        assert_eq!(captured.len(), 5);
        assert_eq!(
            captured[0].0,
            "GET /api/v1/plugins/search?q=mcp+plugin&cursor=cursor%2Fnext HTTP/1.1"
        );
        assert_eq!(captured[1].0, "GET /api/v1/plugins/installed HTTP/1.1");
        assert_eq!(captured[2].0, "POST /api/v1/plugins/installed HTTP/1.1");
        assert_eq!(captured[3].0, "POST /api/v1/connections HTTP/1.1");
        assert_eq!(
            captured[4].0,
            "DELETE /api/v1/connections/connection%2F1 HTTP/1.1"
        );
        assert_eq!(
            serde_json::from_slice::<Value>(&captured[2].2).unwrap(),
            json!({"id":"example.org/tool","version":"1.0.0","endpoint":"https://example.test/mcp"})
        );
        assert_eq!(
            serde_json::from_slice::<Value>(&captured[3].2).unwrap(),
            json!({"agent_id":"agent/a","plugin_id":"example.org/tool"})
        );
        for (_, headers, _) in &captured {
            assert!(headers
                .to_ascii_lowercase()
                .contains("authorization: bearer gateway-token"));
        }

        for (url, token) in [
            (base_url.as_str(), None),
            ("http://localhost:1", Some("gateway-token")),
            ("https://example.test", Some("gateway-token")),
        ] {
            assert_eq!(
                tauri::async_runtime::block_on(cuemesh_request(
                    url.into(),
                    token.map(str::to_owned),
                    Request::RegisterPlugin {
                        id: "example.org/tool".into(),
                        version: "1.0.0".into(),
                        endpoint: "https://example.test/mcp".into(),
                    }
                ))
                .err()
                .unwrap(),
                "MCP plugin registration requires an authenticated local CueMesh service"
            );
        }
        for invalid in [
            Request::PluginSearch {
                q: "no".into(),
                cursor: None,
            },
            Request::PluginSearch {
                q: "valid query".into(),
                cursor: Some("x".repeat(4097)),
            },
            Request::RegisterPlugin {
                id: "__proto__".into(),
                version: "1.0.0".into(),
                endpoint: "https://example.test/mcp".into(),
            },
            Request::RegisterPlugin {
                id: "example.org/tool".into(),
                version: "1.0.0".into(),
                endpoint: "http://example.test/mcp".into(),
            },
            Request::RegisterPlugin {
                id: "example.org/tool".into(),
                version: "1.0.0".into(),
                endpoint: "https://user@example.test/mcp".into(),
            },
        ] {
            assert!(tauri::async_runtime::block_on(cuemesh_request(
                base_url.clone(),
                Some("gateway-token".into()),
                invalid,
            ))
            .is_err());
        }
    }

    #[test]
    fn mcp_plugin_responses_discard_extras_and_reject_malformed_values() {
        let sanitized = sanitize_plugin_response(
            &Request::InstalledPlugins,
            json!({
                "plugins": {
                    "example.org/tool": {
                        "id": "example.org/tool",
                        "version": "1.0.0",
                        "endpoint": "https://example.test/mcp",
                        "access_token": "fixture-secret",
                        "nested": {"credential": "fixture-secret"}
                    }
                },
                "request_body": {"access_token": "fixture-secret"}
            }),
        )
        .unwrap();
        assert_eq!(
            sanitized,
            json!({
                "plugins": {"example.org/tool": {
                    "id":"example.org/tool","version":"1.0.0","endpoint":"https://example.test/mcp"
                }}
            })
        );

        for malformed in [
            json!({"source":"other","plugins":[],"next_cursor":null}),
            json!({"plugins":{"example.org/tool":{"id":"different","version":"1.0.0","endpoint":"https://example.test/mcp"}}}),
        ] {
            let request = if malformed.get("source").is_some() {
                Request::PluginSearch {
                    q: "example".into(),
                    cursor: None,
                }
            } else {
                Request::InstalledPlugins
            };
            assert_eq!(
                sanitize_plugin_response(&request, malformed).unwrap_err(),
                "Invalid CueMesh JSON response"
            );
        }
    }

    // Run only against the isolated Podman fixture created by the test recipe.
    #[test]
    #[ignore = "requires an isolated authenticated CueMesh container"]
    fn podman_desktop_request_contract() {
        let base = std::env::var("DCC_TEST_CUEMESH_URL").expect("isolated fixture URL");
        let token = std::env::var("DCC_TEST_CUEMESH_TOKEN").expect("isolated fixture token");
        let second_base = std::env::var("DCC_TEST_CUEMESH_SECOND_URL").expect("second fixture URL");
        let second_token =
            std::env::var("DCC_TEST_CUEMESH_SECOND_TOKEN").expect("second fixture token");
        let call = |request, credential: Option<&str>| {
            tauri::async_runtime::block_on(cuemesh_request(
                base.clone(),
                credential.map(str::to_owned),
                request,
            ))
        };
        let call_second = |request, credential: Option<&str>| {
            tauri::async_runtime::block_on(cuemesh_request(
                second_base.clone(),
                credential.map(str::to_owned),
                request,
            ))
        };
        assert_ne!(base, second_base);
        assert!(call(Request::Agents, Some(&second_token))
            .err()
            .unwrap()
            .contains("401"));
        assert!(call_second(Request::Agents, Some(&token))
            .err()
            .unwrap()
            .contains("401"));
        assert!(call(Request::Agents, None).err().unwrap().contains("401"));
        assert!(call(Request::Agents, Some("invalid-fixture-token"))
            .err()
            .unwrap()
            .contains("401"));
        let agents = call(Request::Agents, Some(&token)).unwrap().data;
        let agent = agents["agents"].as_array().unwrap().first().unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned();
        let runtimes = call(Request::Runtimes, Some(&token)).unwrap().data;
        assert!(runtimes["runtimes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|runtime| runtime["agent_id"] == agent));
        let session = call(Request::CreateSession { agent_id: agent }, Some(&token))
            .unwrap()
            .data;
        let id = session["id"].as_str().unwrap().to_owned();
        assert!(call_second(
            Request::Events {
                session_id: id.clone(),
                after: -1,
            },
            Some(&second_token),
        )
        .err()
        .unwrap()
        .contains("404"));
        let second_session = call_second(
            Request::CreateSession {
                agent_id: "desktop-remote-fixture".into(),
            },
            Some(&second_token),
        )
        .unwrap()
        .data;
        let second_id = second_session["id"].as_str().unwrap();
        assert!(call(
            Request::Events {
                session_id: second_id.to_owned(),
                after: -1,
            },
            Some(&token),
        )
        .err()
        .unwrap()
        .contains("404"));
        let initial = call(
            Request::Events {
                session_id: id.clone(),
                after: -1,
            },
            Some(&token),
        )
        .unwrap()
        .data;
        assert!(initial["events"]
            .as_array()
            .unwrap()
            .iter()
            .any(|event| event["event_type"] == "session.created"));
        let cursor = initial["next_after"].as_i64().expect("event cursor");
        let replay = call(
            Request::Events {
                session_id: id.clone(),
                after: cursor,
            },
            Some(&token),
        )
        .unwrap()
        .data;
        assert!(replay["events"].as_array().unwrap().is_empty());
        assert_eq!(replay["next_after"].as_i64(), Some(cursor));
        assert_eq!(session["agent_id"], "desktop-remote-fixture");
        let run = call(
            Request::CreateRun {
                session_id: id.clone(),
                content: "Stream the isolated fixture response".into(),
                key: "podman-stream-fixture".into(),
                options: None,
                context: None,
            },
            Some(&token),
        )
        .unwrap()
        .data;
        let run_id = run["id"].as_str().expect("fixture run ID").to_owned();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
        let mut saw_delta_while_running = false;
        loop {
            let current = call(Request::Run { id: run_id.clone() }, Some(&token))
                .unwrap()
                .data;
            let page = call(
                Request::Events {
                    session_id: id.clone(),
                    after: cursor,
                },
                Some(&token),
            )
            .unwrap()
            .data;
            let has_delta = page["events"].as_array().unwrap().iter().any(|event| {
                event["event_type"] == "prompt.delta" && event["data"]["run_id"] == run_id
            });
            if current["status"] == "running" && has_delta {
                saw_delta_while_running = true;
            }
            if current["status"] == "completed" {
                assert_eq!(current["output"], "REMOTE_STREAM_OK");
                break;
            }
            assert!(current["status"] != "failed" && current["status"] != "cancelled");
            assert!(
                std::time::Instant::now() < deadline,
                "remote fixture did not complete"
            );
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        assert!(
            saw_delta_while_running,
            "remote output must arrive before completion"
        );
        let local_status_error = call(Request::WorkbuddyLocalStatus, Some(&token))
            .err()
            .expect("remote mode must not expose WorkBuddy local credentials");
        match local_status_error.as_str() {
            "CueMesh connection settings returned HTTP 403 Forbidden" => {
                println!("WorkBuddy local connector exists but rejects remote access");
            }
            "CueMesh connection settings returned HTTP 404 Not Found" => {
                println!("WorkBuddy local connector is not provided by this backend");
            }
            _ => panic!("unexpected WorkBuddy local connector outcome"),
        }
    }
}

#[cfg(test)]
mod session_fork_tests {
    use super::{cuemesh_request, sanitize_session_fork_response, Request, SessionForkRequest};
    use serde_json::{json, Value};
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::thread;

    fn fork_request(
        session_id: &str,
        agent_id: &str,
        key: &str,
        through_seq: Option<i64>,
    ) -> Request {
        Request::ForkSession(SessionForkRequest {
            session_id: session_id.into(),
            agent_id: agent_id.into(),
            key: key.into(),
            through_seq,
        })
    }

    fn read_request(reader: &mut BufReader<TcpStream>) -> (String, String, Vec<u8>) {
        let mut request_line = String::new();
        reader.read_line(&mut request_line).unwrap();
        let mut headers = String::new();
        loop {
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            if line == "\r\n" || line.is_empty() {
                break;
            }
            headers.push_str(&line);
        }
        let length = headers
            .lines()
            .find_map(|line| {
                line.to_ascii_lowercase()
                    .strip_prefix("content-length:")
                    .and_then(|value| value.trim().parse::<usize>().ok())
            })
            .unwrap_or(0);
        let mut body = vec![0; length];
        reader.read_exact(&mut body).unwrap();
        (request_line.trim_end().to_string(), headers, body)
    }

    fn write_response(reader: &mut BufReader<TcpStream>, status: &str, body: &str) {
        write!(
            reader.get_mut(),
            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(),
            body
        )
        .unwrap();
    }

    #[test]
    fn routes_a_fork_and_returns_only_the_safe_typed_session_projection() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream);
            let captured = read_request(&mut reader);
            let response = json!({
                "session": {
                    "id": "ses_target",
                    "agent_id": "target-agent",
                    "updated_at": "2026-12-01T00:00:00Z",
                    "title": null,
                    "status": "open",
                    "dcc_read_scope": {"instance_id": "must-not-move"},
                    "attachments": ["must-not-move"]
                },
                "source_session_id": "source session/.. ?#",
                "copied_messages": 2,
                "created": true,
                "grants": ["must-not-move"],
                "attachments": ["must-not-move"]
            });
            write_response(&mut reader, "201 Created", &response.to_string());
            captured
        });

        let result = tauri::async_runtime::block_on(cuemesh_request(
            format!("http://{address}"),
            None,
            fork_request(
                "source session/.. ?#",
                "target-agent",
                "desktop-fork:replay-01",
                Some(42),
            ),
        ))
        .unwrap();
        assert_eq!(
            result.data,
            json!({
                "session": {
                    "id": "ses_target",
                    "agent_id": "target-agent",
                    "updated_at": "2026-12-01T00:00:00Z",
                    "title": null
                },
                "source_session_id": "source session/.. ?#",
                "copied_messages": 2,
                "created": true
            })
        );
        assert!(result.data.get("grants").is_none());
        assert!(result.data.get("attachments").is_none());

        let (request_line, headers, body) = server.join().unwrap();
        assert_eq!(
            request_line,
            "POST /api/v1/sessions/source%20session%2F..%20%3F%23/fork HTTP/1.1"
        );
        assert!(!headers.to_ascii_lowercase().contains("idempotency-key:"));
        assert_eq!(
            serde_json::from_slice::<Value>(&body).unwrap(),
            json!({"agent_id":"target-agent","key":"desktop-fork:replay-01","through_seq":42})
        );
    }

    #[test]
    fn replays_one_unchanged_key_and_preserves_created_and_conflict_results() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            let mut captured = Vec::new();
            for (status, created) in [(201, true), (200, false)] {
                let (stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(stream);
                captured.push(read_request(&mut reader));
                let response = json!({
                    "session": {
                        "id": "ses_target",
                        "agent_id": "target-agent",
                        "updated_at": "2026-12-01T00:00:00Z"
                    },
                    "source_session_id": "source-session",
                    "copied_messages": 1,
                    "created": created
                });
                let reason = if created { "Created" } else { "OK" };
                write_response(
                    &mut reader,
                    &format!("{status} {reason}"),
                    &response.to_string(),
                );
            }
            captured
        });

        let base_url = format!("http://{address}");
        let first = tauri::async_runtime::block_on(cuemesh_request(
            base_url.clone(),
            None,
            fork_request(
                "source-session",
                "target-agent",
                "Desktop Fork Replay/01",
                None,
            ),
        ))
        .unwrap();
        let replay = tauri::async_runtime::block_on(cuemesh_request(
            base_url,
            None,
            fork_request(
                "source-session",
                "target-agent",
                "Desktop Fork Replay/01",
                None,
            ),
        ))
        .unwrap();
        assert_eq!(first.data["created"], true);
        assert_eq!(replay.data["created"], false);

        let captured = server.join().unwrap();
        let first_body = serde_json::from_slice::<Value>(&captured[0].2).unwrap();
        let replay_body = serde_json::from_slice::<Value>(&captured[1].2).unwrap();
        assert_eq!(first_body, replay_body);
        assert_eq!(first_body["key"], "Desktop Fork Replay/01");
        assert!(first_body.get("through_seq").is_none());
        for (_, headers, _) in captured {
            assert!(!headers.to_ascii_lowercase().contains("idempotency-key:"));
        }
    }

    #[test]
    fn preserves_conflict_details_without_leaking_transport_credentials() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream);
            let captured = read_request(&mut reader);
            write_response(
                &mut reader,
                "409 Conflict",
                r#"{"error":"fork key already used for a different snapshot"}"#,
            );
            captured
        });

        let result = tauri::async_runtime::block_on(cuemesh_request(
            format!("http://{address}"),
            Some("transport-secret".into()),
            fork_request("source-session", "target-agent", "replay-key", Some(7)),
        ));
        let error = match result {
            Ok(_) => panic!("a conflicting fork response must not be accepted"),
            Err(error) => error,
        };
        assert!(error.contains("409 Conflict"));
        assert!(error.contains("fork key already used for a different snapshot"));
        assert!(!error.contains("transport-secret"));

        let (_, headers, body) = server.join().unwrap();
        assert!(headers
            .to_ascii_lowercase()
            .contains("authorization: bearer transport-secret"));
        assert_eq!(
            serde_json::from_slice::<Value>(&body).unwrap(),
            json!({"agent_id":"target-agent","key":"replay-key","through_seq":7})
        );
    }

    #[test]
    fn rejects_invalid_ids_keys_cutoffs_and_unsafe_request_fields() {
        let base_url = "http://127.0.0.1:9".to_string();
        let call = |request| {
            tauri::async_runtime::block_on(cuemesh_request(base_url.clone(), None, request))
        };
        let oversized = "x".repeat(201);
        for invalid in ["", " ", ".", "..", " padded ", "line\nbreak"] {
            assert!(call(fork_request(invalid, "target-agent", "valid-key", None)).is_err());
            assert!(call(fork_request("source-session", invalid, "valid-key", None)).is_err());
            assert!(call(fork_request(
                "source-session",
                "target-agent",
                invalid,
                None
            ))
            .is_err());
        }
        assert!(call(fork_request(&oversized, "target-agent", "valid-key", None)).is_err());
        assert!(call(fork_request(
            "source-session",
            "target-agent",
            "valid-key",
            Some(-1)
        ))
        .is_err());

        for unsafe_field in [
            json!({"dcc_source_run_id":"run-1"}),
            json!({"attachments":["secret"]}),
            json!({"token":"secret"}),
        ] {
            let mut request = json!({
                "kind": "fork_session",
                "session_id": "source-session",
                "agent_id": "target-agent",
                "key": "valid-key"
            });
            request
                .as_object_mut()
                .unwrap()
                .extend(unsafe_field.as_object().unwrap().clone());
            assert!(serde_json::from_value::<Request>(request).is_err());
        }
    }

    #[test]
    fn rejects_responses_that_reuse_the_source_or_transfer_unsafe_scope() {
        let response = |session_id: &str, agent_id: &str, copied_messages: u64| {
            json!({
                "session": {
                    "id": session_id,
                    "agent_id": agent_id,
                    "updated_at": "2026-12-01T00:00:00Z"
                },
                "source_session_id": "source-session",
                "copied_messages": copied_messages,
                "created": true
            })
        };
        assert!(sanitize_session_fork_response(
            "source-session",
            "target-agent",
            response("source-session", "target-agent", 1)
        )
        .is_err());
        let mut different_source = response("ses_target", "target-agent", 1);
        different_source["source_session_id"] = json!("different-source");
        assert!(
            sanitize_session_fork_response("source-session", "target-agent", different_source)
                .is_err()
        );
        assert!(sanitize_session_fork_response(
            "source-session",
            "target-agent",
            response("ses_target", "different-agent", 1)
        )
        .is_err());
        assert!(sanitize_session_fork_response(
            "source-session",
            "target-agent",
            response("ses_target", "target-agent", 1001)
        )
        .is_err());
    }
}

#[cfg(test)]
mod run_option_tests {
    use super::{cuemesh_request, validate_run_options, Request};
    use serde_json::{json, Value};
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::thread;

    fn create_run(options: Option<Value>) -> Request {
        Request::CreateRun {
            session_id: "session-1".into(),
            content: "Build the scene".into(),
            key: "run-key".into(),
            options,
            context: None,
        }
    }

    #[test]
    fn policy_reads_require_exact_non_draft_ids_and_a_secure_remote_connection() {
        let Request::SessionPolicy(mut scope) = serde_json::from_value(json!({
            "kind": "session_policy", "session_id": "s1", "agent_id": "qa"
        }))
        .unwrap() else {
            panic!("wrong request")
        };
        let local = reqwest::Url::parse("http://127.0.0.1:1").unwrap();
        let remote = reqwest::Url::parse("https://cue.invalid/mesh").unwrap();
        assert!(scope.validate(&local, false).is_ok());
        assert!(scope.validate(&remote, false).is_err());
        assert!(scope.validate(&remote, true).is_ok());
        assert!(scope
            .validate(&reqwest::Url::parse("http://cue.invalid").unwrap(), true)
            .is_err());
        for invalid in ["", "draft:x", "../other", "a%2fb", "s?x", "s#x"] {
            scope.session_id = invalid.into();
            assert!(scope.validate(&local, false).is_err());
        }
        assert!(serde_json::from_value::<Request>(json!({
            "kind": "session_policy", "session_id": "s1", "agent_id": "qa", "account_id": "other"
        }))
        .is_err());
        for value in ["auto", "danger-full-access", "bypassPermissions", "unknown"] {
            assert!(validate_run_options(Some(&json!({"permission_mode":value}))).is_err());
        }
        for value in ["approval", "workspace-write"] {
            assert!(validate_run_options(Some(&json!({"permission_mode":value}))).is_ok());
        }
    }

    fn read_request(reader: &mut BufReader<TcpStream>) -> (String, String, Vec<u8>) {
        let mut request_line = String::new();
        reader.read_line(&mut request_line).unwrap();
        let mut headers = String::new();
        loop {
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            if line == "\r\n" || line.is_empty() {
                break;
            }
            headers.push_str(&line);
        }
        let length = headers
            .lines()
            .find_map(|line| {
                line.to_ascii_lowercase()
                    .strip_prefix("content-length:")
                    .and_then(|value| value.trim().parse::<usize>().ok())
            })
            .unwrap_or(0);
        let mut body = vec![0; length];
        reader.read_exact(&mut body).unwrap();
        (request_line.trim_end().to_string(), headers, body)
    }

    fn write_success(reader: &mut BufReader<TcpStream>) {
        let body = json!({
            "id": "run-1",
            "session_id": "session-1",
            "kind": "prompt",
            "status": "queued"
        })
        .to_string();
        write!(
            reader.get_mut(),
            "HTTP/1.1 202 Accepted\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(),
            body
        )
        .unwrap();
    }

    #[test]
    fn transports_omitted_empty_and_explicit_run_skill_guidance() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            let mut captured = Vec::new();
            for _ in 0..3 {
                let (stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(stream);
                captured.push(read_request(&mut reader));
                write_success(&mut reader);
            }
            captured
        });

        let base_url = format!("http://{address}");
        for options in [
            None,
            Some(json!({"skill_ids":[]})),
            Some(json!({"tier":"fast","skill_ids":["review","modeling"]})),
        ] {
            let reply = tauri::async_runtime::block_on(cuemesh_request(
                base_url.clone(),
                None,
                create_run(options),
            ))
            .unwrap();
            assert_eq!(reply.data["id"], "run-1");
        }

        let captured = server.join().unwrap();
        for (request_line, headers, _) in &captured {
            assert_eq!(
                request_line,
                "POST /api/v1/sessions/session-1/runs HTTP/1.1"
            );
            assert!(headers
                .to_ascii_lowercase()
                .contains("idempotency-key: run-key"));
        }
        let bodies = captured
            .into_iter()
            .map(|(_, _, body)| serde_json::from_slice::<Value>(&body).unwrap())
            .collect::<Vec<_>>();
        assert_eq!(bodies[0]["options"], json!({}));
        assert_eq!(bodies[1]["options"], json!({"skill_ids":[]}));
        assert_eq!(
            bodies[2]["options"],
            json!({"tier":"fast","skill_ids":["review","modeling"]})
        );
        assert!(bodies.iter().all(|body| body.get("skill_ids").is_none()));
    }

    #[test]
    fn rejects_invalid_run_skill_ids_before_transport() {
        let accepted = (1..=16)
            .map(|index| format!("skill-{index}"))
            .collect::<Vec<_>>();
        assert!(validate_run_options(Some(&json!({"skill_ids":accepted}))).is_ok());

        let overflow = (1..=17)
            .map(|index| format!("skill-{index}"))
            .collect::<Vec<_>>();
        for invalid in [
            json!({"skill_ids":overflow}),
            json!({"skill_ids":["review","review"]}),
            json!({"skill_ids":[""]}),
            json!({"skill_ids":[" review"]}),
            json!({"skill_ids":["line\nbreak"]}),
            json!({"skill_ids":[42]}),
            json!({"skill_ids":"review"}),
            json!([]),
        ] {
            assert!(validate_run_options(Some(&invalid)).is_err());
        }
    }
}

pub(crate) struct ServiceProbe {
    pub(crate) endpoint: DiscoveredEndpoint,
    pub(crate) runtime: Option<Value>,
    // Kept out of DiscoveredEndpoint and the discovery file.
    pub(crate) sse_token: Option<String>,
}

/// The record is a hint. Confirm both the listener protocol and the service
/// lifetime before adopting a dynamic port. A wildcard bind is probed over
/// loopback, so Desktop never caches a non-loopback address. A locked listener
/// stays locked unless the discovery record proves it is our own service: an
/// unauthenticated foreign listener on the port must never be adopted.
pub(crate) async fn probe_service(
    bind: SocketAddr,
    entry: Option<&EndpointRecord>,
) -> Option<ServiceProbe> {
    if !is_adoptable_bind(bind) || entry.is_some_and(|e| e.bind != bind) {
        return None;
    }
    // Adoption is local-only. Never address a wildcard bind directly.
    let probe_addr = loopback_probe_addr(bind);
    let client = Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .timeout(Duration::from_secs(2))
        .build()
        .ok()?;
    let base_url = format!("http://{probe_addr}");
    let credential = crate::cuemesh_host::hosted_bearer_for_loopback_url(&base_url)
        .or_else(|| preview_token(&base_url, entry));
    let request = |path: &str| {
        let request = client.get(format!("{base_url}/api/v1/{path}"));
        match credential.as_deref() {
            Some(token) => request.bearer_auth(token),
            None => request,
        }
    };

    // When we have a discovery record, verify the listener identity BEFORE
    // treating a 401 as "token required". `daemon/status` is anonymous on a
    // token-protected CueMesh (only browser cookies / account tokens are
    // challenged), so a 401 here means a foreign listener owns the port —
    // not a CueMesh service we are allowed to take over.
    if let Some(entry) = entry {
        let status_resp = request("daemon/status").send().await.ok()?;
        if status_resp.status() == reqwest::StatusCode::UNAUTHORIZED {
            return None;
        }
        let status = status_resp
            .error_for_status()
            .ok()?
            .json::<Value>()
            .await
            .ok()?;
        if status["product"] != "CueMesh"
            || status["pid"].as_u64() != Some(u64::from(entry.pid))
            || entry
                .instance_id
                .as_ref()
                .is_some_and(|id| id.is_empty() || status["instance_id"].as_str() != Some(id))
        {
            return None;
        }
    }

    let response = request("runtime").send().await.ok()?;
    if response.status() == reqwest::StatusCode::UNAUTHORIZED
        && entry.is_none_or(|e| e.token_required)
    {
        return Some(ServiceProbe {
            endpoint: DiscoveredEndpoint {
                base_url,
                token_required: true,
                managed_preview: false,
            },
            runtime: None,
            sse_token: None,
        });
    }
    let runtime = response
        .error_for_status()
        .ok()?
        .json::<Value>()
        .await
        .ok()?;
    if runtime["product"] != "CueMesh" || runtime["api_version"] != "v1" {
        return None;
    }
    if entry.is_some() {
        // Identity was already confirmed via `daemon/status`; if that endpoint
        // published an instance_id, make sure the runtime agrees with it.
        if let Some(id) = entry.and_then(|e| e.instance_id.as_deref()) {
            if runtime
                .get("instance_id")
                .is_some_and(|actual| actual.as_str() != Some(id))
            {
                return None;
            }
        }
    }
    Some(ServiceProbe {
        endpoint: DiscoveredEndpoint {
            base_url,
            token_required: false,
            managed_preview: credential.is_some(),
        },
        runtime: Some(runtime),
        sse_token: credential,
    })
}

#[tauri::command]
pub async fn cuemesh_discover() -> Option<DiscoveredEndpoint> {
    if let Some((origin, _, _)) = crate::cuemesh_host::hosted_loopback_endpoint() {
        let bind = origin.strip_prefix("http://")?.parse().ok()?;
        return probe_service(bind, None).await.map(|probe| probe.endpoint);
    }
    if let Some(entry) = read_endpoint() {
        return probe_service(entry.bind, Some(&entry))
            .await
            .map(|probe| probe.endpoint);
    }
    if std::env::var_os("CUEMESH_HOME").is_some_and(|v| !v.is_empty()) {
        return None;
    }
    probe_service("127.0.0.1:7474".parse().ok()?, None)
        .await
        .map(|probe| probe.endpoint)
}

#[tauri::command]
pub async fn cuemesh_request(
    base_url: String,
    token: Option<String>,
    request: Request,
) -> Result<Reply, String> {
    let explicit_token = token
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let preview_credential = if explicit_token.is_none() {
        crate::cuemesh_host::hosted_bearer_for_loopback_url(&base_url).or_else(|| {
            std::env::var_os("DCC_MCP_DESKTOP_CUEMESH_TOKEN")
                .and_then(|_| preview_token(&base_url, read_endpoint().as_ref()))
        })
    } else {
        None
    };
    let token = explicit_token.or(preview_credential.as_deref());
    let mut url = service_url(&base_url, token.is_some())?;
    let workbuddy_http_auth = matches!(
        &request,
        Request::WorkbuddyHttpAuth(_)
            | Request::StartWorkbuddyHttpAuth(_)
            | Request::CancelWorkbuddyHttpAuth(_)
    );
    let workbuddy_http_runtime = matches!(
        &request,
        Request::WorkbuddyHttpRuntime(_)
            | Request::StartWorkbuddyHttpRuntime(_)
            | Request::StopWorkbuddyHttpRuntime(_)
    );
    let workbuddy_local_credentials = matches!(
        &request,
        Request::EnterpriseConnection { .. }
            | Request::UpdateEnterpriseConnection { .. }
            | Request::ClearEnterpriseConnection { .. }
            | Request::WorkbuddyCloudConnection { .. }
            | Request::UpdateWorkbuddyCloudConnection { .. }
            | Request::ClearWorkbuddyCloudConnection { .. }
            | Request::WorkbuddyHttpAuth(_)
            | Request::StartWorkbuddyHttpAuth(_)
            | Request::CancelWorkbuddyHttpAuth(_)
            | Request::WorkbuddyHttpRuntime(_)
            | Request::StartWorkbuddyHttpRuntime(_)
            | Request::StopWorkbuddyHttpRuntime(_)
            | Request::WorkbuddyLocalStatus
            | Request::WorkbuddyLocalConfigure { .. }
            | Request::WorkbuddyLocalClear
            | Request::WorkbuddyLocalAuthorize
            | Request::WorkbuddyLocalCancelAuthorization
            | Request::WorkbuddyLocalExchange { .. }
            | Request::WorkbuddyLocalOnline
            | Request::WorkbuddyLocalHistory { .. }
            | Request::WorkbuddyLocalSend { .. }
    );
    let plugin_registration = matches!(&request, Request::RegisterPlugin { .. });
    let local_credentials = workbuddy_local_credentials || plugin_registration;
    if workbuddy_local_credentials && (token.is_none() || !literal_loopback_url(&url)) {
        return Err(if workbuddy_http_auth {
            "WorkBuddy HTTP authentication requires an authenticated local CueMesh service"
        } else if workbuddy_http_runtime {
            "WorkBuddy HTTP runtime management requires an authenticated local CueMesh service"
        } else {
            "WorkBuddy connection settings require an authenticated local CueMesh service"
        }
        .into());
    }
    if plugin_registration && (token.is_none() || !literal_loopback_url(&url)) {
        return Err(
            "MCP plugin registration requires an authenticated local CueMesh service".into(),
        );
    }
    let workbuddy_cloud_resource_id = match &request {
        Request::WorkbuddyCloudConnection { id }
        | Request::UpdateWorkbuddyCloudConnection { id, .. }
        | Request::ClearWorkbuddyCloudConnection { id } => Some(id),
        _ => None,
    };
    if workbuddy_cloud_resource_id.is_some_and(|id| !valid_resource_id(id)) {
        return Err("A valid CueMesh resource ID is required".into());
    }
    match &request {
        Request::WorkbuddyHttpAuth(auth) => {
            if !valid_workbuddy_http_agent_id(&auth.id) {
                return Err("A valid CueMesh Agent ID is required".into());
            }
        }
        Request::StartWorkbuddyHttpAuth(auth) => {
            if !valid_workbuddy_http_agent_id(&auth.id) {
                return Err("A valid CueMesh Agent ID is required".into());
            }
            if !valid_workbuddy_http_auth_attempt_id(&auth.attempt_id) {
                return Err("A valid WorkBuddy authentication attempt ID is required".into());
            }
        }
        Request::CancelWorkbuddyHttpAuth(auth) => {
            if !valid_workbuddy_http_agent_id(&auth.id) {
                return Err("A valid CueMesh Agent ID is required".into());
            }
            if !valid_workbuddy_http_auth_attempt_id(&auth.attempt_id) {
                return Err("A valid WorkBuddy authentication attempt ID is required".into());
            }
        }
        Request::WorkbuddyHttpRuntime(runtime)
        | Request::StartWorkbuddyHttpRuntime(runtime)
        | Request::StopWorkbuddyHttpRuntime(runtime)
            if !valid_workbuddy_http_agent_id(&runtime.id) =>
        {
            return Err("A valid CueMesh Agent ID is required".into());
        }
        _ => {}
    }
    let plugin_search_query = match &request {
        Request::PluginSearch { q, .. } if valid_plugin_search_query(q) => {
            Some(q.trim().to_string())
        }
        Request::PluginSearch { .. } => {
            return Err("MCP plugin search requires 3 to 100 characters".into())
        }
        _ => None,
    };
    if matches!(
        &request,
        Request::PluginSearch {
            cursor: Some(cursor),
            ..
        } if cursor.len() > 4096
    ) {
        return Err("MCP plugin search cursor is too long".into());
    }
    let plugin_registration_endpoint = match &request {
        Request::RegisterPlugin {
            id,
            version,
            endpoint,
        } => {
            if !valid_plugin_identifier(id) || !valid_plugin_identifier(version) {
                return Err("Invalid MCP plugin ID or version".into());
            }
            Some(plugin_endpoint(endpoint)?)
        }
        _ => None,
    };
    match &request {
        Request::ConnectPlugin {
            agent_id,
            plugin_id,
        } if !valid_resource_id(agent_id) || !valid_plugin_identifier(plugin_id) => {
            return Err("A valid CueMesh resource ID is required".into());
        }
        Request::DisconnectPlugin { id } if !valid_resource_id(id) => {
            return Err("A valid CueMesh resource ID is required".into());
        }
        _ => {}
    }
    if let Request::ForkSession(fork) = &request {
        if !valid_fork_identifier(&fork.session_id) || !valid_fork_identifier(&fork.agent_id) {
            return Err("A valid source session ID and target Agent ID are required".into());
        }
        if !valid_fork_identifier(&fork.key) || fork.through_seq.is_some_and(|seq| seq < 0) {
            return Err("A valid fork key and non-negative message sequence are required".into());
        }
    }
    let (method, path, body) = match &request {
        Request::Agents => (Method::GET, vec!["agents"], None),
        Request::EnterpriseConnection { id } => (
            Method::GET,
            vec!["agents", id, "workbuddy-enterprise", "connection"],
            None,
        ),
        Request::UpdateEnterpriseConnection {
            id,
            agent_url,
            session_id,
            token,
        } => (
            Method::PUT,
            vec!["agents", id, "workbuddy-enterprise", "connection"],
            Some(json!({"agent_url":agent_url,"session_id":session_id,"token":token})),
        ),
        Request::ClearEnterpriseConnection { id } => (
            Method::DELETE,
            vec!["agents", id, "workbuddy-enterprise", "connection"],
            None,
        ),
        Request::WorkbuddyCloudConnection { id } => (
            Method::GET,
            vec!["agents", id, "workbuddy-cloud", "connection"],
            None,
        ),
        Request::UpdateWorkbuddyCloudConnection {
            id,
            task_id,
            access_token,
            delegated_acp_host,
        } => (
            Method::PUT,
            vec!["agents", id, "workbuddy-cloud", "connection"],
            Some(workbuddy_cloud_connection_body(
                task_id,
                access_token,
                delegated_acp_host.as_deref(),
            )),
        ),
        Request::ClearWorkbuddyCloudConnection { id } => (
            Method::DELETE,
            vec!["agents", id, "workbuddy-cloud", "connection"],
            None,
        ),
        Request::WorkbuddyHttpAuth(auth) => (
            Method::GET,
            vec!["agents", &auth.id, "workbuddy-http", "auth"],
            None,
        ),
        Request::StartWorkbuddyHttpAuth(auth) => (
            Method::POST,
            vec!["agents", &auth.id, "workbuddy-http", "auth"],
            Some(json!({
                "method_id":auth.method_id,
                "attempt_id":auth.attempt_id
            })),
        ),
        Request::CancelWorkbuddyHttpAuth(auth) => (
            Method::DELETE,
            vec![
                "agents",
                &auth.id,
                "workbuddy-http",
                "auth",
                &auth.attempt_id,
            ],
            None,
        ),
        Request::WorkbuddyHttpRuntime(runtime) => (
            Method::GET,
            vec!["agents", &runtime.id, "workbuddy-http", "runtime"],
            None,
        ),
        Request::StartWorkbuddyHttpRuntime(runtime) => (
            Method::POST,
            vec!["agents", &runtime.id, "workbuddy-http", "runtime"],
            None,
        ),
        Request::StopWorkbuddyHttpRuntime(runtime) => (
            Method::DELETE,
            vec!["agents", &runtime.id, "workbuddy-http", "runtime"],
            None,
        ),
        Request::WorkbuddyLocalStatus => (Method::GET, vec!["connectors", "workbuddy-local"], None),
        Request::WorkbuddyLocalConfigure {
            client_id,
            client_secret,
            redirect_uri,
        } => (
            Method::PUT,
            vec!["connectors", "workbuddy-local"],
            Some(
                json!({"client_id":client_id,"client_secret":client_secret,"redirect_uri":redirect_uri}),
            ),
        ),
        Request::WorkbuddyLocalClear => {
            (Method::DELETE, vec!["connectors", "workbuddy-local"], None)
        }
        Request::WorkbuddyLocalAuthorize => (
            Method::POST,
            vec!["connectors", "workbuddy-local", "authorization"],
            None,
        ),
        Request::WorkbuddyLocalCancelAuthorization => (
            Method::DELETE,
            vec!["connectors", "workbuddy-local", "authorization"],
            None,
        ),
        Request::WorkbuddyLocalExchange { state, code } => (
            Method::POST,
            vec!["connectors", "workbuddy-local", "exchange"],
            Some(json!({"state":state,"code":code})),
        ),
        Request::WorkbuddyLocalOnline => (
            Method::GET,
            vec!["connectors", "workbuddy-local", "online"],
            None,
        ),
        Request::WorkbuddyLocalHistory { .. } => (
            Method::GET,
            vec!["connectors", "workbuddy-local", "history"],
            None,
        ),
        Request::WorkbuddyLocalSend {
            session_id,
            content,
        } => (
            Method::POST,
            vec!["sessions", session_id, "workbuddy-local", "messages"],
            Some(json!({"content":content})),
        ),
        Request::Subagents { session_id } => {
            (Method::GET, vec!["sessions", session_id, "subagents"], None)
        }
        Request::StartSubagents {
            session_id,
            proposal_id,
        } => (
            Method::POST,
            vec!["sessions", session_id, "subagents"],
            Some(json!({"proposal_id":proposal_id})),
        ),
        Request::AssignSubagent {
            session_id,
            key,
            recipient,
            options,
            dcc_source_run_id,
        } => (
            Method::POST,
            vec!["sessions", session_id, "subagents", "assign"],
            Some(subagent_assignment_body(
                key,
                recipient,
                options.as_ref(),
                dcc_source_run_id.as_deref(),
            )),
        ),
        Request::CreateAgent {
            template_id,
            profile,
        } => (
            Method::POST,
            vec!["agents"],
            Some(json!({ "template_id": template_id, "name": profile.name,
                "avatar": profile.avatar, "description": profile.description,
                "instructions": profile.instructions })),
        ),
        Request::Runtimes => (Method::GET, vec!["runtimes"], None),
        Request::Runs => (Method::GET, vec!["runs"], None),
        Request::Workspace(read @ workspace::Read::NodeFile(file)) => (
            Method::POST,
            read.path(&url)?,
            Some(file.payload(token.is_some())?),
        ),
        Request::Workspace(read) => (Method::GET, read.path(&url)?, None),
        Request::Sessions => (Method::GET, vec!["sessions"], None),
        Request::TeamWorkflows => (Method::GET, vec!["team-workflows"], None),
        Request::Bots => (Method::GET, vec!["bots"], None),
        Request::SaveBot {
            id,
            revision,
            config,
        } => (
            Method::PUT,
            vec!["bots", id],
            Some(json!({ "revision": revision, "config": config })),
        ),
        Request::BotSchedules { id } => (Method::GET, vec!["bots", id, "schedules"], None),
        Request::SaveBotSchedule {
            id,
            schedule_id,
            revision,
            config,
        } => (
            Method::PUT,
            vec!["bots", id, "schedules", schedule_id],
            Some(json!({ "revision": revision, "config": config })),
        ),
        Request::StartBot { id, .. } => (Method::POST, vec!["bots", id, "runs"], None),
        Request::TeamRuns => (Method::GET, vec!["team-runs"], None),
        Request::TeamRun { id } => (Method::GET, vec!["team-runs", id], None),
        Request::StartTeamRun {
            id,
            instance_id,
            input,
            ..
        } => (
            Method::POST,
            vec!["team-workflows", id, "runs"],
            Some(json!({"instance_id": instance_id, "input": input})),
        ),
        Request::CancelTeamRun { id } => (Method::POST, vec!["team-runs", id, "cancel"], None),
        Request::Messages { session_id } => {
            (Method::GET, vec!["sessions", session_id, "messages"], None)
        }
        Request::Events { session_id, .. } => (
            Method::GET,
            vec!["sessions", session_id, "events.json"],
            None,
        ),
        Request::CreateSession { agent_id } => (
            Method::POST,
            vec!["sessions"],
            Some(json!({ "agent_id": agent_id })),
        ),
        Request::ForkSession(fork) => {
            let mut body = json!({"agent_id":fork.agent_id,"key":fork.key});
            if let Some(through_seq) = fork.through_seq {
                body["through_seq"] = json!(through_seq);
            }
            (
                Method::POST,
                vec!["sessions", &fork.session_id, "fork"],
                Some(body),
            )
        }
        Request::SessionPolicy(scope) => return scope.read(&url, token).await,
        Request::SessionAcpOptions { session_id } => (
            Method::GET,
            vec!["sessions", session_id, "acp-options"],
            None,
        ),
        Request::SetSessionAcpOption {
            session_id,
            config_id,
            value,
        } => {
            if config_id == "mode"
                && !matches!(
                    value.as_str(),
                    "default" | "read-only" | "plan" | "workspace-write" | "acceptEdits"
                )
            {
                return Err("Unsupported native permission mode".into());
            }
            (
                Method::PUT,
                vec!["sessions", session_id, "acp-options"],
                Some(json!({"configId": config_id, "value": value})),
            )
        }
        Request::UploadImage {
            session_id,
            name,
            mime_type,
            data,
        } => (
            Method::POST,
            vec!["sessions", session_id, "images"],
            Some(json!({ "name": name, "mime_type": mime_type, "data": data })),
        ),
        Request::ReferenceImage { session_id, id } => (
            Method::GET,
            vec!["sessions", session_id, "images", id],
            None,
        ),
        Request::CreateRun {
            session_id,
            content,
            options,
            context,
            ..
        } => (
            Method::POST,
            vec!["sessions", session_id, "runs"],
            Some(json!({
                "content": content,
                "options": validate_run_options(options.as_ref())?,
                "context": context
            })),
        ),
        Request::Options { id } => (Method::GET, vec!["agents", id, "run-options"], None),
        Request::DecideRunApproval {
            run_id,
            approval_id,
            option_id,
        } => (
            Method::POST,
            vec!["runs", run_id, "approvals", approval_id],
            Some(json!({"option_id": option_id})),
        ),
        Request::DccInstances => (Method::GET, vec!["dcc", "instances"], None),
        Request::DccContext { .. } => (Method::GET, vec!["dcc", "context"], None),
        Request::DccSkills { instance_id } => (
            Method::GET,
            vec!["dcc", "instances", instance_id, "skills"],
            None,
        ),
        Request::LoadDccSkill { instance_id, name } => (
            Method::POST,
            vec!["dcc", "instances", instance_id, "skills"],
            Some(json!({"name":name})),
        ),
        Request::StudioInstances { id } => {
            (Method::GET, vec!["agents", id, "studio", "instances"], None)
        }
        Request::StudioScene { id, instance_id } => (
            Method::GET,
            vec!["agents", id, "studio", "instances", instance_id, "scene"],
            None,
        ),
        Request::StudioPreview { id, instance_id } => (
            Method::POST,
            vec!["agents", id, "studio", "instances", instance_id, "preview"],
            None,
        ),
        Request::DccPlan { session_id } => {
            (Method::GET, vec!["sessions", session_id, "dcc-plan"], None)
        }
        Request::ApprovePlan {
            session_id,
            message_id,
            instance_id,
        } => (
            Method::POST,
            vec!["sessions", session_id, "dcc-plan"],
            Some(json!({"message_id": message_id, "instance_id": instance_id})),
        ),
        Request::Run { id } => (Method::GET, vec!["runs", id], None),
        Request::CancelRun { id } => (Method::POST, vec!["runs", id, "cancel"], None),
        Request::Inbox { .. } => (Method::GET, vec!["inbox"], None),
        Request::ReadInbox { id, through } => (
            Method::PUT,
            vec!["inbox", id, "read"],
            Some(json!({ "through": through })),
        ),
        Request::UpdateInbox {
            id,
            pinned,
            archived,
            ..
        } => (
            Method::PATCH,
            vec!["inbox", id],
            Some(json!({ "pinned": pinned, "archived": archived })),
        ),
        Request::Agent { id } => (Method::GET, vec!["agents", id], None),
        Request::AgentSkills { id } => (Method::GET, vec!["agents", id, "skills"], None),
        Request::AgentPlugins { id } => (Method::GET, vec!["agents", id, "mcp"], None),
        Request::SetAgentPlugin {
            id,
            plugin_id,
            enabled,
        } => (
            Method::POST,
            vec!["agents", id, "plugins", plugin_id],
            Some(json!({ "enabled": enabled })),
        ),
        Request::PluginSearch { .. } => (Method::GET, vec!["plugins", "search"], None),
        Request::InstalledPlugins => (Method::GET, vec!["plugins", "installed"], None),
        Request::RegisterPlugin {
            id,
            version,
            endpoint,
        } => (
            Method::POST,
            vec!["plugins", "installed"],
            Some(json!({
                "id": id,
                "version": version,
                "endpoint": plugin_registration_endpoint.as_deref().unwrap_or(endpoint)
            })),
        ),
        Request::ConnectPlugin {
            agent_id,
            plugin_id,
        } => (
            Method::POST,
            vec!["connections"],
            Some(json!({"agent_id":agent_id,"plugin_id":plugin_id})),
        ),
        Request::DisconnectPlugin { id } => (Method::DELETE, vec!["connections", id], None),
        Request::UpdateAgent { id, profile, .. } => {
            (Method::PATCH, vec!["agents", id], Some(json!(profile)))
        }
        Request::Preferences => (Method::GET, vec!["settings", "preferences"], None),
        Request::UpdatePreferences { theme, locale, .. } => (
            Method::PATCH,
            vec!["settings", "preferences"],
            Some(json!({ "theme": theme, "locale": locale })),
        ),
        Request::Providers => (Method::GET, vec!["providers"], None),
        Request::CheckProvider { id } => (Method::POST, vec!["providers", id, "checks"], None),
        Request::Operation { id } => (Method::GET, vec!["operations", id], None),
        Request::Connections => (Method::GET, vec!["connections"], None),
    };
    if path
        .iter()
        .any(|segment| matches!(*segment, "" | "." | ".."))
    {
        return Err("A valid CueMesh resource ID is required".into());
    }
    url.path_segments_mut()
        .map_err(|_| "Invalid CueMesh service URL".to_string())?
        .pop_if_empty()
        .extend(["api", "v1"])
        .extend(path);
    match &request {
        Request::DccContext { instance_id } => {
            url.query_pairs_mut()
                .append_pair("instance_id", instance_id);
        }
        Request::Events { after, .. } => {
            url.query_pairs_mut()
                .append_pair("after", &after.to_string());
        }
        Request::Workspace(read) => read.append_query(&mut url),
        Request::WorkbuddyLocalHistory { limit, offset } => {
            url.query_pairs_mut()
                .append_pair("limit", &limit.to_string())
                .append_pair("offset", &offset.to_string());
        }
        Request::PluginSearch { cursor, .. } => {
            url.query_pairs_mut()
                .append_pair("q", plugin_search_query.as_deref().unwrap_or_default());
            if let Some(cursor) = cursor {
                url.query_pairs_mut().append_pair("cursor", cursor);
            }
        }
        Request::Inbox {
            view,
            cursor,
            item_kind,
        } => {
            let mut query = url.query_pairs_mut();
            query.append_pair("view", view);
            if let Some(cursor) = cursor {
                query.append_pair("cursor", cursor);
            }
            if let Some(kind) = item_kind {
                query.append_pair("kind", kind);
            }
        }
        _ => {}
    }

    let client = if local_credentials {
        local_credential_client()?
    } else {
        http_client()?
    };
    let mut call = client
        .request(method, url)
        .header("Accept", "application/json");
    if let Some(timeout) = request_timeout(&request) {
        call = call.timeout(timeout);
    }
    if let Some(token) = token {
        call = call.bearer_auth(token);
    }
    if let Some(body) = body {
        call = call.json(&body);
    }
    match &request {
        Request::UpdateInbox { revision, .. }
        | Request::UpdateAgent { revision, .. }
        | Request::UpdatePreferences { revision, .. } => {
            call = call.header("If-Match", format!("\"{revision}\""));
        }
        Request::CreateRun { key, .. }
        | Request::StartTeamRun { key, .. }
        | Request::StartBot { key, .. } => {
            call = call.header("Idempotency-Key", key);
        }
        _ => {}
    }

    let response = call.send().await.map_err(|error| {
        if error.is_timeout() {
            "CueMesh request timed out".to_string()
        } else {
            "Unable to reach the CueMesh service".to_string()
        }
    })?;
    let status = response.status();
    if !status.is_success() {
        if matches!(&request, Request::Workspace(_)) {
            // Upstream errors can echo a capability-bearing query.
            return Err(format!("CueMesh workspace returned HTTP {status}"));
        }
        if local_credentials {
            if matches!(&request, Request::RegisterPlugin { .. }) {
                return Err(format!("MCP plugin registration returned HTTP {status}"));
            }
            if matches!(
                &request,
                Request::WorkbuddyHttpAuth(_)
                    | Request::StartWorkbuddyHttpAuth(_)
                    | Request::CancelWorkbuddyHttpAuth(_)
            ) {
                return Err(format!(
                    "CueMesh WorkBuddy HTTP authentication returned HTTP {status}"
                ));
            }
            if matches!(
                &request,
                Request::WorkbuddyHttpRuntime(_)
                    | Request::StartWorkbuddyHttpRuntime(_)
                    | Request::StopWorkbuddyHttpRuntime(_)
            ) {
                if let Some(code) = bounded_workbuddy_http_error_body(response)
                    .await
                    .as_deref()
                    .and_then(workbuddy_http_runtime_failure_from_body)
                {
                    return Err(workbuddy_http_runtime_failure_error(code));
                }
                return Err(format!("CueMesh WorkBuddy runtime returned HTTP {status}"));
            }
            return Err(format!(
                "CueMesh connection settings returned HTTP {status}"
            ));
        }
        let payload = response.json::<Value>().await.ok();
        let detail = payload.as_ref().and_then(|value| value["error"].as_str());
        return Err(match detail {
            Some(detail) => format!("CueMesh returned HTTP {status}: {detail}"),
            None => format!("CueMesh returned HTTP {status}"),
        });
    }
    let revision = response
        .headers()
        .get("ETag")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| {
            value
                .strip_prefix('"')?
                .strip_suffix('"')?
                .parse::<i64>()
                .ok()
        });
    if matches!(&request, Request::DecideRunApproval { .. })
        && status == reqwest::StatusCode::ACCEPTED
    {
        return Ok(Reply {
            data: Value::Null,
            revision,
        });
    }
    if matches!(&request, Request::DisconnectPlugin { .. })
        && status == reqwest::StatusCode::NO_CONTENT
    {
        return Ok(Reply {
            data: Value::Null,
            revision,
        });
    }
    if matches!(&request, Request::CancelWorkbuddyHttpAuth(_)) {
        if status != reqwest::StatusCode::ACCEPTED {
            return Err("Invalid CueMesh WorkBuddy authentication response".into());
        }
        // The upstream returns an empty 202 here. Only the pending POST can confirm cancellation.
        return Ok(Reply {
            data: json!({"status":"cancellation_requested","methods":[]}),
            revision,
        });
    }
    if matches!(&request, Request::StopWorkbuddyHttpRuntime(_)) {
        if status != reqwest::StatusCode::NO_CONTENT {
            return Err("Invalid CueMesh JSON response".into());
        }
        return Ok(Reply {
            data: Value::Null,
            revision,
        });
    }
    let mut data = response
        .json()
        .await
        .map_err(|_| "Invalid CueMesh JSON response".to_string())?;
    data = sanitize_plugin_response(&request, data)?;
    if let Request::Workspace(read) = &request {
        data = read.project(data)?;
    }
    if let Request::ForkSession(fork) = &request {
        data = sanitize_session_fork_response(&fork.session_id, &fork.agent_id, data)?;
    }
    if matches!(
        &request,
        Request::WorkbuddyCloudConnection { .. }
            | Request::UpdateWorkbuddyCloudConnection { .. }
            | Request::ClearWorkbuddyCloudConnection { .. }
    ) {
        data = sanitize_workbuddy_cloud_connection_response(data)?;
    }
    if matches!(
        &request,
        Request::WorkbuddyHttpAuth(_)
            | Request::StartWorkbuddyHttpAuth(_)
            | Request::CancelWorkbuddyHttpAuth(_)
    ) {
        data = sanitize_workbuddy_http_auth_response(&request, data)?;
    }
    if matches!(
        &request,
        Request::WorkbuddyHttpRuntime(_) | Request::StartWorkbuddyHttpRuntime(_)
    ) {
        data = sanitize_workbuddy_http_runtime_response(data)?;
    }
    Ok(Reply { data, revision })
}

fn http_client() -> Result<&'static Client, String> {
    static HTTP_CLIENT: OnceLock<Result<Client, reqwest::Error>> = OnceLock::new();
    HTTP_CLIENT
        .get_or_init(|| {
            Client::builder()
                .redirect(Policy::none())
                .connect_timeout(Duration::from_secs(8))
                .timeout(Duration::from_secs(20))
                .build()
        })
        .as_ref()
        .map_err(|_| "Could not initialize the CueMesh HTTP client".to_string())
}

fn local_credential_client() -> Result<&'static Client, String> {
    static CLIENT: OnceLock<Result<Client, reqwest::Error>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            Client::builder()
                .no_proxy()
                .redirect(Policy::none())
                .connect_timeout(Duration::from_secs(8))
                .timeout(Duration::from_secs(30))
                .build()
        })
        .as_ref()
        .map_err(|_| "Could not initialize the local CueMesh client".to_string())
}

fn service_url(base_url: &str, authenticated: bool) -> Result<Url, String> {
    let url = Url::parse(base_url.trim()).map_err(|_| "Invalid CueMesh service URL".to_string())?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(
            "Enter a CueMesh HTTP(S) base URL without credentials, query, or fragment".into(),
        );
    }
    let local = loopback_url(&url);
    if authenticated && url.scheme() == "http" && !local {
        return Err("Use HTTPS when connecting to a remote CueMesh with a token".into());
    }
    Ok(url)
}

fn loopback_url(url: &Url) -> bool {
    url.host_str().is_some_and(|host| {
        host == "localhost"
            || host
                .trim_matches(['[', ']'])
                .parse::<std::net::IpAddr>()
                .is_ok_and(|address| address.is_loopback())
    })
}

fn literal_loopback_url(url: &Url) -> bool {
    url.host_str().is_some_and(|host| {
        host.trim_matches(['[', ']'])
            .parse::<std::net::IpAddr>()
            .is_ok_and(|address| address.is_loopback())
    })
}

fn workbuddy_http_action_url(value: &str) -> Result<Url, String> {
    if value.len() > 4096 {
        return Err("Invalid WorkBuddy authorization action".into());
    }
    let url = Url::parse(value).map_err(|_| "Invalid WorkBuddy authorization action")?;
    if url.scheme() != "https"
        || !matches!(
            url.host_str(),
            Some(
                "codebuddy.ai"
                    | "www.codebuddy.ai"
                    | "codebuddy.cn"
                    | "www.workbuddy.cn"
                    | "copilot.tencent.com"
            )
        )
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return Err("Invalid WorkBuddy authorization action".into());
    }
    Ok(url)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WorkbuddyHttpActionResponse {
    authorization_url: Option<String>,
}

#[derive(Serialize)]
pub struct WorkbuddyHttpActionStatus {
    ready: bool,
    host: Option<String>,
}

async fn fetch_workbuddy_http_action(
    base_url: &str,
    token: Option<String>,
    agent_id: &str,
    attempt_id: &str,
) -> Result<Option<Url>, String> {
    if !valid_workbuddy_http_agent_id(agent_id) || !valid_workbuddy_http_auth_attempt_id(attempt_id)
    {
        return Err("Invalid WorkBuddy authentication attempt".into());
    }
    let preview = if token.as_deref().is_none_or(|value| value.trim().is_empty()) {
        crate::cuemesh_host::hosted_bearer_for_loopback_url(base_url)
            .or_else(|| preview_token(base_url, read_endpoint().as_ref()))
    } else {
        None
    };
    let secret = token
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .or(preview.as_deref())
        .ok_or("WorkBuddy HTTP authentication requires an authenticated local CueMesh service")?;
    let mut url = service_url(base_url, true)?;
    if !literal_loopback_url(&url) {
        return Err(
            "WorkBuddy HTTP authentication requires an authenticated local CueMesh service".into(),
        );
    }
    url.path_segments_mut()
        .map_err(|_| "Invalid CueMesh service URL")?
        .pop_if_empty()
        .extend([
            "api",
            "v1",
            "agents",
            agent_id,
            "workbuddy-http",
            "auth",
            attempt_id,
            "action",
        ]);
    let mut response = local_credential_client()?
        .get(url)
        .bearer_auth(secret)
        .send()
        .await
        .map_err(|_| "Unable to read WorkBuddy authorization action")?;
    if !response.status().is_success() {
        return Err("Unable to read WorkBuddy authorization action".into());
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Unable to read WorkBuddy authorization action")?
    {
        if body.len().saturating_add(chunk.len()) > 8192 {
            return Err("Invalid WorkBuddy authorization action".into());
        }
        body.extend_from_slice(&chunk);
    }
    let action: WorkbuddyHttpActionResponse =
        serde_json::from_slice(&body).map_err(|_| "Invalid WorkBuddy authorization action")?;
    action
        .authorization_url
        .as_deref()
        .map(workbuddy_http_action_url)
        .transpose()
}

#[tauri::command]
pub async fn workbuddy_http_auth_action_status<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    base_url: String,
    token: Option<String>,
    agent_id: String,
    attempt_id: String,
) -> Result<WorkbuddyHttpActionStatus, String> {
    if window.label() != "main" {
        return Err("Authorization is available only from the main window".into());
    }
    let action = fetch_workbuddy_http_action(&base_url, token, &agent_id, &attempt_id).await?;
    Ok(WorkbuddyHttpActionStatus {
        ready: action.is_some(),
        host: action.and_then(|url| url.host_str().map(str::to_string)),
    })
}

#[tauri::command]
pub async fn open_workbuddy_http_auth_action<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    base_url: String,
    token: Option<String>,
    agent_id: String,
    attempt_id: String,
) -> Result<(), String> {
    use tauri_plugin_shell::ShellExt;
    if window.label() != "main" {
        return Err("Authorization must be opened from the main window".into());
    }
    let action = fetch_workbuddy_http_action(&base_url, token, &agent_id, &attempt_id)
        .await?
        .ok_or("WorkBuddy authorization action is not ready")?;
    #[allow(deprecated)]
    window
        .shell()
        .open(action.as_str(), None)
        .map_err(|_| "无法打开授权页面".into())
}

fn workbuddy_consent_url(value: &str) -> Result<Url, String> {
    let url = Url::parse(value).map_err(|_| "Invalid WorkBuddy authorization URL")?;
    if url.scheme() != "https"
        || url.host_str() != Some("www.workbuddy.cn")
        || url.port_or_known_default() != Some(443)
        || url.path() != "/openapi/v2/authorize"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return Err("Invalid WorkBuddy authorization URL".into());
    }
    Ok(url)
}

#[tauri::command]
pub fn open_workbuddy_consent<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    url: String,
) -> Result<(), String> {
    use tauri_plugin_shell::ShellExt;
    if window.label() != "main" {
        return Err("Authorization must be opened from the main window".into());
    }
    let url = workbuddy_consent_url(&url)?;
    #[allow(deprecated)]
    window
        .shell()
        .open(url.as_str(), None)
        .map_err(|_| "无法打开授权页面".into())
}
