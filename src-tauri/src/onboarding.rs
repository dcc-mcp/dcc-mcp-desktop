//! The desktop owns discovery, immutable courses and the verification channel.
pub mod bound_channels;
mod coach;
mod guide_protocol;
pub mod live;
mod native_surface;
pub mod practice;
mod trusted_app;
use crate::commands;
use crate::workbench_bridge::{
    infer_dcc_app_from_server_name, parse_gateway_instances_payload, validate_loopback_http_url,
    LiveDccEndpoint,
};
use dcc_mcp_sdk::control_plane::DccControlPlane;
use guidekit::runtime::{Course, Event, Input, Kind, Message, Runtime, Step};
pub use practice::Practice;
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, WebviewWindow};

const GUIDE: &str = include_str!("../../config/dcc-buddy-guide.json");

pub fn preview() -> bool {
    cfg!(windows)
        && crate::desktop_lifecycle::is_isolated_mode()
        && std::env::var("DCC_BUDDY_GUIDE_PREVIEW").as_deref() == Ok("1")
}

#[cfg(windows)]
pub fn limit_preview(
    handler: impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static,
) -> impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static {
    let restricted = preview();
    move |invoke| {
        let companion = invoke.message.webview().label() == "guide-coach";
        let event_listener = matches!(
            invoke.message.command(),
            "plugin:event|listen" | "plugin:event|unlisten"
        );
        if companion && !event_listener && invoke.message.command() != "guide_coach_done" {
            invoke.resolver.reject("Unavailable in the guide companion");
            return true;
        }
        if restricted
            && !(event_listener && (companion || invoke.message.webview().label() == "main"))
            && !matches!(
                invoke.message.command(),
                "complete_startup"
                    | "guide_instances"
                    | "evaluate_dcc_onboarding"
                    | "practice_command"
                    | "practice_subscribe"
                    | "live_guide"
                    | "guide_coach_done"
                    | "verify_live_channel"
                    | "read_bound_channels"
                    | "scan_dcc_installations"
                    | "quit_app"
            )
        {
            invoke.resolver.reject("Unavailable in the isolated guide");
            return true;
        }
        handler(invoke)
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Target {
    id: String,
    dcc_app: String,
    port: u16,
    pid: Option<u32>,
    host_pid: Option<u32>,
    launch_id: Option<String>,
}

impl Target {
    fn matches(&self, endpoint: &LiveDccEndpoint) -> bool {
        self.id == endpoint.id
            && self.dcc_app.eq_ignore_ascii_case(&endpoint.dcc_app)
            && self.port == endpoint.port
            && self.pid == endpoint.pid
            && self.host_pid == endpoint.host_pid
            && self.launch_id == endpoint.launch_id
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Observation {
    detected: bool,
    selected: bool,
    target: Option<Target>,
    verify: bool,
}

fn connection_course() -> Result<Course, String> {
    let source: Value = serde_json::from_str(GUIDE).map_err(|_| "invalid_course")?;
    let steps = source["steps"]
        .as_array()
        .ok_or("missing_steps")?
        .iter()
        .map(|entry| {
            let id = entry["id"].as_str().ok_or("invalid_step")?.to_owned();
            Ok(Step {
                surface: "client".into(),
                anchor: id.clone(),
                instruction: Message::Literal(
                    entry["instruction"]
                        .as_str()
                        .ok_or("missing_instruction")?
                        .into(),
                ),
                kind: if id == "verify" {
                    Kind::Verify
                } else {
                    Kind::Fact
                },
                target: None,
                id,
            })
        })
        .collect::<Result<Vec<_>, String>>()?;
    Ok(Course {
        id: source["id"].as_str().ok_or("invalid_guide")?.into(),
        version: 1,
        steps,
    })
}

// Rebuild a fresh, single-use attempt for every immutable selection snapshot.
// No prior successful check is ever carried into another observation.
fn observe(observation: &Observation, connected: bool, now: u64) -> Result<Runtime, String> {
    let mut rt = Runtime::start(connection_course()?, uuid::Uuid::new_v4().to_string(), now)?;
    for (name, value) in [
        ("detect", observation.detected),
        ("select", observation.selected),
        ("connect", connected),
    ] {
        if !value {
            break;
        }
        rt.apply(
            now,
            Event {
                binding: rt.binding(),
                input: Input::Fact {
                    name: name.into(),
                    value,
                },
            },
        )?;
    }
    Ok(rt)
}

fn decision(rt: &Runtime) -> Value {
    let state = rt.state();
    let done = state["status"] == "completed";
    json!({"status":if done {"completed"}else{"active"},
        "step_id":if done {Value::Null}else{state["step"]["id"].clone()},
        "instruction":state["step"]["instruction"], "runtime":state})
}

async fn inventory(plane: &DccControlPlane) -> Result<Vec<LiveDccEndpoint>, String> {
    if !plane.target().is_local() {
        return Err("local_profile_required".into());
    }
    let payload = plane
        .list_instances()
        .await
        .map_err(|_| "registry_unavailable")?;
    Ok(parse_gateway_instances_payload(&payload))
}

fn valid_initialize(value: &Value, id: &str, app: &str) -> bool {
    let result = &value["result"];
    value["jsonrpc"] == "2.0"
        && value["id"] == id
        && value.get("error").is_none()
        && result["protocolVersion"]
            .as_str()
            .is_some_and(|v| !v.trim().is_empty())
        && result["capabilities"].is_object()
        && result["serverInfo"]["version"]
            .as_str()
            .is_some_and(|v| !v.trim().is_empty())
        && result["serverInfo"]["name"]
            .as_str()
            .and_then(infer_dcc_app_from_server_name)
            .is_some_and(|name| name.eq_ignore_ascii_case(app))
}

async fn handshake(endpoint: &LiveDccEndpoint, id: &str) -> Option<()> {
    let (url, _) = validate_loopback_http_url(&endpoint.endpoint_url).ok()?;
    if url.port_or_known_default() != Some(endpoint.port)
        || url.path().trim_end_matches('/') != "/mcp"
        || url.query().is_some()
        || endpoint.pid.is_none()
    {
        return None;
    }
    let response = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(3))
        .build()
        .ok()?
        .post(url)
        .header("Accept", "application/json, text/event-stream")
        .json(
            &json!({"jsonrpc":"2.0","id":id,"method":"initialize","params":{
            "protocolVersion":"2025-03-26","capabilities":{},
            "clientInfo":{"name":"dcc-buddy","version":env!("CARGO_PKG_VERSION")}}}),
        )
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    #[cfg(windows)]
    {
        let socket = response
            .extensions()
            .get::<hyper_util::client::legacy::connect::HttpInfo>()?;
        if !dcc_mcp_desktop::embedded_assistant::matches_local_peer(
            socket.remote_addr(),
            socket.local_addr(),
            endpoint.pid?,
        ) {
            return None;
        }
    }
    let body = response.text().await.ok()?;
    let value = serde_json::from_str::<Value>(&body).ok().or_else(|| {
        body.lines()
            .find_map(|line| serde_json::from_str::<Value>(line.strip_prefix("data:")?.trim()).ok())
    })?;
    valid_initialize(&value, id, &endpoint.dcc_app).then_some(())
}

async fn evaluate(
    observation: Observation,
    plane: Option<&DccControlPlane>,
) -> Result<Value, String> {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "clock_error")?
        .as_millis() as u64;
    let started = std::time::Instant::now();
    let Some(target) = observation
        .target
        .as_ref()
        .filter(|_| observation.detected && observation.selected)
    else {
        return Ok(decision(&observe(&observation, false, now)?));
    };
    let plane = plane.ok_or("no_control_plane")?;
    let Some(endpoint) = inventory(plane)
        .await?
        .into_iter()
        .find(|ep| target.matches(ep))
    else {
        return Ok(decision(&observe(&observation, false, now)?));
    };
    let mut rt = observe(&observation, true, now)?;
    if observation.verify {
        rt.apply(
            now,
            Event {
                binding: rt.binding(),
                input: Input::Request {},
            },
        )?;
        let binding = rt.binding();
        let ok = handshake(&endpoint, &binding.session_id).await.is_some();
        let still_live = inventory(plane)
            .await?
            .iter()
            .any(|ep| target.matches(ep) && ep.endpoint_url == endpoint.endpoint_url);
        if !still_live {
            return Ok(decision(&observe(&observation, false, now)?));
        }
        rt.apply(
            now + started.elapsed().as_millis() as u64,
            Event {
                binding,
                input: if ok {
                    Input::Success {}
                } else {
                    Input::Failure {}
                },
            },
        )?;
    }
    Ok(decision(&rt))
}

#[tauri::command]
pub async fn guide_instances<R: tauri::Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
) -> Result<Vec<LiveDccEndpoint>, String> {
    if window.label() != "main" {
        return Err("wrong_window".into());
    }
    inventory(&commands::control_plane_for(&app)?).await
}

#[tauri::command]
pub async fn evaluate_dcc_onboarding<R: tauri::Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    observation: Observation,
) -> Result<Value, String> {
    if window.label() != "main" {
        return Err("wrong_window".into());
    }
    let plane = observation
        .target
        .as_ref()
        .map(|_| commands::control_plane_for(&app))
        .transpose()?;
    evaluate(observation, plane.as_ref()).await
}

#[cfg(test)]
mod tests;
