//! Tests for the Codex live-call adapter.
//!
//! These run against `tests/support/fake_app_server.mjs`, a stub that speaks
//! the same JSON-RPC as `codex app-server` and journals every request, argument
//! and environment variable so the assertions can be exact.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::live_call::codex::{
    has_custom_endpoint, start_call, voice_args, CodexLaunch, DISABLED_FEATURES,
};
use crate::live_call::rpc::{RpcClient, RpcError};

fn stub_script() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("support")
        .join("fake_app_server.mjs")
}

fn journal_path(name: &str) -> PathBuf {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|value| value.as_nanos())
        .unwrap_or_default();
    std::env::temp_dir().join(format!(
        "dcc-mcp-voice-{name}-{}-{stamp}.jsonl",
        std::process::id()
    ))
}

fn stub_launch(mode: &str, journal: &Path, timeout: Duration) -> CodexLaunch {
    CodexLaunch {
        program: PathBuf::from("node"),
        program_args: vec![stub_script().to_string_lossy().to_string()],
        extra_args: Vec::new(),
        envs: vec![
            ("FAKE_MODE".to_string(), mode.to_string()),
            (
                "FAKE_JOURNAL".to_string(),
                journal.to_string_lossy().to_string(),
            ),
            // Must be stripped before the child starts.
            (
                "OPENAI_API_KEY".to_string(),
                "sk-should-be-removed".to_string(),
            ),
        ],
        cwd: None,
        start_timeout: timeout,
    }
}

fn read_journal(path: &Path) -> Vec<Value> {
    let Ok(text) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    text.lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .collect()
}

fn requests(journal: &[Value], method: &str) -> Vec<Value> {
    journal
        .iter()
        .filter(|entry| entry["kind"] == "request" && entry["method"] == method)
        .map(|entry| entry["params"].clone())
        .collect()
}

fn argv(journal: &[Value]) -> Vec<String> {
    journal
        .iter()
        .find(|entry| entry["kind"] == "argv")
        .and_then(|entry| entry["argv"].as_array())
        .map(|values| {
            values
                .iter()
                .filter_map(|value| value.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default()
}

const OFFER: &str = "v=0\r\no=- 4611700000000000 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\na=group:BUNDLE 0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nc=IN IP4 0.0.0.0\r\na=ice-ufrag:abcd\r\na=ice-pwd:abcdefghijklmnopqrstuvwx\r\na=fingerprint:sha-256 00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF\r\na=setup:actpass\r\na=mid:0\r\na=sendrecv\r\na=rtpmap:111 opus/48000/2\r\n";

#[test]
fn negotiates_a_webrtc_call_on_a_chatgpt_plan() {
    let journal = journal_path("happy");
    let launch = stub_launch("happy", &journal, Duration::from_secs(10));

    let session = start_call(&launch, OFFER, "juniper", "voice-session-1").expect("call starts");
    assert_eq!(session.call.thread_id, "thread-fake-1");
    assert_eq!(session.call.realtime_session_id, "realtime-fake-1");
    assert!(
        session.call.answer_sdp.contains("a=fingerprint"),
        "answer sdp should carry a fingerprint: {}",
        session.call.answer_sdp
    );

    let entries = read_journal(&journal);

    // Voice threads must never be able to touch tools or apps.
    let args = argv(&entries);
    assert!(args.contains(&"app-server".to_string()), "args: {args:?}");
    for feature in DISABLED_FEATURES {
        let index = args
            .iter()
            .position(|value| value == feature)
            .unwrap_or_else(|| panic!("missing --disable for {feature}: {args:?}"));
        assert_eq!(args[index - 1], "--disable");
    }

    // API-key auth would silently bypass the user's subscription.
    let env_entry = entries
        .iter()
        .find(|entry| entry["kind"] == "env")
        .expect("env journal entry");
    assert!(
        env_entry["OPENAI_API_KEY"].is_null(),
        "OPENAI_API_KEY must be stripped, saw {}",
        env_entry["OPENAI_API_KEY"]
    );

    // A voice thread is ephemeral, read-only, and cannot ask for approvals.
    let thread = requests(&entries, "thread/start");
    assert_eq!(thread.len(), 1);
    assert_eq!(thread[0]["ephemeral"], json!(true));
    assert_eq!(thread[0]["sandbox"], json!("read-only"));
    assert_eq!(thread[0]["approvalPolicy"], json!("never"));
    assert_eq!(thread[0]["modelProvider"], json!("openai"));

    // The transport is the whole reason a plan can pay for the call.
    let realtime = requests(&entries, "thread/realtime/start");
    assert_eq!(realtime.len(), 1);
    let params = &realtime[0];
    assert_eq!(params["transport"]["type"], json!("webrtc"));
    assert_eq!(params["transport"]["sdp"], json!(OFFER));
    assert_eq!(params["version"], json!("v3"));
    assert_eq!(params["outputModality"], json!("audio"));
    assert_eq!(params["voice"], json!("juniper"));
    assert_eq!(params["includeStartupContext"], json!(false));
    assert_eq!(params["clientManagedHandoffs"], json!(true));
    assert_eq!(params["voiceSessionId"], json!("voice-session-1"));
    assert!(
        params["prompt"]
            .as_str()
            .unwrap_or_default()
            .contains("voice"),
        "a voice prompt is required"
    );

    // The handshake is ordered: auth is checked before a thread exists.
    let order: Vec<&str> = entries
        .iter()
        .filter(|entry| entry["kind"] == "request")
        .filter_map(|entry| entry["method"].as_str())
        .collect();
    let initialize = order
        .iter()
        .position(|m| *m == "initialize")
        .expect("initialize");
    let thread_start = order
        .iter()
        .position(|m| *m == "thread/start")
        .expect("thread/start");
    let realtime_start = order
        .iter()
        .position(|m| *m == "thread/realtime/start")
        .expect("realtime/start");
    assert!(initialize < thread_start && thread_start < realtime_start);
}

#[test]
fn refuses_a_custom_voice_endpoint() {
    let journal = journal_path("custom-endpoint");
    let launch = stub_launch("custom-endpoint", &journal, Duration::from_secs(5));
    let error = start_call(&launch, OFFER, "juniper", "s1").expect_err("must refuse");
    assert_eq!(error.code, "custom_endpoint_configured");
    assert!(requests(&read_journal(&journal), "thread/start").is_empty());
}

#[test]
fn refuses_api_key_auth() {
    let journal = journal_path("apikey");
    let launch = stub_launch("apikey", &journal, Duration::from_secs(5));
    let error = start_call(&launch, OFFER, "juniper", "s1").expect_err("must refuse");
    assert_eq!(error.code, "auth_required");
    assert!(requests(&read_journal(&journal), "thread/start").is_empty());
}

#[test]
fn surfaces_realtime_errors() {
    let journal = journal_path("error");
    let launch = stub_launch("error", &journal, Duration::from_secs(10));
    let error = start_call(&launch, OFFER, "juniper", "s1").expect_err("must fail");
    assert_eq!(error.code, "realtime_error");
    assert!(error.message.contains("could not start"));
}

#[test]
fn surfaces_an_early_hangup() {
    let journal = journal_path("closed");
    let launch = stub_launch("closed", &journal, Duration::from_secs(10));
    let error = start_call(&launch, OFFER, "juniper", "s1").expect_err("must fail");
    assert_eq!(error.code, "realtime_closed");
}

#[test]
fn times_out_when_the_service_never_answers() {
    let journal = journal_path("slow");
    let launch = stub_launch("slow", &journal, Duration::from_millis(1200));
    let error = start_call(&launch, OFFER, "juniper", "s1").expect_err("must time out");
    assert_eq!(error.code, "timeout");
}

/// Process startup is noisy on Windows, so the timeout semantics are measured
/// on a client that is already running.
#[test]
fn request_timeout_is_honoured() {
    let journal = journal_path("never");
    let launch = stub_launch("happy", &journal, Duration::from_secs(5));
    let client = RpcClient::spawn(
        Path::new(&launch.program),
        &voice_args(&launch),
        None,
        &launch.envs,
    )
    .expect("stub starts");

    let started = Instant::now();
    let error = client
        .request("never/answer", json!({}), Duration::from_millis(300))
        .expect_err("must time out");

    assert!(matches!(error, RpcError::Timeout { .. }), "got {error:?}");
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "timeout should be honoured, took {:?}",
        started.elapsed()
    );
}

#[test]
fn rejects_an_empty_offer_before_spawning() {
    let launch = CodexLaunch::default();
    let error = start_call(&launch, "   ", "juniper", "s1").expect_err("must refuse");
    assert_eq!(error.code, "bad_offer");
}

#[test]
fn speak_and_stop_reach_the_call() {
    let journal = journal_path("control");
    let launch = stub_launch("happy", &journal, Duration::from_secs(10));
    let session = start_call(&launch, OFFER, "juniper", "s1").expect("call starts");

    session.speak("the scene is open").expect("speak works");
    session.stop().expect("stop works");

    let entries = read_journal(&journal);
    let speech = requests(&entries, "thread/realtime/appendSpeech");
    assert_eq!(speech.len(), 1);
    assert_eq!(speech[0]["threadId"], json!("thread-fake-1"));
    assert_eq!(speech[0]["text"], json!("the scene is open"));
    assert_eq!(requests(&entries, "thread/realtime/stop").len(), 1);
}

#[test]
fn forwards_transcript_notifications() {
    let journal = journal_path("transcript");
    let launch = stub_launch("transcript", &journal, Duration::from_secs(10));
    let session = start_call(&launch, OFFER, "juniper", "s1").expect("call starts");

    let client = session.client();
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut delta = None;
    while Instant::now() < deadline && delta.is_none() {
        let Ok(notification) = client.next_notification(Duration::from_millis(500)) else {
            continue;
        };
        if notification["method"] == json!("thread/realtime/transcript/done") {
            delta = notification["params"]["text"].as_str().map(str::to_string);
        }
    }
    assert_eq!(delta.as_deref(), Some("open the scene"));
}

#[test]
fn voice_args_keep_the_subcommand_first() {
    let launch = CodexLaunch {
        program: PathBuf::from("codex"),
        program_args: vec!["--profile".to_string(), "work".to_string()],
        extra_args: vec!["--search".to_string()],
        envs: Vec::new(),
        cwd: None,
        start_timeout: Duration::from_secs(1),
    };
    let args = voice_args(&launch);
    assert_eq!(args[0], "--profile");
    assert_eq!(args[2], "app-server");
    assert_eq!(args.last().map(String::as_str), Some("--search"));
}

#[test]
fn detects_custom_endpoints_in_config() {
    assert!(has_custom_endpoint(&json!({
        "experimental_realtime_ws_base_url": "wss://example.test"
    })));
    assert!(!has_custom_endpoint(&json!({})));
    assert!(!has_custom_endpoint(&json!({
        "experimental_realtime_ws_base_url": null
    })));
}

#[test]
fn hanging_up_lets_the_process_exit() {
    let journal = journal_path("hangup");
    let launch = stub_launch("happy", &journal, Duration::from_secs(10));

    let client = RpcClient::spawn(
        Path::new(&launch.program),
        &voice_args(&launch),
        None,
        &launch.envs,
    )
    .expect("stub starts");
    // A fresh process may still be loading when spawn returns. Its exit
    // handler must be installed before we can observe a graceful hangup.
    client
        .request("initialize", json!({}), launch.start_timeout)
        .expect("voice server is ready before hangup");
    drop(client);

    let deadline = Instant::now() + Duration::from_secs(6);
    while Instant::now() < deadline {
        if read_journal(&journal)
            .iter()
            .any(|entry| entry["kind"] == "exit")
        {
            return;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    panic!("the voice process should exit after its client is dropped");
}

#[test]
fn delegation_forwards_speech_and_speaks_the_reply() {
    use std::sync::mpsc;

    let journal = journal_path("delegation");
    let launch = stub_launch("delegation", &journal, Duration::from_secs(10));
    let codex_session = start_call(&launch, OFFER, "juniper", "s1").expect("call starts");

    let client = codex_session.client();
    let delegate = crate::live_call::agent::start_delegate(client, None, Duration::from_secs(5))
        .expect("worker thread starts");
    assert_eq!(delegate.thread_id, "thread-fake-worker");

    let inner = std::sync::Arc::new(codex_session);
    let session = std::sync::Arc::new(crate::live_call::LiveCallSession::new(
        "s1".to_string(),
        inner,
    ));

    let (tx, rx) = mpsc::channel();
    crate::live_call::pump_session(session, Some(delegate), move |event| {
        let _ = tx.send(event);
    });

    let deadline = Instant::now() + Duration::from_secs(8);
    let mut replies = Vec::new();
    while Instant::now() < deadline && replies.len() < 2 {
        if let Ok(event) = rx.recv_timeout(Duration::from_millis(300)) {
            if event.kind == "agentReply" {
                replies.push(event.text.unwrap_or_default());
            }
        }
    }

    assert!(
        replies
            .iter()
            .any(|line| line.contains("The scene is open")),
        "first sentence should be spoken: {replies:?}"
    );
    assert!(
        replies
            .iter()
            .any(|line| line.contains("Three objects are selected")),
        "trailing text should be spoken at turn end: {replies:?}"
    );

    let entries = read_journal(&journal);
    let turns = requests(&entries, "turn/start");
    assert_eq!(turns.len(), 1, "one spoken request should start one turn");
    assert_eq!(turns[0]["threadId"], json!("thread-fake-worker"));
    assert_eq!(turns[0]["input"][0]["text"], json!("open the scene"));

    let spoken = requests(&entries, "thread/realtime/appendSpeech");
    assert!(
        spoken.iter().any(|params| params["text"]
            .as_str()
            .unwrap_or_default()
            .contains("The scene is open")),
        "the call should read the agent reply: {spoken:?}"
    );
    assert!(
        spoken
            .iter()
            .all(|params| params["threadId"] == json!("thread-fake-1")),
        "speech must go to the realtime thread, not the worker"
    );
}

#[test]
fn state_stop_all_terminates_active_session_and_rejects_late_insert() {
    let journal = journal_path("stop-all");
    let launch = stub_launch("happy", &journal, Duration::from_secs(10));
    let codex_session = start_call(&launch, OFFER, "juniper", "s-stop-all").expect("call starts");
    let session = std::sync::Arc::new(crate::live_call::LiveCallSession::new(
        "s-stop-all".to_string(),
        std::sync::Arc::new(codex_session),
    ));

    // Keep a pump thread holding an extra Arc<LiveCallSession> to prove stop_all terminates
    // the backing process tree without waiting for Drop.
    crate::live_call::pump_session(std::sync::Arc::clone(&session), None, |_| {});

    let state = crate::live_call::LiveCallState::default();
    state.insert(std::sync::Arc::clone(&session));
    assert_eq!(state.active_count(), 1);

    state.stop_all();
    assert_eq!(state.active_count(), 0);
    assert!(session.client().is_closed());

    let deadline = Instant::now() + Duration::from_secs(4);
    let mut exited = false;
    while Instant::now() < deadline {
        if read_journal(&journal)
            .iter()
            .any(|entry| entry["kind"] == "exit")
        {
            exited = true;
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    assert!(
        exited,
        "stop_all must terminate the live-call child even while pump_session holds an Arc"
    );

    // Late inserts after stop_all must be dropped instead of retained.
    state.insert(session);
    assert_eq!(state.active_count(), 0);
}

/// Real-codex smoke test. Run with:
/// `cargo test --manifest-path src-tauri/Cargo.toml live_smoke -- --ignored --nocapture`
///
/// It negotiates a real call against the ChatGPT Live service using a synthetic
/// SDP offer. Media is not exercised; the point is that the plan authorises the
/// session and an answer SDP comes back.
#[test]
#[ignore]
fn live_smoke_negotiates_against_real_codex() {
    let launch = CodexLaunch::default();
    let session = start_call(&launch, OFFER, "juniper", "smoke-session")
        .expect("a real ChatGPT plan should start a call");
    println!("thread={}", session.call.thread_id);
    println!("realtime={}", session.call.realtime_session_id);
    assert!(session.call.answer_sdp.contains("m=audio"));
    assert!(session.call.answer_sdp.contains("a=fingerprint"));
    session.stop().expect("stop works");
}
