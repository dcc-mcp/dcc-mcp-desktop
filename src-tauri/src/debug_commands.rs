use tauri::Runtime;

use crate::debug_bridge::{self, DebugBridgeStatus};

#[tauri::command]
pub fn debug_bridge_status() -> DebugBridgeStatus {
    debug_bridge::current_status(false)
}

/// Turn the automation endpoint on or off. The policy is read while the webview
/// is created, so the caller is told a restart is required.
#[tauri::command]
pub fn set_debug_bridge(enabled: bool) -> Result<DebugBridgeStatus, String> {
    debug_bridge::set_enabled(enabled)?;
    Ok(debug_bridge::current_status(true))
}

#[tauri::command]
pub fn restart_app<R: Runtime>(app: tauri::AppHandle<R>) {
    app.restart();
}
