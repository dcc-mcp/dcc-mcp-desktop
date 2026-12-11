//! Native non-invasive DCC live viewport capture (`PrintWindow` / DWM) and
//! zero-latency magnetic side-by-side window snapping for Tauri Desktop.
//!
//! Works directly inside packaged desktop builds without requiring an external
//! Node studio bridge. DCC matching is parameterized across all supported hosts
//! (Unreal, Maya, Blender, Houdini, 3ds Max, Krita, ZBrush, Nuke, Photoshop, etc.).

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Wry};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(windows), allow(dead_code))]
pub struct DccRemoteInputEvent {
    pub kind: String,
    #[serde(default)]
    pub nx: f64,
    #[serde(default)]
    pub ny: f64,
    #[serde(default)]
    pub end_nx: Option<f64>,
    #[serde(default)]
    pub end_ny: Option<f64>,
    #[serde(default)]
    pub button: Option<String>,
    #[serde(default)]
    pub delta_y: Option<f64>,
    #[serde(default)]
    pub key: Option<String>,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub ctrl: bool,
    #[serde(default)]
    pub shift: bool,
    #[serde(default)]
    pub alt: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DccRemoteInputResult {
    pub ok: bool,
    pub dcc: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DccLiveFramePayload {
    pub ok: bool,
    pub dcc: String,
    pub live_window_found: bool,
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub window_title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub frame_url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapDccWindowResult {
    pub ok: bool,
    pub dcc: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[tauri::command]
pub async fn capture_dcc_live_frame(dcc: String) -> DccLiveFramePayload {
    let target = dcc.trim().to_lowercase();
    tauri::async_runtime::spawn_blocking(move || capture_live_frame_impl(&target))
        .await
        .unwrap_or_else(|_| DccLiveFramePayload {
            ok: false,
            dcc,
            live_window_found: false,
            source: "none".to_string(),
            window_title: None,
            pid: None,
            frame_url: None,
        })
}

#[tauri::command]
pub async fn snap_dcc_window(
    app: AppHandle<Wry>,
    dcc: String,
    mode: Option<String>,
) -> SnapDccWindowResult {
    let target = dcc.trim().to_lowercase();
    let mode_str = mode.unwrap_or_else(|| "snap-side-by-side".to_string());
    tauri::async_runtime::spawn_blocking(move || snap_window_impl(&app, &target, &mode_str))
        .await
        .unwrap_or_else(|_| SnapDccWindowResult {
            ok: false,
            dcc,
            mode: None,
            title: None,
            reason: Some("window snap task failed".to_string()),
        })
}

#[tauri::command]
pub async fn send_dcc_viewport_input(
    dcc: String,
    event: DccRemoteInputEvent,
) -> DccRemoteInputResult {
    let target = dcc.trim().to_lowercase();
    tauri::async_runtime::spawn_blocking(move || send_input_impl(&target, &event))
        .await
        .unwrap_or_else(|_| DccRemoteInputResult {
            ok: false,
            dcc,
            reason: Some("viewport input task failed".to_string()),
        })
}

#[cfg(windows)]
fn dcc_match_patterns(dcc: &str) -> (&'static [&'static str], &'static [&'static str]) {
    match dcc {
        "unreal" | "ue" | "ue5" | "ue4" => (
            &["unrealeditor", "ue4editor", "ue5editor"],
            &["unreal editor", "unreal engine", " - unreal"],
        ),
        "maya" => (&["maya"], &["autodesk maya", "maya"]),
        "blender" => (&["blender"], &["blender"]),
        "houdini" => (
            &["houdini", "houdinifx", "houdinicore", "hindie"],
            &["houdini"],
        ),
        "3dsmax" | "max" => (&["3dsmax"], &["3ds max", "autodesk 3ds max"]),
        "krita" => (&["krita"], &["krita"]),
        "zbrush" => (&["zbrush"], &["zbrush"]),
        "nuke" => (&["nuke"], &["nuke"]),
        "photoshop" | "ps" => (&["photoshop"], &["adobe photoshop", "photoshop"]),
        "substance" | "substance3dpainter" => {
            (&["substance 3d painter", "substance"], &["substance 3d"])
        }
        "cinema4d" | "c4d" => (&["cinema 4d"], &["cinema 4d"]),
        _ => (&[], &[]),
    }
}

#[cfg(windows)]
struct FoundWindow {
    hwnd: isize,
    pid: u32,
    title: String,
    area: i64,
}

#[cfg(windows)]
fn query_process_basename(pid: u32) -> Option<String> {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
    };

    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        let mut buf = [0u16; 512];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut len) != 0;
        let _ = CloseHandle(handle);
        if !ok || len == 0 {
            return None;
        }
        let full = String::from_utf16_lossy(&buf[..len as usize]);
        let basename = full
            .rsplit(['\\', '/'])
            .next()
            .unwrap_or(&full)
            .trim_end_matches(".exe")
            .trim_end_matches(".EXE")
            .to_lowercase();
        Some(basename)
    }
}

#[cfg(windows)]
fn find_dcc_window(dcc: &str) -> Option<FoundWindow> {
    use windows_sys::core::BOOL;
    use windows_sys::Win32::Foundation::{HWND, LPARAM, RECT};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowRect, GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId,
        IsWindowVisible,
    };

    struct SearchCtx {
        dcc: String,
        self_pid: u32,
        best: Option<FoundWindow>,
    }

    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let ctx = &mut *(lparam as *mut SearchCtx);
        if IsWindowVisible(hwnd) == 0 {
            return 1;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid == 0 || pid == ctx.self_pid {
            return 1;
        }

        let mut rect = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        if GetWindowRect(hwnd, &mut rect) == 0 {
            return 1;
        }
        let width = (rect.right - rect.left) as i64;
        let height = (rect.bottom - rect.top) as i64;
        if width < 220 || height < 140 {
            return 1;
        }

        let title_len = GetWindowTextLengthW(hwnd);
        let title = if title_len > 0 {
            let mut buf = vec![0u16; (title_len + 1) as usize];
            let copied = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
            String::from_utf16_lossy(&buf[..copied.max(0) as usize])
        } else {
            String::new()
        };
        let lower_title = title.to_lowercase();
        if lower_title.contains("dcc buddy") || lower_title.contains("dcc-mcp") {
            return 1;
        }

        let exe = query_process_basename(pid).unwrap_or_default();
        let (exe_pats, title_pats) = dcc_match_patterns(&ctx.dcc);

        let matched = if !exe_pats.is_empty() || !title_pats.is_empty() {
            exe_pats.iter().any(|p| exe.contains(p))
                || title_pats.iter().any(|p| lower_title.contains(p))
        } else {
            !ctx.dcc.is_empty() && (exe.contains(&ctx.dcc) || lower_title.contains(&ctx.dcc))
        };

        if !matched {
            return 1;
        }

        let area = width * height;
        let replace = ctx.best.as_ref().map(|b| area > b.area).unwrap_or(true);
        if replace {
            ctx.best = Some(FoundWindow {
                hwnd: hwnd as isize,
                pid,
                title: if title.is_empty() { exe } else { title },
                area,
            });
        }
        1
    }

    let mut ctx = SearchCtx {
        dcc: dcc.to_lowercase(),
        self_pid: std::process::id(),
        best: None,
    };

    unsafe {
        let _ = EnumWindows(Some(enum_proc), (&mut ctx as *mut SearchCtx) as LPARAM);
    }
    ctx.best
}

#[cfg(windows)]
fn capture_hwnd_as_bmp_data_url(hwnd_raw: isize) -> Option<String> {
    use base64::Engine as _;
    use windows_sys::Win32::Foundation::{HWND, RECT};
    use windows_sys::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC,
        GetDIBits, ReleaseDC, SelectObject, SetStretchBltMode, StretchBlt, BITMAPINFO,
        BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HALFTONE, SRCCOPY,
    };
    use windows_sys::Win32::Storage::Xps::PrintWindow;
    use windows_sys::Win32::UI::WindowsAndMessaging::GetWindowRect;

    const PW_RENDERFULLCONTENT: u32 = 2;
    const MAX_CAPTURE_WIDTH: i32 = 960;

    unsafe {
        let hwnd = hwnd_raw as HWND;
        let mut rect = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        if GetWindowRect(hwnd, &mut rect) == 0 {
            return None;
        }
        let src_w = rect.right - rect.left;
        let src_h = rect.bottom - rect.top;
        if src_w <= 0 || src_h <= 0 {
            return None;
        }

        let (dst_w, dst_h) = if src_w > MAX_CAPTURE_WIDTH {
            let scale = MAX_CAPTURE_WIDTH as f64 / src_w as f64;
            (
                MAX_CAPTURE_WIDTH,
                ((src_h as f64) * scale).round().max(1.0) as i32,
            )
        } else {
            (src_w, src_h)
        };

        let screen_dc = GetDC(std::ptr::null_mut());
        if screen_dc.is_null() {
            return None;
        }

        let src_dc = CreateCompatibleDC(screen_dc);
        let src_bmp = CreateCompatibleBitmap(screen_dc, src_w, src_h);
        if src_dc.is_null() || src_bmp.is_null() {
            if !src_bmp.is_null() {
                DeleteObject(src_bmp);
            }
            if !src_dc.is_null() {
                DeleteDC(src_dc);
            }
            ReleaseDC(std::ptr::null_mut(), screen_dc);
            return None;
        }
        let old_src = SelectObject(src_dc, src_bmp);

        let printed = PrintWindow(hwnd, src_dc, PW_RENDERFULLCONTENT) != 0
            || PrintWindow(hwnd, src_dc, 0) != 0;
        if !printed {
            let win_dc = GetDC(hwnd);
            if !win_dc.is_null() {
                let _ = BitBlt(src_dc, 0, 0, src_w, src_h, win_dc, 0, 0, SRCCOPY);
                ReleaseDC(hwnd, win_dc);
            }
        }

        let dst_dc = CreateCompatibleDC(screen_dc);
        let dst_bmp = CreateCompatibleBitmap(screen_dc, dst_w, dst_h);
        let mut encoded_result = None;

        if !dst_dc.is_null() && !dst_bmp.is_null() {
            let old_dst = SelectObject(dst_dc, dst_bmp);
            SetStretchBltMode(dst_dc, HALFTONE);
            let _ = StretchBlt(
                dst_dc, 0, 0, dst_w, dst_h, src_dc, 0, 0, src_w, src_h, SRCCOPY,
            );

            let row_stride = ((dst_w * 3 + 3) & !3) as usize;
            let pixel_bytes = row_stride * (dst_h as usize);
            let mut pixels = vec![0u8; pixel_bytes];

            let mut bmi = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: dst_w,
                    biHeight: dst_h,
                    biPlanes: 1,
                    biBitCount: 24,
                    biCompression: BI_RGB,
                    biSizeImage: pixel_bytes as u32,
                    biXPelsPerMeter: 0,
                    biYPelsPerMeter: 0,
                    biClrUsed: 0,
                    biClrImportant: 0,
                },
                bmiColors: [std::mem::zeroed()],
            };

            let lines = GetDIBits(
                dst_dc,
                dst_bmp,
                0,
                dst_h as u32,
                pixels.as_mut_ptr() as *mut _,
                &mut bmi,
                DIB_RGB_COLORS,
            );

            if lines > 0 {
                let file_size = 54u32 + (pixel_bytes as u32);
                let mut bmp_bytes = Vec::with_capacity(file_size as usize);
                bmp_bytes.extend_from_slice(b"BM");
                bmp_bytes.extend_from_slice(&file_size.to_le_bytes());
                bmp_bytes.extend_from_slice(&0u32.to_le_bytes());
                bmp_bytes.extend_from_slice(&54u32.to_le_bytes());
                bmp_bytes.extend_from_slice(&40u32.to_le_bytes());
                bmp_bytes.extend_from_slice(&dst_w.to_le_bytes());
                bmp_bytes.extend_from_slice(&dst_h.to_le_bytes());
                bmp_bytes.extend_from_slice(&1u16.to_le_bytes());
                bmp_bytes.extend_from_slice(&24u16.to_le_bytes());
                bmp_bytes.extend_from_slice(&0u32.to_le_bytes());
                bmp_bytes.extend_from_slice(&(pixel_bytes as u32).to_le_bytes());
                bmp_bytes.extend_from_slice(&0i32.to_le_bytes());
                bmp_bytes.extend_from_slice(&0i32.to_le_bytes());
                bmp_bytes.extend_from_slice(&0u32.to_le_bytes());
                bmp_bytes.extend_from_slice(&0u32.to_le_bytes());
                bmp_bytes.extend_from_slice(&pixels);

                let b64 = base64::engine::general_purpose::STANDARD.encode(bmp_bytes);
                encoded_result = Some(format!("data:image/bmp;base64,{b64}"));
            }

            SelectObject(dst_dc, old_dst);
        }

        if !dst_bmp.is_null() {
            DeleteObject(dst_bmp);
        }
        if !dst_dc.is_null() {
            DeleteDC(dst_dc);
        }
        SelectObject(src_dc, old_src);
        DeleteObject(src_bmp);
        DeleteDC(src_dc);
        ReleaseDC(std::ptr::null_mut(), screen_dc);

        encoded_result
    }
}

#[cfg(windows)]
fn capture_live_frame_impl(dcc: &str) -> DccLiveFramePayload {
    let Some(found) = find_dcc_window(dcc) else {
        return DccLiveFramePayload {
            ok: false,
            dcc: dcc.to_string(),
            live_window_found: false,
            source: "none".to_string(),
            window_title: None,
            pid: None,
            frame_url: None,
        };
    };

    let frame_url = capture_hwnd_as_bmp_data_url(found.hwnd);
    DccLiveFramePayload {
        ok: frame_url.is_some(),
        dcc: dcc.to_string(),
        live_window_found: true,
        source: "win32_dwm".to_string(),
        window_title: Some(found.title),
        pid: Some(found.pid),
        frame_url,
    }
}

#[cfg(not(windows))]
fn capture_live_frame_impl(dcc: &str) -> DccLiveFramePayload {
    DccLiveFramePayload {
        ok: false,
        dcc: dcc.to_string(),
        live_window_found: false,
        source: "none".to_string(),
        window_title: None,
        pid: None,
        frame_url: None,
    }
}

#[cfg(windows)]
fn snap_window_impl(app: &AppHandle<Wry>, dcc: &str, mode: &str) -> SnapDccWindowResult {
    use tauri::Manager;
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        IsIconic, SetForegroundWindow, SetWindowPos, ShowWindow, SWP_NOZORDER, SW_RESTORE,
    };

    let Some(found) = find_dcc_window(dcc) else {
        return SnapDccWindowResult {
            ok: false,
            dcc: dcc.to_string(),
            mode: Some(mode.to_string()),
            title: None,
            reason: Some(format!("No visible {} window found", dcc.to_uppercase())),
        };
    };

    let target_hwnd = found.hwnd as HWND;
    unsafe {
        if IsIconic(target_hwnd) != 0 {
            ShowWindow(target_hwnd, SW_RESTORE);
        }

        if mode == "snap-side-by-side" {
            let monitor = MonitorFromWindow(target_hwnd, MONITOR_DEFAULTTONEAREST);
            if !monitor.is_null() {
                let mut info: MONITORINFO = std::mem::zeroed();
                info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
                if GetMonitorInfoW(monitor, &mut info) != 0 {
                    let work = info.rcWork;
                    let total_w = work.right - work.left;
                    let total_h = work.bottom - work.top;
                    let left_w = ((total_w as f64) * 0.38).round() as i32;
                    let right_w = total_w - left_w;

                    if let Some(main_win) = app.get_webview_window("main") {
                        if let Ok(main_hwnd_raw) = main_win.hwnd() {
                            let main_hwnd = main_hwnd_raw.0 as HWND;
                            ShowWindow(main_hwnd, SW_RESTORE);
                            SetWindowPos(
                                main_hwnd,
                                std::ptr::null_mut(),
                                work.left,
                                work.top,
                                left_w,
                                total_h,
                                SWP_NOZORDER,
                            );
                        }
                    }

                    SetWindowPos(
                        target_hwnd,
                        std::ptr::null_mut(),
                        work.left + left_w,
                        work.top,
                        right_w,
                        total_h,
                        SWP_NOZORDER,
                    );
                }
            }
        }

        let _ = SetForegroundWindow(target_hwnd);
    }

    SnapDccWindowResult {
        ok: true,
        dcc: dcc.to_string(),
        mode: Some(mode.to_string()),
        title: Some(found.title),
        reason: None,
    }
}

#[cfg(not(windows))]
fn snap_window_impl(_app: &AppHandle<Wry>, dcc: &str, mode: &str) -> SnapDccWindowResult {
    SnapDccWindowResult {
        ok: false,
        dcc: dcc.to_string(),
        mode: Some(mode.to_string()),
        title: None,
        reason: Some("Native window snapping is currently supported on Windows".to_string()),
    }
}

#[cfg(windows)]
fn to_virtual_desktop_abs(px: i32, py: i32) -> (i32, i32) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetSystemMetrics, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN,
        SM_YVIRTUALSCREEN,
    };
    unsafe {
        let vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
        let vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
        let vw = GetSystemMetrics(SM_CXVIRTUALSCREEN).max(1);
        let vh = GetSystemMetrics(SM_CYVIRTUALSCREEN).max(1);
        let ax = (((px - vx) as f64) * 65535.0 / ((vw - 1).max(1) as f64)).round() as i32;
        let ay = (((py - vy) as f64) * 65535.0 / ((vh - 1).max(1) as f64)).round() as i32;
        (ax.clamp(0, 65535), ay.clamp(0, 65535))
    }
}

#[cfg(windows)]
fn send_mouse_input(dx: i32, dy: i32, flags: u32, mouse_data: u32) {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_MOUSE, MOUSEINPUT,
    };
    unsafe {
        let input = INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT {
                    dx,
                    dy,
                    mouseData: mouse_data,
                    dwFlags: flags,
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        };
        let _ = SendInput(1, &input, std::mem::size_of::<INPUT>() as i32);
    }
}

#[cfg(windows)]
fn send_vk_input(vk: u16, key_up: bool) {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP,
    };
    unsafe {
        let input = INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: vk,
                    wScan: 0,
                    dwFlags: if key_up { KEYEVENTF_KEYUP } else { 0 },
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        };
        let _ = SendInput(1, &input, std::mem::size_of::<INPUT>() as i32);
    }
}

#[cfg(windows)]
fn map_key_to_vk(key: &str) -> Option<u16> {
    let trimmed = key.trim();
    if trimmed.len() == 1 {
        let ch = trimmed.chars().next()?.to_ascii_uppercase();
        if ch.is_ascii_alphanumeric() {
            return Some(ch as u16);
        }
        if ch == ' ' {
            return Some(0x20);
        }
    }
    match trimmed.to_lowercase().as_str() {
        "escape" | "esc" => Some(0x1B),
        "enter" | "return" => Some(0x0D),
        "space" | " " => Some(0x20),
        "tab" => Some(0x09),
        "backspace" => Some(0x08),
        "delete" | "del" => Some(0x2E),
        "arrowleft" | "left" => Some(0x25),
        "arrowup" | "up" => Some(0x26),
        "arrowright" | "right" => Some(0x27),
        "arrowdown" | "down" => Some(0x28),
        "home" => Some(0x24),
        "end" => Some(0x23),
        "pageup" => Some(0x21),
        "pagedown" => Some(0x22),
        "f1" => Some(0x70),
        "f2" => Some(0x71),
        "f3" => Some(0x72),
        "f4" => Some(0x73),
        "f5" => Some(0x74),
        "f6" => Some(0x75),
        "f7" => Some(0x76),
        "f8" => Some(0x77),
        "f9" => Some(0x78),
        "f10" => Some(0x79),
        "f11" => Some(0x7A),
        "f12" => Some(0x7B),
        _ => None,
    }
}

#[cfg(windows)]
fn send_input_impl(dcc: &str, event: &DccRemoteInputEvent) -> DccRemoteInputResult {
    use windows_sys::Win32::Foundation::{HWND, RECT};
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE,
        MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MIDDLEDOWN,
        MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_MOVE, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP,
        MOUSEEVENTF_VIRTUALDESK, MOUSEEVENTF_WHEEL, VK_CONTROL, VK_MENU, VK_SHIFT,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowRect, IsIconic, SetForegroundWindow, ShowWindow, SW_RESTORE,
    };

    let Some(found) = find_dcc_window(dcc) else {
        return DccRemoteInputResult {
            ok: false,
            dcc: dcc.to_string(),
            reason: Some(format!("No visible {} window found", dcc.to_uppercase())),
        };
    };

    let hwnd = found.hwnd as HWND;
    let mut rect = RECT {
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
    };
    unsafe {
        if IsIconic(hwnd) != 0 {
            ShowWindow(hwnd, SW_RESTORE);
            std::thread::sleep(std::time::Duration::from_millis(40));
        }
        let _ = SetForegroundWindow(hwnd);
        if GetWindowRect(hwnd, &mut rect) == 0 {
            return DccRemoteInputResult {
                ok: false,
                dcc: dcc.to_string(),
                reason: Some("Failed to read target window bounds".to_string()),
            };
        }
    }

    let w = (rect.right - rect.left).max(1) as f64;
    let h = (rect.bottom - rect.top).max(1) as f64;
    let map_point = |nx: f64, ny: f64| -> (i32, i32) {
        let px = rect.left + (nx.clamp(0.0, 1.0) * (w - 1.0)).round() as i32;
        let py = rect.top + (ny.clamp(0.0, 1.0) * (h - 1.0)).round() as i32;
        to_virtual_desktop_abs(px, py)
    };

    let base_move = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;

    match event.kind.as_str() {
        "click" | "dblclick" | "rightclick" => {
            let (ax, ay) = map_point(event.nx, event.ny);
            let (down, up) =
                if event.kind == "rightclick" || event.button.as_deref() == Some("right") {
                    (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP)
                } else if event.button.as_deref() == Some("middle") {
                    (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP)
                } else {
                    (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP)
                };

            send_mouse_input(ax, ay, base_move, 0);
            send_mouse_input(ax, ay, base_move | down, 0);
            send_mouse_input(ax, ay, base_move | up, 0);
            if event.kind == "dblclick" {
                std::thread::sleep(std::time::Duration::from_millis(35));
                send_mouse_input(ax, ay, base_move | down, 0);
                send_mouse_input(ax, ay, base_move | up, 0);
            }
        }
        "drag" => {
            let (ax1, ay1) = map_point(event.nx, event.ny);
            let (ax2, ay2) = map_point(
                event.end_nx.unwrap_or(event.nx),
                event.end_ny.unwrap_or(event.ny),
            );
            let (down, up) = match event.button.as_deref() {
                Some("right") => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
                Some("middle") => (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP),
                _ => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
            };
            send_mouse_input(ax1, ay1, base_move, 0);
            send_mouse_input(ax1, ay1, base_move | down, 0);
            let steps = 8;
            for i in 1..=steps {
                let t = i as f64 / steps as f64;
                let ix = ax1 + (((ax2 - ax1) as f64) * t).round() as i32;
                let iy = ay1 + (((ay2 - ay1) as f64) * t).round() as i32;
                send_mouse_input(ix, iy, base_move, 0);
                std::thread::sleep(std::time::Duration::from_millis(8));
            }
            send_mouse_input(ax2, ay2, base_move | up, 0);
        }
        "wheel" => {
            let (ax, ay) = map_point(event.nx, event.ny);
            let delta = event.delta_y.unwrap_or(0.0);
            // Browser positive deltaY scrolls down, Win32 WHEEL_DELTA negative scrolls down.
            let wheel_amount: i32 = if delta > 0.0 { -120 } else { 120 };
            send_mouse_input(ax, ay, base_move, 0);
            send_mouse_input(ax, ay, MOUSEEVENTF_WHEEL, wheel_amount as u32);
        }
        "key" => {
            if let Some(ref key_name) = event.key {
                if let Some(vk) = map_key_to_vk(key_name) {
                    if event.ctrl {
                        send_vk_input(VK_CONTROL, false);
                    }
                    if event.shift {
                        send_vk_input(VK_SHIFT, false);
                    }
                    if event.alt {
                        send_vk_input(VK_MENU, false);
                    }
                    send_vk_input(vk, false);
                    send_vk_input(vk, true);
                    if event.alt {
                        send_vk_input(VK_MENU, true);
                    }
                    if event.shift {
                        send_vk_input(VK_SHIFT, true);
                    }
                    if event.ctrl {
                        send_vk_input(VK_CONTROL, true);
                    }
                }
            }
        }
        "text" => {
            if let Some(ref text) = event.text {
                for unit in text.encode_utf16() {
                    unsafe {
                        let down = INPUT {
                            r#type: INPUT_KEYBOARD,
                            Anonymous: INPUT_0 {
                                ki: KEYBDINPUT {
                                    wVk: 0,
                                    wScan: unit,
                                    dwFlags: KEYEVENTF_UNICODE,
                                    time: 0,
                                    dwExtraInfo: 0,
                                },
                            },
                        };
                        let up = INPUT {
                            r#type: INPUT_KEYBOARD,
                            Anonymous: INPUT_0 {
                                ki: KEYBDINPUT {
                                    wVk: 0,
                                    wScan: unit,
                                    dwFlags: KEYEVENTF_UNICODE | KEYEVENTF_KEYUP,
                                    time: 0,
                                    dwExtraInfo: 0,
                                },
                            },
                        };
                        let _ = SendInput(1, &down, std::mem::size_of::<INPUT>() as i32);
                        let _ = SendInput(1, &up, std::mem::size_of::<INPUT>() as i32);
                    }
                }
            }
        }
        other => {
            return DccRemoteInputResult {
                ok: false,
                dcc: dcc.to_string(),
                reason: Some(format!("Unsupported viewport input kind: {other}")),
            };
        }
    }

    DccRemoteInputResult {
        ok: true,
        dcc: dcc.to_string(),
        reason: None,
    }
}

#[cfg(not(windows))]
fn send_input_impl(dcc: &str, _event: &DccRemoteInputEvent) -> DccRemoteInputResult {
    DccRemoteInputResult {
        ok: false,
        dcc: dcc.to_string(),
        reason: Some(
            "Native viewport input pass-through is currently supported on Windows".to_string(),
        ),
    }
}
