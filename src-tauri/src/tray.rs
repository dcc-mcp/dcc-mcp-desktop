use std::sync::atomic::{AtomicBool, Ordering};
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, Position, Runtime, WebviewWindow, WindowEvent,
};

pub fn install<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let open_main = MenuItemBuilder::with_id("open-main", "打开主窗口").build(app)?;
    let quit = MenuItemBuilder::with_id("quit", "退出 dcc-mcp").build(app)?;
    let menu = MenuBuilder::new(app).items(&[&open_main, &quit]).build()?;

    let _tray = TrayIconBuilder::new()
        .icon(
            app.default_window_icon()
                .expect("default window icon is configured")
                .clone(),
        )
        .menu(&menu)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open-main" => show_main_window(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| match event {
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                position,
                ..
            } => toggle_quick_panel(tray.app_handle(), position),
            TrayIconEvent::DoubleClick {
                button: MouseButton::Left,
                ..
            } => {
                show_main_window(tray.app_handle());
            }
            _ => {}
        })
        .build(app)?;

    Ok(())
}

pub fn track_minimize<R: Runtime>(main: &WebviewWindow<R>) {
    let app = main.app_handle().clone();
    let main_window = main.clone();
    let minimized = AtomicBool::new(false);
    main.on_window_event(move |event| {
        if !matches!(event, WindowEvent::Resized(_) | WindowEvent::Focused(_)) {
            return;
        }
        let Ok(next) = main_window.is_minimized() else {
            return;
        };
        if minimized.swap(next, Ordering::Relaxed) != next {
            if next {
                show_quick_panel(&app, None);
            } else {
                hide_quick_panel(&app);
            }
        }
    });
}

fn toggle_quick_panel<R: Runtime>(app: &AppHandle<R>, position: PhysicalPosition<f64>) {
    if app
        .get_webview_window("tray")
        .is_some_and(|window| window.is_visible().unwrap_or(false))
    {
        hide_quick_panel(app);
    } else {
        show_quick_panel(app, Some(position));
    }
}

fn show_quick_panel<R: Runtime>(app: &AppHandle<R>, position: Option<PhysicalPosition<f64>>) {
    let Some(panel) = app.get_webview_window("tray") else {
        return;
    };

    let monitor = position
        .and_then(|point| panel.monitor_from_point(point.x, point.y).ok().flatten())
        .or_else(|| {
            app.get_webview_window("main")?
                .current_monitor()
                .ok()
                .flatten()
        });
    if let (Some(monitor), Ok(size), Ok(scale)) =
        (monitor, panel.outer_size(), panel.scale_factor())
    {
        let work = monitor.work_area();
        let size = size
            .to_logical::<f64>(scale)
            .to_physical::<i32>(monitor.scale_factor());
        let gap = (8.0 * monitor.scale_factor()) as i32;
        let left = work.position.x + gap;
        let right = work.position.x + work.size.width as i32 - size.width - gap;
        let top = work.position.y + gap;
        let bottom = work.position.y + work.size.height as i32 - size.height - gap;
        let x = position
            .map_or(right, |point| point.x as i32 - size.width / 2)
            .clamp(left, right.max(left));
        let y = if position
            .is_some_and(|point| point.y < (work.position.y + work.size.height as i32 / 2) as f64)
        {
            top
        } else {
            bottom.max(top)
        };
        let _ = panel.set_position(Position::Physical(PhysicalPosition::new(x, y)));
    }
    let _ = panel.show();
    let _ = panel.emit("compact://opened", ());
    if position.is_some() {
        let _ = panel.set_focus();
    }
}

fn hide_quick_panel<R: Runtime>(app: &AppHandle<R>) {
    if let Some(panel) = app.get_webview_window("tray") {
        let _ = panel.hide();
    }
}

pub fn show_main_window<R: Runtime>(app: &AppHandle<R>) {
    let expand = app
        .get_webview_window("tray")
        .is_some_and(|panel| panel.is_visible().unwrap_or(false));
    hide_quick_panel(app);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        if expand {
            let _ = window.maximize();
        }
        let _ = window.set_focus();
    }
}
