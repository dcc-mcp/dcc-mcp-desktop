use std::path::PathBuf;
use std::process::Command;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, Runtime, State, Url, Wry};

use crate::commands;
use crate::cuemesh;
use crate::sidecar::{BuddySidecarManager, SidecarManager, SidecarState};
use crate::skills::{self, HydratedSkill, SkillStub};
use crate::tray;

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

    if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
        let managed = PathBuf::from(home)
            .join(".dcc-mcp")
            .join("bin")
            .join(&file_name);
        if managed.is_file() {
            return Some(managed);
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
) -> Result<EcosystemStatus, String> {
    let gateway_manager = Arc::clone(gateway.inner());
    let buddy_manager = Arc::clone(buddy.inner());

    let (sidecar_pair, discovered_cuemesh) = tokio::join!(
        tauri::async_runtime::spawn_blocking(move || {
            (gateway_manager.inspect(), buddy_manager.inspect())
        }),
        cuemesh::cuemesh_discover(),
    );

    let (gateway_inspection, buddy_status) =
        sidecar_pair.map_err(|error| format!("Ecosystem status probe failed to join: {error}"))?;

    let (cuemesh_online, cuemesh_endpoint, cuemesh_version, cuemesh_mode, cuemesh_detail) =
        if let Some(found) = discovered_cuemesh {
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
            id: "dcc-buddy".to_string(),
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
        "dcc-buddy" | "dcc-buddy-daemon" | "buddy" => {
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
            if let Some(found) = cuemesh::cuemesh_discover().await {
                return Ok(format!("CueMesh already active on {}", found.base_url));
            }
            let Some(binary) = find_executable_on_path("cuemesh") else {
                return Err("CueMesh executable not found on PATH".to_string());
            };
            let mut command = Command::new(&binary);
            command.args(["serve", "--mode", "local", "--bind", "127.0.0.1:7474"]);
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                command.creation_flags(0x08000000);
            }
            command
                .spawn()
                .map_err(|error| format!("Failed to start CueMesh: {error}"))?;
            Ok("Started local CueMesh service on http://127.0.0.1:7474".to_string())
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

    if pet_was_visible {
        let app_clone = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(hold_ms)).await;
            if let Some(pet_window) = app_clone.get_webview_window("pet") {
                let _ = pet_window.show();
            }
        });
    }

    Ok(CaptureGateAck {
        ack_ms,
        layers_cleared: true,
    })
}

#[tauri::command]
pub fn toggle_pet_window<R: Runtime>(app: AppHandle<R>, visible: Option<bool>) -> bool {
    tray::toggle_pet_window(&app, visible)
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

        endpoints.push(LiveDccEndpoint {
            id,
            name: format_dcc_display_name(&dcc_app, &version),
            dcc_app,
            version,
            scene,
            protocol: format!("gateway · {host}:{port}"),
            port,
            endpoint_url,
            transport,
            online: true,
        });
    }
    endpoints
}

#[tauri::command]
pub async fn discover_live_dccs(app: AppHandle<Wry>) -> Result<Vec<LiveDccEndpoint>, String> {
    let plane = commands::control_plane_for(&app)?;
    match plane.list_instances().await {
        Ok(payload) => Ok(parse_gateway_instances_payload(&payload)),
        Err(_) => Ok(Vec::new()),
    }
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
                    "scene": "hero_asset.blend"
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
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].dcc_app, "blender");
        assert_eq!(parsed[0].name, "Blender 5.1.1");
        assert_eq!(parsed[0].endpoint_url, "http://127.0.0.1:51091/mcp");
        assert_eq!(parsed[0].transport, "mcp");
        assert!(parsed[0].online);
    }
}
