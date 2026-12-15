use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Runtime};
use tauri_plugin_shell::ShellExt;

const SIDECAR_PINS: &str = include_str!("../../config/sidecars.json");

#[derive(Debug, Clone, Serialize)]
pub struct RuntimeUpdateStatus {
    pub component: String,
    pub installed_version: Option<String>,
    pub installed_path: Option<String>,
    pub status: String,
    pub update_supported: bool,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ComponentVersionStatus {
    pub id: String,
    pub label: String,
    pub version: Option<String>,
    pub path: Option<String>,
    pub status: String,
    pub managed_by: String,
    pub update_supported: bool,
}

pub async fn component_versions<R: Runtime>(app: &AppHandle<R>) -> Vec<ComponentVersionStatus> {
    let server = sidecar_version(app, "dcc-mcp-server", &["--version"]).await;
    let cli = sidecar_version(app, crate::sidecar::CLI_SIDECAR, &["--version"]).await;
    let buddy = sidecar_version(app, crate::sidecar::BUDDY_SIDECAR, &["--version"]).await;
    let cuemesh = probe_cuemesh_version();
    let cua = check_dcc_cua(app).await;
    let core_release = pinned_release_tag("dcc-mcp-server");
    let embedded_sdk_version = dcc_mcp_gateway::GatewayConfig::default().server_version;
    vec![
        ComponentVersionStatus {
            id: "desktop".to_string(),
            label: "DCC Buddy".to_string(),
            version: Some(env!("CARGO_PKG_VERSION").to_string()),
            path: std::env::current_exe()
                .ok()
                .map(|path| path.to_string_lossy().into_owned()),
            status: "installed".to_string(),
            managed_by: "DCC Buddy updater".to_string(),
            update_supported: true,
        },
        ComponentVersionStatus {
            id: "sdk".to_string(),
            label: "dcc-mcp-sdk (in-process)".to_string(),
            version: Some(embedded_sdk_version),
            path: None,
            status: "ready".to_string(),
            managed_by: "Embedded Rust SDK".to_string(),
            update_supported: false,
        },
        ComponentVersionStatus {
            id: "server".to_string(),
            label: "dcc-mcp Server".to_string(),
            version: server.0,
            path: server.1,
            status: server.2,
            managed_by: "DCC Buddy sidecar release".to_string(),
            update_supported: false,
        },
        ComponentVersionStatus {
            id: "cli".to_string(),
            label: "dccmcp CLI".to_string(),
            version: cli.0,
            path: cli.1,
            status: cli.2,
            managed_by: "DCC Buddy sidecar release".to_string(),
            update_supported: false,
        },
        ComponentVersionStatus {
            id: "agent-buddy-daemon".to_string(),
            label: "DCC Buddy Daemon".to_string(),
            version: buddy.0,
            path: buddy.1,
            status: buddy.2,
            managed_by: "DCC Buddy sidecar release".to_string(),
            update_supported: false,
        },
        ComponentVersionStatus {
            id: "dcc-cua".to_string(),
            label: "DCC-CUA".to_string(),
            version: cua.installed_version,
            path: cua.installed_path,
            status: cua.status,
            managed_by: "dccmcp component manifest".to_string(),
            update_supported: cua.update_supported,
        },
        ComponentVersionStatus {
            id: "cuemesh".to_string(),
            label: "CueMesh Kernel".to_string(),
            version: cuemesh.0,
            path: cuemesh.1,
            status: cuemesh.2,
            managed_by: cuemesh.3,
            update_supported: true,
        },
        ComponentVersionStatus {
            id: "core".to_string(),
            label: "dcc-mcp-core release".to_string(),
            status: if core_release.is_some() {
                "pinned"
            } else {
                "unknown"
            }
            .to_string(),
            version: core_release,
            path: None,
            managed_by: "config/sidecars.json".to_string(),
            update_supported: false,
        },
    ]
}

fn pinned_release_tag(binary: &str) -> Option<String> {
    let pins: Value = serde_json::from_str(SIDECAR_PINS).ok()?;
    let tag = pins["binaries"]
        .as_array()?
        .iter()
        .find(|entry| entry["name"] == binary)?["releaseTag"]
        .as_str()?;
    Some(tag.trim_start_matches('v').to_string())
}

async fn sidecar_version<R: Runtime>(
    app: &AppHandle<R>,
    name: &str,
    args: &[&str],
) -> (Option<String>, Option<String>, String) {
    let output = match app.shell().sidecar(name) {
        Ok(command) => command.args(args).output().await,
        Err(error) => return (None, None, format!("unavailable: {error}")),
    };
    match output {
        Ok(output) if output.status.success() => {
            (first_line(&output.stdout), None, "installed".to_string())
        }
        Ok(output) => (
            None,
            None,
            format!("error: {}", String::from_utf8_lossy(&output.stderr).trim()),
        ),
        Err(error) => (None, None, format!("unavailable: {error}")),
    }
}

fn first_line(bytes: &[u8]) -> Option<String> {
    String::from_utf8_lossy(bytes)
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(ToOwned::to_owned)
}

fn probe_cuemesh_version() -> (Option<String>, Option<String>, String, String) {
    let mut candidates = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join(if cfg!(windows) {
                "cuemesh.exe"
            } else {
                "cuemesh"
            }));
        }
    }
    if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
        candidates.push(
            std::path::PathBuf::from(local_app_data)
                .join("dcc-mcp")
                .join("bin")
                .join(if cfg!(windows) {
                    "cuemesh.exe"
                } else {
                    "cuemesh"
                }),
        );
    }
    if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
        let home_dir = std::path::PathBuf::from(home);
        for sub in [
            home_dir.join(".dcc-mcp").join("bin"),
            home_dir.join(".cargo").join("bin"),
        ] {
            candidates.push(sub.join(if cfg!(windows) {
                "cuemesh.exe"
            } else {
                "cuemesh"
            }));
        }
    }
    if let Some(path_os) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_os) {
            let bin = dir.join(if cfg!(windows) {
                "cuemesh.exe"
            } else {
                "cuemesh"
            });
            if bin.is_file() {
                candidates.push(bin);
                break;
            }
        }
    }
    for cand in candidates {
        if !cand.is_file() {
            continue;
        }
        let mut cmd = std::process::Command::new(&cand);
        cmd.arg("--version");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        if let Ok(out) = cmd.output() {
            if out.status.success() {
                return (
                    first_line(&out.stdout),
                    Some(cand.to_string_lossy().into_owned()),
                    "installed".to_string(),
                    "CueMesh runtime updater".to_string(),
                );
            }
        }
    }
    (
        Some(crate::cuemesh_host::CUEMESH_EMBEDDED_VERSION.to_string()),
        std::env::current_exe()
            .ok()
            .map(|path| path.to_string_lossy().into_owned()),
        "ready".to_string(),
        "Embedded Rust Runtime (in-process)".to_string(),
    )
}

pub async fn check_dcc_cua<R: Runtime>(app: &AppHandle<R>) -> RuntimeUpdateStatus {
    let args = vec![
        "--no-update-maintenance".to_string(),
        "--output".to_string(),
        "json".to_string(),
        "components".to_string(),
        "status".to_string(),
        "dcc-cua".to_string(),
    ];
    match crate::sidecar::run_cli(app, &args).await {
        Ok(output) if output.success => {
            let value = parse_json(output.stdout.as_bytes());
            let cli_status = value
                .as_ref()
                .and_then(|item| item.get("status"))
                .and_then(Value::as_str)
                .unwrap_or("unknown");
            if cli_status == "missing" {
                let bundled = sidecar_version(app, "dcc-cua", &["--version"]).await;
                if let Some(ver_line) = bundled.0 {
                    let clean_ver = ver_line
                        .split_whitespace()
                        .last()
                        .unwrap_or(&ver_line)
                        .to_string();
                    return RuntimeUpdateStatus {
                        component: "dcc-cua".to_string(),
                        installed_version: Some(clean_ver),
                        installed_path: bundled.1,
                        status: "ready".to_string(),
                        update_supported: true,
                        message: "Bundled DCC-CUA sidecar verified and ready.".to_string(),
                    };
                }
            }
            RuntimeUpdateStatus {
                component: "dcc-cua".to_string(),
                installed_version: value
                    .as_ref()
                    .and_then(|item| item.get("version"))
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned),
                installed_path: value
                    .as_ref()
                    .and_then(|item| item.get("path"))
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned),
                status: cli_status.to_string(),
                update_supported: true,
                message:
                    "Official component status checked. Update uses the verified release manifest."
                        .to_string(),
            }
        }
        Ok(output) => RuntimeUpdateStatus {
            component: "dcc-cua".to_string(),
            installed_version: None,
            installed_path: None,
            status: "error".to_string(),
            update_supported: false,
            message: format!("dccmcp component status failed: {}", output.stderr.trim()),
        },
        Err(error) => RuntimeUpdateStatus {
            component: "dcc-cua".to_string(),
            installed_version: None,
            installed_path: None,
            status: "unavailable".to_string(),
            update_supported: false,
            message: format!("dccmcp is unavailable: {error}"),
        },
    }
}

pub async fn update_dcc_cua<R: Runtime>(app: &AppHandle<R>) -> Result<RuntimeUpdateStatus, String> {
    let args = vec![
        "--no-update-maintenance".to_string(),
        "components".to_string(),
        "ensure".to_string(),
        "dcc-cua".to_string(),
        "--yes".to_string(),
    ];
    let output = crate::sidecar::run_cli(app, &args).await?;
    if !output.success {
        return Err(format!("dcc-cua update failed: {}", output.stderr.trim()));
    }
    Ok(check_dcc_cua(app).await)
}

fn parse_json(output: &[u8]) -> Option<Value> {
    let text = String::from_utf8_lossy(output);
    text.lines()
        .rev()
        .find_map(|line| serde_json::from_str::<Value>(line.trim()).ok())
}
