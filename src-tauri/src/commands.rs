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

fn is_valid_gateway_segment(segment: &str) -> bool {
    !segment.is_empty()
        && segment
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

fn validate_qualified_tool_slug(tool_slug: &str) -> Result<(), String> {
    if tool_slug.is_empty()
        || tool_slug.trim() != tool_slug
        || tool_slug.chars().any(char::is_control)
    {
        return Err(
            "Gateway tool_slug must be a non-empty instance-qualified '<dcc>.<instance>.<tool>' identifier"
                .to_string(),
        );
    }
    let mut parts = tool_slug.split('.');
    let (Some(dcc_type), Some(instance_id), Some(tool_name), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return Err(format!(
            "Bare or malformed gateway tool_slug '{tool_slug}' rejected; expected '<dcc>.<instance>.<tool>'"
        ));
    };
    if !is_valid_gateway_segment(dcc_type)
        || !is_valid_gateway_segment(instance_id)
        || !is_valid_gateway_segment(tool_name)
    {
        return Err(format!(
            "Gateway tool_slug '{tool_slug}' contains invalid characters; expected '<dcc>.<instance>.<tool>'"
        ));
    }
    Ok(())
}

fn validate_gateway_call_envelope(
    tool_slug: &str,
    dcc_type: Option<&str>,
    instance_id: Option<&str>,
    arguments: Option<&serde_json::Value>,
) -> Result<serde_json::Value, String> {
    match (dcc_type, instance_id) {
        (Some(dcc), Some(instance)) => {
            if !is_valid_gateway_segment(dcc) || !is_valid_gateway_segment(instance) {
                return Err(
                    "Direct DCC tool calls require valid non-empty dcc_type and instance_id"
                        .to_string(),
                );
            }
            if !is_valid_gateway_segment(tool_slug) {
                return Err(format!(
                    "Direct DCC tool call rejected invalid tool name '{tool_slug}'"
                ));
            }
        }
        (None, None) => validate_qualified_tool_slug(tool_slug)?,
        _ => {
            return Err("Direct DCC tool calls require both dcc_type and instance_id".to_string());
        }
    }
    match arguments {
        Some(value @ serde_json::Value::Object(_)) => Ok(value.clone()),
        Some(_) => Err(format!(
            "Gateway call for '{tool_slug}' requires arguments to be a JSON object"
        )),
        None => Err(format!(
            "Gateway call for '{tool_slug}' rejected empty wrapper: missing arguments object"
        )),
    }
}

fn extract_tool_input_schema(description: &serde_json::Value) -> Option<&serde_json::Value> {
    description
        .pointer("/tool/inputSchema")
        .or_else(|| description.pointer("/tool/input_schema"))
        .or_else(|| description.pointer("/inputSchema"))
        .filter(|value| !value.is_null())
}

fn value_matches_json_type(value: &serde_json::Value, expected: &str) -> bool {
    match expected {
        "string" => value.is_string(),
        "integer" => value.as_i64().is_some() || value.as_u64().is_some(),
        "number" => value.is_number(),
        "boolean" => value.is_boolean(),
        "array" => value.is_array(),
        "object" => value.is_object(),
        "null" => value.is_null(),
        _ => true,
    }
}

fn validate_value_against_schema(
    field_path: &str,
    schema: &serde_json::Value,
    value: &serde_json::Value,
) -> Result<(), String> {
    if let Some(expected_type) = schema.get("type") {
        let matched = match expected_type {
            serde_json::Value::String(kind) => value_matches_json_type(value, kind),
            serde_json::Value::Array(kinds) => kinds
                .iter()
                .filter_map(serde_json::Value::as_str)
                .any(|kind| value_matches_json_type(value, kind)),
            _ => true,
        };
        if !matched {
            return Err(format!(
                "Argument '{field_path}' does not match schema type {expected_type}"
            ));
        }
    }
    if let Some(allowed) = schema.get("enum").and_then(serde_json::Value::as_array) {
        if !allowed.iter().any(|candidate| candidate == value) {
            return Err(format!(
                "Argument '{field_path}' is not one of the schema-allowed enum values"
            ));
        }
    }
    if let (Some(items_schema), Some(items)) = (schema.get("items"), value.as_array()) {
        for (index, item) in items.iter().enumerate() {
            validate_value_against_schema(&format!("{field_path}[{index}]"), items_schema, item)?;
        }
    }
    Ok(())
}

fn validate_arguments_against_schema(
    tool_slug: &str,
    schema: &serde_json::Value,
    arguments: &serde_json::Value,
) -> Result<(), String> {
    let Some(args) = arguments.as_object() else {
        return Err(format!(
            "Gateway call for '{tool_slug}' requires arguments to be a JSON object"
        ));
    };
    let Some(schema_obj) = schema.as_object() else {
        return Err(format!(
            "Tool '{tool_slug}' returned an invalid non-object inputSchema"
        ));
    };
    if let Some(schema_type) = schema_obj.get("type").and_then(serde_json::Value::as_str) {
        if schema_type != "object" {
            return Err(format!(
                "Tool '{tool_slug}' inputSchema type must be 'object', got '{schema_type}'"
            ));
        }
    }
    if let Some(required) = schema_obj
        .get("required")
        .and_then(serde_json::Value::as_array)
    {
        for key in required.iter().filter_map(serde_json::Value::as_str) {
            if !args.contains_key(key) {
                return Err(format!(
                    "Gateway call for '{tool_slug}' is missing required argument '{key}'"
                ));
            }
        }
    }
    let properties = schema_obj
        .get("properties")
        .and_then(serde_json::Value::as_object);
    if schema_obj
        .get("additionalProperties")
        .and_then(serde_json::Value::as_bool)
        == Some(false)
    {
        for key in args.keys() {
            if properties.is_none_or(|props| !props.contains_key(key)) {
                return Err(format!(
                    "Gateway call for '{tool_slug}' rejected unexpected argument '{key}'"
                ));
            }
        }
    }
    if let Some(props) = properties {
        for (key, value) in args {
            if let Some(prop_schema) = props.get(key) {
                validate_value_against_schema(key, prop_schema, value)?;
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn describe_dcc_tool(
    app: AppHandle<Wry>,
    tool_slug: String,
) -> Result<serde_json::Value, String> {
    validate_qualified_tool_slug(&tool_slug)?;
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
    let validated_args = validate_gateway_call_envelope(
        &tool_slug,
        dcc_type.as_deref(),
        instance_id.as_deref(),
        arguments.as_ref(),
    )?;
    let plane = control_plane_for(&app)?;
    if dcc_type.is_none() && instance_id.is_none() {
        let description = plane
            .describe(tool_slug.clone())
            .await
            .map_err(|error| format!("Failed to describe '{tool_slug}' before call: {error}"))?;
        let schema = extract_tool_input_schema(&description)
            .ok_or_else(|| format!("Tool '{tool_slug}' description is missing inputSchema"))?;
        validate_arguments_against_schema(&tool_slug, schema, &validated_args)?;
    }
    plane
        .call(tool_slug, dcc_type, instance_id, validated_args, meta)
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
    use super::{
        extract_tool_input_schema, validate_arguments_against_schema,
        validate_gateway_call_envelope, validate_qualified_tool_slug, CueMeshOpenLocation,
    };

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

    #[test]
    fn gateway_call_envelope_rejects_bare_and_empty_wrappers() {
        let qualified = "maya.550e8400-e29b-41d4-a716-446655440000.maya_scene__list_objects";
        let short_qualified = "maya.550e8400.maya_scene__list_objects";
        let valid_args = serde_json::json!({ "object_type": "transform" });

        assert!(validate_qualified_tool_slug(qualified).is_ok());
        assert!(validate_qualified_tool_slug(short_qualified).is_ok());
        assert!(validate_gateway_call_envelope(qualified, None, None, Some(&valid_args)).is_ok());
        assert!(validate_gateway_call_envelope(
            "maya_scene__list_objects",
            Some("maya"),
            Some("550e8400"),
            Some(&valid_args),
        )
        .is_ok());

        for bare_slug in [
            "",
            "list_objects",
            "maya_scene__list_objects",
            "maya.list_objects",
            "maya..maya_scene__list_objects",
            ".550e8400.maya_scene__list_objects",
            "maya.550e8400.",
            " maya.550e8400.maya_scene__list_objects",
            "maya.550e8400.maya_scene__list_objects\n",
            "maya.550e8400.extra.tool",
        ] {
            assert!(
                validate_gateway_call_envelope(bare_slug, None, None, Some(&valid_args)).is_err(),
                "expected bare/malformed slug to be rejected: {bare_slug:?}"
            );
        }

        // Missing or non-object arguments must fail instead of defaulting to {}.
        assert!(validate_gateway_call_envelope(qualified, None, None, None).is_err());
        for bad_args in [
            serde_json::json!(null),
            serde_json::json!([]),
            serde_json::json!("transform"),
            serde_json::json!(42),
            serde_json::json!(true),
        ] {
            assert!(
                validate_gateway_call_envelope(qualified, None, None, Some(&bad_args)).is_err(),
                "expected non-object arguments to be rejected: {bad_args}"
            );
        }

        // Half-specified direct call routing must be rejected.
        assert!(validate_gateway_call_envelope(
            "maya_scene__list_objects",
            Some("maya"),
            None,
            Some(&valid_args),
        )
        .is_err());
        assert!(validate_gateway_call_envelope(
            "maya_scene__list_objects",
            None,
            Some("550e8400"),
            Some(&valid_args),
        )
        .is_err());
    }

    #[test]
    fn gateway_call_validates_arguments_against_described_input_schema() {
        let slug = "maya.550e8400.maya_scene__set_selection";
        let description = serde_json::json!({
            "tool": {
                "name": "maya_scene__set_selection",
                "inputSchema": {
                    "type": "object",
                    "required": ["objects"],
                    "additionalProperties": false,
                    "properties": {
                        "objects": {
                            "type": "array",
                            "items": { "type": "string" }
                        },
                        "mode": {
                            "type": "string",
                            "enum": ["replace", "add"]
                        },
                        "limit": {
                            "type": "integer"
                        },
                        "expected_scene_file": {
                            "type": ["string", "null"]
                        }
                    }
                }
            }
        });
        let schema = extract_tool_input_schema(&description).expect("schema should exist");

        assert!(validate_arguments_against_schema(
            slug,
            schema,
            &serde_json::json!({
                "objects": ["|pCube1"],
                "mode": "replace",
                "limit": 1,
                "expected_scene_file": null
            }),
        )
        .is_ok());

        // Empty wrapper fails when required arguments are absent.
        assert!(validate_arguments_against_schema(slug, schema, &serde_json::json!({})).is_err());
        // Wrong item type in array fails.
        assert!(validate_arguments_against_schema(
            slug,
            schema,
            &serde_json::json!({ "objects": [123] }),
        )
        .is_err());
        // Enum mismatch fails.
        assert!(validate_arguments_against_schema(
            slug,
            schema,
            &serde_json::json!({ "objects": ["|pCube1"], "mode": "clear" }),
        )
        .is_err());
        // Integer rejects float.
        assert!(validate_arguments_against_schema(
            slug,
            schema,
            &serde_json::json!({ "objects": ["|pCube1"], "limit": 1.5 }),
        )
        .is_err());
        // Unexpected argument rejected when additionalProperties is false.
        assert!(validate_arguments_against_schema(
            slug,
            schema,
            &serde_json::json!({ "objects": ["|pCube1"], "extra": true }),
        )
        .is_err());
        // Missing schema is rejected by extractor.
        assert!(extract_tool_input_schema(&serde_json::json!({ "tool": {} })).is_none());
    }
}
