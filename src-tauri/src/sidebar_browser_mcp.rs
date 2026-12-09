//! Hardened loopback Streamable HTTP MCP server exposing built-in sidebar browser
//! automation (`sidebar_browser_*`) to CueMesh and ACP agents hosted by `dcc-mcp-desktop`.
//!
//! Security model (synthesized from Antigravity `hostBridgeServer.js` + Codex `codex-app-tools`):
//! 1. Loopback-only bind (`127.0.0.1:0`) + explicit peer IP check (`127.0.0.1` / `::1`).
//! 2. Exact `Host` header check (`127.0.0.1:<port>`) + reject any `Origin` header (anti-DNS-rebinding & CSRF).
//! 3. Constant-time 256-bit capability secret verification via either:
//!    - `Authorization: Bearer <token>` on `/mcp` or `/health`
//!    - Capability path `/s/<token>/mcp` (compatible with CueMesh `streamable-http` MCP catalog entries)

use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use axum::extract::{ConnectInfo, Path as AxumPath, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{json, Value};
use tauri::{AppHandle, Wry};
use tokio::net::TcpListener;
use tokio::sync::watch;
use uuid::Uuid;

use crate::browser_automation;
use crate::browser_webview::{
    self, is_protected_auth_or_payment_url, sanitize_url_for_ambient, EmbeddedBrowserState,
};

pub const ENV_RUNTIME_SURFACE: &str = "DCC_MCP_RUNTIME_SURFACE";
pub const ENV_SIDEBAR_BROWSER_ENABLED: &str = "DCC_MCP_SIDEBAR_BROWSER";
pub const ENV_SIDEBAR_BROWSER_MCP: &str = "DCC_MCP_SIDEBAR_BROWSER_MCP";
pub const ENV_SIDEBAR_BROWSER_TOKEN: &str = "DCC_MCP_SIDEBAR_BROWSER_TOKEN";

#[derive(Debug, Clone)]
pub struct SidebarBrowserMcpInfo {
    #[allow(dead_code)]
    pub port: u16,
    pub token: String,
    pub mcp_url: String,
    pub capability_mcp_url: String,
}

static ACTIVE_MCP_INFO: OnceLock<Mutex<Option<SidebarBrowserMcpInfo>>> = OnceLock::new();

fn info_slot() -> &'static Mutex<Option<SidebarBrowserMcpInfo>> {
    ACTIVE_MCP_INFO.get_or_init(|| Mutex::new(None))
}

pub fn active_mcp_info() -> Option<SidebarBrowserMcpInfo> {
    info_slot().lock().ok()?.clone()
}

fn publish_active_mcp_info(info: Option<SidebarBrowserMcpInfo>) {
    if let Ok(mut guard) = info_slot().lock() {
        *guard = info;
    }
}

pub fn constant_time_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn extract_bearer(headers: &HeaderMap) -> Option<&str> {
    let raw = headers.get(header::AUTHORIZATION)?.to_str().ok()?.trim();
    let mut parts = raw.split_whitespace();
    let scheme = parts.next()?;
    let token = parts.next()?;
    if scheme.eq_ignore_ascii_case("bearer") && parts.next().is_none() {
        Some(token)
    } else {
        None
    }
}

fn generate_256bit_hex_secret() -> String {
    format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple())
}

#[derive(Clone)]
struct ServerContext {
    expected_host: String,
    token: String,
    browser_state: Arc<EmbeddedBrowserState>,
    app: Option<AppHandle<Wry>>,
}

struct OwnedMcpServer {
    stop_tx: watch::Sender<bool>,
    join_handle: tokio::task::JoinHandle<()>,
}

pub struct SidebarBrowserMcpManager {
    owned: Mutex<Option<OwnedMcpServer>>,
    browser_state: Arc<EmbeddedBrowserState>,
}

impl SidebarBrowserMcpManager {
    pub fn new(browser_state: Arc<EmbeddedBrowserState>) -> Self {
        Self {
            owned: Mutex::new(None),
            browser_state,
        }
    }

    /// Starts the loopback MCP server synchronously on an ephemeral port and publishes
    /// process env vars for CueMesh & ACP child agents before CueMesh boots.
    pub async fn start(
        &self,
        app: Option<AppHandle<Wry>>,
    ) -> Result<SidebarBrowserMcpInfo, String> {
        let bind_target = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 0);
        let listener = TcpListener::bind(bind_target)
            .await
            .map_err(|err| format!("SidebarBrowser MCP listener bind failed: {err}"))?;
        let actual_addr = listener
            .local_addr()
            .map_err(|err| format!("SidebarBrowser MCP local_addr failed: {err}"))?;
        let port = actual_addr.port();
        let token = generate_256bit_hex_secret();
        let expected_host = format!("127.0.0.1:{port}");
        let mcp_url = format!("http://{expected_host}/mcp");
        let capability_mcp_url = format!("http://{expected_host}/s/{token}/mcp");

        let ctx = ServerContext {
            expected_host,
            token: token.clone(),
            browser_state: Arc::clone(&self.browser_state),
            app,
        };

        let router = build_router(ctx);
        let (stop_tx, mut stop_rx) = watch::channel(false);
        let join_handle = tokio::spawn(async move {
            let service = router.into_make_service_with_connect_info::<SocketAddr>();
            let _ = axum::serve(listener, service)
                .with_graceful_shutdown(async move {
                    let _ = stop_rx.wait_for(|stopping| *stopping).await;
                })
                .await;
        });

        let info = SidebarBrowserMcpInfo {
            port,
            token: token.clone(),
            mcp_url: mcp_url.clone(),
            capability_mcp_url,
        };

        publish_active_mcp_info(Some(info.clone()));
        self.browser_state
            .publish_mcp_runtime(true, Some(mcp_url.clone()));

        // Export desktop sidebar environment contract for CueMesh and ACP subprocesses.
        // SAFETY: initialized once during desktop startup before child agent processes spawn.
        unsafe {
            std::env::set_var(ENV_RUNTIME_SURFACE, "desktop_sidebar");
            std::env::set_var(ENV_SIDEBAR_BROWSER_ENABLED, "1");
            std::env::set_var(ENV_SIDEBAR_BROWSER_MCP, &mcp_url);
            std::env::set_var(ENV_SIDEBAR_BROWSER_TOKEN, &token);
        }

        let previous = self
            .owned
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .replace(OwnedMcpServer {
                stop_tx,
                join_handle,
            });
        if let Some(prev) = previous {
            let _ = prev.stop_tx.send(true);
            prev.join_handle.abort();
        }

        Ok(info)
    }

    pub fn shutdown(&self) {
        publish_active_mcp_info(None);
        self.browser_state.publish_mcp_runtime(false, None);
        let taken = self.owned.lock().unwrap_or_else(|e| e.into_inner()).take();
        if let Some(srv) = taken {
            let _ = srv.stop_tx.send(true);
            let deadline = std::time::Instant::now() + Duration::from_millis(500);
            while !srv.join_handle.is_finished() && std::time::Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(10));
            }
            if !srv.join_handle.is_finished() {
                srv.join_handle.abort();
            }
        }
    }
}

fn build_router(ctx: ServerContext) -> Router {
    Router::new()
        .route("/health", get(handle_health))
        .route("/mcp", post(handle_mcp_bearer))
        .route("/s/{secret}/mcp", post(handle_mcp_capability))
        .with_state(ctx)
}

fn check_loopback_and_host(
    peer: SocketAddr,
    headers: &HeaderMap,
    expected_host: &str,
) -> Result<(), (StatusCode, &'static str)> {
    if !peer.ip().is_loopback() {
        return Err((StatusCode::FORBIDDEN, "forbidden"));
    }
    if headers.contains_key(header::ORIGIN) {
        return Err((StatusCode::FORBIDDEN, "forbidden"));
    }
    let host = headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if host != expected_host {
        return Err((StatusCode::FORBIDDEN, "forbidden"));
    }
    Ok(())
}

fn check_bearer_auth(
    headers: &HeaderMap,
    expected_token: &str,
) -> Result<(), (StatusCode, &'static str)> {
    match extract_bearer(headers) {
        Some(provided) if constant_time_eq(provided, expected_token) => Ok(()),
        _ => Err((StatusCode::UNAUTHORIZED, "unauthorized")),
    }
}

fn error_response((status, message): (StatusCode, &'static str)) -> Response {
    (status, Json(json!({ "error": message }))).into_response()
}

async fn handle_health(
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    State(ctx): State<ServerContext>,
    headers: HeaderMap,
) -> Response {
    if let Err(err) = check_loopback_and_host(peer, &headers, &ctx.expected_host) {
        return error_response(err);
    }
    if let Err(err) = check_bearer_auth(&headers, &ctx.token) {
        return error_response(err);
    }
    let snap = ctx.browser_state.snapshot();
    (
        StatusCode::OK,
        Json(json!({
            "ok": true,
            "service": "dcc-mcp-sidebar-browser",
            "engine": snap.engine,
            "in_process_cdp_supported": snap.in_process_cdp_supported,
            "tab_count": snap.tabs.len()
        })),
    )
        .into_response()
}

async fn handle_mcp_bearer(
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    State(ctx): State<ServerContext>,
    headers: HeaderMap,
    Json(payload): Json<Value>,
) -> Response {
    if let Err(err) = check_loopback_and_host(peer, &headers, &ctx.expected_host) {
        return error_response(err);
    }
    if let Err(err) = check_bearer_auth(&headers, &ctx.token) {
        return error_response(err);
    }
    dispatch_mcp_rpc(&ctx, payload).await
}

async fn handle_mcp_capability(
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    State(ctx): State<ServerContext>,
    AxumPath(secret): AxumPath<String>,
    headers: HeaderMap,
    Json(payload): Json<Value>,
) -> Response {
    if let Err(err) = check_loopback_and_host(peer, &headers, &ctx.expected_host) {
        return error_response(err);
    }
    if !constant_time_eq(&secret, &ctx.token) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "unauthorized" })),
        )
            .into_response();
    }
    dispatch_mcp_rpc(&ctx, payload).await
}

async fn dispatch_mcp_rpc(ctx: &ServerContext, payload: Value) -> Response {
    let id = payload.get("id").cloned();
    let method = payload.get("method").and_then(Value::as_str).unwrap_or("");
    let params = payload.get("params").cloned().unwrap_or_else(|| json!({}));

    // Notifications without `id` return 202 Accepted cleanly per Streamable HTTP MCP.
    if id.is_none() && method.starts_with("notifications/") {
        return StatusCode::ACCEPTED.into_response();
    }

    let req_id = id.unwrap_or(Value::Null);
    let response = match method {
        "initialize" => json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "protocolVersion": "2025-03-26",
                "capabilities": {
                    "tools": { "listChanged": false }
                },
                "serverInfo": {
                    "name": "dcc-mcp-sidebar-browser",
                    "version": env!("CARGO_PKG_VERSION")
                },
                "instructions": "Built-in sidebar browser automation for dcc-mcp-desktop. Prefer these tools whenever the user's webpage or web auth session is inside the DCC-MCP sidebar browser. Use sidebar_browser_get_tab_context for fast 1-call page reading, sidebar_browser_snapshot for interactive refs, and sidebar_browser_request_handoff when login/SSO/MFA/CAPTCHA/payment is reached."
            }
        }),
        "ping" => json!({ "jsonrpc": "2.0", "id": req_id, "result": {} }),
        "tools/list" => json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": { "tools": tool_definitions() }
        }),
        "tools/call" => {
            let name = params.get("name").and_then(Value::as_str).unwrap_or("");
            let args = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            match execute_tool(ctx, name, args).await {
                Ok(tool_result) => json!({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": tool_result
                }),
                Err(err_msg) => json!({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "isError": true,
                        "content": [{ "type": "text", "text": err_msg }]
                    }
                }),
            }
        }
        other => json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "error": {
                "code": -32601,
                "message": format!("Method not found: {other}")
            }
        }),
    };

    (StatusCode::OK, Json(response)).into_response()
}

pub fn tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "sidebar_browser_list_tabs",
            "description": "List open tabs in the DCC-MCP Desktop built-in sidebar browser, including sanitized URL, origin, active state, authorization status, and active handoff state.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
        }),
        json!({
            "name": "sidebar_browser_get_tab_context",
            "description": "Fast 1-call read of the active (or specified) sidebar browser tab's live URL, title, selected text, and visible text content. Pass expected_url to fail closed if the tab navigated away.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tab_id": { "type": "string" },
                    "expected_url": { "type": "string" }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "sidebar_browser_open",
            "description": "Open a URL in a new or existing tab inside the DCC-MCP Desktop built-in sidebar browser (reusing persistent login cookies).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "url": { "type": "string" },
                    "tab_id": { "type": "string" },
                    "title": { "type": "string" },
                    "background": { "type": "boolean" }
                },
                "required": ["url"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "sidebar_browser_navigate",
            "description": "Navigate an existing sidebar browser tab to a new http(s) URL (invalidates stale element refs).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tab_id": { "type": "string" },
                    "url": { "type": "string" }
                },
                "required": ["url"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "sidebar_browser_close",
            "description": "Close a sidebar browser tab and release its child webview.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tab_id": { "type": "string" }
                },
                "required": ["tab_id"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "sidebar_browser_snapshot",
            "description": "Inspect interactive elements and optional viewport screenshot of a sidebar browser tab via in-process CDP. Returns stable short element refs (e1, e2, ...) for subsequent actions.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tab_id": { "type": "string" },
                    "mode": { "type": "string", "enum": ["ax", "screenshot", "both"] },
                    "max_elements": { "type": "integer", "minimum": 10, "maximum": 200 }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "sidebar_browser_click",
            "description": "Click an interactive element by ref (from sidebar_browser_snapshot) or viewport coordinates via trusted in-process CDP Input.dispatchMouseEvent without stealing OS cursor focus.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tab_id": { "type": "string" },
                    "ref": { "type": "string" },
                    "x": { "type": "number" },
                    "y": { "type": "number" },
                    "button": { "type": "string", "enum": ["left", "middle", "right"] },
                    "click_count": { "type": "integer", "minimum": 1, "maximum": 3 }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "sidebar_browser_type",
            "description": "Type Unicode/IME text into a sidebar browser input by ref or current focus via trusted CDP Input.insertText. Automatically refuses password fields and requests human handoff.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tab_id": { "type": "string" },
                    "ref": { "type": "string" },
                    "text": { "type": "string" },
                    "replace": { "type": "boolean" },
                    "submit": { "type": "boolean" }
                },
                "required": ["text"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "sidebar_browser_select",
            "description": "Select an option on a native HTML <select> element by value or visible label.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tab_id": { "type": "string" },
                    "ref": { "type": "string" },
                    "value": { "type": "string" },
                    "label": { "type": "string" }
                },
                "required": ["ref"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "sidebar_browser_pointer",
            "description": "Perform hover, scroll, double_click, right_click, or drag in a sidebar browser tab via trusted in-process CDP input.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tab_id": { "type": "string" },
                    "action": { "type": "string", "enum": ["hover", "scroll", "double_click", "right_click", "drag"] },
                    "ref": { "type": "string" },
                    "x": { "type": "number" },
                    "y": { "type": "number" },
                    "to_x": { "type": "number" },
                    "to_y": { "type": "number" },
                    "delta_x": { "type": "number" },
                    "delta_y": { "type": "number" }
                },
                "required": ["action"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "sidebar_browser_wait",
            "description": "Wait (bounded, up to 15s) until text, CSS selector, or URL substring appears in a sidebar browser tab.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tab_id": { "type": "string" },
                    "text": { "type": "string" },
                    "selector": { "type": "string" },
                    "url_contains": { "type": "string" },
                    "timeout_ms": { "type": "integer", "minimum": 100, "maximum": 15000 }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "sidebar_browser_console_logs",
            "description": "Read buffered console warnings and errors from a sidebar browser tab.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tab_id": { "type": "string" }
                },
                "additionalProperties": false
            }
        }),
        json!({
            "name": "sidebar_browser_request_handoff",
            "description": "Pause automation and show a human-handoff banner in the sidebar browser so the user can complete login/SSO/MFA, solve a CAPTCHA, confirm payment, or take over manually.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tab_id": { "type": "string" },
                    "reason": { "type": "string", "enum": ["authentication", "captcha", "payment", "confirmation", "other"] },
                    "message": { "type": "string" }
                },
                "required": ["reason", "message"],
                "additionalProperties": false
            }
        }),
        json!({
            "name": "sidebar_browser_cdp",
            "description": "Execute an allowlisted origin-scoped CDP inspection command (DOM.*, Accessibility.*, CSS.*, Page.getLayoutMetrics, Runtime.evaluate, etc.) on a sidebar browser tab. Cookie and browser-escape commands are blocked.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tab_id": { "type": "string" },
                    "method": { "type": "string" },
                    "params": { "type": "object" }
                },
                "required": ["method"],
                "additionalProperties": false
            }
        }),
    ]
}

fn format_tool_json(value: Value, screenshot_b64: Option<String>) -> Value {
    let text = serde_json::to_string_pretty(&value).unwrap_or_else(|_| "{}".to_string());
    let mut content = vec![json!({ "type": "text", "text": text })];
    if let Some(data) = screenshot_b64 {
        content.push(json!({
            "type": "image",
            "data": data,
            "mimeType": "image/png"
        }));
    }
    json!({
        "content": content,
        "structuredContent": value
    })
}

fn require_mutation_guard(
    ctx: &ServerContext,
    app: &AppHandle<Wry>,
    tab_id: &str,
    tool_name: &str,
) -> Result<(), String> {
    let info = ctx
        .browser_state
        .tab_info(tab_id)
        .ok_or_else(|| format!("tab '{tab_id}' not found"))?;

    if let Some(ref handoff) = info.handoff {
        return Err(format!(
            "handoff_pending: Tab '{tab_id}' is paused for user action ({}: {}). Wait until the user clicks Resume in the sidebar.",
            handoff.reason, handoff.message
        ));
    }

    if is_protected_auth_or_payment_url(&info.url) {
        let reason = if info.origin.contains("pay")
            || info.origin.contains("stripe")
            || info.origin.contains("checkout")
        {
            "payment"
        } else {
            "authentication"
        };
        let msg = format!(
            "Protected surface ({}) requires direct user completion before continuing.",
            info.origin
        );
        ctx.browser_state.request_handoff(tab_id, reason, &msg, app);
        return Err(format!("handoff_required: {msg}"));
    }

    let (_, origin, _) = sanitize_url_for_ambient(&info.url);
    if !origin.is_empty() && !ctx.browser_state.is_origin_authorized(&origin) {
        let req = ctx
            .browser_state
            .request_origin_approval(tab_id, &origin, tool_name, app);
        return Err(format!(
            "origin_authorization_required: Origin '{origin}' is not yet authorized for sidebar browser automation (request_id={}). Ask the user to approve it in the sidebar banner.",
            req.request_id
        ));
    }

    Ok(())
}

async fn execute_tool(ctx: &ServerContext, name: &str, args: Value) -> Result<Value, String> {
    if name == "sidebar_browser_list_tabs" {
        let snap = ctx.browser_state.snapshot();
        return Ok(format_tool_json(json!(snap), None));
    }

    let app = ctx.app.as_ref().ok_or_else(|| {
        "Tauri desktop runtime handle is unavailable in headless mode".to_string()
    })?;

    let req_tab_id = args.get("tab_id").and_then(Value::as_str);

    match name {
        "sidebar_browser_open" => {
            let url = args
                .get("url")
                .and_then(Value::as_str)
                .ok_or_else(|| "url is required".to_string())?;
            let background = args
                .get("background")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let title = args.get("title").and_then(Value::as_str);
            let tab_id = req_tab_id
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .unwrap_or_else(|| format!("tab-browser-{}", Uuid::new_v4().simple()));
            let _ = ctx
                .browser_state
                .ensure_tab_webview(app, &tab_id, url, title, None, !background, true)
                .await?;
            let info = ctx
                .browser_state
                .tab_info(&tab_id)
                .ok_or_else(|| "failed to read newly opened tab info".to_string())?;
            Ok(format_tool_json(json!({ "ok": true, "tab": info }), None))
        }
        "sidebar_browser_close" => {
            let tab_id = req_tab_id
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "tab_id is required".to_string())?;
            let closed = ctx.browser_state.close_tab(app, tab_id);
            Ok(format_tool_json(
                json!({ "ok": closed, "tab_id": tab_id }),
                None,
            ))
        }
        "sidebar_browser_navigate" => {
            let url = args
                .get("url")
                .and_then(Value::as_str)
                .ok_or_else(|| "url is required".to_string())?;
            let tab_id = ctx
                .browser_state
                .resolve_tab_id(req_tab_id)
                .unwrap_or_else(|| format!("tab-browser-{}", Uuid::new_v4().simple()));
            ctx.browser_state
                .set_control_phase(&tab_id, Some("agent"), "browsing", app);
            let res = ctx.browser_state.navigate_tab(app, &tab_id, url).await;
            ctx.browser_state
                .set_control_phase(&tab_id, None, "idle", app);
            let info = res?;
            Ok(format_tool_json(json!({ "ok": true, "tab": info }), None))
        }
        "sidebar_browser_request_handoff" => {
            let tab_id = ctx
                .browser_state
                .resolve_tab_id(req_tab_id)
                .ok_or_else(|| "no open sidebar browser tab found".to_string())?;
            let reason = args
                .get("reason")
                .and_then(Value::as_str)
                .unwrap_or("confirmation");
            let message = args
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("User action required in the sidebar browser.");
            let req = ctx
                .browser_state
                .request_handoff(&tab_id, reason, message, app);
            Ok(format_tool_json(
                json!({ "ok": true, "tab_id": tab_id, "handoff": req }),
                None,
            ))
        }
        "sidebar_browser_get_tab_context" => {
            let tab_id = ctx
                .browser_state
                .resolve_tab_id(req_tab_id)
                .ok_or_else(|| {
                    "no open sidebar browser tab found; open one with sidebar_browser_open first"
                        .to_string()
                })?;
            let webview = ctx
                .browser_state
                .get_webview_for_tab(app, &tab_id)
                .ok_or_else(|| format!("native webview for tab '{tab_id}' is not mounted"))?;
            let expected_url = args.get("expected_url").and_then(Value::as_str);
            ctx.browser_state
                .set_control_phase(&tab_id, Some("agent"), "browsing", app);
            let res = browser_automation::get_tab_context(&webview, &tab_id, expected_url).await;
            ctx.browser_state
                .set_control_phase(&tab_id, None, "idle", app);
            let data = res?;
            ctx.browser_state
                .update_tab_live_metadata(&tab_id, Some(&data.url), Some(&data.title));
            Ok(format_tool_json(json!(data), None))
        }
        "sidebar_browser_snapshot" => {
            let tab_id = ctx
                .browser_state
                .resolve_tab_id(req_tab_id)
                .ok_or_else(|| "no open sidebar browser tab found".to_string())?;
            let webview = ctx
                .browser_state
                .get_webview_for_tab(app, &tab_id)
                .ok_or_else(|| format!("native webview for tab '{tab_id}' is not mounted"))?;
            let mode = args.get("mode").and_then(Value::as_str).unwrap_or("ax");
            let max_elements = args
                .get("max_elements")
                .and_then(Value::as_u64)
                .map(|n| n as usize);
            ctx.browser_state
                .set_control_phase(&tab_id, Some("agent"), "browsing", app);
            let res = browser_automation::snapshot_tab(
                &webview,
                &ctx.browser_state.snapshots,
                &tab_id,
                mode,
                max_elements,
            )
            .await;
            ctx.browser_state
                .set_control_phase(&tab_id, None, "idle", app);
            let mut snap = res?;
            ctx.browser_state
                .update_tab_live_metadata(&tab_id, Some(&snap.url), Some(&snap.title));
            let shot = snap.screenshot_png_base64.take();
            Ok(format_tool_json(json!(snap), shot))
        }
        "sidebar_browser_click" => {
            let tab_id = ctx
                .browser_state
                .resolve_tab_id(req_tab_id)
                .ok_or_else(|| "no open sidebar browser tab found".to_string())?;
            require_mutation_guard(ctx, app, &tab_id, name)?;
            let webview = ctx
                .browser_state
                .get_webview_for_tab(app, &tab_id)
                .ok_or_else(|| format!("native webview for tab '{tab_id}' is not mounted"))?;
            let ref_id = args.get("ref").and_then(Value::as_str);
            let x = args.get("x").and_then(Value::as_f64);
            let y = args.get("y").and_then(Value::as_f64);
            let button = args.get("button").and_then(Value::as_str).unwrap_or("left");
            let click_count = args.get("click_count").and_then(Value::as_u64).unwrap_or(1) as u32;
            ctx.browser_state
                .set_control_phase(&tab_id, Some("agent"), "clicking", app);
            let res = browser_automation::click_tab(
                &webview,
                &ctx.browser_state.snapshots,
                &tab_id,
                ref_id,
                x,
                y,
                button,
                click_count,
            )
            .await;
            ctx.browser_state
                .set_control_phase(&tab_id, None, "idle", app);
            Ok(format_tool_json(res?, None))
        }
        "sidebar_browser_type" => {
            let tab_id = ctx
                .browser_state
                .resolve_tab_id(req_tab_id)
                .ok_or_else(|| "no open sidebar browser tab found".to_string())?;
            require_mutation_guard(ctx, app, &tab_id, name)?;
            let webview = ctx
                .browser_state
                .get_webview_for_tab(app, &tab_id)
                .ok_or_else(|| format!("native webview for tab '{tab_id}' is not mounted"))?;
            let ref_id = args.get("ref").and_then(Value::as_str);
            let text = args
                .get("text")
                .and_then(Value::as_str)
                .ok_or_else(|| "text is required".to_string())?;
            let replace = args
                .get("replace")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let submit = args.get("submit").and_then(Value::as_bool).unwrap_or(false);
            ctx.browser_state
                .set_control_phase(&tab_id, Some("agent"), "typing", app);
            let res = browser_automation::type_tab(
                &webview,
                &ctx.browser_state.snapshots,
                &tab_id,
                ref_id,
                text,
                replace,
                submit,
            )
            .await;
            match res {
                Ok(val) => {
                    ctx.browser_state
                        .set_control_phase(&tab_id, None, "idle", app);
                    Ok(format_tool_json(val, None))
                }
                Err(err) => {
                    if err.starts_with("handoff_required:") {
                        ctx.browser_state.request_handoff(
                            &tab_id,
                            "authentication",
                            "Sign in directly in the sidebar browser, then click Resume.",
                            app,
                        );
                    } else {
                        ctx.browser_state
                            .set_control_phase(&tab_id, None, "idle", app);
                    }
                    Err(err)
                }
            }
        }
        "sidebar_browser_select" => {
            let tab_id = ctx
                .browser_state
                .resolve_tab_id(req_tab_id)
                .ok_or_else(|| "no open sidebar browser tab found".to_string())?;
            require_mutation_guard(ctx, app, &tab_id, name)?;
            let webview = ctx
                .browser_state
                .get_webview_for_tab(app, &tab_id)
                .ok_or_else(|| format!("native webview for tab '{tab_id}' is not mounted"))?;
            let ref_id = args
                .get("ref")
                .and_then(Value::as_str)
                .ok_or_else(|| "ref is required".to_string())?;
            let value = args.get("value").and_then(Value::as_str);
            let label = args.get("label").and_then(Value::as_str);
            ctx.browser_state
                .set_control_phase(&tab_id, Some("agent"), "clicking", app);
            let res = browser_automation::select_tab(
                &webview,
                &ctx.browser_state.snapshots,
                &tab_id,
                ref_id,
                value,
                label,
            )
            .await;
            ctx.browser_state
                .set_control_phase(&tab_id, None, "idle", app);
            Ok(format_tool_json(res?, None))
        }
        "sidebar_browser_pointer" => {
            let tab_id = ctx
                .browser_state
                .resolve_tab_id(req_tab_id)
                .ok_or_else(|| "no open sidebar browser tab found".to_string())?;
            require_mutation_guard(ctx, app, &tab_id, name)?;
            let webview = ctx
                .browser_state
                .get_webview_for_tab(app, &tab_id)
                .ok_or_else(|| format!("native webview for tab '{tab_id}' is not mounted"))?;
            let action = args
                .get("action")
                .and_then(Value::as_str)
                .ok_or_else(|| "action is required".to_string())?;
            ctx.browser_state.set_control_phase(
                &tab_id,
                Some("agent"),
                if action == "scroll" {
                    "scrolling"
                } else {
                    "clicking"
                },
                app,
            );
            let res = browser_automation::pointer_tab(
                &webview,
                &ctx.browser_state.snapshots,
                &tab_id,
                action,
                args.get("ref").and_then(Value::as_str),
                args.get("x").and_then(Value::as_f64),
                args.get("y").and_then(Value::as_f64),
                args.get("to_x").and_then(Value::as_f64),
                args.get("to_y").and_then(Value::as_f64),
                args.get("delta_x").and_then(Value::as_f64),
                args.get("delta_y").and_then(Value::as_f64),
            )
            .await;
            ctx.browser_state
                .set_control_phase(&tab_id, None, "idle", app);
            Ok(format_tool_json(res?, None))
        }
        "sidebar_browser_wait" => {
            let tab_id = ctx
                .browser_state
                .resolve_tab_id(req_tab_id)
                .ok_or_else(|| "no open sidebar browser tab found".to_string())?;
            let webview = ctx
                .browser_state
                .get_webview_for_tab(app, &tab_id)
                .ok_or_else(|| format!("native webview for tab '{tab_id}' is not mounted"))?;
            ctx.browser_state
                .set_control_phase(&tab_id, Some("agent"), "waiting", app);
            let res = browser_automation::wait_tab(
                &webview,
                args.get("text").and_then(Value::as_str),
                args.get("selector").and_then(Value::as_str),
                args.get("url_contains").and_then(Value::as_str),
                args.get("timeout_ms").and_then(Value::as_u64),
            )
            .await;
            ctx.browser_state
                .set_control_phase(&tab_id, None, "idle", app);
            Ok(format_tool_json(res?, None))
        }
        "sidebar_browser_console_logs" => {
            let tab_id = ctx
                .browser_state
                .resolve_tab_id(req_tab_id)
                .ok_or_else(|| "no open sidebar browser tab found".to_string())?;
            let webview = ctx
                .browser_state
                .get_webview_for_tab(app, &tab_id)
                .ok_or_else(|| format!("native webview for tab '{tab_id}' is not mounted"))?;
            let logs = browser_automation::console_logs_tab(&webview).await?;
            Ok(format_tool_json(
                json!({ "ok": true, "tab_id": tab_id, "logs": logs }),
                None,
            ))
        }
        "sidebar_browser_cdp" => {
            let tab_id = ctx
                .browser_state
                .resolve_tab_id(req_tab_id)
                .ok_or_else(|| "no open sidebar browser tab found".to_string())?;
            require_mutation_guard(ctx, app, &tab_id, name)?;
            let webview = ctx
                .browser_state
                .get_webview_for_tab(app, &tab_id)
                .ok_or_else(|| format!("native webview for tab '{tab_id}' is not mounted"))?;
            let method = args
                .get("method")
                .and_then(Value::as_str)
                .ok_or_else(|| "method is required".to_string())?;
            let params = args.get("params").cloned().unwrap_or_else(|| json!({}));
            let res = browser_automation::cdp_raw_tab(&webview, method, params).await?;
            Ok(format_tool_json(res, None))
        }
        other => Err(format!("unknown tool: {other}")),
    }
}

/// Ensures `browser_webview` stays referenced cleanly when tests run without Tauri UI.
#[allow(dead_code)]
fn _assert_browser_webview_linked() {
    let _ = browser_webview::browser_engine_id();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn constant_time_eq_validates_exact_secret() {
        assert!(constant_time_eq("abc123", "abc123"));
        assert!(!constant_time_eq("abc123", "abc124"));
        assert!(!constant_time_eq("abc123", "abc12"));
    }

    #[test]
    fn loopback_mcp_enforces_host_origin_and_token_and_serves_tools() {
        let rt = tokio::runtime::Runtime::new().expect("tokio runtime");
        rt.block_on(async {
            let browser_state = Arc::new(EmbeddedBrowserState::default());
            let manager = SidebarBrowserMcpManager::new(Arc::clone(&browser_state));
            let info = manager.start(None).await.expect("start loopback MCP");
            let client = reqwest::Client::new();

            // 1. Missing token -> 401
            let unauth = client
                .post(&info.mcp_url)
                .json(&json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }))
                .send()
                .await
                .expect("send unauth");
            assert_eq!(unauth.status(), reqwest::StatusCode::UNAUTHORIZED);

            // 2. Origin header present -> 403 (anti-CSRF / cross-origin protection)
            let cross_origin = client
                .post(&info.mcp_url)
                .header("Authorization", format!("Bearer {}", info.token))
                .header("Origin", "https://evil.example")
                .json(&json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }))
                .send()
                .await
                .expect("send cross-origin");
            assert_eq!(cross_origin.status(), reqwest::StatusCode::FORBIDDEN);

            // 3. Valid Bearer token -> initialize + tools/list + list_tabs
            let init = client
                .post(&info.mcp_url)
                .header("Authorization", format!("Bearer {}", info.token))
                .json(&json!({ "jsonrpc": "2.0", "id": 3, "method": "initialize" }))
                .send()
                .await
                .expect("send initialize");
            assert_eq!(init.status(), reqwest::StatusCode::OK);
            let init_body: Value = init.json().await.expect("init json");
            assert_eq!(
                init_body
                    .pointer("/result/serverInfo/name")
                    .and_then(Value::as_str),
                Some("dcc-mcp-sidebar-browser")
            );

            // 4. Capability URL (CueMesh path without custom header) -> tools/list
            let cap_list = client
                .post(&info.capability_mcp_url)
                .json(&json!({ "jsonrpc": "2.0", "id": 4, "method": "tools/list" }))
                .send()
                .await
                .expect("send capability tools/list");
            assert_eq!(cap_list.status(), reqwest::StatusCode::OK);
            let list_body: Value = cap_list.json().await.expect("list json");
            let tools = list_body
                .pointer("/result/tools")
                .and_then(Value::as_array)
                .expect("tools array");
            assert!(tools.len() >= 14);
            assert!(
                tools
                    .iter()
                    .any(|t| t.get("name").and_then(Value::as_str)
                        == Some("sidebar_browser_snapshot"))
            );

            // 5. Call sidebar_browser_list_tabs
            let call = client
                .post(&info.capability_mcp_url)
                .json(&json!({
                    "jsonrpc": "2.0",
                    "id": 5,
                    "method": "tools/call",
                    "params": { "name": "sidebar_browser_list_tabs", "arguments": {} }
                }))
                .send()
                .await
                .expect("call list_tabs");
            assert_eq!(call.status(), reqwest::StatusCode::OK);
            let call_body: Value = call.json().await.expect("call json");
            assert_eq!(
                call_body
                    .pointer("/result/structuredContent/mcp_online")
                    .and_then(Value::as_bool),
                Some(true)
            );

            // 6. Wrong capability token -> 401
            let bad_cap = client
                .post(format!("http://127.0.0.1:{}/s/wrongtoken/mcp", info.port))
                .json(&json!({ "jsonrpc": "2.0", "id": 6, "method": "ping" }))
                .send()
                .await
                .expect("bad cap");
            assert_eq!(bad_cap.status(), reqwest::StatusCode::UNAUTHORIZED);

            manager.shutdown();
        });
    }
}
