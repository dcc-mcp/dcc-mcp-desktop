//! Grant-local HTTP tests. No provider, personal database, editor or UI.
use super::*;
use crate::embedded_assistant::{gateway::Gateway, Instance};
use axum::{
    extract::State,
    http::HeaderMap,
    routing::{get, post},
    Json, Router,
};
use std::sync::{atomic::AtomicBool, Mutex};
use std::time::Instant;

const FIRST: &str = "bbbbbbbbbbbb4bbb8bbbbbbbbbbbbbbb";
const SECOND: &str = "aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa";

pub(super) fn runner() -> Value {
    json!({"agent_id":AGENT_ID, "entrypoints":{"acp":{
        "protocol":"claude-cli", "transport":"command", "configured":true, "available":true
    }}})
}

fn catalog(capabilities: Value) -> Value {
    let mut agent = runner();
    agent["capabilities"] = capabilities;
    let mut foreign = runner();
    foreign["agent_id"] = json!("foreign");
    foreign["capabilities"] = json!({"reference_images":false});
    json!({"runtimes":[foreign, agent]})
}

fn batch() -> TurnContext {
    serde_json::from_value(json!({
        "skillIds":[], "referenceSessionIds":[], "attachments":[
            {"name":"z.png","mimeType":"image/png","encoding":"base64","data":"iVBORw0KGgoA"},
            {"name":"notes.txt","mimeType":"text/plain","encoding":"text","data":"猫"},
            {"name":"a.png","mimeType":"image/png","encoding":"base64","data":"iVBORw0KGgoB"}
        ]
    }))
    .unwrap()
}

struct Probe {
    catalog: Value,
    catalog_reads: usize,
    uploads: Vec<Value>,
    runs: Vec<Value>,
    second: Value,
    disable_on_upload: bool,
    lose_reply: bool,
}

type Shared = Arc<Mutex<Probe>>;

fn receipt() -> Value {
    json!({"id":"r", "session_id":"s", "agent_id":AGENT_ID, "kind":"prompt","status":"queued"})
}

async fn fixture() -> (Runtime, Scope, Shared) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let probe = Arc::new(Mutex::new(Probe {
        catalog: catalog(json!({"reference_images":true, "max_reference_images":2,
            "max_reference_image_bytes":9, "max_attachments":3, "total_attachment_bytes":21})),
        catalog_reads: 0,
        uploads: Vec::new(),
        runs: Vec::new(),
        second: json!({"id":SECOND}),
        disable_on_upload: false,
        lose_reply: false,
    }));
    let app = Router::new()
        .route(
            "/runtimes",
            get(|State(p): State<Shared>, headers: HeaderMap| async move {
                assert_eq!(headers["authorization"], "Bearer test-only");
                let mut probe = p.lock().unwrap();
                probe.catalog_reads += 1;
                Json(probe.catalog.clone())
            }),
        )
        .route(
            "/sessions/s/images",
            post(
                |State(p): State<Shared>, Json(body): Json<Value>| async move {
                    let mut probe = p.lock().unwrap();
                    probe.uploads.push(body);
                    if probe.uploads.len() == 1 {
                        return (StatusCode::CREATED, Json(json!({"id":FIRST})));
                    }
                    if probe.disable_on_upload {
                        probe.catalog = catalog(json!({"reference_images":false}));
                    }
                    if probe.second.is_null() {
                        return (StatusCode::BAD_REQUEST, Json(Value::Null));
                    }
                    (StatusCode::CREATED, Json(probe.second.clone()))
                },
            ),
        )
        .route(
            "/sessions/s/runs",
            post(
                |State(p): State<Shared>, headers: HeaderMap, Json(body): Json<Value>| async move {
                    assert!(headers.contains_key("idempotency-key"));
                    let mut probe = p.lock().unwrap();
                    probe.runs.push(body);
                    if std::mem::take(&mut probe.lose_reply) {
                        return (StatusCode::SERVICE_UNAVAILABLE, Json(Value::Null));
                    }
                    (StatusCode::OK, Json(receipt()))
                },
            ),
        )
        .route("/runs/r", get(|| async { Json(receipt()) }))
        .with_state(probe.clone());
    let (stop, stopped) = oneshot::channel();
    let server = tokio::spawn(async move {
        axum::serve(listener, app)
            .with_graceful_shutdown(async move {
                let _ = stopped.await;
            })
            .await
            .unwrap();
    });
    let client = Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()
        .unwrap();
    let scope = Scope {
        gateway: Gateway {
            client: client.clone(),
            base: base.clone(),
        },
        archive: cuemesh_persist::context_index::ContextIndex::open_memory().unwrap(),
        registration: Value::Null,
        instance: Instance {
            dcc_type: "maya".into(),
            instance_id: uuid::Uuid::new_v4(),
            pid: 123,
        },
        expiry: Instant::now() + Duration::from_secs(60),
        revoked: Arc::new(AtomicBool::new(false)),
    };
    let runtime = Runtime {
        client,
        base,
        bearer: "test-only".into(),
        gateway_url: "unused".into(),
        _shutdown: stop,
        _gateway: ScopedListener(server),
        preference_database: None,
        sessions: BTreeMap::from([("s".into(), Conversation::default())]),
        inspections: Default::default(),
        skills: Default::default(),
    };
    (runtime, scope, probe)
}

#[tokio::test]
async fn malformed_later_image_is_rejected_before_the_first_upload() {
    let (mut runtime, scope, probe) = fixture().await;
    let mut turn = batch();
    turn.attachments[2].mime_type = "image/jpeg".into();
    let key = uuid::Uuid::new_v4().to_string();
    assert_eq!(
        runtime
            .send_with_context(&scope, "s", "read", &key, Some(&turn))
            .await,
        Err(Failure::InvalidRequest)
    );
    assert!(!runtime.has_pending_request("s", &key));
    let probe = probe.lock().unwrap();
    assert_eq!(probe.catalog_reads, 0);
    assert!(probe.uploads.is_empty() && probe.runs.is_empty());
}

#[tokio::test]
async fn plain_chat_does_not_depend_on_the_catalog_and_text_files_never_emit_image_ids() {
    for with_text_file in [false, true] {
        let (mut runtime, scope, probe) = fixture().await;
        let mut turn = batch();
        turn.attachments
            .retain(|file| with_text_file && file.encoding == Encoding::Text);
        probe.lock().unwrap().catalog = if with_text_file {
            catalog(
                json!({"reference_images":false,"max_reference_images":0,"total_attachment_bytes":3}),
            )
        } else {
            Value::Null
        };
        let key = uuid::Uuid::new_v4().to_string();
        runtime
            .send_with_context(&scope, "s", "read", &key, Some(&turn))
            .await
            .unwrap();
        let probe = probe.lock().unwrap();
        if !with_text_file {
            assert_eq!(probe.catalog_reads, 0);
        }
        assert!(probe.uploads.is_empty());
        assert_eq!(probe.runs.len(), 1);
        let run = &probe.runs[0];
        assert_eq!(
            run["content"].as_str().unwrap().contains("猫"),
            with_text_file
        );
        let attrs = &run["context"]["attrs"];
        assert!(attrs.get("reference_image_id").is_none());
        assert!(attrs.get("reference_image_ids").is_none());
    }
}

#[tokio::test]
async fn catalog_downgrade_is_enforced_before_any_upload_or_inspection() {
    let (mut runtime, scope, probe) = fixture().await;
    let caps = runtime.composer_capabilities(&scope.instance).await;
    assert_eq!(caps["maxImages"], 2);
    assert_eq!(caps["maxAttachments"], 3);
    assert_eq!(caps["imageBytes"], 9);
    assert_eq!(caps["totalAttachmentBytes"], 21);
    let key = uuid::Uuid::new_v4().to_string();
    for reduced in [
        json!({"reference_images":false}),
        json!({"reference_images":true,"max_reference_images":0}),
        json!({"reference_images":true,"max_reference_images":1}),
        json!({"reference_images":true,"max_reference_images":2,"max_reference_image_bytes":8}),
        json!({"reference_images":true,"max_reference_images":2,"max_attachments":2}),
        json!({"reference_images":true,"max_reference_images":2,"total_attachment_bytes":20}),
    ] {
        probe.lock().unwrap().catalog = catalog(reduced);
        assert_eq!(
            runtime
                .send_with_context(&scope, "s", "read", &key, Some(&batch()))
                .await,
            Err(Failure::InvalidRequest)
        );
    }
    probe.lock().unwrap().catalog = catalog(json!({"reference_images":false}));
    let inspection = TurnContext {
        skill_ids: vec!["maya-model-views".into()],
        ..Default::default()
    };
    assert_eq!(
        runtime
            .send_with_context(&scope, "s", "inspect", &key, Some(&inspection))
            .await,
        Err(Failure::InvalidRequest)
    );
    assert!(runtime.inspections.get().is_none());
    let probe = probe.lock().unwrap();
    assert!(probe.uploads.is_empty() && probe.runs.is_empty());
}

#[tokio::test]
async fn ordered_images_survive_retry_without_reupload_or_a_second_reference_field() {
    let (mut runtime, scope, probe) = fixture().await;
    let key = uuid::Uuid::new_v4().to_string();
    let turn = batch();
    probe.lock().unwrap().lose_reply = true;
    assert_eq!(
        runtime
            .send_with_context(&scope, "s", "read", &key, Some(&turn))
            .await,
        Err(Failure::Unavailable)
    );
    assert!(runtime.has_pending_request("s", &key));
    let limits = probe.lock().unwrap().catalog.clone();
    let mut reordered = batch();
    reordered.attachments.swap(0, 2);
    assert_eq!(
        runtime
            .send_with_context(&scope, "s", "read", &key, Some(&reordered))
            .await,
        Err(Failure::Conflict)
    );
    for reduced in [
        json!({"reference_images":false}),
        json!({"reference_images":true,"max_reference_images":2,"max_attachments":2}),
        json!({"reference_images":true,"max_reference_images":2,"total_attachment_bytes":20}),
        json!({"reference_images":true,"max_reference_images":2,"max_reference_image_bytes":8}),
    ] {
        probe.lock().unwrap().catalog = catalog(reduced);
        assert_eq!(
            runtime
                .send_with_context(&scope, "s", "read", &key, Some(&turn))
                .await,
            Err(Failure::InvalidRequest)
        );
    }
    assert!(runtime.has_pending_request("s", &key));
    assert_eq!(probe.lock().unwrap().runs.len(), 1);
    probe.lock().unwrap().catalog = limits;
    runtime
        .send_with_context(&scope, "s", "read", &key, Some(&turn))
        .await
        .unwrap();
    probe.lock().unwrap().catalog = catalog(json!({"max_attachments":0}));
    runtime
        .send_with_context(&scope, "s", "read", &key, Some(&turn))
        .await
        .unwrap();
    let probe = probe.lock().unwrap();
    assert_eq!(probe.uploads.len(), 2);
    assert_eq!(probe.uploads[0]["name"], "z.png");
    assert_eq!(probe.uploads[1]["name"], "a.png");
    assert_eq!(probe.runs.len(), 2);
    assert_eq!(probe.runs[0], probe.runs[1]);
    let attrs = &probe.runs[0]["context"]["attrs"];
    assert_eq!(attrs["reference_image_ids"], json!([FIRST, SECOND]));
    assert!(attrs.get("reference_image_id").is_none());
    assert_eq!(attrs["composer_attachments"][1]["name"], "notes.txt");
    assert_eq!(attrs["dcc_lock"], json!(scope.instance.instance_id));
}

#[tokio::test]
async fn partial_or_untrusted_uploads_never_post_a_prompt() {
    for second in [
        Value::Null,
        json!({}),
        json!({"id":FIRST}),
        json!({"id":"bad"}),
        json!({"id":SECOND,"session_id":"foreign"}),
        json!({"id":SECOND,"sessionId":"foreign"}),
        json!({"id":uuid::Uuid::nil()}),
    ] {
        let (mut runtime, scope, probe) = fixture().await;
        probe.lock().unwrap().second = second;
        let key = uuid::Uuid::new_v4().to_string();
        assert!(runtime
            .send_with_context(&scope, "s", "read", &key, Some(&batch()))
            .await
            .is_err());
        assert!(!runtime.has_pending_request("s", &key));
        let probe = probe.lock().unwrap();
        assert_eq!(probe.uploads.len(), 2);
        assert!(probe.runs.is_empty());
    }
}

#[tokio::test]
async fn catalog_change_during_upload_blocks_final_admission() {
    let (mut runtime, scope, probe) = fixture().await;
    probe.lock().unwrap().disable_on_upload = true;
    let key = uuid::Uuid::new_v4().to_string();
    assert_eq!(
        runtime
            .send_with_context(&scope, "s", "read", &key, Some(&batch()))
            .await,
        Err(Failure::InvalidRequest)
    );
    let probe = probe.lock().unwrap();
    assert_eq!(probe.uploads.len(), 2);
    assert!(probe.runs.is_empty());
}

#[tokio::test]
async fn legacy_runner_accepts_single_wire_form_only_and_unverified_agents_fail_closed() {
    let (mut runtime, scope, probe) = fixture().await;
    probe.lock().unwrap().catalog = json!({"runtimes":[runner()]});
    let caps = runtime.composer_capabilities(&scope.instance).await;
    assert_eq!(caps["maxImages"], 1);
    let mut turn = batch();
    turn.attachments.truncate(1);
    let key = uuid::Uuid::new_v4().to_string();
    runtime
        .send_with_context(&scope, "s", "read", &key, Some(&turn))
        .await
        .unwrap();
    let attrs = probe.lock().unwrap().runs[0]["context"]["attrs"].clone();
    assert_eq!(attrs["reference_image_id"], FIRST);
    assert!(attrs.get("reference_image_ids").is_none());
    for rows in [
        json!([]),
        json!([runner(), runner()]),
        json!([{"agent_id":"foreign"}]),
    ] {
        probe.lock().unwrap().catalog = json!({"runtimes":rows});
        let caps = runtime.composer_capabilities(&scope.instance).await;
        assert_eq!(caps["maxImages"], 0);
        assert_eq!(caps["maxAttachments"], 0);
        assert!(runtime
            .send_with_context(
                &scope,
                "s",
                "read",
                &uuid::Uuid::new_v4().to_string(),
                Some(&turn)
            )
            .await
            .is_err());
    }
    assert_eq!(probe.lock().unwrap().uploads.len(), 1);
}
