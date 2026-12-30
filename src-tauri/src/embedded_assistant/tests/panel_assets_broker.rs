//! Exercise the actual listener and lifetime middleware without launching a UI.
use super::*;
use crate::embedded_assistant::{lifetime::ListenerOwner, listen, Assistant};
use serde_json::json;
use sidecarkit::{IdleReaper, ShutdownReason, ShutdownSignal};

async fn assert_native_boundary(broker: &Assistant) {
    let origin = format!("http://{}", broker.host);
    let client = &broker.gateway.client;
    let native = format!("{origin}{ROUTE}");
    let probe = |pid: u32| {
        client.post(&native).json(&json!({
            "version": 1, "operation": "bootstrap", "payload": {},
            "instance": {
                "instanceId": "23456789-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
                "pid": pid, "dccType": "maya"
            }
        }))
    };
    let pid = std::process::id();
    for blocked in [
        probe(pid).header(header::ORIGIN, &origin),
        probe(pid).header("sec-fetch-site", "same-origin"),
        probe(pid).header(header::COOKIE, "ambient=denied"),
        probe(pid.wrapping_add(1)),
    ] {
        let reply = blocked.send().await.unwrap();
        assert_eq!(reply.status(), StatusCode::UNAUTHORIZED);
        assert!(!reply
            .headers()
            .contains_key(header::ACCESS_CONTROL_ALLOW_ORIGIN));
    }
    let malformed = client.post(&native).json(&json!({})).send().await.unwrap();
    assert_eq!(malformed.status(), StatusCode::BAD_REQUEST);
    assert_eq!(malformed.json::<Value>().await.unwrap()["version"], 1);
    assert_eq!(
        client.get(&native).send().await.unwrap().status(),
        StatusCode::METHOD_NOT_ALLOWED
    );
}

#[tokio::test]
async fn both_listeners_keep_panel_reads_separate_from_native_grants_and_activity() {
    let installed = installed_archive().is_some();
    for standalone in [true, false] {
        let home = tempfile::tempdir().unwrap();
        let owner = Arc::new(ListenerOwner::default());
        let shutdown = ShutdownSignal::new();
        let lifetime = standalone.then(|| {
            let idle = IdleReaper::start_with_interval(
                Duration::from_secs(60),
                Duration::from_millis(30),
                shutdown.clone(),
            );
            (idle, shutdown.clone())
        });
        let activity = lifetime.as_ref().map(|(timer, _)| timer.touch_handle());
        let (tx, rx) = tokio::sync::oneshot::channel();
        let task = tokio::spawn(listen(
            move |assistant| {
                let _ = tx.send(assistant);
            },
            lifetime,
            owner.clone(),
            home.path().to_owned(),
        ));
        let broker = timeout(Duration::from_secs(5), rx).await.unwrap().unwrap();
        let origin = format!("http://{}", broker.host);
        let client = &broker.gateway.client;
        let panel = format!("{origin}{}/index.html", base());

        assert_native_boundary(&broker).await;
        assert_eq!(
            client.post(&panel).send().await.unwrap().status(),
            StatusCode::METHOD_NOT_ALLOWED
        );

        let reply = client.get(&panel).send().await.unwrap();
        let status = if installed {
            StatusCode::OK
        } else {
            StatusCode::NOT_FOUND
        };
        assert_eq!(reply.status(), status);
        assert_eq!(reply.headers()[header::CACHE_CONTROL], "no-store");
        if installed {
            assert!(reply.text().await.unwrap().contains(r#"id="root""#));
            let zip = client
                .get(format!("{origin}{}/bundle.zip", base()))
                .send()
                .await
                .unwrap();
            assert_eq!(zip.status(), StatusCode::OK);
            assert_eq!(zip.headers()[header::CONTENT_TYPE], "application/zip");
            assert_eq!(
                format!("{:x}", Sha256::digest(zip.bytes().await.unwrap())),
                inventory()["sha256"]
            );
        }
        if let Some(activity) = activity {
            // Observe the actual reaper's monotonic clock across a small GET.
            tokio::time::sleep(Duration::from_millis(30)).await;
            let before = activity.idle_duration();
            let response = client.get(&panel).send().await.unwrap();
            assert_eq!(response.status(), status);
            assert!(activity.idle_duration() >= before);
            shutdown.trigger(ShutdownReason::IdleTimeout);
        } else {
            owner.shutdown();
        }
        assert!(broker.grants.entries.lock().unwrap().is_empty());
        timeout(Duration::from_secs(7), task)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert!(!home.path().join("run/assistant-v1.json").exists());
    }
}
