#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod agent_workspace;
mod app_updater;
mod browser_webview;
mod commands;
mod computer_control;
mod cuemesh;
mod cuemesh_host;
mod dcc_viewport;
mod debug_bridge;
mod debug_commands;
mod desktop_lifecycle;
mod feed_engine;
mod lan_diagnostics;
mod live_call;
mod live_call_commands;
mod provisioner;
mod runtime_update;
mod script_automation;
mod sidecar;
mod skill_exports;
mod skills;
mod tray;
mod voice;
mod webview_permissions;
mod window_frame;
mod workbench_bridge;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, RunEvent, WindowEvent, Wry};

#[derive(Default)]
struct StartupRevealState {
    revealed: Arc<AtomicBool>,
}

fn reveal_main_window_once(revealed: &AtomicBool, app: &AppHandle<Wry>) {
    if revealed.swap(true, Ordering::SeqCst) {
        return;
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
    if let Some(splash) = app.get_webview_window("splashscreen") {
        let _ = splash.close();
    }
    let app_for_browser = app.clone();
    tauri::async_runtime::spawn(async move {
        browser_webview::warm_up_embedded_browser(app_for_browser).await;
    });
}

#[tauri::command]
fn complete_startup(app: AppHandle<Wry>, state: tauri::State<'_, StartupRevealState>) {
    reveal_main_window_once(&state.revealed, &app);
}

fn start_gateway_in_background<R: tauri::Runtime>(
    manager: Arc<sidecar::SidecarManager<R>>,
) -> tauri::async_runtime::JoinHandle<Result<sidecar::SidecarStatus, String>> {
    tauri::async_runtime::spawn_blocking(move || manager.start())
}

fn start_buddy_in_background<R: tauri::Runtime>(
    manager: Arc<sidecar::BuddySidecarManager<R>>,
    lifecycle: Arc<desktop_lifecycle::DesktopLifecycleState>,
) -> tauri::async_runtime::JoinHandle<Result<sidecar::BuddySidecarStatus, String>> {
    tauri::async_runtime::spawn_blocking(move || {
        let res = manager.start_or_adopt();
        if let Ok(ref st) = res {
            let owned = !st.adopted && st.mode == "bundled";
            lifecycle.register_sidecar(sidecar::BUDDY_SIDECAR, "", st.pid, owned);
        }
        res
    })
}

fn start_cuemesh_in_background<R: tauri::Runtime>(
    manager: Arc<cuemesh_host::CueMeshHostManager<R>>,
) -> tauri::async_runtime::JoinHandle<Result<cuemesh_host::CueMeshHostStatus, String>> {
    tauri::async_runtime::spawn(async move { manager.start_or_adopt().await })
}

#[cfg(windows)]
fn start_portable_launcher() -> Result<bool, String> {
    use std::os::windows::process::CommandExt;
    if std::env::var_os("DCC_MCP_DESKTOP_CUEMESH_TOKEN").is_some() {
        return Ok(false);
    }
    let executable = std::env::current_exe().map_err(|error| error.to_string())?;
    let Some(directory) = executable.parent() else {
        return Ok(false);
    };
    let launcher = directory.join("start-preview.ps1");
    if !launcher.is_file() || !directory.join("cuemesh.exe").is_file() {
        return Ok(false);
    }
    std::process::Command::new("powershell.exe")
        .args([
            "-NoLogo",
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
        ])
        .arg(launcher)
        .current_dir(directory)
        .creation_flags(0x08000000)
        .spawn()
        .map_err(|error| format!("Unable to start the desktop launcher: {error}"))?;
    Ok(true)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
fn run() {
    #[cfg(windows)]
    if start_portable_launcher().unwrap_or(false) {
        return;
    }
    window_frame::configure_debug_cdp();
    let _ = window_frame::ensure_windows_headless_console();
    let lifecycle_state = match desktop_lifecycle::bootstrap_single_instance() {
        desktop_lifecycle::SingleInstanceBootstrap::Primary(state) => state,
        desktop_lifecycle::SingleInstanceBootstrap::DelegatedToRunningPeer => return,
    };

    let builder = tauri::Builder::default();

    let was_minimized = Arc::new(AtomicBool::new(false));
    let was_minimized_for_events = Arc::clone(&was_minimized);

    let app = builder
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .on_window_event(move |window, event| {
            if window.label() == "main" {
                match event {
                    WindowEvent::Resized(size) => {
                        if size.width == 0 || size.height == 0 {
                            was_minimized_for_events.store(true, Ordering::SeqCst);
                        } else if was_minimized_for_events.swap(false, Ordering::SeqCst) {
                            if let Some(ww) = window.app_handle().get_webview_window("main") {
                                window_frame::refresh_webview2_after_restore(&ww);
                            }
                        }
                    }
                    WindowEvent::Focused(true) => {
                        if was_minimized_for_events.swap(false, Ordering::SeqCst)
                            || !window.is_minimized().unwrap_or(true)
                        {
                            if let Some(ww) = window.app_handle().get_webview_window("main") {
                                window_frame::refresh_webview2_after_restore(&ww);
                            }
                        }
                    }
                    WindowEvent::CloseRequested { api, .. } => {
                        if desktop_lifecycle::is_exiting(window.app_handle()) {
                            return;
                        }
                        api.prevent_close();
                        window.state::<Arc<voice::VoiceManager>>().stop_all();
                        // If the main window is visible, notify the frontend so the user's
                        // close preference ('ask' | 'minimize_to_tray' | 'quit_app') is honored;
                        // if already hidden or frontend is unreachable, hide to tray safely.
                        if window.is_visible().unwrap_or(false) {
                            if window.emit("desktop://close-requested", ()).is_err() {
                                let _ = window.hide();
                            }
                        } else {
                            let _ = window.hide();
                        }
                    }
                    _ => {}
                }
            }
        })
        .setup(move |app| {
            app.manage(Arc::clone(&lifecycle_state));
            desktop_lifecycle::attach_app_handle(app.handle(), &lifecycle_state);

            let script_runtime =
                script_automation::ScriptAutomationRuntime::new(app.handle().clone());
            app.manage(Arc::clone(&script_runtime));
            let _script_scheduler = script_runtime.start_scheduler();

            let manager = Arc::new(sidecar::SidecarManager::new(app.handle().clone()));
            app.manage(Arc::clone(&manager));
            manager.ensure_guardian();
            let lifecycle_for_gw = Arc::clone(&lifecycle_state);
            let gw_task = start_gateway_in_background(manager);
            let _initial_start = tauri::async_runtime::spawn(async move {
                if let Ok(Ok(ref st)) = gw_task.await {
                    let owned = st.mode != "external" && st.mode != "stopped";
                    lifecycle_for_gw.register_sidecar("dcc-mcp-gateway", "", st.pid, owned);
                }
            });

            let buddy_manager = Arc::new(sidecar::BuddySidecarManager::new(app.handle().clone()));
            app.manage(Arc::clone(&buddy_manager));
            let _initial_buddy =
                start_buddy_in_background(buddy_manager, Arc::clone(&lifecycle_state));

            let cuemesh_manager =
                Arc::new(cuemesh_host::CueMeshHostManager::new(app.handle().clone()));
            app.manage(Arc::clone(&cuemesh_manager));
            let _initial_cuemesh = start_cuemesh_in_background(cuemesh_manager);
            app.manage(Arc::new(agent_workspace::AgentSessionManager::default()));
            app.manage(browser_webview::EmbeddedBrowserState::default());
            let startup_reveal = StartupRevealState::default();
            let reveal_flag = Arc::clone(&startup_reveal.revealed);
            let app_for_watchdog = app.handle().clone();
            app.manage(startup_reveal);
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(6000));
                reveal_main_window_once(&reveal_flag, &app_for_watchdog);
            });
            app.manage(Arc::new(voice::VoiceManager::default()));
            app.manage(live_call::LiveCallState::default());
            debug_bridge::ensure_development_default();
            tray::install(app.handle())?;
            if let Some(window) = app.get_webview_window("main") {
                webview_permissions::install(&window);
                window_frame::install_windows_maximize_fix(&window);
                window_frame::fit_main_window_to_monitor(&window);
            }
            if let Some(tray_win) = app.get_webview_window("tray") {
                webview_permissions::install(&tray_win);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_gateway_status,
            commands::get_gateway_logs,
            commands::get_buddy_status,
            commands::get_buddy_logs,
            commands::query_buddy_snapshot,
            commands::start_gateway,
            commands::stop_gateway,
            commands::restart_gateway,
            commands::switch_gateway_profile,
            commands::list_gateway_profiles,
            commands::register_gateway_profile,
            commands::list_local_dcc_instances,
            commands::search_dcc_tools,
            commands::describe_dcc_tool,
            commands::load_dcc_skill,
            commands::call_dcc_tool,
            commands::scan_local_agents,
            commands::provision_agent,
            commands::scan_dcc_installations,
            commands::install_dcc_bridge,
            commands::install_dcc_software,
            commands::uninstall_dcc_software,
            commands::list_marketplace_sources,
            commands::sync_marketplace_source,
            commands::search_marketplace_skills,
            commands::list_installed_marketplace_skills,
            commands::install_marketplace_skill,
            commands::open_main_window,
            commands::open_main_cuemesh_location,
            commands::quit_app,
            commands::list_agent_profiles,
            commands::save_agent_profile,
            commands::delete_agent_profile,
            commands::list_agent_skills,
            commands::run_agent_prompt,
            commands::reset_agent_session,
            cuemesh::cuemesh_request,
            cuemesh::cuemesh_discover,
            cuemesh_host::get_cuemesh_host_status,
            cuemesh_host::set_cuemesh_lan_access,
            lan_diagnostics::diagnose_lan_access,
            cuemesh::open_workbuddy_consent,
            cuemesh::workbuddy_http_auth_action_status,
            cuemesh::open_workbuddy_http_auth_action,
            skill_exports::export_agent_skill,
            computer_control::computer_control_get_settings,
            computer_control::computer_control_save_settings,
            computer_control::computer_control_list_apps,
            computer_control::computer_control_browser_status,
            computer_control::computer_control_install_browser_host,
            commands::check_dcc_cua_update,
            commands::update_dcc_cua,
            commands::get_component_versions,
            app_updater::check_desktop_app_update,
            app_updater::install_desktop_app_update,
            app_updater::prepare_for_desktop_update,
            browser_webview::sync_embedded_browser,
            browser_webview::prefetch_embedded_browser,
            browser_webview::embedded_browser_action,
            browser_webview::clear_embedded_browser_data,
            browser_webview::get_browser_auth_status,
            dcc_viewport::capture_dcc_live_frame,
            dcc_viewport::snap_dcc_window,
            dcc_viewport::send_dcc_viewport_input,
            complete_startup,
            browser_webview::launch_shared_cdp_browser,
            workbench_bridge::get_ecosystem_status,
            workbench_bridge::start_ecosystem_service,
            workbench_bridge::list_progressive_skills,
            workbench_bridge::hydrate_skill,
            workbench_bridge::emit_buddy_event,
            workbench_bridge::trigger_p0_capture_gate,
            workbench_bridge::toggle_pet_window,
            workbench_bridge::discover_live_dccs,
            workbench_bridge::open_external_url,
            workbench_bridge::cuemesh_workbench_fetch,
            workbench_bridge::discover_host_models,
            workbench_bridge::pick_project_folder,
            workbench_bridge::inspect_git_project,
            voice::start_native_voice,
            voice::finish_native_voice,
            voice::cancel_native_voice,
            voice::stop_native_voice,
            live_call_commands::live_call_start,
            live_call_commands::live_call_speak,
            live_call_commands::live_call_stop,
            live_call_commands::live_call_capabilities,
            debug_commands::debug_bridge_status,
            debug_commands::set_debug_bridge,
            debug_commands::restart_app,
            feed_engine::get_feed,
            feed_engine::refresh_feed,
            feed_engine::update_feed_preferences,
            feed_engine::toggle_feed_like,
            feed_engine::list_bot_bindings,
            feed_engine::save_bot_binding,
            feed_engine::delete_bot_binding,
            feed_engine::dispatch_feed_to_channels,
            script_automation::script_automation_list,
            script_automation::script_automation_upsert,
            script_automation::script_automation_delete,
            script_automation::script_automation_set_enabled,
            script_automation::script_automation_run_now,
            script_automation::script_automation_logs,
        ])
        .build(tauri::generate_context!())
        .expect("error while building dcc-mcp-desktop");

    app.run(|app, event| {
        if matches!(event, RunEvent::Exit) {
            if let Some(runtime) =
                app.try_state::<Arc<script_automation::ScriptAutomationRuntime>>()
            {
                runtime.shutdown();
            }
            desktop_lifecycle::shutdown_all_subsystems(app, sidecarkit::ShutdownReason::AdminStop);
        }
    });
}

fn main() {
    run();
}

#[cfg(test)]
mod startup_lifecycle_tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::{Ipv4Addr, TcpListener, TcpStream};
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::mpsc::{self, Receiver};
    use std::sync::Mutex;
    use std::thread::{self, JoinHandle};
    use std::time::Duration;

    static ENV_LOCK: Mutex<()> = Mutex::new(());
    const INSTANCE_ID: &str = "desktop-startup-lifecycle-fixture";

    struct FakeGateway {
        port: u16,
        seen: Receiver<()>,
        stop: Arc<AtomicBool>,
        server: Option<JoinHandle<()>>,
    }

    impl FakeGateway {
        fn start(response_delay: Duration) -> Self {
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
            listener.set_nonblocking(true).unwrap();
            let port = listener.local_addr().unwrap().port();
            let (seen_tx, seen) = mpsc::channel();
            let stop = Arc::new(AtomicBool::new(false));
            let server_stop = Arc::clone(&stop);
            let server = thread::spawn(move || {
                while !server_stop.load(Ordering::Acquire) {
                    let (mut stream, _) = match listener.accept() {
                        Ok(connection) => connection,
                        Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                            thread::sleep(Duration::from_millis(2));
                            continue;
                        }
                        Err(error) => panic!("fake gateway accept failed: {error}"),
                    };
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
                    let mut request = [0_u8; 4096];
                    let Ok(read) = stream.read(&mut request) else {
                        continue;
                    };
                    if read == 0 {
                        continue;
                    }
                    let _ = seen_tx.send(());
                    thread::sleep(response_delay);
                    let body = serde_json::json!({
                        "ok": true,
                        "service": "dcc-mcp-gateway",
                        "version": "test",
                        "gateway": {
                            "current": {
                                "name": "startup-lifecycle-fixture",
                                "pid": 42,
                                "host": "127.0.0.1",
                                "port": port,
                                "instance_id": INSTANCE_ID
                            }
                        }
                    })
                    .to_string();
                    let response = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = stream.write_all(response.as_bytes());
                }
            });
            Self {
                port,
                seen,
                stop,
                server: Some(server),
            }
        }

        fn wait_until_requested(&self) {
            self.seen
                .recv_timeout(Duration::from_secs(2))
                .expect("gateway start never reached the fixture");
        }
    }

    impl Drop for FakeGateway {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::Release);
            let _ = TcpStream::connect_timeout(
                &(Ipv4Addr::LOCALHOST, self.port).into(),
                Duration::from_millis(100),
            );
            if let Some(server) = self.server.take() {
                let _ = server.join();
            }
        }
    }

    struct EnvVarGuard {
        key: &'static str,
        previous: Option<std::ffi::OsString>,
    }

    impl EnvVarGuard {
        fn set(key: &'static str, value: impl AsRef<std::ffi::OsStr>) -> Self {
            let previous = std::env::var_os(key);
            // SAFETY: lifecycle tests hold ENV_LOCK and restore both variables on drop.
            unsafe { std::env::set_var(key, value) };
            Self { key, previous }
        }
    }

    impl Drop for EnvVarGuard {
        fn drop(&mut self) {
            // SAFETY: lifecycle tests hold ENV_LOCK and restore both variables on drop.
            unsafe {
                match self.previous.take() {
                    Some(value) => std::env::set_var(self.key, value),
                    None => std::env::remove_var(self.key),
                }
            }
        }
    }

    struct LifecycleFixture {
        _env_lock: std::sync::MutexGuard<'static, ()>,
        _port: EnvVarGuard,
        _registry: EnvVarGuard,
        registry_dir: PathBuf,
        gateway: FakeGateway,
        app: tauri::App<tauri::test::MockRuntime>,
    }

    impl LifecycleFixture {
        fn new(response_delay: Duration) -> Self {
            let env_lock = ENV_LOCK.lock().unwrap_or_else(|error| error.into_inner());
            let gateway = FakeGateway::start(response_delay);
            let registry_dir = std::env::temp_dir().join(format!(
                "dcc-desktop-startup-lifecycle-{}-{}",
                std::process::id(),
                gateway.port
            ));
            let _ = std::fs::remove_dir_all(&registry_dir);
            std::fs::create_dir_all(&registry_dir).unwrap();
            std::fs::write(
                registry_dir.join("services.json"),
                serde_json::json!([{
                    "dcc_type": "__gateway__",
                    "instance_id": INSTANCE_ID,
                    "port": gateway.port,
                    "pid": 42
                }])
                .to_string(),
            )
            .unwrap();
            let port = EnvVarGuard::set(sidecar::GATEWAY_PORT_ENV, gateway.port.to_string());
            let registry = EnvVarGuard::set("DCC_MCP_REGISTRY_DIR", &registry_dir);
            Self {
                _env_lock: env_lock,
                _port: port,
                _registry: registry,
                registry_dir,
                gateway,
                app: tauri::test::mock_app(),
            }
        }

        fn manager(&self) -> Arc<sidecar::SidecarManager<tauri::test::MockRuntime>> {
            Arc::new(sidecar::SidecarManager::new(self.app.handle().clone()))
        }
    }

    impl Drop for LifecycleFixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.registry_dir);
        }
    }

    #[test]
    fn repeated_background_start_reuses_the_active_gateway() {
        let fixture = LifecycleFixture::new(Duration::ZERO);
        let manager = fixture.manager();

        let first =
            tauri::async_runtime::block_on(start_gateway_in_background(Arc::clone(&manager)))
                .expect("first background task panicked")
                .expect("first background start failed");
        let second =
            tauri::async_runtime::block_on(start_gateway_in_background(Arc::clone(&manager)))
                .expect("second background task panicked")
                .expect("repeated background start failed");

        assert_eq!(first.state, sidecar::SidecarState::Running);
        assert_eq!(second.state, sidecar::SidecarState::Running);
        assert_eq!(second.mode, "external");
        assert_eq!(manager.shutdown().state, sidecar::SidecarState::Stopped);
    }

    #[test]
    fn shutdown_wins_while_start_is_observing_and_blocks_later_starts() {
        let fixture = LifecycleFixture::new(Duration::from_millis(500));
        let manager = fixture.manager();
        let first_start = start_gateway_in_background(Arc::clone(&manager));
        fixture.gateway.wait_until_requested();

        let shutdown_manager = Arc::clone(&manager);
        let shutdown = thread::spawn(move || shutdown_manager.shutdown());
        thread::sleep(Duration::from_millis(50));

        let first_status = tauri::async_runtime::block_on(first_start)
            .expect("initial background task panicked")
            .expect("initial background start failed");
        let shutdown_status = shutdown.join().expect("shutdown task panicked");
        let later_start = manager.start().expect_err("start succeeded after shutdown");

        assert_eq!(first_status.state, sidecar::SidecarState::Running);
        assert_eq!(shutdown_status.state, sidecar::SidecarState::Stopped);
        assert_eq!(later_start, "Desktop is shutting down");
    }

    #[test]
    fn starts_restarts_and_stops_inproc_gateway_without_spawning_sidecar() {
        let _env_lock = ENV_LOCK.lock().unwrap_or_else(|error| error.into_inner());
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);

        let registry_dir = std::env::temp_dir().join(format!(
            "dcc-desktop-inproc-gateway-{}-{port}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&registry_dir);
        std::fs::create_dir_all(&registry_dir).unwrap();

        let _port = EnvVarGuard::set(sidecar::GATEWAY_PORT_ENV, port.to_string());
        let _mode = EnvVarGuard::set(sidecar::GATEWAY_MODE_ENV, "inproc");
        let _database = EnvVarGuard::set(
            "DCC_MCP_GATEWAY_ADMIN_DB",
            registry_dir.join("gateway-admin.sqlite"),
        );
        let _registry = EnvVarGuard::set("DCC_MCP_REGISTRY_DIR", &registry_dir);
        let _remote_port = EnvVarGuard::set("DCC_MCP_REMOTE_PORT", "0");

        let app = tauri::test::mock_app();
        let manager = Arc::new(sidecar::SidecarManager::new(app.handle().clone()));

        let started =
            tauri::async_runtime::block_on(start_gateway_in_background(Arc::clone(&manager)))
                .expect("background task panicked")
                .expect("in-process gateway failed to start");
        assert_eq!(started.state, sidecar::SidecarState::Running);
        assert_eq!(started.mode, "inproc");
        assert_eq!(started.binary, sidecar::INPROC_GATEWAY_BINARY);
        assert_eq!(started.pid, Some(std::process::id()));

        let inspection = manager.inspect();
        assert!(
            inspection.health.verified,
            "in-process gateway identity and FileRegistry sentinel must agree: {:?}",
            inspection
        );

        let restarted = manager
            .restart()
            .expect("in-process gateway restart failed");
        assert_eq!(restarted.state, sidecar::SidecarState::Running);
        assert_eq!(restarted.mode, "inproc");

        let stopped = manager.shutdown();
        assert_eq!(stopped.state, sidecar::SidecarState::Stopped);

        let address = (Ipv4Addr::LOCALHOST, port).into();
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while TcpStream::connect_timeout(&address, Duration::from_millis(100)).is_ok() {
            assert!(
                std::time::Instant::now() < deadline,
                "in-process gateway is still listening after shutdown"
            );
            thread::sleep(Duration::from_millis(50));
        }

        let _ = std::fs::remove_dir_all(&registry_dir);
    }

    #[test]
    #[ignore = "requires an isolated copy of the test executable and real gateway sidecar"]
    fn starts_and_stops_the_bundled_gateway_without_a_window() {
        let _env_lock = ENV_LOCK.lock().unwrap_or_else(|error| error.into_inner());
        let registry = std::env::var_os("DCC_MCP_HEADLESS_GATEWAY_TEST_DIR")
            .expect("an isolated test registry directory is required");
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let _port = EnvVarGuard::set(sidecar::GATEWAY_PORT_ENV, port.to_string());
        let _database = EnvVarGuard::set(
            "DCC_MCP_GATEWAY_ADMIN_DB",
            PathBuf::from(&registry).join("gateway-admin.sqlite"),
        );
        let _registry = EnvVarGuard::set("DCC_MCP_REGISTRY_DIR", registry);
        let _remote_port = EnvVarGuard::set("DCC_MCP_REMOTE_PORT", "0");
        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_shell::init())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let manager = Arc::new(sidecar::SidecarManager::new(app.handle().clone()));
        app.manage(Arc::clone(&manager));
        let result =
            tauri::async_runtime::block_on(start_gateway_in_background(Arc::clone(&manager)))
                .expect("background task panicked");
        let inspection = manager.inspect();
        let logs = manager.logs();
        let stopped = manager.shutdown();
        if result.is_err() || !inspection.health.verified {
            eprintln!(
                "headless gateway result: {result:?}; inspection: {inspection:?}; logs: {logs:?}"
            );
        }
        assert_eq!(result.unwrap().state, sidecar::SidecarState::Running);
        assert!(
            inspection.health.verified,
            "gateway identity and registry must agree"
        );
        assert!(
            !logs
                .iter()
                .any(|entry| entry.message.contains("gateway admin SQLite unavailable")),
            "the isolated gateway admin database must initialize"
        );
        assert_eq!(stopped.state, sidecar::SidecarState::Stopped);
        let address = (Ipv4Addr::LOCALHOST, port).into();
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while TcpStream::connect_timeout(&address, Duration::from_millis(100)).is_ok() {
            assert!(
                std::time::Instant::now() < deadline,
                "owned gateway is still listening after shutdown"
            );
            thread::sleep(Duration::from_millis(50));
        }
    }

    #[test]
    #[ignore = "requires an isolated copy of the test executable without the gateway sidecar"]
    fn missing_bundled_gateway_remains_failed_after_status_refresh() {
        let _env_lock = ENV_LOCK.lock().unwrap_or_else(|error| error.into_inner());
        let registry = std::env::var_os("DCC_MCP_HEADLESS_GATEWAY_TEST_DIR")
            .expect("an isolated test registry directory is required");
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let _port = EnvVarGuard::set(sidecar::GATEWAY_PORT_ENV, port.to_string());
        let _mode = EnvVarGuard::set(sidecar::GATEWAY_MODE_ENV, "sidecar");
        let _registry = EnvVarGuard::set("DCC_MCP_REGISTRY_DIR", registry);
        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_shell::init())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let manager = Arc::new(sidecar::SidecarManager::new(app.handle().clone()));
        app.manage(Arc::clone(&manager));
        let error = manager
            .start()
            .expect_err("gateway sidecar should be absent");
        assert!(error.contains("failed to start gateway sidecar"));
        let status = manager.inspect().status;
        assert_eq!(status.state, sidecar::SidecarState::Failed);
        assert_eq!(status.last_error.as_deref(), Some(error.as_str()));
        assert_eq!(manager.stop().state, sidecar::SidecarState::Stopped);
    }

    #[test]
    #[ignore = "requires an isolated test executable in place of the gateway sidecar"]
    fn gateway_start_timeout_remains_failed_after_status_refresh() {
        let _env_lock = ENV_LOCK.lock().unwrap_or_else(|error| error.into_inner());
        let registry = std::env::var_os("DCC_MCP_HEADLESS_GATEWAY_TEST_DIR")
            .expect("an isolated test registry directory is required");
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let _port = EnvVarGuard::set(sidecar::GATEWAY_PORT_ENV, port.to_string());
        let _mode = EnvVarGuard::set(sidecar::GATEWAY_MODE_ENV, "sidecar");
        let _registry = EnvVarGuard::set("DCC_MCP_REGISTRY_DIR", registry);
        let app = tauri::test::mock_builder()
            .plugin(tauri_plugin_shell::init())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let manager = Arc::new(sidecar::SidecarManager::new(app.handle().clone()));
        app.manage(Arc::clone(&manager));
        let error = manager
            .start()
            .expect_err("fake gateway must not become ready");
        assert!(error.contains("did not become ready"));
        let status = manager.inspect().status;
        assert_eq!(status.state, sidecar::SidecarState::Failed);
        assert_eq!(status.last_error.as_deref(), Some(error.as_str()));
        assert_eq!(manager.stop().state, sidecar::SidecarState::Stopped);
    }
}
