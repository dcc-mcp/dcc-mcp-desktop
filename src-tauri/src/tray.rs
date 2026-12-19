use std::sync::Mutex;
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, Position, Rect, Runtime, WebviewWindow,
    WebviewWindowBuilder,
};

type PanelAnchor = (PhysicalPosition<f64>, Rect);

#[cfg(windows)]
mod desktop_shortcut;

const DESKTOP_TASK_OPEN: &str = "desktop-task-open";
const DESKTOP_TASK_INIT: &str = "window.__DCC_BUDDY_DESKTOP_TASK_OPEN__ = true;";

#[derive(Default)]
struct PendingPanel {
    building: bool,
    show_at: Option<PanelAnchor>,
    ignore_release: bool,
    desktop_task: bool,
}

impl PendingPanel {
    // WebView2 pumps messages during construction. Coalesce clicks without
    // holding a native event handler (or a lock) open across the build.
    fn request(&mut self, anchor: PanelAnchor) -> bool {
        if std::mem::take(&mut self.ignore_release) {
            return false;
        }
        self.desktop_task = false;
        if self.building {
            self.show_at = self.show_at.is_none().then_some(anchor);
            return false;
        }
        self.building = true;
        self.show_at = Some(anchor);
        true
    }

    fn reveal_task(&mut self, anchor: PanelAnchor) -> bool {
        self.desktop_task = true;
        self.show_at = Some(anchor);
        !std::mem::replace(&mut self.building, true)
    }

    fn finish(&mut self) -> Option<(PanelAnchor, bool)> {
        self.building = false;
        let task = std::mem::take(&mut self.desktop_task);
        self.show_at.take().map(|anchor| (anchor, task))
    }
}

#[derive(Default)]
struct AuxiliaryWindows {
    panel: Mutex<PendingPanel>,
}

impl AuxiliaryWindows {
    fn panel(&self) -> std::sync::MutexGuard<'_, PendingPanel> {
        self.panel
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

// Only called under DeferredWebviews. The label always comes from
// native code, never from an IPC argument. Keep the packaged URL and flags.
async fn build_window<R: Runtime>(
    app: &AppHandle<R>,
    label: &'static str,
) -> Option<WebviewWindow<R>> {
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == label)?
        .clone();
    let app = app.clone();
    // A synchronous WebView2 build inside IPC or a tray callback can deadlock.
    let result = tauri::async_runtime::spawn_blocking(move || {
        if crate::desktop_lifecycle::is_exiting(&app) {
            return Ok(None);
        }
        let mut builder = WebviewWindowBuilder::from_config(&app, &config)?;
        if label == "tray" && app.state::<AuxiliaryWindows>().panel().desktop_task {
            builder = builder.initialization_script(DESKTOP_TASK_INIT);
        }
        builder.build().map(Some)
    })
    .await;
    match result {
        Ok(Ok(window)) => window,
        Ok(Err(error)) | Err(error) => {
            crate::startup_diagnostic(&format!("failed to create {label} window: {error}"));
            None
        }
    }
}

pub fn install<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    app.manage(AuxiliaryWindows::default());
    let open_main = MenuItemBuilder::with_id("open-main", "打开 DCC Buddy 主窗口").build(app)?;
    let toggle_pet = MenuItemBuilder::with_id("toggle-pet", "显示 / 隐藏独立桌宠").build(app)?;
    let quit = MenuItemBuilder::with_id("quit", "退出 DCC Buddy").build(app)?;
    let menu = MenuBuilder::new(app)
        .items(&[&open_main, &toggle_pet, &quit])
        .build()?;

    #[cfg(target_os = "macos")]
    let icon = tauri::include_image!("icons/tray-template.png");
    #[cfg(not(target_os = "macos"))]
    let icon = tauri::include_image!("icons/32x32.png");

    let _tray = TrayIconBuilder::new()
        .icon(icon)
        .icon_as_template(cfg!(target_os = "macos"))
        .menu(&menu)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open-main" => show_main_window(app),
            "toggle-pet" => {
                let app = app.clone();
                tauri::async_runtime::spawn(async move { toggle_pet_window(&app, None).await });
            }
            "quit" => crate::desktop_lifecycle::perform_graceful_app_exit(app, 0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| match event {
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Down,
                ..
            } => {
                tray.app_handle()
                    .state::<AuxiliaryWindows>()
                    .panel()
                    .ignore_release = false
            }
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                position,
                rect,
                ..
            } => toggle_quick_panel(tray.app_handle(), (position, rect)),
            TrayIconEvent::DoubleClick {
                button: MouseButton::Left,
                ..
            } => {
                // Windows sends another button-up after WM_LBUTTONDBLCLK.
                tray.app_handle()
                    .state::<AuxiliaryWindows>()
                    .panel()
                    .ignore_release = true;
                show_main_window(tray.app_handle());
            }
            _ => {}
        })
        .build(app)?;

    #[cfg(windows)]
    if !crate::desktop_lifecycle::is_isolated_mode() {
        desktop_shortcut::install(app, _tray);
    }

    Ok(())
}

fn toggle_quick_panel<R: Runtime>(app: &AppHandle<R>, anchor: PanelAnchor) {
    request_quick_panel(app, anchor, false);
}

fn request_quick_panel<R: Runtime>(app: &AppHandle<R>, anchor: PanelAnchor, task: bool) {
    if crate::desktop_lifecycle::is_exiting(app) {
        return;
    }
    let state = app.state::<AuxiliaryWindows>();
    let start = if task {
        state.panel().reveal_task(anchor)
    } else {
        state.panel().request(anchor)
    };
    if !start {
        return;
    }
    if let Some(window) = app.get_webview_window("tray") {
        state.panel().finish();
        if !task && window.is_visible().unwrap_or(false) {
            let _ = window.hide();
        } else {
            show_quick_panel(&window, anchor, task);
        }
        return;
    }

    let app = app.clone();
    tauri::async_runtime::spawn(async move { create_quick_panel(&app).await });
}

async fn create_quick_panel<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<AuxiliaryWindows>();
    let Some(_permit) = crate::DeferredWebviews::acquire(app).await else {
        state.panel().finish();
        return;
    };
    {
        let mut panel = state.panel();
        if panel.show_at.is_none() {
            panel.finish();
            return;
        }
    }
    let Some(window) = build_window(app, "tray").await else {
        state.panel().finish();
        return;
    };
    let handle = app.clone();
    if let Err(error) = app.run_on_main_thread(move || {
        let state = handle.state::<AuxiliaryWindows>();
        if !crate::desktop_lifecycle::is_exiting(&handle) {
            crate::webview_permissions::install(&window);
        }
        let request = state.panel().finish();
        if let Some((anchor, task)) = request {
            show_quick_panel(&window, anchor, task);
        }
    }) {
        state.panel().finish();
        crate::startup_diagnostic(&format!("quick panel dispatch failed: {error}"));
    }
}

fn show_quick_panel<R: Runtime>(
    window: &WebviewWindow<R>,
    (tray_position, tray_rect): PanelAnchor,
    task: bool,
) {
    if crate::desktop_lifecycle::is_exiting(window.app_handle()) {
        return;
    }

    let monitor = window
        .monitor_from_point(tray_position.x, tray_position.y)
        .ok()
        .flatten()
        .or_else(|| window.current_monitor().ok().flatten());
    let scale = monitor.as_ref().map_or(1., |m| m.scale_factor());
    let width = (380. * scale).round() as i32;
    let height = (540. * scale).round() as i32;
    let gap = (8. * scale).round() as i32;

    let size = tray_rect.size.to_physical::<u32>(scale);
    let mut x = tray_position.x as i32 + (size.width as i32 / 2) - width / 2;
    let mut y = tray_position.y as i32 - height - gap;

    if let Some(monitor) = monitor {
        let monitor_position = monitor.position();
        let monitor_size = monitor.size();
        let monitor_mid_y = monitor_position.y + (monitor_size.height as i32 / 2);
        let tray_is_near_top = tray_position.y as i32 <= monitor_mid_y;
        if tray_is_near_top {
            y = tray_position.y as i32 + size.height as i32 + gap;
        }
        let min_x = monitor_position.x + gap;
        let max_x = monitor_position.x + monitor_size.width as i32 - width - gap;
        x = x.clamp(min_x, max_x.max(min_x));
        let min_y = monitor_position.y + gap;
        let max_y = monitor_position.y + monitor_size.height as i32 - height - gap;
        y = y.clamp(min_y, max_y.max(min_y));
    }

    let _ = window.set_position(Position::Physical(PhysicalPosition::new(x, y)));
    if task {
        let _ = window.unminimize();
        // Cover a shortcut arriving while a click-created webview is mounting.
        let _ = window.eval(DESKTOP_TASK_INIT);
        let _ = window.emit_to("tray", DESKTOP_TASK_OPEN, ());
    }
    let _ = window.show();
    let _ = window.set_focus();
}

/// What a window needs in order to come back from the tray.
///
/// `unminimize()` alone does not work on Windows: a minimized window stays
/// minimized after `show()`, which is why clicking the tray icon used to leave
/// the user staring at the small quick panel with no way back to the composer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RestorePlan {
    pub show: bool,
    pub clear_minimized: bool,
    pub restore_maximized: bool,
}

pub fn plan_restore(is_visible: bool, is_minimized: bool, is_maximized: bool) -> RestorePlan {
    RestorePlan {
        show: !is_visible,
        clear_minimized: is_minimized,
        // A maximized window that was minimized must come back maximized,
        // otherwise restoring it lands on an odd reduced size.
        restore_maximized: is_maximized,
    }
}

pub fn show_main_window<R: Runtime>(app: &AppHandle<R>) {
    if crate::desktop_lifecycle::is_exiting(app) {
        return;
    }
    if let Some(state) = app.try_state::<AuxiliaryWindows>() {
        state.panel().show_at = None;
    }
    if let Some(window) = app.get_webview_window("tray") {
        let _ = window.hide();
    }
    // A second child WebView makes get_webview_window("main") return None.
    if let Some(window) = app.get_window("main") {
        let plan = plan_restore(
            window.is_visible().unwrap_or(false),
            window.is_minimized().unwrap_or(false),
            window.is_maximized().unwrap_or(false),
        );
        if plan.clear_minimized {
            restore_native(window.clone());
        }
        if plan.show {
            let _ = window.show();
        }
        if plan.restore_maximized {
            let _ = window.maximize();
        }
        let _ = window.set_focus();
    }
}

pub async fn toggle_pet_window<R: Runtime>(app: &AppHandle<R>, force: Option<bool>) -> bool {
    let Some(_permit) = crate::DeferredWebviews::acquire(app).await else {
        return false;
    };
    let existing = app.get_webview_window("pet");
    let current_visible = existing
        .as_ref()
        .is_some_and(|w| w.is_visible().unwrap_or(false));
    if !force.unwrap_or(!current_visible) {
        if let Some(window) = existing {
            let _ = window.hide();
        }
        return false;
    }
    let window = match existing {
        Some(window) => window,
        None => {
            let Some(window) = build_window(app, "pet").await else {
                return false;
            };
            window
        }
    };
    if crate::desktop_lifecycle::is_exiting(app) {
        return false;
    }
    if !current_visible {
        if let Ok(Some(monitor)) = window.current_monitor() {
            let work_area = monitor.work_area();
            let x = work_area.position.x + (work_area.size.width as i32) - 296;
            let y = work_area.position.y + (work_area.size.height as i32) - 248;
            let _ = window.set_position(Position::Physical(PhysicalPosition::new(x, y)));
        }
    }
    let _ = window.unminimize();
    let _ = window.set_always_on_top(true);
    window.show().is_ok()
}

/// Windows keeps a minimized window minimized through `show()`/`unminimize()`
/// (Tauri has no `set_minimized`), so the native `SW_RESTORE` is required.
fn restore_native<R: Runtime>(window: tauri::Window<R>) {
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_RESTORE};
        if let Ok(hwnd) = window.hwnd() {
            // SAFETY: `hwnd` is this window's own top-level handle and
            // `SW_RESTORE` is the documented way to leave the minimized state.
            unsafe {
                ShowWindow(hwnd.0 as _, SW_RESTORE);
            }
            return;
        }
    }
    #[cfg(not(windows))]
    {
        let _ = window.unminimize();
    }
    let _ = window;
}

#[cfg(test)]
mod startup_tests {
    use super::*;

    fn desktop_config() -> tauri::Config {
        serde_json::from_str(include_str!("../tauri.conf.json")).unwrap()
    }

    fn mock_desktop() -> tauri::App<tauri::test::MockRuntime> {
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        context.config_mut().app.windows = desktop_config().app.windows;
        context.config_mut().app.app_directories_override = Some(
            tauri::utils::config::AppDirectoriesOverride::Root(std::env::temp_dir()),
        );
        tauri::test::mock_builder()
            .manage(crate::DeferredWebviews(tokio::sync::Semaphore::new(1)))
            .manage(AuxiliaryWindows::default())
            .build(context)
            .unwrap()
    }

    #[test]
    fn only_the_hidden_main_webview_blocks_setup() {
        let config = desktop_config();
        let windows = &config.app.windows;
        let eager: Vec<_> = windows
            .iter()
            .filter(|window| window.create)
            .map(|window| (window.label.as_str(), window.visible))
            .collect();
        assert_eq!(eager, [("main", false)]);
        assert!(include_str!("../../index.html").contains(r#"id="desktop-startup""#));
        for (label, url) in [
            ("main", "index.html"),
            ("splashscreen", "splash.html"),
            ("tray", "tray.html"),
            ("pet", "index.html?window=pet"),
        ] {
            let window = windows.iter().find(|window| window.label == label).unwrap();
            assert!(!window.visible && !window.focus);
            assert_eq!(window.url, tauri::WebviewUrl::App(url.into()));
        }
    }

    #[test]
    fn panel_clicks_during_creation_use_the_last_requested_position() {
        let mut panel = PendingPanel::default();
        let anchor = |x| (PhysicalPosition::new(x, 48.0), Rect::default());
        assert!(panel.request(anchor(1.0)));
        assert!(!panel.request(anchor(2.0)));
        assert!(panel.finish().is_none());
        assert!(panel.request(anchor(3.0)));
        assert!(!panel.request(anchor(4.0)));
        assert!(!panel.request(anchor(5.0)));
        let ((position, _), task) = panel.finish().unwrap();
        assert_eq!(position.x, 5.0);
        assert!(!task);
    }

    #[test]
    fn shortcut_reveals_once_and_preserves_double_click_suppression() {
        let mut panel = PendingPanel::default();
        let anchor = |x| (PhysicalPosition::new(x, 48.0), Rect::default());
        panel.ignore_release = true;
        assert!(panel.reveal_task(anchor(1.)));
        assert!(!panel.request(anchor(2.)));
        assert!(!panel.reveal_task(anchor(3.)));
        let ((position, _), task) = panel.finish().unwrap();
        assert_eq!(position.x, 3.);
        assert!(task);
        assert!(!panel.desktop_task);
        assert!(panel.request(anchor(4.)));
        assert!(!panel.reveal_task(anchor(5.)));
        assert!(panel.finish().unwrap().1);
        assert!(panel.reveal_task(anchor(6.)));
        assert!(!panel.request(anchor(7.)));
        assert!(panel.finish().is_none());
        assert!(panel.request(anchor(8.)));
        assert!(!panel.finish().unwrap().1);
    }

    #[test]
    fn opening_main_cancels_a_pending_panel_and_double_click_release() {
        let app = mock_desktop();
        let state = app.state::<AuxiliaryWindows>();
        let anchor = (PhysicalPosition::new(1.0, 2.0), Rect::default());
        assert!(state.panel().request(anchor));
        state.panel().ignore_release = true;
        show_main_window(app.handle());
        tauri::async_runtime::block_on(create_quick_panel(app.handle()));
        assert!(!state.panel().building);
        assert!(app.webview_windows().is_empty());
        assert!(!state.panel().request(anchor));
        assert!(state.panel().request(anchor));
        tauri::async_runtime::block_on(create_quick_panel(app.handle()));
        assert!(!state.panel().building);
        assert!(app.get_webview_window("tray").is_some());
        toggle_quick_panel(app.handle(), anchor);
        assert_eq!(app.webview_windows().len(), 1);
    }

    #[test]
    fn hiding_an_absent_pet_is_free_and_concurrent_shows_share_one_window() {
        let app = mock_desktop();
        tauri::async_runtime::block_on(async {
            assert!(!toggle_pet_window(app.handle(), Some(false)).await);
            assert!(app.webview_windows().is_empty());
            let handle = app.handle().clone();
            let show =
                tauri::async_runtime::spawn(
                    async move { toggle_pet_window(&handle, Some(true)).await },
                );
            assert!(toggle_pet_window(app.handle(), Some(true)).await);
            assert!(show.await.unwrap());
            assert_eq!(app.webview_windows().len(), 1);
            assert!(app.get_webview_window("pet").is_some());
            assert!(!toggle_pet_window(app.handle(), Some(false)).await);
        });
    }

    #[test]
    fn shutdown_rejects_new_auxiliary_windows() {
        let app = mock_desktop();
        let lifecycle =
            std::sync::Arc::new(crate::desktop_lifecycle::DesktopLifecycleState::new(None));
        lifecycle.mark_shutting_down();
        app.manage(lifecycle);
        toggle_quick_panel(app.handle(), (PhysicalPosition::default(), Rect::default()));
        assert!(!app.state::<AuxiliaryWindows>().panel().building);
        assert!(!tauri::async_runtime::block_on(toggle_pet_window(
            app.handle(),
            None
        )));
        assert!(app.webview_windows().is_empty());
    }
}

#[cfg(test)]
mod restore_tests {
    use super::plan_restore;

    #[test]
    fn a_minimized_hidden_window_is_shown_and_unminimized() {
        let plan = plan_restore(false, true, false);
        assert!(plan.show);
        assert!(plan.clear_minimized);
        assert!(!plan.restore_maximized);
    }

    #[test]
    fn a_visible_minimized_window_is_only_unminimized() {
        let plan = plan_restore(true, true, false);
        assert!(!plan.show);
        assert!(plan.clear_minimized);
    }

    #[test]
    fn a_minimized_maximized_window_comes_back_maximized() {
        let plan = plan_restore(false, true, true);
        assert!(plan.show);
        assert!(plan.clear_minimized);
        assert!(plan.restore_maximized);
    }

    #[test]
    fn a_visible_window_only_needs_focus() {
        let plan = plan_restore(true, false, false);
        assert!(!plan.show);
        assert!(!plan.clear_minimized);
        assert!(!plan.restore_maximized);
    }
}
