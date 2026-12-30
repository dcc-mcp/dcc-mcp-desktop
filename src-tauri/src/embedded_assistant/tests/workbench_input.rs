//! Synthetic payloads, a loopback registration fixture and inert dictation sinks only.
use super::*;
use crate::embedded_assistant::{tests::history_scope, Envelope, Grants, Operation, VERSION};
use axum::{http::HeaderMap, routing::get, Json, Router};
use std::sync::atomic::{AtomicBool, AtomicU16};
use tokio::net::TcpListener;

#[path = "workbench_input_links.rs"]
mod link_tests;

fn wire(action: &str) -> Value {
    let mut wire = json!({
        "version":1,"port":41001,"webSha256":"a".repeat(64),
        "frameId":Uuid::new_v4(),"action":action,
    });
    if matches!(action, "start" | "read" | "finish" | "cancel") {
        wire["recordingId"] = json!(Uuid::new_v4());
    }
    if action == "start" {
        wire["language"] = json!("zh-CN");
    }
    if action == "revealFile" {
        wire["path"] = json!("C:/art/cube.ma");
    }
    if action == "selectObject" {
        wire["scene"] = json!("C:/art/cube.ma");
        wire["object"] = json!("|group|model:cube");
    }
    wire
}

#[test]
fn every_action_has_an_exact_flat_wire() {
    for action in [
        "capabilities",
        "pickFolder",
        "revealFile",
        "selectObject",
        "start",
        "read",
        "finish",
        "cancel",
    ] {
        let input = wire(action);
        assert!(Request::parse(&input).is_ok());
        for key in input.as_object().unwrap().keys() {
            let mut missing = input.clone();
            missing.as_object_mut().unwrap().remove(key);
            assert!(Request::parse(&missing).is_err(), "{action} missing {key}");
            let mut null = input.clone();
            null[key.as_str()] = Value::Null;
            assert!(Request::parse(&null).is_err());
        }
        for key in [
            "sessionId",
            "workspaceId",
            "grant",
            "headers",
            "token",
            "authorization",
            "directory",
            "path",
            "object",
            "scene",
            "script",
            "trusted",
            "actionId",
            "pid",
            "tool_slug",
            "command",
            "url",
            "request",
            "hostPid",
            "instanceId",
            "payload",
            "recordingId",
            "language",
        ] {
            if input.get(key).is_none() {
                let mut extra = input.clone();
                extra[key] = Value::Null;
                assert!(Request::parse(&extra).is_err(), "{action} accepts {key}");
            }
        }
    }
    for other in [
        json!([]),
        json!(null),
        json!({"request":wire("start")}),
        wire("invoke"),
    ] {
        assert!(Request::parse(&other).is_err());
    }
}

#[test]
fn rejects_noncanonical_scalars_even_if_the_field_count_is_unchanged() {
    let mut good = wire("start");
    good["language"] = json!("en-US");
    assert!(Request::parse(&good).is_ok());
    for (key, value) in [
        ("version", json!(2)),
        ("version", json!(1.0)),
        ("version", json!(true)),
        ("port", json!(0)),
        ("port", json!(65536)),
        ("port", json!("41001")),
        ("port", json!(-1)),
        ("port", json!(1.1)),
        ("webSha256", json!("A".repeat(64))),
        ("webSha256", json!("0".repeat(63))),
        ("webSha256", json!("g".repeat(64))),
        ("language", json!("en-us")),
        ("language", json!("fr-FR")),
        ("action", json!("read")),
    ] {
        let mut invalid = good.clone();
        invalid[key] = value;
        assert!(Request::parse(&invalid).is_err(), "{key}");
    }
    for key in ["frameId", "recordingId"] {
        for bad in [
            "",
            "session-a",
            "00000000-0000-0000-0000-000000000000",
            "00000000-0000-4000-8000-000000000000",
            "12345678-abcd-4111-c000-123456789abc",
            "12345678-abcd-1111-8000-123456789abc",
            "12345678-ABCD-4111-8000-123456789abc",
            "12345678abcd41118000123456789abc",
            "{12345678-abcd-4111-8000-123456789abc}",
        ] {
            let mut invalid = good.clone();
            invalid[key] = json!(bad);
            assert!(Request::parse(&invalid).is_err(), "{key}: {bad}");
        }
    }
}

fn blank() -> Value {
    json!({"agent":{"id":AGENT_ID},"sessions":[],"sessionId":null,"runs":[]})
}

#[test]
fn capability_reply_is_flat_bounded_and_has_no_recognizer_metadata() {
    assert_eq!(capabilities(&[]), json!({"folder":true,"languages":[]}));
    assert_eq!(
        capabilities(&["en-US", "unsupported", "zh-CN", "en-US"]),
        json!({"folder":true,"languages":["zh-CN","en-US"]})
    );
    assert!(matches!(
        serde_json::from_value::<Operation>(json!("workbenchInput")),
        Ok(Operation::WorkbenchInput)
    ));
}

#[test]
fn a_portable_selection_or_pending_turn_cannot_publish_inputs() {
    assert!(empty_outer(&blank()));
    for (k, v) in [
        ("agent", json!({"id":"other"})),
        ("sessions", json!([{"id":"s"}])),
        ("sessionId", json!("s")),
        ("runs", json!([{"status":"queued"}])),
        ("pending", json!({"key":"queued"})),
        ("sessions", Value::Null),
    ] {
        let mut state = blank();
        state[k] = v;
        assert!(!empty_outer(&state));
    }
}

struct Fixture {
    assistant: Arc<Assistant>,
    grant: Arc<Grant>,
    port: Arc<AtomicU16>,
    stale: Arc<AtomicBool>,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for Fixture {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl Fixture {
    async fn new() -> Self {
        Self::with_api(Router::new()).await
    }

    async fn with_api(api: Router) -> Self {
        let mut scope = history_scope();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        scope.gateway.base = format!("http://{}", listener.local_addr().unwrap());
        let stale = Arc::new(AtomicBool::new(false));
        let changed = stale.clone();
        let original = scope.registration.clone();
        let router = api.route(
            "/v1/instances",
            get(move || {
                let mut row = original.clone();
                if changed.load(Ordering::Acquire) {
                    row["host_pid"] = json!(999);
                }
                async move { Json(json!({"instances":[row]})) }
            }),
        );
        let task = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let grants = Grants::default();
        let port = Arc::new(AtomicU16::new(41001));
        let live = port.clone();
        grants
            .workbench
            .publish(move || Some(live.load(Ordering::Acquire)));
        let assistant = Arc::new(Assistant {
            host: String::new(),
            gateway: scope.gateway.clone(),
            pairing: Default::default(),
            grants,
        });
        let grant = Arc::new(Grant {
            scope,
            dictation: Default::default(),
            workbench_input: Default::default(),
            runtime: Default::default(),
            progress: Default::default(),
            peer: Default::default(),
            expires_at: String::new(),
        });
        assistant
            .grants
            .entries
            .lock()
            .unwrap()
            .insert("fixture".into(), grant.clone());
        Self {
            assistant,
            grant,
            port,
            stale,
            task,
        }
    }

    fn published(&self) -> Value {
        let mut state = blank();
        let hint = self
            .assistant
            .grants
            .workbench
            .binding(&self.grant.scope.instance);
        self.grant.publish_workbench(&mut state, hint);
        let mut request = wire("capabilities");
        request["port"] = state["workbench"]["port"].clone();
        request["webSha256"] = state["workbench"]["webSha256"].clone();
        request
    }

    fn bind(&self, value: &Value) -> Result<Arc<Frame>, Failure> {
        Frame::bind(&self.assistant, &self.grant, &Request::parse(value)?)
    }

    async fn dispatch(&self, payload: Value) -> Result<Value, Failure> {
        let mut headers = HeaderMap::new();
        headers.insert(
            axum::http::header::AUTHORIZATION,
            "Bearer fixture".parse().unwrap(),
        );
        self.assistant
            .clone()
            .dispatch(
                headers,
                Envelope {
                    version: VERSION,
                    instance: self.grant.scope.instance.clone(),
                    operation: Operation::WorkbenchInput,
                    payload,
                },
            )
            .await
    }
}

#[tokio::test]
async fn even_an_unfinished_private_runtime_selection_retires_the_frame() {
    let f = Fixture::new().await;
    let handshake = f.published();
    let frame = f.bind(&handshake).unwrap();
    frame.validate().await.unwrap();
    // Simulate the one-way switch without launching a runtime or a provider.
    let failed = f
        .grant
        .runtime
        .prepare(&f.grant.scope, |_| {
            Box::pin(async { Err(Failure::Unavailable) })
        })
        .await;
    assert!(matches!(failed, Err(Failure::Unavailable)));
    assert!(f.grant.runtime.get().is_some());
    assert!(!frame.current());
    assert!(matches!(
        f.dispatch(handshake).await,
        Err(Failure::Conflict)
    ));
    let mut view = blank();
    f.grant
        .publish_workbench(&mut view, Some(frame.hint.clone()));
    assert!(view.get("workbench").is_none());
}

#[tokio::test]
async fn requires_exact_grant_and_editor_before_accepting_workbench_operations() {
    let f = Fixture::new().await;
    let wire = f.published();
    let mut headers = HeaderMap::new();
    for mismatch in ["missing", "other_grant", "pid", "uuid", "dcc"] {
        let mut instance = f.grant.scope.instance.clone();
        let token = if mismatch == "other_grant" {
            "Bearer other"
        } else {
            "Bearer fixture"
        };
        if mismatch != "missing" {
            headers.insert(axum::http::header::AUTHORIZATION, token.parse().unwrap());
        }
        match mismatch {
            "pid" => instance.pid += 1,
            "uuid" => instance.instance_id = Uuid::new_v4(),
            "dcc" => instance.dcc_type = "houdini".into(),
            _ => {}
        }
        let response = f
            .assistant
            .clone()
            .dispatch(
                headers.clone(),
                Envelope {
                    version: VERSION,
                    instance,
                    operation: Operation::WorkbenchInput,
                    payload: wire.clone(),
                },
            )
            .await;
        assert!(matches!(response, Err(Failure::Unauthorized)), "{mismatch}");
    }
    assert!(f.grant.runtime.get().is_none());
    assert!(f
        .grant
        .workbench_input
        .0
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .frame
        .is_none());
}

#[tokio::test]
async fn grant_local_frame_is_never_a_conversation_even_with_identical_ids() {
    let f = Fixture::new().await;
    assert!(f.bind(&wire("capabilities")).is_err());
    let mut req = f.published();
    for (key, value) in [("port", json!(41002)), ("webSha256", json!("b".repeat(64)))] {
        let mut wrong = req.clone();
        wrong[key] = value;
        assert!(f.bind(&wrong).is_err());
    }
    let frame = f.bind(&req).unwrap();
    let recording = Uuid::new_v4();
    let sink = f
        .grant
        .dictation
        .simulate_frame(frame.clone(), recording)
        .unwrap();
    sink("ready", "");
    sink("interim", "draft only");
    assert!(f
        .grant
        .dictation
        .simulate_frame(frame.clone(), Uuid::new_v4())
        .is_err());
    req["action"] = json!("read");
    req["recordingId"] = json!(recording);
    let mut wrong = req.clone();
    wrong["frameId"] = json!(Uuid::new_v4());
    for action in ["read", "finish", "cancel"] {
        wrong["action"] = json!(action);
        assert!(matches!(
            f.dispatch(wrong.clone()).await,
            Err(Failure::Conflict)
        ));
    }
    for action in ["read", "finish", "cancel"] {
        let session_request = super::super::payload::<dictation::Request>(json!({
            "sessionId":req["frameId"],"action":action,"recordingId":recording
        }))
        .unwrap();
        assert!(matches!(
            f.grant
                .dictation
                .handle(&f.grant.scope, session_request)
                .await,
            Err(Failure::Conflict)
        ));
    }
    assert_eq!(
        f.dispatch(req.clone()).await.unwrap(),
        json!({
            "recordingId":recording,"state":"listening","text":"","partial":"draft only"
        })
    );
    assert!(f.grant.runtime.get().is_none());
    let guard = frame.operation.try_lock().unwrap();
    assert!(matches!(
        f.dispatch(req.clone()).await,
        Err(Failure::Conflict)
    ));
    drop(guard);
    f.grant.retire_workbench();
    sink("final", "late text");
    assert!(!f.grant.dictation.busy());
    assert!(f.dispatch(req).await.is_err());
}

#[tokio::test]
async fn a_rebound_editor_or_changed_desktop_withholds_late_picker_results() {
    for change in ["port", "offline", "pid", "revoke", "frame", "grant"] {
        let f = Fixture::new().await;
        let handshake = f.published();
        let frame = f.bind(&handshake).unwrap();
        frame.validate().await.unwrap();
        match change {
            "port" => f.port.store(41002, Ordering::Release),
            "offline" => f.port.store(0, Ordering::Release),
            "pid" => f.stale.store(true, Ordering::Release),
            "revoke" => f.assistant.grants.revoke("fixture", &f.grant).unwrap(),
            "frame" => {
                f.bind(&f.published()).unwrap();
            }
            "grant" => {
                f.assistant.grants.entries.lock().unwrap().clear();
            }
            _ => unreachable!(),
        }
        assert!(
            frame
                .reply(&f.grant, true, json!({"directory":"withheld"}))
                .await
                .is_err(),
            "{change}"
        );
        assert!(!frame.current());
        assert!(f.grant.runtime.get().is_none());
    }
}

#[tokio::test]
async fn switching_frames_drops_the_previous_draft_and_ignores_its_late_cancel() {
    let f = Fixture::new().await;
    let mut query = f.published();
    let first = f.bind(&query).unwrap();
    let recording = Uuid::new_v4();
    let old = f
        .grant
        .dictation
        .simulate_frame(first.clone(), recording)
        .unwrap();
    old("final", "old draft");
    let mut next = f.published();
    let second = f.bind(&next).unwrap();
    assert!(!first.current());
    assert!(second.current());
    assert!(!f.grant.dictation.busy());
    let current = f
        .grant
        .dictation
        .simulate_frame(second.clone(), recording)
        .unwrap();
    current("ready", "");
    old("final", "late draft");
    query["action"] = json!("cancel");
    query["recordingId"] = json!(recording);
    assert!(matches!(f.dispatch(query).await, Err(Failure::Conflict)));
    next["action"] = json!("read");
    next["recordingId"] = json!(recording);
    assert_eq!(
        f.dispatch(next.clone()).await.unwrap(),
        json!({
            "recordingId":recording,"state":"listening","text":"","partial":""
        })
    );
    f.stale.store(true, Ordering::Release);
    assert!(matches!(
        f.dispatch(next).await,
        Err(Failure::InstanceUnavailable)
    ));
    assert!(!second.current());
    assert!(!f.grant.dictation.busy());
}
