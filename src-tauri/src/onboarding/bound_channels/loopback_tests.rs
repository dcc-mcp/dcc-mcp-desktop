//! The HTTP responder stands in for CueMesh only. Exercise the real desktop
//! commands and GuideKit verdict without opening an external app or a socket
//! to any existing service.
use super::read_bound_channels;
use crate::onboarding::live::{live_guide, verify_live_channel, Command, LiveGuide};
use axum::{
    routing::{get, post},
    Json, Router,
};
use guidekit::runtime::Binding;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use tauri::Manager;

tokio::task_local! {
    static PORT: u16;
}

// Override discovery only inside this future, never the process-wide host.
pub(super) fn hosted_loopback_endpoint() -> Option<(String, bool, bool)> {
    PORT.try_with(|port| Some((format!("http://127.0.0.1:{port}"), false, false)))
        .unwrap_or_else(|_| crate::cuemesh_host::hosted_loopback_endpoint())
}

fn binding(snapshot: &Value) -> Binding {
    serde_json::from_value(snapshot["state"]["binding"].clone()).unwrap()
}

#[tokio::test]
async fn only_a_fresh_loopback_reply_completes_the_live_channel_check() {
    let requests = Arc::new(Mutex::new(Vec::<String>::new()));
    let captured = requests.clone();
    let service = Router::new()
        .route(
            "/api/v1/personal/voxy-lead/wecom/channels",
            get(|| async {
                Json(json!({"channels": [{
                    "id": "wcinst_test", "agent_id": "voxy-lead",
                    "bot_name": "Fixture", "connected": true
                }]}))
            }),
        )
        .route(
            "/api/v1/personal/voxy-lead/wecom/channels/wcinst_test/verify",
            post(move |Json(body): Json<Value>| async move {
                let id = body["request_id"].as_str().unwrap();
                assert_eq!(body, json!({"request_id":id}));
                uuid::Uuid::parse_str(id).unwrap();
                let mut seen = captured.lock().unwrap();
                assert!(!seen.iter().any(|prior| prior == id));
                seen.push(id.to_owned());
                // First fail despite a connected list entry. On retry replay a
                // positive verdict for the old challenge, then answer correctly.
                Json(json!({
                    "request_id": if seen.len() == 2 { &seen[0] } else { id },
                    "agent_id":"voxy-lead", "installation_id":"wcinst_test",
                    "connected":true, "ok":seen.len() > 1
                }))
            }),
        );
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = tokio::spawn(async move { axum::serve(listener, service).await.unwrap() });

    PORT.scope(port, async {
        let app = tauri::test::mock_app();
        app.manage(LiveGuide::default());
        let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        // Existing starts at the same subscribe checkpoint as a manual return.
        let mut snapshot = live_guide(window.clone(), app.state(), Command::Existing {})
            .await
            .unwrap();
        let initial = binding(&snapshot);
        assert_eq!(initial.step_id, "subscribe");
        assert_eq!(snapshot["state"]["status"], "active");
        let list = read_bound_channels(window.clone()).await.unwrap();
        assert_eq!(
            serde_json::to_value(list).unwrap(),
            json!([{
                "id":"wcinst_test", "bot_name":"Fixture", "connected":true
            }])
        );
        for expected in ["failed", "failed", "completed"] {
            let result = verify_live_channel(
                window.clone(),
                app.state(),
                binding(&snapshot),
                "wcinst_test".into(),
            )
            .await
            .unwrap();
            assert_eq!(result["state"]["status"], expected);
            assert_eq!(binding(&result).session_id, initial.session_id);
            if expected == "failed" {
                assert_eq!(result["error"], "unverified");
            }
            snapshot = result;
        }
        assert_eq!(
            verify_live_channel(window, app.state(), initial, "wcinst_test".into())
                .await
                .unwrap_err(),
            "changed"
        );
        assert_eq!(requests.lock().unwrap().len(), 3);
    })
    .await;
    server.abort();
}
