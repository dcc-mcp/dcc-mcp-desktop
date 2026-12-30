//! Native-only DCC Buddy operations and a separate read-only panel release.

mod catalog;
mod composer;
mod dictation;
mod discovery;
mod gateway;
mod grant_runtime;
mod handoff;
mod history;
mod host_profile;
mod inspection;
mod lifetime;
mod local_peer;
mod model_options;
mod panel_assets;
pub mod preferences;
mod presentation;
pub mod preview;
mod preview_activity;
mod preview_assets;
mod preview_input;
mod run_input;
mod runtime;
mod skill_reads;
#[cfg(test)]
mod tests;
mod workbench;
mod workbench_input;
mod workspace;

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::{Duration, Instant};

use crate::handoff_ledger::HandoffLedger;
use axum::{
    body::Bytes,
    extract::{ConnectInfo, DefaultBodyLimit, State},
    http::{header, HeaderMap, StatusCode, Uri},
    response::{IntoResponse, Response},
    routing::post,
    Json, Router,
};
use cuemesh_persist::context_index::ContextIndex;
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::net::TcpListener;
use uuid::Uuid;

use self::{
    gateway::{Gateway, Scope},
    runtime::Runtime,
};

const AGENT_ID: &str = "dcc-assistant";
const VERSION: u32 = 1;
const HANDOFF_VERSION: u8 = 1;
const ROUTE: &str = "/assistant/v1";
const GRANT_LIFETIME: Duration = Duration::from_secs(30 * 60);
const MAX_GRANTS: usize = 8;
const RUNTIME_HELP: &str = "Update DCC Buddy and its host adapter. Check that local CueMesh uses API v1 without sync or relay.";

#[derive(Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Instance {
    dcc_type: String,
    instance_id: Uuid,
    pid: u32,
}

impl Instance {
    fn validate(&self) -> Result<(), Failure> {
        if self.pid == 0 || self.instance_id.is_nil() {
            return Err(Failure::InvalidRequest);
        }
        if host_profile::for_host(&self.dcc_type).is_none() {
            return Err(Failure::UnsupportedHost);
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Envelope {
    version: u32,
    instance: Instance,
    operation: Operation,
    payload: Value,
}

#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum Operation {
    Bootstrap,
    Status,
    GetSnapshot,
    SearchContexts,
    ReadContext,
    Events,
    SelectModel,
    ChooseWorkspace,
    ClearWorkspace,
    Dictation,
    WorkbenchInput,
    Open,
    Create,
    Send,
    PostRunInput,
    Cancel,
    Revoke,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Empty {}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Selection {
    session_id: Option<String>,
    handoff_version: Option<u8>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Create {
    agent_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct EventPage {
    session_id: String,
    after: Option<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SendMessage {
    session_id: String,
    text: String,
    request_id: String,
    #[serde(default)]
    context: Option<composer::TurnContext>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Cancel {
    session_id: String,
    run_key: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Failure {
    InvalidRequest,
    SkillUnavailable,
    UpgradeRequired,
    UnsupportedHost,
    Unauthorized,
    Expired,
    RunInputUnconfirmed,
    RunInputReceiptMissing,
    Capacity,
    Unavailable,
    GatewayUnavailable,
    InstanceUnavailable,
    RuntimeIncompatible,
    RuntimeMissing,
    ConversationUnavailable,
    Conflict,
}

impl Operation {
    fn authorize_reply(&self, scope: &Scope) -> Result<(), Failure> {
        // An in-flight input can be admitted before revocation. Withhold the
        // receipt, but distinguish this from a rejection before the POST.
        match scope.authorize() {
            Err(Failure::Unauthorized | Failure::Expired) if *self == Self::PostRunInput => {
                Err(Failure::RunInputUnconfirmed)
            }
            result => result,
        }
    }
}

impl IntoResponse for Failure {
    fn into_response(self) -> Response {
        use Failure::*;
        let (status, code, message) = match self {
            SkillUnavailable => (
                409,
                "skill_unavailable",
                "The requested Skill could not be confirmed on this instance. Refresh and select a permitted Skill.",
            ),
            InvalidRequest => (
                400,
                "invalid_request",
                "Check the Desktop Assistant v1 request.",
            ),
            UpgradeRequired => (
                400,
                "upgrade_required",
                "Update Desktop and the embedded Assistant host to a matching contract version.",
            ),
            UnsupportedHost => (
                400,
                "unsupported_host",
                "This Desktop preview supports Maya, Houdini, 3ds Max, Unreal, and Blender.",
            ),
            Unauthorized => (
                401,
                "unauthorized",
                "Use the registered local DCC process to connect.",
            ),
            Expired => (401, "grant_expired", "Reconnect this instance to Desktop."),
            RunInputUnconfirmed => (
                401,
                "run_input_unconfirmed",
                "The grant ended after submission. Check the run history. Do not resend.",
            ),
            RunInputReceiptMissing => (
                502,
                "run_input_unconfirmed",
                "The input may already have been accepted. Check the run history. Do not resend.",
            ),
            Capacity => (
                429,
                "capacity",
                "Close another embedded Assistant connection or start a new grant.",
            ),
            Unavailable => (
                503,
                "unavailable",
                "Check that Desktop is running and retry.",
            ),
            GatewayUnavailable => (
                503,
                "gateway_unavailable",
                "Start or update the local DCC-MCP Gateway used by Desktop.",
            ),
            InstanceUnavailable => (
                409,
                "instance_unavailable",
                "Register this exact DCC process with Desktop's local Gateway.",
            ),
            RuntimeIncompatible => (503, "runtime_incompatible", RUNTIME_HELP),
            RuntimeMissing => (
                503,
                "runtime_missing",
                "Install and sign in to Claude Code for the scoped Desktop preview.",
            ),
            ConversationUnavailable => (
                404,
                "conversation_unavailable",
                "Open a conversation created under this instance grant.",
            ),
            Conflict => (
                409,
                "conflict",
                "Check the existing run before retrying this request.",
            ),
        };
        reply(
            StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR),
            json!({"version": VERSION, "ok": false, "error": {"code": code, "message": message}}),
        )
    }
}

fn reply(status: StatusCode, value: Value) -> Response {
    (status, [(header::CACHE_CONTROL, "no-store")], Json(value)).into_response()
}

fn payload<T: serde::de::DeserializeOwned>(value: Value) -> Result<T, Failure> {
    serde_json::from_value(value).map_err(|_| Failure::InvalidRequest)
}

struct Grant {
    dictation: dictation::Dictation,
    workbench_input: workbench_input::Channel,
    scope: Scope,
    peer: handoff::Peer,
    progress: history::Progress,
    runtime: grant_runtime::GrantRuntime,
    expires_at: String,
}

struct Grants {
    archive: ContextIndex,
    ledger: Arc<HandoffLedger>,
    start_runtime: runtime::Launch,
    workbench: workbench::Publisher,
    entries: Mutex<HashMap<String, Arc<Grant>>>,
    closed: AtomicBool,
}

#[cfg(test)]
impl Default for Grants {
    fn default() -> Self {
        Self {
            start_runtime: |scope| {
                Box::pin(Runtime::unscheduled(scope.gateway.client.clone(), scope))
            },
            ..Self::with_ledger(
                ContextIndex::open_memory().unwrap(),
                Arc::new(HandoffLedger::open_memory().unwrap()),
            )
        }
    }
}

impl Grants {
    fn new(archive: ContextIndex) -> Self {
        let ledger = crate::handoff_ledger::shared_ledger()
            .unwrap_or_else(|_| Arc::new(HandoffLedger::open_memory().expect("in-memory ledger")));
        Self::with_ledger(archive, ledger)
    }

    fn with_ledger(archive: ContextIndex, ledger: Arc<HandoffLedger>) -> Self {
        Self {
            archive,
            ledger,
            start_runtime: |scope| Box::pin(Runtime::start(scope.gateway.client.clone(), scope)),
            workbench: Default::default(),
            entries: Mutex::new(HashMap::new()),
            closed: AtomicBool::new(false),
        }
    }

    fn close(&self) {
        self.closed.store(true, Ordering::Release);
        let mut grants = self
            .entries
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        for grant in grants.values() {
            grant.scope.revoked.store(true, Ordering::Release);
            grant.retire_workbench();
            let _ = self.ledger.revoke_instance_handoffs(
                &grant.scope.instance.instance_id.to_string(),
                "broker_shutdown",
            );
        }
        let retired = std::mem::take(&mut *grants);
        drop(grants);
        drop(retired);
    }

    fn get(&self, token: &str, instance: &Instance) -> Result<Arc<Grant>, Failure> {
        let grants = self.entries.lock().map_err(|_| Failure::Unavailable)?;
        let grant = grants
            .get(token)
            .filter(|grant| grant.scope.instance == *instance)
            .ok_or(Failure::Unauthorized)?;
        grant.scope.authorize()?;
        Ok(Arc::clone(grant))
    }

    fn revoke(&self, token: &str, grant: &Grant) -> Result<(), Failure> {
        grant.scope.revoked.store(true, Ordering::Release);
        grant.retire_workbench();
        let _ = self.ledger.revoke_instance_handoffs(
            &grant.scope.instance.instance_id.to_string(),
            "grant_revoked",
        );
        self.entries
            .lock()
            .map_err(|_| Failure::Unavailable)?
            .remove(token);
        Ok(())
    }
}

struct Assistant {
    host: String,
    gateway: Gateway,
    pairing: tokio::sync::Mutex<()>,
    grants: Grants,
}

impl Assistant {
    async fn bootstrap(self: Arc<Self>, instance: Instance) -> Result<Value, Failure> {
        let _pairing = self.pairing.lock().await;
        let registration = self.gateway.resolve(&instance).await?;
        {
            let grants = self
                .grants
                .entries
                .lock()
                .map_err(|_| Failure::Unavailable)?;
            if grants.len() >= MAX_GRANTS {
                return Err(Failure::Capacity);
            }
        }
        let token = secret();
        let expiries = Instant::now() + GRANT_LIFETIME;
        let expires_at = (chrono::Utc::now() + GRANT_LIFETIME).to_rfc3339();
        let scope = Scope {
            gateway: self.gateway.clone(),
            archive: self.grants.archive.clone(),
            instance,
            registration,
            expiry: expiries,
            revoked: Arc::new(AtomicBool::new(false)),
        };
        let runtime = grant_runtime::GrantRuntime::default();
        if !self.grants.workbench.available(&scope.instance).await {
            runtime.prepare(&scope, self.grants.start_runtime).await?;
        } else {
            scope.resolve().await?;
        }
        let grant = Arc::new(Grant {
            dictation: Default::default(),
            workbench_input: Default::default(),
            peer: handoff::Peer::default(),
            progress: history::Progress::default(),
            scope,
            runtime,
            expires_at: expires_at.clone(),
        });
        {
            let mut grants = self
                .grants
                .entries
                .lock()
                .map_err(|_| Failure::Unavailable)?;
            if self.grants.closed.load(Ordering::Acquire) {
                return Err(Failure::Unavailable);
            }
            grants.insert(token.clone(), grant);
        }
        let owner = Arc::downgrade(&self);
        let expired = token.clone();
        tokio::spawn(async move {
            tokio::time::sleep_until(expiries.into()).await;
            if let Some(owner) = owner.upgrade() {
                if let Ok(mut grants) = owner.grants.entries.lock() {
                    grants.remove(&expired);
                }
            }
        });
        Ok(json!({"grant": token, "expiresAt": expires_at, "handoffVersion": HANDOFF_VERSION}))
    }

    async fn dispatch(
        self: Arc<Self>,
        headers: HeaderMap,
        request: Envelope,
    ) -> Result<Value, Failure> {
        if self.grants.closed.load(Ordering::Acquire) {
            return Err(Failure::Unavailable);
        }
        if request.version != VERSION {
            return Err(Failure::UpgradeRequired);
        }
        request.instance.validate()?;
        if request.operation == Operation::Bootstrap {
            payload::<Empty>(request.payload)?;
            if headers.contains_key(header::AUTHORIZATION) {
                return Err(Failure::InvalidRequest);
            }
            return self.bootstrap(request.instance).await;
        }
        if request.operation == Operation::Status && !headers.contains_key(header::AUTHORIZATION) {
            payload::<Empty>(request.payload)?;
            self.gateway.resolve(&request.instance).await?;
            return Ok(json!({"state": "pairingRequired"}));
        }
        let token = bearer_grant(&headers)?;
        let grant = self.grants.get(token, &request.instance)?;
        if request.operation == Operation::Revoke {
            payload::<Empty>(request.payload)?;
            self.grants.revoke(token, &grant)?;
            return Ok(json!({"state": "revoked"}));
        }
        if request.operation == Operation::WorkbenchInput {
            return self.workbench_input(&grant, request.payload).await;
        }
        if request.operation == Operation::Create {
            let create: Create = payload(request.payload.clone())?;
            if create.agent_id != AGENT_ID {
                return Err(Failure::InvalidRequest);
            }
            if grant.runtime.get().is_none() && grant.dictation.busy() {
                return Err(Failure::Conflict);
            }
            grant.retire_workbench();
            grant
                .runtime
                .prepare(&grant.scope, self.grants.start_runtime)
                .await?;
        } else if grant.runtime.get().is_none() {
            let selection = match request.operation {
                Operation::GetSnapshot => Some(payload::<Selection>(request.payload)?),
                Operation::Status => {
                    payload::<Empty>(request.payload)?;
                    None
                }
                _ => return Err(Failure::ConversationUnavailable),
            };
            return grant
                .linked_read(&request.operation, selection, &self.grants.workbench)
                .await;
        }
        // Cancellation must remain available when the editor is closing.
        if request.operation == Operation::Dictation {
            let query: dictation::Request = payload(request.payload)?;
            if query.action == dictation::Action::Cancel {
                return grant.dictation.handle(&grant.scope, query).await;
            }
            let current = grant.runtime.lock().await?;
            grant.scope.resolve().await?;
            if query.action == dictation::Action::Start {
                current.require_idle(&query.session_id).await?;
            }
            return grant.dictation.handle(&grant.scope, query).await;
        }
        let mut runtime = grant.runtime.lock().await?;
        grant.scope.resolve().await?;
        if grant.dictation.busy()
            && matches!(
                request.operation,
                Operation::ChooseWorkspace
                    | Operation::SelectModel
                    | Operation::ClearWorkspace
                    | Operation::Create
                    | Operation::Open
                    | Operation::Send
                    | Operation::PostRunInput
            )
        {
            return Err(Failure::Conflict);
        }
        let result = match request.operation {
            Operation::SelectModel => {
                let selection: model_options::Selection = payload(request.payload)?;
                runtime.select_model(&grant.scope, selection).await?;
                Ok(json!({}))
            }
            Operation::ChooseWorkspace => {
                let query: workspace::Choose = payload(request.payload)?;
                runtime.require_idle(&query.session_id).await?;
                let previous = runtime.workspace_id(&query.session_id)?;
                // A native directory chooser can stay open for minutes. Other
                // conversations and cancellation must not wait on this lock.
                drop(runtime);
                let selected = workspace::Workspace::choose(&grant.scope).await?;
                let mut current = grant.runtime.lock().await?;
                grant.scope.resolve().await?;
                if let Some(root) = selected {
                    current.require_idle(&query.session_id).await?;
                    grant.scope.authorize()?;
                    current.set_workspace(&grant.scope, &query.session_id, previous, Some(root))?;
                }
                Ok(json!({}))
            }
            Operation::ClearWorkspace => {
                let query: workspace::Clear = payload(request.payload)?;
                runtime.require_idle(&query.session_id).await?;
                grant.scope.authorize()?;
                runtime.set_workspace(
                    &grant.scope,
                    &query.session_id,
                    Some(query.workspace_id),
                    None,
                )?;
                Ok(json!({}))
            }
            Operation::Status => {
                payload::<Empty>(request.payload)?;
                runtime.verify_ready().await?;
                Ok(json!({
                    "state": "ready", "agentId": AGENT_ID, "expiresAt": grant.expires_at
                }))
            }
            Operation::GetSnapshot | Operation::Open => {
                let selection: Selection = payload(request.payload)?;
                if request.operation == Operation::Open && selection.session_id.is_none() {
                    return Err(Failure::InvalidRequest);
                }
                self.snapshot_view(&runtime, &grant, selection).await
            }
            Operation::SearchContexts => {
                self.grants
                    .search_history(&grant.scope, payload(request.payload)?)
                    .await
            }
            Operation::ReadContext => {
                self.grants
                    .read_history(&grant, payload(request.payload)?)
                    .await
            }
            Operation::Events => {
                let page: EventPage = payload(request.payload)?;
                let events = runtime
                    .events(&page.session_id, page.after.unwrap_or(-1))
                    .await?;
                if grant
                    .progress
                    .archive_events(&grant.scope, &page.session_id, &events)
                    .await
                    .is_err()
                {
                    crate::startup_diagnostic("assistant tool indexing unavailable");
                }
                Ok(events)
            }
            Operation::Create => {
                let create: Create = payload(request.payload)?;
                runtime.create(&create.agent_id).await
            }
            Operation::Send => {
                let message: SendMessage = payload(request.payload)?;
                self.grants.send(&grant, &mut runtime, message).await
            }
            Operation::PostRunInput => {
                runtime
                    .post_run_input(&grant.scope, payload(request.payload)?)
                    .await
            }
            Operation::Cancel => {
                let cancel: Cancel = payload(request.payload)?;
                runtime.cancel(&cancel.session_id, &cancel.run_key).await
            }
            Operation::Bootstrap
            | Operation::Revoke
            | Operation::Dictation
            | Operation::WorkbenchInput => Err(Failure::InvalidRequest),
        }?;
        request.operation.authorize_reply(&grant.scope)?;
        Ok(result)
    }

    /// Both snapshot operations share the same composer and history projection.
    /// Only a client requesting handoffs advertises its grant to other instances.
    async fn snapshot_view(
        &self,
        runtime: &Runtime,
        grant: &Grant,
        selection: Selection,
    ) -> Result<Value, Failure> {
        let session_id = selection.session_id.as_deref();
        let mut snapshot = runtime.snapshot(session_id).await?;
        if grant.dictation.busy() {
            suppress_input_capability(&mut snapshot);
        }
        if let Some(value) = runtime.display_preferences().await {
            snapshot["preferences"] = value;
        }
        if let Some(session) = session_id {
            if grant
                .progress
                .archive_messages(&grant.scope, session, &snapshot)
                .await
                .is_err()
            {
                crate::startup_diagnostic("assistant history indexing unavailable");
            }
        }
        if session_id.is_some() {
            if let Some(capability) = dictation::capability() {
                snapshot["dictation"] = capability;
            }
        }
        snapshot["composer"] = runtime.composer_capabilities(&grant.scope.instance).await;
        if session_id.is_some() {
            runtime
                .advertise_skills(&grant.scope, &mut snapshot["composer"])
                .await;
            runtime
                .inspections(&grant.scope)
                .await
                .advertise(&mut snapshot["composer"]);
        }
        if selection.handoff_version == Some(HANDOFF_VERSION) {
            self.grants
                .decorate(grant, session_id, &mut snapshot["composer"])?;
        }
        Ok(snapshot)
    }
}

fn single_header(headers: &HeaderMap, name: header::HeaderName) -> Option<&str> {
    let mut values = headers.get_all(name).iter();
    let value = values.next()?.to_str().ok()?;
    values.next().is_none().then_some(value)
}

fn bearer_grant(headers: &HeaderMap) -> Result<&str, Failure> {
    single_header(headers, header::AUTHORIZATION)
        .and_then(|value| value.strip_prefix("Bearer "))
        .filter(|value| !value.is_empty() && !value.contains([',', ' ', '\t']))
        .ok_or(Failure::Unauthorized)
}

fn suppress_input_capability(snapshot: &mut Value) {
    if let Some(runs) = snapshot["runs"].as_array_mut() {
        for run in runs {
            if let Some(object) = run.as_object_mut() {
                object.remove("canSubmitInput");
            }
        }
    }
}

async fn handle(
    State(assistant): State<Arc<Assistant>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    uri: Uri,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, Failure> {
    if single_header(&headers, header::HOST) != Some(assistant.host.as_str())
        || headers.contains_key(header::ORIGIN)
        || headers.contains_key(header::COOKIE)
        || headers.contains_key("sec-fetch-site")
        || uri.query().is_some()
    {
        return Err(Failure::Unauthorized);
    }
    if single_header(&headers, header::CONTENT_TYPE)
        .and_then(|value| value.split(';').next())
        .map(str::trim)
        != Some("application/json")
    {
        return Err(Failure::InvalidRequest);
    }
    let envelope: Envelope = serde_json::from_slice(&body).map_err(|_| Failure::InvalidRequest)?;
    let listener = assistant
        .host
        .parse::<SocketAddr>()
        .map_err(|_| Failure::Unavailable)?;
    let pid = envelope.instance.pid;
    let preview_bound = preview::identity_matches(&envelope.instance);
    if !preview_bound
        && !tokio::task::spawn_blocking(move || local_peer::matches(peer, listener, pid))
            .await
            .map_err(|_| Failure::Unavailable)?
    {
        return Err(Failure::Unauthorized);
    }
    let data = assistant.dispatch(headers, envelope).await?;
    Ok(reply(
        StatusCode::OK,
        json!({"version": VERSION, "ok": true, "data": data}),
    ))
}

fn secret() -> String {
    format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())
}

fn loopback_host(host: &str) -> bool {
    host == "localhost"
        || host
            .trim_matches(['[', ']'])
            .parse::<IpAddr>()
            .is_ok_and(|ip| ip.is_loopback())
}

/// The installed Windows client serves native panels on launch. Isolated
/// previews must explicitly opt in to avoid claiming a user's default profile.
fn listener_enabled(setting: Option<&std::ffi::OsStr>, isolated: bool) -> bool {
    match setting {
        Some(value) => value == "1",
        None => !isolated,
    }
}

pub fn start(
    app: &tauri::AppHandle,
    fit: fn(&tauri::WebviewWindow),
    local_workbench: impl Fn() -> Option<u16> + Send + Sync + 'static,
) {
    use tauri::Manager;
    if !listener_enabled(
        std::env::var_os("DCC_BUDDY_EMBEDDED_ASSISTANT").as_deref(),
        std::env::var("DCC_MCP_DESKTOP_ISOLATED").as_deref() == Ok("1"),
    ) {
        return;
    }
    let owner = Arc::new(lifetime::ListenerOwner::default());
    if !app.manage(owner.clone()) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let running = Arc::clone(&owner);
        if let Err(error) = listen(
            move |assistant| {
                assistant.grants.workbench.publish(local_workbench);
                preview::start(app, assistant, fit);
            },
            None,
            running,
            crate::resolve_cuemesh_home(),
        )
        .await
        {
            owner.shutdown();
            eprintln!("Embedded DCC Buddy listener did not start: {error}");
        }
    });
}

/// Retire only this process's broker and grants before Tauri tears down its runtime.
pub fn shutdown<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    use tauri::Manager;
    if let Some(owner) = app.try_state::<Arc<lifetime::ListenerOwner>>() {
        owner.shutdown();
        crate::startup_diagnostic("embedded assistant listener withdrawn");
    }
}

/// Use the installed Gateway and the same scoped grants without creating a Tauri window.
pub async fn serve_standalone(owner: Option<u32>) -> Result<(), String> {
    let shutdown = sidecarkit::ShutdownSignal::new();
    let _watchdog = owner.map(|pid| sidecarkit::OwnerWatchdog::watch_pid(pid, shutdown.clone()));
    let idle = sidecarkit::IdleReaper::start(Duration::from_secs(120), shutdown.clone());
    let owner = Arc::new(lifetime::ListenerOwner::default());
    let running = Arc::clone(&owner);
    let result = listen(
        |_| {},
        Some((idle, shutdown)),
        running,
        crate::resolve_cuemesh_home(),
    )
    .await;
    owner.shutdown();
    result
}

/// Bound the time Axum is given to drain in-flight requests. Discovery is
/// withdrawn before this wait, so a replacement broker can publish at once.
const DRAIN_TIMEOUT: Duration = Duration::from_secs(5);

async fn drain_deadline(retired: tokio::sync::oneshot::Receiver<()>, limit: Duration) {
    let _ = retired.await;
    tokio::time::sleep(limit).await;
}

async fn listen(
    open_preview: impl FnOnce(Arc<Assistant>),
    lifetime: Option<(sidecarkit::IdleReaper, sidecarkit::ShutdownSignal)>,
    owner: Arc<lifetime::ListenerOwner>,
    home: std::path::PathBuf,
) -> Result<(), String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| e.to_string())?;
    let host = listener
        .local_addr()
        .map_err(|e| e.to_string())?
        .to_string();
    let port = crate::configured_gateway_port()?;
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(2))
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())?;
    let path = home.join("context").join("embedded-v1.sqlite3");
    let archive = tokio::task::spawn_blocking(move || ContextIndex::open(&path))
        .await
        .map_err(|_| "Assistant index worker failed".to_owned())?
        .map_err(|_| "Unable to open the private Assistant context index".to_owned())?;
    let assistant = Arc::new(Assistant {
        host: host.clone(),
        gateway: Gateway {
            client,
            base: format!("http://127.0.0.1:{port}"),
        },
        pairing: tokio::sync::Mutex::new(()),
        grants: Grants::new(archive),
    });
    let mut native = Router::new()
        .route(ROUTE, post(handle))
        .layer(DefaultBodyLimit::max(composer::MAX_COMPOSER_REQUEST))
        .with_state(Arc::clone(&assistant));
    if let Some((timer, _)) = &lifetime {
        let activity = timer.touch_handle();
        native = native.layer(axum::middleware::map_response(move |response: Response| {
            if response.status().is_success() {
                activity.touch();
            }
            std::future::ready(response)
        }));
    }
    let dir = home.join("run");
    let prepared = match discovery::prepare(&dir, &host).await {
        Ok(prepared) => prepared,
        Err(error) => {
            // A malformed descriptor must not prevent the native preview from
            // starting: it dispatches directly to its own grant. Keep the bad
            // descriptor untouched, report the failure, and start the preview.
            crate::startup_diagnostic(&format!("Cannot prepare local Assistant endpoint: {error}"));
            open_preview(assistant);
            return Err(format!("Cannot prepare local Assistant endpoint: {error}"));
        }
    };
    let listening = prepared.is_some();
    if !owner
        .publish(prepared, &assistant)
        .map_err(|error| format!("Cannot publish local Assistant endpoint: {error}"))?
    {
        return Ok(());
    }
    if !listening {
        crate::startup_diagnostic("existing assistant listener retained");
        // The native Desktop preview dispatches directly to its own grant.
        // A different broker may already own discovery for the DCC panels.
        open_preview(Arc::clone(&assistant));
        if lifetime.is_some() {
            // A second standalone executable yields immediately. Only Desktop
            // waits to succeed the current per-profile owner.
            return Ok(());
        }
        let Some(next) = discovery::wait_for_turn(&dir, &host, &owner.stop, Duration::from_secs(2))
            .await
            .map_err(|error| format!("Cannot claim local Assistant endpoint: {error}"))?
        else {
            return Ok(());
        };
        if !owner
            .publish(Some(next), &assistant)
            .map_err(|error| format!("Cannot publish local Assistant endpoint: {error}"))?
        {
            return Ok(());
        }
    } else {
        open_preview(assistant);
    }
    // Only successful native requests count as activity. Start the optional
    // panel loader once this broker actually owns the published endpoint.
    let router = native.merge(panel_assets::router(host));
    crate::startup_diagnostic("embedded assistant listener ready");
    // Retire discovery and grants as soon as the shutdown signal fires, before
    // Axum waits for in-flight requests. Otherwise a replacement broker sees
    // the old lock and exits without publishing its own endpoint while drain
    // waits indefinitely on a Core call. Keep the drain time-bounded.
    let stop = owner.stop.clone();
    let retiring = Arc::clone(&owner);
    let (retired, draining) = tokio::sync::oneshot::channel();
    let serve = axum::serve(
        listener,
        router.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(async move {
        match lifetime {
            Some((_timer, shutdown)) => {
                shutdown.wait().await;
            }
            None => stop.notified().await,
        }
        // Withdraw discovery and close grants before Axum drains.
        retiring.shutdown();
        let _ = retired.send(());
    });
    // A healthy listener has no deadline. Only bound the final drain.
    tokio::select! {
        result = serve => result.map_err(|e| e.to_string()),
        _ = drain_deadline(draining, DRAIN_TIMEOUT) => {
            crate::startup_diagnostic("assistant request drain timed out");
            Ok(())
        }
    }
}
