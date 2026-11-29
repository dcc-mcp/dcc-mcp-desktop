use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tauri::Wry;
use tauri::{AppHandle, Emitter, Runtime, State};

use crate::agent_workspace::{self, AgentChatRequest, AgentProfile, AgentSessionManager};
use crate::provisioner::{agents, dcc_bridges, marketplace};
use crate::sidecar::{self, SidecarLog, SidecarManager, SidecarStatus};
use crate::tray;

#[derive(Debug, Clone, Serialize)]
pub struct GatewayRuntimeStatus {
    pub sidecar: SidecarStatus,
    pub health: sidecar::GatewayHealth,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum IngressMode {
    #[serde(rename = "cli")]
    Cli,
    #[serde(rename = "mcp")]
    Mcp,
    #[serde(rename = "dual")]
    Dual,
}

#[derive(Debug, Clone, Serialize)]
pub struct ProvisionResult {
    pub agent_id: String,
    pub enabled: bool,
    pub changed_files: Vec<String>,
    pub backup_files: Vec<String>,
    pub message: String,
}

#[tauri::command]
pub async fn get_gateway_status(
    manager: State<'_, Arc<SidecarManager<Wry>>>,
) -> Result<GatewayRuntimeStatus, String> {
    let manager = Arc::clone(manager.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let reachable = sidecar::gateway_is_reachable();
        GatewayRuntimeStatus {
            sidecar: manager.status(),
            health: sidecar::GatewayHealth {
                reachable,
                status: if reachable { "ok" } else { "offline" }.into(),
                version: None,
            },
        }
    })
    .await
    .map_err(|error| format!("Gateway health probe failed to join: {error}"))
}

#[tauri::command]
pub fn get_gateway_logs(manager: State<'_, Arc<SidecarManager<Wry>>>) -> Vec<SidecarLog> {
    manager.logs()
}

#[tauri::command]
pub async fn start_gateway(
    manager: State<'_, Arc<SidecarManager<Wry>>>,
) -> Result<SidecarStatus, String> {
    let manager = Arc::clone(manager.inner());
    tauri::async_runtime::spawn_blocking(move || manager.start())
        .await
        .map_err(|error| format!("Gateway startup task failed to join: {error}"))?
}

#[tauri::command]
pub async fn stop_gateway(
    manager: State<'_, Arc<SidecarManager<Wry>>>,
) -> Result<SidecarStatus, String> {
    let manager = Arc::clone(manager.inner());
    tauri::async_runtime::spawn_blocking(move || manager.stop())
        .await
        .map_err(|error| format!("Gateway shutdown task failed to join: {error}"))
}

#[tauri::command]
pub async fn restart_gateway(
    manager: State<'_, Arc<SidecarManager<Wry>>>,
) -> Result<SidecarStatus, String> {
    let manager = Arc::clone(manager.inner());
    tauri::async_runtime::spawn_blocking(move || manager.restart())
        .await
        .map_err(|error| format!("Gateway restart task failed to join: {error}"))?
}

#[tauri::command]
pub fn switch_gateway_profile(profile_id: String) -> Result<(), String> {
    if profile_id.trim().is_empty() {
        return Err("gateway profile id cannot be empty".to_string());
    }
    Ok(())
}

#[tauri::command]
pub async fn scan_local_agents() -> Result<Vec<agents::DetectedAgent>, String> {
    tauri::async_runtime::spawn_blocking(agents::scan)
        .await
        .map_err(|error| format!("Local Agent scan task failed to join: {error}"))
}

#[tauri::command]
pub fn provision_agent(
    agent_id: String,
    mode: IngressMode,
    enabled: bool,
) -> Result<ProvisionResult, String> {
    let mode = match mode {
        IngressMode::Cli => "cli",
        IngressMode::Mcp => "mcp",
        IngressMode::Dual => "dual",
    };
    let result = agents::provision(&agent_id, mode, enabled)?;
    Ok(ProvisionResult {
        agent_id,
        enabled,
        changed_files: result.changed_files,
        backup_files: result.backup_files,
        message: result.message,
    })
}

#[tauri::command]
pub async fn scan_dcc_installations() -> Result<Vec<dcc_bridges::DetectedDcc>, String> {
    tauri::async_runtime::spawn_blocking(dcc_bridges::scan)
        .await
        .map_err(|error| format!("DCC installation scan failed to join: {error}"))
}

#[tauri::command]
pub async fn install_dcc_bridge(app: AppHandle, dcc_id: String) -> Result<(), String> {
    dcc_bridges::install(&app, &dcc_id).await
}

#[tauri::command]
pub async fn list_marketplace_sources(
    app: AppHandle,
) -> Result<Vec<marketplace::MarketplaceSource>, String> {
    marketplace::list_sources(&app).await
}

#[tauri::command]
pub async fn search_marketplace(
    app: AppHandle,
    query: String,
    source: Option<String>,
) -> Result<marketplace::MarketplaceSearchPage, String> {
    marketplace::search(&app, &query, source.as_deref()).await
}

#[tauri::command]
pub async fn sync_marketplace_source(app: AppHandle, source_id: String) -> Result<(), String> {
    marketplace::sync(&app, &source_id).await
}

#[tauri::command]
pub fn open_main_window<R: Runtime>(
    app: AppHandle<R>,
    route: Option<String>,
) -> Result<(), String> {
    tray::show_main_window(&app);
    if let Some(route) = route {
        app.emit("open-main-route", route)
            .map_err(|error| format!("failed to emit route event: {error}"))?;
    }
    Ok(())
}

#[tauri::command]
pub fn quit_app<R: Runtime>(app: AppHandle<R>) {
    app.exit(0);
}

#[tauri::command]
pub fn list_agent_profiles(
    app: AppHandle<Wry>,
) -> Result<Vec<agent_workspace::AgentProfile>, String> {
    agent_workspace::list_profiles(&app)
}

#[tauri::command]
pub fn save_agent_profile(
    app: AppHandle<Wry>,
    profile: AgentProfile,
) -> Result<Vec<agent_workspace::AgentProfile>, String> {
    agent_workspace::save_profile(&app, profile)
}

#[tauri::command]
pub fn delete_agent_profile(
    state: State<'_, Arc<AgentSessionManager>>,
    app: AppHandle<Wry>,
    profile_id: String,
) -> Result<Vec<agent_workspace::AgentProfile>, String> {
    let result = agent_workspace::delete_profile(&app, profile_id.clone());
    state.close(&profile_id);
    result
}

#[tauri::command]
pub async fn list_agent_skills() -> Result<Vec<agent_workspace::AgentSkill>, String> {
    tauri::async_runtime::spawn_blocking(agent_workspace::list_skills)
        .await
        .map_err(|error| format!("Agent Skill scan failed to join: {error}"))
}

#[tauri::command]
pub async fn run_agent_prompt(
    state: State<'_, Arc<AgentSessionManager>>,
    request: AgentChatRequest,
) -> Result<agent_workspace::AgentChatResponse, String> {
    agent_workspace::run_prompt(Arc::clone(state.inner()), request).await
}

#[tauri::command]
pub fn reset_agent_session(
    state: State<'_, Arc<AgentSessionManager>>,
    profile_id: String,
) -> Result<(), String> {
    if profile_id.trim().is_empty() {
        return Err("agent profile id cannot be empty".to_string());
    }
    state.close(&profile_id);
    Ok(())
}
