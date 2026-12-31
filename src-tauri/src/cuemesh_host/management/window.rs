//! Obtain all authority from the host. An origin or instance ID supplied by
//! the renderer can only narrow an existing binding.

use super::super::{desktop_engines, DesktopSeed, ManifestSet};
use super::{Bridge, DENIED, LEAD};
use std::{path::Path, sync::Arc};
use tauri::{AppHandle, Manager, Runtime, Webview};
use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};

pub(super) fn production() -> bool {
    !cfg!(any(test, debug_assertions))
        && !tauri::is_dev()
        && !crate::desktop_lifecycle::is_isolated_mode()
        && !crate::debug_bridge::is_enabled()
        && crate::window_frame::desktop_webview2_browser_args().is_none()
        && ![
            "CI",
            "DCC_BUDDY_CUA_TOKEN",
            "DCC_BUDDY_QA",
            "DCC_BUDDY_FIXTURE",
            "DCC_BUDDY_PORTABLE_RECOVERY_FILE",
            "DCC_BUDDY_PORTABLE_RESERVATION",
            "DCC_BUDDY_CUEMESH_PORT",
            "DCC_BUDDY_DATA_DIR",
            "DCC_BUDDY_HOME",
            "CUEMESH_HOME",
            "CUEMESH_DIR",
            "CUEMESH_PORT",
            "CUEMESH_DATABASE_URL",
            "CUEMESH_PERSONAL_DIR",
            "CUEMESH_WEB_DIR",
            "CUEMESH_RUNTIMES_DIR",
            "CUEMESH_MEMBERS_FILE",
            "CUEMESH_IDENTITY_FILE",
            "CUEMESH_GATEWAY_FILE",
            "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
            "WEBVIEW2_PIPE_FOR_SCRIPT_DEBUGGER",
        ]
        .iter()
        .any(|key| std::env::var_os(key).is_some())
}

pub(in crate::cuemesh_host) fn main_window<R: Runtime>(
    app: &AppHandle<R>,
    home: &Path,
) -> Option<usize> {
    if !production() || app.config().identifier != "dev.dcc-mcp.desktop" {
        return None;
    }
    let profile = app.path().home_dir().ok()?;
    if !profile.is_absolute()
        || home != profile.join(".dcc-buddy/cuemesh")
        || std::env::var_os("CUEMESH_WORKSPACE")
            .is_some_and(|dir| Path::new(&dir) != home.join("workspace"))
    {
        return None;
    }
    let window = app.get_webview("main")?.window();
    if window.label() != "main" {
        return None;
    }
    let hwnd = window.hwnd().ok()?.0 as usize;
    let host = app.try_state::<Arc<super::super::CueMeshHostManager<R>>>()?;
    let weak = Arc::downgrade(host.inner());
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            if let Some(host) = weak.upgrade() {
                host.disable_management();
            }
        }
    });
    (hwnd != 0).then_some(hwnd)
}

/// Reuse the shipped-file pin and composition checks independently of model
/// discovery. Confine the proof to the primary manifest, excluding dcc-main.
pub(in crate::cuemesh_host) fn capture<R: Runtime>(
    app: &AppHandle<R>,
    home: &Path,
    seed: &DesktopSeed,
    gateway: &str,
) -> Option<desktop_engines::Sources> {
    let primary = DesktopSeed {
        lead: seed.lead.clone(),
        ..Default::default()
    };
    desktop_engines::Sources::capture(app, home, true, primary, gateway)
}

pub(in crate::cuemesh_host) fn verified_lead(
    source: Option<desktop_engines::Sources>,
    set: &mut ManifestSet,
    primary_directory: bool,
) -> bool {
    let Some(source) = source else { return false };
    let mut primary = set.clone();
    primary.team.agents.retain(|agent| agent.id == LEAD);
    if source.bind(&primary, primary_directory).is_none() {
        return false;
    }
    super::mark_lead(set)
}

pub(super) fn still_foreground(main: usize) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{IsIconic, IsWindowVisible};
    let mut pid = 0;
    // SAFETY: the live HWND is checked against the current process on every use.
    unsafe {
        main != 0
            && GetForegroundWindow() as usize == main
            && GetWindowThreadProcessId(main as _, &mut pid) != 0
            && pid == std::process::id()
            && IsWindowVisible(main as _) != 0
            && IsIconic(main as _) == 0
    }
}

pub(super) fn bound_caller(webview: &Webview, bridge: &Bridge) -> Result<usize, &'static str> {
    if webview.label() != "main" || webview.window().label() != "main" {
        return Err(DENIED);
    }
    let window = webview.window();
    let hwnd = window.hwnd().map_err(|_| DENIED)?.0 as usize;
    let mut pid = 0_u32;
    // SAFETY: this call only reads the process ID for the invoking Tauri
    // window. The output pointer remains valid for the duration of the call.
    let thread = unsafe { GetWindowThreadProcessId(hwnd as _, &mut pid) };
    if thread == 0
        || pid != std::process::id()
        || hwnd != bridge.main
        || !production()
        || !webview.url().is_ok_and(|url| super::workbench_url(&url))
    {
        bridge.revoke();
        return Err(DENIED);
    }
    Ok(hwnd)
}

pub(super) fn require_focus(webview: &Webview, hwnd: usize) -> Result<(), &'static str> {
    let window = webview.window();
    // SAFETY: GetForegroundWindow takes no pointers and transfers no ownership.
    if unsafe { GetForegroundWindow() } as usize != hwnd
        || !window.is_focused().unwrap_or(false)
        || !window.is_visible().unwrap_or(false)
        || window.is_minimized().unwrap_or(true)
    {
        return Err(DENIED);
    }
    Ok(())
}
