use super::*;
use crate::embedded_assistant::{payload, tests::history_scope, Grants};
use std::sync::atomic::Ordering;

#[test]
fn dispatch_rejects_conflicting_request_id_echoes() {
    let id = Uuid::new_v4();
    let mut headers = HeaderMap::new();
    assert_eq!(check_request_id(&headers, id), Ok(()));
    headers.insert("x-request-id", id.to_string().parse().unwrap());
    assert_eq!(check_request_id(&headers, id), Ok(()));
    headers.append("x-request-id", Uuid::new_v4().to_string().parse().unwrap());
    assert_eq!(
        check_request_id(&headers, id),
        Err(Failure::GatewayUnavailable)
    );
    headers.insert("x-request-id", "invalid".parse().unwrap());
    assert_eq!(
        check_request_id(&headers, id),
        Err(Failure::GatewayUnavailable)
    );
}

fn event(seq: i64, run: &str, tool: &str, request: Option<&str>) -> Value {
    let data = history::logical_tool(&json!({
        "tool": tool, "success": true, "run_id": run, "request_id": request,
        "arguments": {"private": true}, "output": "private"
    }));
    json!({"type": "dcc.mcp.tool", "seq": seq, "data": data})
}

async fn page(grants: &Grants, owner: &Scope, query: Value) -> Vec<Value> {
    let results = grants
        .search_history(owner, payload(query).unwrap())
        .await
        .unwrap();
    results["items"].as_array().unwrap().clone()
}

fn locator(owner: &Scope, context: &str, id: &str, kind: &str) -> history::Reference {
    payload(json!({"clientId":owner.instance.instance_id,
        "contextId":context,"recordId":id,"kind":kind}))
    .unwrap()
}

async fn read(owner: &Scope, context: &str, id: &str, kind: &str) -> Value {
    owner
        .read_local(&locator(owner, context, id, kind))
        .await
        .unwrap()
}

#[tokio::test(flavor = "current_thread")]
async fn two_logical_tools_and_three_dispatches_keep_separate_counts() {
    let mut owner = history_scope();
    // Core's service PID differs from the registered editor PID.
    owner.registration["pid"] = json!(999);
    let grants = Grants::new(owner.archive.clone());
    let progress = history::Progress::default();
    let prior = json!({"events":[event(1, "earlier", "list_skills", None)]});
    progress.archive_events(&owner, "s", &prior).await.unwrap();
    assert!(page(&grants, &owner, json!({"kind":"gatewayReceipt"}))
        .await
        .is_empty());

    let instance = owner.instance.instance_id;
    let context = format!("gateway:{instance}");
    let actions = [
        "maya_scene__get_session_info",
        "maya_scene__list_objects",
        "maya_scene__get_session_info",
    ];
    let mut ids = Vec::new();
    for (i, action) in actions.into_iter().enumerate() {
        let id = Uuid::new_v4();
        let slug = owner.full_slug(action);
        let mut reply = json!({
            "_meta":{"dcc":{"instance_id":instance,"dcc_type":"maya","host_pid":101},
                "token":"private"},
            "structuredContent":{"success":true,"request_id":format!("read-{i}"),
                "context":{"scene_file":"D:/private/scene.ma","objects":["private"]}},
            "arguments":{"private":true}, "sessionId":"s", "runKey":"untrusted"
        });
        owner
            .confirm_call(&owner.registration, id, &slug, &mut reply)
            .await
            .unwrap();
        let row = read(&owner, &context, &id.to_string(), "gatewayReceipt").await;
        assert_eq!(row["kind"], "gatewayReceipt");
        assert_eq!(row["clientId"], json!(instance));
        assert_eq!(row["payload"]["scope"], "instance");
        assert_eq!(row["payload"]["requestId"], json!(id));
        assert_eq!(row["payload"]["pid"], 101);
        assert_eq!(row["payload"]["instanceId"], json!(instance));
        assert_eq!(row["payload"]["toolSlug"], slug);
        for forbidden in [
            "private",
            "D:/",
            "arguments",
            "token",
            "runKey",
            "sessionId",
            "read-",
        ] {
            assert!(!row.to_string().contains(forbidden), "{forbidden}");
        }
        ids.push(id);
    }
    let current = json!({"events":[
        event(2, "current", "list_scene_objects", None),
        event(3, "current", "inspect_instance", Some("read-2"))
    ]});
    for _ in 0..2 {
        progress
            .archive_events(&owner, "s", &current)
            .await
            .unwrap();
    }
    let tools = page(&grants, &owner, json!({"kind":"receipt","contextId":"s"})).await;
    assert_eq!(tools.len(), 3);
    let mut this_run = Vec::new();
    for tool in tools.iter().rev() {
        let row = read(&owner, "s", tool["recordId"].as_str().unwrap(), "receipt").await;
        let data = &row["payload"];
        assert!(!row.to_string().contains("private"));
        if data["runKey"] == "current" {
            this_run.push(data["tool"].as_str().unwrap().to_owned());
        } else {
            assert_eq!(data["tool"], "list_skills");
        }
    }
    assert_eq!(this_run, ["list_scene_objects", "inspect_instance"]);
    let calls = page(
        &grants,
        &owner,
        json!({"kind":"gatewayReceipt","contextId":context}),
    )
    .await;
    assert_eq!(calls.len(), 3);
    for (call, id) in calls.iter().rev().zip(&ids) {
        assert_eq!(call["recordId"], json!(id));
    }
    assert!(page(
        &grants,
        &owner,
        json!({"kind":"gatewayReceipt","contextId":"s"})
    )
    .await
    .is_empty());
    let logical = read(&owner, "s", "tool-3", "receipt").await;
    let dispatch = read(&owner, &context, &ids[2].to_string(), "gatewayReceipt").await;
    let digest = &logical["payload"]["responseRequestIdSha256"];
    assert_eq!(digest.as_str().unwrap().len(), 64);
    assert_eq!(digest, &dispatch["payload"]["responseRequestIdSha256"]);
    assert!(read(&owner, "s", "tool-2", "receipt").await["payload"]
        .get("responseRequestIdSha256")
        .is_none());
}

#[tokio::test(flavor = "current_thread")]
async fn gateway_reads_require_the_registered_launch_and_exact_locator() {
    let owner = history_scope();
    let id = Uuid::new_v4();
    let mut reply = json!({
        "_meta":{"dcc":{"instance_id":owner.instance.instance_id}},
        "output":{"success":true}, "request_id":"C:/private/token"
    });
    let slug = owner.full_slug("maya_scene__list_objects");
    owner
        .confirm_call(&owner.registration, id, &slug, &mut reply)
        .await
        .unwrap();
    let context = format!("gateway:{}", owner.instance.instance_id);
    let key = locator(&owner, &context, &id.to_string(), "gatewayReceipt");
    let row = owner.read_local(&key).await.unwrap();
    assert_eq!(row["payload"]["pid"], owner.instance.pid);
    assert!(row["payload"].get("responseRequestIdSha256").is_none());
    assert!(!row.to_string().contains("private"));
    for wrong in [
        locator(&owner, "s", &key.record_id, &key.kind),
        locator(&owner, &context, &key.record_id, "receipt"),
        locator(&owner, &context, &Uuid::new_v4().to_string(), &key.kind),
    ] {
        assert_eq!(
            owner.read_local(&wrong).await,
            Err(Failure::ConversationUnavailable)
        );
    }
    let mut foreign = owner.clone();
    foreign.instance.instance_id = Uuid::new_v4();
    assert_eq!(foreign.read_local(&key).await, Err(Failure::Unauthorized));
    let mut restarted = owner.clone();
    restarted.registration["launch_id"] = json!("new-launch");
    assert_eq!(
        restarted.read_local(&key).await,
        Err(Failure::ConversationUnavailable)
    );
    let mut expired = owner.clone();
    expired.expiry = std::time::Instant::now();
    assert_eq!(expired.read_local(&key).await, Err(Failure::Expired));
    owner.revoked.store(true, Ordering::Release);
    assert_eq!(owner.read_local(&key).await, Err(Failure::Unauthorized));
}

#[tokio::test(flavor = "current_thread")]
async fn late_event_pages_preserve_earlier_skills_without_inventing_dispatches() {
    let owner = history_scope();
    let grants = Grants::new(owner.archive.clone());
    let progress = history::Progress::default();
    for (seq, name) in [
        (20, "inspect_instance"),
        (1, "list_skills"),
        (20, "inspect_instance"),
    ] {
        let events = json!({"events":[event(seq, "r", name, None)]});
        progress.archive_events(&owner, "s", &events).await.unwrap();
    }
    let rows = page(&grants, &owner, json!({})).await;
    assert_eq!(rows.len(), 2);
    assert!(rows.iter().all(|r| r["kind"] == "receipt"));
    assert_eq!(
        read(&owner, "s", "tool-1", "receipt").await["payload"]["tool"],
        "list_skills"
    );
}

#[tokio::test(flavor = "current_thread")]
async fn malformed_logical_receipts_do_not_store_paths_or_block_valid_events() {
    let owner = history_scope();
    let grants = Grants::new(owner.archive.clone());
    let mut nested = event(3, "current", "inspect_instance", None);
    nested["data"]["success"] = json!({"result":"private"});
    let events = json!({"events":[
        event(1, "current", "D:/private/file", None),
        event(2, "Bearer private", "list_skills", None),
        nested,
        event(4, "current", "list_scene_objects", Some("D:/private/token"))
    ]});
    history::Progress::default()
        .archive_events(&owner, "s", &events)
        .await
        .unwrap();
    let rows = page(&grants, &owner, json!({})).await;
    assert_eq!(rows.len(), 1);
    let row = read(&owner, "s", "tool-4", "receipt").await;
    assert_eq!(row["payload"]["tool"], "list_scene_objects");
    assert!(row["payload"].get("responseRequestIdSha256").is_none());
    assert!(!row.to_string().contains("private"));
}

#[tokio::test(flavor = "current_thread")]
async fn failed_foreign_and_unauthorized_calls_cannot_create_gateway_receipts() {
    let scope = history_scope();
    let grants = Grants::new(scope.archive.clone());
    let slug = scope.full_slug("maya_scene__get_session_info");
    let reply = json!({"_meta":{"dcc":{"instance_id":scope.instance.instance_id,
        "dcc_type":"maya","host_pid":101}}, "output":{"success":true}});
    for (key, wrong) in [
        ("instance_id", json!(Uuid::new_v4())),
        ("host_pid", json!(202)),
        ("dcc_type", json!("unreal")),
    ] {
        let mut conflicting = reply.clone();
        conflicting["_meta"]["dcc"][key] = wrong;
        assert_eq!(
            scope
                .confirm_call(&scope.registration, Uuid::new_v4(), &slug, &mut conflicting)
                .await,
            Err(Failure::GatewayUnavailable)
        );
    }
    let mut mcp_error = reply.clone();
    mcp_error["isError"] = json!(true);
    let mut rejected = reply.clone();
    rejected["output"]["success"] = json!(false);
    for mut failed in [mcp_error, rejected] {
        scope
            .confirm_call(&scope.registration, Uuid::new_v4(), &slug, &mut failed)
            .await
            .unwrap();
    }
    let mut wrong_pid = scope.registration.clone();
    wrong_pid["host_pid"] = json!(202);
    assert_eq!(
        scope
            .confirm_call(&wrong_pid, Uuid::new_v4(), &slug, &mut reply.clone())
            .await,
        Err(Failure::InstanceUnavailable)
    );
    assert_eq!(
        scope
            .confirm_call(
                &scope.registration,
                Uuid::new_v4(),
                "maya.private/path",
                &mut reply.clone()
            )
            .await,
        Err(Failure::Unauthorized)
    );
    assert!(page(&grants, &scope, json!({})).await.is_empty());
    scope.revoked.store(true, Ordering::Release);
    assert_eq!(
        scope
            .confirm_call(
                &scope.registration,
                Uuid::new_v4(),
                &slug,
                &mut reply.clone()
            )
            .await,
        Err(Failure::Unauthorized)
    );
    assert_eq!(
        grants.search_history(&scope, Default::default()).await,
        Err(Failure::Unauthorized)
    );
}
