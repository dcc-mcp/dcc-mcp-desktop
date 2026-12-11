//! Native non-invasive DCC live viewport capture (`PrintWindow` / DWM) and
//! zero-latency magnetic side-by-side window snapping for Tauri Desktop.
//!
//! Works directly inside packaged desktop builds without requiring an external
//! Node studio bridge. DCC matching is parameterized across all supported hosts
//! (Unreal, Maya, Blender, Houdini, 3ds Max, Krita, ZBrush, Nuke, Photoshop, etc.).

use serde::Serialize;
use tauri::{AppHandle, Wry};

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
        EnumWindows, GetWindowRect, GetWindowTextLengthW, GetWindowTextW,
        GetWindowThreadProcessId, IsWindowVisible,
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
            (MAX_CAPTURE_WIDTH, ((src_h as f64) * scale).round().max(1.0) as i32)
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
                bmp_bytes.extend_from_slice(&(dst_w as i32).to_le_bytes());
                bmp_bytes.extend_from_slice(&(dst_h as i32).to_le_bytes());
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
