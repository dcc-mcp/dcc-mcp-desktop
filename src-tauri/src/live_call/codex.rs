//! Codex provider for live voice calls.
//!
//! The call is backed by `codex app-server` over WebRTC: the renderer creates
//! the SDP offer, this module starts a throwaway read-only thread and asks the
//! ChatGPT Live call service to negotiate the media path. ChatGPT subscription
//! auth is required; API-key auth is rejected on purpose so a user's plan is
//! what pays for the call.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::preflight;
use super::rpc::{RpcClient, RpcError};

/// Feature gates disabled for a voice thread: the realtime model must never
/// reach for tools, apps or image generation on its own.
pub const DISABLED_FEATURES: [&str; 6] = [
    "apps",
    "plugins",
    "hooks",
    "multi_agent",
    "multi_agent_v2",
    "image_generation",
];

/// The system prompt that turns a realtime model into a mouthpiece: it greets,
/// waits, and reads whatever the agent writes. It never does the work itself.
pub const VOICE_PROMPT: &str = "You are the voice for a dcc-mcp call. The desktop app sends the person's requests to their agent. Briefly acknowledge in the person's language while waiting. Read the agent's replies exactly when the app sends them. Use work updates only to answer questions about progress. Leave work and tool calls to the agent.";

/// Config keys that would point Codex at a non-ChatGPT voice backend. A live
/// call through this module must always use the first-party call service.
pub const CUSTOM_ENDPOINT_KEYS: [&str; 2] = [
    "experimental_realtime_ws_base_url",
    "experimental_realtime_webrtc_call_base_url",
];

const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct LiveCallError {
    pub code: String,
    pub message: String,
}

impl LiveCallError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
        }
    }

    pub fn from_rpc(error: RpcError) -> Self {
        match error {
            RpcError::Timeout { .. } => LiveCallError::new(
                "timeout",
                "Codex did not answer in time. Try the call again.",
            ),
            RpcError::Closed => LiveCallError::new(
                "process_exited",
                "The Codex voice process exited. Check the Codex install and sign-in.",
            ),
            other => LiveCallError::new("rpc_failed", other.to_string()),
        }
    }
}

impl std::fmt::Display for LiveCallError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for LiveCallError {}

#[derive(Debug, Clone)]
pub struct CodexLaunch {
    pub program: PathBuf,
    /// Arguments for the program itself, before the `app-server` subcommand.
    /// Used by tests to run a script through `node`.
    pub program_args: Vec<String>,
    /// Extra flags forwarded to `codex`.
    pub extra_args: Vec<String>,
    /// Extra environment variables for the child process (used by tests).
    pub envs: Vec<(String, String)>,
    pub cwd: Option<PathBuf>,
    /// How long the handshake may take in total.
    pub start_timeout: Duration,
}

impl Default for CodexLaunch {
    fn default() -> Self {
        Self {
            program: PathBuf::from("codex"),
            program_args: Vec::new(),
            extra_args: Vec::new(),
            envs: Vec::new(),
            cwd: None,
            start_timeout: Duration::from_secs(25),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CallStarted {
    pub thread_id: String,
    pub realtime_session_id: String,
    pub answer_sdp: String,
}

impl std::fmt::Debug for CodexSession {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CodexSession")
            .field("thread_id", &self.call.thread_id)
            .field("realtime_session_id", &self.call.realtime_session_id)
            .finish_non_exhaustive()
    }
}

pub struct CodexSession {
    client: Arc<RpcClient>,
    pub call: CallStarted,
}

impl CodexSession {
    /// Push speakable text into the live call. The realtime model reads it.
    pub fn speak(&self, text: &str) -> Result<(), LiveCallError> {
        self.client
            .request(
                "thread/realtime/appendSpeech",
                json!({ "threadId": self.call.thread_id, "text": text }),
                REQUEST_TIMEOUT,
            )
            .map(|_| ())
            .map_err(LiveCallError::from_rpc)
    }

    /// End the live call and terminate the backing process tree even if a pump thread still
    /// holds a clone of `Arc<RpcClient>`.
    pub fn stop(&self) -> Result<(), LiveCallError> {
        let result = self
            .client
            .request(
                "thread/realtime/stop",
                json!({ "threadId": self.call.thread_id }),
                REQUEST_TIMEOUT,
            )
            .map(|_| ())
            .map_err(LiveCallError::from_rpc);
        self.client.shutdown(Duration::from_millis(600));
        result
    }

    /// Bounded shutdown path used when the desktop app is exiting so a stuck child or blocked
    /// `stdin` writer can never delay teardown.
    pub fn force_stop(&self) {
        // Run the cooperative stop request on a helper thread with an independent wall-clock
        // deadline so a blocked `write_line` holding the stdin mutex cannot stall termination.
        let client = Arc::clone(&self.client);
        let thread_id = self.call.thread_id.clone();
        let (done_tx, done_rx) = std::sync::mpsc::channel::<()>();
        let _ = std::thread::Builder::new()
            .name("dcc-live-call-stop".to_string())
            .spawn(move || {
                let _ = client.request(
                    "thread/realtime/stop",
                    json!({ "threadId": thread_id }),
                    Duration::from_millis(400),
                );
                let _ = done_tx.send(());
            });
        let _ = done_rx.recv_timeout(Duration::from_millis(400));
        self.client.shutdown(Duration::from_millis(300));
    }

    pub fn client(&self) -> &Arc<RpcClient> {
        &self.client
    }

    pub fn thread_id(&self) -> &str {
        &self.call.thread_id
    }
}

/// Build the argument list for the voice child process.
pub fn voice_args(launch: &CodexLaunch) -> Vec<String> {
    let mut args = launch.program_args.clone();
    args.push("app-server".to_string());
    for feature in DISABLED_FEATURES {
        args.push("--disable".to_string());
        args.push(feature.to_string());
    }
    args.extend(launch.extra_args.iter().cloned());
    args
}

/// True when the config points voice calls at a custom backend.
pub fn has_custom_endpoint(config: &Value) -> bool {
    CUSTOM_ENDPOINT_KEYS.iter().any(|key| {
        config
            .get(*key)
            .map(|value| !value.is_null())
            .unwrap_or(false)
    })
}

fn notification_field<'a>(params: &'a Value, field: &str) -> Option<&'a str> {
    params.get(field).and_then(Value::as_str)
}

fn belongs_to_thread(params: &Value, thread_id: &str) -> bool {
    match params.get("threadId").and_then(Value::as_str) {
        Some(value) => value == thread_id,
        None => true,
    }
}

/// Start a live call. `offer_sdp` comes from the renderer's `RTCPeerConnection`.
pub fn start_call(
    launch: &CodexLaunch,
    offer_sdp: &str,
    voice: &str,
    voice_session_id: &str,
) -> Result<CodexSession, LiveCallError> {
    if offer_sdp.trim().is_empty() {
        return Err(LiveCallError::new("bad_offer", "The call offer was empty."));
    }

    let args = voice_args(launch);
    let client = RpcClient::spawn(
        Path::new(&launch.program),
        &args,
        launch.cwd.as_deref(),
        &launch.envs,
    )
    .map_err(LiveCallError::from_rpc)?;

    client
        .request(
            "initialize",
            json!({
                "clientInfo": {
                    "name": "dcc-mcp-desktop",
                    "title": "dcc-mcp Desktop",
                    "version": env!("CARGO_PKG_VERSION"),
                },
                "capabilities": { "experimentalApi": true, "requestAttestation": false },
            }),
            launch.start_timeout,
        )
        .map_err(LiveCallError::from_rpc)?;
    client
        .notify("initialized")
        .map_err(LiveCallError::from_rpc)?;

    let config_response = client
        .request(
            "config/read",
            json!({ "cwd": launch.cwd, "includeLayers": false }),
            REQUEST_TIMEOUT,
        )
        .map_err(LiveCallError::from_rpc)?;
    let config = config_response
        .get("config")
        .cloned()
        .unwrap_or(Value::Null);
    if has_custom_endpoint(&config) {
        return Err(LiveCallError::new(
            "custom_endpoint_configured",
            "Remove custom Codex voice endpoints to use the ChatGPT Live call service.",
        ));
    }

    let account = client
        .request(
            "account/read",
            json!({ "refreshToken": false }),
            REQUEST_TIMEOUT,
        )
        .map_err(LiveCallError::from_rpc)?;

    // Both failure modes are checked before a thread exists, so the user gets a
    // sentence they can act on instead of a gateway's endpoint listing.
    match preflight::evaluate(&account, &config) {
        preflight::Preflight::Ready => {}
        verdict => {
            return Err(LiveCallError::new(verdict.code(), verdict.message()));
        }
    }

    let thread = client
        .request(
            "thread/start",
            json!({
                "cwd": launch.cwd,
                "ephemeral": true,
                "environments": [],
                "sandbox": "read-only",
                "approvalPolicy": "never",
                "modelProvider": "openai",
            }),
            launch.start_timeout,
        )
        .map_err(LiveCallError::from_rpc)?;
    let thread_id = thread
        .get("thread")
        .and_then(|value| value.get("id"))
        .and_then(Value::as_str)
        .ok_or_else(|| LiveCallError::new("thread_failed", "Codex did not return a thread id."))?
        .to_string();

    client
        .request(
            "thread/realtime/start",
            json!({
                "threadId": thread_id,
                "outputModality": "audio",
                "version": "v3",
                "voice": voice,
                "voiceSessionId": voice_session_id,
                "includeStartupContext": false,
                "clientManagedHandoffs": true,
                "transport": { "type": "webrtc", "sdp": offer_sdp },
                "prompt": VOICE_PROMPT,
            }),
            launch.start_timeout,
        )
        .map_err(LiveCallError::from_rpc)?;

    let deadline = Instant::now() + launch.start_timeout;
    let mut answer_sdp: Option<String> = None;
    let mut realtime_session_id: Option<String> = None;

    while Instant::now() < deadline && (answer_sdp.is_none() || realtime_session_id.is_none()) {
        let remaining = deadline.saturating_duration_since(Instant::now());
        let notification = match client.next_notification(remaining) {
            Ok(value) => value,
            Err(RpcError::Timeout { .. }) => break,
            Err(error) => return Err(LiveCallError::from_rpc(error)),
        };
        let method = notification
            .get("method")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let params = notification.get("params").cloned().unwrap_or(Value::Null);
        if !belongs_to_thread(&params, &thread_id) {
            continue;
        }
        match method {
            "thread/realtime/sdp" => {
                if let Some(sdp) = notification_field(&params, "sdp") {
                    answer_sdp = Some(sdp.to_string());
                }
            }
            "thread/realtime/started" => {
                if let Some(id) = notification_field(&params, "realtimeSessionId") {
                    realtime_session_id = Some(id.to_string());
                }
            }
            "thread/realtime/error" => {
                let message = notification_field(&params, "message")
                    .unwrap_or("the live call could not start")
                    .to_string();
                return Err(LiveCallError::new("realtime_error", message));
            }
            "thread/realtime/closed" => {
                let reason = notification_field(&params, "reason")
                    .unwrap_or("the live call closed during startup")
                    .to_string();
                return Err(LiveCallError::new("realtime_closed", reason));
            }
            _ => {}
        }
    }

    let answer_sdp = answer_sdp
        .ok_or_else(|| LiveCallError::new("timeout", "Codex did not send an SDP answer."))?;
    let realtime_session_id = realtime_session_id.ok_or_else(|| {
        LiveCallError::new("timeout", "Codex did not confirm the live call session.")
    })?;

    Ok(CodexSession {
        client,
        call: CallStarted {
            thread_id,
            realtime_session_id,
            answer_sdp,
        },
    })
}
