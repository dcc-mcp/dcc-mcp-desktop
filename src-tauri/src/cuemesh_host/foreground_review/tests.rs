//! Exercise the embedded guard with an in-memory store and the authenticated
//! router only. No listener, discovery, WebView, scheduler or runtime launch.

use super::protect;
use axum::{
    body::{to_bytes, Body},
    http::{Method, Request, StatusCode},
};
use cuemesh_core::{Directory, SessionRecord};
use cuemesh_manifest::ManifestSet;
use cuemesh_persist::{SqliteStore, Store};
use cuemesh_server::{router, AppState};
use serde_json::{json, Value};
use std::sync::Arc;
use tower::ServiceExt;

pub(super) const SESSION: &str = "ses_foreground_fixture";
pub(super) const AGENT: &str = "fixture-native";
pub(super) const POLICY: &str = "/api/v1/sessions/ses_foreground_fixture/policy";
const RUNS: &str = "/api/v1/sessions/ses_foreground_fixture/runs";
const MODE: &str = "danger-full-access";

pub(super) struct Fixture {
    pub(super) state: AppState,
    store: Arc<SqliteStore>,
}

impl Fixture {
    async fn new(lan: bool) -> Self {
        Self::with_provider(lan, "codex-app-server").await
    }

    pub(super) async fn with_provider(lan: bool, provider: &str) -> Self {
        // AppState::new reads optional operator files and adapters. Refuse
        // ambient configuration without mutating the shared test environment.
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
        let set = ManifestSet {
            team: serde_json::from_value(json!({
                "apiVersion":"cuemesh.dev/v1", "kind":"Team", "metadata":{"name":"fixture"},
                "agents":[{"id":AGENT, "type":"generic","entrypoints":{
                    "acp":{"protocol":provider,"command":["nonexistent-fixture-only"]}
                }}]
            }))
            .unwrap(),
            files: Vec::new(),
        };
        let store = Arc::new(SqliteStore::open_memory().unwrap());
        store.migrate().await.unwrap();
        let time = "2026-01-01T00:00:00Z";
        store
            .upsert_session(&SessionRecord {
                id: SESSION.into(),
                agent_id: AGENT.into(),
                status: "open".into(),
                created_at: time.into(),
                updated_at: time.into(),
                closed_at: None,
            })
            .await
            .unwrap();
        let state = AppState::new(
            Directory::new(set),
            store.clone(),
            if lan { "remote" } else { "local" },
            if lan { "0.0.0.0:0" } else { "127.0.0.1:0" },
            lan.then(|| "fixture-only".to_owned()),
        )
        .unwrap()
        .with_owner_pid(Some(std::process::id()));
        Self {
            state: protect(state).unwrap(),
            store,
        }
    }

    pub(super) async fn assert_no_turn(&self) {
        assert!(self.store.list_tasks().await.unwrap().is_empty());
        assert!(self.store.list_runs().await.unwrap().is_empty());
        assert!(self.store.list_messages(SESSION).await.unwrap().is_empty());
    }
}

pub(super) async fn request(
    state: &AppState,
    method: Method,
    path: &str,
    body: Value,
) -> (StatusCode, Value) {
    let mut builder = Request::builder()
        .method(method)
        .uri(path)
        .header("content-type", "application/json");
    if path == RUNS {
        builder = builder.header("idempotency-key", uuid::Uuid::new_v4().to_string());
    }
    if state.token.is_some() {
        builder = builder.header("authorization", "Bearer fixture-only");
    }
    let request = builder.body(Body::from(body.to_string())).unwrap();
    let response = router(state.clone()).oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = to_bytes(response.into_body(), 64 * 1024).await.unwrap();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

async fn policy(state: &AppState, revision: u64) -> Value {
    let (status, view) = request(state, Method::GET, POLICY, Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(view["session_id"], SESSION);
    assert_eq!(view["account_id"], "default");
    assert_eq!(view["provider"], "codex-app-server");
    assert_eq!(view["revision"], revision);
    assert_ne!(view["capabilities"]["full_access_per_run"], true);
    view
}

#[tokio::test]
async fn public_owner_and_authenticated_lan_never_gain_a_foreground_grant() {
    for lan in [false, true] {
        let fixture = Fixture::new(lan).await;
        let initial = policy(&fixture.state, 0).await;
        assert!(initial["configured"].is_null());
        // Removing the PID from a derived state must not remove the host guard.
        // This also catches relying on the server's owner-PID heuristic alone.
        let derived = fixture.state.clone().with_owner_pid(None);
        for state in [&fixture.state, &derived] {
            for body in [
                json!({"expected_revision":0, "session_id":SESSION, "account_id":"default", "permission_mode":MODE}),
                json!({"expected_revision":0, "permission_mode":"auto"}),
                json!({"expected_revision":0, "permission_mode":"bypassPermissions"}),
                json!({"expected_revision":0, "sandbox":"dangerFullAccess"}),
                json!({"expected_revision":0, "permission_mode":"read-only", "approval_policy":"never"}),
            ] {
                let (status, _) = request(state, Method::PUT, POLICY, body).await;
                assert_eq!(status, StatusCode::FORBIDDEN);
            }
        }
        assert_eq!(policy(&fixture.state, 0).await, initial);
        fixture.assert_no_turn().await;
    }
}

#[tokio::test]
async fn a_matching_public_tuple_is_data_and_never_creates_a_run() {
    let fixture = Fixture::new(false).await;
    let scope = json!({
        "session_id":SESSION, "agent_id":AGENT, "account_id":"default",
        "provider":"codex-app-server", "expected_revision":0
    });
    for mismatch in [
        None,
        Some(("session_id", json!("other-session"))),
        Some(("agent_id", json!("other-agent"))),
        Some(("account_id", json!("other-owner"))),
        Some(("provider", json!("claude-cli"))),
        Some(("expected_revision", json!(1))),
    ] {
        let mut supplied = scope.clone();
        if let Some((field, value)) = mismatch {
            supplied[field] = value;
        }
        let (status, _) = request(
            &fixture.state,
            Method::POST,
            RUNS,
            json!({
                "content":"fixture", "full_access":supplied,
                "context":{"kind":"other","app":"dcc-buddy","attrs":{"input_modality":"text"}}
            }),
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
    }
    // A malformed envelope cannot become an ordinary turn.
    for body in [
        json!({"content":"fixture","full_access":null}),
        json!({"content":"fixture","full_access":scope,"run_after":"invalid"}),
        json!({"content":"fixture","fullAccess":scope}),
    ] {
        let (status, _) = request(&fixture.state, Method::POST, RUNS, body).await;
        assert!(status.is_client_error());
    }
    for mode in [MODE, "auto", "bypassPermissions"] {
        let (status, _) = request(
            &fixture.state,
            Method::POST,
            RUNS,
            json!({"content":"fixture","options":{"permission_mode":mode}}),
        )
        .await;
        assert!(status.is_client_error());
    }
    policy(&fixture.state, 0).await;
    fixture.assert_no_turn().await;
}

#[tokio::test]
async fn bounded_changes_and_revocation_remain_available_without_consent() {
    let fixture = Fixture::new(false).await;
    let state = &fixture.state;
    for (revision, mode) in [(0, "workspace-write"), (1, "read-only")] {
        let (status, receipt) = request(
            state,
            Method::PUT,
            POLICY,
            json!({
                "session_id": SESSION, "account_id": "default",
                "expected_revision": revision, "permission_mode": mode
            }),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_ne!(receipt["capabilities"]["full_access_per_run"], true);
        let view = policy(state, revision + 1).await;
        assert_eq!(view["configured"]["sandbox"], mode);
        assert_eq!(view["configured"]["approval_policy"], "on-request");
    }
    let (status, _) = request(
        state,
        Method::PUT,
        POLICY,
        json!({"expected_revision":1, "permission_mode":"workspace-write"}),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    let (status, _) = request(
        state,
        Method::POST,
        &format!("{POLICY}/revoke"),
        json!({"session_id":SESSION, "account_id":"default", "expected_revision":2}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let view = policy(state, 3).await;
    assert_eq!(view["revoked"], true);
    assert!(view["configured"].is_null());
    fixture.assert_no_turn().await;
}
