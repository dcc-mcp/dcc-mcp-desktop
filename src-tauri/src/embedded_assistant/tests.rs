use super::*;
use axum::routing::get;
use reqwest::Client;

const A: &str = "23456789-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B: &str = "23456789-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

#[test]
fn normal_launch_discovers_panels_and_isolated_launch_stays_private() {
    use std::ffi::OsStr;
    assert!(listener_enabled(None, false));
    assert!(!listener_enabled(None, true));
    for isolated in [true, false] {
        assert!(listener_enabled(Some(OsStr::new("1")), isolated));
        for value in ["0", "false", "", "unknown"] {
            assert!(!listener_enabled(Some(OsStr::new(value)), isolated));
        }
    }
}

fn instance(id: &str, pid: u32) -> Instance {
    Instance {
        instance_id: id.parse().unwrap(),
        dcc_type: "maya".into(),
        pid,
    }
}

fn registration(id: &str, pid: u32) -> Value {
    json!({
        "instance_id": id, "dcc_type": "maya", "instance_short": "23456789",
        "host_pid": pid, "host": "127.0.0.1", "stale": false, "status": "available",
    })
}

#[derive(Default)]
struct CoreFixture {
    calls: Mutex<Vec<String>>,
    a_stale: AtomicBool,
}

impl CoreFixture {
    async fn listen(self: &Arc<Self>) -> Gateway {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let app = Router::new().route("/v1/instances", get(|State(core): State<Arc<Self>>| async move {
            let mut a = registration(A, std::process::id());
            a["stale"] = json!(core.a_stale.load(Ordering::Acquire));
            Json(json!({"instances": [registration(B, std::process::id()), a]}))
        })).route("/v1/call", post(|State(core): State<Arc<Self>>, Json(input): Json<Value>| async move {
            let slug = input["tool_slug"].as_str().unwrap();
            core.calls.lock().unwrap().push(slug.into());
            let full_id = slug.split('.').nth(1).unwrap();
            Json(json!({"_meta": {"dcc": {"instance_id": full_id}}, "output": {"success": true}}))
        })).with_state(Arc::clone(self));
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        Gateway {
            client: Client::builder().no_proxy().build().unwrap(),
            base,
        }
    }
}

fn scope(gateway: &Gateway, id: &str, pid: u32, expiry: Instant) -> Scope {
    Scope {
        gateway: gateway.clone(),
        archive: ContextIndex::open_memory().unwrap(),
        instance: instance(id, pid),
        registration: registration(id, pid),
        expiry,
        revoked: Arc::new(AtomicBool::new(false)),
    }
}

#[tokio::test]
async fn run_input_lost_grant_withholds_receipt_without_inviting_replay() {
    let gateway = Gateway {
        client: Client::new(),
        base: "http://127.0.0.1:1".into(),
    };
    let mut owner = scope(&gateway, A, 101, Instant::now() + Duration::from_secs(30));
    let input = Operation::PostRunInput;
    assert_eq!(input.authorize_reply(&owner), Ok(()));
    for failure in [Failure::Unauthorized, Failure::Expired] {
        owner
            .revoked
            .store(failure == Failure::Unauthorized, Ordering::Release);
        if failure == Failure::Expired {
            owner.expiry = Instant::now();
        }
        assert_eq!(owner.authorize(), Err(failure));
        assert_eq!(Operation::Send.authorize_reply(&owner), Err(failure));
        let error = input.authorize_reply(&owner).unwrap_err();
        assert_eq!(error, Failure::RunInputUnconfirmed);
        let response = error.into_response();
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        let bytes = axum::body::to_bytes(response.into_body(), 512)
            .await
            .unwrap();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(
            body,
            json!({"version":VERSION,"ok":false,"error":{
                "code":"run_input_unconfirmed",
                "message":"The grant ended after submission. Check the run history. Do not resend."
            }})
        );
    }
}

#[test]
fn rejects_payload_fields_that_could_change_a_run_binding() {
    let valid = json!({"sessionId": "sess_a", "text": "hello", "requestId": A});
    assert!(payload::<SendMessage>(valid.clone()).is_ok());
    for field in ["context", "options", "instanceId", "gatewayUrl"] {
        let mut illegal = valid.clone();
        illegal[field] = json!(B);
        assert_eq!(
            payload::<SendMessage>(illegal).err(),
            Some(Failure::InvalidRequest)
        );
    }
    assert!(serde_json::from_value::<Operation>(json!("invoke")).is_err());
}

#[test]
fn busy_dictation_removes_the_run_input_capability() {
    let mut snapshot = json!({
        "runs": [
            {"runKey": "r1", "canSubmitInput": true},
            {"runKey": "r2"}
        ]
    });
    super::suppress_input_capability(&mut snapshot);
    assert!(snapshot["runs"][0].get("canSubmitInput").is_none());
    assert!(snapshot["runs"][1].get("canSubmitInput").is_none());
}

#[tokio::test(flavor = "current_thread")]
async fn drain_deadline_cannot_expire_before_discovery_retires() {
    let (retired, draining) = tokio::sync::oneshot::channel();
    let deadline = drain_deadline(draining, Duration::ZERO);
    tokio::pin!(deadline);
    assert!(
        tokio::time::timeout(Duration::from_millis(10), &mut deadline)
            .await
            .is_err()
    );
    retired.send(()).unwrap();
    tokio::time::timeout(Duration::from_secs(1), deadline)
        .await
        .unwrap();
}

#[test]
fn ordinary_images_keep_the_decoded_byte_limit_after_handoff_negotiation() {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let validate = |data: String| {
        let turn: composer::TurnContext = payload(json!({
            "referenceSessionIds": [], "skillIds": [],
            "attachments": [{"name":"shot.png","encoding":"base64","mimeType":"image/png","data":data}]
        })).unwrap();
        turn.validate(&instance(A, 101))
    };
    assert_eq!(validate("!!!!".to_owned()), Err(Failure::InvalidRequest));
    let limit = composer::MAX_IMAGE_BYTES;
    let at_limit = STANDARD.encode(vec![0; limit]);
    let over_limit = STANDARD.encode(vec![0; limit + 1]);
    assert_eq!(at_limit.len(), over_limit.len());
    assert_eq!(validate(at_limit), Ok(()));
    assert_eq!(validate(over_limit), Err(Failure::InvalidRequest));
}

#[test]
fn native_history_and_handoff_fields_are_explicit() {
    for (name, operation) in [
        ("readContext", Operation::ReadContext),
        ("searchContexts", Operation::SearchContexts),
    ] {
        assert!(payload::<Operation>(json!(name)).unwrap() == operation);
    }
    let legacy: Selection = payload(json!({"sessionId":"s"})).unwrap();
    assert!(legacy.handoff_version.is_none());
    let selected: Selection = payload(json!({"sessionId":"s","handoffVersion":1})).unwrap();
    assert_eq!(selected.handoff_version, Some(HANDOFF_VERSION));
    let locator = json!({"clientId":A,"contextId":"s","recordId":B,"kind":"handoff"});
    assert!(payload::<history::Reference>(locator.clone()).is_ok());
    for name in ["clientId", "contextId", "recordId", "kind"] {
        let mut invalid = locator.clone();
        invalid.as_object_mut().unwrap().remove(name);
        assert!(payload::<history::Reference>(invalid).is_err());
    }
    let mut forged = locator;
    forged["owner"] = json!("another-partition");
    assert!(payload::<history::Reference>(forged).is_err());
}

pub(super) fn history_scope() -> Scope {
    let gateway = Gateway {
        client: Client::builder().no_proxy().build().unwrap(),
        base: String::new(),
    };
    scope(&gateway, A, 101, Instant::now() + Duration::from_secs(60))
}

#[tokio::test(flavor = "current_thread")]
async fn history_persists_utf8_parts_only_for_the_same_registration() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("context/embedded-v1.sqlite3");
    let progress = history::Progress::default();
    let text = format!("{}🦀交接", "文".repeat(1333));
    let view = json!({"messages":[{"id":"m1","role":"user","content":text,
        "created_at":"2026-01-01T00:00:00Z"}],"runs":[]});
    {
        let mut owner = history_scope();
        owner.archive = ContextIndex::open(&path).unwrap();
        progress.archive_messages(&owner, "s", &view).await.unwrap();
        progress.archive_messages(&owner, "s", &view).await.unwrap();
    }
    let mut owner = history_scope();
    owner.archive = ContextIndex::open(&path).unwrap();
    let grants = Grants::new(owner.archive.clone());
    let page = grants
        .search_history(&owner, Default::default())
        .await
        .unwrap();
    let items = page["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert!(items.iter().all(|row| row["clientId"] == A
        && row.get("payload").is_none()
        && row["summary"].as_str().unwrap().len() <= 320));
    let mut content = String::new();
    for row in items.iter().rev() {
        let part = grants
            .archive
            .get(
                &owner.owner_partition(),
                A,
                "s",
                row["recordId"].as_str().unwrap(),
            )
            .await
            .unwrap()
            .unwrap();
        content.push_str(part.payload["content"].as_str().unwrap());
    }
    assert_eq!(content, text);
    let query = payload(json!({"q":"交接","contextId":"s","kind":"message"})).unwrap();
    let found = grants.search_history(&owner, query).await.unwrap();
    assert_eq!(found["items"][0]["recordId"], "m1--part-1");
    let foreign = payload(json!({"clientId":B})).unwrap();
    assert_eq!(
        grants.search_history(&owner, foreign).await,
        Err(Failure::Unauthorized)
    );
    let mut restarted = owner.clone();
    restarted.registration["launch_id"] = json!("new-launch");
    let empty = grants
        .search_history(&restarted, Default::default())
        .await
        .unwrap();
    assert_eq!(empty["items"], json!([]));
}

#[tokio::test(flavor = "current_thread")]
async fn history_indexes_terminal_runs_and_tool_receipts_once_and_checks_revocation() {
    let owner = history_scope();
    let grants = Grants::new(owner.archive.clone());
    let progress = history::Progress::default();
    let mut view = json!({"messages":[],"runs":[{"runKey":"r1","status":"retry_wait"}]});
    progress.archive_messages(&owner, "s", &view).await.unwrap();
    assert_eq!(
        grants
            .search_history(&owner, Default::default())
            .await
            .unwrap()["items"],
        json!([])
    );
    view["runs"][0]["status"] = json!("completed");
    let events = json!({"events":[
        {"seq":3,"type":"prompt.delta","data":{"delta":"private"}},
        {"seq":4,"type":"dcc.mcp.tool","data":{"tool":"scene_info","runKey":"r1",
            "success":true,"raw":"private"}}
    ]});
    for pass in [&progress, &progress, &history::Progress::default()] {
        pass.archive_messages(&owner, "s", &view).await.unwrap();
        pass.archive_events(&owner, "s", &events).await.unwrap();
    }
    let page = grants
        .search_history(&owner, Default::default())
        .await
        .unwrap();
    assert_eq!(page["items"].as_array().unwrap().len(), 2);
    assert_eq!(page["items"][0]["kind"], "receipt");
    assert_eq!(page["items"][1]["kind"], "run");
    let record = grants
        .archive
        .get(&owner.owner_partition(), A, "s", "tool-4")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        record.payload,
        json!({"tool":"scene_info","runKey":"r1",
        "success":true,"seq":4,"pid":101})
    );
    owner.revoked.store(true, Ordering::Release);
    assert_eq!(
        progress.archive_messages(&owner, "s", &view).await,
        Err(Failure::Unauthorized)
    );
    assert_eq!(
        progress.archive_events(&owner, "s", &events).await,
        Err(Failure::Unauthorized)
    );
    assert_eq!(
        grants.search_history(&owner, Default::default()).await,
        Err(Failure::Unauthorized)
    );
}

#[test]
fn exact_routes_remain_scoped_through_expiry_revocation_and_staleness() {
    tauri::async_runtime::block_on(async {
        let core = Arc::new(CoreFixture::default());
        let gateway = core.listen().await;
        let deadline = Instant::now() + Duration::from_secs(30);
        let a = scope(&gateway, A, std::process::id(), deadline);
        let b = scope(&gateway, B, std::process::id(), deadline);
        let (a_url, _a_server) = a.clone().listen().await.unwrap();
        let (b_url, _b_server) = b.clone().listen().await.unwrap();
        let call = |url: &str| {
            gateway
                .client
                .post(format!("{url}/v1/call"))
                .json(&json!({
                    "tool_slug": "maya.23456789.maya_scene__list_objects", "arguments": {},
                }))
                .send()
        };
        let (a_response, b_response) = tokio::join!(call(&a_url), call(&b_url));
        let a_response = a_response.unwrap();
        let b_response = b_response.unwrap();
        assert!(a_response.status().is_success());
        assert!(b_response.status().is_success());
        let a_body: Value = a_response.json().await.unwrap();
        let b_body: Value = b_response.json().await.unwrap();
        assert_eq!(a_body["_meta"]["dcc"]["instance_id"], json!(A));
        assert_eq!(b_body["_meta"]["dcc"]["instance_id"], json!(B));
        core.a_stale.store(true, Ordering::Release);
        assert_eq!(call(&a_url).await.unwrap().status(), StatusCode::CONFLICT);
        assert!(call(&b_url).await.unwrap().status().is_success());
        let expired = scope(&gateway, A, std::process::id(), Instant::now());
        assert_eq!(expired.authorize(), Err(Failure::Expired));
        b.revoked.store(true, Ordering::Release);
        assert_eq!(
            call(&b_url).await.unwrap().status(),
            StatusCode::UNAUTHORIZED
        );
        let mut outbound = core.calls.lock().unwrap().clone();
        outbound.sort();
        assert_eq!(
            outbound,
            [
                format!("maya.{A}.maya_scene__list_objects"),
                format!("maya.{B}.maya_scene__list_objects"),
                format!("maya.{B}.maya_scene__list_objects"),
            ]
        );
    });
}

#[test]
fn host_tokens_and_conversations_are_isolated_and_native_only() {
    tauri::async_runtime::block_on(async {
        let core = Arc::new(CoreFixture::default());
        let gateway = core.listen().await;
        let deadline = Instant::now() + Duration::from_secs(30);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let host = listener.local_addr().unwrap().to_string();
        let assistant = Arc::new(Assistant {
            host: host.clone(),
            gateway: gateway.clone(),
            pairing: tokio::sync::Mutex::new(()),
            grants: Grants::default(),
        });
        for (token, mut binding) in [
            ("token-a", scope(&gateway, A, std::process::id(), deadline)),
            ("token-b", scope(&gateway, B, std::process::id(), deadline)),
            (
                "expired-token",
                scope(&gateway, A, std::process::id(), Instant::now()),
            ),
        ] {
            binding.archive = assistant.grants.archive.clone();
            let runtime = Runtime::start_private(gateway.client.clone(), &binding)
                .await
                .unwrap();
            let grant = Arc::new(Grant {
                dictation: Default::default(),
                peer: Default::default(),
                progress: Default::default(),
                scope: binding,
                runtime: tokio::sync::Mutex::new(runtime),
                expires_at: String::new(),
            });
            assistant
                .grants
                .entries
                .lock()
                .unwrap()
                .insert(token.into(), grant);
        }
        let router = Router::new()
            .route(ROUTE, post(handle))
            .with_state(Arc::clone(&assistant));
        tokio::spawn(async move {
            axum::serve(
                listener,
                router.into_make_service_with_connect_info::<SocketAddr>(),
            )
            .await
            .unwrap()
        });
        let send = |token: Option<&str>, id: &str, pid: u32, operation: &str, payload: Value| {
            let request = gateway
                .client
                .post(format!("http://{host}{ROUTE}"))
                .json(&json!({
                    "version": 1, "operation": operation, "instance": {
                        "instanceId": id, "dccType": "maya", "pid": pid
                    }, "payload": payload
                }));
            token.map_or_else(
                || request.try_clone().unwrap(),
                |token| request.try_clone().unwrap().bearer_auth(token),
            )
        };
        let browser =
            send(None, A, std::process::id(), "bootstrap", json!({})).header("Origin", "null");
        assert_eq!(
            browser.send().await.unwrap().status(),
            StatusCode::UNAUTHORIZED
        );
        let spoofed = send(
            None,
            A,
            std::process::id().wrapping_add(1),
            "status",
            json!({}),
        )
        .send()
        .await
        .unwrap();
        assert_eq!(spoofed.status(), StatusCode::UNAUTHORIZED);
        let native = send(None, A, std::process::id(), "status", json!({}))
            .send()
            .await
            .unwrap()
            .json::<Value>()
            .await
            .unwrap();
        assert_eq!(native["data"]["state"], "pairingRequired");
        let created = send(
            Some("token-a"),
            A,
            std::process::id(),
            "create",
            json!({"agentId": AGENT_ID}),
        )
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
        let id = created["data"]["sessionId"].as_str().unwrap();
        let opened = send(
            Some("token-a"),
            A,
            std::process::id(),
            "open",
            json!({"sessionId": id}),
        )
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
        assert_eq!(opened["data"]["sessionId"], id);
        assert!(opened["data"]["composer"]["skills"].is_array());
        let events = send(
            Some("token-a"),
            A,
            std::process::id(),
            "events",
            json!({"sessionId": id}),
        )
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
        assert_eq!(events["data"]["events"][0]["type"], "session.created");
        let wrong_grant = send(Some("token-a"), B, std::process::id(), "status", json!({}))
            .send()
            .await
            .unwrap();
        assert_eq!(wrong_grant.status(), StatusCode::UNAUTHORIZED);
        let wrong_session = send(
            Some("token-b"),
            B,
            std::process::id(),
            "open",
            json!({"sessionId": id}),
        )
        .send()
        .await
        .unwrap();
        assert_eq!(wrong_session.status(), StatusCode::NOT_FOUND);
        let expired = send(
            Some("expired-token"),
            A,
            std::process::id(),
            "status",
            json!({}),
        )
        .send()
        .await
        .unwrap();
        assert_eq!(
            expired.json::<Value>().await.unwrap()["error"]["code"],
            "grant_expired"
        );
        assert!(
            send(Some("token-a"), A, std::process::id(), "revoke", json!({}))
                .send()
                .await
                .unwrap()
                .status()
                .is_success()
        );
        assert_eq!(
            send(Some("token-a"), A, std::process::id(), "status", json!({}))
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::UNAUTHORIZED
        );
        assert!(
            send(Some("token-b"), B, std::process::id(), "status", json!({}))
                .send()
                .await
                .unwrap()
                .status()
                .is_success()
        );
    });
}

/// Exercise the complete Axum listener and its handoff, not just the file
/// lock. Both roles point at an isolated profile and no editor is launched.
#[tokio::test]
async fn running_desktop_serves_native_requests_after_standalone_retires() {
    use tokio::time::{sleep, timeout};
    let workspace = tempfile::tempdir().unwrap();
    let home = workspace.path().to_owned();
    let descriptor = home.join("run/assistant-v1.json");
    let owner = Arc::new(lifetime::ListenerOwner::default());
    let desk = Arc::new(lifetime::ListenerOwner::default());
    let (first_tx, first_rx) = tokio::sync::oneshot::channel();
    let (second_tx, second_rx) = tokio::sync::oneshot::channel();
    let shutdown = sidecarkit::ShutdownSignal::new();
    let idle = sidecarkit::IdleReaper::start(Duration::from_secs(60), shutdown.clone());
    let service = tokio::spawn(listen(
        move |app| {
            let _ = first_tx.send(app.host.clone());
        },
        Some((idle, shutdown.clone())),
        owner.clone(),
        home.clone(),
    ));
    let first = timeout(Duration::from_secs(5), first_rx)
        .await
        .unwrap()
        .unwrap();
    let endpoint = |address: &str| format!("http://{address}{ROUTE}");
    let read_endpoint = || -> Option<String> {
        let data: Value = serde_json::from_slice(&std::fs::read(&descriptor).ok()?).ok()?;
        Some(data["endpoint"].as_str()?.to_owned())
    };
    assert_eq!(read_endpoint(), Some(endpoint(&first)));
    let desktop = tokio::spawn(listen(
        move |app| {
            let _ = second_tx.send(app.host.clone());
        },
        None,
        desk.clone(),
        home,
    ));
    let second = timeout(Duration::from_secs(5), second_rx)
        .await
        .unwrap()
        .unwrap();
    assert_ne!(first, second);
    assert_eq!(read_endpoint(), Some(endpoint(&first)));
    shutdown.trigger(sidecarkit::ShutdownReason::IdleTimeout);
    timeout(Duration::from_secs(7), service)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    timeout(Duration::from_secs(7), async {
        while read_endpoint() != Some(endpoint(&second)) {
            sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
    let client = Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(3))
        .build()
        .unwrap();
    // A versioned error is sufficient to prove the actual listener accepted
    // the probe. The test must not fabricate credentials or a DCC identity.
    let response = client
        .post(endpoint(&second))
        .json(&json!({}))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    let reply: Value = response.json().await.unwrap();
    assert_eq!(reply["version"], VERSION);
    assert_eq!(reply["ok"], false);
    desk.shutdown();
    timeout(Duration::from_secs(7), desktop)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert!(!descriptor.exists());
}
