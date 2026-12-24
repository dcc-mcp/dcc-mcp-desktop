use super::*;
use crate::embedded_assistant::preview_activity::PendingTurn;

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
