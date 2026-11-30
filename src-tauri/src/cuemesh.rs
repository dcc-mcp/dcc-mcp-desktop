use reqwest::{redirect::Policy, Client, Method, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::OnceLock;
use std::time::Duration;
use std::{net::SocketAddr, path::PathBuf};

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Request {
    Work(WorkRequest),
    Agents,
    CreateAgent {
        template_id: String,
        profile: AgentProfile,
    },
    Runtimes,
    Sessions,
    TeamWorkflows,
    TeamRuns,
    McpAppServers {
        session_id: String,
    },
    McpAppTools {
        session_id: String,
        server_id: String,
    },
    OpenMcpApp {
        session_id: String,
        server_id: String,
        tool: String,
        arguments: Value,
    },
    McpAppResource {
        session_id: String,
        app_id: String,
    },
    McpAppCall {
        session_id: String,
        app_id: String,
        name: String,
        arguments: Value,
    },
    Usage {
        from: String,
    },
    AgentSkills {
        id: String,
    },
    AgentMcpServers {
        id: String,
    },
    PluginSearch {
        query: String,
        cursor: Option<String>,
    },
    SetAgentPlugin {
        id: String,
        plugin_id: String,
        enabled: bool,
    },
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
    DccCanvas {
        instance_id: String,
    },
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

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "snake_case")]
pub enum WorkRequest {
    Me,
    Workspaces,
    Pair {
        code: String,
    },
    SaveWorkspace {
        workspace: String,
        name: String,
    },
    Items {
        workspace: String,
        after: Option<String>,
    },
    CreateItem {
        workspace: String,
        data: Value,
    },
    EditItem {
        workspace: String,
        item: String,
        data: Value,
    },
    ItemView {
        workspace: String,
        item: String,
        view: WorkView,
    },
    StartWork {
        workspace: String,
        item: String,
        bot_id: String,
        key: String,
    },
    Grants {
        workspace: String,
    },
    Invite {
        workspace: String,
        data: Value,
    },
    Revoke {
        workspace: String,
        id: String,
    },
    Triggers {
        workspace: String,
    },
    CreateTrigger {
        workspace: String,
        data: Value,
    },
    DisableTrigger {
        workspace: String,
        id: String,
    },
    Deliveries {
        workspace: String,
        id: String,
        after: Option<String>,
    },
    UploadArtifact {
        workspace: String,
        item: String,
        data: Value,
    },
    AppendArtifact {
        workspace: String,
        item: String,
        artifact: String,
        data: Value,
    },
    DownloadArtifact {
        workspace: String,
        item: String,
        artifact: String,
        version: String,
    },
    ReviewArtifact {
        workspace: String,
        item: String,
        artifact: String,
        version: String,
        data: Value,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkView {
    Runs,
    Events,
    Session,
    Artifacts,
}

impl WorkView {
    fn segment(&self) -> &'static str {
        match self {
            Self::Runs => "runs",
            Self::Events => "events",
            Self::Session => "session",
            Self::Artifacts => "artifacts",
        }
    }
}

impl WorkRequest {
    fn route(&self) -> (Method, Vec<&str>, Option<Value>) {
        match self {
            Self::Me => (Method::GET, vec!["work", "me"], None),
            Self::Workspaces => (Method::GET, vec!["workspaces"], None),
            Self::Pair { code } => (
                Method::POST,
                vec!["work", "pair"],
                Some(json!({"code":code})),
            ),
            Self::SaveWorkspace { workspace, name } => (
                Method::PUT,
                vec!["workspaces", workspace],
                Some(json!({"name":name})),
            ),
            Self::Items { workspace, .. } => (
                Method::GET,
                vec!["workspaces", workspace, "work-items"],
                None,
            ),
            Self::CreateItem { workspace, data } => (
                Method::POST,
                vec!["workspaces", workspace, "work-items"],
                Some(data.clone()),
            ),
            Self::EditItem {
                workspace,
                item,
                data,
            } => (
                Method::PATCH,
                vec!["workspaces", workspace, "work-items", item],
                Some(data.clone()),
            ),
            Self::ItemView {
                workspace,
                item,
                view,
            } => (
                Method::GET,
                vec!["workspaces", workspace, "work-items", item, view.segment()],
                None,
            ),
            Self::StartWork {
                workspace,
                item,
                bot_id,
                ..
            } => (
                Method::POST,
                vec!["workspaces", workspace, "work-items", item, "runs"],
                Some(json!({"bot_id":bot_id})),
            ),
            Self::Grants { workspace } => {
                (Method::GET, vec!["workspaces", workspace, "grants"], None)
            }
            Self::Invite { workspace, data } => (
                Method::POST,
                vec!["workspaces", workspace, "grants"],
                Some(data.clone()),
            ),
            Self::Revoke { workspace, id } => (
                Method::DELETE,
                vec!["workspaces", workspace, "grants", id],
                None,
            ),
            Self::Triggers { workspace } => {
                (Method::GET, vec!["workspaces", workspace, "triggers"], None)
            }
            Self::CreateTrigger { workspace, data } => (
                Method::POST,
                vec!["workspaces", workspace, "triggers"],
                Some(data.clone()),
            ),
            Self::DisableTrigger { workspace, id } => (
                Method::DELETE,
                vec!["workspaces", workspace, "triggers", id],
                None,
            ),
            Self::Deliveries { workspace, id, .. } => (
                Method::GET,
                vec!["workspaces", workspace, "triggers", id, "deliveries"],
                None,
            ),
            Self::UploadArtifact {
                workspace,
                item,
                data,
            } => (
                Method::POST,
                vec!["workspaces", workspace, "work-items", item, "artifacts"],
                Some(data.clone()),
            ),
            Self::AppendArtifact {
                workspace,
                item,
                artifact,
                data,
            } => (
                Method::POST,
                vec![
                    "workspaces",
                    workspace,
                    "work-items",
                    item,
                    "artifacts",
                    artifact,
                    "versions",
                ],
                Some(data.clone()),
            ),
            Self::DownloadArtifact {
                workspace,
                item,
                artifact,
                version,
            } => (
                Method::GET,
                vec![
                    "workspaces",
                    workspace,
                    "work-items",
                    item,
                    "artifacts",
                    artifact,
                    "versions",
                    version,
                ],
                None,
            ),
            Self::ReviewArtifact {
                workspace,
                item,
                artifact,
                version,
                data,
            } => (
                Method::PUT,
                vec![
                    "workspaces",
                    workspace,
                    "work-items",
                    item,
                    "artifacts",
                    artifact,
                    "versions",
                    version,
                    "review",
                ],
                Some(data.clone()),
            ),
        }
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

#[derive(Serialize)]
pub struct Reply {
    data: Value,
    revision: Option<i64>,
}

#[derive(Deserialize)]
struct EndpointRecord {
    product: String,
    pid: u32,
    bind: SocketAddr,
    token_required: bool,
}

#[derive(Serialize)]
pub struct DiscoveredEndpoint {
    base_url: String,
    token_required: bool,
}

fn read_endpoint() -> Option<EndpointRecord> {
    let home = std::env::var_os("CUEMESH_HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
                .map(|value| PathBuf::from(value).join(".cuemesh"))
        })?;
    let file = home.join("run").join("cuemesh.endpoint.json");
    let entry: EndpointRecord = serde_json::from_slice(&std::fs::read(file).ok()?).ok()?;
    (entry.product == "CueMesh" && entry.pid > 0 && entry.bind.ip().is_loopback()).then_some(entry)
}

#[tauri::command]
pub async fn cuemesh_discover() -> Option<DiscoveredEndpoint> {
    let client = Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .timeout(Duration::from_secs(2))
        .build()
        .ok()?;
    let entry = read_endpoint();
    let default = "127.0.0.1:7474".parse::<SocketAddr>().ok()?;
    let candidates = [
        entry.as_ref().map(|value| (value.bind, Some(value))),
        Some((default, None)),
    ];
    for (bind, entry) in candidates.into_iter().flatten() {
        let base_url = format!("http://{bind}");
        let Ok(response) = client
            .get(format!("{base_url}/api/v1/runtime"))
            .send()
            .await
        else {
            continue;
        };
        if response.status() == reqwest::StatusCode::UNAUTHORIZED
            && entry.is_some_and(|value| value.token_required)
        {
            return Some(DiscoveredEndpoint {
                base_url,
                token_required: true,
            });
        }
        let Ok(runtime) = response.error_for_status() else {
            continue;
        };
        let Ok(runtime) = runtime.json::<Value>().await else {
            continue;
        };
        if runtime["product"] != "CueMesh" || runtime["api_version"] != "v1" {
            continue;
        }
        if let Some(entry) = entry {
            let status = client
                .get(format!("{base_url}/api/v1/daemon/status"))
                .send()
                .await
                .ok();
            let Some(status) = status else { continue };
            let Ok(status) = status.json::<Value>().await else {
                continue;
            };
            if status["pid"].as_u64() != Some(u64::from(entry.pid)) {
                continue;
            }
        }
        return Some(DiscoveredEndpoint {
            base_url,
            token_required: false,
        });
    }
    None
}

#[tauri::command]
pub async fn cuemesh_request(
    base_url: String,
    token: Option<String>,
    request: Request,
) -> Result<Reply, String> {
    let token = token
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let pairing = matches!(&request, Request::Work(WorkRequest::Pair { .. }));
    let mut url = service_url(&base_url, token.is_some() || pairing)?;
    let (method, path, body) = match &request {
        Request::Work(operation) => operation.route(),
        Request::McpAppServers { session_id } => {
            (Method::GET, vec!["sessions", session_id, "mcp-apps"], None)
        }
        Request::McpAppTools {
            session_id,
            server_id,
        } => (
            Method::GET,
            vec!["sessions", session_id, "mcp-apps", "servers", server_id],
            None,
        ),
        Request::OpenMcpApp {
            session_id,
            server_id,
            tool,
            arguments,
        } => (
            Method::POST,
            vec!["sessions", session_id, "mcp-apps"],
            Some(json!({"server_id": server_id, "tool": tool, "arguments": arguments})),
        ),
        Request::McpAppResource { session_id, app_id } => (
            Method::GET,
            vec!["sessions", session_id, "mcp-apps", app_id, "resource"],
            None,
        ),
        Request::McpAppCall {
            session_id,
            app_id,
            name,
            arguments,
        } => (
            Method::POST,
            vec!["sessions", session_id, "mcp-apps", app_id, "tools", "call"],
            Some(json!({"name": name, "arguments": arguments})),
        ),
        Request::Usage { .. } => (Method::GET, vec!["usage"], None),
        Request::AgentSkills { id } => (Method::GET, vec!["agents", id, "skills"], None),
        Request::AgentMcpServers { id } => (Method::GET, vec!["agents", id, "mcp"], None),
        Request::PluginSearch { .. } => (Method::GET, vec!["plugins", "search"], None),
        Request::SetAgentPlugin {
            id,
            plugin_id,
            enabled,
        } => (
            Method::POST,
            vec!["agents", id, "plugins", plugin_id],
            Some(json!({ "enabled": enabled })),
        ),
        Request::Agents => (Method::GET, vec!["agents"], None),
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
                "options": options.clone().unwrap_or_else(|| json!({})),
                "context": context
            })),
        ),
        Request::Options { id } => (Method::GET, vec!["agents", id, "run-options"], None),
        Request::DccCanvas { instance_id } => (
            Method::GET,
            vec!["dcc", "instances", instance_id, "canvas"],
            None,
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
        Request::Work(WorkRequest::Items {
            after: Some(after), ..
        })
        | Request::Work(WorkRequest::Deliveries {
            after: Some(after), ..
        }) => {
            url.query_pairs_mut().append_pair("after", after);
        }
        Request::Usage { from } => {
            url.query_pairs_mut()
                .append_pair("from", from)
                .append_pair("group_by", "agent");
        }
        Request::PluginSearch { query, cursor } => {
            let mut pairs = url.query_pairs_mut();
            pairs.append_pair("q", query);
            if let Some(cursor) = cursor {
                pairs.append_pair("cursor", cursor);
            }
        }
        Request::DccContext { instance_id } => {
            url.query_pairs_mut()
                .append_pair("instance_id", instance_id);
        }
        Request::Events { after, .. } => {
            url.query_pairs_mut()
                .append_pair("after", &after.to_string());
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

    let mut call = http_client()?
        .request(method, url)
        .header("Accept", "application/json");
    if matches!(&request, Request::StudioPreview { .. }) {
        call = call.timeout(Duration::from_secs(70));
    }
    if matches!(
        &request,
        Request::McpAppTools { .. } | Request::OpenMcpApp { .. } | Request::McpAppCall { .. }
    ) {
        call = call.timeout(Duration::from_secs(70));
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
        | Request::StartBot { key, .. }
        | Request::Work(WorkRequest::StartWork { key, .. }) => {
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
        let payload = response.json::<Value>().await.ok();
        let detail = payload.as_ref().and_then(|value| value["error"].as_str());
        return Err(match detail {
            Some(detail) => format!("CueMesh returned HTTP {status}: {detail}"),
            None => format!("CueMesh returned HTTP {status}"),
        });
    }
    if status == reqwest::StatusCode::NO_CONTENT {
        return Ok(Reply {
            data: Value::Null,
            revision: None,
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
    let data = response
        .json()
        .await
        .map_err(|_| "Invalid CueMesh JSON response".to_string())?;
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
    let local = url.host_str().is_some_and(|host| {
        host == "localhost"
            || host
                .trim_matches(['[', ']'])
                .parse::<std::net::IpAddr>()
                .is_ok_and(|address| address.is_loopback())
    });
    if authenticated && url.scheme() == "http" && !local {
        return Err("Use HTTPS when connecting to a remote CueMesh with a token".into());
    }
    Ok(url)
}
