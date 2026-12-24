use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tauri::Wry;
use tauri::{AppHandle, Emitter, Manager, Runtime, State};

use crate::agent_install::{AgentInstallPlan, AgentInstallResult};
use crate::agent_workspace::{self, AgentChatRequest, AgentProfile, AgentSessionManager};
use crate::provisioner::{agents, dcc_bridges, marketplace};
use crate::runtime_update::RuntimeUpdateStatus;
use crate::sidecar::{
    self, BuddySidecarManager, BuddySidecarStatus, SidecarLog, SidecarManager, SidecarStatus,
};
use crate::tray;

/// Only the main workbench can publish display defaults. Native Assistant
/// panels cannot invoke this command or modify their execution permissions.
#[tauri::command]
pub async fn sync_assistant_preferences(
    webview: tauri::Webview,
    preferences: serde_json::Value,
) -> Result<(), String> {
    if webview.label() != "main" {
        return Err("Assistant defaults belong to the main workbench".into());
    }
    #[cfg(windows)]
    {
        dcc_mcp_desktop::embedded_assistant::preferences::publish(preferences).await
    }
    #[cfg(not(windows))]
    {
        let _ = preferences;
        Ok(())
    }
}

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
pub async fn get_buddy_status(
    manager: State<'_, Arc<BuddySidecarManager<Wry>>>,
) -> Result<BuddySidecarStatus, String> {
    let manager = Arc::clone(manager.inner());
    tauri::async_runtime::spawn_blocking(move || manager.inspect())
        .await
        .map_err(|error| format!("Buddy status probe failed to join: {error}"))
}

#[tauri::command]
pub async fn ensure_magpie_web(
    manager: State<'_, Arc<crate::magpie::MagpieManager<Wry>>>,
) -> Result<crate::magpie::MagpieWebStatus, String> {
    Ok(Arc::clone(manager.inner()).ensure_web().await)
}

#[tauri::command]
pub fn get_buddy_logs(manager: State<'_, Arc<BuddySidecarManager<Wry>>>) -> Vec<SidecarLog> {
    manager.logs()
}

#[tauri::command]
pub async fn query_buddy_snapshot(
    manager: State<'_, Arc<BuddySidecarManager<Wry>>>,
    session: Option<String>,
) -> Result<agent_buddy_protocol::DaemonSnapshot, String> {
    let manager = Arc::clone(manager.inner());
    tauri::async_runtime::spawn_blocking(move || manager.query_snapshot(session))
        .await
        .map_err(|error| format!("Buddy snapshot query failed to join: {error}"))?
}

#[tauri::command]
pub async fn emit_buddy_daemon_event(
    manager: State<'_, Arc<BuddySidecarManager<Wry>>>,
    event: agent_buddy_protocol::BuddyEvent,
) -> Result<bool, String> {
    let manager = Arc::clone(manager.inner());
    tauri::async_runtime::spawn_blocking(move || manager.emit_daemon_event(event))
        .await
        .map_err(|error| format!("Buddy event emit failed to join: {error}"))?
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
    let profile_path = dcc_mcp_sdk::control_plane::default_profile_path();
    dcc_mcp_sdk::control_plane::set_current_profile(&profile_path, profile_id)
        .map(|_| ())
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn list_gateway_profiles() -> Result<serde_json::Value, String> {
    let profile_path = dcc_mcp_sdk::control_plane::default_profile_path();
    dcc_mcp_sdk::control_plane::list_profiles(&profile_path).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn register_gateway_profile(
    name: String,
    base_url: String,
) -> Result<serde_json::Value, String> {
    let profile_path = dcc_mcp_sdk::control_plane::default_profile_path();
    dcc_mcp_sdk::control_plane::register_profile(&profile_path, name, base_url)
        .map_err(|error| error.to_string())
}

pub(crate) fn active_gateway_endpoint<R: Runtime>(app: &AppHandle<R>) -> Result<String, String> {
    let args = sidecar::GatewayArguments::for_app(app)?;
    let local_url = format!("http://{}:{}", args.host, args.port);
    let profile_path = dcc_mcp_sdk::control_plane::default_profile_path();
    let store = dcc_mcp_sdk::control_plane::GatewayProfileStore::load(&profile_path)
        .map_err(|error| format!("failed to load gateway profiles: {error}"))?;
    let target = store
        .resolve(None, None)
        .map_err(|error| format!("failed to resolve active gateway profile: {error}"))?;
    Ok(target.endpoint_or_default(&local_url).base_url)
}

pub(crate) fn control_plane_for<R: Runtime>(
    app: &AppHandle<R>,
) -> Result<dcc_mcp_sdk::control_plane::DccControlPlane, String> {
    let args = sidecar::GatewayArguments::for_app(app)?;
    let local_url = format!("http://{}:{}", args.host, args.port);
    let profile_path = dcc_mcp_sdk::control_plane::default_profile_path();
    let store = dcc_mcp_sdk::control_plane::GatewayProfileStore::load(&profile_path)
        .map_err(|error| format!("failed to load gateway profiles: {error}"))?;
    let target = store
        .resolve(None, None)
        .map_err(|error| format!("failed to resolve active gateway profile: {error}"))?;
    let endpoint = target.endpoint_or_default(&local_url);
    Ok(dcc_mcp_sdk::control_plane::DccControlPlane::new(
        target,
        endpoint,
        args.registry_dir,
    ))
}

#[tauri::command]
pub async fn list_local_dcc_instances(app: AppHandle<Wry>) -> Result<serde_json::Value, String> {
    let plane = control_plane_for(&app)?;
    plane
        .list_instances()
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn search_dcc_tools(
    app: AppHandle<Wry>,
    request: dcc_mcp_sdk::control_plane::SearchRequest,
) -> Result<serde_json::Value, String> {
    let plane = control_plane_for(&app)?;
    plane
        .search(request)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn describe_dcc_tool(
    app: AppHandle<Wry>,
    tool_slug: String,
) -> Result<serde_json::Value, String> {
    let plane = control_plane_for(&app)?;
    plane
        .describe(tool_slug)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn load_dcc_skill(
    app: AppHandle<Wry>,
    body: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let plane = control_plane_for(&app)?;
    plane
        .load_skill(dcc_mcp_sdk::control_plane::LoadSkillRequest { body })
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn call_dcc_tool(
    app: AppHandle<Wry>,
    tool_slug: String,
    dcc_type: Option<String>,
    instance_id: Option<String>,
    arguments: Option<serde_json::Value>,
    meta: Option<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    let plane = control_plane_for(&app)?;
    plane
        .call(
            tool_slug,
            dcc_type,
            instance_id,
            arguments.unwrap_or_else(|| serde_json::json!({})),
            meta,
        )
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn scan_local_agents() -> Result<Vec<agents::DetectedAgent>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        crate::agent_install::enrich_detected_agents(agents::scan())
    })
    .await
    .map_err(|error| format!("Local Agent scan task failed to join: {error}"))
}

#[tauri::command]
pub async fn list_agent_install_plans() -> Result<Vec<AgentInstallPlan>, String> {
    tauri::async_runtime::spawn_blocking(crate::agent_install::plans)
        .await
        .map_err(|error| format!("Agent install plan query failed to join: {error}"))
}

#[tauri::command]
pub async fn install_agent_via_vx(agent_id: String) -> Result<AgentInstallResult, String> {
    tauri::async_runtime::spawn_blocking(move || crate::agent_install::install(&agent_id))
        .await
        .map_err(|error| format!("Agent installation task failed to join: {error}"))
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
    crate::desktop_lifecycle::perform_graceful_app_exit(&app, 0);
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
    app: AppHandle<Wry>,
    request: AgentChatRequest,
) -> Result<agent_workspace::AgentChatResponse, String> {
    agent_workspace::run_prompt(Arc::clone(state.inner()), app, request).await
}

#[tauri::command]
pub fn respond_agent_permission(
    state: State<'_, Arc<AgentSessionManager>>,
    request_id: String,
    decision: agent_workspace::AcpPermissionDecision,
) -> Result<(), String> {
    state.respond_permission(&request_id, decision)
}

#[tauri::command]
pub async fn cancel_agent_prompt(
    state: State<'_, Arc<AgentSessionManager>>,
    profile_id: String,
) -> Result<bool, String> {
    let manager = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || manager.cancel_turn(&profile_id))
        .await
        .map_err(|error| format!("agent cancel task failed to join: {error}"))?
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

/// Return the declarative local voice runtime manifest as JSON for the UI.
#[tauri::command]
pub fn get_voice_runtime_manifest() -> Result<serde_json::Value, String> {
    let manifest = crate::voice_runtime::load_manifest()?;
    serde_json::to_value(manifest).map_err(|e| format!("failed to serialize manifest: {e}"))
}

/// Install the local voice runtime for the current platform into the app data
/// directory. Downloading and disk I/O run on a blocking thread so the main and
/// WebView event loops are never stalled. Concurrent installs are serialized by
/// the installer; a failure leaves the previous runtime intact and a model step
/// failure is reported in the result rather than aborting a successful install.
#[tauri::command]
pub async fn install_local_voice_runtime(
    app: AppHandle<Wry>,
    variant_id: Option<String>,
    install_model: Option<String>,
) -> Result<crate::voice_runtime::InstallVoiceRuntimeReport, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("failed to resolve app data dir: {e}"))?
        .join("voice-runtimes");
    tauri::async_runtime::spawn_blocking(move || {
        crate::voice_runtime::install_local(&base, variant_id.as_deref(), install_model.as_deref())
    })
    .await
    .map_err(|e| format!("voice runtime install task failed to join: {e}"))?
}

/// Return manifest metadata, installation state, enablement, and bridge health for Settings (#99).
#[tauri::command]
pub async fn get_local_voice_status(
    app: AppHandle<Wry>,
) -> Result<crate::voice_runtime::LocalVoiceStatusSnapshot, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("failed to resolve app data dir: {e}"))?
        .join("voice-runtimes");
    tauri::async_runtime::spawn_blocking(move || crate::voice_runtime::inspect_local_status(&base))
        .await
        .map_err(|e| format!("local voice status task failed to join: {e}"))?
}

/// Enable or disable managed local voice transcription; starts or stops the bridge supervisor.
#[tauri::command]
pub async fn set_local_voice_enabled(
    app: AppHandle<Wry>,
    enabled: bool,
    model_id: Option<String>,
) -> Result<crate::voice_runtime::LocalVoiceStatusSnapshot, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("failed to resolve app data dir: {e}"))?
        .join("voice-runtimes");
    tauri::async_runtime::spawn_blocking(move || {
        let state_path = crate::voice_runtime::state_file_path(&base);
        let mut persisted =
            dcc_mcp_desktop::voice_bridge::VoiceBridgePersistedState::load(&state_path);
        if enabled {
            let (primary, fallback, model, variant) =
                crate::voice_runtime::resolve_installed_paths(&base, model_id.as_deref())?;
            let status_before = crate::voice_runtime::inspect_local_status(&base)?;
            persisted.enabled = true;
            persisted.installed_version = Some(status_before.runtime_version);
            if let Some(m) = model_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or(status_before.selected_model.as_deref())
            {
                persisted.selected_model = Some(m.to_owned());
            }
            persisted.save(&state_path)?;
            if let Err(err) = dcc_mcp_desktop::voice_bridge::VoiceBridgeSupervisor::shared()
                .ensure_started(&primary, fallback.as_deref(), &model, &state_path, &variant)
            {
                persisted.enabled = false;
                let _ = persisted.save(&state_path);
                return Err(err);
            }
        } else {
            persisted.enabled = false;
            persisted.save(&state_path)?;
            dcc_mcp_desktop::voice_bridge::VoiceBridgeSupervisor::shared().stop();
        }
        crate::voice_runtime::inspect_local_status(&base)
    })
    .await
    .map_err(|e| format!("set_local_voice_enabled failed to join: {e}"))?
}

/// Stop the bridge and remove installed local voice runtime & models cleanly.
#[tauri::command]
pub async fn remove_local_voice_runtime(
    app: AppHandle<Wry>,
) -> Result<crate::voice_runtime::LocalVoiceStatusSnapshot, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("failed to resolve app data dir: {e}"))?
        .join("voice-runtimes");
    tauri::async_runtime::spawn_blocking(move || {
        crate::voice_runtime::remove_local_install(&base)?;
        crate::voice_runtime::inspect_local_status(&base)
    })
    .await
    .map_err(|e| format!("remove_local_voice_runtime failed to join: {e}"))?
}

/// Transcribe base64-encoded PCM WAV audio through the authenticated loopback voice bridge.
#[tauri::command]
pub async fn transcribe_local_voice(
    app: AppHandle<Wry>,
    audio_base64: String,
    language: Option<String>,
) -> Result<dcc_mcp_desktop::voice_bridge::BridgeTranscribeResponse, String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let wav_bytes = STANDARD
        .decode(audio_base64.trim())
        .map_err(|e| format!("invalid base64 audio payload: {e}"))?;
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("failed to resolve app data dir: {e}"))?
        .join("voice-runtimes");
    tauri::async_runtime::spawn_blocking(move || {
        let state_path = crate::voice_runtime::state_file_path(&base);
        let persisted = dcc_mcp_desktop::voice_bridge::VoiceBridgePersistedState::load(&state_path);
        if !persisted.enabled {
            return Err("local voice dictation is disabled".to_owned());
        }
        let (primary, fallback, model, variant) = crate::voice_runtime::resolve_installed_paths(
            &base,
            persisted.selected_model.as_deref(),
        )?;
        let supervisor = dcc_mcp_desktop::voice_bridge::VoiceBridgeSupervisor::shared();
        supervisor.ensure_started(&primary, fallback.as_deref(), &model, &state_path, &variant)?;
        supervisor.transcribe_wav(wav_bytes, language.as_deref())
    })
    .await
    .map_err(|e| format!("transcribe_local_voice failed to join: {e}"))?
}

#[tauri::command]
pub async fn check_ecosystem_updates(
    app: AppHandle<Wry>,
    webview: tauri::Webview<Wry>,
    channel: Option<String>,
    on_component: Option<tauri::ipc::JavaScriptChannelId>,
) -> crate::runtime_update::EcosystemUpdateCheckReport {
    let on_component = on_component.map(|callback| callback.channel_on(webview));
    crate::runtime_update::check_ecosystem_updates(&app, channel, on_component).await
}

#[tauri::command]
pub async fn upgrade_ecosystem_component(
    app: AppHandle<Wry>,
    component_id: String,
    channel: Option<String>,
    expected_version: Option<String>,
) -> crate::runtime_update::ComponentUpgradeReport {
    crate::runtime_update::upgrade_ecosystem_component(
        &app,
        &component_id,
        channel,
        expected_version,
    )
    .await
}

/// Return durable delegated and read-only cross-host handoff records (persisted across restarts).
#[tauri::command]
pub fn list_durable_handoffs(
    session_id: Option<String>,
    include_cross_host: Option<bool>,
    limit: Option<usize>,
) -> Result<Vec<dcc_mcp_desktop::handoff_ledger::DurableHandoffRecord>, String> {
    let ledger = dcc_mcp_desktop::handoff_ledger::shared_ledger()?;
    ledger.list(
        session_id.as_deref(),
        include_cross_host.unwrap_or(true),
        limit.unwrap_or(40),
    )
}

/// Persist or update a delegated subagent handoff record in the durable ledger.
#[tauri::command]
pub fn upsert_delegated_handoff(
    input: dcc_mcp_desktop::handoff_ledger::UpsertDelegatedHandoffInput,
) -> Result<dcc_mcp_desktop::handoff_ledger::DurableHandoffRecord, String> {
    let ledger = dcc_mcp_desktop::handoff_ledger::shared_ledger()?;
    ledger.upsert_delegated(input)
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

    #[test]
    fn gateway_profile_commands_persist_and_switch_via_sdk() {
        let temp_file = std::env::temp_dir().join(format!(
            "dcc-desktop-profiles-{}-{}.json",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::remove_file(&temp_file);
        let registered = dcc_mcp_sdk::control_plane::register_profile(
            &temp_file,
            "studio-west".to_string(),
            "https://gateway.studio.example:9765".to_string(),
        )
        .unwrap();
        assert_eq!(registered["registered"], true);

        let switched =
            dcc_mcp_sdk::control_plane::set_current_profile(&temp_file, "studio-west".to_string())
                .unwrap();
        assert_eq!(switched["current"], "studio-west");
        assert_eq!(switched["mode"], "remote");

        let listed = dcc_mcp_sdk::control_plane::list_profiles(&temp_file).unwrap();
        assert_eq!(listed["current"], "studio-west");

        let back_to_local =
            dcc_mcp_sdk::control_plane::set_current_profile(&temp_file, "local".to_string())
                .unwrap();
        assert_eq!(back_to_local["current"], "local");
        assert_eq!(back_to_local["mode"], "local");

        let _ = std::fs::remove_file(&temp_file);
    }
}
