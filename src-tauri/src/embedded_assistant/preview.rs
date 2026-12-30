//! Opt-in native WebView2 host for the reviewed portable Assistant.

use std::{
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};

use super::preview_activity::PendingTurn;
use super::preview_assets::{mime, PreviewAssets};
use super::preview_input::{current_session, InputScope, ModelScope, WebInput, WorkbenchInput};
use axum::http::{header, HeaderMap, HeaderValue, Method, Request, Response, StatusCode};
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{
    ipc::Invoke, webview::NewWindowResponse, AppHandle, Builder, Manager, Url, WebviewUrl,
    WebviewWindowBuilder, WindowEvent, Wry,
};
use tokio::sync::Mutex;
use uuid::Uuid;

use super::{
    Assistant, Envelope, Failure, Instance, Operation, AGENT_ID, HANDOFF_VERSION, VERSION,
};

const LABEL: &str = "assistant-preview";
const SCHEME: &str = "dcc-assistant-preview";
const ORIGIN: &str = "https://dcc-assistant-preview.localhost";
const ZIP_ENV: &str = "DCC_BUDDY_ASSISTANT_PREVIEW_ZIP";
const TYPE_ENV: &str = "DCC_BUDDY_ASSISTANT_PREVIEW_DCC_TYPE";
const INSTANCE_ENV: &str = "DCC_BUDDY_ASSISTANT_PREVIEW_INSTANCE_ID";
const PID_ENV: &str = "DCC_BUDDY_ASSISTANT_PREVIEW_PID";
const MAX_RPC_BYTES: usize = super::composer::MAX_COMPOSER_REQUEST;
const CSP: &str = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data: blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; frame-src http://127.0.0.1:*";
type ProtocolResponse = Response<Vec<u8>>;

pub fn register(builder: Builder<Wry>) -> Builder<Wry> {
    builder.register_asynchronous_uri_scheme_protocol(SCHEME, |context, request, responder| {
        if context.webview_label() != LABEL || !preview_uri(request.uri()) {
            responder.respond(response(StatusCode::FORBIDDEN, "text/plain", Vec::new()));
            return;
        }
        let Some(preview) = context.app_handle().try_state::<Arc<Preview>>() else {
            responder.respond(response(StatusCode::NOT_FOUND, "text/plain", Vec::new()));
            return;
        };
        let preview = Arc::clone(preview.inner());
        tauri::async_runtime::spawn(async move {
            responder.respond(preview.handle(request).await);
        });
    })
}

/// The embedded preview is an explicit, process-owned bridge. It can connect
/// from Desktop's WebView child instead of the DCC process, but only when all
/// four preview identity values are present and match the envelope exactly.
pub(super) fn identity_matches(instance: &super::Instance) -> bool {
    identity_matches_values(
        instance,
        std::env::var_os(ZIP_ENV)
            .and_then(|value| value.into_string().ok())
            .as_deref(),
        std::env::var_os(TYPE_ENV)
            .and_then(|value| value.into_string().ok())
            .as_deref(),
        std::env::var_os(INSTANCE_ENV)
            .and_then(|value| value.into_string().ok())
            .as_deref(),
        std::env::var_os(PID_ENV)
            .and_then(|value| value.into_string().ok())
            .as_deref(),
    )
}

fn identity_matches_values(
    instance: &super::Instance,
    zip: Option<&str>,
    dcc_type: Option<&str>,
    instance_id: Option<&str>,
    pid: Option<&str>,
) -> bool {
    let Some(instance_id) = instance_id.and_then(|value| uuid::Uuid::parse_str(value).ok()) else {
        return false;
    };
    let Some(pid) = pid.and_then(|value| value.parse::<u32>().ok()) else {
        return false;
    };
    zip.is_some_and(|value| !value.is_empty())
        && dcc_type == Some(instance.dcc_type.as_str())
        && instance.instance_id == instance_id
        && instance.pid == pid
}

// The preview label is omitted from Desktop's capability allowlist. Block app
// commands as well, since unscoped Tauri app commands can otherwise be invoked.
pub fn restrict_invoke(
    handler: impl Fn(Invoke<Wry>) -> bool + Send + Sync + 'static,
) -> impl Fn(Invoke<Wry>) -> bool + Send + Sync + 'static {
    move |invoke| {
        if invoke.message.webview().label() == LABEL {
            invoke
                .resolver
                .reject("Native invoke is disabled in the Assistant preview");
            return true;
        }
        handler(invoke)
    }
}

pub(super) fn start(app: AppHandle, assistant: Arc<Assistant>, fit: fn(&tauri::WebviewWindow)) {
    let Some(path) = std::env::var_os(ZIP_ENV).filter(|path| !path.is_empty()) else {
        crate::startup_diagnostic("Assistant preview ZIP is not configured");
        return;
    };
    tauri::async_runtime::spawn_blocking(move || {
        match open_window(&app, assistant, Path::new(&path), fit) {
            Ok(()) => crate::startup_diagnostic("Assistant preview window ready"),
            Err(error) => {
                crate::startup_diagnostic(&format!("Assistant preview failed: {error}"));
                eprintln!("DCC Buddy preview: {error}");
            }
        }
    });
}

fn open_window(
    app: &AppHandle,
    assistant: Arc<Assistant>,
    path: &Path,
    fit: fn(&tauri::WebviewWindow),
) -> Result<(), String> {
    let instance = Instance {
        dcc_type: std::env::var(TYPE_ENV).unwrap_or_else(|_| "maya".into()),
        instance_id: read_env(INSTANCE_ENV)?,
        pid: read_env(PID_ENV)?,
    };
    instance
        .validate()
        .map_err(|_| "Invalid preview DCC identity".to_string())?;
    let snapshot = PreviewAssets::open_snapshot(path)?;
    drop(snapshot.zip);
    let preview = Arc::new(Preview {
        instance,
        assistant,
        assets: snapshot.assets,
        web_sha256: snapshot.sha256,
        closed: AtomicBool::new(false),
        session: Mutex::new(PreviewSession::default()),
    });
    let url = Url::parse(&format!("{SCHEME}://localhost/")).map_err(|error| error.to_string())?;
    if !app.manage(Arc::clone(&preview)) {
        return Err("The preview window has already been configured".into());
    }
    let builder = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::CustomProtocol(url))
        .disable_drag_drop_handler()
        .use_https_scheme(true)
        .devtools(false)
        .title("DCC Buddy Preview")
        .inner_size(520.0, 720.0)
        .visible(false)
        .on_navigation(|url| {
            url.path() == "/"
                && url.fragment().is_none()
                && url.as_str().parse().is_ok_and(|uri| preview_uri(&uri))
        })
        .on_new_window(|_, _| NewWindowResponse::Deny);
    #[cfg(windows)]
    let builder = if let Some(args) = app
        .config()
        .app
        .windows
        .iter()
        .find(|win| win.label == "main")
        .and_then(|win| win.additional_browser_args.as_deref())
    {
        builder.additional_browser_args(args)
    } else {
        builder
    };
    let window = builder.build();
    let window = window
        .inspect_err(|_| preview.closed.store(true, Ordering::Release))
        .map_err(|error| error.to_string())?;
    fit(&window);
    let preview_window = window.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::Destroyed => {
            preview.closed.store(true, Ordering::Release);
            let preview = Arc::clone(&preview);
            tauri::async_runtime::spawn(async move {
                preview.revoke().await;
            });
        }
        WindowEvent::ScaleFactorChanged { .. } => {
            let window = preview_window.clone();
            let _ = preview_window.run_on_main_thread(move || fit(&window));
        }
        _ => {}
    });
    window.show().map_err(|error| error.to_string())
}

fn read_env<T: std::str::FromStr>(name: &str) -> Result<T, String> {
    std::env::var(name)
        .ok()
        .and_then(|value| value.parse().ok())
        .ok_or_else(|| format!("Set {name} to the exact registered host value"))
}

fn preview_uri(uri: &axum::http::Uri) -> bool {
    matches!(
        (
            uri.scheme_str(),
            uri.authority().map(|authority| authority.as_str())
        ),
        (Some("https"), Some("dcc-assistant-preview.localhost"))
            | (Some(SCHEME), Some("localhost"))
    ) && uri.query().is_none()
}

struct Preview {
    instance: Instance,
    assistant: Arc<Assistant>,
    assets: PreviewAssets,
    web_sha256: String,
    closed: AtomicBool,
    session: Mutex<PreviewSession>,
}

#[derive(Default)]
struct PreviewSession {
    authorization: Option<HeaderValue>,
    selected: Option<String>,
    pending: Option<PendingTurn>,
    input: Option<InputScope>,
    models: Option<ModelScope>,
    idle_cursor: Option<(String, i64)>,
}

impl PreviewSession {
    fn headers(&self) -> HeaderMap {
        let mut headers = HeaderMap::new();
        if let Some(authorization) = &self.authorization {
            headers.insert(header::AUTHORIZATION, authorization.clone());
        }
        headers
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProgressRead {
    session_id: String,
    run_key: String,
    #[serde(default)]
    attempt: Option<u64>,
}

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Intent {
    SelectModel(super::model_options::Selection),
    PostRunInput {
        request: WebInput,
    },
    WorkbenchInput {
        request: WorkbenchInput,
    },
    Dictation {
        action: String,
        recording_id: String,
        session_id: String,
        #[serde(default)]
        language: Option<String>,
    },
    ChooseWorkspace {
        session_id: String,
    },
    ClearWorkspace {
        session_id: String,
        workspace_id: Uuid,
    },
    OpenSession {
        session_id: String,
    },
    CreateSession {
        agent_id: String,
    },
    Send {
        session_id: String,
        text: String,
        #[serde(default)]
        context: Option<Value>,
        #[serde(default)]
        mode: Option<String>,
    },
    Cancel {
        session_id: String,
        run_key: String,
    },
}

impl Preview {
    async fn revoke(&self) {
        let mut session = self.session.lock().await;
        if session.authorization.is_some() {
            let _ = self.call(&session, Operation::Revoke, json!({})).await;
            *session = PreviewSession::default();
        }
    }

    async fn handle(&self, request: Request<Vec<u8>>) -> ProtocolResponse {
        if self.closed.load(Ordering::Acquire) {
            return response(StatusCode::GONE, "text/plain", Vec::new());
        }
        if request.method() == Method::GET {
            return match request.uri().path() {
                "/" => response(StatusCode::OK, "text/html; charset=utf-8", self.document()),
                "/mount.js" => response(
                    StatusCode::OK,
                    "text/javascript; charset=utf-8",
                    MOUNT.as_bytes().to_vec(),
                ),
                path => self.assets.files.get(path).map_or_else(
                    || response(StatusCode::NOT_FOUND, "text/plain", Vec::new()),
                    |asset| {
                        let Some(mime) = mime(path) else {
                            return response(StatusCode::NOT_FOUND, "text/plain", Vec::new());
                        };
                        response(StatusCode::OK, mime, asset.clone())
                    },
                ),
            };
        }
        if !valid_rpc(&request) {
            return response(StatusCode::FORBIDDEN, "text/plain", Vec::new());
        }
        let mut session = self.session.lock().await;
        if self.closed.load(Ordering::Acquire) {
            return response(StatusCode::GONE, "text/plain", Vec::new());
        }
        let result = match request.uri().path() {
            "/connect" => self.connect(&mut session).await,
            "/read" => self.read(&mut session).await,
            "/progress" => match serde_json::from_slice(request.body()) {
                Ok(query) => self.progress(&mut session, query).await,
                Err(_) => Err(Failure::InvalidRequest),
            },
            "/dispatch" => match serde_json::from_slice(request.body()) {
                Ok(intent @ Intent::WorkbenchInput { .. }) => {
                    if super::single_header(request.headers(), header::ORIGIN) != Some(ORIGIN) {
                        return response(StatusCode::FORBIDDEN, "text/plain", Vec::new());
                    }
                    if session.selected.is_some() || session.pending.is_some() {
                        return json_response(
                            StatusCode::CONFLICT,
                            json!({"error":preview_error(Failure::Conflict)}),
                        );
                    }
                    // The picker can stay open for minutes. Let close, revoke and
                    // a portable-session transition proceed while native input waits.
                    let mut sender = PreviewSession {
                        authorization: session.authorization.clone(),
                        ..Default::default()
                    };
                    drop(session);
                    let result = self.dispatch(&mut sender, intent).await;
                    let frame = self
                        .bound_grant(&sender)
                        .ok()
                        .and_then(|g| g.workbench_frame());
                    session = self.session.lock().await;
                    if session.authorization != sender.authorization
                        || session.selected.is_some()
                        || session.pending.is_some()
                        || (result.is_ok() && !frame.is_some_and(|current| current.current()))
                    {
                        return json_response(
                            StatusCode::CONFLICT,
                            json!({"error":preview_error(Failure::Conflict)}),
                        );
                    }
                    result
                }
                Ok(intent) => self.dispatch(&mut session, intent).await,
                Err(_) => Err(Failure::InvalidRequest),
            },
            _ => return response(StatusCode::NOT_FOUND, "text/plain", Vec::new()),
        };
        if self.closed.load(Ordering::Acquire) {
            return response(StatusCode::GONE, "text/plain", Vec::new());
        }
        match result {
            Ok(data) => json_response(StatusCode::OK, data),
            Err(error) => {
                session.models = None;
                if matches!(error, Failure::Unauthorized | Failure::Expired) {
                    *session = PreviewSession::default();
                }
                let status = match error {
                    Failure::Conflict => StatusCode::CONFLICT,
                    _ => StatusCode::BAD_REQUEST,
                };
                json_response(status, json!({"error": preview_error(error)}))
            }
        }
    }

    fn document(&self) -> Vec<u8> {
        // Instance validation limits the surface to known DCCs. The CSS path comes
        // from the compiled asset pin and is validated before serving any page.
        let css = &self.assets.css;
        format!(
            r#"<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>DCC Buddy Preview</title><link rel="stylesheet" href="/{css}">
<script type="module" src="/mount.js"></script></head>
<body><header id="preview-connection"><button id="preview-connect" type="button">Connect</button>
<span id="preview-status" role="status"></span></header>
<main id="root" data-instance-id="{}" data-surface="{}"></main></body></html>"#,
            self.instance.instance_id, self.instance.dcc_type
        )
        .into_bytes()
    }

    fn bound_grant(&self, session: &PreviewSession) -> Result<Arc<super::Grant>, Failure> {
        let headers = session.headers();
        self.assistant
            .grants
            .get(super::bearer_grant(&headers)?, &self.instance)
    }

    async fn call(
        &self,
        session: &PreviewSession,
        operation: Operation,
        payload: Value,
    ) -> Result<Value, Failure> {
        Arc::clone(&self.assistant)
            .dispatch(
                session.headers(),
                Envelope {
                    version: VERSION,
                    instance: self.instance.clone(),
                    operation,
                    payload,
                },
            )
            .await
    }

    async fn connect(&self, session: &mut PreviewSession) -> Result<Value, Failure> {
        session.models = None;
        if session.authorization.is_some() {
            // Validate the retained grant before reporting success. A stale
            // grant must not clear a visible read failure; preserve it so a
            // temporary registration outage can recover.
            self.call(session, Operation::Status, json!({})).await?;
        } else {
            let reply = self.call(session, Operation::Bootstrap, json!({})).await?;
            let grant = reply["grant"]
                .as_str()
                .ok_or(Failure::RuntimeIncompatible)?;
            let mut authorization = HeaderValue::from_str(&format!("Bearer {grant}"))
                .map_err(|_| Failure::RuntimeIncompatible)?;
            authorization.set_sensitive(true);
            session.authorization = Some(authorization);
        }
        // Bootstrap credentials end here. The protocol returns view data only.
        Ok(Value::Null)
    }

    async fn read(&self, session: &mut PreviewSession) -> Result<Value, Failure> {
        // Only a successful full snapshot may re-enable follow-ups and model changes.
        session.input = None;
        session.models = None;
        let instance_id = self.instance.instance_id;
        if session.authorization.is_none() {
            return Ok(json!({"instanceId": instance_id, "connected": false,
                "sessions": [], "messages": [], "canSend": false, "canCancel": false, "canCreate": false}));
        }
        let snapshot = self
            .call(
                session,
                Operation::GetSnapshot,
                json!({"sessionId": session.selected, "handoffVersion": HANDOFF_VERSION}),
            )
            .await?;
        let run = &snapshot["runs"][0];
        let selected = current_session(session.selected.as_deref(), &snapshot);
        if selected != session.selected.as_deref()
            || (selected.is_none() && !snapshot["sessionId"].is_null())
            || (!run.is_null() && run["sessionId"] != snapshot["sessionId"])
        {
            return Err(Failure::ConversationUnavailable);
        }
        let active = matches!(
            run["status"].as_str(),
            Some("queued" | "running" | "cancel_requested" | "retry_wait")
        );
        let mut view = json!({
            "instanceId": instance_id,
            "connected": true,
            "agent": snapshot["agent"],
            "sessions": snapshot["sessions"],
            "sessionId": snapshot["sessionId"],
            "messages": snapshot["messages"],
            "composer": snapshot["composer"],
            "workspace": snapshot["workspace"],
            "preferences": snapshot["preferences"],
            "workbench": snapshot["workbench"],
            "canCreate": !active,
            "canSend": session.selected.is_some() && !active,
            "canCancel": active && run["status"] != "cancel_requested",
        });
        if selected.is_some() {
            if let Some(capability) = snapshot.get("dictation") {
                view["dictation"] = capability.clone();
            }
            if snapshot.get("modelSelection").is_some() {
                let grant = self.bound_grant(session)?;
                session.models = ModelScope::project(&grant.scope, selected, &snapshot, &mut view)
                    .filter(|_| !grant.dictation.busy());
            }
        }
        if !active {
            session.idle_cursor = session.selected.clone().zip(snapshot["after"].as_i64());
            let previous = session.pending.take();
            if previous
                .as_ref()
                .is_some_and(|turn| turn.just_finished(run))
            {
                view["outcome"] = json!("success");
            }
            if run["status"] == "failed" {
                view["notice"] = json!({"kind": "error", "text": "The Assistant run failed. Check the local Claude Code runtime."});
            }
            return Ok(view);
        }
        let key = run["runKey"].as_str().ok_or(Failure::RuntimeIncompatible)?;
        let after = session
            .pending
            .as_ref()
            .filter(|turn| turn.key == key)
            .map_or(-1, |turn| turn.after);
        let page = self
            .call(
                session,
                Operation::Events,
                json!({"sessionId": session.selected, "after": after}),
            )
            .await?;
        let user = snapshot["messages"]
            .as_array()
            .and_then(|rows| rows.iter().rev().find(|row| row["role"] == "user"));
        if session.pending.as_ref().is_none_or(|turn| turn.key != key) {
            session.pending = Some(PendingTurn::new(key, String::new()));
        }
        let watermark = snapshot["after"]
            .as_i64()
            .ok_or(Failure::RuntimeIncompatible)?;
        let turn = session
            .pending
            .as_mut()
            .ok_or(Failure::RuntimeIncompatible)?;
        view["pending"] = turn.read(run, &page, watermark, user)?;
        if turn.input_ready {
            session.input =
                InputScope::from_snapshot(session.selected.as_deref(), &snapshot, &view);
        }
        if session.input.is_some() {
            view["canSubmitInput"] = json!(true);
        }
        Ok(view)
    }

    async fn progress(
        &self,
        session: &mut PreviewSession,
        query: ProgressRead,
    ) -> Result<Value, Failure> {
        session.input = None;
        session.models = None;
        self.require_selected(session, &query.session_id)?;
        let Some(turn) = session
            .pending
            .as_ref()
            .filter(|turn| turn.key == query.run_key)
        else {
            return Ok(Value::Null);
        };
        let page = self
            .call(
                session,
                Operation::Events,
                json!({"sessionId": query.session_id, "after": turn.after}),
            )
            .await?;
        let turn = session
            .pending
            .as_mut()
            .ok_or(Failure::ConversationUnavailable)?;
        turn.progress(
            self.instance.instance_id,
            &query.session_id,
            query.attempt,
            &page,
        )
    }

    async fn dispatch(
        &self,
        session: &mut PreviewSession,
        intent: Intent,
    ) -> Result<Value, Failure> {
        if session.authorization.is_none() {
            return Err(Failure::Unauthorized);
        }
        let input = session.input.take();
        let models = session.models.take();
        match intent {
            Intent::WorkbenchInput { request } => {
                let payload = request.payload(
                    session.selected.as_deref(),
                    session.pending.is_some(),
                    &self.web_sha256,
                )?;
                return self.call(session, Operation::WorkbenchInput, payload).await;
            }
            Intent::SelectModel(selection) => {
                self.require_selected(session, &selection.session_id)?;
                if session.pending.is_some() {
                    return Err(Failure::Conflict);
                }
                let grant = self.bound_grant(session)?;
                let payload = models.ok_or(Failure::Conflict)?.payload(
                    &grant.scope,
                    session.selected.as_deref(),
                    selection,
                )?;
                self.call(session, Operation::SelectModel, payload).await?;
            }
            Intent::PostRunInput { request } => {
                let payload = input
                    .ok_or(Failure::Conflict)?
                    .payload(session.selected.as_deref(), request)?;
                return self.call(session, Operation::PostRunInput, payload).await;
            }
            Intent::Dictation {
                action,
                session_id,
                recording_id,
                language,
            } => {
                self.require_selected(session, &session_id)?;
                let mut payload =
                    json!({"sessionId":session_id,"action":action,"recordingId":recording_id});
                if let Some(lang) = language {
                    payload["language"] = json!(lang);
                }
                return self.call(session, Operation::Dictation, payload).await;
            }
            Intent::ChooseWorkspace { session_id } => {
                self.require_selected(session, &session_id)?;
                self.call(
                    session,
                    Operation::ChooseWorkspace,
                    json!({"sessionId":session_id}),
                )
                .await?;
            }
            Intent::ClearWorkspace {
                session_id,
                workspace_id,
            } => {
                self.require_selected(session, &session_id)?;
                self.call(
                    session,
                    Operation::ClearWorkspace,
                    json!({"sessionId":session_id,"workspaceId":workspace_id}),
                )
                .await?;
            }
            Intent::OpenSession { session_id } => {
                self.call(session, Operation::Open, json!({"sessionId": session_id}))
                    .await?;
                session.selected = Some(session_id);
                session.pending = None;
                session.idle_cursor = None;
            }
            Intent::CreateSession { agent_id } => {
                if agent_id != AGENT_ID {
                    return Err(Failure::InvalidRequest);
                }
                let reply = self
                    .call(session, Operation::Create, json!({"agentId": agent_id}))
                    .await?;
                session.selected = Some(
                    reply["sessionId"]
                        .as_str()
                        .ok_or(Failure::RuntimeIncompatible)?
                        .to_owned(),
                );
                session.pending = None;
            }
            Intent::Send {
                session_id,
                text,
                context,
                mode,
            } => {
                self.require_selected(session, &session_id)?;
                let has_project = context
                    .as_ref()
                    .is_some_and(|v| v.get("workspaceId").is_some());
                if !matches!(
                    (mode.as_deref(), has_project),
                    (None, false) | (Some("coding"), true)
                ) {
                    return Err(Failure::InvalidRequest);
                }
                let reply = self
                    .call(
                        session,
                        Operation::Send,
                        json!({
                            "sessionId": session_id, "text": text, "requestId": Uuid::new_v4(),
                            "context": context
                        }),
                    )
                    .await?;
                if reply["status"] == "delivered" && reply["handoffId"].is_string() {
                    session.pending = None;
                    return Ok(Value::Null);
                }
                let key = reply["runKey"]
                    .as_str()
                    .ok_or(Failure::RuntimeIncompatible)?;
                let mut next = PendingTurn::new(key, text);
                next.after = session
                    .idle_cursor
                    .take()
                    .filter(|(id, _)| *id == session_id)
                    .map_or(-1, |(_, after)| after);
                session.pending = Some(next);
            }
            Intent::Cancel {
                session_id,
                run_key,
            } => {
                self.require_selected(session, &session_id)?;
                if session
                    .pending
                    .as_ref()
                    .is_none_or(|turn| turn.key != run_key)
                {
                    return Err(Failure::ConversationUnavailable);
                }
                self.call(
                    session,
                    Operation::Cancel,
                    json!({"sessionId": session_id, "runKey": run_key}),
                )
                .await?;
                if let Some(turn) = session.pending.as_mut() {
                    turn.cancel();
                }
            }
        }
        Ok(Value::Null)
    }

    fn require_selected(&self, session: &PreviewSession, id: &str) -> Result<(), Failure> {
        (session.selected.as_deref() == Some(id))
            .then_some(())
            .ok_or(Failure::ConversationUnavailable)
    }
}

fn valid_rpc(request: &Request<Vec<u8>>) -> bool {
    let origin = request.headers().get(header::ORIGIN);
    request.method() == Method::POST
        && request.body().len() <= MAX_RPC_BYTES
        && request
            .headers()
            .get("x-dcc-assistant-preview")
            .is_some_and(|value| value == "1")
        && request
            .headers()
            .get(header::CONTENT_TYPE)
            .is_some_and(|value| value == "application/json")
        && origin.is_none_or(|origin| origin == ORIGIN)
}

fn preview_error(error: Failure) -> &'static str {
    match error {
        Failure::Expired | Failure::Unauthorized => "Connect again to renew the preview grant.",
        Failure::InstanceUnavailable => "The selected DCC process is no longer registered.",
        Failure::GatewayUnavailable => {
            "Start Desktop's local DCC-MCP Gateway and register the selected process."
        }
        Failure::RuntimeMissing => "Install and sign in to Claude Code.",
        Failure::RuntimeIncompatible | Failure::UpgradeRequired => super::RUNTIME_HELP,
        _ => "The scoped Assistant operation could not complete.",
    }
}

fn json_response(status: StatusCode, value: Value) -> ProtocolResponse {
    response(status, "application/json", value.to_string().into_bytes())
}

fn response(status: StatusCode, mime: &'static str, body: Vec<u8>) -> ProtocolResponse {
    let mut response = Response::new(body);
    *response.status_mut() = status;
    response.headers_mut().extend([
        (header::CONTENT_TYPE, HeaderValue::from_static(mime)),
        (
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static(CSP),
        ),
        (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
        (
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        ),
        (
            header::REFERRER_POLICY,
            HeaderValue::from_static("no-referrer"),
        ),
    ]);
    response
}

const MOUNT: &str = r#"
import { mountHostAssistant } from './host.js';

const root = document.getElementById('root');
const connection = document.getElementById('preview-connection');
const connect = document.getElementById('preview-connect');
const status = document.getElementById('preview-status');

async function request(path, data = {}) {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-DCC-Assistant-Preview': '1' },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!response.ok) {
    throw Object.assign(new Error(result.error ?? 'Assistant preview unavailable.'), {status: response.status});
  }
  return result;
}

async function connectLocal() {
  connect.disabled = true;
  status.textContent = 'Connecting to the selected local instance…';
  try {
    await request('/connect');
    status.textContent = '';
  } catch (error) {
    status.textContent = error.message;
  } finally {
    connect.disabled = false;
  }
}
connect.addEventListener('click', connectLocal);
void connectLocal();

const dispose = mountHostAssistant(root, root.dataset.instanceId, {
  selectModel: (sessionId, modelId, expectedModelId) =>
    request('/dispatch', {type: 'selectModel', sessionId, modelId, expectedModelId}),
  postRunInput: input => request('/dispatch', {type: 'postRunInput', request: input}),
  workbenchInput: wire => {
    // The pinned parent validates message origin, source and frame identity.
    // Only the two interactive operations consume an active user gesture.
    if (window.top !== window) throw new Error('Top-level preview required');
    if (wire?.action === 'pickFolder' || wire?.action === 'start') {
      const frame = document.activeElement;
      if (!(frame instanceof HTMLIFrameElement) || !document.hasFocus() ||
          document.visibilityState !== 'visible' || navigator.userActivation?.isActive !== true ||
          new URL(frame.src).origin !== 'http://127.0.0.1:' + wire.port) {
        throw new Error('Activate the linked workbench first');
      }
    }
    return request('/dispatch', {type: 'workbenchInput', request: wire});
  },
  dictation: async intent => {
    if (intent?.type !== 'dictation') throw new Error('Invalid dictation request');
    return request('/dispatch', intent);
  },
  chooseWorkspace: sessionId => request('/dispatch', {type:'chooseWorkspace',sessionId}),
  clearWorkspace: (sessionId, workspaceId) => request('/dispatch', {type:'clearWorkspace',sessionId,workspaceId}),
  progressAttempts: true,
  readProgress: (sessionId, runKey, attempt) => request('/progress', {sessionId, runKey, attempt}),
  async read() {
    try {
      const view = await request('/read');
      connection.hidden = view.connected;
      return view;
    } catch (error) {
      connection.hidden = false;
      status.textContent = error.message;
      throw error;
    }
  },
  async dispatch(intent) {
    if (intent?.type === 'workbenchInput') throw new Error('Use the linked workbench input');
    if (intent?.type === 'selectModel') throw new Error('Use the session model selector');
    await request('/dispatch', intent);
  },
}, { surface: root.dataset.surface });
window.addEventListener('pagehide', dispose, { once: true });
"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_identity_bypass_requires_all_exact_bound_values() {
        let id = Uuid::new_v4();
        let instance = Instance {
            dcc_type: "maya".into(),
            instance_id: id,
            pid: 105,
        };
        let id = id.to_string();
        assert!(identity_matches_values(
            &instance,
            Some("preview.zip"),
            Some("maya"),
            Some(&id),
            Some("105")
        ));
        assert!(!identity_matches_values(
            &instance,
            Some("preview.zip"),
            Some("maya"),
            Some(&id),
            Some("106")
        ));
        assert!(!identity_matches_values(
            &instance,
            None,
            Some("maya"),
            Some(&id),
            Some("105")
        ));
    }
    use std::time::{Duration, Instant};

    use axum::{routing::get, Json, Router};
    use tokio::net::TcpListener;

    use super::super::{
        gateway::{Gateway, Scope},
        runtime::Runtime,
        Grant, Grants,
    };

    fn local_request(method: Method, path: &str, data: Value) -> Request<Vec<u8>> {
        Request::builder()
            .method(method)
            .uri(format!("{SCHEME}://localhost{path}"))
            .header(header::ORIGIN, ORIGIN)
            .header(header::CONTENT_TYPE, "application/json")
            .header("x-dcc-assistant-preview", "1")
            .body(data.to_string().into_bytes())
            .unwrap()
    }

    #[test]
    fn preview_distinguishes_a_missing_runner_from_an_incompatible_runtime() {
        assert!(preview_error(Failure::RuntimeMissing).contains("Claude Code"));
        for failure in [Failure::RuntimeIncompatible, Failure::UpgradeRequired] {
            let help = preview_error(failure);
            assert!(help.contains("Update DCC Buddy"));
            assert!(help.contains("API v1"));
        }
    }

    #[test]
    fn model_intent_accepts_only_the_three_conversation_fields() {
        let request = json!({"type":"selectModel","sessionId":"s",
            "modelId":"hy-eval/hy4-flash","expectedModelId":"@default"});
        assert!(matches!(
            serde_json::from_value::<Intent>(request.clone()),
            Ok(Intent::SelectModel(_))
        ));
        for key in [
            "instanceId",
            "pid",
            "dccType",
            "grant",
            "agentId",
            "provider",
            "global",
            "method",
            "path",
            "request",
            "options",
        ] {
            let mut extra = request.clone();
            extra[key] = json!("other");
            assert!(serde_json::from_value::<Intent>(extra).is_err(), "{key}");
        }
        for key in ["sessionId", "modelId", "expectedModelId"] {
            let mut missing = request.clone();
            missing.as_object_mut().unwrap().remove(key);
            assert!(serde_json::from_value::<Intent>(missing).is_err());
        }
    }

    #[test]
    fn workbench_relay_only_accepts_the_pinned_empty_preview() {
        let sha = "a".repeat(64);
        let wire = json!({"version":1,"action":"capabilities","frameId":Uuid::new_v4(),
            "port":41990,"webSha256":sha});
        let envelope = json!({"type":"workbenchInput","request":wire});
        let input = || {
            let Intent::WorkbenchInput { request } =
                serde_json::from_value::<Intent>(envelope.clone()).unwrap()
            else {
                panic!("unexpected preview operation");
            };
            request
        };
        assert_eq!(input().payload(None, false, &sha).unwrap(), wire);
        assert!(input().payload(Some("selected"), false, &sha).is_err());
        assert!(input().payload(None, true, &sha).is_err());
        assert!(input().payload(None, false, &"b".repeat(64)).is_err());
        for key in ["grant", "sessionId", "path", "invoke", "url"] {
            let mut extra = envelope.clone();
            extra[key] = json!("forbidden");
            assert!(serde_json::from_value::<Intent>(extra).is_err());
            let mut extra = envelope.clone();
            extra["request"][key] = Value::Null;
            assert!(serde_json::from_value::<Intent>(extra).is_err());
        }
        assert!(MOUNT.contains("workbenchInput: wire =>"));
        assert!(MOUNT.contains("{type: 'workbenchInput', request: wire}"));
        assert!(MOUNT.contains("navigator.userActivation?.isActive"));
        assert!(MOUNT.contains("document.hasFocus()"));
    }

    #[test]
    fn preview_rejects_wrong_origins_and_unscoped_intents() {
        let mut request = local_request(Method::POST, "/dispatch", json!({}));
        assert!(preview_uri(request.uri()));
        assert!(valid_rpc(&request));
        request.headers_mut().insert(
            header::ORIGIN,
            HeaderValue::from_static("https://remote.example"),
        );
        assert!(!valid_rpc(&request));
        assert!(!preview_uri(&"https://remote.example/".parse().unwrap()));
        assert!(!preview_uri(
            &format!("{ORIGIN}/read?grant=test").parse().unwrap()
        ));
        assert!(serde_json::from_value::<Intent>(json!({
            "type": "send", "sessionId": "test", "text": "hello", "instanceId": "other"
        }))
        .is_err());
        assert!(serde_json::from_value::<Intent>(
            json!({"type": "invoke", "command": "restart_app"})
        )
        .is_err());
    }

    #[tokio::test]
    async fn preview_forwards_once_per_full_read_and_only_returns_a_public_receipt() {
        let (runtime, scope) = super::super::runtime::input_tests::preview_fixture().await;
        let grants = Grants::default();
        let instance = scope.instance.clone();
        let gateway = scope.gateway.clone();
        grants.entries.lock().unwrap().insert(
            "test-grant".into(),
            Arc::new(Grant {
                dictation: Default::default(),
                workbench_input: Default::default(),
                peer: Default::default(),
                progress: Default::default(),
                scope,
                runtime: Mutex::new(runtime).into(),
                expires_at: String::new(),
            }),
        );
        let preview = Preview {
            assistant: Arc::new(Assistant {
                host: String::new(),
                gateway,
                pairing: Mutex::new(()),
                grants,
            }),
            instance,
            assets: PreviewAssets::default(),
            web_sha256: String::new(),
            closed: AtomicBool::new(false),
            session: Mutex::new(PreviewSession {
                authorization: Some("Bearer test-grant".parse().unwrap()),
                selected: Some("s".into()),
                ..PreviewSession::default()
            }),
        };
        let read = preview
            .handle(local_request(Method::POST, "/read", json!({})))
            .await;
        assert_eq!(read.status(), StatusCode::OK);
        let view: Value = serde_json::from_slice(read.body()).unwrap();
        assert_eq!(view["canSubmitInput"], true);
        let follow_up = || {
            local_request(
                Method::POST,
                "/dispatch",
                json!({
            "type":"postRunInput", "request":{"sessionId":"s", "runKey":"r", "attempt":2,
            "method":"POST", "path":"/api/v1/runs/r/inputs",
            "body":{"content":"more", "idempotency_key":"key-1"}}}),
            )
        };
        let response = preview.handle(follow_up()).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            serde_json::from_slice::<Value>(response.body()).unwrap(),
            json!({"run_id":"r","outcome":"queued","reason":"pending_approval"})
        );
        assert_eq!(
            preview.handle(follow_up()).await.status(),
            StatusCode::CONFLICT
        );
    }

    #[test]
    fn progress_excludes_other_runs_and_reconciles_only_after_a_matching_terminal_event() {
        let instance = Uuid::new_v4();
        let mut turn = PendingTurn::new("active", "local".into());
        turn.after = 7;
        let first = json!({"sessionId":"a","after":8,"events":[
            {"seq":8,"type":"prompt.delta","data":{"runKey":"active","delta":"首"}}
        ]});
        turn.progress(instance, "a", None, &first).unwrap();
        let page = json!({"sessionId":"a", "after":12, "events":[
            {"seq":9,"type":"prompt.delta","data":{"runKey":"other","delta":"private"}},
            {"seq":10,"type":"prompt.completed","data":{"runKey":"other"}},
            {"seq":11,"type":"prompt.delta","data":{"runKey":"active","delta":"段"}},
            {"seq":12,"type":"dcc.mcp.tool","data":{"runKey":"active","payload":"private"}}
        ]});
        assert!(turn.progress(instance, "b", None, &page).is_err());
        assert_eq!(turn.after, 8);
        let update = turn.progress(instance, "a", None, &page).unwrap();
        assert_eq!(
            update,
            json!({"instanceId":instance,"sessionId":"a","runKey":"active","text":"首段","refresh":false})
        );
        assert!(turn.progress(instance, "a", None, &page).is_err());
        assert_eq!(turn.after, 12);
        let empty = json!({"sessionId":"a","after":12,"events":[]});
        assert!(turn
            .progress(instance, "a", None, &empty)
            .unwrap()
            .get("text")
            .is_none());
        let final_page = json!({"sessionId":"a","after":14,"events":[
            {"seq":13,"type":"prompt.delta","data":{"runKey":"active","delta":"✅"}},
            {"seq":14,"type":"prompt.completed","data":{"runKey":"active"}}
        ]});
        let done = turn.progress(instance, "a", None, &final_page).unwrap();
        assert_eq!(done["text"], "首段✅");
        assert_eq!(done["refresh"], true);
        assert!(serde_json::from_value::<ProgressRead>(
            json!({"sessionId":"a","runKey":"active","after":77})
        )
        .is_err());
    }

    #[test]
    fn preview_streams_only_the_selected_run() {
        let mut first = PendingTurn::new("run-a", "Inspect".into());
        let mut second = PendingTurn::new("run-b", String::new());
        let events = json!({
            "sessionId":"s","after":7, "events":[
                {"seq":6,"type":"prompt.delta","data":{"runKey":"run-b","delta":"other"}},
                {"seq":7,"type":"prompt.delta","data":{"runKey":"run-a","delta":"Maya"}},
            ]
        });
        let run = |key: &str| json!({"sessionId":"s","runKey":key,"status":"running"});
        let user = json!({"id":"msg-a","content":"Inspect"});
        let projected = first.read(&run("run-a"), &events, 7, Some(&user)).unwrap();
        assert_eq!(
            projected,
            json!({
                "key":"run-a","input":"Inspect","text":"Maya","userMessageId":"msg-a"
            })
        );
        assert_eq!(first.after, 7);
        assert_eq!(
            second.read(&run("run-b"), &events, 7, None).unwrap()["text"],
            "other"
        );
    }

    #[test]
    fn preview_serves_the_pinned_mount_and_uses_the_native_broker() {
        tauri::async_runtime::block_on(async {
            let id = Uuid::new_v4();
            let instance = Instance {
                dcc_type: "maya".into(),
                instance_id: id,
                pid: 105,
            };
            let registration = json!({"instance_id": id, "dcc_type": "maya", "instance_short": &id.simple().to_string()[..8],
                "host_pid": 105, "host": "127.0.0.1", "stale": false, "status": "available"});
            let fixture = registration.clone();
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let gateway = Gateway {
                client: reqwest::Client::builder().no_proxy().build().unwrap(),
                base: format!("http://{}", listener.local_addr().unwrap()),
            };
            let router = Router::new().route(
                "/v1/instances",
                get(move || async move { Json(json!({"instances": [fixture]})) }),
            );
            let _fixture =
                tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
            let grants = Grants::default();
            let scope = Scope {
                gateway: gateway.clone(),
                archive: grants.archive.clone(),
                instance: instance.clone(),
                registration,
                expiry: Instant::now() + Duration::from_secs(60),
                revoked: Arc::new(AtomicBool::new(false)),
            };
            let runtime = Runtime::unscheduled(gateway.client.clone(), &scope)
                .await
                .unwrap();
            let assistant = Arc::new(Assistant {
                host: String::new(),
                gateway,
                pairing: Mutex::new(()),
                grants,
            });
            let grant = Arc::new(Grant {
                dictation: Default::default(),
                workbench_input: Default::default(),
                peer: Default::default(),
                progress: Default::default(),
                scope,
                runtime: Mutex::new(runtime).into(),
                expires_at: String::new(),
            });
            let credential = "native-test-credential";
            assistant
                .grants
                .entries
                .lock()
                .unwrap()
                .insert(credential.into(), Arc::clone(&grant));
            let assets = std::env::var_os(ZIP_ENV)
                .map(|path| PreviewAssets::open(Path::new(&path)).unwrap());
            let verify_archive = assets.is_some();
            let preview = Preview {
                assistant,
                instance,
                assets: assets.unwrap_or_default(),
                web_sha256: String::new(),
                closed: AtomicBool::new(false),
                session: Mutex::new(PreviewSession {
                    authorization: Some(
                        HeaderValue::from_str(&format!("Bearer {credential}")).unwrap(),
                    ),
                    ..PreviewSession::default()
                }),
            };
            let read = |method, path, body| preview.handle(local_request(method, path, body));
            let document = read(Method::GET, "/", Value::Null).await;
            assert_eq!(document.status(), StatusCode::OK);
            assert_eq!(document.headers()[header::CONTENT_SECURITY_POLICY], CSP);
            let body = String::from_utf8(document.into_body()).unwrap();
            assert!(body.contains(&id.to_string()));
            assert!(!body.contains(credential));
            assert_eq!(
                read(Method::GET, "/index.html", Value::Null).await.status(),
                StatusCode::NOT_FOUND
            );
            let mount = read(Method::GET, "/mount.js", Value::Null).await;
            assert!(String::from_utf8(mount.into_body())
                .unwrap()
                .contains("mountHostAssistant"));
            let document = String::from_utf8(preview.document()).unwrap();
            assert!(document.contains("data-surface=\"maya\""));
            assert!(MOUNT.contains("surface: root.dataset.surface"));
            assert!(MOUNT.contains("postRunInput:"));
            assert!(MOUNT.contains("selectModel: (sessionId, modelId, expectedModelId)"));
            let initial = read(Method::POST, "/read", json!({})).await;
            let initial: Value = serde_json::from_slice(initial.body()).unwrap();
            assert_eq!(initial["connected"], true);
            assert!(initial.get("modelSelection").is_none());
            assert!(initial.get("dictation").is_none());
            let denied = read(
                Method::POST,
                "/dispatch",
                json!({"type":"postRunInput","request":{"sessionId":"s","runKey":"r",
                    "method":"POST","path":"/api/v1/runs/r/inputs","attempt":1,
                    "body":{"content":"more","idempotency_key":"key"}}}),
            )
            .await;
            assert_eq!(denied.status(), StatusCode::CONFLICT);
            if verify_archive {
                assert!(preview.assets.files.contains_key("/host.js"));
                assert!(preview
                    .assets
                    .files
                    .contains_key(&format!("/{}", preview.assets.css)));
                for path in preview.assets.files.keys() {
                    let request = local_request(Method::GET, path, Value::Null);
                    let asset = preview.handle(request).await;
                    assert_eq!(asset.status(), StatusCode::OK);
                    assert_eq!(asset.headers()[header::CONTENT_TYPE], mime(path).unwrap());
                    assert!(!asset.body().is_empty());
                }
            }
            let wrong_session = read(
                Method::POST,
                "/progress",
                json!({"sessionId":"stale","runKey":"stale"}),
            )
            .await;
            assert_eq!(wrong_session.status(), StatusCode::BAD_REQUEST);
            let create = read(
                Method::POST,
                "/dispatch",
                json!({"type": "createSession", "agentId": AGENT_ID}),
            )
            .await;
            assert_eq!(create.status(), StatusCode::OK);
            let view = read(Method::POST, "/read", json!({})).await;
            assert_eq!(view.status(), StatusCode::OK);
            let view: Value = serde_json::from_slice(view.body()).unwrap();
            assert_eq!(view["connected"], true);
            assert_eq!(view["instanceId"], json!(id));
            assert_eq!(view["canSend"], true);
            assert!(!view.to_string().contains(credential));
            assert_eq!(
                view.get("dictation"),
                super::super::dictation::capability().as_ref()
            );
            // The unscheduled provider explicitly advertises no models. A
            // stale menu must not manufacture an option or permit a retry.
            assert!(view.get("modelSelection").is_none());
            let id = view["sessionId"].as_str().unwrap();
            let change = json!({"type":"selectModel", "sessionId":id,
                "expectedModelId":"@default", "modelId":"previous-model"});
            let previous = json!({"agent":{"id":AGENT_ID}, "sessionId":id,
                "sessions":[{"id":id, "agent_id":AGENT_ID}], "runs":[],
                "modelSelection":{"current":"@default","models":["previous-model"]}});
            let previous_menu = || {
                ModelScope::project(
                    &grant.scope,
                    Some(id),
                    &previous,
                    &mut json!({"canSend":true}),
                )
                .unwrap()
            };
            assert_eq!(
                read(Method::POST, "/dispatch", change.clone())
                    .await
                    .status(),
                StatusCode::CONFLICT
            );
            preview.session.lock().await.models = Some(previous_menu());
            // The native operation must refetch the live empty run-options
            // list even if the previous preview snapshot offered a model.
            assert_eq!(
                read(Method::POST, "/dispatch", change.clone())
                    .await
                    .status(),
                StatusCode::CONFLICT
            );
            assert!(preview.session.lock().await.models.is_none());
            preview.session.lock().await.models = Some(previous_menu());
            let mut foreign = change.clone();
            foreign["sessionId"] = json!("foreign");
            assert_ne!(
                read(Method::POST, "/dispatch", foreign).await.status(),
                StatusCode::OK
            );
            assert!(preview.session.lock().await.models.is_none());
            preview.session.lock().await.models = Some(previous_menu());
            grant.dictation.simulate_recording();
            assert_eq!(
                read(Method::POST, "/dispatch", change).await.status(),
                StatusCode::CONFLICT
            );
            assert!(preview.session.lock().await.models.is_none());
            preview.revoke().await;
            assert!(grant.scope.revoked.load(Ordering::Acquire));
            let disconnected = read(Method::POST, "/read", json!({})).await;
            let disconnected: Value = serde_json::from_slice(disconnected.body()).unwrap();
            assert_eq!(disconnected["connected"], false);
        });
    }
}
