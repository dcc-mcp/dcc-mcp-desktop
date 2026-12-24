//! Exercise the broker against HTTP rather than only validating JSON helpers.
use super::*;
use crate::embedded_assistant::{gateway::Gateway, Assistant, Envelope, Grant, Grants, Instance};
use axum::{
    extract::State,
    http::HeaderMap,
    routing::{get, post},
    Json, Router,
};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex,
};
use std::time::Instant;

struct Mock {
    run: Mutex<Value>,
    posts: Mutex<Vec<Value>>,
    gets: Mutex<usize>,
    revoke_on_get: AtomicBool,
    post_status: Mutex<Option<StatusCode>>,
    revoked: Arc<AtomicBool>,
    instance: Instance,
}

fn registration(instance: &Instance) -> Value {
    json!({"instance_id":instance.instance_id,
        "instance_short": &instance.instance_id.simple().to_string()[..8],
        "dcc_type":"blender", "host_pid":instance.pid, "host":"127.0.0.1",
        "stale":false, "status":"available"})
}

async fn fixture() -> (Runtime, Scope, Arc<Mock>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let client = Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()
        .unwrap();
    let instance = Instance {
        instance_id: uuid::Uuid::new_v4(),
        dcc_type: "blender".into(),
        pid: std::process::id(),
    };
    let revoked = Arc::new(AtomicBool::new(false));
    let mock = Arc::new(Mock {
        run: Mutex::new(json!({"id":"r", "session_id":"s", "agent_id":AGENT_ID,
            "kind":"prompt", "status":"running", "attempts":2,
            "needs_reconciliation":false, "steer":"native"})),
        posts: Default::default(),
        gets: Default::default(),
        revoke_on_get: AtomicBool::new(false),
        post_status: Default::default(),
        revoked: revoked.clone(),
        instance: instance.clone(),
    });
    let app = Router::new()
        .route("/v1/instances", get(|State(m): State<Arc<Mock>>| async move {
            Json(json!({"instances":[registration(&m.instance)]}))
        }))
        .route("/sessions", get(|| async { Json(json!({"sessions":[{"id":"s"}]})) }))
        .route("/sessions/s/messages", get(|| async {
            Json(json!({"messages":[], "event_cursor":-1}))
        }))
        .route("/sessions/s/events.json", get(|| async {
            Json(json!({"events":[], "next_after":-1}))
        }))
        .route("/runs/r", get(|State(m): State<Arc<Mock>>, headers: HeaderMap| async move {
            assert_eq!(headers["authorization"], "Bearer test-bearer");
            *m.gets.lock().unwrap() += 1;
            if m.revoke_on_get.load(Ordering::Acquire) {
                m.revoked.store(true, Ordering::Release);
            }
            let run = m.run.lock().unwrap().clone();
            Json(run)
        }))
        .route("/runs/r/inputs", post(|State(m): State<Arc<Mock>>, headers: HeaderMap, Json(body): Json<Value>| async move {
            assert_eq!(headers["authorization"], "Bearer test-bearer");
            m.posts.lock().unwrap().push(body);
            use axum::response::IntoResponse;
            if let Some(status) = *m.post_status.lock().unwrap() {
                if status == StatusCode::ACCEPTED {
                    m.revoked.store(true, Ordering::Release);
                }
                if status == StatusCode::OK {
                    return Json(json!({"run_id":"another-run"})).into_response();
                }
                return (status, "not JSON").into_response();
            }
            Json(json!({"run_id":"r", "outcome":"queued", "reason":"pending_approval", "private":"hidden"})).into_response()
        })).with_state(mock.clone());
    let (stop, stopped) = oneshot::channel();
    let server = tokio::spawn(async move {
        axum::serve(listener, app)
            .with_graceful_shutdown(async {
                let _ = stopped.await;
            })
            .await
            .unwrap();
    });
    let scope = Scope {
        gateway: Gateway {
            client: client.clone(),
            base: base.clone(),
        },
        archive: cuemesh_persist::context_index::ContextIndex::open_memory().unwrap(),
        registration: registration(&instance),
        instance,
        expiry: Instant::now() + Duration::from_secs(60),
        revoked,
    };
    let runtime = Runtime {
        client,
        base,
        bearer: "test-bearer".into(),
        gateway_url: "private".into(),
        _shutdown: stop,
        _gateway: ScopedListener(server),
        preference_database: None,
        sessions: BTreeMap::from([(
            "s".into(),
            Conversation {
                latest_run: Some("r".into()),
                ..Default::default()
            },
        )]),
        inspections: Default::default(),
        skills: Default::default(),
    };
    (runtime, scope, mock)
}

pub(in crate::embedded_assistant) async fn preview_fixture() -> (Runtime, Scope) {
    let (runtime, scope, _) = fixture().await;
    (runtime, scope)
}

fn input() -> Value {
    json!({"sessionId":"s", "runKey":"r", "attempt":2,
        "body":{"content":"  additional\n", "idempotency_key":"key-1"}})
}

fn pending(runtime: &mut Runtime) {
    runtime.sessions.get_mut("s").unwrap().pending.insert(
        "unconfirmed".into(),
        ComposedTurn {
            content: "earlier prompt".into(),
            attrs: json!({}),
        },
    );
}

#[tokio::test]
async fn snapshot_only_advertises_eligible_run_input() {
    let (mut runtime, _, mock) = fixture().await;
    assert_eq!(
        runtime.snapshot(Some("s")).await.unwrap()["runs"][0]["canSubmitInput"],
        true
    );
    pending(&mut runtime);
    assert!(runtime.snapshot(Some("s")).await.unwrap()["runs"][0]
        .get("canSubmitInput")
        .is_none());
    runtime.sessions.get_mut("s").unwrap().pending.clear();
    mock.run
        .lock()
        .unwrap()
        .as_object_mut()
        .unwrap()
        .remove("steer");
    assert!(runtime.snapshot(Some("s")).await.unwrap()["runs"][0]
        .get("canSubmitInput")
        .is_none());
    mock.run.lock().unwrap()["steer"] = json!("native");
    mock.run.lock().unwrap()["status"] = json!("completed");
    assert!(runtime.snapshot(Some("s")).await.unwrap()["runs"][0]
        .get("canSubmitInput")
        .is_none());
}

#[tokio::test]
async fn input_forwards_only_body_and_projects_receipt() {
    let (runtime, scope, mock) = fixture().await;
    let receipt = runtime
        .post_run_input(&scope, serde_json::from_value(input()).unwrap())
        .await
        .unwrap();
    assert_eq!(
        receipt,
        json!({"run_id":"r", "outcome":"queued", "reason":"pending_approval"})
    );
    assert_eq!(*mock.posts.lock().unwrap(), vec![input()["body"].clone()]);
}

#[tokio::test]
async fn input_conflicts_never_reach_post() {
    let (mut runtime, scope, mock) = fixture().await;
    runtime.sessions.get_mut("s").unwrap().latest_run = None;
    assert_eq!(
        runtime
            .post_run_input(&scope, serde_json::from_value(input()).unwrap())
            .await,
        Err(Failure::Conflict)
    );
    runtime.sessions.get_mut("s").unwrap().latest_run = Some("r".into());
    let mut wrong_key = input();
    wrong_key["runKey"] = json!("old");
    assert_eq!(
        runtime
            .post_run_input(&scope, serde_json::from_value(wrong_key).unwrap())
            .await,
        Err(Failure::Conflict)
    );
    pending(&mut runtime);
    assert_eq!(
        runtime
            .post_run_input(&scope, serde_json::from_value(input()).unwrap())
            .await,
        Err(Failure::Conflict)
    );
    assert_eq!(*mock.gets.lock().unwrap(), 0);
    runtime.sessions.get_mut("s").unwrap().pending.clear();
    let mut wrong_attempt = input();
    wrong_attempt["attempt"] = json!(1);
    assert_eq!(
        runtime
            .post_run_input(&scope, serde_json::from_value(wrong_attempt).unwrap())
            .await,
        Err(Failure::Conflict)
    );
    assert_eq!(*mock.gets.lock().unwrap(), 1);
    assert!(mock.posts.lock().unwrap().is_empty());
}

#[tokio::test]
async fn revocation_before_and_during_get_prevents_post() {
    let (runtime, scope, mock) = fixture().await;
    scope.revoked.store(true, Ordering::Release);
    assert_eq!(
        runtime
            .post_run_input(&scope, serde_json::from_value(input()).unwrap())
            .await,
        Err(Failure::Unauthorized)
    );
    assert_eq!(*mock.gets.lock().unwrap(), 0);
    scope.revoked.store(false, Ordering::Release);
    mock.revoke_on_get.store(true, Ordering::Release);
    assert_eq!(
        runtime
            .post_run_input(&scope, serde_json::from_value(input()).unwrap())
            .await,
        Err(Failure::Unauthorized)
    );
    assert_eq!(*mock.gets.lock().unwrap(), 1);
    assert!(mock.posts.lock().unwrap().is_empty());
}

#[tokio::test]
async fn dispatch_routes_input_and_blocks_busy_dictation() {
    let (runtime, scope, mock) = fixture().await;
    let grant = Arc::new(Grant {
        dictation: Default::default(),
        peer: Default::default(),
        progress: Default::default(),
        scope: scope.clone(),
        runtime: tokio::sync::Mutex::new(runtime),
        expires_at: String::new(),
    });
    let assistant = Arc::new(Assistant {
        host: "unused".into(),
        gateway: scope.gateway.clone(),
        pairing: Default::default(),
        grants: Grants::default(),
    });
    assistant
        .grants
        .entries
        .lock()
        .unwrap()
        .insert("test-grant".into(), grant.clone());
    let mut headers = HeaderMap::new();
    headers.insert("authorization", "Bearer test-grant".parse().unwrap());
    let request = || {
        serde_json::from_value::<Envelope>(json!({"version":1,
        "operation":"postRunInput", "instance":{"instanceId":scope.instance.instance_id,
            "dccType":"blender", "pid":scope.instance.pid}, "payload":input()}))
        .unwrap()
    };
    assert_eq!(
        assistant
            .clone()
            .dispatch(headers.clone(), request())
            .await
            .unwrap()["outcome"],
        "queued"
    );
    grant.dictation.simulate_recording();
    assert!(grant.dictation.busy());
    assert_eq!(
        assistant.dispatch(headers, request()).await,
        Err(Failure::Conflict)
    );
    assert_eq!(mock.posts.lock().unwrap().len(), 1);
    assert_eq!(*mock.gets.lock().unwrap(), 1);
}

#[tokio::test]
async fn lost_post_receipts_never_invite_replay_or_override_a_definite_rejection() {
    use axum::response::IntoResponse;
    for (status, expected) in [
        (StatusCode::BAD_REQUEST, Failure::InvalidRequest),
        (StatusCode::NOT_FOUND, Failure::ConversationUnavailable),
        (StatusCode::CONFLICT, Failure::Conflict),
        (StatusCode::BAD_GATEWAY, Failure::RunInputReceiptMissing),
        (StatusCode::CREATED, Failure::RunInputReceiptMissing),
        (StatusCode::OK, Failure::RunInputReceiptMissing),
        (StatusCode::ACCEPTED, Failure::RunInputUnconfirmed),
    ] {
        let (runtime, scope, mock) = fixture().await;
        *mock.post_status.lock().unwrap() = Some(status);
        let result = runtime
            .post_run_input(&scope, serde_json::from_value(input()).unwrap())
            .await;
        assert_eq!(result, Err(expected));
        assert_eq!(mock.posts.lock().unwrap().len(), 1);
    }
    let response = Failure::RunInputReceiptMissing.into_response();
    assert_eq!(response.status(), StatusCode::BAD_GATEWAY);
    let bytes = axum::body::to_bytes(response.into_body(), 512)
        .await
        .unwrap();
    let body: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(body["error"]["code"], "run_input_unconfirmed");
    assert!(body["error"]["message"]
        .as_str()
        .unwrap()
        .contains("Do not resend"));
}
