use super::*;
use crate::embedded_assistant::gateway::Gateway;
use crate::embedded_assistant::preview_activity::PendingTurn;
use std::sync::atomic::Ordering;

fn model_owner() -> Scope {
    Scope {
        instance: Instance {
            instance_id: uuid::Uuid::new_v4(),
            dcc_type: "maya".to_owned(),
            pid: std::process::id(),
        },
        registration: Value::Null,
        expiry: Instant::now() + Duration::from_secs(60),
        revoked: Arc::new(AtomicBool::new(false)),
        gateway: Gateway {
            base: String::new(),
            client: reqwest::Client::builder().no_proxy().build().unwrap(),
        },
        archive: cuemesh_persist::context_index::ContextIndex::open_memory().unwrap(),
    }
}

fn idle_menu() -> Value {
    json!({"agent":{"id": AGENT_ID}, "sessions":[{"id":"s","agent_id":AGENT_ID}],
    "sessionId":"s","runs":[], "modelSelection":{
        "current":"@default", "models":["hy-eval/hy4-flash","other[1]"],
        "provider_config":{"private":"hidden"}
    }})
}

fn selection() -> model_options::Selection {
    model_options::Selection {
        session_id: "s".into(),
        expected_model_id: "@default".into(),
        model_id: "hy-eval/hy4-flash".into(),
    }
}

#[test]
fn model_snapshot_keeps_only_public_options_and_allows_explicit_reset() {
    let owner = model_owner();
    let mut view = json!({"canSend":true});
    let mut raw = idle_menu();
    let scope = ModelScope::project(&owner, Some("s"), &raw, &mut view).unwrap();
    assert_eq!(
        view["modelSelection"],
        json!({
            "current":"@default","models":["hy-eval/hy4-flash","other[1]"]
        })
    );
    assert_eq!(
        scope.payload(&owner, Some("s"), selection()).unwrap(),
        json!({
            "sessionId":"s","modelId":"hy-eval/hy4-flash","expectedModelId":"@default"
        })
    );
    raw["modelSelection"]["current"] = json!("other[1]");
    let scope = ModelScope::project(&owner, Some("s"), &raw, &mut view).unwrap();
    let mut reset = selection();
    reset.model_id = "@default".into();
    reset.expected_model_id = "other[1]".into();
    assert_eq!(
        scope.payload(&owner, Some("s"), reset).unwrap()["modelId"],
        "@default"
    );
}

#[test]
fn unverified_or_malformed_menus_are_not_displayed() {
    let owner = model_owner();
    let hidden = |id: Option<&str>, raw: &Value| {
        let mut view = json!({"canSend":true});
        assert!(ModelScope::project(&owner, id, raw, &mut view).is_none());
        assert!(view.get("modelSelection").is_none());
    };
    hidden(None, &idle_menu());
    hidden(Some("other"), &idle_menu());
    for sessions in [
        json!([]),
        json!([{"id":"s","agent_id":"another-agent"}]),
        json!([{"id":"s","agent_id":AGENT_ID},{"id":"s","agent_id":AGENT_ID}]),
    ] {
        let mut raw = idle_menu();
        raw["sessions"] = sessions;
        hidden(Some("s"), &raw);
    }
    for list in [
        json!([]),
        json!(["ok", "ok"]),
        json!(["ok", null]),
        json!(["ok", "@default"]),
        json!(["bad\n"]),
        json!(["https://example.invalid"]),
        json!(["a".repeat(161)]),
        json!((0..129).map(|n| n.to_string()).collect::<Vec<_>>()),
    ] {
        let mut raw = idle_menu();
        raw["modelSelection"]["models"] = list;
        hidden(Some("s"), &raw);
    }
    let mut raw = idle_menu();
    raw["modelSelection"]["current"] = json!("gone");
    hidden(Some("s"), &raw);
    raw["modelSelection"] = Value::Null;
    hidden(Some("s"), &raw);
    let mut raw = idle_menu();
    raw["agent"]["id"] = json!("another-agent");
    hidden(Some("s"), &raw);
}

#[test]
fn model_changes_require_the_same_live_grant_process_session_and_expected_value() {
    let owner = model_owner();
    let scope = || {
        ModelScope::project(
            &owner,
            Some("s"),
            &idle_menu(),
            &mut json!({"canSend":true}),
        )
        .unwrap()
    };
    for change in ["pid", "instance", "host", "grant", "expired"] {
        let mut other = owner.clone();
        match change {
            "pid" => other.instance.pid += 1,
            "instance" => other.instance.instance_id = uuid::Uuid::new_v4(),
            "host" => other.instance.dcc_type = "unreal".into(),
            "grant" => other.revoked = Arc::new(AtomicBool::new(false)),
            "expired" => other.expiry = Instant::now(),
            _ => unreachable!(),
        }
        assert!(
            scope().payload(&other, Some("s"), selection()).is_err(),
            "{change}"
        );
    }
    assert!(scope().payload(&owner, Some("other"), selection()).is_err());
    for change in ["session", "current", "unlisted"] {
        let mut value = selection();
        match change {
            "session" => value.session_id = "another".into(),
            "current" => value.expected_model_id = "other[1]".into(),
            "unlisted" => value.model_id = "not-listed".into(),
            _ => unreachable!(),
        }
        assert!(scope().payload(&owner, Some("s"), value).is_err());
    }
    let mut stale = scope();
    stale.observed -= Duration::from_secs(61);
    assert!(stale.payload(&owner, Some("s"), selection()).is_err());
    let revoked = scope();
    owner.revoked.store(true, Ordering::Release);
    assert!(revoked.payload(&owner, Some("s"), selection()).is_err());
}

#[test]
fn model_writes_require_an_unambiguous_idle_snapshot() {
    let owner = model_owner();
    for state in [
        "running",
        "queued",
        "retry_wait",
        "cancel_requested",
        "unknown",
    ] {
        let mut raw = idle_menu();
        raw["runs"] = json!([{"sessionId":"s","status":state}]);
        assert!(
            ModelScope::project(&owner, Some("s"), &raw, &mut json!({"canSend":true})).is_none()
        );
    }
    assert!(ModelScope::project(
        &owner,
        Some("s"),
        &idle_menu(),
        &mut json!({"canSend":false})
    )
    .is_none());
    for runs in [
        Value::Null,
        json!([{"sessionId":"other","status":"completed"}]),
        json!([{"sessionId":"s","status":"completed"},{"sessionId":"s","status":"running"}]),
    ] {
        let mut raw = idle_menu();
        raw["runs"] = runs;
        assert!(
            ModelScope::project(&owner, Some("s"), &raw, &mut json!({"canSend":true})).is_none()
        );
    }
}

fn snapshot() -> Value {
    json!({"sessionId":"s","runs":[{"sessionId":"s","runKey":"r","attempt":2,
        "status":"running","canSubmitInput":true}]})
}

fn view() -> Value {
    json!({"pending":{"key":"r","attempt":2}})
}

fn request() -> Value {
    json!({"sessionId":"s","runKey":"r","attempt":2,"method":"POST",
        "path":"/api/v1/runs/r/inputs","body":{"content":"more","idempotency_key":"one"}})
}

#[test]
fn scope_requires_the_advertised_and_displayed_attempt() {
    let scope =
        |snapshot: &Value, view: &Value| InputScope::from_snapshot(Some("s"), snapshot, view);
    assert!(scope(&snapshot(), &view()).is_some());
    assert!(InputScope::from_snapshot(None, &snapshot(), &view()).is_none());
    for (key, value) in [
        ("sessionId", json!("foreign")),
        ("canSubmitInput", Value::Null),
        ("canSubmitInput", json!("true")),
        ("status", json!("cancel_requested")),
        ("attempt", json!(3)),
        ("attempt", json!(1u64 << 53)),
        ("runKey", json!("../r")),
    ] {
        let mut changed = snapshot();
        changed["runs"][0][key] = value;
        assert!(scope(&changed, &view()).is_none());
    }
    let mut blocked = view();
    blocked["pending"]["phase"] = json!("waiting");
    assert!(scope(&snapshot(), &blocked).is_none());
    for key in ["notice", "outcome"] {
        let mut changed = snapshot();
        changed[key] = json!("pending");
        assert!(scope(&changed, &view()).is_none());
    }
}

#[test]
fn only_the_scoped_body_reaches_the_existing_broker() {
    let convert = |session, value| {
        let scope = InputScope::from_snapshot(Some("s"), &snapshot(), &view()).unwrap();
        scope.payload(session, serde_json::from_value(value).unwrap())
    };
    let payload = convert(Some("s"), request()).unwrap();
    assert_eq!(
        payload,
        json!({"sessionId":"s","runKey":"r","attempt":2,"body":request()["body"]})
    );
    assert!(serde_json::from_value::<run_input::Request>(payload).is_ok());
    assert!(convert(Some("other"), request()).is_err());
    for (key, value) in [
        ("sessionId", json!("other")),
        ("runKey", json!("other")),
        ("attempt", json!(3)),
        ("method", json!("GET")),
        ("path", json!("/api/v1/runs/other/inputs")),
        ("path", json!("https://example.invalid")),
    ] {
        let mut invalid = request();
        invalid[key] = value;
        assert!(convert(Some("s"), invalid).is_err());
    }
    for key in ["grant", "headers"] {
        let mut invalid = request();
        invalid[key] = json!("private");
        assert!(serde_json::from_value::<WebInput>(invalid).is_err());
    }
    let mut invalid = request();
    invalid["body"]["approve"] = json!(true);
    assert!(serde_json::from_value::<WebInput>(invalid).is_err());
}

#[test]
fn delayed_pages_retries_approvals_and_stops_cannot_open_the_input_gate() {
    let run = &snapshot()["runs"][0];
    for (event, number) in [
        ("prompt.delta", 3),
        ("prompt.approval.requested", 2),
        ("prompt.completed", 2),
        ("prompt.cancelled", 2),
    ] {
        let mut turn = PendingTurn::new("r", String::new());
        let mut page = json!({"sessionId":"s","events":[],"after":1});
        turn.read(run, &page, 2, None).unwrap();
        assert!(!turn.input_ready);
        turn.read(run, &page, 1, None).unwrap();
        assert!(turn.input_ready);
        page["after"] = json!(2);
        page["events"] = json!([{"seq":2,"type":event,
            "data":{"runKey":"r","attempt":number,"approvalId":"a"}}]);
        turn.read(run, &page, 2, None).unwrap();
        assert!(!turn.input_ready);
    }
}
