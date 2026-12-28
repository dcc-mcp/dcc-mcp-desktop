//! The authenticated service and the public router share a synthetic store.
//! No service startup, discovery, login, gateway, scheduler or provider.
use super::*;
use crate::cuemesh_host::{foreground_review, CueMeshHostStatus, WorkbenchHostStatus};
use axum::{body::Body, http::Request};
use cuemesh_core::{platform::Principal, Directory, MessageRecord, SessionRecord};
use cuemesh_manifest::{ManifestRecord, ManifestSet, TeamManifest};
use cuemesh_persist::{quota::Subject, SqliteStore, Store};
use tower::ServiceExt;

const MAIN: usize = 17;
const PERSONAL: &str = "personal_voxy-lead";
const WHEN: &str = "2026-01-01T00:00:00Z";

struct Fixture {
    owner: Owner,
    public: AppState,
    db: Arc<SqliteStore>,
    _root: tempfile::TempDir,
}

fn base() -> ManifestSet {
    let agents = json!([{
        "id": LEAD, "type": "generic", "name": "DCC Buddy fixture",
        "entrypoints":{"acp":{"protocol":"codex-app-server","command":["nonexistent-fixture-only"]}},
        "capabilities":{"sessions":"supported","acp":"supported"}
    }]);
    ManifestSet {
        team: TeamManifest {
            agents: serde_json::from_value(agents).unwrap(),
            ..Default::default()
        },
        files: vec![ManifestRecord {
            id: "dcc-desktop-voxy-lead".into(),
            path: "desktop-voxy-lead.cuemesh.yaml".into(),
            team: None,
            order: 0,
            agent_ids: vec![LEAD.to_owned()],
            raw: Value::Null,
        }],
    }
}

fn status() -> CueMeshHostStatus {
    CueMeshHostStatus {
        online: true,
        mode: "inproc".into(),
        bind: "127.0.0.1:43210".into(),
        loopback_url: ORIGIN.into(),
        port: 43210,
        lan_enabled: false,
        token_required: false,
        web_bundle_hosted: false,
        version: "fixture".into(),
        home_dir: String::new(),
        sse_token: None,
        last_error: None,
    }
}

impl Fixture {
    async fn new(lead: bool) -> Self {
        for key in [
            "CUEMESH_IDENTITY_FILE",
            "CUEMESH_MEMBERS_FILE",
            "CUEMESH_GATEWAY_FILE",
            "CUEMESH_RESOURCE_POLICY",
            "CUEMESH_ISOLATION_ROOT",
            "CUEMESH_RUNTIMES_DIR",
            "CUEMESH_SYNC_ACCOUNTS_FILE",
            "CUEMESH_SYNC_NODES_FILE",
            "CUEMESH_SYNC_HUB_URL",
            "CUEMESH_SYNC_NODE_TOKEN",
            "CUEMESH_MONICA_TOKEN",
            "CUEMESH_DCC_BUDDY_AUTOMATION_ADDR",
        ] {
            assert!(
                std::env::var_os(key).is_none(),
                "Use an isolated fixture environment"
            );
        }
        let root = tempfile::tempdir_in(env!("CARGO_MANIFEST_DIR")).unwrap();
        let dir = root.path();
        let mut set = base();
        if lead {
            assert!(mark_lead(&mut set));
        }
        let db = Arc::new(SqliteStore::open_memory().unwrap());
        db.migrate().await.unwrap();
        let state = AppState::new(
            Directory::new(set),
            db.clone(),
            "local",
            "127.0.0.1:43210",
            None,
        )
        .unwrap()
        .with_owner_pid(Some(std::process::id()))
        .with_manifest_directory(dir.join("manifests"))
        .with_accounts_directory(dir.join("accounts"))
        .with_personal_directory(dir.join("personal"))
        .with_runtimes_directory(dir.join("runtimes"))
        .with_artifact_directory(dir.join("artifacts"));
        let (public, owner) = attach(foreground_review::protect(state).unwrap(), Some(MAIN), lead);
        assert!(public.token.is_none());
        Self {
            public,
            owner: owner.unwrap(),
            db,
            _root: root,
        }
    }

    fn request(&self, value: Value) -> Invocation {
        Invocation {
            instance_id: Some(self.public.instance_id.clone()),
            ..invocation(value)
        }
    }

    async fn call(&self, value: Value) -> Reply {
        self.owner
            .0
            .invoke(self.request(value), MAIN)
            .await
            .unwrap()
    }

    async fn session(&self, id: &str, agent: &str) {
        self.db
            .upsert_session(&SessionRecord {
                id: id.into(),
                agent_id: agent.into(),
                created_at: WHEN.into(),
                updated_at: WHEN.into(),
                status: "open".into(),
                closed_at: None,
            })
            .await
            .unwrap();
    }
}

#[test]
fn lead_projection_does_not_expand_other_manifests_or_disabled_actors() {
    let mut other = base();
    other.files[0].path = "custom.cuemesh.yaml".into();
    assert!(!mark_lead(&mut other));
    let mut ambiguous = base();
    ambiguous.files.push(ambiguous.files[0].clone());
    assert!(!mark_lead(&mut ambiguous));
    let mut disabled = base();
    disabled.team.agents[0].enabled = Some(false);
    assert!(!mark_lead(&mut disabled));
    let mut worker = base();
    worker.team.agents[0].role = Some("worker".into());
    assert!(!mark_lead(&mut worker));
    let mut restricted = base();
    restricted.team.agents[0]
        .entrypoints
        .get_mut("acp")
        .unwrap()
        .extra
        .insert("automation_tools".into(), json!(false));
    assert!(!mark_lead(&mut restricted));
}

#[tokio::test]
async fn private_owner_can_create_and_read_projects_but_public_state_stays_unprivileged() {
    let fixture = Fixture::new(true).await;
    let info = fixture
        .owner
        .0
        .invoke(
            Invocation {
                origin: ORIGIN.into(),
                instance_id: None,
                request: json!({"op":"inspect"}),
            },
            MAIN,
        )
        .await
        .unwrap();
    assert_eq!(
        info.body,
        json!({"instanceId":fixture.public.instance_id,"leadAgentId":LEAD})
    );
    let private = fixture.call(json!({"op":"accountMe"})).await;
    assert_eq!(private.status, 200);
    assert_eq!(private.body["account_id"], "default");
    assert_eq!(private.body["auth_method"], "static_token");
    let created = fixture
        .call(json!({"op":"addProject","body":{"name":"Lighting"}}))
        .await;
    assert_eq!(created.status, 201);
    let page = fixture.call(json!({"op":"listProjects","limit":1})).await;
    assert_eq!(page.status, 200);
    assert_eq!(page.body["projects"], json!([created.body["project"]]));
    let app = cuemesh_server::router(fixture.public.clone());
    let response = app
        .clone()
        .oneshot(
            Request::get("/api/v1/accounts/me")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let me: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 16384).await.unwrap()).unwrap();
    assert_eq!(me["auth_method"], "loopback");
    let public = app
        .oneshot(
            Request::get("/api/v1/personal/voxy-lead/projects")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(public.status(), 403);
    assert!(fixture.db.list_tasks().await.unwrap().is_empty());
}

#[tokio::test]
async fn chat_availability_tracks_the_same_owner_as_inspect_and_stale_handles_are_revoked() {
    for lead in [false, true] {
        let fixture = Fixture::new(lead).await;
        let bridge = fixture.owner.0.clone();
        let current = status();
        let enabled = bridge.chat_available(&current);
        assert_eq!(enabled, lead);
        let serialized = serde_json::to_value(WorkbenchHostStatus {
            status: current.clone(),
            management_available: enabled,
        })
        .unwrap();
        assert_eq!(serialized["management_available"], lead);
        assert_eq!(serialized["loopback_url"], ORIGIN);
        assert!(serialized.get("credential").is_none());
        for field in [
            "online",
            "mode",
            "bind",
            "loopback_url",
            "port",
            "lan_enabled",
            "token_required",
            "sse_token",
        ] {
            let mut invalid = serde_json::to_value(&current).unwrap();
            invalid[field] = match field {
                "online" => json!(false),
                "mode" => json!("external"),
                "bind" => json!("0.0.0.0:43210"),
                "loopback_url" => json!("http://localhost:43210"),
                "port" => json!(12),
                "sse_token" => json!("fixture-only"),
                _ => json!(true),
            };
            let invalid = serde_json::from_value(invalid).unwrap();
            assert!(!bridge.matches_status(&invalid));
            assert!(!bridge.chat_available(&invalid));
        }
        assert_eq!(fixture.call(json!({"op":"accountMe"})).await.status, 200);
        if !lead {
            assert!(bridge
                .invoke(fixture.request(json!({"op":"listProjects"})), MAIN)
                .await
                .is_err());
            assert!(bridge
                .invoke(fixture.request(direct(true)), MAIN)
                .await
                .is_err());
        }
        let mut wrong = fixture.request(json!({"op":"accountMe"}));
        wrong.origin.push('/');
        assert!(bridge.invoke(wrong, MAIN).await.is_err());
        assert!(bridge
            .invoke(fixture.request(json!({"op":"accountMe"})), MAIN + 1)
            .await
            .is_err());
        let replay = fixture.request(json!({"op":"accountMe"}));
        drop(fixture.owner);
        assert!(!bridge.matches_status(&current));
        assert!(!bridge.chat_available(&current));
        assert!(bridge.invoke(replay, MAIN).await.is_err());
        assert!(bridge
            .service
            .request(
                Request::get("/api/v1/accounts/me")
                    .body(Body::empty())
                    .unwrap()
            )
            .await
            .is_err());
    }
}

#[tokio::test]
async fn both_serial_entry_points_admit_only_the_primary_personal_session() {
    for personal in [true, false] {
        let fixture = Fixture::new(true).await;
        if !personal {
            assert!(fixture
                .owner
                .0
                .invoke(fixture.request(direct(false)), MAIN)
                .await
                .is_err());
        }
        fixture.session(PERSONAL, LEAD).await;
        let result = fixture.call(direct(personal)).await;
        assert_eq!(result.status, 202);
        let tasks = fixture.db.list_tasks().await.unwrap();
        assert_eq!(tasks.len(), 1);
        assert_eq!(tasks[0].agent_id, LEAD);
        assert_eq!(tasks[0].session_id.as_deref(), Some(PERSONAL));
        assert_eq!(tasks[0].source, if personal { "desktop" } else { "web" });
        assert!(result.body.get("full_access").is_none());
    }
    let wrong = Fixture::new(true).await;
    wrong.session(PERSONAL, "other").await;
    for personal in [true, false] {
        assert!(wrong
            .owner
            .0
            .invoke(wrong.request(direct(personal)), MAIN)
            .await
            .is_err());
    }
    assert!(wrong.db.list_tasks().await.unwrap().is_empty());
}

#[tokio::test]
async fn library_only_uses_owned_completion_metadata_and_revalidates_the_item_scope() {
    let fixture = Fixture::new(false).await;
    fixture.session("chat", LEAD).await;
    let record = serde_json::from_value(json!({
        "id":"run_result","session_id":"chat","thread_id":"chat","agent_id":LEAD,"source":"web",
        "kind":"prompt","prompt":"fixture","status":"queued","attempts":0,"max_attempts":1,
        "run_after":WHEN,"created_at":WHEN,"updated_at":WHEN
    }))
    .unwrap();
    Subject::authenticated(&Principal::local_owner())
        .unwrap()
        .scope(fixture.db.upsert_task(&record))
        .await
        .unwrap();
    let mut task = fixture
        .db
        .claim_next_task("2026-01-02T00:00:00Z", "2099-01-03T00:00:00Z", "fixture")
        .await
        .unwrap()
        .unwrap();
    let at = "2026-01-02T00:01:00Z";
    task.status = "completed".into();
    task.updated_at = at.into();
    task.completed_at = Some(at.into());
    let reply = MessageRecord {
        id: "msg_run_result_assistant".into(),
        role: "assistant".into(),
        session_id: "chat".into(),
        seq: 0,
        created_at: at.into(),
        content: "fixture".into(),
        context: None,
    };
    assert!(fixture
        .db
        .finish_claimed_task(&task, Some(&reply), None)
        .await
        .unwrap());
    let receipt = fixture
        .call(json!({"op":"registerItem","body":{
            "session_id":"chat","agent_id":LEAD,"run_id":"run_result",
            "outputs":[{"kind":"image","path":"/artifacts/fixture.png"}]
        }}))
        .await;
    assert_eq!(receipt.status, 200);
    assert_eq!(receipt.body["registered"], 1);
    let page = fixture
        .call(json!({"op":"listItems","session_id":"chat","kind":"image"}))
        .await;
    assert_eq!(page.status, 200);
    assert_eq!(page.body["count"], 1);
    let item = &page.body["items"][0];
    let read = fixture
        .call(json!({"op":"getItem","itemId":item["id"],"session_id":"chat","agent_id":LEAD}))
        .await;
    assert_eq!(read.status, 200);
    assert_eq!(&read.body["item"], item);
    let other = fixture
        .call(json!({"op":"getItem","itemId":item["id"],"session_id":"other"}))
        .await;
    assert_eq!(other.status, 404);
    assert!(other.body.get("item").is_none());
}
