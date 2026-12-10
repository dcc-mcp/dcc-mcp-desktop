use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, PhysicalPosition, Position, Rect, Runtime, Size};

pub fn install<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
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
                let _ = toggle_pet_window(app, None);
            }
            "quit" => crate::desktop_lifecycle::perform_graceful_app_exit(app, 0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| match event {
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                position,
                rect,
                ..
            } => toggle_quick_panel(tray.app_handle(), position, rect),
            TrayIconEvent::DoubleClick {
                button: MouseButton::Left,
                ..
            } => {
                if let Some(window) = tray.app_handle().get_webview_window("tray") {
                    let _ = window.hide();
                }
                show_main_window(tray.app_handle());
            }
            _ => {}
        })
        .build(app)?;

    Ok(())
}

fn toggle_quick_panel<R: Runtime>(
    app: &AppHandle<R>,
    tray_position: PhysicalPosition<f64>,
    tray_rect: Rect,
) {
    let Some(window) = app.get_webview_window("tray") else {
        return;
    };

    if window.is_visible().unwrap_or(false) {
        let _ = window.hide();
        return;
    }

    const PANEL_WIDTH: i32 = 380;
    const PANEL_HEIGHT: i32 = 540;
    const PANEL_GAP: i32 = 8;

    let tray_width = match tray_rect.size {
        Size::Physical(size) => size.width as i32,
        Size::Logical(size) => size.width as i32,
    };
    let tray_height = match tray_rect.size {
        Size::Physical(size) => size.height as i32,
        Size::Logical(size) => size.height as i32,
    };
    let mut x = tray_position.x as i32 + (tray_width / 2) - PANEL_WIDTH / 2;
    let mut y = tray_position.y as i32 - PANEL_HEIGHT - PANEL_GAP;

    if let Ok(Some(monitor)) = window.current_monitor() {
        let monitor_position = monitor.position();
        let monitor_size = monitor.size();
        let monitor_mid_y = monitor_position.y + (monitor_size.height as i32 / 2);
        let tray_is_near_top = tray_position.y as i32 <= monitor_mid_y;
        if tray_is_near_top {
            y = tray_position.y as i32 + tray_height + PANEL_GAP;
        }
        let min_x = monitor_position.x + PANEL_GAP;
        let max_x = monitor_position.x + monitor_size.width as i32 - PANEL_WIDTH - PANEL_GAP;
        x = x.clamp(min_x, max_x.max(min_x));
    }

    let _ = window.set_position(Position::Physical(PhysicalPosition::new(x, y)));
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
    if let Some(window) = app.get_webview_window("main") {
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

pub fn toggle_pet_window<R: Runtime>(app: &AppHandle<R>, force: Option<bool>) -> bool {
    let Some(window) = app.get_webview_window("pet") else {
        return false;
    };
    let current_visible = window.is_visible().unwrap_or(false);
    let next_visible = force.unwrap_or(!current_visible);
    if next_visible {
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
        let _ = window.show();
    } else {
        let _ = window.hide();
    }
    next_visible
}

/// Windows keeps a minimized window minimized through `show()`/`unminimize()`
/// (Tauri has no `set_minimized`), so the native `SW_RESTORE` is required.
fn restore_native<R: Runtime>(window: tauri::WebviewWindow<R>) {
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
