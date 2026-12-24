use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime, Wry};

use crate::provisioner::{dcc_bridges, dcc_catalog};

const CONFIG_FILE: &str = "dcc-setup-config.json";

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct DccSetupConfig {
    #[serde(default)]
    dcc_app_paths: HashMap<String, String>,
    #[serde(default)]
    custom_dcc_endpoints: Vec<CustomDccEndpoint>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CustomDccEndpoint {
    id: String,
    name: String,
    dcc_app: String,
    endpoint_url: String,
    transport: String,
    enabled: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DccSetupStatus {
    ok: bool,
    dcc_id: String,
    display_name: String,
    canonical_dcc_type: String,
    live_online: bool,
    live_instances: Vec<LiveSetupInstance>,
    host_installed: bool,
    configured_executable_path: Option<String>,
    custom_endpoint_url: Option<String>,
    detected_host_paths: Vec<String>,
    official_download_url: Option<String>,
    dccmcp_cli_found: bool,
    dccmcp_version: Option<String>,
    official_adapter: OfficialAdapterSummary,
    control_route: String,
    plan_command: Option<String>,
    execute_command: Option<String>,
    install_steps: Vec<SetupStep>,
    next_steps: Vec<SetupStep>,
    guidance_summary: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct LiveSetupInstance {
    id: String,
    name: String,
    endpoint_url: String,
    scene: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct OfficialAdapterSummary {
    available: bool,
    canonical_dcc_type: String,
    name: Option<String>,
    version: Option<String>,
    description: Option<String>,
    repo_url: Option<String>,
    pip_package: Option<String>,
    instructions_url: Option<String>,
    catalog_install_available: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SetupStep {
    name: String,
    description: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DccAdapterInstallResult {
    ok: bool,
    dcc_id: String,
    canonical_dcc_type: String,
    executed: bool,
    command: String,
    adapter_name: Option<String>,
    adapter_version: Option<String>,
    steps: Vec<SetupStep>,
    output_summary: String,
    instructions_url: Option<String>,
    error: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigureDccSetupRequest {
    pub dcc: String,
    #[serde(default)]
    pub executable_path: Option<String>,
    #[serde(default)]
    pub custom_endpoint_url: Option<String>,
    #[serde(default)]
    pub transport: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallDccAdapterRequest {
    pub dcc: String,
    #[serde(default)]
    pub dcc_path: Option<String>,
    #[serde(default)]
    pub execute: bool,
}

fn config_path<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|error| format!("failed to resolve DCC setup config directory: {error}"))?;
    fs::create_dir_all(&dir)
        .map_err(|error| format!("failed to create DCC setup config directory: {error}"))?;
    Ok(dir.join(CONFIG_FILE))
}

fn read_config<R: Runtime>(app: &AppHandle<R>) -> Result<DccSetupConfig, String> {
    let path = config_path(app)?;
    match fs::read_to_string(path) {
        Ok(raw) => {
            serde_json::from_str(&raw).map_err(|error| format!("invalid DCC setup config: {error}"))
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(DccSetupConfig::default()),
        Err(error) => Err(format!("failed to read DCC setup config: {error}")),
    }
}

fn write_config<R: Runtime>(app: &AppHandle<R>, config: &DccSetupConfig) -> Result<(), String> {
    let path = config_path(app)?;
    let temporary = path.with_extension("json.tmp");
    let bytes = serde_json::to_vec_pretty(config)
        .map_err(|error| format!("failed to serialize DCC setup config: {error}"))?;
    fs::write(&temporary, bytes)
        .map_err(|error| format!("failed to write DCC setup config: {error}"))?;
    fs::rename(&temporary, &path)
        .map_err(|error| format!("failed to commit DCC setup config: {error}"))
}

async fn dccmcp_version<R: Runtime>(app: &AppHandle<R>) -> Option<String> {
    let output = crate::sidecar::run_cli(app, &["--version".to_string()])
        .await
        .ok()?;
    if !output.success {
        return None;
    }
    let value = output.stdout.trim();
    if value.is_empty() {
        None
    } else {
        Some(value.to_string())
    }
}

fn build_status<R: Runtime>(
    app: &AppHandle<R>,
    raw_dcc: &str,
    dccmcp: Option<String>,
) -> Result<DccSetupStatus, String> {
    let catalog = dcc_catalog::load_effective_catalog();
    let entry = catalog
        .resolve(raw_dcc)
        .ok_or_else(|| format!("unsupported DCC id: {raw_dcc}"))?;
    let detected = dcc_bridges::scan_with_catalog(&catalog)
        .into_iter()
        .find(|item| item.id == entry.id);
    let config = read_config(app)?;
    let configured = config.dcc_app_paths.get(&entry.id).cloned();
    let custom_endpoint_url = config
        .custom_dcc_endpoints
        .iter()
        .find(|item| item.dcc_app == entry.id && item.enabled)
        .map(|item| item.endpoint_url.clone());
    let detected_paths = detected
        .as_ref()
        .and_then(|item| item.executable_path.clone())
        .into_iter()
        .collect::<Vec<_>>();
    let adapter = entry.adapter.clone().or_else(|| entry.bridge_skill.clone());
    let available = adapter.is_some();
    let adapter_name = adapter.as_ref().map(|value| format!("dcc-mcp-{value}"));
    let path_argument = configured
        .as_deref()
        .or_else(|| detected_paths.first().map(String::as_str))
        .map(|path| format!(" --dcc-path {}", shell_quote(path)))
        .unwrap_or_default();
    let plan = adapter
        .as_ref()
        .map(|value| format!("dccmcp install --dcc-type {value}{path_argument} --json",));
    let execute = adapter
        .as_ref()
        .map(|value| format!("dccmcp install --dcc-type {value}{path_argument} --execute --json",));
    let host_installed = detected.as_ref().is_some_and(|item| item.installed);
    let bridge_installed = detected.as_ref().is_some_and(|item| item.bridge_installed);
    let route = if available {
        "typed-adapter"
    } else {
        "dcc-cua"
    };

    Ok(DccSetupStatus {
        ok: true,
        dcc_id: entry.id.clone(),
        display_name: entry.display_name().to_string(),
        canonical_dcc_type: adapter.clone().unwrap_or_else(|| entry.id.clone()),
        live_online: false,
        live_instances: Vec::new(),
        host_installed,
        configured_executable_path: configured,
        custom_endpoint_url,
        detected_host_paths: detected_paths,
        official_download_url: None,
        dccmcp_cli_found: dccmcp.is_some(),
        dccmcp_version: dccmcp,
        official_adapter: OfficialAdapterSummary {
            available,
            canonical_dcc_type: adapter.clone().unwrap_or_else(|| entry.id.clone()),
            name: adapter_name,
            version: None,
            description: Some(
                "Official local DCC-MCP adapter discovered from the bundled catalog.".to_string(),
            ),
            repo_url: None,
            pip_package: None,
            instructions_url: None,
            catalog_install_available: available,
        },
        control_route: route.to_string(),
        plan_command: plan,
        execute_command: execute,
        install_steps: vec![
            SetupStep {
                name: "local-preflight".to_string(),
                description: "Read local DCC installation and bundled adapter metadata."
                    .to_string(),
                status: Some("complete".to_string()),
            },
            SetupStep {
                name: "adapter-install".to_string(),
                description: if bridge_installed {
                    "The local adapter is already detected.".to_string()
                } else {
                    "Run the generated plan first, then explicitly authorize execution.".to_string()
                },
                status: Some(
                    if bridge_installed {
                        "complete"
                    } else {
                        "pending"
                    }
                    .to_string(),
                ),
            },
        ],
        next_steps: vec![SetupStep {
            name: "connect".to_string(),
            description: "Launch the DCC and refresh local instances after an authorized install."
                .to_string(),
            status: None,
        }],
        guidance_summary: if host_installed {
            "本机已检测到 DCC。当前使用 DCC Buddy 内置的本地 setup 路由，路径与安装计划只写入本机配置。".to_string()
        } else {
            "本机暂未检测到 DCC 可执行文件。可先填写本机路径保存预检结果，安装计划不会执行任何命令。".to_string()
        },
    })
}

fn shell_quote(value: &str) -> String {
    if cfg!(windows) {
        format!("\"{}\"", value.replace('"', "\\\""))
    } else if value
        .chars()
        .all(|ch| !ch.is_whitespace() && ch != '\'' && ch != '"')
    {
        value.to_string()
    } else {
        format!("'{}'", value.replace('\'', "'\\''"))
    }
}

fn update_custom_endpoint(
    config: &mut DccSetupConfig,
    dcc_app: &str,
    name: &str,
    endpoint_url: Option<&str>,
    transport: Option<String>,
) {
    if let Some(endpoint) = endpoint_url.map(str::trim) {
        config
            .custom_dcc_endpoints
            .retain(|item| item.dcc_app != dcc_app);
        if !endpoint.is_empty() {
            config.custom_dcc_endpoints.push(CustomDccEndpoint {
                id: format!("custom_{dcc_app}"),
                name: name.to_string(),
                dcc_app: dcc_app.to_string(),
                endpoint_url: endpoint.to_string(),
                transport: transport.unwrap_or_else(|| "mcp".to_string()),
                enabled: true,
            });
        }
    }
}

#[tauri::command]
pub async fn inspect_dcc_setup(app: AppHandle<Wry>, dcc: String) -> Result<DccSetupStatus, String> {
    let dccmcp = dccmcp_version(&app).await;
    tauri::async_runtime::spawn_blocking(move || build_status(&app, &dcc, dccmcp))
        .await
        .map_err(|error| format!("DCC setup inspection task failed to join: {error}"))?
}

#[tauri::command]
pub async fn configure_dcc_setup(
    app: AppHandle<Wry>,
    request: ConfigureDccSetupRequest,
) -> Result<DccSetupStatus, String> {
    let dccmcp = dccmcp_version(&app).await;
    tauri::async_runtime::spawn_blocking(move || {
        let catalog = dcc_catalog::load_effective_catalog();
        let entry = catalog
            .resolve(&request.dcc)
            .ok_or_else(|| format!("unsupported DCC id: {}", request.dcc))?;
        let mut config = read_config(&app)?;
        if let Some(path) = request.executable_path.as_deref().map(str::trim) {
            if path.is_empty() {
                config.dcc_app_paths.remove(&entry.id);
            } else {
                config
                    .dcc_app_paths
                    .insert(entry.id.clone(), path.replace('\\', "/"));
            }
        }
        update_custom_endpoint(
            &mut config,
            &entry.id,
            entry.display_name(),
            request.custom_endpoint_url.as_deref(),
            request.transport,
        );
        write_config(&app, &config)?;
        build_status(&app, &entry.id, dccmcp)
    })
    .await
    .map_err(|error| format!("DCC setup configuration task failed to join: {error}"))?
}

#[tauri::command]
pub async fn install_dcc_adapter(
    app: AppHandle<Wry>,
    request: InstallDccAdapterRequest,
) -> Result<DccAdapterInstallResult, String> {
    let dccmcp = dccmcp_version(&app).await;
    let status = tauri::async_runtime::spawn_blocking({
        let app = app.clone();
        let dcc = request.dcc.clone();
        move || build_status(&app, &dcc, dccmcp)
    })
    .await
    .map_err(|error| format!("DCC setup inspection task failed to join: {error}"))??;
    let command = if request.execute {
        status.execute_command.clone()
    } else {
        status.plan_command.clone()
    }
    .ok_or_else(|| format!("no official adapter is configured for {}", status.dcc_id))?;

    let command = if let Some(path) = request
        .dcc_path
        .as_deref()
        .map(str::trim)
        .filter(|p| !p.is_empty())
    {
        format!(
            "dccmcp install --dcc-type {} --dcc-path {}{} --json",
            status.canonical_dcc_type,
            shell_quote(path),
            if request.execute { " --execute" } else { "" },
        )
    } else {
        command
    };

    if !request.execute {
        return Ok(DccAdapterInstallResult {
            ok: true,
            dcc_id: status.dcc_id,
            canonical_dcc_type: status.canonical_dcc_type,
            executed: false,
            command,
            adapter_name: status.official_adapter.name,
            adapter_version: status.official_adapter.version,
            steps: status.install_steps,
            output_summary: "已生成本地安装计划。尚未执行命令，也未修改 DCC 或插件文件。"
                .to_string(),
            instructions_url: status.official_adapter.instructions_url,
            error: None,
        });
    }

    let install_path = request
        .dcc_path
        .as_deref()
        .map(str::trim)
        .filter(|path| !path.is_empty())
        .or(status.configured_executable_path.as_deref());
    let install_target = install_path
        .map(|path| format!("{}@{}", status.dcc_id, path))
        .unwrap_or_else(|| status.dcc_id.clone());
    dcc_bridges::install(&app, &install_target)
        .await
        .map_err(|error| format!("official local DCC adapter install failed: {error}"))?;
    Ok(DccAdapterInstallResult {
        ok: true,
        dcc_id: status.dcc_id,
        canonical_dcc_type: status.canonical_dcc_type,
        executed: true,
        command,
        adapter_name: status.official_adapter.name,
        adapter_version: status.official_adapter.version,
        steps: status.install_steps,
        output_summary: "官方本地适配器安装命令已完成。请刷新 DCC 实例以确认接入状态。".to_string(),
        instructions_url: status.official_adapter.instructions_url,
        error: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shell_quote_preserves_paths_with_spaces() {
        let expected = if cfg!(windows) {
            r#""DCC Host.exe""#.to_string()
        } else {
            "'DCC Host.exe'".to_string()
        };
        assert_eq!(shell_quote("DCC Host.exe"), expected);
    }

    #[test]
    fn shell_quote_escapes_embedded_double_quotes_on_windows() {
        let path = r#"DCC\"Preview".exe"#;
        let expected = if cfg!(windows) {
            format!("\"{}\"", path.replace('"', "\\\""))
        } else {
            format!("'{}'", path.replace('\'', "'\\''"))
        };
        assert_eq!(shell_quote(path), expected);
    }

    #[test]
    fn setup_config_round_trips_custom_endpoint_and_path() {
        let config = DccSetupConfig {
            dcc_app_paths: HashMap::from([(
                String::from("blender"),
                String::from("blender executable.exe"),
            )]),
            custom_dcc_endpoints: vec![CustomDccEndpoint {
                id: String::from("custom_blender"),
                name: String::from("Blender"),
                dcc_app: String::from("blender"),
                endpoint_url: String::from("https://studio.example/mcp"),
                transport: String::from("mcp"),
                enabled: true,
            }],
        };
        let encoded = serde_json::to_string(&config).unwrap();
        let decoded: DccSetupConfig = serde_json::from_str(&encoded).unwrap();
        assert_eq!(decoded.dcc_app_paths, config.dcc_app_paths);
        assert_eq!(
            decoded.custom_dcc_endpoints[0].endpoint_url,
            "https://studio.example/mcp"
        );
    }

    #[test]
    fn omitted_custom_endpoint_keeps_existing_endpoint() {
        let mut config = DccSetupConfig {
            custom_dcc_endpoints: vec![CustomDccEndpoint {
                id: String::from("custom_blender"),
                name: String::from("Blender"),
                dcc_app: String::from("blender"),
                endpoint_url: String::from("https://studio.example/mcp"),
                transport: String::from("mcp"),
                enabled: true,
            }],
            ..DccSetupConfig::default()
        };
        update_custom_endpoint(&mut config, "blender", "Blender", None, None);
        assert_eq!(
            config.custom_dcc_endpoints[0].endpoint_url,
            "https://studio.example/mcp"
        );
    }
}
