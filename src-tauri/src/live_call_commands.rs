use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Runtime, State};

use crate::live_call::codex::{self, CodexLaunch};
use crate::live_call::rpc::resolve_program;
use crate::live_call::{pump_session, LiveCallError, LiveCallSession, LiveCallState};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveCallStartRequest {
    pub offer_sdp: String,
    pub voice: Option<String>,
    pub agent_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveCallStartResult {
    pub session_id: String,
    pub thread_id: String,
    pub realtime_session_id: String,
    pub answer_sdp: String,
    pub agent_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveCallCapabilities {
    pub provider: String,
    pub available: bool,
    pub detail: String,
    pub active_sessions: usize,
}

/// Where the Codex voice process comes from. An explicit override keeps the
/// local experience build testable against a stub.
fn launch_from_env() -> CodexLaunch {
    let mut launch = CodexLaunch::default();
    if let Ok(program) = std::env::var("DCC_MCP_VOICE_CODEX") {
        if !program.trim().is_empty() {
            launch.program = program.into();
        }
    }
    launch
}

#[tauri::command]
pub async fn live_call_start<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, LiveCallState>,
    request: LiveCallStartRequest,
) -> Result<LiveCallStartResult, LiveCallError> {
    let session_id = state.new_session_id();
    let voice = request
        .voice
        .clone()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| "juniper".to_string());
    let launch = launch_from_env();

    let codex_session = std::sync::Arc::new(codex::start_call(
        &launch,
        &request.offer_sdp,
        &voice,
        &session_id,
    )?);
    let call = codex_session.call.clone();

    let session = std::sync::Arc::new(LiveCallSession::new(
        session_id.clone(),
        std::sync::Arc::clone(&codex_session),
    ));
    state.insert(std::sync::Arc::clone(&session));

    // The agent runs in a second, read-only thread so the realtime model stays a
    // mouthpiece. A failure here degrades to voice-only, not to no call.
    let delegate = crate::live_call::agent::start_delegate(
        session.client(),
        launch.cwd.as_deref(),
        std::time::Duration::from_secs(20),
    )
    .ok();

    let event_app = app.clone();
    pump_session(session, delegate, move |event| {
        let _ = event_app.emit("live-call-event", event);
    });

    Ok(LiveCallStartResult {
        session_id,
        thread_id: call.thread_id,
        realtime_session_id: call.realtime_session_id,
        answer_sdp: call.answer_sdp,
        agent_id: request.agent_id,
    })
}

#[tauri::command]
pub async fn live_call_speak<R: Runtime>(
    _app: AppHandle<R>,
    state: State<'_, LiveCallState>,
    session_id: String,
    text: String,
) -> Result<(), LiveCallError> {
    let session = state
        .get(&session_id)
        .ok_or_else(|| LiveCallError::new("no_session", "That call is no longer running."))?;
    session.speak(&text)
}

#[tauri::command]
pub async fn live_call_stop<R: Runtime>(
    _app: AppHandle<R>,
    state: State<'_, LiveCallState>,
    session_id: String,
) -> Result<(), LiveCallError> {
    if let Some(session) = state.remove(&session_id) {
        let _ = session.stop();
    }
    Ok(())
}

#[tauri::command]
pub fn live_call_capabilities(state: State<'_, LiveCallState>) -> LiveCallCapabilities {
    let launch = launch_from_env();
    let available = resolve_program(&launch.program)
        .map(|program| {
            std::process::Command::new(program)
                .arg("--version")
                .output()
                .map(|output| output.status.success())
                .unwrap_or(false)
        })
        .unwrap_or(false);
    LiveCallCapabilities {
        provider: "codex".to_string(),
        available,
        detail: if available {
            "Codex CLI detected. Live calls use your ChatGPT plan over WebRTC.".to_string()
        } else {
            "Install the Codex CLI and sign in with a ChatGPT plan to use live calls.".to_string()
        },
        active_sessions: state.active_count(),
    }
}
