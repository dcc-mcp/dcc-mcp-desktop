//! One application hotkey, owned by the main window's UI thread.
use tauri::{tray::TrayIcon, AppHandle, Manager, Rect, Runtime};
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    UI::{
        Input::KeyboardAndMouse::{
            RegisterHotKey, UnregisterHotKey, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT, VK_SPACE,
        },
        Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::{WM_HOTKEY, WM_NCDESTROY},
    },
};

const ID: i32 = 0x4442;
const MODIFIERS: u32 = MOD_CONTROL | MOD_ALT;

struct Registration<R: Runtime> {
    tray: TrayIcon<R>,
}

pub(super) fn install<R: Runtime>(app: &AppHandle<R>, tray: TrayIcon<R>) {
    let Some(hwnd) = app.get_window("main").and_then(|w| w.hwnd().ok()) else {
        crate::startup_diagnostic("Desktop shortcut unavailable: no main window");
        return;
    };
    let hwnd = hwnd.0 as HWND;
    // SAFETY: Tauri setup runs on the owning thread of this main window.
    // Register first so conflicts cannot affect the existing owner.
    unsafe {
        if RegisterHotKey(hwnd, ID, MODIFIERS | MOD_NOREPEAT, VK_SPACE.into()) == 0 {
            crate::startup_diagnostic(&format!(
                "Ctrl+Alt+Space unavailable: {}",
                std::io::Error::last_os_error()
            ));
            return;
        }
        let data = Box::into_raw(Box::new(Registration { tray }));
        if SetWindowSubclass(hwnd, Some(dispatch::<R>), ID as usize, data as usize) == 0 {
            UnregisterHotKey(hwnd, ID);
            drop(Box::from_raw(data));
            crate::startup_diagnostic("Desktop shortcut dispatch unavailable");
        }
    }
}

fn matches_shortcut(message: u32, id: WPARAM, keys: LPARAM) -> bool {
    message == WM_HOTKEY
        && id == ID as usize
        && keys as u32 == (u32::from(VK_SPACE) << 16) | MODIFIERS
}

unsafe extern "system" fn dispatch<R: Runtime>(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    id: usize,
    data: usize,
) -> LRESULT {
    // SAFETY: install transfers exactly one registration to this subclass.
    // Detach before forwarding destruction, on the same thread as registration.
    unsafe {
        let registration = data as *mut Registration<R>;
        if message == WM_NCDESTROY {
            RemoveWindowSubclass(hwnd, Some(dispatch::<R>), id);
            UnregisterHotKey(hwnd, ID);
            drop(Box::from_raw(registration));
        } else if matches_shortcut(message, wparam, lparam) {
            let tray = (*registration).tray.clone();
            // Leave the native callback before entering WebView2 or tray APIs.
            tauri::async_runtime::spawn(async move {
                let app = tray.app_handle().clone();
                let _ = app.run_on_main_thread(move || reveal(&tray));
            });
            return 0;
        }
        DefSubclassProc(hwnd, message, wparam, lparam)
    }
}

fn reveal<R: Runtime>(tray: &TrayIcon<R>) {
    let app = tray.app_handle();
    if crate::desktop_lifecycle::is_exiting(app) {
        return;
    }
    let anchor = match tray.rect() {
        Ok(Some(rect)) => (rect.position.to_physical::<f64>(1.), rect),
        _ => match app.cursor_position() {
            Ok(pos) => (pos, Rect::default()),
            Err(_) => return,
        },
    };
    super::request_quick_panel(app, anchor, true);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_the_registered_hotkey_message() {
        let chord = (0x20 << 16) | 0x0003;
        assert!(matches_shortcut(WM_HOTKEY, ID as usize, chord));
        assert!(!matches_shortcut(WM_HOTKEY, ID as usize + 1, chord));
        assert!(!matches_shortcut(WM_NCDESTROY, ID as usize, chord));
        assert!(!matches_shortcut(WM_HOTKEY, ID as usize, chord | 4));
        assert!(!matches_shortcut(WM_HOTKEY, ID as usize, chord ^ 1));
    }
}
