use super::*;
use dcc_mcp_sdk::control_plane::{Endpoint, GatewayTarget};
use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets, INVOKE_KEY};

fn observation(target: Option<Target>) -> Observation {
    Observation {
        detected: true,
        selected: true,
        target,
        verify: true,
    }
}

#[test]
fn real_course_projects_missing_facts_but_not_a_verdict() {
    let mut obs = observation(None);
    obs.detected = false;
    assert_eq!(
        decision(&observe(&obs, false, 1).unwrap())["step_id"],
        "detect"
    );
    obs.detected = true;
    obs.selected = false;
    assert_eq!(
        decision(&observe(&obs, false, 1).unwrap())["step_id"],
        "select"
    );
    obs.selected = true;
    assert_eq!(
        decision(&observe(&obs, false, 1).unwrap())["step_id"],
        "connect"
    );
    let ready = observe(&obs, true, 1).unwrap();
    assert_eq!(decision(&ready)["step_id"], "verify");
    assert_eq!(ready.binding().checkpoint, 3);
    assert!(serde_json::from_value::<Observation>(json!({
        "detected":true,"selected":true,"verify":true,"verified":true
    }))
    .is_err());
}

#[test]
fn require_correlated_mcp_response_from_expected_application() {
    let ok = json!({"jsonrpc":"2.0","id":"new","result":{
        "protocolVersion":"2025-03-26","capabilities":{},"serverInfo":{"name":"dcc-mcp-blender","version":"1.0"}}});
    assert!(valid_initialize(&ok, "new", "blender"));
    assert!(!valid_initialize(&ok, "old", "blender"));
    assert!(!valid_initialize(&ok, "new", "maya"));
    for value in [
        json!({"ok":true}),
        json!({"jsonrpc":"2.0","id":"new","result":{}}),
        json!({"jsonrpc":"2.0","id":"new","result":ok["result"],"error":{}}),
    ] {
        assert!(!valid_initialize(&value, "new", "blender"));
    }
}

#[tokio::test]
async fn cannot_verify_unregistered_or_remote_targets() {
    let obs = || {
        observation(Some(Target {
            id: "missing".into(),
            dcc_app: "blender".into(),
            port: 12345,
            pid: Some(42),
            host_pid: None,
            launch_id: None,
        }))
    };
    let dir = tempfile::tempdir().unwrap();
    let plane = DccControlPlane::new(
        GatewayTarget::Local,
        Endpoint::new("http://127.0.0.1:9765"),
        dir.path().to_owned(),
    );
    assert_eq!(
        evaluate(obs(), Some(&plane)).await.unwrap()["step_id"],
        "connect"
    );
    let remote = DccControlPlane::remote("external", "http://127.0.0.1:9765").unwrap();
    assert_eq!(
        evaluate(obs(), Some(&remote)).await.unwrap_err(),
        "local_profile_required"
    );
}

fn ipc() -> impl Fn(&str, Value) -> Result<Value, Value> {
    let app = mock_builder()
        .manage(Practice::default())
        .invoke_handler(tauri::generate_handler![
            guide_instances,
            evaluate_dcc_onboarding,
            practice::practice_command,
            practice::practice_subscribe
        ])
        .build(mock_context(noop_assets()))
        .unwrap();
    let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    move |cmd, body| {
        let _keep_app_alive = &app;
        get_ipc_response(
            &window,
            tauri::webview::InvokeRequest {
                cmd: cmd.into(),
                callback: tauri::ipc::CallbackFn(0),
                error: tauri::ipc::CallbackFn(1),
                url: "http://tauri.localhost".parse().unwrap(),
                body: tauri::ipc::InvokeBody::Json(body),
                headers: Default::default(),
                invoke_key: INVOKE_KEY.into(),
            },
        )
        .map(|reply| reply.deserialize().unwrap())
    }
}

#[test]
fn practice_ipc_rejects_skips_private_payloads_and_naked_success() {
    let call = ipc();
    let send = |binding: &Value, input: Value| {
        call(
            "practice_command",
            json!({"command":{"op":"event","event":{"binding":binding,"input":input}}}),
        )
    };
    let start =
        || call("practice_command", json!({"command":{"op":"start"}})).unwrap()["binding"].clone();
    let mut binding = start();
    assert!(send(&binding, json!({"kind":"verification.success"})).is_err());
    let old = binding.clone();
    for input in [
        json!({"kind":"handoff.start","target":"workbench"}),
        json!({"kind":"surface.enter"}),
        json!({"kind":"fact","name":"workspace","value":true}),
        json!({"kind":"fact","name":"assistant","value":true}),
    ] {
        binding = send(&binding, input).unwrap()["binding"].clone();
    }
    assert!(send(&old, json!({"kind":"session.cancel"})).is_err());
    assert_eq!(binding["step_id"], "manual");
    assert!(send(&binding, json!({"kind":"checkpoint","value":"forbidden"})).is_err());
    for input in [
        json!({"kind":"checkpoint"}),
        json!({"kind":"fact","name":"configured","value":true}),
        json!({"kind":"handoff.return","target":"client"}),
        json!({"kind":"surface.enter"}),
        json!({"kind":"verification.request"}),
    ] {
        binding = send(&binding, input).unwrap()["binding"].clone();
    }
    assert!(send(&binding, json!({"kind":"verification.success"})).is_err());
    let receipt = call(
        "practice_subscribe",
        json!({"binding":binding,"simulateFailure":false}),
    )
    .unwrap();
    assert_eq!(receipt["binding"], binding);
    assert_eq!(receipt["ok"], true);
    assert!(call("practice_command", json!({"command":{"op":"start"}})).is_err());
    call(
        "practice_command",
        json!({"command":{"op":"close","session_id":binding["session_id"]}}),
    )
    .unwrap();
    let fresh = start();
    call(
        "practice_command",
        json!({"command":{"op":"close","session_id":binding["session_id"]}}),
    )
    .unwrap();
    assert!(send(&fresh, json!({"kind":"session.cancel"})).is_ok());
    assert_ne!(fresh["session_id"], binding["session_id"]);
    assert!(send(&binding, json!({"kind":"verification.success"})).is_err());
}

#[test]
#[ignore = "stdin transport for the offline SDK integration test"]
fn sdk_ipc_bridge() {
    use std::io::BufRead;
    let call = ipc();
    for line in std::io::stdin().lock().lines().map_while(Result::ok) {
        let request: Value = serde_json::from_str(&line).unwrap();
        let cmd = request["cmd"].as_str().unwrap();
        assert!(matches!(cmd, "practice_command" | "practice_subscribe"));
        let reply = match call(cmd, request["args"].clone()) {
            Ok(state) => json!({"ok":true,"state":state}),
            Err(error) => json!({"ok":false,"error":error}),
        };
        println!("GUIDEKIT_IPC {reply}");
    }
}

#[test]
#[ignore = "requires an isolated Blender fixture"]
fn live_registered_instance_completes_only_after_handshake() {
    let id = std::env::var("DCC_BUDDY_TEST_INSTANCE").expect("Missing fixture id");
    let call = ipc();
    let live = call("guide_instances", json!({})).unwrap();
    let ep = live
        .as_array()
        .unwrap()
        .iter()
        .find(|ep| ep["id"] == id)
        .unwrap();
    let target = json!({"id":ep["id"],"dccApp":ep["dcc_app"],"port":ep["port"],
        "pid":ep["pid"],"hostPid":ep["host_pid"],"launchId":ep["launch_id"]});
    let check = |target: &Value, verify: bool| {
        call(
            "evaluate_dcc_onboarding",
            json!({"observation":{
        "detected":true,"selected":true,"target":target,"verify":verify}}),
        )
        .unwrap()
    };
    assert_eq!(check(&target, false)["step_id"], "verify");
    let verified = check(&target, true);
    assert_eq!(verified["status"], "completed", "{verified}");
    assert_eq!(verified["runtime"]["status"], "completed");
    assert_eq!(check(&target, false)["step_id"], "verify");
    for field in ["pid", "port"] {
        let mut wrong = target.clone();
        wrong[field] = json!(0);
        assert_eq!(check(&wrong, true)["step_id"], "connect");
    }
    std::fs::write("stop", []).unwrap();
    for _ in 0..100 {
        std::thread::sleep(Duration::from_millis(100));
        if check(&target, false)["step_id"] == "connect" {
            return;
        }
    }
    panic!("Instance remained after fixture shutdown");
}
