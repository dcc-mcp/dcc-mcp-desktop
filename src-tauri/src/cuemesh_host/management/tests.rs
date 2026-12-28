//! Only synthetic state and in-process requests. No Tauri windows or listeners.

use super::*;
use axum::http::Method;
use operation::Invocation;

mod embedded;

const INSTANCE: &str = "instance_fixture";
const ORIGIN: &str = "http://127.0.0.1:43210";

fn invocation(request: Value) -> Invocation {
    Invocation {
        origin: ORIGIN.into(),
        instance_id: Some(INSTANCE.into()),
        request,
    }
}

fn direct(personal: bool) -> Value {
    let mut request = json!({
        "op": if personal { "personalRun" } else { "sessionRun" },
        "idempotencyKey": "fixture-once",
        "body": {
            "content": "fixture",
            "context":{"kind":"other","app":"desktop","origin_source":"desktop","attrs":{"input_modality":"text"}},
            "options":{"permission_mode":"plan"}
        }
    });
    if personal {
        request["body"]["source"] = json!("desktop");
        request["body"]["lane"] = json!("serial");
    }
    request
}

fn allows(value: Value) -> bool {
    invocation(value).prepare(INSTANCE, Some(LEAD)).is_ok()
}

#[test]
fn exact_packaged_main_origin_only() {
    for path in [
        "http://tauri.localhost/",
        "https://tauri.localhost/index.html",
    ] {
        assert!(workbench_url(&tauri::Url::parse(path).unwrap()));
    }
    for path in [
        "http://127.0.0.1:1420/index.html",
        "https://tauri.localhost.invalid/",
        "https://tauri.localhost:1414/",
        "https://user@tauri.localhost/",
        "http://tauri.localhost/tray.html",
        "http://tauri.localhost/index.html?qa=1",
        "https://tauri.localhost/index.html#remote",
    ] {
        assert!(!workbench_url(&tauri::Url::parse(path).unwrap()));
    }
}

#[test]
fn revalidated_library_details_never_expose_an_unrelated_output() {
    let id = format!("o_{}", "a".repeat(64));
    let read = invocation(json!({
        "op":"getItem", "itemId":id, "project":"Studio", "project_id":"p1",
        "session_id":"s1", "agent_id":"artist"
    }));
    let item = json!({
        "account_id":"default", "id":id, "project":"Studio", "project_id":"p1",
        "session_id":"s1", "agent_id":"artist", "title":"fixture"
    });
    for field in [
        "account_id",
        "id",
        "project",
        "project_id",
        "session_id",
        "agent_id",
    ] {
        let mut wrong = item.clone();
        wrong[field] = json!("other");
        let hidden = read
            .verify_response(Reply {
                status: 200,
                body: json!({"item":wrong}),
            })
            .unwrap();
        assert_eq!(hidden.status, 404);
        assert!(hidden.body.get("item").is_none());
    }
    let me = invocation(json!({"op":"accountMe"}));
    for auth in ["loopback", "cookie", "unknown"] {
        assert!(me
            .verify_response(Reply {
                status: 200,
                body: json!({
                    "account_id":"default","subject_id":"local-owner","auth_method":auth
                })
            })
            .is_err());
    }
}

#[test]
fn registration_is_bounded_structured_metadata_only() {
    let mut call = json!({"op":"registerItem","body":{
        "session_id":"chat","agent_id":"artist","run_id":"run_result",
        "outputs":[{"path":"/artifacts/frame.png","kind":"image"}]
    }});
    assert!(allows(call.clone()));
    for path in [
        "../outside.png",
        "file:///outside.png",
        "https://example.invalid/a.png",
        "/outside.png",
        "C:/outside.png",
    ] {
        let mut invalid = call.clone();
        invalid["body"]["outputs"][0]["path"] = json!(path);
        assert!(!allows(invalid));
    }
    let claim = call["body"]["outputs"][0].clone();
    call["body"]["outputs"] = json!(vec![claim.clone(); 64]);
    assert!(allows(call.clone()));
    call["body"]["outputs"] = json!(vec![claim; 65]);
    assert!(!allows(call));
}

#[test]
fn only_known_operations_with_the_current_instance_are_accepted() {
    let inspect = json!({"origin": ORIGIN, "instanceId": null, "request":{"op":"inspect"}});
    let decoded: Invocation = serde_json::from_value(inspect.clone()).unwrap();
    assert!(matches!(
        decoded.prepare(INSTANCE, None),
        Ok(Operation::Inspect)
    ));
    let mut unknown = inspect;
    unknown["headers"] = json!({});
    assert!(serde_json::from_value::<Invocation>(unknown).is_err());
    for value in [
        json!({"op":"accountMe","account_id":"other"}),
        json!({"op":"get","url":"/api/v1/accounts/me"}),
        json!({"op":"listItems","headers":{}}),
        json!({"op":"listItems","limit":101}),
        json!({"op":"listItems","offset":-1}),
        json!({"op":"listItems","q":"x".repeat(513)}),
        json!({"op":"listItems","agent_id":"../other"}),
        json!({"op":"getItem","itemId":"o_../accounts/me"}),
        json!({"op":"getItem","itemId":"a_test?extra=1"}),
        json!({"op":"getItem","itemId":"o_test","limit":1}),
        json!({"op":"addProject","body":{"name":"../path"}}),
        json!({"op":"addProject","body":{"name":"X","select":true}}),
        json!({"op":"addProject","body":{"name":"x".repeat(129)}}),
        json!({"op":"listProjects","limit":0}),
        json!({"op":"listProjects","agentId":"worker"}),
        json!({"op":"registerItem","body":{"outputs":[]}}),
        json!({"op":"policy"}),
        json!({"op":"createBot"}),
    ] {
        assert!(!allows(value));
    }
    for value in [
        json!({"op":"listProjects"}),
        json!({"op":"addProject","body":{"name":"Fixture"}}),
        direct(true),
        direct(false),
    ] {
        let call = invocation(value);
        assert!(call.prepare(INSTANCE, None).is_err());
        assert!(call.prepare(INSTANCE, Some("worker")).is_err());
        assert!(call.prepare("another-instance", Some(LEAD)).is_err());
    }
}

#[tokio::test]
async fn routes_are_reconstructed_without_caller_authority() {
    for (value, method, path) in [
        (
            json!({"op":"accountMe"}),
            Method::GET,
            "/api/v1/accounts/me",
        ),
        (
            json!({"op":"listProjects"}),
            Method::GET,
            "/api/v1/personal/voxy-lead/projects?limit=50&offset=0",
        ),
        (
            json!({"op":"addProject","body":{"name":"Fixture"}}),
            Method::POST,
            "/api/v1/personal/voxy-lead/projects",
        ),
        (
            json!({"op":"listItems","q":"a b&limit=200","kind":"image","limit":100,"offset":3}),
            Method::GET,
            "/api/v1/library/items?q=a%20b%26limit%3D200&kind=image&limit=100&offset=3",
        ),
        (
            json!({"op":"registerItem","body":{"session_id":"ses_fixture","agent_id":LEAD,"run_id":"run_fixture",
            "outputs":[{"kind":"image","path":"frame.png"}]}}),
            Method::POST,
            "/api/v1/library/items",
        ),
        (
            direct(true),
            Method::POST,
            "/api/v1/personal/voxy-lead/runs",
        ),
        (
            direct(false),
            Method::POST,
            "/api/v1/sessions/personal_voxy-lead/runs",
        ),
    ] {
        let expected = value["body"].clone();
        let Operation::Send(request) = invocation(value).prepare(INSTANCE, Some(LEAD)).unwrap()
        else {
            panic!("Expected a reconstructed operation");
        };
        assert_eq!(request.method(), method);
        assert_eq!(request.uri().to_string(), path);
        assert!(request.uri().authority().is_none() && request.extensions().is_empty());
        let headers = request.headers();
        if method == Method::GET {
            assert!(headers.is_empty());
        } else {
            assert_eq!(headers["content-type"], "application/json");
            if path.ends_with("/runs") {
                assert_eq!(headers.len(), 2);
                assert_eq!(headers["idempotency-key"], "fixture-once");
            } else {
                assert_eq!(headers.len(), 1);
            }
        }
        let bytes = to_bytes((*request).into_body(), 512 * 1024).await.unwrap();
        if method == Method::GET {
            assert!(bytes.is_empty());
        } else {
            assert_eq!(serde_json::from_slice::<Value>(&bytes).unwrap(), expected);
        }
    }
}

#[test]
fn direct_turn_never_downgrades_or_strips_an_incompatible_request() {
    for personal in [true, false] {
        for key in [
            "agent_id",
            "session_id",
            "parent_run_id",
            "run_after",
            "goal",
            "full_access",
            "notification",
            "user_task",
            "runtime_fallback",
            "dcc_lock",
            "automation",
            "voice",
        ] {
            let mut value = direct(personal);
            value["body"][key] = Value::Null;
            assert!(!allows(value), "{key}");
        }
        for key in [
            "execution",
            "persistent",
            "approval_policy",
            "sandbox",
            "skills",
            "tools",
        ] {
            let mut value = direct(personal);
            value["body"]["options"][key] = Value::Null;
            assert!(!allows(value), "{key}");
        }
        for mode in ["auto", "bypassPermissions", "danger-full-access"] {
            let mut value = direct(personal);
            value["body"]["options"]["permission_mode"] = json!(mode);
            assert!(!allows(value));
        }
        for (path, replacement) in [
            ("/body/context/kind", json!("voice")),
            ("/body/context/origin_source", json!("automation")),
            ("/body/context/attrs/input_modality", json!("audio")),
            ("/body/context/attrs", json!({})),
            ("/body/context", Value::Null),
            ("/body/content", json!(" ")),
            ("/body/content", json!("x".repeat(512 * 1024))),
            ("/idempotencyKey", json!("bad\nkey")),
        ] {
            let mut value = direct(personal);
            *value.pointer_mut(path).unwrap() = replacement;
            assert!(!allows(value), "{path}");
        }
    }
    for lane in ["auto", "parallel", "worker", "frontdesk"] {
        let mut value = direct(true);
        value["body"]["lane"] = json!(lane);
        assert!(!allows(value));
    }
    let mut other = direct(false);
    other["body"]["source"] = json!("desktop");
    assert!(!allows(other));
}
