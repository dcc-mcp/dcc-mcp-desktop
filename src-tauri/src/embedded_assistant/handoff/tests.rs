//! Exercise the real broker and its private CueMesh runtimes with a local Core recorder.

use super::*;
use crate::embedded_assistant::{
    composer,
    gateway::{Gateway, Scope, ScopedListener},
    payload, Assistant, Envelope, Operation, AGENT_ID,
};
use axum::{
    extract::{Path, State},
    http::HeaderMap,
    routing::{get, post},
    Json, Router,
};
use std::sync::atomic::{AtomicBool, Ordering};

const A: &str = "20000000-aaaa-4000-8000-000000000001";
const B: &str = "20000000-bbbb-4000-8000-000000000002";
const C: &str = "20000000-cccc-4000-8000-000000000003";
const NOTE: &str = "检查角色比例。单位为厘米。";

fn run_broker_test(test: impl std::future::Future<Output = ()>) {
    tauri::async_runtime::block_on(async {
        tokio::time::timeout(Duration::from_secs(25), test)
            .await
            .expect("offline handoff contract timed out");
    });
}

#[derive(Default)]
struct Recorder {
    rows: Mutex<Vec<Value>>,
    reads: Mutex<Vec<String>>,
    runs: Mutex<Vec<(String, Value)>>,
    change_target: AtomicBool,
}

fn row(id: &str, pid: u32, host: &str, version: &str, file: &str) -> Value {
    json!({
        "instance_id":id,"instance_short":"20000000","pid":pid,"host_pid":pid,
        "dcc_type":host,"version":version,"scene":file,"host":"127.0.0.1",
        "launch_id":id,"stale":false,"status":"available",
        "mcp_url":"http://127.0.0.1:10001/mcp","metadata":{"token":"never-expose-this"}
    })
}

impl Recorder {
    async fn broker(self: &Arc<Self>) -> (Arc<Assistant>, ScopedListener) {
        *self.rows.lock().unwrap() = vec![
            row(A, 101, "maya", "2022", "D:/studio/Source.ma"),
            row(B, 202, "maya", "2024", "D:/studio/Target.ma"),
            row(C, 303, "unreal", "5.5.4", "TargetLevel"),
        ];
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let app = Router::new()
            .route(
                "/v1/instances",
                get(|State(r): State<Arc<Self>>| async move {
                    Json(json!({"instances":r.rows.lock().unwrap().clone()}))
                }),
            )
            .route(
                "/v1/load_skill",
                post(|Json(input): Json<Value>| async move {
                    Json(json!({"loaded":true,"instance_id":input["instance_id"]}))
                }),
            )
            .route(
                "/v1/call",
                post(
                    |State(r): State<Arc<Self>>, Json(input): Json<Value>| async move {
                        let slug = input["tool_slug"].as_str().unwrap();
                        let id = slug.split('.').nth(1).unwrap();
                        r.reads.lock().unwrap().push(slug.to_string());
                        if r.change_target.swap(false, Ordering::SeqCst) {
                            r.rows.lock().unwrap()[1]["launch_id"] = json!("replaced");
                        }
                        let context = if id == C {
                            json!({"level_name":"TargetLevel","actor_count":12})
                        } else if id == B {
                            json!({"scene_file":"D:/studio/Target.ma","object_count":10})
                        } else {
                            json!({"scene_file":"D:/studio/Source.ma","object_count":5,
                            "secret":"must-not-travel","selection":["privateCamera"]})
                        };
                        Json(json!({
                            "_meta":{"dcc":{"instance_id":id}},
                            "request_id":"read-back-42","output":{"success":true,"context":context}
                        }))
                    },
                ),
            )
            // Receiver-only HTTP sink. It never forwards calls to a provider.
            .route(
                "/api/v1/runtimes",
                get(|| async {
                    Json(json!({"runtimes":[{
                        "agent_id":AGENT_ID,
                        "entrypoints":{"acp":{
                            "protocol":"claude-cli","transport":"command",
                            "configured":true,"available":true
                        }},
                        "capabilities":{"max_attachments":4,"reference_images":false}
                    }]}))
                }),
            )
            .route(
                "/api/v1/sessions",
                get(|| async { Json(json!({"sessions":[]})) }).post(|| async {
                    Json(json!({"id": format!("offline_{}", Uuid::new_v4().simple()), "agent_id":AGENT_ID}))
                }),
            )
            .route(
                "/api/v1/sessions/{session}/messages",
                get(|| async { Json(json!({"messages":[], "event_cursor":-1})) }),
            )
            .route(
                "/api/v1/sessions/{session}/runs",
                post(
                    |State(r): State<Arc<Self>>,
                     Path(session): Path<String>,
                     Json(body): Json<Value>| async move {
                        r.runs.lock().unwrap().push((session.clone(), body));
                        Json(json!({"session_id":session,"id":Uuid::new_v4(),"status":"queued",
                            "kind":"prompt","agent_id":AGENT_ID}))
                    },
                ),
            )
            .with_state(self.clone());
        let server = ScopedListener(tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        }));
        let gateway = Gateway {
            client: reqwest::Client::builder()
                .no_proxy()
                .timeout(Duration::from_secs(5))
                .build()
                .unwrap(),
            base,
        };
        let broker = Arc::new(Assistant {
            host: "127.0.0.1:0".to_string(),
            gateway,
            grants: Grants::default(),
            pairing: tokio::sync::Mutex::new(()),
        });
        (broker, server)
    }

    async fn connect(&self, broker: &Assistant, index: usize, key: &str) -> Arc<Grant> {
        self.connect_with(broker, index, key, broker.gateway.client.clone())
            .await
    }

    async fn connect_with(
        &self,
        broker: &Assistant,
        index: usize,
        key: &str,
        client: reqwest::Client,
    ) -> Arc<Grant> {
        let registration = self.rows.lock().unwrap()[index].clone();
        let instance = Instance {
            instance_id: registration["instance_id"]
                .as_str()
                .unwrap()
                .parse()
                .unwrap(),
            pid: registration["pid"].as_u64().unwrap() as u32,
            dcc_type: registration["dcc_type"].as_str().unwrap().to_owned(),
        };
        let scope = Scope {
            gateway: broker.gateway.clone(),
            archive: broker.grants.archive.clone(),
            instance,
            registration,
            expiry: Instant::now() + Duration::from_secs(90),
            revoked: Arc::new(AtomicBool::new(false)),
        };
        let runtime = Runtime::unscheduled(client, &scope).await.unwrap();
        let g = Arc::new(Grant {
            dictation: Default::default(),
            workbench_input: Default::default(),
            scope,
            peer: Peer::default(),
            progress: Default::default(),
            runtime: tokio::sync::Mutex::new(runtime).into(),
            expires_at: String::new(),
        });
        broker
            .grants
            .entries
            .lock()
            .unwrap()
            .insert(key.to_owned(), g.clone());
        g
    }
}

async fn call(
    broker: &Arc<Assistant>,
    grant: &Grant,
    token: &str,
    operation: Operation,
    payload: Value,
) -> Result<Value, Failure> {
    let mut headers = HeaderMap::new();
    headers.insert("authorization", format!("Bearer {token}").parse().unwrap());
    broker
        .clone()
        .dispatch(
            headers,
            Envelope {
                version: 1,
                instance: grant.scope.instance.clone(),
                operation,
                payload,
            },
        )
        .await
}

async fn open(broker: &Arc<Assistant>, grant: &Grant, key: &str) -> String {
    call(
        broker,
        grant,
        key,
        Operation::Create,
        json!({"agentId":AGENT_ID}),
    )
    .await
    .unwrap()["sessionId"]
        .as_str()
        .unwrap()
        .to_owned()
}

async fn view(broker: &Arc<Assistant>, grant: &Grant, key: &str, session: &str) -> Value {
    call(
        broker,
        grant,
        key,
        Operation::GetSnapshot,
        json!({"sessionId":session,"handoffVersion":1}),
    )
    .await
    .unwrap()
}

fn outbound(session: &str, target: Uuid) -> Value {
    json!({"sessionId":session,"requestId":Uuid::new_v4(),"text":NOTE,
      "context":{"handoffTargetId":target,"referenceSessionIds":[],"attachments":[],"skillIds":[]}})
}

fn inbound(session: &str, id: Uuid, skill: &str) -> Value {
    json!({"sessionId":session, "requestId":Uuid::new_v4(), "text":"Compare locally",
        "context":{"handoffId":id, "referenceSessionIds":[], "skillIds":[skill],
            "attachments":[{"name":"local.txt", "encoding":"text", "mimeType":"text/plain",
                            "data":"Receiver-only dimensions"}]}})
}

#[test]
fn delivery_retries_are_bound_to_one_target_session_and_note() {
    let peer = Peer::default();
    let request = Uuid::new_v4();
    let target = Uuid::new_v4();
    let summary = json!({"id": Uuid::new_v4(), "sha256": fingerprint(b"snapshot")});
    peer.sent.lock().unwrap().push(Receipt {
        request_id: request,
        recipient: target,
        session_id: "original".into(),
        note_hash: fingerprint(NOTE.as_bytes()),
        summary: summary.clone(),
    });
    let retry = peer
        .check_request(request, Some(target), "original", NOTE)
        .unwrap();
    assert_eq!(retry, Some(delivery_response(&summary)));
    for (destination, session, text) in [
        (None, "original", NOTE),
        (Some(Uuid::new_v4()), "original", NOTE),
        (Some(target), "other", NOTE),
        (Some(target), "original", "modified"),
    ] {
        assert_eq!(
            peer.check_request(request, destination, session, text),
            Err(Failure::Conflict)
        );
    }
    assert_eq!(
        peer.check_request(Uuid::new_v4(), None, "original", NOTE),
        Ok(None)
    );
}

#[test]
fn incoming_selection_accepts_only_local_text_and_local_skill() {
    let recipient = Instance {
        instance_id: B.parse().unwrap(),
        pid: 202,
        dcc_type: "maya".into(),
    };
    let base = inbound("session", Uuid::new_v4(), "maya-scene")["context"].clone();
    let validate = |context| {
        payload::<composer::TurnContext>(context).and_then(|turn| turn.validate(&recipient))
    };
    assert_eq!(validate(base.clone()), Ok(()));
    let image =
        json!({"name":"local.png","encoding":"base64","mimeType":"image/png","data":"YQ=="});
    for (key, value) in [
        ("attachments", json!([image])),
        ("attachments", json!([base["attachments"][0], image])),
        ("referenceSessionIds", json!(["different-conversation"])),
        ("skillIds", json!(["unreal-level"])),
        ("handoffTargetId", json!(A)),
        ("handoffId", json!(&A[..8])),
        ("handoffId", json!(A.to_uppercase())),
        ("handoffId", json!(Uuid::nil())),
        ("handoffId", Value::Null),
        ("reference", json!({"snapshot":{"target":{"instanceId":B}}})),
    ] {
        let mut invalid = base.clone();
        invalid[key] = value;
        assert_eq!(validate(invalid), Err(Failure::InvalidRequest), "{key}");
    }
    let mut plain = base;
    plain.as_object_mut().unwrap().remove("handoffId");
    plain["attachments"] = json!([image]);
    plain["referenceSessionIds"] = json!(["other"]);
    assert_eq!(validate(plain), Ok(()));
}

#[test]
fn explicit_handoffs_are_exclusive_and_canonical() {
    let owner = Instance {
        instance_id: A.parse().unwrap(),
        pid: 101,
        dcc_type: "maya".into(),
    };
    let base = outbound("a", Uuid::new_v4())["context"].clone();
    let valid = |context: Value| {
        payload::<composer::TurnContext>(context)
            .and_then(|c| c.validate(&owner))
            .is_ok()
    };
    assert!(valid(base.clone()));
    for val in [
        json!(A[..8].to_owned()),
        json!(A.replace('-', "")),
        json!(Uuid::nil()),
        Value::Null,
        json!(true),
    ] {
        let mut x = base.clone();
        x["handoffTargetId"] = val;
        assert!(!valid(x));
    }
    for (name, val) in [
        ("handoffId", json!(A)),
        ("reference", json!({"id":A})),
        ("dccLock", json!(C)),
        ("source", json!(C)),
        ("skillIds", json!(["maya-scene"])),
        ("referenceSessionIds", json!(["confidential"])),
        (
            "attachments",
            json!([{"encoding":"text","mimeType":"text/plain","name":"asset.txt","data":"text"}]),
        ),
    ] {
        let mut x = base.clone();
        x[name] = val;
        assert!(!valid(x), "{name}");
    }
}

// Drive both Send operations through the production broker. Use the normal
// private runtime for the sender. For a recipient, capture the final HTTP
// admission request instead of scheduling a model or opening an editor.
async fn receiver(
    core: &Recorder,
    broker: &Arc<Assistant>,
    index: usize,
    key: &str,
) -> (Arc<Grant>, String) {
    let sink = reqwest::Proxy::http(&broker.gateway.base).unwrap();
    let client = reqwest::Client::builder()
        .no_proxy()
        .proxy(sink)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(5))
        .build()
        .unwrap();
    let grant = core.connect_with(broker, index, key, client).await;
    let session = open(broker, &grant, key).await;
    // Fail closed before any Send if requests did not reach the inert sink.
    assert!(session.starts_with("offline_"));
    view(broker, &grant, key, &session).await;
    (grant, session)
}

async fn round_trip(target_id: &str, skill: &str) {
    let core = Arc::new(Recorder::default());
    let (broker, _server) = core.broker().await;
    let sender = core.connect(&broker, 0, "source").await;
    let source = open(&broker, &sender, "source").await;
    let (target_index, other_index) = match target_id {
        B => (1, 2),
        C => (2, 1),
        _ => unreachable!(),
    };
    let (target, session) = receiver(&core, &broker, target_index, "target").await;
    let (other, wrong_session) = receiver(&core, &broker, other_index, "other").await;
    let picker = view(&broker, &sender, "source", &source).await;
    let selected = picker["composer"]["targets"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["instanceId"] == target_id)
        .unwrap();
    let selection = selected["id"].as_str().unwrap().parse().unwrap();
    assert_ne!(selection, target.scope.instance.instance_id);
    let sent = call(
        &broker,
        &sender,
        "source",
        Operation::Send,
        outbound(&source, selection),
    )
    .await
    .unwrap();
    let incoming = view(&broker, &target, "target", &session).await;
    let item = &incoming["composer"]["handoffs"][0];
    assert_eq!(item["id"], sent["handoffId"]);
    assert_eq!(item["target"]["instanceId"], target_id);
    assert_eq!(item["source"]["instanceId"], A);
    assert!(!incoming.to_string().contains(NOTE));
    let id = item["id"].as_str().unwrap().parse().unwrap();

    let mut replay = inbound(&wrong_session, id, skill);
    // A wrong-instance attempt must fail on the mailbox binding, even with
    // a valid session and no host-specific Skill to distinguish the peers.
    replay["context"]["skillIds"] = json!([]);
    assert_eq!(
        call(&broker, &other, "other", Operation::Send, replay).await,
        Err(Failure::ConversationUnavailable)
    );
    let request = inbound(&session, id, skill);
    for (key, value) in [
        ("referenceSessionIds", json!([source])),
        (
            "attachments",
            json!([{"name":"p.png","mimeType":"image/png","encoding":"base64","data":"YQ=="}]),
        ),
    ] {
        let mut invalid = request.clone();
        invalid["context"][key] = value;
        assert_eq!(
            call(&broker, &target, "target", Operation::Send, invalid).await,
            Err(Failure::InvalidRequest)
        );
    }
    assert!(core.runs.lock().unwrap().is_empty());
    assert_eq!(core.reads.lock().unwrap().len(), 1);
    let received = call(&broker, &target, "target", Operation::Send, request)
        .await
        .unwrap();
    assert_eq!(received["sessionId"], session);
    assert_eq!(received["status"], "queued");
    let (admitted, body) = core.runs.lock().unwrap()[0].clone();
    assert_eq!(admitted, session);
    let text = body["content"].as_str().unwrap();
    for expected in [
        NOTE,
        "Source.ma",
        "local.txt",
        "Receiver-only dimensions",
        skill,
    ] {
        assert!(text.contains(expected), "{expected}");
    }
    let attrs = &body["context"]["attrs"];
    assert_eq!(attrs["dcc_lock"], target_id);
    assert_eq!(attrs["gateway_session"], target_id);
    assert_eq!(attrs["handoff"]["id"], sent["handoffId"]);
    assert_eq!(attrs["handoff"]["sha256"], sent["sha256"]);
    assert_eq!(attrs["handoff"]["source"], item["source"]);
    assert_eq!(attrs["handoff"]["target"], item["target"]);
    assert_eq!(attrs["composer_skills"], json!([skill]));
    assert_eq!(attrs["composer_text"], "Compare locally");
    assert_eq!(
        attrs["composer_attachments"],
        json!([{"name":"local.txt","mimeType":"text/plain"}])
    );
    assert!(attrs.get("reference_image_id").is_none());

    // The same receiver may reuse the locator, this time without a pre-read.
    let mut again = inbound(&session, id, skill);
    again["context"]["skillIds"] = json!([]);
    again["context"]["attachments"] = json!([]);
    call(&broker, &target, "target", Operation::Send, again)
        .await
        .unwrap();
    let mut reads = vec![format!("maya.{A}.maya_scene__get_session_info")];
    if target_id == C {
        assert_eq!(attrs["scene"], "TargetLevel");
        reads.push(format!("unreal.{C}.unreal_level__get_level_info"));
    } else {
        // Maya uses its scoped provider tools, with no automatic local pre-read.
        assert!(attrs.get("scene_summary").is_none());
    }
    assert_eq!(*core.reads.lock().unwrap(), reads);
    let second = core.runs.lock().unwrap()[1].1.clone();
    assert_eq!(second["context"]["attrs"]["handoff"], attrs["handoff"]);
    assert!(!second.to_string().contains("Receiver-only dimensions"));
    let stored = broker.grants.resolve_reference(&target, id).await.unwrap();
    assert!(!stored.to_string().contains("Receiver-only dimensions"));

    // An ordinary turn in the same conversation does not inherit a handoff.
    call(
        &broker,
        &target,
        "target",
        Operation::Send,
        json!({"sessionId":session,"requestId":Uuid::new_v4(),"text":"Local only"}),
    )
    .await
    .unwrap();
    let plain = core.runs.lock().unwrap()[2].1.clone();
    assert_eq!(plain["content"], "Local only");
    assert!(plain["context"]["attrs"].get("handoff").is_none());
    assert_eq!(plain["context"]["attrs"]["dcc_lock"], target_id);

    // A live mailbox entry cannot outlast a replacement source process.
    core.rows.lock().unwrap()[0]["launch_id"] = json!("restarted");
    assert_eq!(
        call(
            &broker,
            &target,
            "target",
            Operation::Send,
            inbound(&session, id, skill)
        )
        .await,
        Err(Failure::InstanceUnavailable)
    );
    core.rows.lock().unwrap()[0]["launch_id"] = json!(A);
    broker.grants.revoke("target", &target).unwrap();
    let (replacement, fresh) = receiver(&core, &broker, target_index, "fresh").await;
    assert_eq!(
        replacement.scope.instance.instance_id,
        target.scope.instance.instance_id
    );
    assert_ne!(replacement.peer.id, target.peer.id);
    assert_eq!(
        call(
            &broker,
            &replacement,
            "fresh",
            Operation::Send,
            inbound(&fresh, id, skill)
        )
        .await,
        Err(Failure::ConversationUnavailable)
    );
    assert_eq!(core.runs.lock().unwrap().len(), 3);
    assert_eq!(*core.reads.lock().unwrap(), reads);
    broker.grants.close();
}

#[test]
fn maya_2022_to_maya_2024_requires_explicit_recipient_send() {
    run_broker_test(round_trip(B, "maya-scene"));
}

#[test]
fn maya_2022_to_unreal_reads_only_the_local_level_on_reference() {
    run_broker_test(round_trip(C, "unreal-level"));
}

#[test]
fn different_maya_versions_and_unreal_remain_separately_addressed() {
    run_broker_test(async {
        let core = Arc::new(Recorder::default());
        let (broker, _server) = core.broker().await;
        let a = core.connect(&broker, 0, "aa").await;
        let b = core.connect(&broker, 1, "bb").await;
        let c = core.connect(&broker, 2, "cc").await;
        let sa = open(&broker, &a, "aa").await;
        let sb = open(&broker, &b, "bb").await;
        let sc = open(&broker, &c, "cc").await;
        let old = call(
            &broker,
            &b,
            "bb",
            Operation::GetSnapshot,
            json!({"sessionId":sb}),
        )
        .await
        .unwrap();
        assert!(old["composer"].get("targets").is_none());
        assert_eq!(
            view(&broker, &a, "aa", &sa).await["composer"]["targets"],
            json!([])
        );
        view(&broker, &b, "bb", &sb).await;
        view(&broker, &c, "cc", &sc).await;
        let source = view(&broker, &a, "aa", &sa).await;
        let candidates = source["composer"]["targets"].as_array().unwrap();
        assert_eq!(candidates.len(), 2);
        assert!(candidates.iter().any(|r| r["instanceId"] == B
            && r["pid"] == 202
            && r["label"].as_str().unwrap().contains("2024")));
        assert!(candidates
            .iter()
            .any(|r| r["instanceId"] == C && r["pid"] == 303));
        assert!(!source.to_string().contains("never-expose-this"));
        assert!(core.reads.lock().unwrap().is_empty());
        let packet = outbound(&sa, b.peer.id);
        let first = call(&broker, &a, "aa", Operation::Send, packet.clone())
            .await
            .unwrap();
        let retry = call(&broker, &a, "aa", Operation::Send, packet.clone())
            .await
            .unwrap();
        assert_eq!(first, retry);
        let mut changed = packet.clone();
        changed["text"] = json!("changed");
        assert_eq!(
            call(&broker, &a, "aa", Operation::Send, changed)
                .await
                .err(),
            Some(Failure::Conflict)
        );
        assert_eq!(first["status"], "delivered");
        let id: Uuid = first["handoffId"].as_str().unwrap().parse().unwrap();
        assert_eq!(first["sha256"].as_str().unwrap().len(), 64);
        assert_eq!(
            view(&broker, &a, "aa", &sa).await["composer"]["lastHandoff"]["sha256"],
            first["sha256"]
        );
        let target = view(&broker, &b, "bb", &sb).await;
        assert!(target["messages"].as_array().unwrap().is_empty());
        assert!(target["runs"].as_array().unwrap().is_empty());
        let envelope = &target["composer"]["handoffs"][0];
        assert_eq!(envelope["id"], json!(id));
        assert_eq!(envelope["note"], "");
        assert_eq!(envelope["contextId"], sa);
        assert_eq!(envelope["clientId"], A);
        assert_eq!(envelope["recordId"], json!(id));
        assert!(!target.to_string().contains(NOTE));
        let locator = json!({"clientId":A,"contextId":sa,"recordId":id,"kind":"handoff"});
        let resolved = call(&broker, &b, "bb", Operation::ReadContext, locator.clone())
            .await
            .unwrap();
        assert_eq!(resolved["snapshot"]["note"], NOTE);
        assert!(call(&broker, &c, "cc", Operation::ReadContext, locator)
            .await
            .is_err());
        let search = call(
            &broker,
            &a,
            "aa",
            Operation::SearchContexts,
            json!({"clientId":A,"q":"角色"}),
        )
        .await
        .unwrap();
        assert_eq!(search["items"][0]["recordId"], json!(id));
        assert!(search["items"][0].get("payload").is_none());
        assert!(call(
            &broker,
            &b,
            "bb",
            Operation::SearchContexts,
            json!({"clientId":A})
        )
        .await
        .is_err());

        assert_eq!(envelope["source"]["instanceId"], A);
        assert_eq!(envelope["target"]["instanceId"], B);
        assert!(envelope["detail"].as_str().unwrap().contains("Source.ma"));
        let reference = broker.grants.resolve_reference(&b, id).await.unwrap();
        for forbidden in [
            "D:/studio",
            "privateCamera",
            "never-expose-this",
            "must-not-travel",
            "127.0.0.1",
        ] {
            assert!(!reference.to_string().contains(forbidden));
        }
        assert!(broker.grants.resolve_reference(&c, id).await.is_err());
        assert_eq!(
            view(&broker, &c, "cc", &sc).await["composer"]["handoffs"],
            json!([])
        );
        assert_eq!(
            core.reads.lock().unwrap().as_slice(),
            &[format!("maya.{A}.maya_scene__get_session_info")]
        );
        let result = call(&broker, &a, "aa", Operation::Send, outbound(&sa, c.peer.id))
            .await
            .unwrap();
        assert_eq!(result["status"], "delivered");
        let id = Uuid::parse_str(result["handoffId"].as_str().unwrap()).unwrap();
        let mut turn: composer::TurnContext = payload(
            json!({"handoffId":id,"referenceSessionIds":[],"attachments":[],"skillIds":[]}),
        )
        .unwrap();
        turn.reference = Some(broker.grants.resolve_reference(&c, id).await.unwrap());
        let (text, attrs) = c
            .runtime
            .lock()
            .await
            .unwrap()
            .compose_turn(&c.scope, &sc, "Compare", Some(&turn))
            .await
            .unwrap();
        assert!(text.contains("Source.ma") && text.contains(NOTE));
        assert_eq!(attrs["handoff"]["source_request_id"], "read-back-42");
        assert_eq!(attrs["handoff"]["source"]["instanceId"], A);
        assert_eq!(attrs["dcc_lock"], C);
        assert_eq!(attrs["gateway_session"], C);
        assert_eq!(core.reads.lock().unwrap().len(), 2);
        turn.skill_ids.push("unreal-level".into());
        let (_, attrs) = c
            .runtime
            .lock()
            .await
            .unwrap()
            .compose_turn(&c.scope, &sc, "Compare levels", Some(&turn))
            .await
            .unwrap();
        assert_eq!(attrs["scene"], "TargetLevel");
        assert_eq!(attrs["dcc_lock"], C);
        assert_eq!(
            core.reads.lock().unwrap().last().unwrap(),
            &format!("unreal.{C}.unreal_level__get_level_info")
        );
        assert!(b
            .runtime
            .lock()
            .await
            .unwrap()
            .compose_turn(&b.scope, &sb, "invalid", Some(&turn))
            .await
            .is_err());
        broker.grants.revoke("aa", &a).unwrap();
        assert!(broker.grants.resolve_reference(&c, id).await.is_err());
        assert_eq!(
            view(&broker, &b, "bb", &sb).await["composer"]["handoffs"],
            json!([])
        );
        broker.grants.close();
    });
}

#[test]
fn revoked_replaced_ambiguous_or_stale_destinations_do_not_retarget() {
    run_broker_test(async {
        let core = Arc::new(Recorder::default());
        let (broker, _server) = core.broker().await;
        let a = core.connect(&broker, 0, "aa").await;
        let b = core.connect(&broker, 1, "bb").await;
        let sa = open(&broker, &a, "aa").await;
        let sb = open(&broker, &b, "bb").await;
        view(&broker, &a, "aa", &sa).await;
        view(&broker, &b, "bb", &sb).await;
        let duplicate = core.connect(&broker, 1, "duplicate").await;
        let sd = open(&broker, &duplicate, "duplicate").await;
        view(&broker, &duplicate, "duplicate", &sd).await;
        assert_eq!(
            view(&broker, &a, "aa", &sa).await["composer"]["targets"],
            json!([])
        );
        assert!(
            call(&broker, &a, "aa", Operation::Send, outbound(&sa, b.peer.id))
                .await
                .is_err()
        );
        broker.grants.revoke("duplicate", &duplicate).unwrap();
        for target in [duplicate.peer.id, a.peer.id, Uuid::new_v4()] {
            assert!(
                call(&broker, &a, "aa", Operation::Send, outbound(&sa, target))
                    .await
                    .is_err()
            );
        }
        assert!(
            call(&broker, &a, "aa", Operation::Send, outbound(&sb, b.peer.id))
                .await
                .is_err()
        );
        let mut huge = outbound(&sa, b.peer.id);
        huge["text"] = json!("界".repeat(700));
        assert_eq!(
            call(&broker, &a, "aa", Operation::Send, huge).await.err(),
            Some(Failure::InvalidRequest)
        );
        assert!(core.reads.lock().unwrap().is_empty());
        let offer = call(&broker, &a, "aa", Operation::Send, outbound(&sa, b.peer.id))
            .await
            .unwrap();
        let id = Uuid::parse_str(offer["handoffId"].as_str().unwrap()).unwrap();
        b.peer.inbox.lock().unwrap()[0].digest = "0".repeat(64);
        assert_eq!(
            broker.grants.resolve_reference(&b, id).await.err(),
            Some(Failure::Conflict)
        );
        b.peer.inbox.lock().unwrap()[0].expires = Instant::now();
        assert!(broker.grants.resolve_reference(&b, id).await.is_err());
        assert_eq!(
            view(&broker, &b, "bb", &sb).await["composer"]["handoffs"],
            json!([])
        );
        core.change_target.store(true, Ordering::SeqCst);
        assert_eq!(
            call(&broker, &a, "aa", Operation::Send, outbound(&sa, b.peer.id))
                .await
                .err(),
            Some(Failure::InstanceUnavailable)
        );
        assert!(b.peer.inbox.lock().unwrap().is_empty());
        // A launch replacement during the read must not appear as a second,
        // successful delivery in the source's searchable context history.
        let history = call(
            &broker,
            &a,
            "aa",
            Operation::SearchContexts,
            json!({"clientId": A, "contextId": sa, "kind": "handoff"}),
        )
        .await
        .unwrap();
        let deliveries = history["items"].as_array().unwrap();
        assert_eq!(deliveries.len(), 1);
        assert_eq!(deliveries[0]["recordId"], json!(id));
        broker.grants.revoke("bb", &b).unwrap();
        let replacement = core.connect(&broker, 1, "new").await;
        let sid = open(&broker, &replacement, "new").await;
        view(&broker, &replacement, "new", &sid).await;
        assert!(
            call(&broker, &a, "aa", Operation::Send, outbound(&sa, b.peer.id))
                .await
                .is_err()
        );
        assert!(replacement.peer.inbox.lock().unwrap().is_empty());
        broker.grants.close();
    });
}
