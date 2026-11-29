mod agent_workspace;
mod commands;
mod cuemesh;
mod mcp_sandbox;
mod provisioner;
mod sidecar;
mod tray;

use std::sync::Arc;
use tauri::{Manager, PhysicalPosition, PhysicalSize, Size};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
fn run() {
    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
        tray::show_main_window(app);
    }));

    let app = builder
        .plugin(tauri_plugin_shell::init())
        .setup(|app| {
            let manager = Arc::new(sidecar::SidecarManager::new(app.handle().clone()));
            app.manage(manager);
            app.manage(Arc::new(agent_workspace::AgentSessionManager::default()));
            tray::install(app.handle())?;
            if let Some(window) = app.get_webview_window("main") {
                fit_main_window_to_monitor(&window);
                let _ = window.unminimize();
                let _ = window.show();
                tray::track_minimize(&window);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_gateway_status,
            commands::get_gateway_logs,
            commands::start_gateway,
            commands::stop_gateway,
            commands::restart_gateway,
            commands::switch_gateway_profile,
            commands::scan_local_agents,
            commands::provision_agent,
            commands::scan_dcc_installations,
            commands::install_dcc_bridge,
            commands::list_marketplace_sources,
            commands::search_marketplace,
            commands::sync_marketplace_source,
            commands::open_main_window,
            commands::quit_app,
            commands::list_agent_profiles,
            commands::save_agent_profile,
            commands::delete_agent_profile,
            commands::list_agent_skills,
            commands::run_agent_prompt,
            commands::reset_agent_session,
            cuemesh::cuemesh_request,
            cuemesh::cuemesh_discover,
            mcp_sandbox::mcp_app_sandbox,
        ])
        .build(tauri::generate_context!())
        .expect("error while building dcc-mcp-desktop");

    app.run(|app, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            if let Some(manager) = app.try_state::<Arc<sidecar::SidecarManager<tauri::Wry>>>() {
                manager.stop();
            }
            if let Some(sessions) = app.try_state::<Arc<agent_workspace::AgentSessionManager>>() {
                sessions.stop_all();
            }
        }
    });
}

fn fit_main_window_to_monitor<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
    let Ok(Some(monitor)) = window.current_monitor() else {
        return;
    };
    let work_area = monitor.work_area();
    let Ok(current_size) = window.outer_size() else {
        return;
    };
    if current_size.width <= work_area.size.width && current_size.height <= work_area.size.height {
        return;
    }

    let width = current_size
        .width
        .min(work_area.size.width.saturating_sub(32).max(1));
    let height = current_size
        .height
        .min(work_area.size.height.saturating_sub(32).max(1));
    let _ = window.set_size(Size::Physical(PhysicalSize::new(width, height)));
    let x = work_area.position.x + ((work_area.size.width.saturating_sub(width) / 2) as i32);
    let y = work_area.position.y + ((work_area.size.height.saturating_sub(height) / 2) as i32);
    let _ = window.set_position(tauri::Position::Physical(PhysicalPosition::new(x, y)));
}

fn main() {
    run();
}
