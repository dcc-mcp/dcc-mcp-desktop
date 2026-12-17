//! GuideKit evaluates inert instructions. Only the desktop resolves and probes targets.
use crate::commands;
use crate::workbench_bridge::{
    parse_gateway_instances_payload, probe_dcc_loopback_endpoint, LiveDccEndpoint,
};
use dcc_mcp_sdk::control_plane::DccControlPlane;
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Runtime};

const GUIDE: &str = include_str!("../../config/dcc-buddy-guide.json");

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Target {
    id: String,
    dcc_app: String,
    port: u16,
    pid: Option<u32>,
    host_pid: Option<u32>,
    launch_id: Option<String>,
}

impl Target {
    fn matches(&self, endpoint: &LiveDccEndpoint) -> bool {
        self.id == endpoint.id
            && self.dcc_app.eq_ignore_ascii_case(&endpoint.dcc_app)
            && self.port == endpoint.port
            && self.pid == endpoint.pid
            && self.host_pid == endpoint.host_pid
            && self.launch_id == endpoint.launch_id
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Observation {
    detected: bool,
    selected: bool,
    target: Option<Target>,
    verify: bool,
}

fn decide(observation: &Observation, connected: bool, verified: bool) -> Result<Value, String> {
    let request = json!({
        "guide": serde_json::from_str::<Value>(GUIDE).map_err(|e| e.to_string())?,
        "facts": {
            "dcc.detected": observation.detected,
            "dcc.selected": observation.selected,
            "dcc.connected": connected,
            "dcc.verified": verified,
        },
    });
    let result = guidekit::evaluate_json(&request.to_string())?;
    serde_json::from_str(&result).map_err(|e| e.to_string())
}

async fn evaluate(
    observation: Observation,
    plane: Option<&DccControlPlane>,
) -> Result<Value, String> {
    let Some(target) = observation.target.as_ref() else {
        return decide(&observation, false, false);
    };
    if !observation.selected || !observation.detected {
        return decide(&observation, false, false);
    }
    let plane = plane.ok_or("Missing control plane")?;
    // A remote gateway's loopback address belongs to another machine.
    if !plane.target().is_local() {
        return Err("local_profile_required".into());
    }
    let payload = plane.list_instances().await.map_err(|e| e.to_string())?;
    let endpoints = parse_gateway_instances_payload(&payload);
    let Some(endpoint) = endpoints.iter().find(|ep| target.matches(ep)) else {
        return decide(&observation, false, false);
    };
    // Never accept a URL from the webview. Use the same no-proxy, no-redirect
    // loopback MCP initialize / health probe as desktop discovery.
    let verified = observation.verify
        && probe_dcc_loopback_endpoint(&endpoint.endpoint_url)
            .await
            .is_some();
    decide(&observation, true, verified)
}

#[tauri::command]
pub async fn evaluate_dcc_onboarding<R: Runtime>(
    app: AppHandle<R>,
    observation: Observation,
) -> Result<Value, String> {
    let plane = observation
        .target
        .as_ref()
        .map(|_| commands::control_plane_for(&app))
        .transpose()?;
    evaluate(observation, plane.as_ref()).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use dcc_mcp_sdk::control_plane::{Endpoint, GatewayTarget};

    fn observation(target: Option<Target>) -> Observation {
        Observation {
            detected: true,
            selected: true,
            target,
            verify: true,
        }
    }

    fn target_for(ep: &LiveDccEndpoint) -> Target {
        Target {
            id: ep.id.clone(),
            dcc_app: ep.dcc_app.clone(),
            port: ep.port,
            pid: ep.pid,
            host_pid: ep.host_pid,
            launch_id: ep.launch_id.clone(),
        }
    }

    #[test]
    fn guide_selects_first_missing_fact_and_recovers() {
        let mut obs = observation(None);
        obs.detected = false;
        obs.selected = false;
        assert_eq!(decide(&obs, false, false).unwrap()["step_id"], "detect");
        obs.detected = true;
        assert_eq!(decide(&obs, false, false).unwrap()["step_id"], "select");
        obs.selected = true;
        assert_eq!(decide(&obs, true, false).unwrap()["step_id"], "verify");
        assert_eq!(decide(&obs, true, true).unwrap()["status"], "completed");
        assert_eq!(decide(&obs, false, false).unwrap()["step_id"], "connect");
    }

    #[tokio::test]
    async fn cannot_verify_unregistered_or_remote_targets() {
        let ep = parse_gateway_instances_payload(&json!([{
            "dcc_type":"blender", "instance_id":"missing", "port":12345
        }]))
        .remove(0);
        let dir = tempfile::tempdir().unwrap();
        let plane = DccControlPlane::new(
            GatewayTarget::Local,
            Endpoint::new("http://127.0.0.1:9765"),
            dir.path().to_owned(),
        );
        let result = evaluate(observation(Some(target_for(&ep))), Some(&plane))
            .await
            .unwrap();
        assert_eq!(result["step_id"], "connect");
        let remote = DccControlPlane::remote("external", "http://127.0.0.1:9765").unwrap();
        assert_eq!(
            evaluate(observation(Some(target_for(&ep))), Some(&remote))
                .await
                .unwrap_err(),
            "local_profile_required"
        );
    }

    #[test]
    #[ignore = "requires scripts/onboarding/launch.py and an isolated Blender instance"]
    fn live_registered_instance_completes_only_after_handshake() {
        use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets, INVOKE_KEY};
        let id = std::env::var("DCC_BUDDY_TEST_INSTANCE").expect("Missing test instance");
        let app = mock_builder()
            .invoke_handler(tauri::generate_handler![
                crate::workbench_bridge::discover_live_dccs,
                evaluate_dcc_onboarding,
            ])
            .build(mock_context(noop_assets()))
            .unwrap();
        let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let invoke = |cmd: &str, body: Value| {
            get_ipc_response(
                &window,
                tauri::webview::InvokeRequest {
                    cmd: cmd.into(),
                    callback: tauri::ipc::CallbackFn(0),
                    error: tauri::ipc::CallbackFn(1),
                    url: "http://tauri.localhost".parse().unwrap(),
                    body: tauri::ipc::InvokeBody::Json(body),
                    headers: Default::default(),
                    invoke_key: INVOKE_KEY.to_string(),
                },
            )
            .unwrap()
            .deserialize::<Value>()
            .unwrap()
        };
        let live = invoke("discover_live_dccs", json!({"customEndpoints": null}));
        let ep = live
            .as_array()
            .unwrap()
            .iter()
            .find(|ep| ep["id"] == id)
            .unwrap();
        let target = json!({
            "id": ep["id"], "dccApp": ep["dcc_app"], "port": ep["port"],
            "pid": ep["pid"], "hostPid": ep["host_pid"], "launchId": ep["launch_id"]
        });
        let check = |target: &Value, verify: bool| {
            invoke(
                "evaluate_dcc_onboarding",
                json!({"observation": {
                    "detected": true, "selected": true, "target": target, "verify": verify
                }}),
            )
        };
        assert_eq!(check(&target, false)["step_id"], "verify");
        assert_eq!(check(&target, true)["status"], "completed");
        assert_eq!(check(&target, false)["step_id"], "verify");
        let mut changed = target.clone();
        changed["pid"] = json!(0);
        assert_eq!(check(&changed, true)["step_id"], "connect");

        // The fixture owns this working directory and waits for this stop signal.
        std::fs::write("stop", []).unwrap();
        for _ in 0..100 {
            std::thread::sleep(std::time::Duration::from_millis(100));
            if check(&target, false)["step_id"] == "connect" {
                return;
            }
        }
        panic!("Closed instance still listed after 10 seconds");
    }
}
