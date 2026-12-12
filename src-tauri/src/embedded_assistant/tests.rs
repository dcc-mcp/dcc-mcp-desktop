use super::*;
use axum::routing::get;
use reqwest::Client;

const A: &str = "23456789-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B: &str = "23456789-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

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
        instance: instance(id, pid),
        registration: registration(id, pid),
        expiry,
        revoked: Arc::new(AtomicBool::new(false)),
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
        for (token, binding) in [
            ("token-a", scope(&gateway, A, std::process::id(), deadline)),
            ("token-b", scope(&gateway, B, std::process::id(), deadline)),
            (
                "expired-token",
                scope(&gateway, A, std::process::id(), Instant::now()),
            ),
        ] {
            let runtime = Runtime::start_private(gateway.client.clone(), &binding)
                .await
                .unwrap();
            let grant = Arc::new(Grant {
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
