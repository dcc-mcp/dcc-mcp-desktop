use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tauri::Wry;
use tauri::{AppHandle, Emitter, Runtime, State};

use crate::agent_workspace::{self, AgentChatRequest, AgentProfile, AgentSessionManager};
use crate::provisioner::{agents, dcc_bridges, marketplace};
use crate::runtime_update::RuntimeUpdateStatus;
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

const CUEMESH_OPEN_LOCATION_EVENT: &str = "cuemesh://open-location";

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum CueMeshSettingsSection {
    Agents,
    Connectors,
    Appearance,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum CueMeshOpenLocation {
    Agent {
        context_id: String,
        main_agent_id: String,
    },
    Conversation {
        context_id: String,
        main_agent_id: String,
        session_id: String,
    },
    Settings {
        context_id: Option<String>,
        section: Option<CueMeshSettingsSection>,
    },
}

fn valid_cuemesh_identifier(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 256
        && value.trim() == value
        && !value.chars().any(char::is_control)
}

impl CueMeshOpenLocation {
    fn validate(&self) -> Result<(), String> {
        let (context_id, agent_id, session_id) = match self {
            Self::Agent {
                context_id,
                main_agent_id,
            } => (Some(context_id), Some(main_agent_id), None),
            Self::Conversation {
                context_id,
                main_agent_id,
                session_id,
            } => (Some(context_id), Some(main_agent_id), Some(session_id)),
            Self::Settings { context_id, .. } => (context_id.as_ref(), None, None),
        };
        if let Some(context_id) = context_id {
            if !valid_cuemesh_identifier(context_id) {
                return Err("invalid CueMesh context id".to_string());
            }
        }
        if let Some(agent_id) = agent_id {
            if !valid_cuemesh_identifier(agent_id) {
                return Err("invalid CueMesh main Agent id".to_string());
            }
        }
        if let Some(session_id) = session_id {
            if !valid_cuemesh_identifier(session_id) {
                return Err("invalid CueMesh session id".to_string());
            }
        }
        Ok(())
    }
}

#[tauri::command]
pub async fn get_gateway_status(
    manager: State<'_, Arc<SidecarManager<Wry>>>,
) -> Result<GatewayRuntimeStatus, String> {
    let manager = Arc::clone(manager.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let inspection = manager.inspect();
        GatewayRuntimeStatus {
            sidecar: inspection.status,
            health: inspection.health,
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
pub async fn install_dcc_bridge(app: AppHandle<Wry>, dcc_id: String) -> Result<(), String> {
    dcc_bridges::install(&app, &dcc_id).await
}

#[tauri::command]
pub async fn install_dcc_software(dcc_id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || dcc_bridges::install_open_source(&dcc_id))
        .await
        .map_err(|error| format!("DCC software installer task failed to join: {error}"))?
}

#[tauri::command]
pub async fn uninstall_dcc_software(dcc_id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || dcc_bridges::uninstall_open_source(&dcc_id))
        .await
        .map_err(|error| format!("DCC software uninstaller task failed to join: {error}"))?
}

#[tauri::command]
pub async fn list_marketplace_sources(
    app: AppHandle<Wry>,
) -> Result<Vec<marketplace::MarketplaceSource>, String> {
    marketplace::list_sources(&app).await
}

#[tauri::command]
pub async fn sync_marketplace_source(app: AppHandle<Wry>, source_id: String) -> Result<(), String> {
    marketplace::sync(&app, &source_id).await
}

#[tauri::command]
pub async fn search_marketplace_skills(
    app: AppHandle<Wry>,
    query: String,
) -> Result<serde_json::Value, String> {
    marketplace::search(&app, &query).await
}

#[tauri::command]
pub async fn list_installed_marketplace_skills(
    app: AppHandle<Wry>,
) -> Result<serde_json::Value, String> {
    marketplace::installed(&app).await
}

#[tauri::command]
pub async fn install_marketplace_skill(
    app: AppHandle<Wry>,
    name: String,
    source: String,
    version: String,
) -> Result<(), String> {
    marketplace::install(&app, &name, &source, &version).await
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
pub fn open_main_cuemesh_location<R: Runtime>(
    app: AppHandle<R>,
    location: CueMeshOpenLocation,
) -> Result<(), String> {
    location.validate()?;
    tray::show_main_window(&app);
    app.emit_to("main", CUEMESH_OPEN_LOCATION_EVENT, location)
        .map_err(|error| format!("failed to emit CueMesh location event: {error}"))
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

#[tauri::command]
pub async fn check_dcc_cua_update(app: AppHandle<Wry>) -> RuntimeUpdateStatus {
    crate::runtime_update::check_dcc_cua(&app).await
}

#[tauri::command]
pub async fn update_dcc_cua(app: AppHandle<Wry>) -> Result<RuntimeUpdateStatus, String> {
    crate::runtime_update::update_dcc_cua(&app).await
}

#[tauri::command]
pub async fn get_component_versions(
    app: AppHandle<Wry>,
) -> Vec<crate::runtime_update::ComponentVersionStatus> {
    crate::runtime_update::component_versions(&app).await
}

#[cfg(test)]
mod cuemesh_quick_panel_tests {
    use super::CueMeshOpenLocation;

    fn conversation(context_id: &str, agent_id: &str, session_id: &str) -> CueMeshOpenLocation {
        CueMeshOpenLocation::Conversation {
            context_id: context_id.to_string(),
            main_agent_id: agent_id.to_string(),
            session_id: session_id.to_string(),
        }
    }

    #[test]
    fn quick_panel_location_accepts_bounded_identifiers() {
        assert!(conversation("context-1", "personal", "session-1")
            .validate()
            .is_ok());
    }

    #[test]
    fn quick_panel_location_rejects_empty_padded_and_control_identifiers() {
        for invalid in ["", " session-1", "session-1 ", "session\n1", "session\0"] {
            assert!(conversation("context-1", "personal", invalid)
                .validate()
                .is_err());
        }
        assert!(conversation("", "personal", "session-1")
            .validate()
            .is_err());
        assert!(conversation("context-1", "", "session-1")
            .validate()
            .is_err());
    }

    #[test]
    fn quick_panel_settings_do_not_require_a_context() {
        let location = CueMeshOpenLocation::Settings {
            context_id: None,
            section: None,
        };
        assert!(location.validate().is_ok());
    }
}
