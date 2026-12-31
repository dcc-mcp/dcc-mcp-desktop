use super::protocol::{consume, private_config, verify_start};
use super::*;

fn proof() -> Value {
    json!({
        "model":"test-flash", "approvalPolicy":"on-request", "isolatedDynamicTools":true,
        "sandbox":{"type":"readOnly","networkAccess":false}, "runtimeWorkspaceRoots":[], "instructionSources":[],
        "thread":{"id":"ephemeral","ephemeral":true,"path":null,"turns":[],"environments":[]}
    })
}

#[test]
fn only_fresh_isolated_native_threads_can_receive_text() {
    assert_eq!(verify_start(&proof(), "test-flash"), Ok("ephemeral"));
    assert_eq!(verify_start(&proof(), "other"), Err("isolation"));
    for (key, replacement) in [
        ("/model", json!("different")),
        ("/approvalPolicy", json!("never")),
        ("/isolatedDynamicTools", json!(false)),
        ("/runtimeWorkspaceRoots", json!(["project"])),
        ("/sandbox/networkAccess", json!(true)),
        ("/sandbox/type", json!("workspaceWrite")),
        ("/instructionSources", json!(["ancestor"])),
        ("/thread/ephemeral", json!(false)),
        ("/thread/path", json!("history")),
        ("/thread/environments", json!(["project"])),
        ("/thread/turns", json!([{}])),
        ("/thread/id", json!("")),
    ] {
        let mut response = proof();
        *response.pointer_mut(key).unwrap() = replacement;
        assert_eq!(
            verify_start(&response, "test-flash"),
            Err("isolation"),
            "{key}"
        );
    }
    for field in ["parentThreadId", "projectId", "forkedFromId"] {
        let mut response = proof();
        response["thread"][field] = json!("existing");
        assert_eq!(verify_start(&response, "test-flash"), Err("isolation"));
    }
}

#[test]
fn refuses_missing_negative_memory_or_logging_readback() {
    let config = json!({"config":{
        "features":{"memories":false,"external_agent_memory_import":false,"plugins":false,
            "apps":false,"hooks":false,"shell_tool":false,"unified_exec":false},
        "history":{"persistence":"none"}, "web_search":"disabled", "analytics":{"enabled":false},
        "otel":{"log_user_prompt":false,"log_agent_responses":false,"log_sse_deltas":false,"exporter":"none"}
    }});
    assert!(private_config(&config));
    for (key, replacement) in [
        ("/config/features/memories", json!(true)),
        ("/config/features/external_agent_memory_import", Value::Null),
        ("/config/features/hooks", json!(true)),
        ("/config/analytics/enabled", json!(true)),
        ("/config/history/persistence", json!("save-all")),
        ("/config/web_search", json!("cached")),
        ("/config/otel/log_agent_responses", json!(true)),
        ("/config/otel/log_user_prompt", json!(true)),
        ("/config/otel/exporter", json!({"url":"collector"})),
    ] {
        let mut changed = config.clone();
        *changed.pointer_mut(key).unwrap() = replacement;
        assert!(!private_config(&changed), "{key}");
    }
}

#[test]
fn enrollment_must_match_the_agent_and_model_exactly_once() {
    let mut data =
        json!({"agent_id":"worker","provider":"codex-app-server","models":[{"value":"one"}]});
    assert!(confirmed(&data, "worker", "one"));
    assert!(!confirmed(&data, "other", "one"));
    assert!(!confirmed(&data, "worker", "two"));
    data["models"][0]["disabled"] = Value::Bool(true);
    assert!(!confirmed(&data, "worker", "one"));
    data["models"] = json!([{"value":"one"},{"value":"one"}]);
    assert!(!confirmed(&data, "worker", "one"));
    data["models"] = json!([{"value":"one"}]);
    data["provider"] = json!("generic-acp");
    assert!(!confirmed(&data, "worker", "one"));
}

#[test]
fn probing_enrollment_never_opens_a_room_or_accepts_a_foreign_identity() {
    let mut host = Host {
        programs: Vec::new(),
        instance: "native".to_owned(),
        active: Mutex::new(None),
    };
    assert!(host.registered_program("codex").is_err());
    host.programs
        .push(("codex".into(), PathBuf::from("native")));
    assert!(host.registered_program("codex").is_ok());
    assert!(host.registered_program("other").is_err());
    assert!(host.active.lock().unwrap().is_none());
    host.programs.push(("codex".into(), PathBuf::from("other")));
    assert!(host.registered_program("codex").is_err());
    assert!(serde_json::from_value::<Request>(json!({
        "action":"available", "agent":"codex"
    }))
    .is_ok());
    assert!(serde_json::from_value::<Request>(json!({
        "action":"available", "agent":"codex", "text":"must not be accepted"
    }))
    .is_err());
}

#[test]
fn rejects_foreign_owners_unknown_fields_and_duplicate_reservations() {
    let host = Host {
        programs: Vec::new(),
        instance: "one".to_owned(),
        active: Mutex::new(None),
    };
    let owner = Uuid::new_v4();
    let other = Uuid::new_v4();
    assert_eq!(key(&owner.to_string()), Ok(owner));
    assert!(key("client").is_err());
    assert!(key(&Uuid::nil().to_string()).is_err());
    assert!(serde_json::from_value::<Request>(json!({
        "action":"open","agent":"worker","model":"one","key":owner.to_string(),"workspace":"extra"
    }))
    .is_err());
    host.reserve(owner).unwrap();
    assert_eq!(host.reserve(other), Err("busy"));
    host.close(Some(other));
    assert_eq!(host.with_slot(other, |_| Ok(())), Err("expired"));
    assert_eq!(host.with_slot(owner, |s| Ok(s.next)), Ok(1));
    host.with_slot(owner, |s| {
        s.last = Instant::now() - IDLE;
        Ok(())
    })
    .unwrap();
    assert_eq!(host.with_slot(owner, |_| Ok(())), Err("expired"));
    host.close(Some(owner));
    host.reserve(other).unwrap();
    host.retire();
    assert_eq!(host.with_slot(other, |_| Ok(())), Err("expired"));
}

#[test]
fn publishes_only_a_final_message_with_a_matching_completed_receipt() {
    let phase = |kind: &str, stage: &str, reply: &str| {
        json!({"method":"item/completed","params":{
            "threadId":"thread","turnId":"attempt","item":{"type":kind,"phase":stage,"text":reply}
        }})
    };
    let final_msg = phase("agentMessage", "final_answer", "reply");
    let done = json!({"method":"turn/completed","params":{"threadId":"thread","turn":{"status":"completed","id":"attempt"}}});
    let mut text = None;
    for msg in [
        phase("reasoning", "other", "hidden"),
        phase("agentMessage", "commentary", "draft"),
    ] {
        assert_eq!(consume(&msg, "thread", "attempt", &mut text), Ok(None));
        assert_eq!(text, None);
    }
    for msg in [
        phase("commandExecution", "other", ""),
        json!({"id":4,"method":"requestApproval"}),
        done.clone(),
    ] {
        assert!(consume(&msg, "thread", "attempt", &mut text).is_err());
    }
    let mut cited = final_msg.clone();
    cited["params"]["item"]["memoryCitation"] = json!({"entries":[]});
    assert_eq!(
        consume(&cited, "thread", "attempt", &mut text),
        Err("isolation")
    );
    assert!(text.is_none());
    assert!(consume(&final_msg, "other", "attempt", &mut text).is_err());
    assert!(consume(&final_msg, "thread", "other", &mut text).is_err());
    assert_eq!(
        consume(&final_msg, "thread", "attempt", &mut text),
        Ok(None)
    );
    let mut failed = done.clone();
    failed["params"]["turn"]["status"] = json!("failed");
    assert!(consume(&failed, "thread", "attempt", &mut text).is_err());
    assert!(consume(&done, "thread", "other", &mut text).is_err());
    assert_eq!(
        consume(&done, "thread", "attempt", &mut text),
        Ok(Some("reply".to_string()))
    );
    assert!(consume(&done, "thread", "attempt", &mut text).is_err());
}

#[test]
#[ignore = "Explicit native, empty-profile preflight. Never starts a turn."]
fn verify_empty_temporary_thread() {
    let home = PathBuf::from(std::env::var_os("CODEX_HOME").expect("empty profile"));
    assert!(home.is_absolute() && home.read_dir().unwrap().next().is_none());
    let program =
        PathBuf::from(std::env::var_os("DCC_BUDDY_TEST_CODEX_BIN").expect("verified CLI"));
    let model = std::env::var("DCC_BUDDY_TEST_TEMPORARY_MODEL").expect("registered model");
    let room = Room::start(&program, &model).expect("isolated startup");
    let scratch = room.scratch_path();
    assert!(scratch.is_dir());
    room.stop();
    drop(room);
    assert!(!scratch.exists());
    assert!(!home.join("sessions").exists());
}
