use std::collections::BTreeMap;
use std::path::PathBuf;
use std::process::Command;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use reqwest::redirect::Policy;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, Runtime, State, Url, Wry};

use crate::commands;
use crate::cuemesh;
use crate::cuemesh_host::CueMeshHostManager;
use crate::sidecar::{BuddySidecarManager, SidecarManager, SidecarState};
use crate::skills::{self, HydratedSkill, SkillStub};
use crate::tray;

mod html_preview;

#[derive(Debug, Clone, Serialize)]
pub struct ServiceProbe {
    pub id: String,
    pub name: String,
    pub online: bool,
    pub endpoint: String,
    pub version: String,
    pub mode: String,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct EcosystemStatus {
    pub cuemesh: ServiceProbe,
    pub gateway: ServiceProbe,
    pub buddy: ServiceProbe,
    pub cua: ServiceProbe,
}

#[derive(Debug, Clone, Serialize)]
pub struct CaptureGateAck {
    pub ack_ms: u64,
    pub layers_cleared: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct LiveDccEndpoint {
    pub id: String,
    pub name: String,
    pub dcc_app: String,
    pub version: String,
    pub scene: String,
    pub protocol: String,
    pub port: u16,
    pub endpoint_url: String,
    pub transport: String,
    pub online: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_pid: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_pid: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub launch_id: Option<String>,
    pub instance_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct GatewayRegistrationOutcome {
    pub registered_in_gateway: bool,
    pub endpoint: Option<LiveDccEndpoint>,
    pub message: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CustomDccProbeInput {
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub dcc_app: String,
    #[serde(default)]
    pub version: Option<String>,
    pub endpoint_url: String,
    #[serde(default)]
    pub transport: Option<String>,
    #[serde(default)]
    pub enabled: Option<bool>,
}

fn find_executable_on_path(binary_stem: &str) -> Option<PathBuf> {
    let file_name = if cfg!(windows) {
        format!("{binary_stem}.exe")
    } else {
        binary_stem.to_string()
    };

    if let Ok(current) = std::env::current_exe() {
        if let Some(dir) = current.parent() {
            let sibling = dir.join(&file_name);
            if sibling.is_file() {
                return Some(sibling);
            }
        }
    }

    if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
        let official_win = PathBuf::from(local_app_data)
            .join("dcc-mcp")
            .join("bin")
            .join(&file_name);
        if official_win.is_file() {
            return Some(official_win);
        }
    }

    if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
        let home_dir = PathBuf::from(home);
        for candidate in [
            home_dir.join(".dcc-mcp").join("bin").join(&file_name),
            home_dir.join(".cargo").join("bin").join(&file_name),
        ] {
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(&file_name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

#[tauri::command]
pub async fn get_ecosystem_status(
    gateway: State<'_, Arc<SidecarManager<Wry>>>,
    buddy: State<'_, Arc<BuddySidecarManager<Wry>>>,
    cuemesh_host: State<'_, Arc<CueMeshHostManager<Wry>>>,
) -> Result<EcosystemStatus, String> {
    let gateway_manager = Arc::clone(gateway.inner());
    let buddy_manager = Arc::clone(buddy.inner());
    let host_snapshot = cuemesh_host.snapshot();

    let (sidecar_pair, discovered_cuemesh) = tokio::join!(
        tauri::async_runtime::spawn_blocking(move || {
            (gateway_manager.inspect(), buddy_manager.inspect())
        }),
        async {
            if host_snapshot.online {
                None
            } else {
                cuemesh::cuemesh_discover().await
            }
        },
    );

    let (gateway_inspection, buddy_status) =
        sidecar_pair.map_err(|error| format!("Ecosystem status probe failed to join: {error}"))?;

    let (cuemesh_online, cuemesh_endpoint, cuemesh_version, cuemesh_mode, cuemesh_detail) =
        if host_snapshot.online {
            let bind_note = if host_snapshot.lan_enabled {
                format!("LAN + Loopback ({})", host_snapshot.bind)
            } else {
                format!("Loopback ({})", host_snapshot.bind)
            };
            (
                true,
                host_snapshot.loopback_url.clone(),
                host_snapshot.version,
                host_snapshot.mode.clone(),
                format!(
                    "CueMesh ({}) active on {} · {}",
                    host_snapshot.mode, host_snapshot.loopback_url, bind_note
                ),
            )
        } else if let Some(found) = discovered_cuemesh {
            let mode = if found.managed_preview {
                "managed"
            } else {
                "local"
            };
            let online = !found.token_required || found.managed_preview;
            let detail = if online {
                format!("CueMesh ({mode}) active on {}", found.base_url)
            } else {
                format!(
                    "CueMesh listener detected on {} (authentication required)",
                    found.base_url
                )
            };
            (
                online,
                found.base_url,
                if online {
                    "v1".to_string()
                } else {
                    "locked".to_string()
                },
                mode.to_string(),
                detail,
            )
        } else {
            (
                false,
                "http://127.0.0.1:7474".to_string(),
                "offline".to_string(),
                "local".to_string(),
                "CueMesh HTTP service unreachable on http://127.0.0.1:7474".to_string(),
            )
        };

    let gateway_online = gateway_inspection.health.reachable;
    let gateway_host = &gateway_inspection.status.host;
    let gateway_port = gateway_inspection.status.port;
    let gateway_endpoint = format!("http://{gateway_host}:{gateway_port}");
    let gateway_version = gateway_inspection.health.version.unwrap_or_else(|| {
        if gateway_online {
            "core-v1".to_string()
        } else {
            "offline".to_string()
        }
    });
    let gateway_mode = gateway_inspection.status.mode;
    let gateway_detail = if gateway_online {
        format!("Gateway ({gateway_mode}) ready on {gateway_host}:{gateway_port}")
    } else {
        format!("Gateway offline on {gateway_host}:{gateway_port}")
    };

    let buddy_online = buddy_status.state == SidecarState::Running;
    let buddy_endpoint = buddy_status
        .http_addr
        .as_ref()
        .map(|addr| format!("http://{addr}"))
        .unwrap_or_else(|| buddy_status.endpoint.clone());
    let buddy_version = buddy_status.version.unwrap_or_else(|| {
        if buddy_online {
            "active".to_string()
        } else {
            "offline".to_string()
        }
    });
    let buddy_detail = if buddy_online {
        format!("Companion daemon active on {buddy_endpoint}")
    } else {
        format!("Companion daemon offline on {buddy_endpoint}")
    };

    let cua_binary = find_executable_on_path("dcc-cua");
    let cua_ready = cua_binary.is_some() || buddy_online;
    let cua_detail = if let Some(path) = cua_binary {
        format!(
            "Zero-occlusion P0 YieldOverlay capture gate ready ({})",
            path.display()
        )
    } else {
        "Zero-occlusion P0 YieldOverlay capture gate ready (<= 15ms)".to_string()
    };

    Ok(EcosystemStatus {
        cuemesh: ServiceProbe {
            id: "cuemesh".to_string(),
            name: "CueMesh".to_string(),
            online: cuemesh_online,
            endpoint: cuemesh_endpoint,
            version: cuemesh_version,
            mode: cuemesh_mode,
            detail: cuemesh_detail,
        },
        gateway: ServiceProbe {
            id: "dcc-mcp-gateway".to_string(),
            name: "DCC-MCP Gateway".to_string(),
            online: gateway_online,
            endpoint: gateway_endpoint,
            version: gateway_version,
            mode: gateway_mode,
            detail: gateway_detail,
        },
        buddy: ServiceProbe {
            id: "agent-buddy".to_string(),
            name: "DCC Buddy".to_string(),
            online: buddy_online,
            endpoint: buddy_endpoint,
            version: buddy_version,
            mode: buddy_status.mode,
            detail: buddy_detail,
        },
        cua: ServiceProbe {
            id: "dcc-cua".to_string(),
            name: "DCC-CUA".to_string(),
            online: cua_ready,
            endpoint: "cua_window (P0 YieldOverlay)".to_string(),
            version: if cua_ready {
                "ready".to_string()
            } else {
                "offline".to_string()
            },
            mode: "non-mouse-stealing".to_string(),
            detail: cua_detail,
        },
    })
}

#[tauri::command]
pub async fn start_ecosystem_service(
    service_id: String,
    gateway: State<'_, Arc<SidecarManager<Wry>>>,
    buddy: State<'_, Arc<BuddySidecarManager<Wry>>>,
    cuemesh_host: State<'_, Arc<CueMeshHostManager<Wry>>>,
) -> Result<String, String> {
    match service_id.trim() {
        "dcc-mcp-gateway" | "gateway" => {
            let manager = Arc::clone(gateway.inner());
            let status = tauri::async_runtime::spawn_blocking(move || manager.start())
                .await
                .map_err(|error| format!("Gateway startup failed to join: {error}"))??;
            Ok(format!(
                "DCC-MCP Gateway ({}) running on {}:{}",
                status.mode, status.host, status.port
            ))
        }
        "agent-buddy" | "agent-buddy-daemon" | "dcc-buddy" | "dcc-buddy-daemon" | "buddy" => {
            let manager = Arc::clone(buddy.inner());
            let status = tauri::async_runtime::spawn_blocking(move || manager.start_or_adopt())
                .await
                .map_err(|error| format!("Companion daemon startup failed to join: {error}"))??;
            Ok(format!(
                "DCC Buddy daemon running ({})",
                status.http_addr.unwrap_or(status.endpoint)
            ))
        }
        "cuemesh" => {
            let status = cuemesh_host.start_or_adopt().await?;
            Ok(format!(
                "CueMesh ({}) running on {} (bind {})",
                status.mode, status.loopback_url, status.bind
            ))
        }
        other => Ok(format!("Service {other} is managed automatically")),
    }
}

#[tauri::command]
pub async fn list_progressive_skills() -> Result<Vec<SkillStub>, String> {
    tauri::async_runtime::spawn_blocking(skills::list_stubs)
        .await
        .map_err(|error| format!("Skill catalog scan failed to join: {error}"))
}

#[tauri::command]
pub async fn hydrate_skill(skill_id: String) -> Result<HydratedSkill, String> {
    tauri::async_runtime::spawn_blocking(move || skills::hydrate(&skill_id))
        .await
        .map_err(|error| format!("Skill hydration failed to join: {error}"))?
}

#[tauri::command]
pub fn emit_buddy_event<R: Runtime>(app: AppHandle<R>, payload: Value) -> Result<bool, String> {
    app.emit("buddy-event", payload)
        .map_err(|error| format!("Failed to emit buddy event: {error}"))?;
    Ok(true)
}

#[tauri::command]
pub fn trigger_p0_capture_gate<R: Runtime>(
    app: AppHandle<R>,
    ttl_ms: Option<u64>,
) -> Result<CaptureGateAck, String> {
    let started = Instant::now();
    let hold_ms = ttl_ms.unwrap_or(650).clamp(50, 10_000);

    let mut main_was_visible = false;
    if let Some(main_window) = app.get_webview_window("main") {
        if main_window.is_visible().unwrap_or(false) {
            main_was_visible = true;
            let _ = main_window.hide();
        }
    }

    let mut pet_was_visible = false;
    if let Some(pet_window) = app.get_webview_window("pet") {
        if pet_window.is_visible().unwrap_or(false) {
            pet_was_visible = true;
            let _ = pet_window.hide();
        }
    }

    let ack_ms = (started.elapsed().as_millis() as u64).max(1);
    let _ = app.emit(
        "buddy-event",
        json!({
            "type": "yield_overlay",
            "ttl_ms": hold_ms,
            "ack_ms": ack_ms,
        }),
    );

    if main_was_visible || pet_was_visible {
        let app_clone = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(hold_ms)).await;
            if main_was_visible {
                if let Some(main_window) = app_clone.get_webview_window("main") {
                    let _ = main_window.show();
                }
            }
            if let Some(pet_window) = app_clone.get_webview_window("pet") {
                if pet_was_visible {
                    let _ = pet_window.show();
                }
            }
        });
    }

    Ok(CaptureGateAck {
        ack_ms,
        layers_cleared: true,
    })
}

#[tauri::command]
pub async fn toggle_pet_window<R: Runtime>(app: AppHandle<R>, visible: Option<bool>) -> bool {
    tray::toggle_pet_window(&app, visible).await
}

fn format_dcc_display_name(dcc_app: &str, version: &str) -> String {
    let mut chars = dcc_app.chars();
    let title = match chars.next() {
        Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
        None => "DCC".to_string(),
    };
    if version.trim().is_empty() {
        title
    } else {
        format!("{title} {}", version.trim())
    }
}

pub(crate) fn parse_gateway_instances_payload(payload: &Value) -> Vec<LiveDccEndpoint> {
    let rows = payload
        .get("instances")
        .and_then(Value::as_array)
        .or_else(|| payload.as_array());
    let Some(rows) = rows else {
        return Vec::new();
    };

    let mut endpoints = Vec::new();
    for item in rows {
        let Some(raw_type) = item.get("dcc_type").and_then(Value::as_str) else {
            continue;
        };
        let dcc_app = raw_type.trim().to_ascii_lowercase();
        if dcc_app.is_empty() || dcc_app == "__gateway__" {
            continue;
        }
        let stale = item.get("stale").and_then(Value::as_bool).unwrap_or(false);
        let probe_failed = item
            .pointer("/diagnostics/probe_failure")
            .is_some_and(|failure| !failure.is_null());
        if stale || probe_failed {
            continue;
        }
        let Some(port_u64) = item.get("port").and_then(Value::as_u64) else {
            continue;
        };
        let Ok(port) = u16::try_from(port_u64) else {
            continue;
        };
        if port == 0 {
            continue;
        }
        let host = item
            .get("host")
            .and_then(Value::as_str)
            .filter(|value| !value.trim().is_empty())
            .unwrap_or("127.0.0.1");
        let version = item
            .get("version")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let scene = item
            .get("scene")
            .and_then(Value::as_str)
            .filter(|value| !value.trim().is_empty())
            .unwrap_or("connected")
            .to_string();
        let id = item
            .get("instance_id")
            .and_then(Value::as_str)
            .filter(|value| !value.trim().is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| format!("{dcc_app}-{port}"));
        let endpoint_url = item
            .get("mcp_url")
            .and_then(Value::as_str)
            .filter(|value| !value.trim().is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| format!("http://{host}:{port}/mcp"));
        let transport = if endpoint_url.ends_with("/exec") {
            "ue_http".to_string()
        } else {
            "mcp".to_string()
        };
        let raw_pid = item
            .get("pid")
            .and_then(Value::as_u64)
            .and_then(|value| u32::try_from(value).ok())
            .filter(|value| *value > 0);
        let host_pid = item
            .get("host_pid")
            .or_else(|| item.pointer("/lifecycle/host_pid"))
            .and_then(Value::as_u64)
            .and_then(|value| u32::try_from(value).ok())
            .filter(|value| *value > 0);
        let parent_pid = item
            .get("parent_pid")
            .or_else(|| item.pointer("/metadata/parent_pid"))
            .and_then(|value| {
                value
                    .as_u64()
                    .or_else(|| value.as_str().and_then(|s| s.trim().parse::<u64>().ok()))
            })
            .and_then(|value| u32::try_from(value).ok())
            .filter(|value| *value > 0);
        let pid = raw_pid.or(host_pid);
        let launch_id = item
            .get("launch_id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(ToOwned::to_owned);
        let role = item
            .get("role")
            .and_then(Value::as_str)
            .or_else(|| {
                item.pointer("/metadata/dcc_mcp_role")
                    .and_then(Value::as_str)
            })
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(ToOwned::to_owned);
        let display_name = item
            .get("display_name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(ToOwned::to_owned);
        let source = item
            .get("source")
            .and_then(Value::as_str)
            .or_else(|| {
                item.pointer("/metadata/dcc_mcp_registry_source")
                    .and_then(Value::as_str)
            })
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(ToOwned::to_owned);
        let instance_type = classify_instance_type(item, role.as_deref(), host_pid, parent_pid);
        let name = display_name
            .clone()
            .unwrap_or_else(|| format_dcc_display_name(&dcc_app, &version));

        endpoints.push(LiveDccEndpoint {
            id,
            name,
            dcc_app,
            version,
            scene,
            protocol: format!("gateway · {host}:{port}"),
            port,
            endpoint_url,
            transport,
            online: true,
            pid,
            host_pid,
            parent_pid,
            launch_id,
            instance_type,
            role,
            display_name,
            source,
        });
    }
    endpoints
}

fn classify_instance_type(
    item: &Value,
    role: Option<&str>,
    host_pid: Option<u32>,
    parent_pid: Option<u32>,
) -> String {
    let explicit = item
        .get("instance_type")
        .and_then(Value::as_str)
        .or_else(|| {
            item.pointer("/metadata/dcc_mcp_instance_type")
                .and_then(Value::as_str)
        })
        .map(|s| s.trim().to_ascii_lowercase());
    match explicit.as_deref() {
        Some("standalone") => return "standalone".to_string(),
        Some("headless" | "batch" | "cli" | "hython" | "mayapy") => {
            return "headless".to_string();
        }
        Some("worker" | "farm" | "render" | "pdg" | "job") => return "worker".to_string(),
        Some("gui" | "interactive" | "desktop") => return "gui".to_string(),
        _ => {}
    }
    if let Some(r) = role {
        let lower = r.to_ascii_lowercase();
        if lower.contains("worker") || lower.contains("batch") || lower.contains("farm") {
            return "worker".to_string();
        }
        if lower.contains("headless") {
            return "headless".to_string();
        }
        if lower.contains("standalone") {
            return "standalone".to_string();
        }
    }
    if parent_pid.is_some() && host_pid.is_none() {
        return "standalone".to_string();
    }
    "gui".to_string()
}

pub(crate) fn stable_custom_instance_id(dcc_app: &str, endpoint_url: &str) -> String {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(b"dcc-mcp-desktop:custom-endpoint:v1:");
    hasher.update(dcc_app.trim().to_ascii_lowercase().as_bytes());
    hasher.update(b"|");
    hasher.update(endpoint_url.trim().to_ascii_lowercase().as_bytes());
    let digest = hasher.finalize();
    let mut bytes = [0u8; 16];
    bytes.copy_from_slice(&digest[..16]);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    uuid::Uuid::from_bytes(bytes).to_string()
}

pub(crate) async fn register_endpoint_in_gateway(
    gateway_base_url: &str,
    ep: &LiveDccEndpoint,
) -> bool {
    // Only MCP endpoints should be registered as `mcp_url` in the gateway;
    // direct Unreal `/exec` HTTP bridges are served directly without MCP routing.
    if ep.transport.eq_ignore_ascii_case("ue_http")
        || Url::parse(ep.endpoint_url.trim())
            .ok()
            .is_some_and(|u| u.path().ends_with("/exec"))
    {
        return false;
    }
    let base = gateway_base_url.trim().trim_end_matches('/');
    let url = format!("{base}/v1/instances/register");
    let Ok((parsed, _)) = validate_loopback_http_url(&url) else {
        return false;
    };
    let instance_id = if uuid::Uuid::parse_str(&ep.id).is_ok() {
        ep.id.clone()
    } else {
        stable_custom_instance_id(&ep.dcc_app, &ep.endpoint_url)
    };
    let payload = json!({
        "instance_id": instance_id,
        "dcc_type": ep.dcc_app,
        "mcp_url": ep.endpoint_url,
        "adapter_version": if ep.version.trim().is_empty() { Value::Null } else { json!(ep.version) },
        "scene": if ep.scene.trim().is_empty() || ep.scene == "direct" { Value::Null } else { json!(ep.scene) },
        "ttl_secs": 60,
    });
    match dcc_probe_http_client()
        .post(parsed)
        .header("Accept", "application/json")
        .header("Content-Type", "application/json")
        .json(&payload)
        .send()
        .await
    {
        Ok(resp) => resp.status().is_success(),
        Err(_) => false,
    }
}

pub(crate) async fn deregister_endpoint_in_gateway(
    gateway_base_url: &str,
    instance_id: &str,
) -> bool {
    let base = gateway_base_url.trim().trim_end_matches('/');
    let url = format!("{base}/v1/instances/deregister");
    let Ok((parsed, _)) = validate_loopback_http_url(&url) else {
        return false;
    };
    let payload = json!({ "instance_id": instance_id });
    match dcc_probe_http_client()
        .post(parsed)
        .header("Accept", "application/json")
        .header("Content-Type", "application/json")
        .json(&payload)
        .send()
        .await
    {
        Ok(resp) => resp.status().is_success(),
        Err(_) => false,
    }
}

fn dcc_probe_http_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .no_proxy()
            .redirect(Policy::none())
            .connect_timeout(Duration::from_millis(250))
            .timeout(Duration::from_millis(500))
            .build()
            .expect("failed to initialize DCC loopback probe HTTP client")
    })
}

pub(crate) fn infer_dcc_app_from_server_name(server_name: &str) -> Option<String> {
    let clean = server_name.trim().to_ascii_lowercase();
    if clean.is_empty() {
        return None;
    }
    let stripped = clean
        .strip_prefix("dcc-mcp-")
        .or_else(|| clean.strip_prefix("dcc_mcp_"))
        .unwrap_or(&clean)
        .trim_matches(|c: char| !c.is_ascii_alphanumeric());
    if stripped.is_empty() || matches!(stripped, "server" | "gateway" | "http" | "core") {
        return None;
    }
    Some(stripped.to_string())
}

fn secondary_core_registry_files(active_registry_dir: &std::path::Path) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    let core_temp_dir = std::env::temp_dir().join("dcc-mcp-registry");
    if core_temp_dir != active_registry_dir {
        candidates.push(core_temp_dir.join("services.json"));
    }
    if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
        let local_reg = PathBuf::from(local_app_data)
            .join("dcc-mcp")
            .join("registry");
        if local_reg != active_registry_dir && local_reg != core_temp_dir {
            candidates.push(local_reg.join("services.json"));
        }
    }
    candidates
}

async fn probe_dcc_loopback_endpoint(
    endpoint_url: &str,
) -> Option<(Option<String>, Option<String>)> {
    let (parsed, base_origin) = validate_loopback_http_url(endpoint_url).ok()?;
    let client = dcc_probe_http_client();

    if !parsed.path().ends_with("/exec") {
        let init_body = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2025-03-26",
                "capabilities": {},
                "clientInfo": { "name": "dcc-mcp-desktop", "version": env!("CARGO_PKG_VERSION") }
            }
        });
        if let Ok(resp) = client
            .post(parsed.clone())
            .header("Accept", "application/json, text/event-stream")
            .header("Content-Type", "application/json")
            .json(&init_body)
            .send()
            .await
        {
            if resp.status().is_success() {
                if let Ok(text) = resp.text().await {
                    let parsed_json = serde_json::from_str::<Value>(&text).ok().or_else(|| {
                        text.lines().find_map(|line| {
                            line.strip_prefix("data:")
                                .and_then(|raw| serde_json::from_str::<Value>(raw.trim()).ok())
                        })
                    });
                    if let Some(value) = parsed_json {
                        let server_info = value.pointer("/result/serverInfo");
                        let name = server_info
                            .and_then(|s| s.get("name"))
                            .and_then(Value::as_str)
                            .map(ToOwned::to_owned);
                        let version = server_info
                            .and_then(|s| s.get("version"))
                            .and_then(Value::as_str)
                            .map(ToOwned::to_owned);
                        if name.is_some() || value.get("result").is_some() {
                            return Some((name, version));
                        }
                    }
                }
            }
        }
    }

    let health_url = format!("{base_origin}/health");
    if let Ok(resp) = client.get(&health_url).send().await {
        if resp.status().is_success() {
            let body = resp.text().await.unwrap_or_default();
            if let Ok(value) = serde_json::from_str::<Value>(&body) {
                let service = value.get("service").and_then(Value::as_str).unwrap_or("");
                let ok = value.get("ok").and_then(Value::as_bool).unwrap_or(false);
                if ok && service != "dcc-mcp-gateway" {
                    let version = value
                        .get("version")
                        .and_then(Value::as_str)
                        .map(ToOwned::to_owned);
                    return Some((None, version));
                }
            }
        }
    }

    None
}

pub(crate) async fn probe_custom_dcc_endpoint(
    input: &CustomDccProbeInput,
) -> Option<LiveDccEndpoint> {
    if input.enabled == Some(false) {
        return None;
    }
    let trimmed = input.endpoint_url.trim();
    let (parsed, _) = validate_loopback_http_url(trimmed).ok()?;
    let host = parsed.host_str().unwrap_or("127.0.0.1").to_string();
    let port = parsed.port_or_known_default().unwrap_or(80);

    let (server_name, server_version) = probe_dcc_loopback_endpoint(trimmed).await?;
    let inferred_app = server_name
        .as_deref()
        .and_then(infer_dcc_app_from_server_name);
    let dcc_app = if !input.dcc_app.trim().is_empty() {
        input.dcc_app.trim().to_ascii_lowercase()
    } else {
        inferred_app.unwrap_or_else(|| "dcc".to_string())
    };
    let version = input
        .version
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(ToOwned::to_owned)
        .or(server_version)
        .unwrap_or_default();
    let transport = input
        .transport
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| {
            if parsed.path().ends_with("/exec") {
                "ue_http".to_string()
            } else {
                "mcp".to_string()
            }
        });
    let id = input
        .id
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| stable_custom_instance_id(&dcc_app, parsed.as_str()));
    let name = input
        .name
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| format_dcc_display_name(&dcc_app, &version));

    Some(LiveDccEndpoint {
        id,
        name: name.clone(),
        dcc_app,
        version,
        scene: "direct".to_string(),
        protocol: format!("direct · {host}:{port}"),
        port,
        endpoint_url: parsed.to_string(),
        transport,
        online: true,
        pid: None,
        host_pid: None,
        parent_pid: None,
        launch_id: None,
        instance_type: "gui".to_string(),
        role: Some("custom-endpoint".to_string()),
        display_name: Some(name),
        source: Some("http".to_string()),
    })
}

fn endpoint_host_and_port(ep: &LiveDccEndpoint) -> Option<(String, u16)> {
    let parsed = Url::parse(ep.endpoint_url.trim()).ok()?;
    let host = parsed
        .host_str()?
        .trim_matches(['[', ']'])
        .to_ascii_lowercase();
    let normalized_host = if host == "localhost" || host == "::1" {
        "127.0.0.1".to_string()
    } else {
        host
    };
    let port = parsed.port_or_known_default().unwrap_or(ep.port);
    Some((normalized_host, port))
}

fn endpoints_match(a: &LiveDccEndpoint, b: &LiveDccEndpoint) -> bool {
    if a.endpoint_url.eq_ignore_ascii_case(&b.endpoint_url) {
        return true;
    }
    if a.dcc_app == b.dcc_app && a.port == b.port {
        match (endpoint_host_and_port(a), endpoint_host_and_port(b)) {
            (Some(ha), Some(hb)) => ha == hb,
            _ => false,
        }
    } else {
        false
    }
}

fn merge_worker_lineage(target: &mut LiveDccEndpoint, fallback: &LiveDccEndpoint) {
    if target.pid.is_none() {
        target.pid = fallback.pid;
    }
    if target.host_pid.is_none() {
        target.host_pid = fallback.host_pid;
    }
    if target.parent_pid.is_none() {
        target.parent_pid = fallback.parent_pid;
    }
    if target.launch_id.is_none() {
        target.launch_id = fallback.launch_id.clone();
    }
    if target.instance_type == "gui" && fallback.instance_type != "gui" {
        target.instance_type = fallback.instance_type.clone();
    }
    if target.role.is_none() && fallback.role.is_some() {
        target.role = fallback.role.clone();
    }
}

fn push_unique_endpoint(endpoints: &mut Vec<LiveDccEndpoint>, candidate: LiveDccEndpoint) {
    if let Some(existing) = endpoints
        .iter_mut()
        .find(|e| endpoints_match(e, &candidate))
    {
        merge_worker_lineage(existing, &candidate);
        return;
    }
    endpoints.push(candidate);
}

#[tauri::command]
pub async fn register_gateway_dcc_endpoint(
    app: AppHandle<Wry>,
    endpoint: CustomDccProbeInput,
) -> Result<GatewayRegistrationOutcome, String> {
    let gateway_base = commands::active_gateway_endpoint(&app)?;
    let Some(live) = probe_custom_dcc_endpoint(&endpoint).await else {
        return Ok(GatewayRegistrationOutcome {
            registered_in_gateway: false,
            endpoint: None,
            message: format!(
                "Endpoint {} did not respond to loopback MCP/health verification",
                endpoint.endpoint_url
            ),
        });
    };
    let registered = register_endpoint_in_gateway(&gateway_base, &live).await;
    Ok(GatewayRegistrationOutcome {
        registered_in_gateway: registered,
        endpoint: Some(live),
        message: if registered {
            format!("Registered globally in DCC-MCP Gateway ({gateway_base})")
        } else {
            format!(
                "Verified endpoint directly; DCC-MCP Gateway ({gateway_base}) did not accept HTTP registration"
            )
        },
    })
}

#[tauri::command]
pub async fn deregister_gateway_dcc_endpoint(
    app: AppHandle<Wry>,
    dcc_app: String,
    endpoint_url: String,
    instance_id: Option<String>,
) -> Result<bool, String> {
    let gateway_base = commands::active_gateway_endpoint(&app)?;
    let id = instance_id
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| stable_custom_instance_id(&dcc_app, &endpoint_url));
    Ok(deregister_endpoint_in_gateway(&gateway_base, &id).await)
}

#[tauri::command]
pub async fn discover_live_dccs(
    app: AppHandle<Wry>,
    custom_endpoints: Option<Vec<CustomDccProbeInput>>,
) -> Result<Vec<LiveDccEndpoint>, String> {
    let args = crate::sidecar::GatewayArguments::for_app(&app)?;
    let gateway_base = commands::active_gateway_endpoint(&app)?;
    let plane = commands::control_plane_for(&app)?;
    let mut endpoints = match plane.list_instances().await {
        Ok(payload) => parse_gateway_instances_payload(&payload),
        Err(_) => Vec::new(),
    };

    // Bridge Core < 0.20.54 legacy registries (<temp>/dcc-mcp-registry) and user-configured
    // custom loopback endpoints into the global DCC-MCP Gateway via `POST /v1/instances/register`
    // so `dccmcp`, CueMesh, and Desktop all share one unified global inventory.
    let mut secondary_candidates = Vec::new();
    for path in secondary_core_registry_files(&args.registry_dir) {
        let Ok(raw) = std::fs::read_to_string(&path) else {
            continue;
        };
        let Ok(payload) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        for mut ep in parse_gateway_instances_payload(&payload) {
            let already_known = endpoints
                .iter()
                .any(|existing| endpoints_match(existing, &ep));
            if !already_known {
                ep.protocol = ep.protocol.replacen("gateway · ", "registry · ", 1);
                secondary_candidates.push(ep);
            }
        }
    }

    let mut probe_tasks = tokio::task::JoinSet::new();
    for ep in secondary_candidates {
        let gw = gateway_base.clone();
        probe_tasks.spawn(async move {
            let live = probe_dcc_loopback_endpoint(&ep.endpoint_url).await?;
            let mut verified = ep;
            if verified.version.is_empty() {
                if let Some(ver) = live.1 {
                    verified.version = ver;
                    verified.name = format_dcc_display_name(&verified.dcc_app, &verified.version);
                }
            }
            let synced = register_endpoint_in_gateway(&gw, &verified).await;
            Some((verified, synced))
        });
    }

    if let Some(custom_list) = custom_endpoints {
        for item in custom_list {
            let gw = gateway_base.clone();
            probe_tasks.spawn(async move {
                let verified = probe_custom_dcc_endpoint(&item).await?;
                let synced = register_endpoint_in_gateway(&gw, &verified).await;
                Some((verified, synced))
            });
        }
    }

    let mut synced_any_to_gateway = false;
    let mut fallback_live = Vec::new();
    while let Some(joined) = probe_tasks.join_next().await {
        if let Ok(Some((ep, synced))) = joined {
            if synced {
                synced_any_to_gateway = true;
            }
            fallback_live.push(ep);
        }
    }

    // Re-read the unified global gateway inventory whenever we registered/renewed an endpoint.
    if synced_any_to_gateway {
        if let Ok(payload) = plane.list_instances().await {
            endpoints = parse_gateway_instances_payload(&payload);
        }
    }

    for ep in fallback_live {
        push_unique_endpoint(&mut endpoints, ep);
    }

    Ok(endpoints)
}

#[derive(Debug, Clone, Serialize)]
pub struct WorkbenchLoopbackHttpResponse {
    pub status: u16,
    pub headers: BTreeMap<String, String>,
    pub body: String,
}

fn workbench_http_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .no_proxy()
            .redirect(Policy::none())
            .timeout(Duration::from_secs(120))
            .build()
            .expect("failed to initialize workbench loopback HTTP client")
    })
}

fn dcc_setup_http_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .no_proxy()
            .redirect(Policy::none())
            .retry(reqwest::retry::never())
            .timeout(Duration::from_secs(120))
            .build()
            .expect("failed to initialize DCC setup HTTP client")
    })
}

fn dcc_setup_path(path: &str) -> bool {
    matches!(
        path,
        "/api/dcc/setup-status" | "/api/dcc/configure-app" | "/api/dcc/install-adapter"
    )
}

fn dcc_setup_redirected(requested: &Url, received: &Url, status: reqwest::StatusCode) -> bool {
    status.is_redirection() || requested != received
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
enum DccSetupOperation {
    SetupStatus,
    ConfigureApp,
    InstallAdapter,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DccSetupCheck {
    origin: String,
    operation: DccSetupOperation,
}

#[derive(Serialize)]
pub struct DccSetupReceipt {
    origin: String,
    operation: DccSetupOperation,
    verified: bool,
}

pub(crate) fn trusted_main_webview(webview: &tauri::Webview) -> bool {
    let Ok(url) = webview.url() else { return false };
    let dev = if tauri::is_dev() {
        webview.app_handle().config().build.dev_url.as_ref()
    } else {
        None
    };
    dcc_setup_caller(webview.label(), webview.window().label(), &url, dev)
}

fn dcc_setup_caller(label: &str, window: &str, url: &Url, dev: Option<&Url>) -> bool {
    if label != "main"
        || window != "main"
        || !url.username().is_empty()
        || url.password().is_some()
        || !matches!(url.path(), "/" | "/index.html")
        || url
            .query_pairs()
            .any(|(key, _)| matches!(key.as_ref(), "cuemesh" | "bridge" | "mobile"))
    {
        return false;
    }
    match (url.scheme(), url.host_str(), url.port()) {
        ("tauri", Some("localhost"), None) | ("http" | "https", Some("tauri.localhost"), None) => {
            true
        }
        ("http" | "https", Some("127.0.0.1" | "localhost" | "[::1]"), _) => {
            dev.is_some_and(|configured| configured.origin() == url.origin())
        }
        _ => false,
    }
}

fn dcc_setup_receipt(
    request: DccSetupCheck,
    host: &crate::cuemesh_host::CueMeshHostStatus,
    hosted: Option<(String, bool, bool)>,
) -> Option<DccSetupReceipt> {
    let (origin, false, false) = hosted? else {
        return None;
    };
    if !host.online
        || host.mode != "inproc"
        || host.lan_enabled
        || host.token_required
        || host.port == 0
        || host.bind != format!("127.0.0.1:{}", host.port)
        || origin != format!("http://{}", host.bind)
        || host.loopback_url != origin
        || request.origin != origin
    {
        return None;
    }
    Some(DccSetupReceipt {
        origin,
        operation: request.operation,
        verified: true,
    })
}

/// Check the local workbench and the in-process listener without HTTP, discovery
/// or a setup operation. A public status response cannot issue this receipt.
#[tauri::command]
pub async fn verify_dcc_setup_host(
    webview: tauri::Webview,
    host: State<'_, Arc<CueMeshHostManager<Wry>>>,
    request: DccSetupCheck,
) -> Result<DccSetupReceipt, &'static str> {
    const DENIED: &str = "DCC setup host is unavailable";
    if !trusted_main_webview(&webview) {
        return Err(DENIED);
    }
    dcc_setup_receipt(
        request,
        &host.snapshot(),
        crate::cuemesh_host::hosted_loopback_endpoint(),
    )
    .ok_or(DENIED)
}

fn validate_loopback_http_url(raw: &str) -> Result<(Url, String), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 8192 || trimmed.chars().any(char::is_control) {
        return Err("Invalid loopback HTTP URL".to_string());
    }
    let parsed = Url::parse(trimmed).map_err(|_| "Invalid loopback HTTP URL".to_string())?;
    if parsed.scheme() != "http"
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.fragment().is_some()
    {
        return Err("Only plain loopback HTTP URLs are permitted".to_string());
    }
    let Some(host) = parsed.host_str() else {
        return Err("Loopback HTTP URL requires a host".to_string());
    };
    let clean_host = host.trim_matches(['[', ']']);
    let is_loopback = clean_host.eq_ignore_ascii_case("localhost")
        || clean_host
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback());
    if !is_loopback {
        return Err("Only loopback HTTP destinations are permitted".to_string());
    }
    let port = parsed.port_or_known_default().unwrap_or(80);
    let base_origin = format!("http://{host}:{port}");
    Ok((parsed, base_origin))
}

// Keep a missing or ignored Range from buffering a complete workspace file
// in the native HTTP bridge. Media playback uses the streaming URL directly.
async fn read_preview_range(mut response: reqwest::Response) -> Result<String, String> {
    const MAX_PREVIEW_BYTES: usize = 1024 * 1024;
    if response.status() != reqwest::StatusCode::PARTIAL_CONTENT {
        return Ok(String::new());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Could not read preview range".to_string())?
    {
        if chunk.len() > MAX_PREVIEW_BYTES - bytes.len() {
            return Err("Workspace preview range exceeds the preview limit".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

#[tauri::command]
pub async fn cuemesh_workbench_fetch(
    url: String,
    method: Option<String>,
    headers: Option<BTreeMap<String, String>>,
    body: Option<String>,
) -> Result<WorkbenchLoopbackHttpResponse, String> {
    let (parsed_url, base_origin) = validate_loopback_http_url(&url)?;
    let verb = method
        .as_deref()
        .unwrap_or("GET")
        .trim()
        .to_ascii_uppercase();
    let req_method = reqwest::Method::from_bytes(verb.as_bytes())
        .map_err(|_| format!("Unsupported HTTP method: {verb}"))?;

    let explicit_html_preview = headers.as_ref().is_some_and(|values| {
        values.len() == 1
            && values
                .iter()
                .any(|(key, value)| key.eq_ignore_ascii_case("x-dcc-html-preview") && value == "1")
    });
    if html_preview::handles(&parsed_url, &req_method, explicit_html_preview) {
        if req_method != reqwest::Method::GET
            || body.is_some()
            || headers.as_ref().is_some_and(|values| {
                values.iter().any(|(key, value)| {
                    !(key.eq_ignore_ascii_case("x-dcc-html-preview") && value == "1")
                })
            })
        {
            return Err("HTML preview unavailable".into());
        }
        return html_preview::fetch(parsed_url, &base_origin).await;
    }
    let workspace_file = parsed_url.path() == "/api/workspace/file";
    let preview_range = req_method == reqwest::Method::GET
        && parsed_url.path() == "/api/v1/files/stream"
        && headers
            .as_ref()
            .is_some_and(|values| values.keys().any(|key| key.eq_ignore_ascii_case("range")));
    let setup_url = dcc_setup_path(parsed_url.path()).then(|| parsed_url.clone());
    let client = if setup_url.is_some() {
        dcc_setup_http_client()
    } else {
        workbench_http_client()
    };
    let mut req = client.request(req_method, parsed_url);
    let mut has_auth = false;
    if let Some(hdrs) = headers {
        for (key, value) in hdrs {
            if key.eq_ignore_ascii_case("authorization") {
                has_auth = true;
            }
            req = req.header(&key, value);
        }
    }
    if !has_auth {
        if let Some(token) = cuemesh::preview_bearer_for_base_url(&base_origin) {
            req = req.bearer_auth(token);
        }
    }
    if let Some(payload) = body {
        req = req.body(payload);
    }

    let resp = req
        .send()
        .await
        .map_err(|error| format!("Loopback HTTP request failed: {error}"))?;
    let status = resp.status().as_u16();
    if setup_url
        .as_ref()
        .is_some_and(|url| dcc_setup_redirected(url, resp.url(), resp.status()))
    {
        return Err("DCC setup redirects are not permitted".into());
    }
    if workspace_file
        && status == 404
        && (resp.headers().contains_key("www-authenticate")
            || resp.headers().contains_key("location"))
    {
        return Err("The workspace file request was refused".into());
    }
    let mut out_headers = BTreeMap::new();
    for (name, value) in resp.headers() {
        if matches!(
            name.as_str(),
            "content-type" | "content-range" | "etag" | "cache-control" | "x-request-id"
        ) || (preview_range && name.as_str() == "content-length")
        {
            if let Ok(text) = value.to_str() {
                out_headers.insert(name.as_str().to_string(), text.to_string());
            }
        }
    }
    let text = if preview_range {
        read_preview_range(resp).await?
    } else {
        resp.text()
            .await
            .map_err(|error| format!("Failed reading loopback HTTP response body: {error}"))?
    };

    Ok(WorkbenchLoopbackHttpResponse {
        status,
        headers: out_headers,
        body: text,
    })
}

#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if trimmed.is_empty() || trimmed.len() > 4096 || trimmed.chars().any(char::is_control) {
        return Err("Invalid external URL".to_string());
    }
    let normalized = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };
    let parsed = Url::parse(&normalized).map_err(|_| "Invalid external URL".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err("Only HTTP and HTTPS external URLs are supported".to_string());
    }
    let url_str = parsed.to_string();

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        Command::new("rundll32.exe")
            .args(["url.dll,FileProtocolHandler", &url_str])
            .creation_flags(0x08000000)
            .spawn()
            .map_err(|error| format!("Failed to open external URL: {error}"))?;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&url_str)
            .spawn()
            .map_err(|error| format!("Failed to open external URL: {error}"))?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(&url_str)
            .spawn()
            .map_err(|error| format!("Failed to open external URL: {error}"))?;
    }

    Ok(())
}

/// Resolve an indexed file under its live thread's project without launching an OS handler.
/// Return only a stable error code to the assistant, never a filesystem diagnostic.
#[tauri::command]
pub fn inspect_library_file(project_root: String, path: String) -> Result<String, &'static str> {
    use std::path::{Component, Path};

    fn check(raw: &str) -> Result<&Path, &'static str> {
        let path = Path::new(raw);
        if !path.is_absolute()
            || raw.len() > 4096
            || raw.trim() != raw
            || raw.chars().any(char::is_control)
            || raw.starts_with("//")
            || path
                .components()
                .any(|part| matches!(part, Component::ParentDir))
        {
            return Err("denied");
        }
        #[cfg(windows)]
        {
            // Only ordinary drive paths, never UNC servers, devices or alternate data streams.
            let Some(Component::Prefix(prefix)) = path.components().next() else {
                return Err("denied");
            };
            if !matches!(prefix.kind(), std::path::Prefix::Disk(_)) || raw[2..].contains(':') {
                return Err("denied");
            }
        }
        Ok(path)
    }

    let resolve = |path: &Path| {
        std::fs::canonicalize(path).map_err(|err| match err.kind() {
            std::io::ErrorKind::NotFound => "missing_file",
            std::io::ErrorKind::PermissionDenied => "denied",
            _ => "unavailable",
        })
    };
    let root = check(&project_root)?;
    let candidate = check(&path)?;
    if !candidate.starts_with(root) {
        return Err("denied");
    }
    let root = resolve(root)?;
    let file = resolve(candidate)?;
    if !file.starts_with(root) || !file.is_file() {
        return Err("denied");
    }
    Ok(strip_windows_verbatim_prefix(
        file.to_str().ok_or("unavailable")?,
    ))
}

fn validate_local_os_path(raw: &str) -> Result<std::path::PathBuf, String> {
    let mut trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 4096 || trimmed.chars().any(char::is_control) {
        return Err("Invalid local filesystem path".to_string());
    }
    if let Some(rest) = trimmed.strip_prefix("file://localhost/") {
        trimmed = rest;
    } else if let Some(rest) = trimmed.strip_prefix("file://") {
        trimmed = rest;
    }
    #[cfg(target_os = "windows")]
    {
        if trimmed.starts_with('/') && trimmed.as_bytes().get(2) == Some(&b':') {
            trimmed = trimmed.trim_start_matches('/');
        }
    }
    let candidate = std::path::PathBuf::from(trimmed);
    if !candidate.exists() {
        return Err(format!("Path does not exist: {}", candidate.display()));
    }
    let canonical = std::fs::canonicalize(&candidate)
        .map_err(|error| format!("Failed resolving path: {error}"))?;
    Ok(std::path::PathBuf::from(strip_windows_verbatim_prefix(
        &canonical.to_string_lossy(),
    )))
}

#[tauri::command]
pub fn reveal_path_in_explorer(path: String) -> Result<(), String> {
    let target = validate_local_os_path(&path)?;

    #[cfg(target_os = "windows")]
    {
        let target_str = target.to_string_lossy().to_string();
        let mut cmd = Command::new("explorer.exe");
        if target.is_dir() {
            cmd.arg(&target_str);
        } else {
            cmd.arg("/select,").arg(&target_str);
        }
        cmd.spawn()
            .map_err(|error| format!("Failed revealing path in Explorer: {error}"))?;
    }
    #[cfg(target_os = "macos")]
    {
        let target_str = target.to_string_lossy().to_string();
        Command::new("open")
            .args(["-R", &target_str])
            .spawn()
            .map_err(|error| format!("Failed revealing path in Finder: {error}"))?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let dir = if target.is_dir() {
            target
        } else {
            target
                .parent()
                .map(std::path::Path::to_path_buf)
                .unwrap_or(target)
        };
        Command::new("xdg-open")
            .arg(dir)
            .spawn()
            .map_err(|error| format!("Failed revealing path in file manager: {error}"))?;
    }
    Ok(())
}

#[tauri::command]
pub fn open_path_in_os(path: String) -> Result<(), String> {
    let target = validate_local_os_path(&path)?;
    let target_str = target.to_string_lossy().to_string();

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        Command::new("explorer.exe")
            .arg(&target_str)
            .creation_flags(0x08000000)
            .spawn()
            .map_err(|error| format!("Failed opening path with OS default app: {error}"))?;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&target_str)
            .spawn()
            .map_err(|error| format!("Failed opening path with OS default app: {error}"))?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(&target_str)
            .spawn()
            .map_err(|error| format!("Failed opening path with OS default app: {error}"))?;
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
pub struct HostModelOption {
    pub value: String,
    pub label: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostModelCatalog {
    pub backend: String,
    pub default_model: Option<String>,
    pub models: Vec<HostModelOption>,
    pub efforts: Vec<HostModelOption>,
}

use dcc_mcp_desktop::project_folder::{hidden_command, strip_windows_verbatim_prefix};

#[derive(Debug, Default)]
struct CodexHostConfig {
    default_model: Option<String>,
    model_catalog_json: Option<String>,
    openai_base_url: Option<String>,
    provider_endpoints: Vec<(String, Option<String>)>,
    enabled_efforts: Vec<String>,
}

fn unquote_toml_value(raw: &str) -> String {
    // Strip trailing inline comments outside quotes.
    let trimmed = raw.trim();
    if let Some(first) = trimmed.chars().next() {
        if first == '"' || first == '\'' {
            if let Some(end_idx) = trimmed[1..].find(first) {
                return trimmed[1..1 + end_idx].trim().to_string();
            }
        }
    }
    trimmed
        .split('#')
        .next()
        .unwrap_or("")
        .trim()
        .trim_matches('"')
        .trim_matches('\'')
        .trim()
        .to_string()
}

fn parse_toml_string_array(raw: &str) -> Vec<String> {
    let trimmed = raw.trim();
    let inner = trimmed
        .strip_prefix('[')
        .and_then(|s| s.rsplit_once(']').map(|(before, _)| before))
        .unwrap_or("");
    inner
        .split(',')
        .map(unquote_toml_value)
        .filter(|s| !s.is_empty())
        .collect()
}

fn read_codex_host_config(codex_dir: &std::path::Path) -> CodexHostConfig {
    let mut result = CodexHostConfig::default();
    let Ok(cfg) = std::fs::read_to_string(codex_dir.join("config.toml")) else {
        return result;
    };

    let mut section = String::new();
    let mut cur_provider_url: Option<String> = None;
    let mut cur_provider_token: Option<String> = None;

    let flush_provider = |out: &mut Vec<(String, Option<String>)>,
                          url: &mut Option<String>,
                          token: &mut Option<String>| {
        if let Some(u) = url.take() {
            out.push((u, token.take()));
        } else {
            token.take();
        }
    };

    for raw_line in cfg.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if trimmed.starts_with('[') && trimmed.ends_with(']') {
            flush_provider(
                &mut result.provider_endpoints,
                &mut cur_provider_url,
                &mut cur_provider_token,
            );
            section = trimmed[1..trimmed.len() - 1].trim().to_string();
            continue;
        }
        let Some((key_raw, val_raw)) = trimmed.split_once('=') else {
            continue;
        };
        let key = key_raw.trim();
        if section.is_empty() {
            match key {
                "model" => {
                    let v = unquote_toml_value(val_raw);
                    if !v.is_empty() {
                        result.default_model = Some(v);
                    }
                }
                "model_catalog_json" => {
                    let v = unquote_toml_value(val_raw);
                    if !v.is_empty() {
                        result.model_catalog_json = Some(v);
                    }
                }
                "openai_base_url" => {
                    let v = unquote_toml_value(val_raw);
                    if !v.is_empty() {
                        result.openai_base_url = Some(v);
                    }
                }
                _ => {}
            }
        } else if section == "desktop" && key == "enabled-reasoning-efforts" {
            result.enabled_efforts = parse_toml_string_array(val_raw);
        } else if section.starts_with("model_providers.") {
            match key {
                "base_url" => {
                    let v = unquote_toml_value(val_raw);
                    if !v.is_empty() {
                        cur_provider_url = Some(v);
                    }
                }
                "experimental_bearer_token" | "api_key" => {
                    let v = unquote_toml_value(val_raw);
                    if !v.is_empty() {
                        cur_provider_token = Some(v);
                    }
                }
                _ => {}
            }
        }
    }
    flush_provider(
        &mut result.provider_endpoints,
        &mut cur_provider_url,
        &mut cur_provider_token,
    );
    result
}

fn push_unique_model(
    seen: &mut std::collections::HashSet<String>,
    models: &mut Vec<HostModelOption>,
    val: &str,
    label: &str,
) {
    let v = val.trim();
    if v.is_empty() || !seen.insert(v.to_string()) {
        return;
    }
    let lbl = label.trim();
    models.push(HostModelOption {
        value: v.to_string(),
        label: if lbl.is_empty() {
            v.to_string()
        } else {
            lbl.to_string()
        },
    });
}

fn collect_models_from_json_value(
    val: &Value,
    seen: &mut std::collections::HashSet<String>,
    models: &mut Vec<HostModelOption>,
) {
    let entries = val
        .get("models")
        .and_then(Value::as_array)
        .or_else(|| val.get("data").and_then(Value::as_array))
        .or_else(|| val.as_array());
    let Some(arr) = entries else {
        return;
    };
    for item in arr {
        if item.get("visibility").and_then(Value::as_str) == Some("hide") {
            continue;
        }
        let Some(id) = item
            .get("slug")
            .or_else(|| item.get("id"))
            .or_else(|| item.get("model"))
            .and_then(Value::as_str)
        else {
            continue;
        };
        let label = item
            .get("display_name")
            .or_else(|| item.get("displayName"))
            .or_else(|| item.get("name"))
            .or_else(|| item.get("label"))
            .and_then(Value::as_str)
            .unwrap_or(id);
        push_unique_model(seen, models, id, label);
    }
}

fn probe_loopback_models_endpoint(
    base_url: &str,
    bearer_token: Option<&str>,
    anthropic_style: bool,
    seen: &mut std::collections::HashSet<String>,
    models: &mut Vec<HostModelOption>,
) {
    let Ok((parsed, _)) = validate_loopback_http_url(base_url) else {
        return;
    };
    let trimmed = base_url.trim_end_matches('/');
    let mut candidates = Vec::<String>::new();
    if trimmed.ends_with("/models") {
        candidates.push(trimmed.to_string());
    } else if trimmed.ends_with("/v1") {
        candidates.push(format!("{trimmed}/models"));
    } else {
        candidates.push(format!("{trimmed}/models"));
        if let Some(host) = parsed.host_str() {
            let port_part = parsed.port().map(|p| format!(":{p}")).unwrap_or_default();
            let v1_models = format!("{}://{host}{port_part}/v1/models", parsed.scheme());
            if !candidates.contains(&v1_models) {
                candidates.push(v1_models);
            }
        }
    }

    let Ok(client) = reqwest::blocking::Client::builder()
        .timeout(Duration::from_millis(550))
        .redirect(Policy::none())
        .build()
    else {
        return;
    };

    for url in candidates {
        if validate_loopback_http_url(&url).is_err() {
            continue;
        }
        let mut req = client.get(&url).header("Accept", "application/json");
        if let Some(tok) = bearer_token.filter(|s| !s.trim().is_empty()) {
            if anthropic_style {
                req = req
                    .header("x-api-key", tok)
                    .header("anthropic-version", "2023-06-01");
            }
            req = req.bearer_auth(tok);
        }
        if let Ok(resp) = req.send() {
            if resp.status().is_success() {
                if let Ok(json_val) = resp.json::<Value>() {
                    let before = models.len();
                    collect_models_from_json_value(&json_val, seen, models);
                    if models.len() > before {
                        break;
                    }
                }
            }
        }
    }
}

fn effort_display_label(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "none" => "None".into(),
        "minimal" => "Minimal".into(),
        "low" => "Low".into(),
        "medium" => "Medium".into(),
        "high" => "High".into(),
        "xhigh" => "Extra High".into(),
        "ultra" => "Ultra".into(),
        "persistent" => "Persistent".into(),
        "max" => "Max".into(),
        other => other.to_string(),
    }
}

fn discover_host_models_in_home(
    home: &std::path::Path,
    backend: &str,
    probe_loopback: bool,
) -> HostModelCatalog {
    let mut seen = std::collections::HashSet::<String>::new();
    let mut models = Vec::<HostModelOption>::new();

    if backend == "codex" {
        let codex_dir = home.join(".codex");
        let cfg = read_codex_host_config(&codex_dir);

        // 1. Custom `model_catalog_json` (configured by Codex or local proxy/middleware gateways).
        if let Some(ref catalog_spec) = cfg.model_catalog_json {
            let catalog_path = {
                let p = std::path::PathBuf::from(catalog_spec);
                if p.is_absolute() {
                    p
                } else {
                    codex_dir.join(p)
                }
            };
            if let Ok(raw) = std::fs::read_to_string(&catalog_path) {
                if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                    collect_models_from_json_value(&val, &mut seen, &mut models);
                }
            }
        }

        // 2. Standard Codex `models_cache.json`.
        if let Ok(raw) = std::fs::read_to_string(codex_dir.join("models_cache.json")) {
            if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                collect_models_from_json_value(&val, &mut seen, &mut models);
            }
        }

        // 3. Optional live probe of configured loopback OpenAI-compatible middleware/proxy endpoints.
        if probe_loopback {
            let mut probed_urls = std::collections::HashSet::<String>::new();
            let mut endpoints = cfg.provider_endpoints.clone();
            if let Some(ref base) = cfg.openai_base_url {
                endpoints.insert(0, (base.clone(), None));
            }
            for (url, token) in endpoints {
                if probed_urls.insert(url.clone()) {
                    probe_loopback_models_endpoint(
                        &url,
                        token.as_deref(),
                        false,
                        &mut seen,
                        &mut models,
                    );
                }
            }
        }

        if let Some(ref def) = cfg.default_model {
            push_unique_model(&mut seen, &mut models, def, def);
        }
        if models.is_empty() {
            push_unique_model(&mut seen, &mut models, "gpt-5.4", "GPT-5.4");
            push_unique_model(&mut seen, &mut models, "gpt-5.3-codex", "GPT-5.3 Codex");
            push_unique_model(&mut seen, &mut models, "o4-mini", "o4-mini");
        }

        let efforts = if !cfg.enabled_efforts.is_empty() {
            let mut seen_eff = std::collections::HashSet::<String>::new();
            cfg.enabled_efforts
                .iter()
                .filter_map(|raw| {
                    let v = raw.trim().to_ascii_lowercase();
                    if v.is_empty() || !seen_eff.insert(v.clone()) {
                        return None;
                    }
                    Some(HostModelOption {
                        label: effort_display_label(&v),
                        value: v,
                    })
                })
                .collect()
        } else {
            vec![
                HostModelOption {
                    value: "low".into(),
                    label: "Low".into(),
                },
                HostModelOption {
                    value: "medium".into(),
                    label: "Medium".into(),
                },
                HostModelOption {
                    value: "high".into(),
                    label: "High".into(),
                },
                HostModelOption {
                    value: "xhigh".into(),
                    label: "Extra High".into(),
                },
            ]
        };

        return HostModelCatalog {
            backend: "codex".to_string(),
            default_model: cfg.default_model,
            models,
            efforts,
        };
    }

    // Claude Code host model discovery from `~/.claude/settings.json` + optional local proxy probe.
    let mut default_model: Option<String> = None;
    let mut anthropic_base_url: Option<String> = None;
    let mut anthropic_token: Option<String> = None;
    if let Ok(raw) = std::fs::read_to_string(home.join(".claude").join("settings.json")) {
        if let Ok(val) = serde_json::from_str::<Value>(&raw) {
            default_model = val
                .get("model")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            if let Some(opts) = val
                .get("modelPicker")
                .and_then(|p| p.get("options"))
                .and_then(Value::as_array)
            {
                for opt in opts {
                    if let Some(m) = opt.get("model").and_then(Value::as_str) {
                        let lbl = opt.get("label").and_then(Value::as_str).unwrap_or(m);
                        push_unique_model(&mut seen, &mut models, m, lbl);
                    }
                }
            }
            if let Some(env_obj) = val.get("env") {
                if let Some(caps) = env_obj
                    .get("CLAUDE_CODE_MODEL_CAPABILITIES")
                    .and_then(Value::as_str)
                {
                    for seg in caps.split(';') {
                        if let Some(mid) = seg.split('=').next() {
                            push_unique_model(&mut seen, &mut models, mid, mid);
                        }
                    }
                }
                for key in [
                    "ANTHROPIC_MODEL",
                    "ANTHROPIC_DEFAULT_SONNET_MODEL",
                    "ANTHROPIC_DEFAULT_OPUS_MODEL",
                    "ANTHROPIC_DEFAULT_HAIKU_MODEL",
                ] {
                    if let Some(m) = env_obj.get(key).and_then(Value::as_str) {
                        push_unique_model(&mut seen, &mut models, m, m);
                    }
                }
                anthropic_base_url = env_obj
                    .get("ANTHROPIC_BASE_URL")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                anthropic_token = env_obj
                    .get("ANTHROPIC_AUTH_TOKEN")
                    .or_else(|| env_obj.get("ANTHROPIC_API_KEY"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
            }
        }
    }
    if probe_loopback {
        if let Some(ref base_url) = anthropic_base_url {
            probe_loopback_models_endpoint(
                base_url,
                anthropic_token.as_deref(),
                true,
                &mut seen,
                &mut models,
            );
        }
    }
    push_unique_model(
        &mut seen,
        &mut models,
        "claude-sonnet-4-6",
        "Claude Sonnet 4.6",
    );
    push_unique_model(&mut seen, &mut models, "claude-opus-4-6", "Claude Opus 4.6");
    push_unique_model(
        &mut seen,
        &mut models,
        "claude-haiku-4-5-20251001",
        "Claude Haiku 4.5",
    );
    push_unique_model(&mut seen, &mut models, "sonnet", "Sonnet");
    push_unique_model(&mut seen, &mut models, "opus", "Opus");
    push_unique_model(&mut seen, &mut models, "haiku", "Haiku");

    HostModelCatalog {
        backend: "claude-code".to_string(),
        default_model,
        models,
        efforts: vec![
            HostModelOption {
                value: "low".into(),
                label: "Low".into(),
            },
            HostModelOption {
                value: "medium".into(),
                label: "Medium".into(),
            },
            HostModelOption {
                value: "high".into(),
                label: "High".into(),
            },
            HostModelOption {
                value: "xhigh".into(),
                label: "Extra High".into(),
            },
            HostModelOption {
                value: "max".into(),
                label: "Max".into(),
            },
        ],
    }
}

#[tauri::command]
pub async fn discover_host_models(backend: Option<String>) -> Result<HostModelCatalog, String> {
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(std::path::PathBuf::from)
        .unwrap_or_default();
    let bk = backend
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("codex")
        .to_string();
    tauri::async_runtime::spawn_blocking(move || discover_host_models_in_home(&home, &bk, true))
        .await
        .map_err(|e| format!("Host model discovery join error: {e}"))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitWorktreeItem {
    pub path: String,
    pub branch: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitProjectInfo {
    pub path: String,
    pub name: String,
    pub is_git: bool,
    pub branch: Option<String>,
    pub branches: Vec<String>,
    pub worktrees: Vec<GitWorktreeItem>,
}

#[tauri::command]
pub async fn pick_project_folder() -> Result<Option<String>, String> {
    dcc_mcp_desktop::project_folder::pick_project_folder().await
}

#[tauri::command]
pub async fn inspect_git_project(dir: String) -> Result<GitProjectInfo, String> {
    let clean_dir = strip_windows_verbatim_prefix(&dir);
    tauri::async_runtime::spawn_blocking(move || {
        let path_buf = std::path::PathBuf::from(&clean_dir);
        let name = path_buf
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or(&clean_dir)
            .to_string();

        let head = hidden_command("git")
            .args(["-C", &clean_dir, "rev-parse", "--abbrev-ref", "HEAD"])
            .output()
            .ok();
        let branch = head
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .filter(|s| !s.is_empty());

        let is_git = branch.is_some();
        let mut branches = Vec::new();
        let mut worktrees = Vec::new();

        if is_git {
            if let Ok(out) = hidden_command("git")
                .args(["-C", &clean_dir, "branch", "--format=%(refname:short)"])
                .output()
            {
                if out.status.success() {
                    for line in String::from_utf8_lossy(&out.stdout).lines() {
                        let b = line.trim();
                        if !b.is_empty() {
                            branches.push(b.to_string());
                        }
                    }
                }
            }
            if let Ok(out) = hidden_command("git")
                .args(["-C", &clean_dir, "worktree", "list", "--porcelain"])
                .output()
            {
                if out.status.success() {
                    let mut cur_path: Option<String> = None;
                    let mut cur_branch: Option<String> = None;
                    for line in String::from_utf8_lossy(&out.stdout).lines() {
                        if let Some(p) = line.strip_prefix("worktree ") {
                            if let Some(prev_p) = cur_path.take() {
                                worktrees.push(GitWorktreeItem {
                                    path: prev_p,
                                    branch: cur_branch.take(),
                                });
                            }
                            cur_path = Some(strip_windows_verbatim_prefix(p));
                        } else if let Some(b) = line.strip_prefix("branch refs/heads/") {
                            cur_branch = Some(b.trim().to_string());
                        }
                    }
                    if let Some(prev_p) = cur_path.take() {
                        worktrees.push(GitWorktreeItem {
                            path: prev_p,
                            branch: cur_branch.take(),
                        });
                    }
                }
            }
        }

        Ok(GitProjectInfo {
            path: clean_dir,
            name,
            is_git,
            branch,
            branches,
            worktrees,
        })
    })
    .await
    .map_err(|e| format!("Git inspect join error: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filters_gateway_sentinel_and_parameterizes_dcc_instances() {
        let payload = json!({
            "instances": [
                {
                    "dcc_type": "__gateway__",
                    "instance_id": "gw-1",
                    "port": 9765
                },
                {
                    "dcc_type": "blender",
                    "instance_id": "blender-51091",
                    "version": "5.1.1",
                    "host": "127.0.0.1",
                    "port": 51091,
                    "pid": 41234,
                    "scene": "hero_asset.blend"
                },
                {
                    "dcc_type": "houdini",
                    "instance_id": "houdini-live",
                    "version": "21.0.440",
                    "host": "127.0.0.1",
                    "port": 8765,
                    "host_pid": 105136,
                    "pid": 105200,
                    "display_name": "Houdini FX 21.0.440",
                    "scene": "WillowReview.hip",
                    "metadata": {
                        "dcc_mcp_instance_type": "gui",
                        "dcc_mcp_role": "per-dcc-sidecar"
                    }
                },
                {
                    "dcc_type": "houdini",
                    "instance_id": "houdini-worker-1",
                    "version": "21.0.440",
                    "host": "127.0.0.1",
                    "port": 18812,
                    "pid": 109001,
                    "parent_pid": 105136,
                    "launch_id": "launch-hou-1",
                    "role": "standalone",
                    "scene": "bake_chunk_01.hip",
                    "metadata": {
                        "dcc_mcp_instance_type": "standalone"
                    }
                },
                {
                    "dcc_type": "houdini",
                    "instance_id": "houdini-stale",
                    "port": 18890,
                    "stale": true
                }
            ]
        });
        let parsed = parse_gateway_instances_payload(&payload);
        assert_eq!(parsed.len(), 3);
        assert_eq!(parsed[0].dcc_app, "blender");
        assert_eq!(parsed[0].name, "Blender 5.1.1");
        assert_eq!(parsed[0].endpoint_url, "http://127.0.0.1:51091/mcp");
        assert_eq!(parsed[0].transport, "mcp");
        assert_eq!(parsed[0].pid, Some(41234));
        assert_eq!(parsed[0].instance_type, "gui");
        assert!(parsed[0].online);
        assert_eq!(parsed[1].dcc_app, "houdini");
        assert_eq!(parsed[1].name, "Houdini FX 21.0.440");
        assert_eq!(parsed[1].pid, Some(105200));
        assert_eq!(parsed[1].host_pid, Some(105136));
        assert_eq!(parsed[1].instance_type, "gui");
        assert_eq!(parsed[2].dcc_app, "houdini");
        assert_eq!(parsed[2].pid, Some(109001));
        assert_eq!(parsed[2].parent_pid, Some(105136));
        assert_eq!(parsed[2].launch_id.as_deref(), Some("launch-hou-1"));
        assert_eq!(parsed[2].instance_type, "standalone");
    }

    #[tokio::test]
    async fn registers_and_deregisters_custom_endpoint_in_gateway_globally() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let captured = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let captured_clone = std::sync::Arc::clone(&captured);
        let server_task = tokio::spawn(async move {
            for _ in 0..2 {
                if let Ok((mut socket, _)) = listener.accept().await {
                    let mut buf = [0u8; 4096];
                    let n = socket.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]).to_string();
                    captured_clone.lock().unwrap().push(req);
                    let body = r#"{"ok":true,"success":true}"#;
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = socket.write_all(resp.as_bytes()).await;
                }
            }
        });

        let ep = LiveDccEndpoint {
            id: stable_custom_instance_id("houdini", "http://127.0.0.1:8765/mcp"),
            name: "Houdini 0.16.2".to_string(),
            dcc_app: "houdini".to_string(),
            version: "0.16.2".to_string(),
            scene: "WillowReview.hip".to_string(),
            protocol: "direct · 127.0.0.1:8765".to_string(),
            port: 8765,
            endpoint_url: "http://127.0.0.1:8765/mcp".to_string(),
            transport: "mcp".to_string(),
            online: true,
            pid: None,
            host_pid: None,
            parent_pid: None,
            launch_id: None,
            instance_type: "gui".to_string(),
            role: None,
            display_name: None,
            source: Some("http".to_string()),
        };

        let gw_base = format!("http://127.0.0.1:{}", addr.port());
        assert!(register_endpoint_in_gateway(&gw_base, &ep).await);
        assert!(deregister_endpoint_in_gateway(&gw_base, &ep.id).await);
        let _ = server_task.await;

        let reqs = captured.lock().unwrap();
        assert_eq!(reqs.len(), 2);
        assert!(reqs[0].starts_with("POST /v1/instances/register HTTP/1.1"));
        assert!(reqs[0].contains("http://127.0.0.1:8765/mcp"));
        assert!(reqs[1].starts_with("POST /v1/instances/deregister HTTP/1.1"));
        assert!(reqs[1].contains(&ep.id));
    }

    #[test]
    fn infers_dcc_app_from_mcp_server_name() {
        assert_eq!(
            infer_dcc_app_from_server_name("dcc-mcp-houdini").as_deref(),
            Some("houdini")
        );
        assert_eq!(
            infer_dcc_app_from_server_name("dcc_mcp_maya").as_deref(),
            Some("maya")
        );
        assert_eq!(infer_dcc_app_from_server_name("dcc-mcp-gateway"), None);
        assert_eq!(infer_dcc_app_from_server_name("dcc-mcp-server"), None);
    }

    #[tokio::test]
    async fn probes_loopback_custom_mcp_endpoint_and_rejects_remote_hosts() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server_task = tokio::spawn(async move {
            if let Ok((mut socket, _)) = listener.accept().await {
                let mut buf = [0u8; 2048];
                let _ = socket.read(&mut buf).await;
                let body = r#"{"jsonrpc":"2.0","id":1,"result":{"serverInfo":{"name":"dcc-mcp-houdini","version":"0.16.2"}}}"#;
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = socket.write_all(resp.as_bytes()).await;
            }
        });

        let live = probe_custom_dcc_endpoint(&CustomDccProbeInput {
            id: None,
            name: None,
            dcc_app: String::new(),
            version: None,
            endpoint_url: format!("http://127.0.0.1:{}/mcp", addr.port()),
            transport: None,
            enabled: Some(true),
        })
        .await
        .expect("custom loopback MCP endpoint should be discovered");

        assert_eq!(live.dcc_app, "houdini");
        assert_eq!(live.version, "0.16.2");
        assert_eq!(live.port, addr.port());
        assert_eq!(live.protocol, format!("direct · 127.0.0.1:{}", addr.port()));
        assert!(live.online);

        let rejected = probe_custom_dcc_endpoint(&CustomDccProbeInput {
            id: None,
            name: None,
            dcc_app: "houdini".to_string(),
            version: None,
            endpoint_url: "http://192.168.1.50:8765/mcp".to_string(),
            transport: None,
            enabled: Some(true),
        })
        .await;
        assert!(rejected.is_none());

        let _ = server_task.await;
    }

    #[test]
    fn dcc_setup_check_binds_only_private_embedded_routes() {
        let origin = "http://127.0.0.1:19324";
        let host = crate::cuemesh_host::CueMeshHostStatus {
            online: true,
            mode: "inproc".into(),
            bind: "127.0.0.1:19324".into(),
            loopback_url: origin.into(),
            port: 19324,
            lan_enabled: false,
            token_required: false,
            web_bundle_hosted: false,
            version: "fixture".into(),
            home_dir: String::new(),
            sse_token: None,
            last_error: None,
        };
        let owned = || Some((origin.to_string(), false, false));
        let request = |origin: &str, operation: &str| {
            serde_json::from_value::<DccSetupCheck>(json!({
                "origin": origin, "operation": operation
            }))
            .unwrap()
        };
        for operation in ["setup-status", "configure-app", "install-adapter"] {
            let proof = dcc_setup_receipt(request(origin, operation), &host, owned()).unwrap();
            assert_eq!(
                json!(proof),
                json!({"origin":origin, "operation":operation, "verified":true})
            );
            for endpoint in [
                None,
                Some((origin.to_string(), true, false)),
                Some((origin.to_string(), false, true)),
                Some(("http://127.0.0.1:19325".to_string(), false, false)),
            ] {
                assert!(dcc_setup_receipt(request(origin, operation), &host, endpoint).is_none());
            }
        }
        for other in [
            "http://localhost:19324",
            "http://127.0.0.1:19325",
            "http://127.0.0.1:19324/",
            "http://127.0.0.1:19324?bridge=other",
            "http://127.0.0.1:19324/r/node",
            "https://example.invalid",
        ] {
            assert!(dcc_setup_receipt(request(other, "install-adapter"), &host, owned()).is_none());
        }
        for field in [
            "online",
            "mode",
            "lan_enabled",
            "token_required",
            "bind",
            "port",
        ] {
            let mut stale = host.clone();
            match field {
                "online" => stale.online = false,
                "mode" => stale.mode = "external".into(),
                "lan_enabled" => stale.lan_enabled = true,
                "token_required" => stale.token_required = true,
                "bind" => stale.bind = "0.0.0.0:19324".into(),
                _ => stale.port = 0,
            }
            assert!(dcc_setup_receipt(request(origin, "configure-app"), &stale, owned()).is_none());
        }
    }

    #[test]
    fn dcc_setup_check_cannot_carry_a_write_or_credentials() {
        let origin = "http://127.0.0.1:19324";
        for extra in ["execute", "headers", "body", "dccPath", "token"] {
            let mut input = json!({"origin":origin, "operation":"install-adapter"});
            input[extra] = json!("unexpected");
            assert!(serde_json::from_value::<DccSetupCheck>(input).is_err());
        }
        for operation in [
            "refresh-scene",
            "install_dcc_adapter",
            "/api/dcc/install-adapter",
        ] {
            let input = json!({"origin":origin, "operation":operation});
            assert!(serde_json::from_value::<DccSetupCheck>(input).is_err());
        }
        // Keep the HTTP transport usable by other modules without a setup flag.
        let _: fn() -> &'static reqwest::Client = workbench_http_client;
        let http = WorkbenchLoopbackHttpResponse {
            status: 405,
            headers: BTreeMap::from([("x-dcc-buddy-setup-check".to_string(), "1".to_string())]),
            body: String::new(),
        };
        assert!(serde_json::from_value::<DccSetupCheck>(json!(http)).is_err());
    }

    #[test]
    fn dcc_setup_check_requires_the_local_main_workbench() {
        let app = Url::parse("http://tauri.localhost/index.html").unwrap();
        assert!(dcc_setup_caller("main", "main", &app, None));
        assert!(!dcc_setup_caller("tray", "main", &app, None));
        assert!(!dcc_setup_caller("main", "pet", &app, None));
        let dev = Url::parse("http://localhost:1420/").unwrap();
        assert!(dcc_setup_caller("main", "main", &dev, Some(&dev)));
        assert!(!dcc_setup_caller("main", "main", &dev, None));
        for uri in [
            "https://example.invalid/",
            "http://localhost:1421/",
            "http://tauri.localhost/r/node",
            "http://tauri.localhost/?cuemesh=other",
            "http://tauri.localhost/?bridge=other",
            "http://tauri.localhost/?mobile=1",
        ] {
            let url = Url::parse(uri).unwrap();
            assert!(!dcc_setup_caller("main", "main", &url, Some(&dev)));
        }
    }

    #[test]
    fn dcc_setup_rejects_redirects_and_changed_final_urls() {
        use reqwest::StatusCode;
        let url = Url::parse("http://127.0.0.1:19324/api/dcc/install-adapter").unwrap();
        assert!(!dcc_setup_redirected(&url, &url, StatusCode::OK));
        assert!(dcc_setup_redirected(
            &url,
            &url,
            StatusCode::TEMPORARY_REDIRECT
        ));
        for other in [
            "http://127.0.0.1:19325/api/dcc/install-adapter",
            "http://127.0.0.1:19324/api/dcc/configure-app",
            "https://studio.invalid/api/dcc/install-adapter",
        ] {
            let final_url = Url::parse(other).unwrap();
            assert!(dcc_setup_redirected(&url, &final_url, StatusCode::OK));
        }
    }

    #[tokio::test]
    async fn workspace_previews_preserve_range_receipts_and_refuse_masked_denials() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let service = tokio::spawn(async move {
            for fixture in [
                "206 Partial Content\r\nContent-Range: bytes 0-2/3\r\nContent-Length: 3\r\n\r\nabc",
                "200 OK\r\nContent-Length: 3\r\n\r\nabc",
                "404 Not Found\r\nWWW-Authenticate: Bearer\r\nContent-Length: 0\r\n\r\n",
            ] {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut buf = [0; 2048];
                assert!(socket.read(&mut buf).await.unwrap() > 0);
                let response = format!("HTTP/1.1 {fixture}");
                socket.write_all(response.as_bytes()).await.unwrap();
            }
        });
        let stream = format!("http://{address}/api/v1/files/stream?path=sample.txt");
        let range = BTreeMap::from([("Range".to_string(), "bytes=0-2".to_string())]);
        let partial = cuemesh_workbench_fetch(stream.clone(), None, Some(range.clone()), None)
            .await
            .unwrap();
        assert_eq!(partial.headers["content-range"], "bytes 0-2/3");
        assert_eq!(partial.headers["content-length"], "3");
        assert_eq!(partial.body, "abc");
        let ignored = cuemesh_workbench_fetch(stream, None, Some(range), None)
            .await
            .unwrap();
        assert_eq!(ignored.status, 200);
        assert!(ignored.body.is_empty());
        let file = format!("http://{address}/api/workspace/file?path=sample.txt");
        let refused = cuemesh_workbench_fetch(file, None, None, None).await;
        assert!(refused.is_err());
        service.await.unwrap();
    }

    #[test]
    fn loopback_url_validator_accepts_loopback_and_rejects_remote_hosts() {
        assert!(validate_loopback_http_url("http://127.0.0.1:7474/api/v1/runtime").is_ok());
        assert!(validate_loopback_http_url("http://[::1]:7474/api/v1/runtime").is_ok());
        assert!(validate_loopback_http_url("http://localhost:9765/health").is_ok());
        assert!(validate_loopback_http_url("https://example.com/api/v1/runtime").is_err());
        assert!(validate_loopback_http_url("http://192.168.1.10:7474/api/v1/runtime").is_err());
        assert!(validate_loopback_http_url("file:///C:/Windows/win.ini").is_err());
    }

    #[test]
    fn strips_windows_verbatim_path_prefixes() {
        assert_eq!(
            strip_windows_verbatim_prefix(r"\\?\F:\github\demo"),
            r"F:\github\demo"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(r"\\?\UNC\server\share\repo"),
            r"\\server\share\repo"
        );
        assert_eq!(
            strip_windows_verbatim_prefix("/home/user/repo"),
            "/home/user/repo"
        );
    }

    #[test]
    fn discovers_codex_and_claude_models_from_synthetic_home() {
        let base =
            std::env::temp_dir().join(format!("dcc-host-models-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let codex_dir = base.join(".codex");
        let claude_dir = base.join(".claude");
        std::fs::create_dir_all(&codex_dir).unwrap();
        std::fs::create_dir_all(&claude_dir).unwrap();
        std::fs::write(
            codex_dir.join("config.toml"),
            concat!(
                "model = \"proxy-frontier-1\"\n",
                "model_catalog_json = \"custom-models.json\"\n",
                "[desktop]\n",
                "enabled-reasoning-efforts = [\"low\", \"medium\", \"high\", \"xhigh\", \"ultra\"]\n",
            ),
        )
        .unwrap();
        std::fs::write(
            codex_dir.join("custom-models.json"),
            r#"{"models":[{"slug":"proxy-frontier-1","display_name":"Proxy Frontier 1","visibility":"list"},{"slug":"proxy-fast-2","display_name":"Proxy Fast 2","visibility":"list"},{"slug":"proxy-hidden","visibility":"hide"}]}"#,
        )
        .unwrap();
        std::fs::write(
            codex_dir.join("models_cache.json"),
            r#"{"models":[{"slug":"gpt-5.4","display_name":"GPT-5.4"},{"slug":"hidden-m","visibility":"hide"}]}"#,
        )
        .unwrap();
        std::fs::write(
            claude_dir.join("settings.json"),
            r#"{"model":"claude-opus-4-6","modelPicker":{"options":[{"model":"claude-opus-4-6","label":"Claude Opus 4.6"}]}}"#,
        )
        .unwrap();

        let codex = discover_host_models_in_home(&base, "codex", false);
        assert_eq!(codex.default_model.as_deref(), Some("proxy-frontier-1"));
        assert_eq!(codex.models.len(), 3);
        assert_eq!(codex.models[0].value, "proxy-frontier-1");
        assert_eq!(codex.models[1].value, "proxy-fast-2");
        assert_eq!(codex.models[2].value, "gpt-5.4");
        assert_eq!(codex.efforts.len(), 5);
        assert_eq!(codex.efforts[4].value, "ultra");

        let claude = discover_host_models_in_home(&base, "claude-code", false);
        assert_eq!(claude.default_model.as_deref(), Some("claude-opus-4-6"));
        assert!(claude.models.iter().any(|m| m.value == "claude-opus-4-6"));

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn library_checks_project_boundaries_and_reports_missing_files() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("project");
        std::fs::create_dir(&root).unwrap();
        let check = |path: &std::path::Path| {
            inspect_library_file(root.to_string_lossy().into(), path.to_string_lossy().into())
        };
        let render = root.join("render.png");
        std::fs::write(&render, b"fixture").unwrap();
        assert!(check(&render).unwrap().ends_with("render.png"));
        assert_eq!(check(&root.join("lost.png")), Err("missing_file"));
        assert_eq!(check(&root), Err("denied"));
        assert_eq!(
            check(&temp.path().join("project-other/file")),
            Err("denied")
        );
        assert_eq!(check(&root.join("../file")), Err("denied"));
        assert_eq!(check(std::path::Path::new("relative")), Err("denied"));
        #[cfg(windows)]
        {
            assert_eq!(check(&root.join("render.png:hidden")), Err("denied"));
            assert_eq!(
                check(std::path::Path::new(r"\\server\share\file")),
                Err("denied")
            );
        }
        #[cfg(unix)]
        {
            let outside = temp.path().join("outside");
            std::fs::write(&outside, b"outside").unwrap();
            std::os::unix::fs::symlink(outside, root.join("link")).unwrap();
            assert_eq!(check(&root.join("link")), Err("denied"));
        }
    }

    #[test]
    fn validates_local_os_paths_and_rejects_control_chars_or_missing() {
        assert!(validate_local_os_path("").is_err());
        assert!(validate_local_os_path("bad\0path").is_err());
        assert!(validate_local_os_path("nonexistent_file_for_test_99999.txt").is_err());
        let tmp = std::env::temp_dir().join(format!("dcc-reveal-test-{}.txt", std::process::id()));
        std::fs::write(&tmp, "ok").unwrap();
        let resolved = validate_local_os_path(&tmp.to_string_lossy()).unwrap();
        assert!(resolved.exists());
        let _ = std::fs::remove_file(&tmp);
    }
}
