use std::sync::{Mutex, OnceLock};
use tauri::menu::{MenuBuilder, MenuItem, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, PhysicalPosition, Position, Rect, Runtime, Size};

struct TrayMenuHandles {
    open_main: MenuItem<tauri::Wry>,
    quit: MenuItem<tauri::Wry>,
}

static TRAY_MENU_HANDLES: OnceLock<Mutex<Option<TrayMenuHandles>>> = OnceLock::new();

pub fn install(app: &AppHandle<tauri::Wry>) -> tauri::Result<()> {
    let buddy_name = crate::buddy_identity::current_buddy_name();
    let open_main =
        MenuItemBuilder::with_id("open-main", format!("打开 {buddy_name} 主窗口")).build(app)?;
    let toggle_pet = MenuItemBuilder::with_id("toggle-pet", "显示 / 隐藏独立桌宠").build(app)?;
    let quit = MenuItemBuilder::with_id("quit", format!("退出 {buddy_name}")).build(app)?;
    if let Ok(mut guard) = TRAY_MENU_HANDLES.get_or_init(|| Mutex::new(None)).lock() {
        *guard = Some(TrayMenuHandles {
            open_main: open_main.clone(),
            quit: quit.clone(),
        });
    }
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

pub fn show_main_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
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

pub fn update_menu_labels<R: Runtime>(_app: &AppHandle<R>, buddy_name: &str) {
    let clean = crate::buddy_identity::sanitize_buddy_name(buddy_name)
        .unwrap_or_else(|| crate::buddy_identity::DEFAULT_BUDDY_NAME.to_string());
    if let Some(lock) = TRAY_MENU_HANDLES.get() {
        if let Ok(guard) = lock.lock() {
            if let Some(handles) = guard.as_ref() {
                let _ = handles.open_main.set_text(format!("打开 {clean} 主窗口"));
                let _ = handles.quit.set_text(format!("退出 {clean}"));
            }
        }
    }
}
