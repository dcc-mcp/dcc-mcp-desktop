//! Exercise the candidate SDK against the exact CueMesh router embedded in Desktop.
//! No scheduler or provider runs. A queued admission is never treated as delivery.

use cuemesh_core::Directory;
use cuemesh_manifest::{ManifestSet, TeamManifest};
use cuemesh_persist::{SqliteStore, Store};
use cuemesh_server::{router, AppState};
use personal_agent_core::{
    http_adapter::{
        CueMeshHttpAuthority, HttpAdapterConfig, NotificationMode, ScheduleRequest, UserTaskHint,
        UserTaskIntent,
    },
    policy::{Goal, RevisionedGoal, RevisionedTrigger, Trigger},
    readiness::ReadinessState,
    service::{PersonalAgentService, ServiceError, TriggerResult},
};
use serde_json::json;
use std::sync::Arc;

const AGENT: &str = "fixture";
const SESSION: &str = "personal_fixture";

#[tokio::test(flavor = "current_thread")]
async fn independent_clients_share_one_render_follow_up_and_reject_stale_goals() {
    let root = tempfile::tempdir().unwrap();
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let bind = listener.local_addr().unwrap().to_string();
    let token = uuid::Uuid::new_v4().to_string();
    let store = Arc::new(SqliteStore::open_memory().unwrap());
    store.migrate().await.unwrap();
    let directory = Directory::new(ManifestSet {
        team: TeamManifest {
            agents: serde_json::from_value(json!([{
                "id": AGENT, "name": "Disposable report", "type": "generic",
                "entrypoints": {"acp": {"protocol": "codex-app-server", "command": ["unused-fixture"]}},
                "capabilities": {"sessions": "supported", "acp": "supported"}
            }])).unwrap(),
            ..Default::default()
        },
        files: vec![],
    });
    let state = AppState::new(
        directory,
        store.clone(),
        "local",
        &bind,
        Some(token.clone()),
    )
    .unwrap()
    .with_personal_directory(root.path().join("personal"))
    .with_manifest_directory(root.path().join("manifests"))
    .with_accounts_directory(root.path().join("accounts"))
    .with_runtimes_directory(root.path().join("runtimes"))
    .with_artifact_directory(root.path().join("artifacts"));
    let server = tokio::spawn(async move { axum::serve(listener, router(state)).await.unwrap() });
    let result = tokio::task::spawn_blocking(move || {
        let client = |credential: &str| {
            let mut config =
                HttpAdapterConfig::loopback(format!("http://{bind}"), AGENT, credential);
            config.notification = NotificationMode::Silent;
            CueMeshHttpAuthority::new(config).unwrap()
        };
        assert!(matches!(
            client("invalid").list_schedules(),
            Err(ServiceError::Unauthorized { .. })
        ));
        let mut desktop = PersonalAgentService::new(client(&token));
        let other = client(&token);
        // The current embedded authority predates automatic first-run discovery.
        // Never claim a 0.20.0 discovery result from the newer SDK pin alone.
        assert_eq!(
            other.first_run_readiness(false).unwrap().state,
            ReadinessState::UnsupportedSnapshot
        );
        let mut request = ScheduleRequest {
            id: "daily-report".into(),
            name: "Daily report".into(),
            schedule_expr: "0 9 * * *".into(),
            prompt: "Summarize the disposable render log.".into(),
            enabled: true,
        };
        let first = desktop
            .authority()
            .save_schedule_checked(&request, None)
            .unwrap();
        assert_eq!(first.revision, Some(1));
        assert_eq!(first.prompt, request.prompt);
        assert_eq!(
            other.list_schedules().unwrap(),
            std::slice::from_ref(&first)
        );
        let goal = RevisionedGoal {
            goal: Goal {
                id: first.id.clone(),
                scope: "report.draft".into(),
                active: first.enabled,
                allow_proactive: true,
            },
            revision: first.revision.unwrap(),
        };
        let mut event = RevisionedTrigger {
            trigger: Trigger {
                id: "render-complete".into(),
                goal_id: first.id.clone(),
                requested_scope: goal.goal.scope.clone(),
                idempotency_key: "daily-report-1-render-42".into(),
                actionable: false,
            },
            target_revision: goal.revision,
            evidence: None,
        };
        let submit = |service: &mut PersonalAgentService<_>, event: &RevisionedTrigger| {
            service
                .handle_revisioned_trigger(&goal, SESSION, event, Some(&first.prompt))
                .unwrap()
        };
        assert!(matches!(
            submit(&mut desktop, &event),
            TriggerResult::NoAction { .. }
        ));
        event.trigger.actionable = true;
        let TriggerResult::Delegated { record, .. } = submit(&mut desktop, &event) else {
            panic!("missing admission");
        };
        let run = record.refs.task.as_deref().unwrap();
        let task = record.user_task_id.as_deref().unwrap();
        assert_eq!(record.refs.session, SESSION);
        assert_ne!(task, run);
        let observed = other.get_run(run).unwrap();
        assert_eq!(observed.run_id, run);
        assert_eq!(observed.session_id.as_deref(), Some(SESSION));
        assert_eq!(observed.status.as_deref(), Some("queued"));
        let TriggerResult::Delegated { record: replay, .. } =
            submit(&mut PersonalAgentService::new(client(&token)), &event)
        else {
            panic!("missing replay");
        };
        assert_eq!(replay.refs, record.refs);
        assert_eq!(replay.user_task_id, record.user_task_id);
        request.enabled = false;
        request.prompt = "Retain the draft for review.".into();
        let paused = other
            .save_schedule_checked(&request, first.revision)
            .unwrap();
        assert_eq!(paused.revision, Some(2));
        assert!(!paused.enabled);
        assert_eq!(paused.prompt, request.prompt);
        assert_ne!(paused.prompt, first.prompt);
        assert!(matches!(
            desktop
                .authority()
                .run_schedule_now(&first.id, first.revision),
            Err(ServiceError::RevisionConflict {
                expected: 1,
                current: 2,
                ..
            })
        ));
        request.enabled = true;
        assert!(matches!(
            desktop
                .authority()
                .save_schedule_checked(&request, first.revision),
            Err(ServiceError::RevisionConflict {
                expected: 1,
                current: 2,
                ..
            })
        ));
        assert_eq!(desktop.authority().list_schedules().unwrap(), [paused]);
        other.cancel_run(run).unwrap();
        assert_eq!(
            desktop.authority().get_run(run).unwrap().status.as_deref(),
            Some("cancelled")
        );
        // Resuming the existing task is an explicit request, independent of the paused trigger.
        let resumed = other
            .submit_personal_run(
                "Continue the draft without sending it.",
                "explicit-resume",
                Some(NotificationMode::Silent),
                Some(&UserTaskHint {
                    intent: UserTaskIntent::Resume,
                    target_id: Some(task.to_owned()),
                    alias: None,
                    summary: None,
                }),
            )
            .unwrap();
        assert_eq!(resumed.user_task_id.as_deref(), Some(task));
        assert_eq!(resumed.session_id.as_deref(), Some(SESSION));
        assert_ne!(resumed.run_id, run);
        desktop.authority().cancel_run(&resumed.run_id).unwrap();
        (run.to_owned(), resumed.run_id)
    })
    .await;
    server.abort();
    let _ = server.await;
    let (original, resumed) = result.unwrap();
    let runs = store.list_tasks().await.unwrap();
    assert_eq!(runs.len(), 2);
    for id in [original, resumed] {
        assert!(runs
            .iter()
            .any(|run| run.id == id && run.status == "cancelled"));
    }
}
