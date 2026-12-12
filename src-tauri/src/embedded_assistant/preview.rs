//! Opt-in native WebView2 host for the reviewed portable Assistant.

use std::{
    collections::HashMap,
    fs::File,
    io::{Cursor, Read},
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};

use axum::http::{header, HeaderMap, HeaderValue, Method, Request, Response, StatusCode};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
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
const BUNDLE_SHA256: &str = "0be873bd9c1d5becd4339439bac81d52848948811716697ebc82cb3dd665c58f";
const LEGACY_SHA256: &str = "1bf9693a9fd971499b52313561ef4fd1358c7122b7d63d7e6197fe7e024b7a2f";
const ZIP_ENV: &str = "DCC_BUDDY_ASSISTANT_PREVIEW_ZIP";
const TYPE_ENV: &str = "DCC_BUDDY_ASSISTANT_PREVIEW_DCC_TYPE";
const INSTANCE_ENV: &str = "DCC_BUDDY_ASSISTANT_PREVIEW_INSTANCE_ID";
const PID_ENV: &str = "DCC_BUDDY_ASSISTANT_PREVIEW_PID";
const STREAM_ZIP_BYTES: u64 = 19_050_347;
const STREAM_EXPANDED_BYTES: u64 = 20_075_293;
const STREAM_CSS: &str = "assets/style-rTrAz23G.css";
const MAX_ASSET_BYTES: u64 = 4 * 1024 * 1024;
const MAX_RPC_BYTES: usize = super::composer::MAX_COMPOSER_REQUEST;
const CSS_PATH: &str = "assets/index-sJDSvy8F.css";
const CSP: &str = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data: blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const ASSETS: &[&str] = &[
    "host.js",
    "assets/host-Bg6o8Svi.js",
    "assets/Markdown-B2PsSf7o.js",
    "assets/index-BYPNnRIL.js",
    CSS_PATH,
];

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
                eprintln!("DCC Assistant preview: {error}");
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
    let assets = load_assets(File::open(path).map_err(|_| "Could not open the preview ZIP")?)?;
    let preview = Arc::new(Preview {
        instance,
        assistant,
        assets,
        closed: AtomicBool::new(false),
        session: Mutex::new(PreviewSession::default()),
    });
    let url = Url::parse(&format!("{SCHEME}://localhost/")).map_err(|error| error.to_string())?;
    if !app.manage(Arc::clone(&preview)) {
        return Err("The preview window has already been configured".into());
    }
    let window = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::CustomProtocol(url))
        .use_https_scheme(true)
        .devtools(false)
        .title("DCC Assistant Preview")
        .inner_size(520.0, 720.0)
        .visible(false)
        .on_navigation(|url| {
            url.path() == "/"
                && url.fragment().is_none()
                && url.as_str().parse().is_ok_and(|uri| preview_uri(&uri))
        })
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .build();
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

fn asset_mime(path: &str) -> Option<&'static str> {
    match path.rsplit_once('.')?.1 {
        "js" => Some("text/javascript"),
        "css" => Some("text/css"),
        "png" => Some("image/png"),
        "webp" => Some("image/webp"),
        "svg" => Some("image/svg+xml"),
        _ => None,
    }
}

fn load_assets(source: impl Read) -> Result<HashMap<String, Vec<u8>>, &'static str> {
    let mut bytes = Vec::new();
    source
        .take(STREAM_ZIP_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Could not read the preview ZIP")?;
    let streaming = match format!("{:x}", Sha256::digest(&bytes)).as_str() {
        BUNDLE_SHA256 if bytes.len() as u64 == STREAM_ZIP_BYTES => true,
        LEGACY_SHA256 if bytes.len() <= 2 * 1024 * 1024 => false,
        _ => return Err("The preview ZIP does not match the pinned SHA-256"),
    };
    let mut archive =
        zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| "Invalid preview ZIP")?;
    let mut assets = HashMap::new();
    let mut expanded = 0_u64;
    for i in 0..archive.len() {
        let file = archive
            .by_index(i)
            .map_err(|_| "A pinned preview asset is missing")?;
        let path = file.name().to_owned();
        expanded = expanded
            .checked_add(file.size())
            .ok_or("ZIP size overflow")?;
        let selected = if streaming {
            path == "host.js"
                || path
                    .strip_prefix("assets/")
                    .is_some_and(|name| !name.contains(['/', '\\']) && asset_mime(name).is_some())
        } else {
            ASSETS.contains(&path.as_str())
        };
        if !selected {
            continue;
        }
        if file.size() > MAX_ASSET_BYTES || expanded > STREAM_EXPANDED_BYTES {
            return Err("A pinned preview asset exceeds its size limit");
        }
        let mut bytes = Vec::new();
        file.take(MAX_ASSET_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| "Could not read a pinned preview asset")?;
        if bytes.len() as u64 > MAX_ASSET_BYTES {
            return Err("A pinned preview asset exceeds its size limit");
        }
        if assets.insert(format!("/{path}"), bytes).is_some() {
            return Err("Duplicate preview asset");
        }
    }
    if streaming {
        if archive.len() != 110
            || expanded != STREAM_EXPANDED_BYTES
            || assets.len() != 103
            || !assets.contains_key("/host.js")
            || !assets.contains_key(&format!("/{STREAM_CSS}"))
        {
            return Err("Incomplete streaming preview");
        }
    } else if assets.len() != ASSETS.len() {
        return Err("Incomplete legacy preview");
    }
    Ok(assets)
}

struct Preview {
    instance: Instance,
    assistant: Arc<Assistant>,
    assets: HashMap<String, Vec<u8>>,
    closed: AtomicBool,
    session: Mutex<PreviewSession>,
}

#[derive(Default)]
struct PreviewSession {
    authorization: Option<HeaderValue>,
    selected: Option<String>,
    pending: Option<PendingTurn>,
    idle_cursor: Option<(String, i64)>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProgressRead {
    session_id: String,
    run_key: String,
}

struct PendingTurn {
    key: String,
    after: i64,
    input: String,
    text: String,
}

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Intent {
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
                path => self.assets.get(path).map_or_else(
                    || response(StatusCode::NOT_FOUND, "text/plain", Vec::new()),
                    |asset| match asset_mime(path) {
                        Some(mime) => response(StatusCode::OK, mime, asset.clone()),
                        None => response(StatusCode::NOT_FOUND, "text/plain", Vec::new()),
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
                Ok(intent) => self.dispatch(&mut session, intent).await,
                Err(_) => Err(Failure::InvalidRequest),
            },
            _ => return response(StatusCode::NOT_FOUND, "text/plain", Vec::new()),
        };
        match result {
            Ok(data) => json_response(StatusCode::OK, data),
            Err(error) => {
                if matches!(error, Failure::Unauthorized | Failure::Expired) {
                    *session = PreviewSession::default();
                }
                json_response(
                    StatusCode::BAD_REQUEST,
                    json!({"error": preview_error(error)}),
                )
            }
        }
    }

    fn document(&self) -> Vec<u8> {
        // The UUID is normalized by the native parser before entering HTML.
        let stylesheet = if self.assets.contains_key(&format!("/{STREAM_CSS}")) {
            STREAM_CSS
        } else {
            CSS_PATH
        };
        format!(
            r#"<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>DCC Buddy</title><link rel="stylesheet" href="/{stylesheet}">
<script type="module" src="/mount.js"></script></head>
<body><header id="preview-connection"><button id="preview-connect" type="button">Connect</button>
<span id="preview-status" role="status"></span></header>
<main id="root" data-instance-id="{}" data-surface="{}"></main></body></html>"#,
            self.instance.instance_id, self.instance.dcc_type
        )
        .into_bytes()
    }

    async fn call(
        &self,
        session: &PreviewSession,
        operation: Operation,
        payload: Value,
    ) -> Result<Value, Failure> {
        let mut headers = HeaderMap::new();
        if let Some(authorization) = &session.authorization {
            headers.insert(header::AUTHORIZATION, authorization.clone());
        }
        Arc::clone(&self.assistant)
            .dispatch(
                headers,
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
            "canCreate": !active,
            "canSend": session.selected.is_some() && !active,
            "canCancel": active && run["status"] != "cancel_requested",
        });
        if !active {
            // Only an idle snapshot is a safe starting cursor for the next
            // run. Starting at the first active snapshot can skip early text.
            session.pending = None;
            session.idle_cursor = session.selected.clone().zip(snapshot["after"].as_i64());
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
        view["pending"] = project_pending(&mut session.pending, key, &page, user);
        Ok(view)
    }

    async fn progress(
        &self,
        session: &mut PreviewSession,
        query: ProgressRead,
    ) -> Result<Value, Failure> {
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
        progress_frame(self.instance.instance_id, &query.session_id, turn, &page)
    }

    async fn dispatch(
        &self,
        session: &mut PreviewSession,
        intent: Intent,
    ) -> Result<Value, Failure> {
        if session.authorization.is_none() {
            return Err(Failure::Unauthorized);
        }
        match intent {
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
            } => {
                self.require_selected(session, &session_id)?;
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
                session.pending = Some(PendingTurn {
                    key: key.into(),
                    after: session
                        .idle_cursor
                        .take()
                        .filter(|(id, _)| *id == session_id)
                        .map_or(-1, |(_, cursor)| cursor),
                    input: text,
                    text: String::new(),
                });
            }
            Intent::Cancel {
                session_id,
                run_key,
            } => {
                self.require_selected(session, &session_id)?;
                self.call(
                    session,
                    Operation::Cancel,
                    json!({"sessionId": session_id, "runKey": run_key}),
                )
                .await?;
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

fn append_page(turn: &mut PendingTurn, page: &Value) -> bool {
    let mut changed = false;
    for event in page["events"].as_array().into_iter().flatten() {
        if event["type"] == "prompt.delta" && event["data"]["runKey"] == turn.key {
            if let Some(delta) = event["data"]["delta"].as_str() {
                turn.text.push_str(delta);
                changed |= !delta.is_empty();
            }
        }
    }
    turn.after = page["after"].as_i64().unwrap_or(turn.after);
    let overflow = turn.text.len().saturating_sub(32 * 1024);
    let boundary = turn.text.ceil_char_boundary(overflow);
    turn.text.drain(..boundary);
    changed
}

fn progress_frame(
    instance: Uuid,
    session: &str,
    turn: &mut PendingTurn,
    page: &Value,
) -> Result<Value, Failure> {
    let after = page["after"].as_i64().ok_or(Failure::RuntimeIncompatible)?;
    let rows = page["events"]
        .as_array()
        .ok_or(Failure::RuntimeIncompatible)?;
    if page["sessionId"] != session || after < turn.after {
        return Err(Failure::RuntimeIncompatible);
    }
    let mut previous = turn.after;
    let mut refresh = false;
    for event in rows {
        let seq = event["seq"].as_i64().ok_or(Failure::RuntimeIncompatible)?;
        if seq <= previous || seq > after {
            return Err(Failure::RuntimeIncompatible);
        }
        previous = seq;
        if event["data"]["runKey"] == turn.key {
            refresh |= matches!(
                event["type"].as_str(),
                Some("prompt.completed" | "prompt.failed" | "prompt.cancelled")
            );
        }
    }
    let mut frame =
        json!({"instanceId":instance,"sessionId":session,"runKey":turn.key,"refresh":refresh});
    if append_page(turn, page) {
        frame["text"] = json!(turn.text);
    }
    Ok(frame)
}

fn project_pending(
    pending: &mut Option<PendingTurn>,
    key: &str,
    page: &Value,
    user: Option<&Value>,
) -> Value {
    let turn = pending.get_or_insert_with(|| PendingTurn {
        key: String::new(),
        after: -1,
        input: String::new(),
        text: String::new(),
    });
    if turn.key != key {
        *turn = PendingTurn {
            key: key.into(),
            after: -1,
            input: String::new(),
            text: String::new(),
        };
    }
    append_page(turn, page);
    let user = user.filter(|message| message["content"].as_str() == Some(turn.input.as_str()));
    json!({"key": key, "input": turn.input, "text": turn.text,
        "userMessageId": user.map(|message| &message["id"])})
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
  if (!response.ok) throw new Error(result.error ?? 'Assistant preview unavailable.');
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
  readProgress: (sessionId, runKey) => request('/progress', {sessionId, runKey}),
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
    await request('/dispatch', intent);
  },
}, {surface: root.dataset.surface});
window.addEventListener('pagehide', dispose, { once: true });
"#;

#[cfg(test)]
mod tests {
    use super::*;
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
    fn preview_rejects_wrong_origins_unpinned_zip_and_unscoped_intents() {
        assert!(load_assets(&b"not the pinned bundle"[..]).is_err());
        // Exercise the reviewed web archive without starting the broker or a WebView.
        if let Some(path) = std::env::var_os(ZIP_ENV) {
            let assets = load_assets(File::open(path).unwrap()).unwrap();
            let streaming = assets.contains_key(&format!("/{STREAM_CSS}"));
            assert_eq!(assets.len(), if streaming { 103 } else { ASSETS.len() });
            assert!(assets.keys().all(|path| asset_mime(path).is_some()));
            assert!(!assets.contains_key("/index.html"));
            assert!(!assets.contains_key("/mount.js"));
            assert!(assets.values().all(|asset| !asset.is_empty()));
            let entry = std::str::from_utf8(&assets["/host.js"]).unwrap();
            assert!(entry.contains("mountHostAssistant"));
            assert!(assets.keys().any(|path| (path.starts_with("/assets/host-")
                || path.starts_with("/assets/mount-"))
                && entry.contains(path)));
        }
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

    #[test]
    fn progress_excludes_other_runs_and_reconciles_only_after_a_matching_terminal_event() {
        let instance = Uuid::new_v4();
        let mut turn = PendingTurn {
            key: "active".into(),
            after: 8,
            input: "local".into(),
            text: "首".into(),
        };
        let page = json!({"sessionId":"a", "after":12, "events":[
            {"seq":9,"type":"prompt.delta","data":{"runKey":"other","delta":"private"}},
            {"seq":10,"type":"prompt.completed","data":{"runKey":"other"}},
            {"seq":11,"type":"prompt.delta","data":{"runKey":"active","delta":"段"}},
            {"seq":12,"type":"dcc.mcp.tool","data":{"runKey":"active","payload":"private"}}
        ]});
        assert!(progress_frame(instance, "b", &mut turn, &page).is_err());
        assert_eq!(turn.after, 8);
        let update = progress_frame(instance, "a", &mut turn, &page).unwrap();
        assert_eq!(
            update,
            json!({"instanceId":instance,"sessionId":"a","runKey":"active","text":"首段","refresh":false})
        );
        assert!(progress_frame(instance, "a", &mut turn, &page).is_err());
        assert_eq!(turn.text, "首段");
        let empty = json!({"sessionId":"a","after":12,"events":[]});
        assert!(progress_frame(instance, "a", &mut turn, &empty)
            .unwrap()
            .get("text")
            .is_none());
        let final_page = json!({"sessionId":"a","after":14,"events":[
            {"seq":13,"type":"prompt.delta","data":{"runKey":"active","delta":"✅"}},
            {"seq":14,"type":"prompt.completed","data":{"runKey":"active"}}
        ]});
        let done = progress_frame(instance, "a", &mut turn, &final_page).unwrap();
        assert_eq!(done["text"], "首段✅");
        assert_eq!(done["refresh"], true);
        assert!(serde_json::from_value::<ProgressRead>(
            json!({"sessionId":"a","runKey":"active","after":77})
        )
        .is_err());
    }

    #[test]
    fn preview_streams_only_the_selected_run() {
        let mut pending = Some(PendingTurn {
            key: "run-a".into(),
            after: -1,
            input: "Inspect".into(),
            text: String::new(),
        });
        let events = json!({
            "after": 7, "events": [
                {"type": "prompt.delta", "data": {"runKey": "run-b", "delta": "other"}},
                {"type": "prompt.delta", "data": {"runKey": "run-a", "delta": "Maya"}},
            ]
        });
        let user = json!({"id": "msg-a", "content": "Inspect"});
        let projected = project_pending(&mut pending, "run-a", &events, Some(&user));
        assert_eq!(
            projected,
            json!({
                "key": "run-a", "input": "Inspect", "text": "Maya", "userMessageId": "msg-a"
            })
        );
        assert_eq!(pending.as_ref().unwrap().after, 7);
        assert_eq!(
            project_pending(&mut pending, "run-b", &events, None)["text"],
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
            let runtime = Runtime::start_private(gateway.client.clone(), &scope)
                .await
                .unwrap();
            let assistant = Arc::new(Assistant {
                host: String::new(),
                gateway,
                pairing: Mutex::new(()),
                grants,
            });
            let grant = Arc::new(Grant {
                peer: Default::default(),
                progress: Default::default(),
                scope,
                runtime: Mutex::new(runtime),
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
                .map(|path| load_assets(File::open(path).unwrap()).unwrap());
            let verify_archive = assets.is_some();
            let preview = Preview {
                assistant,
                instance,
                assets: assets.unwrap_or_default(),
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
            let mount = String::from_utf8(mount.into_body()).unwrap();
            assert!(mount.contains("mountHostAssistant"));
            assert!(
                mount.contains("readProgress:") && mount.contains("surface: root.dataset.surface")
            );
            assert!(body.contains("data-surface=\"maya\""));
            if verify_archive {
                let css = if preview.assets.contains_key(&format!("/{STREAM_CSS}")) {
                    STREAM_CSS
                } else {
                    CSS_PATH
                };
                assert!(body.contains(&format!("href=\"/{css}\"")));
                for path in preview.assets.keys() {
                    let request = local_request(Method::GET, path, Value::Null);
                    let asset = preview.handle(request).await;
                    assert_eq!(asset.status(), StatusCode::OK);
                    assert_eq!(
                        asset.headers()[header::CONTENT_TYPE],
                        asset_mime(path).unwrap()
                    );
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
            preview.revoke().await;
            assert!(grant.scope.revoked.load(Ordering::Acquire));
            let disconnected = read(Method::POST, "/read", json!({})).await;
            let disconnected: Value = serde_json::from_slice(disconnected.body()).unwrap();
            assert_eq!(disconnected["connected"], false);
        });
    }
}
