//! Native window frame & maximized work-area clamping for frameless Tauri windows.
//!
//! On Windows, `decorations: false` + `resizable: true` windows carry `WS_THICKFRAME`
//! so DWM preserves resize edges, shadows, and Snap Layouts. When maximized via
//! `ShowWindow(SW_MAXIMIZE)`, Windows expands the window bounds outward by the
//! invisible thick-frame border (`SM_CXSIZEFRAME + SM_CXPADDEDBORDER`, ~8-16px
//! depending on DPI). Without adjusting `WM_NCCALCSIZE` and `WM_GETMINMAXINFO`,
//! the WebView2 client rect overhangs the monitor on all four edges (clipping the
//! custom titlebar, window controls, left rail, and bottom composer) or covers
//! the taskbar.
//!
//! This module installs a lightweight Win32 `SetWindowSubclass` hook on the main
//! window that clamps maximized geometry strictly to `MONITORINFO::rcWork`
//! (with a 2px escape inset when the Windows taskbar is set to auto-hide) and
//! provides pure geometry helpers for startup monitor fitting.

use tauri::{LogicalSize, Manager, PhysicalPosition, PhysicalSize, Runtime, Size, WebviewWindow};

const WORK_AREA_MARGIN_PX: u32 = 48;

/// Pure geometry result for fitting a window cleanly inside a monitor work area.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FittedWindowGeometry {
    pub inner_width: u32,
    pub inner_height: u32,
    pub outer_x: i32,
    pub outer_y: i32,
}

/// Compute clamped inner size + centered outer position so a window whose outer
/// dimensions exceed `work_area` never clips past the right/bottom edge on
/// high-DPI displays (e.g. 2360x1640 at 200% DPI).
pub fn compute_fitted_window_geometry(
    outer_size: (u32, u32),
    inner_size: (u32, u32),
    work_origin: (i32, i32),
    work_size: (u32, u32),
    margin_px: u32,
) -> Option<FittedWindowGeometry> {
    if work_size.0 == 0 || work_size.1 == 0 {
        return None;
    }
    if outer_size.0 <= work_size.0 && outer_size.1 <= work_size.1 {
        return None;
    }

    let frame_w = outer_size.0.saturating_sub(inner_size.0);
    let frame_h = outer_size.1.saturating_sub(inner_size.1);

    let max_outer_w = work_size
        .0
        .saturating_sub(margin_px)
        .max(320)
        .min(work_size.0);
    let max_outer_h = work_size
        .1
        .saturating_sub(margin_px)
        .max(240)
        .min(work_size.1);

    let target_outer_w = outer_size.0.min(max_outer_w);
    let target_outer_h = outer_size.1.min(max_outer_h);

    let inner_width = target_outer_w.saturating_sub(frame_w).max(1);
    let inner_height = target_outer_h.saturating_sub(frame_h).max(1);

    let outer_x = work_origin.0 + ((work_size.0.saturating_sub(target_outer_w) / 2) as i32);
    let outer_y = work_origin.1 + ((work_size.1.saturating_sub(target_outer_h) / 2) as i32);

    Some(FittedWindowGeometry {
        inner_width,
        inner_height,
        outer_x,
        outer_y,
    })
}

/// Pure rectangle helper matching Win32 `RECT` (`left`, `top`, `right`, `bottom`).
#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PixelRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AutoHideTaskbarEdge {
    None,
    Left,
    Top,
    Right,
    Bottom,
}

/// Clamp a maximized `WM_NCCALCSIZE` client rectangle strictly to the monitor's
/// work area (`rcWork`), reserving a 2px hover strip if an auto-hide taskbar
/// lives on an edge where `rcWork == rcMonitor`.
///
/// Invariant: the returned rectangle is always contained within `proposed`.
/// If `work_area` does not cover at least half of `proposed` (for example,
/// during an intermediate cross-monitor transition), `proposed` is returned
/// unchanged instead of teleporting the client area onto another monitor.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn clamp_maximized_client_rect(
    proposed: PixelRect,
    work_area: PixelRect,
    monitor_area: PixelRect,
    auto_hide_edge: AutoHideTaskbarEdge,
) -> PixelRect {
    let mut clamped = PixelRect {
        left: proposed.left.max(work_area.left),
        top: proposed.top.max(work_area.top),
        right: proposed.right.min(work_area.right),
        bottom: proposed.bottom.min(work_area.bottom),
    };

    let prop_w = proposed.right.saturating_sub(proposed.left);
    let prop_h = proposed.bottom.saturating_sub(proposed.top);
    let clamped_w = clamped.right.saturating_sub(clamped.left);
    let clamped_h = clamped.bottom.saturating_sub(clamped.top);

    // Guard against disjoint or sliver intersections (e.g., stale monitor info
    // while moving a maximized window across monitors). Never jump the client
    // rect outside `proposed`, which shifts WRY_WEBVIEW off-screen and leaves
    // the top-level window black.
    if clamped_w <= 0
        || clamped_h <= 0
        || (prop_w > 0 && clamped_w < prop_w / 2)
        || (prop_h > 0 && clamped_h < prop_h / 2)
    {
        return proposed;
    }

    // Reserve a 2px strip on the auto-hide taskbar edge so pointer hover still reveals it.
    if work_area == monitor_area {
        match auto_hide_edge {
            AutoHideTaskbarEdge::Left => {
                clamped.left = clamped.left.saturating_add(2).min(clamped.right - 1);
            }
            AutoHideTaskbarEdge::Top => {
                clamped.top = clamped.top.saturating_add(2).min(clamped.bottom - 1);
            }
            AutoHideTaskbarEdge::Right => {
                clamped.right = clamped.right.saturating_sub(2).max(clamped.left + 1);
            }
            AutoHideTaskbarEdge::Bottom => {
                clamped.bottom = clamped.bottom.saturating_sub(2).max(clamped.top + 1);
            }
            AutoHideTaskbarEdge::None => {}
        }
    }

    clamped
}

/// Bounded sliding-window rate limiter preventing infinite WebView2 auto-reload loops.
#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, Default)]
pub struct WebView2RecoveryLimiter {
    timestamps_ms: Vec<u64>,
}

#[cfg_attr(not(windows), allow(dead_code))]
impl WebView2RecoveryLimiter {
    pub const WINDOW_MS: u64 = 30_000;
    pub const MAX_ATTEMPTS: usize = 3;

    pub fn allow(&mut self, now_ms: u64) -> bool {
        self.timestamps_ms
            .retain(|&ts| now_ms.saturating_sub(ts) <= Self::WINDOW_MS);
        if self.timestamps_ms.len() >= Self::MAX_ATTEMPTS {
            return false;
        }
        self.timestamps_ms.push(now_ms);
        true
    }
}

/// Fit a window to its current monitor's work area, accounting for its native frame.
pub fn fit_window_to_monitor<R: Runtime>(window: &WebviewWindow<R>) {
    let Ok(Some(monitor)) = window.current_monitor() else {
        return;
    };
    let work_area = monitor.work_area();
    let Ok(outer_size) = window.outer_size() else {
        return;
    };
    let inner_size = window.inner_size().unwrap_or(outer_size);

    // Configured minimums are logical. Clamp them before resizing on a monitor
    // whose available logical area is smaller than the desktop default.
    if let Some(config) = window
        .app_handle()
        .config()
        .app
        .windows
        .iter()
        .find(|config| config.label == window.label())
    {
        if let (Some(min_width), Some(min_height)) = (config.min_width, config.min_height) {
            let frame_width = outer_size.width.saturating_sub(inner_size.width);
            let frame_height = outer_size.height.saturating_sub(inner_size.height);
            let available = PhysicalSize::new(
                work_area
                    .size
                    .width
                    .saturating_sub(frame_width + WORK_AREA_MARGIN_PX)
                    .max(1),
                work_area
                    .size
                    .height
                    .saturating_sub(frame_height + WORK_AREA_MARGIN_PX)
                    .max(1),
            )
            .to_logical::<f64>(monitor.scale_factor());
            let _ = window.set_min_size(Some(LogicalSize::new(
                min_width.min(available.width),
                min_height.min(available.height),
            )));
        }
    }
    if window.is_maximized().unwrap_or(false) || window.is_minimized().unwrap_or(false) {
        return;
    }

    let Some(fitted) = compute_fitted_window_geometry(
        (outer_size.width, outer_size.height),
        (inner_size.width, inner_size.height),
        (work_area.position.x, work_area.position.y),
        (work_area.size.width, work_area.size.height),
        WORK_AREA_MARGIN_PX,
    ) else {
        return;
    };

    let _ = window.set_size(Size::Physical(PhysicalSize::new(
        fitted.inner_width,
        fitted.inner_height,
    )));
    let _ = window.set_position(tauri::Position::Physical(PhysicalPosition::new(
        fitted.outer_x,
        fitted.outer_y,
    )));
}

#[cfg(windows)]
pub fn install_windows_maximize_fix<R: Runtime>(window: &WebviewWindow<R>) {
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::Shell::SetWindowSubclass;

    let Ok(hwnd_raw) = window.hwnd() else {
        return;
    };
    let hwnd = hwnd_raw.0 as HWND;
    if hwnd.is_null() {
        return;
    }

    // SAFETY: `hwnd` is a valid top-level window owned by this Tauri thread,
    // and `frameless_maximize_subclass_proc` follows the Win32 SUBCLASSPROC ABI
    // and unsubclasses itself on `WM_NCDESTROY`.
    unsafe {
        let _ = SetWindowSubclass(hwnd, Some(frameless_maximize_subclass_proc), SUBCLASS_ID, 0);
    }
}

#[cfg(not(windows))]
pub fn install_windows_maximize_fix<R: Runtime>(_window: &WebviewWindow<R>) {}

/// Re-synchronizes WebView2 controller visibility, client bounds, and Win32
/// redraw state after restoring from a minimized state so the DirectComposition
/// surface never stays stuck on a black frame.
#[cfg(windows)]
pub fn refresh_webview2_after_restore(window: &WebviewWindow<tauri::Wry>) {
    use windows_sys::Win32::Foundation::{HWND, RECT};
    use windows_sys::Win32::Graphics::Gdi::{
        RedrawWindow, RDW_ALLCHILDREN, RDW_INVALIDATE, RDW_UPDATENOW,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::GetClientRect;

    let Ok(hwnd_raw) = window.hwnd() else {
        return;
    };
    let hwnd = hwnd_raw.0 as HWND;
    if hwnd.is_null() {
        return;
    }

    let mut client = RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };
    let has_rect = unsafe { GetClientRect(hwnd, &mut client) != 0 };
    if !has_rect || client.right <= client.left || client.bottom <= client.top {
        return;
    }

    let (left, top, right, bottom) = (client.left, client.top, client.right, client.bottom);

    let _ = window.with_webview(move |platform| unsafe {
        let controller = platform.controller();
        let mut bounds = Default::default();
        let _ = controller.Bounds(&mut bounds);
        bounds.left = left;
        bounds.top = top;
        bounds.right = right;
        bounds.bottom = bottom;
        let _ = controller.SetIsVisible(true);
        let _ = controller.SetBounds(bounds);
        let _ = controller.NotifyParentWindowPositionChanged();
    });

    unsafe {
        let _ = RedrawWindow(
            hwnd,
            std::ptr::null(),
            std::ptr::null_mut(),
            RDW_INVALIDATE | RDW_UPDATENOW | RDW_ALLCHILDREN,
        );
    }
}

#[cfg(not(windows))]
pub fn refresh_webview2_after_restore(_window: &WebviewWindow<tauri::Wry>) {}

/// Subscribes to WebView2 `ProcessFailed` events so GPU TDR resets or renderer
/// crashes after sleep/wake automatically recover instead of leaving a black
/// surface indefinitely.
#[cfg(windows)]
pub fn install_webview2_recovery(window: &WebviewWindow<tauri::Wry>) {
    use std::sync::{Arc, Mutex};
    use std::time::Instant;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE,
    };
    use webview2_com::ProcessFailedEventHandler;

    let limiter = Arc::new(Mutex::new(WebView2RecoveryLimiter::default()));
    let started_at = Instant::now();
    let window_for_gpu = window.clone();

    let _ = window.with_webview(move |platform| unsafe {
        let controller = platform.controller();
        let Ok(core) = controller.CoreWebView2() else {
            return;
        };
        let mut token = 0i64;
        let limiter_cb = Arc::clone(&limiter);
        let handler = ProcessFailedEventHandler::create(Box::new(move |sender, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let mut kind = Default::default();
            if args.ProcessFailedKind(&mut kind).is_err() {
                return Ok(());
            }
            let is_gpu = kind == COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED;
            let is_renderer = kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
                || kind == COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED
                || kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE;
            let is_browser_exit = kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED;
            if is_browser_exit {
                // `BROWSER_PROCESS_EXITED` closes the WebView2 controller; `Reload()` cannot
                // revive a closed browser instance. Log clearly without burning renderer quota.
                dcc_mcp_desktop::startup_diagnostic(
                    "webview2 browser process exited; reload skipped (new webview required)",
                );
                return Ok(());
            }
            if !is_gpu && !is_renderer {
                dcc_mcp_desktop::startup_diagnostic(&format!(
                    "webview2 auxiliary process failed kind={} (ignored by recovery limiter)",
                    kind.0
                ));
                return Ok(());
            }
            let now_ms = started_at.elapsed().as_millis() as u64;
            let allowed = limiter_cb
                .lock()
                .map(|mut guard| guard.allow(now_ms))
                .unwrap_or(false);
            dcc_mcp_desktop::startup_diagnostic(&format!(
                "webview2 process failed kind={} auto_recover={allowed}",
                kind.0
            ));
            if !allowed {
                return Ok(());
            }
            if is_gpu {
                // Re-attach DirectComposition swapchain after GPU process restart.
                let ww = window_for_gpu.clone();
                let _ = window_for_gpu.run_on_main_thread(move || {
                    let _ = ww.with_webview(|p| {
                        let ctrl = p.controller();
                        let _ = ctrl.SetIsVisible(false);
                        let _ = ctrl.SetIsVisible(true);
                        let _ = ctrl.NotifyParentWindowPositionChanged();
                    });
                    refresh_webview2_after_restore(&ww);
                });
            } else if is_renderer {
                if let Some(webview) = sender {
                    let _ = webview.Reload();
                }
            }
            Ok(())
        }));
        let _ = core.add_ProcessFailed(&handler, &mut token);
    });
}

#[cfg(not(windows))]
pub fn install_webview2_recovery(_window: &WebviewWindow<tauri::Wry>) {}

#[cfg_attr(not(windows), allow(dead_code))]
const DEFAULT_WEBVIEW2_BROWSER_ARGS: &str =
    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required";

#[cfg_attr(not(windows), allow(dead_code))]
fn resolve_debug_cdp_port(
    env_port: Option<&str>,
    debug_build: bool,
    bridge_enabled: bool,
) -> Option<u16> {
    if let Some(raw) = env_port {
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed == "0" || trimmed.eq_ignore_ascii_case("false") {
            return None;
        }
        return trimmed.parse::<u16>().ok().filter(|port| *port > 0);
    }
    if debug_build || bridge_enabled {
        Some(crate::debug_bridge::CDP_PORT)
    } else {
        None
    }
}

#[cfg_attr(not(windows), allow(dead_code))]
fn build_webview2_browser_args(existing: Option<&str>, port: u16) -> String {
    let base = existing
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(DEFAULT_WEBVIEW2_BROWSER_ARGS);
    if base.contains("--remote-debugging-port") {
        base.to_string()
    } else {
        format!("{base} --remote-debugging-port={port}")
    }
}

/// Returns the shared WebView2 `AdditionalBrowserArguments` when the CDP debug
/// bridge is enabled via `DCC_MCP_CDP_PORT`, the saved debug bridge toggle, or a
/// debug build. Every window sharing the default WebView2 user-data directory
/// must pass identical browser arguments so WebView2 does not reject secondary
/// windows with an environment options mismatch.
#[cfg(windows)]
pub fn desktop_webview2_browser_args() -> Option<String> {
    let env_port = std::env::var("DCC_MCP_CDP_PORT").ok();
    let port = resolve_debug_cdp_port(
        env_port.as_deref(),
        cfg!(debug_assertions),
        crate::debug_bridge::is_enabled(),
    )?;
    Some(build_webview2_browser_args(None, port))
}

#[cfg(not(windows))]
#[allow(dead_code)]
pub fn desktop_webview2_browser_args() -> Option<String> {
    None
}

/// Inject WebView2 remote debugging arguments into the Tauri window configs
/// before `wry` creates the WebView2 environment.
///
/// `wry` always supplies programmatic `AdditionalBrowserArguments` when building
/// the WebView2 environment, which causes WebView2 to ignore the
/// `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` environment variable; modern Edge
/// WebView2 runtimes on non-domain-joined Windows machines also ignore HKCU
/// policy overrides. Applying the flag directly on every shared-profile window
/// config guarantees CDP works reliably in debug builds, opt-in release builds,
/// and Windows CI runners.
#[cfg(windows)]
pub fn configure_debug_cdp<R: tauri::Runtime>(context: &mut tauri::Context<R>) {
    let Some(args) = desktop_webview2_browser_args() else {
        return;
    };

    for window in &mut context.config_mut().app.windows {
        let merged = match window.additional_browser_args.as_deref() {
            Some(existing) if !existing.trim().is_empty() => {
                if existing.contains("--remote-debugging-port") {
                    existing.to_string()
                } else {
                    let port = resolve_debug_cdp_port(
                        std::env::var("DCC_MCP_CDP_PORT").ok().as_deref(),
                        cfg!(debug_assertions),
                        crate::debug_bridge::is_enabled(),
                    )
                    .unwrap_or(crate::debug_bridge::CDP_PORT);
                    build_webview2_browser_args(Some(existing), port)
                }
            }
            _ => args.clone(),
        };
        window.additional_browser_args = Some(merged);
    }

    let existing_env = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").unwrap_or_default();
    if !existing_env.contains("--remote-debugging-port") {
        let port = resolve_debug_cdp_port(
            std::env::var("DCC_MCP_CDP_PORT").ok().as_deref(),
            cfg!(debug_assertions),
            crate::debug_bridge::is_enabled(),
        )
        .unwrap_or(crate::debug_bridge::CDP_PORT);
        let next_env = if existing_env.trim().is_empty() {
            format!("--remote-debugging-port={port}")
        } else {
            format!("{existing_env} --remote-debugging-port={port}")
        };
        // SAFETY: Called once at process startup in `run()` before spawning threads or WebView2.
        unsafe {
            std::env::set_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", next_env);
        }
    }
}

/// Result of installing a headless/hidden Windows console host on a GUI process.
#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HeadlessConsoleStatus {
    NotApplicable,
    AlreadyAttached,
    AllocatedNoWindow,
    AllocatedHiddenFallback,
    Failed,
}

/// Win32 `ALLOC_CONSOLE_OPTIONS` ABI (`consoleapi.h`, Windows 11 24H2+).
/// `mode = 2` corresponds to `ALLOC_CONSOLE_MODE_NO_WINDOW`.
#[cfg_attr(not(windows), allow(dead_code))]
#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AllocConsoleOptions {
    pub mode: u32,
    pub use_show_window: i32,
    pub show_window: u16,
}

#[cfg_attr(not(windows), allow(dead_code))]
pub const ALLOC_CONSOLE_MODE_NO_WINDOW: u32 = 2;

/// Prevent black `cmd.exe` / `conhost.exe` windows from flashing when a GUI
/// (`windows_subsystem = "windows"`) Desktop build spawns console child
/// processes (such as embedded `cuemesh-server` launching `codex app-server`,
/// `codex login status`, `node.exe`, or `.cmd` shims where an upstream crate
/// passes `CREATE_SUSPENDED` without `CREATE_NO_WINDOW`).
///
/// By attaching a windowless parent console once at startup when no console is
/// already attached, Windows `CreateProcessW` lets console-subsystem children
/// inherit the windowless console instead of allocating visible black windows.
#[cfg(windows)]
pub fn ensure_windows_headless_console() -> HeadlessConsoleStatus {
    use windows_sys::Win32::System::Console::{AllocConsole, GetConsoleCP, GetConsoleWindow};
    use windows_sys::Win32::System::LibraryLoader::{GetModuleHandleA, GetProcAddress};
    use windows_sys::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_HIDE};

    // Never interfere with a console already attached by a developer terminal (`tauri dev` / tests).
    let already_has_console = unsafe { !GetConsoleWindow().is_null() || GetConsoleCP() != 0 };
    if already_has_console {
        return HeadlessConsoleStatus::AlreadyAttached;
    }

    // Prefer Windows 11 24H2+ `AllocConsoleWithOptions(ALLOC_CONSOLE_MODE_NO_WINDOW)`
    // which never creates a visible window HWND at all (zero flash, zero taskbar item).
    type AllocConsoleWithOptionsFn =
        unsafe extern "system" fn(*mut AllocConsoleOptions, *mut i32) -> i32;

    unsafe {
        let kernel32 = GetModuleHandleA(c"kernel32.dll".as_ptr().cast());
        if !kernel32.is_null() {
            if let Some(proc_ptr) =
                GetProcAddress(kernel32, c"AllocConsoleWithOptions".as_ptr().cast())
            {
                let func: AllocConsoleWithOptionsFn = std::mem::transmute(proc_ptr);
                let mut opts = AllocConsoleOptions {
                    mode: ALLOC_CONSOLE_MODE_NO_WINDOW,
                    use_show_window: 0,
                    show_window: 0,
                };
                let mut result: i32 = 0;
                let hr = func(&mut opts, &mut result);
                if hr >= 0 {
                    return HeadlessConsoleStatus::AllocatedNoWindow;
                }
            }
        }

        // Fallback for Windows 10 / Windows 11 < 24H2: allocate once and hide immediately
        // so subsequent `codex app-server` / CLI child spawns never pop up a black box.
        if AllocConsole() != 0 {
            let hwnd = GetConsoleWindow();
            if !hwnd.is_null() {
                ShowWindow(hwnd, SW_HIDE);
            }
            return HeadlessConsoleStatus::AllocatedHiddenFallback;
        }
    }

    HeadlessConsoleStatus::Failed
}

#[cfg(not(windows))]
pub fn ensure_windows_headless_console() -> HeadlessConsoleStatus {
    HeadlessConsoleStatus::NotApplicable
}

#[cfg(windows)]
const SUBCLASS_ID: usize = 0xDCCC_0001;

#[cfg(windows)]
unsafe fn detect_auto_hide_taskbar_edge() -> AutoHideTaskbarEdge {
    use windows_sys::Win32::UI::Shell::{
        SHAppBarMessage, ABE_BOTTOM, ABE_LEFT, ABE_RIGHT, ABE_TOP, ABM_GETSTATE, ABM_GETTASKBARPOS,
        ABS_AUTOHIDE, APPBARDATA,
    };

    let mut state_data: APPBARDATA = std::mem::zeroed();
    state_data.cbSize = std::mem::size_of::<APPBARDATA>() as u32;
    let state = SHAppBarMessage(ABM_GETSTATE, &mut state_data);
    if (state & (ABS_AUTOHIDE as usize)) == 0 {
        return AutoHideTaskbarEdge::None;
    }

    let mut pos_data: APPBARDATA = std::mem::zeroed();
    pos_data.cbSize = std::mem::size_of::<APPBARDATA>() as u32;
    if SHAppBarMessage(ABM_GETTASKBARPOS, &mut pos_data) == 0 {
        return AutoHideTaskbarEdge::Bottom;
    }
    match pos_data.uEdge {
        x if x == ABE_LEFT => AutoHideTaskbarEdge::Left,
        x if x == ABE_TOP => AutoHideTaskbarEdge::Top,
        x if x == ABE_RIGHT => AutoHideTaskbarEdge::Right,
        x if x == ABE_BOTTOM => AutoHideTaskbarEdge::Bottom,
        _ => AutoHideTaskbarEdge::Bottom,
    }
}

#[cfg(windows)]
unsafe extern "system" fn frameless_maximize_subclass_proc(
    hwnd: windows_sys::Win32::Foundation::HWND,
    msg: u32,
    wparam: windows_sys::Win32::Foundation::WPARAM,
    lparam: windows_sys::Win32::Foundation::LPARAM,
    subclass_id: usize,
    _ref_data: usize,
) -> windows_sys::Win32::Foundation::LRESULT {
    use windows_sys::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromRect, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows_sys::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        IsZoomed, SetWindowPos, MINMAXINFO, NCCALCSIZE_PARAMS, SWP_FRAMECHANGED, SWP_NOACTIVATE,
        SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, WM_DISPLAYCHANGE, WM_GETMINMAXINFO, WM_NCCALCSIZE,
        WM_NCDESTROY,
    };

    if msg == WM_NCDESTROY {
        let _ = RemoveWindowSubclass(hwnd, Some(frameless_maximize_subclass_proc), subclass_id);
        return DefSubclassProc(hwnd, msg, wparam, lparam);
    }

    if msg == WM_DISPLAYCHANGE {
        let res = DefSubclassProc(hwnd, msg, wparam, lparam);
        if IsZoomed(hwnd) != 0 {
            let _ = SetWindowPos(
                hwnd,
                std::ptr::null_mut(),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
        }
        return res;
    }

    if msg == WM_GETMINMAXINFO && lparam != 0 {
        let res = DefSubclassProc(hwnd, msg, wparam, lparam);
        let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        if !monitor.is_null() {
            let mut info: MONITORINFO = std::mem::zeroed();
            info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
            if GetMonitorInfoW(monitor, &mut info) != 0 {
                let mmi = &mut *(lparam as *mut MINMAXINFO);
                let work = info.rcWork;
                let mon = info.rcMonitor;
                let work_rect = PixelRect {
                    left: work.left,
                    top: work.top,
                    right: work.right,
                    bottom: work.bottom,
                };
                let mon_rect = PixelRect {
                    left: mon.left,
                    top: mon.top,
                    right: mon.right,
                    bottom: mon.bottom,
                };
                let edge = detect_auto_hide_taskbar_edge();
                let clamped = clamp_maximized_client_rect(work_rect, work_rect, mon_rect, edge);
                mmi.ptMaxPosition.x = clamped.left - mon.left;
                mmi.ptMaxPosition.y = clamped.top - mon.top;
                mmi.ptMaxSize.x = clamped.right - clamped.left;
                mmi.ptMaxSize.y = clamped.bottom - clamped.top;
            }
        }
        return res;
    }

    if msg == WM_NCCALCSIZE && wparam != 0 && lparam != 0 {
        let res = DefSubclassProc(hwnd, msg, wparam, lparam);
        if IsZoomed(hwnd) != 0 {
            let params = &mut *(lparam as *mut NCCALCSIZE_PARAMS);
            let r = params.rgrc[0];
            // Resolve the destination monitor from the PROPOSED rect `r` rather
            // than `MonitorFromWindow(hwnd)`, because Windows has not moved
            // `hwnd` yet during WM_NCCALCSIZE when a maximized window transitions
            // across monitors (e.g. Win+Shift+Left/Right or display wake).
            let monitor = MonitorFromRect(&r, MONITOR_DEFAULTTONEAREST);
            if !monitor.is_null() {
                let mut info: MONITORINFO = std::mem::zeroed();
                info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
                if GetMonitorInfoW(monitor, &mut info) != 0 {
                    let proposed = PixelRect {
                        left: r.left,
                        top: r.top,
                        right: r.right,
                        bottom: r.bottom,
                    };
                    let work = PixelRect {
                        left: info.rcWork.left,
                        top: info.rcWork.top,
                        right: info.rcWork.right,
                        bottom: info.rcWork.bottom,
                    };
                    let mon = PixelRect {
                        left: info.rcMonitor.left,
                        top: info.rcMonitor.top,
                        right: info.rcMonitor.right,
                        bottom: info.rcMonitor.bottom,
                    };
                    let edge = detect_auto_hide_taskbar_edge();
                    let clamped = clamp_maximized_client_rect(proposed, work, mon, edge);
                    params.rgrc[0].left = clamped.left;
                    params.rgrc[0].top = clamped.top;
                    params.rgrc[0].right = clamped.right;
                    params.rgrc[0].bottom = clamped.bottom;
                }
            }
        }
        return res;
    }

    DefSubclassProc(hwnd, msg, wparam, lparam)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamps_200pct_dpi_overhanging_maximized_client_rect_to_work_area() {
        // Real 2360x1640 200% DPI monitor with 96px bottom taskbar and 13px thick-frame overhang.
        let proposed = PixelRect {
            left: -13,
            top: -13,
            right: 2373,
            bottom: 1557,
        };
        let work = PixelRect {
            left: 0,
            top: 0,
            right: 2360,
            bottom: 1544,
        };
        let monitor = PixelRect {
            left: 0,
            top: 0,
            right: 2360,
            bottom: 1640,
        };

        let clamped =
            clamp_maximized_client_rect(proposed, work, monitor, AutoHideTaskbarEdge::None);
        assert_eq!(clamped, work);
    }

    #[test]
    fn reserves_two_pixels_for_autohide_bottom_taskbar() {
        let full = PixelRect {
            left: 0,
            top: 0,
            right: 2560,
            bottom: 1440,
        };
        let proposed = PixelRect {
            left: -8,
            top: -8,
            right: 2568,
            bottom: 1448,
        };

        let clamped =
            clamp_maximized_client_rect(proposed, full, full, AutoHideTaskbarEdge::Bottom);
        assert_eq!(
            clamped,
            PixelRect {
                left: 0,
                top: 0,
                right: 2560,
                bottom: 1438
            }
        );
    }

    #[test]
    fn fits_oversized_startup_window_accounting_for_non_client_frame_delta() {
        // 200% DPI laptop: 1380x860 logical = 2760x1720 inner + 22x11 invisible thick frame.
        let fitted =
            compute_fitted_window_geometry((2782, 1731), (2760, 1720), (0, 0), (2360, 1544), 48)
                .expect("oversized window should be fitted");

        assert_eq!(fitted.inner_width + 22, 2312);
        assert_eq!(fitted.inner_height + 11, 1496);
        assert_eq!(fitted.outer_x, 24);
        assert_eq!(fitted.outer_y, 24);
        assert!(fitted.outer_x + (fitted.inner_width as i32 + 22) <= 2360);
        assert!(fitted.outer_y + (fitted.inner_height as i32 + 11) <= 1544);
    }

    #[test]
    fn preserves_window_that_already_fits_monitor() {
        assert_eq!(
            compute_fitted_window_geometry((1920, 1080), (1900, 1070), (0, 0), (2560, 1400), 48),
            None
        );
    }

    #[test]
    fn alloc_console_options_matches_win32_abi_layout() {
        assert_eq!(std::mem::size_of::<AllocConsoleOptions>(), 12);
        assert_eq!(std::mem::align_of::<AllocConsoleOptions>(), 4);
        let opts = AllocConsoleOptions {
            mode: ALLOC_CONSOLE_MODE_NO_WINDOW,
            use_show_window: 0,
            show_window: 0,
        };
        assert_eq!(opts.mode, 2);
    }

    #[test]
    fn headless_console_guard_is_safe_to_call_when_console_attached() {
        let status = ensure_windows_headless_console();
        assert_ne!(status, HeadlessConsoleStatus::Failed);
    }

    #[test]
    fn keeps_proposed_rect_when_maximized_across_monitors_instead_of_clamping_to_old_monitor() {
        // Reproduces the exact 3-monitor bug captured live on Windows:
        // Window moved maximized from DISPLAY2 (-2560..0) to DISPLAY1 (0..2560),
        // while stale MonitorFromWindow still returned DISPLAY2 work_area (-2560..0).
        let display2_work = PixelRect {
            left: -2560,
            top: 0,
            right: 0,
            bottom: 1392,
        };
        let display2_mon = PixelRect {
            left: -2560,
            top: 0,
            right: 0,
            bottom: 1440,
        };

        // Case A: proposed is on DISPLAY1 with 7px thick-frame overhang (-7..2568).
        // Old code collapsed width to 7px (-7..0); must stay inside proposed without collapsing!
        let proposed_with_frame = PixelRect {
            left: -7,
            top: -7,
            right: 2568,
            bottom: 1400,
        };
        let clamped_a = clamp_maximized_client_rect(
            proposed_with_frame,
            display2_work,
            display2_mon,
            AutoHideTaskbarEdge::None,
        );
        assert_eq!(clamped_a, proposed_with_frame);

        // Case B: proposed starts cleanly at DISPLAY1 (0..2560).
        // Old code fell back to `display2_work` (-2560..0), teleporting WRY_WEBVIEW
        // 2560px off-screen and turning the entire top-level window solid black!
        let proposed_clean = PixelRect {
            left: 0,
            top: 0,
            right: 2560,
            bottom: 1400,
        };
        let clamped_b = clamp_maximized_client_rect(
            proposed_clean,
            display2_work,
            display2_mon,
            AutoHideTaskbarEdge::None,
        );
        assert_eq!(clamped_b, proposed_clean);
    }

    #[test]
    fn clamps_maximized_rect_cleanly_on_left_and_right_secondary_monitors() {
        // Left monitor DISPLAY2 (-2560..0) and right monitor DISPLAY3 (2560..5120).
        for offset in [-2560, 0, 2560] {
            let proposed = PixelRect {
                left: offset - 7,
                top: -7,
                right: offset + 2568,
                bottom: 1400,
            };
            let work = PixelRect {
                left: offset,
                top: 0,
                right: offset + 2560,
                bottom: 1392,
            };
            let mon = PixelRect {
                left: offset,
                top: 0,
                right: offset + 2560,
                bottom: 1440,
            };
            let clamped =
                clamp_maximized_client_rect(proposed, work, mon, AutoHideTaskbarEdge::None);
            assert_eq!(clamped, work);
            assert!(clamped.left >= proposed.left && clamped.right <= proposed.right);
            assert!(clamped.top >= proposed.top && clamped.bottom <= proposed.bottom);
        }
    }

    #[test]
    fn webview2_recovery_limiter_bounds_retries_within_sliding_window() {
        let mut limiter = WebView2RecoveryLimiter::default();
        assert!(limiter.allow(1_000));
        assert!(limiter.allow(5_000));
        assert!(limiter.allow(10_000));
        assert!(!limiter.allow(15_000));
        assert!(limiter.allow(32_000));
    }

    #[test]
    fn resolves_debug_cdp_port_and_preserves_wry_default_args() {
        assert_eq!(resolve_debug_cdp_port(Some("0"), true, true), None);
        assert_eq!(resolve_debug_cdp_port(Some("false"), true, true), None);
        assert_eq!(
            resolve_debug_cdp_port(Some("9444"), false, false),
            Some(9444)
        );
        assert_eq!(
            resolve_debug_cdp_port(None, true, false),
            Some(crate::debug_bridge::CDP_PORT)
        );
        assert_eq!(
            resolve_debug_cdp_port(None, false, true),
            Some(crate::debug_bridge::CDP_PORT)
        );
        assert_eq!(resolve_debug_cdp_port(None, false, false), None);

        let args = build_webview2_browser_args(None, 9333);
        assert!(args.contains("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection"));
        assert!(args.contains("--autoplay-policy=no-user-gesture-required"));
        assert!(args.contains("--remote-debugging-port=9333"));

        let deduped = build_webview2_browser_args(Some("--remote-debugging-port=9333"), 9444);
        assert_eq!(deduped, "--remote-debugging-port=9333");
    }
}
