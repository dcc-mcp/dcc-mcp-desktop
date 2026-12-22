//! Check the router linked into Desktop without opening a listener or an audio device.

use axum::body::{to_bytes, Body};
use axum::http::{Request, StatusCode};
use cuemesh_core::Directory;
use cuemesh_manifest::{ManifestSet, TeamManifest};
use cuemesh_persist::{SqliteStore, Store};
use cuemesh_server::{router, AppState};
use std::sync::Arc;
use tower::ServiceExt;

#[tokio::test(flavor = "current_thread")]
async fn embedded_server_recognizes_live_task_interrupts() {
    let directory = Directory::new(ManifestSet {
        team: TeamManifest::default(),
        files: Vec::new(),
    });
    let store = Arc::new(SqliteStore::open_memory().unwrap());
    store.migrate().await.unwrap();
    let state = AppState::new(directory, store, "local", "127.0.0.1:0", None).unwrap();
    let request = Request::post("/api/v1/live/sessions/missing-demo-call/interrupt")
        .body(Body::empty())
        .unwrap();
    let response = router(state).oneshot(request).await.unwrap();

    // Both revisions advertise 0.13.0. Only the interrupt handler can return
    // a structured error for this call instead of the web fallback.
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    let bytes = to_bytes(response.into_body(), 4096).await.unwrap();
    let error: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(error["code"], "not_found");
    assert!(error["error"]
        .as_str()
        .unwrap()
        .contains("missing-demo-call"));
}
