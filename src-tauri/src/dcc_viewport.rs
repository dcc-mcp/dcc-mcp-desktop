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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub iconic: Option<bool>,
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub window_title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub frame_ms: Option<u64>,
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

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RunningDccWindow {
    pub dcc_app: String,
    pub pid: u32,
    pub title: String,
    pub iconic: bool,
}

#[tauri::command]
pub async fn list_running_dcc_windows() -> Vec<RunningDccWindow> {
    tauri::async_runtime::spawn_blocking(list_running_dcc_windows_impl)
        .await
        .unwrap_or_default()
}

#[tauri::command]
pub async fn get_dcc_viewport_stream_url(
    dcc: String,
    pid: Option<u32>,
    fps: Option<u32>,
    max_width: Option<u32>,
) -> Option<String> {
    #[cfg(windows)]
    {
        let port = ensure_local_mjpeg_server()?;
        let clean_dcc = dcc.trim().to_lowercase();
        let target_fps = fps.unwrap_or(60).clamp(1, 60);
        let cap_width = max_width.unwrap_or(1080).clamp(320, 1440);
        let mut url = format!(
            "http://127.0.0.1:{port}/stream?dcc={clean_dcc}&fps={target_fps}&w={cap_width}"
        );
        if let Some(p) = pid {
            if p > 0 {
                url.push_str(&format!("&pid={p}"));
            }
        }
        Some(url)
    }
    #[cfg(not(windows))]
    {
        let _ = (dcc, pid, fps, max_width);
        None
    }
}

#[tauri::command]
pub async fn capture_dcc_live_frame(
    dcc: String,
    pid: Option<u32>,
    max_width: Option<u32>,
    quality: Option<u8>,
) -> DccLiveFramePayload {
    let target = dcc.trim().to_lowercase();
    let cap_width = max_width.unwrap_or(1080).clamp(320, 1440) as i32;
    let jpeg_quality = quality.unwrap_or(78).clamp(45, 92);
    tauri::async_runtime::spawn_blocking(move || {
        capture_live_frame_impl(&target, pid, cap_width, jpeg_quality)
    })
    .await
    .unwrap_or_else(|_| DccLiveFramePayload {
        ok: false,
        dcc,
        live_window_found: false,
        iconic: None,
        source: "none".to_string(),
        window_title: None,
        pid: None,
        width: None,
        height: None,
        frame_ms: None,
        frame_url: None,
    })
}

#[tauri::command]
pub async fn wake_dcc_window_behind(dcc: String, pid: Option<u32>) -> SnapDccWindowResult {
    let target = dcc.trim().to_lowercase();
    tauri::async_runtime::spawn_blocking(move || wake_window_behind_impl(&target, pid))
        .await
        .unwrap_or_else(|_| SnapDccWindowResult {
            ok: false,
            dcc,
            mode: Some("wake-behind".to_string()),
            title: None,
            reason: Some("wake window task failed".to_string()),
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

struct DccWindowMatcher {
    canonical_id: &'static str,
    #[cfg_attr(not(windows), allow(dead_code))]
    aliases: &'static [&'static str],
    exe_patterns: &'static [&'static str],
    title_patterns: &'static [&'static str],
}

const KNOWN_DCC_MATCHERS: &[DccWindowMatcher] = &[
    DccWindowMatcher {
        canonical_id: "unreal",
        aliases: &["unreal", "ue", "ue5", "ue4"],
        exe_patterns: &["unrealeditor", "ue4editor", "ue5editor", "unrealgame"],
        title_patterns: &[
            "unreal editor",
            "unreal engine",
            " - unreal",
            "+++ue5",
            "+++ue4",
            "虚幻编辑器",
        ],
    },
    DccWindowMatcher {
        canonical_id: "maya",
        aliases: &["maya"],
        exe_patterns: &["maya"],
        title_patterns: &["autodesk maya"],
    },
    DccWindowMatcher {
        canonical_id: "blender",
        aliases: &["blender"],
        exe_patterns: &["blender"],
        title_patterns: &["blender"],
    },
    DccWindowMatcher {
        canonical_id: "houdini",
        aliases: &["houdini"],
        exe_patterns: &[
            "houdini",
            "houdinifx",
            "houdinicore",
            "hindie",
            "hcore",
            "hescape",
        ],
        title_patterns: &["houdini"],
    },
    DccWindowMatcher {
        canonical_id: "3dsmax",
        aliases: &["3dsmax", "max"],
        exe_patterns: &["3dsmax"],
        title_patterns: &["3ds max", "autodesk 3ds max"],
    },
    DccWindowMatcher {
        canonical_id: "speedtree",
        aliases: &["speedtree"],
        exe_patterns: &["speedtree_modeler", "speedtree"],
        title_patterns: &["speedtree modeler", "speedtree"],
    },
    DccWindowMatcher {
        canonical_id: "krita",
        aliases: &["krita"],
        exe_patterns: &["krita"],
        title_patterns: &["krita"],
    },
    DccWindowMatcher {
        canonical_id: "zbrush",
        aliases: &["zbrush"],
        exe_patterns: &["zbrush"],
        title_patterns: &["zbrush"],
    },
    DccWindowMatcher {
        canonical_id: "nuke",
        aliases: &["nuke"],
        exe_patterns: &["nuke"],
        title_patterns: &["nuke"],
    },
    DccWindowMatcher {
        canonical_id: "photoshop",
        aliases: &["photoshop", "ps"],
        exe_patterns: &["photoshop"],
        title_patterns: &["adobe photoshop"],
    },
    DccWindowMatcher {
        canonical_id: "substance3dpainter",
        aliases: &["substance", "substance3dpainter"],
        exe_patterns: &["adobe substance 3d painter", "substance 3d painter"],
        title_patterns: &["substance 3d painter"],
    },
    DccWindowMatcher {
        canonical_id: "substance3ddesigner",
        aliases: &["substance3ddesigner"],
        exe_patterns: &["adobe substance 3d designer", "substance 3d designer"],
        title_patterns: &["substance 3d designer"],
    },
    DccWindowMatcher {
        canonical_id: "cinema4d",
        aliases: &["cinema4d", "c4d"],
        exe_patterns: &["cinema 4d"],
        title_patterns: &["cinema 4d"],
    },
    DccWindowMatcher {
        canonical_id: "godot",
        aliases: &["godot"],
        exe_patterns: &["godot"],
        title_patterns: &["godot engine"],
    },
    DccWindowMatcher {
        canonical_id: "unity",
        aliases: &["unity"],
        exe_patterns: &["unity"],
        title_patterns: &["unity "],
    },
    DccWindowMatcher {
        canonical_id: "aftereffects",
        aliases: &["aftereffects", "ae"],
        exe_patterns: &["afterfx"],
        title_patterns: &["adobe after effects"],
    },
    DccWindowMatcher {
        canonical_id: "premiere",
        aliases: &["premiere", "pr"],
        exe_patterns: &["adobe premiere pro"],
        title_patterns: &["adobe premiere pro"],
    },
    DccWindowMatcher {
        canonical_id: "davinci",
        aliases: &["davinci", "resolve"],
        exe_patterns: &["resolve"],
        title_patterns: &["davinci resolve"],
    },
    DccWindowMatcher {
        canonical_id: "mari",
        aliases: &["mari"],
        exe_patterns: &["mari"],
        title_patterns: &["foundry mari"],
    },
    DccWindowMatcher {
        canonical_id: "katana",
        aliases: &["katana"],
        exe_patterns: &["katanabin", "katana"],
        title_patterns: &["foundry katana"],
    },
    DccWindowMatcher {
        canonical_id: "marmoset",
        aliases: &["marmoset", "toolbag"],
        exe_patterns: &["toolbag"],
        title_patterns: &["marmoset toolbag"],
    },
    DccWindowMatcher {
        canonical_id: "freecad",
        aliases: &["freecad"],
        exe_patterns: &["freecad"],
        title_patterns: &["freecad"],
    },
    DccWindowMatcher {
        canonical_id: "gimp",
        aliases: &["gimp"],
        exe_patterns: &["gimp"],
        title_patterns: &["gnu image manipulation program"],
    },
    DccWindowMatcher {
        canonical_id: "inkscape",
        aliases: &["inkscape"],
        exe_patterns: &["inkscape"],
        title_patterns: &["inkscape"],
    },
];

fn is_ignored_helper_process(exe: &str, lower_title: &str) -> bool {
    matches!(
        exe.strip_suffix(".exe").unwrap_or(exe),
        "windowsterminal"
            | "conhost"
            | "cmd"
            | "pwsh"
            | "powershell"
            | "openconsole"
            | "mintty"
            | "wt"
            | "code"
            | "msedge"
            | "chrome"
            | "firefox"
            | "explorer"
            | "dcc-mcp-desktop"
    ) || lower_title.ends_with(".exe")
        || lower_title.contains("dcc buddy")
        || lower_title.contains("dcc-mcp")
}

#[cfg_attr(not(windows), allow(dead_code))]
fn classify_dcc_window(exe_basename: &str, window_title: &str) -> Option<&'static str> {
    let exe = exe_basename.trim().to_ascii_lowercase();
    let lower_title = window_title.trim().to_ascii_lowercase();
    if exe.is_empty() && lower_title.is_empty() {
        return None;
    }
    if is_ignored_helper_process(&exe, &lower_title) {
        return None;
    }
    for matcher in KNOWN_DCC_MATCHERS {
        if matcher
            .exe_patterns
            .iter()
            .any(|p| exe == *p || exe.starts_with(p) || (p.len() >= 5 && exe.contains(p)))
        {
            return Some(matcher.canonical_id);
        }
    }
    for matcher in KNOWN_DCC_MATCHERS {
        if matcher
            .title_patterns
            .iter()
            .any(|p| p.len() >= 6 && lower_title.contains(p))
        {
            return Some(matcher.canonical_id);
        }
    }
    None
}

#[cfg(any(windows, test))]
fn dcc_match_patterns(dcc: &str) -> (&'static [&'static str], &'static [&'static str]) {
    for matcher in KNOWN_DCC_MATCHERS {
        if matcher.canonical_id == dcc || matcher.aliases.contains(&dcc) {
            return (matcher.exe_patterns, matcher.title_patterns);
        }
    }
    (&[], &[])
}

// A PID match is checked by the caller before title and process lookup.
// It cannot make a helper process eligible for a viewport.
#[cfg(any(windows, test))]
fn matches_viewport_candidate(dcc: &str, exe: &str, lower_title: &str, pid_matches: bool) -> bool {
    if is_ignored_helper_process(exe, lower_title) {
        return false;
    }
    if pid_matches {
        return true;
    }
    let (exe_pats, title_pats) = dcc_match_patterns(dcc);
    if exe_pats.is_empty() && title_pats.is_empty() {
        return !dcc.is_empty() && (exe.contains(dcc) || lower_title.contains(dcc));
    }
    exe_pats.iter().any(|p| exe.contains(p)) || title_pats.iter().any(|p| lower_title.contains(p))
}

#[cfg(windows)]
fn list_running_dcc_windows_impl() -> Vec<RunningDccWindow> {
    use std::collections::HashMap;
    use windows_sys::core::BOOL;
    use windows_sys::Win32::Foundation::{HWND, LPARAM, RECT};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowRect, GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId,
        IsIconic, IsWindowVisible,
    };

    struct EnumCtx {
        self_pid: u32,
        best_by_key: HashMap<(String, u32), (i64, RunningDccWindow)>,
    }

    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let ctx = &mut *(lparam as *mut EnumCtx);
        if IsWindowVisible(hwnd) == 0 {
            return 1;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid == 0 || pid == ctx.self_pid {
            return 1;
        }
        let iconic = IsIconic(hwnd) != 0;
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
        if !iconic && (width < 220 || height < 140) {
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
        if title.trim().is_empty() {
            return 1;
        }
        let exe = query_process_basename(pid).unwrap_or_default();
        let Some(dcc_app) = classify_dcc_window(&exe, &title) else {
            return 1;
        };
        let lower_title = title.to_ascii_lowercase();
        let is_console = lower_title.contains("console") || lower_title.contains("output window");
        let area = if iconic { 100_000 } else { width * height };
        let score =
            area + if !iconic { 10_000_000 } else { 0 } + if !is_console { 5_000_000 } else { 0 };
        let key = (dcc_app.to_string(), pid);
        let replace = ctx
            .best_by_key
            .get(&key)
            .map(|(best_score, _)| score > *best_score)
            .unwrap_or(true);
        if replace {
            ctx.best_by_key.insert(
                key,
                (
                    score,
                    RunningDccWindow {
                        dcc_app: dcc_app.to_string(),
                        pid,
                        title,
                        iconic,
                    },
                ),
            );
        }
        1
    }

    let mut ctx = EnumCtx {
        self_pid: std::process::id(),
        best_by_key: HashMap::new(),
    };
    unsafe {
        let _ = EnumWindows(Some(enum_proc), (&mut ctx as *mut EnumCtx) as LPARAM);
    }
    let mut windows: Vec<RunningDccWindow> =
        ctx.best_by_key.into_values().map(|(_, win)| win).collect();
    windows.sort_by(|a, b| a.dcc_app.cmp(&b.dcc_app).then_with(|| a.pid.cmp(&b.pid)));
    windows
}

#[cfg(not(windows))]
fn list_running_dcc_windows_impl() -> Vec<RunningDccWindow> {
    Vec::new()
}

#[cfg(windows)]
#[allow(dead_code)]
struct FoundWindow {
    hwnd: isize,
    pid: u32,
    title: String,
    area: i64,
    iconic: bool,
    score: i64,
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
fn find_dcc_window(
    dcc: &str,
    preferred_pid: Option<u32>,
    allow_iconic: bool,
) -> Option<FoundWindow> {
    use windows_sys::core::BOOL;
    use windows_sys::Win32::Foundation::{HWND, LPARAM, RECT};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowRect, GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId,
        IsIconic, IsWindowVisible,
    };

    struct SearchCtx {
        dcc: String,
        preferred_pid: Option<u32>,
        allow_iconic: bool,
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
        if let Some(target_pid) = ctx.preferred_pid {
            if pid != target_pid {
                return 1;
            }
        }

        let iconic = IsIconic(hwnd) != 0;
        if iconic && !ctx.allow_iconic {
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
        if !iconic && (width < 220 || height < 140) {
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
        if title.trim().is_empty() {
            return 1;
        }
        let lower_title = title.to_lowercase();
        if lower_title.contains("dcc buddy") || lower_title.contains("dcc-mcp") {
            return 1;
        }

        let exe = query_process_basename(pid).unwrap_or_default();
        if !matches_viewport_candidate(&ctx.dcc, &exe, &lower_title, ctx.preferred_pid.is_some()) {
            return 1;
        }

        // Strongly prefer main 3D DCC window over console/output helper windows and prefer active non-iconic windows.
        let is_console = lower_title.contains("console") || lower_title.contains("output window");
        let area = if iconic { 100_000 } else { width * height };
        let score =
            area + if !iconic { 10_000_000 } else { 0 } + if !is_console { 5_000_000 } else { 0 };
        let replace = ctx.best.as_ref().map(|b| score > b.score).unwrap_or(true);
        if replace {
            ctx.best = Some(FoundWindow {
                hwnd: hwnd as isize,
                pid,
                title: if title.is_empty() { exe } else { title },
                area,
                iconic,
                score,
            });
        }
        1
    }

    let mut ctx = SearchCtx {
        dcc: dcc.to_lowercase(),
        preferred_pid,
        allow_iconic,
        self_pid: std::process::id(),
        best: None,
    };

    unsafe {
        let _ = EnumWindows(Some(enum_proc), (&mut ctx as *mut SearchCtx) as LPARAM);
    }
    ctx.best
}

#[cfg(windows)]
struct ReusableCaptureBuffers {
    src_w: i32,
    src_h: i32,
    dst_w: i32,
    dst_h: i32,
    screen_dc: windows_sys::Win32::Graphics::Gdi::HDC,
    src_dc: windows_sys::Win32::Graphics::Gdi::HDC,
    src_bmp: windows_sys::Win32::Graphics::Gdi::HBITMAP,
    old_src: windows_sys::Win32::Graphics::Gdi::HGDIOBJ,
    dst_dc: windows_sys::Win32::Graphics::Gdi::HDC,
    dst_bmp: windows_sys::Win32::Graphics::Gdi::HBITMAP,
    old_dst: windows_sys::Win32::Graphics::Gdi::HGDIOBJ,
    bgr_pixels: Vec<u8>,
    rgb_pixels: Vec<u8>,
    jpeg_buf: Vec<u8>,
}

#[cfg(windows)]
impl ReusableCaptureBuffers {
    fn new() -> Self {
        Self {
            src_w: 0,
            src_h: 0,
            dst_w: 0,
            dst_h: 0,
            screen_dc: std::ptr::null_mut(),
            src_dc: std::ptr::null_mut(),
            src_bmp: std::ptr::null_mut(),
            old_src: std::ptr::null_mut(),
            dst_dc: std::ptr::null_mut(),
            dst_bmp: std::ptr::null_mut(),
            old_dst: std::ptr::null_mut(),
            bgr_pixels: Vec::new(),
            rgb_pixels: Vec::new(),
            jpeg_buf: Vec::with_capacity(64 * 1024),
        }
    }

    fn release_gdi(&mut self) {
        use windows_sys::Win32::Graphics::Gdi::{DeleteDC, DeleteObject, ReleaseDC, SelectObject};
        unsafe {
            if !self.dst_dc.is_null() {
                if !self.old_dst.is_null() {
                    SelectObject(self.dst_dc, self.old_dst);
                }
                if !self.dst_bmp.is_null() {
                    DeleteObject(self.dst_bmp);
                }
                DeleteDC(self.dst_dc);
            }
            if !self.src_dc.is_null() {
                if !self.old_src.is_null() {
                    SelectObject(self.src_dc, self.old_src);
                }
                if !self.src_bmp.is_null() {
                    DeleteObject(self.src_bmp);
                }
                DeleteDC(self.src_dc);
            }
            if !self.screen_dc.is_null() {
                ReleaseDC(std::ptr::null_mut(), self.screen_dc);
            }
        }
        self.screen_dc = std::ptr::null_mut();
        self.src_dc = std::ptr::null_mut();
        self.src_bmp = std::ptr::null_mut();
        self.old_src = std::ptr::null_mut();
        self.dst_dc = std::ptr::null_mut();
        self.dst_bmp = std::ptr::null_mut();
        self.old_dst = std::ptr::null_mut();
        self.src_w = 0;
        self.src_h = 0;
        self.dst_w = 0;
        self.dst_h = 0;
    }

    fn capture_jpeg(
        &mut self,
        hwnd_raw: isize,
        max_capture_width: i32,
        jpeg_quality: u8,
    ) -> Option<&[u8]> {
        use image::codecs::jpeg::JpegEncoder;
        use image::ColorType;
        use windows_sys::Win32::Foundation::{HWND, RECT};
        use windows_sys::Win32::Graphics::Gdi::{
            BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, GetDC, GetDIBits, ReleaseDC,
            SelectObject, SetStretchBltMode, StretchBlt, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
            COLORONCOLOR, DIB_RGB_COLORS, SRCCOPY,
        };
        use windows_sys::Win32::Storage::Xps::PrintWindow;
        use windows_sys::Win32::UI::WindowsAndMessaging::GetWindowRect;

        const PW_RENDERFULLCONTENT: u32 = 2;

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

            let (dst_w, dst_h) = if src_w > max_capture_width {
                let scale = max_capture_width as f64 / src_w as f64;
                (
                    max_capture_width,
                    ((src_h as f64) * scale).round().max(1.0) as i32,
                )
            } else {
                (src_w, src_h)
            };

            if self.src_w != src_w
                || self.src_h != src_h
                || self.dst_w != dst_w
                || self.dst_h != dst_h
                || self.src_dc.is_null()
                || self.dst_dc.is_null()
            {
                self.release_gdi();
                let screen_dc = GetDC(std::ptr::null_mut());
                if screen_dc.is_null() {
                    return None;
                }
                let src_dc = CreateCompatibleDC(screen_dc);
                let src_bmp = CreateCompatibleBitmap(screen_dc, src_w, src_h);
                let dst_dc = CreateCompatibleDC(screen_dc);
                let dst_bmp = CreateCompatibleBitmap(screen_dc, dst_w, dst_h);
                if src_dc.is_null() || src_bmp.is_null() || dst_dc.is_null() || dst_bmp.is_null() {
                    self.screen_dc = screen_dc;
                    self.src_dc = src_dc;
                    self.src_bmp = src_bmp;
                    self.dst_dc = dst_dc;
                    self.dst_bmp = dst_bmp;
                    self.release_gdi();
                    return None;
                }
                self.screen_dc = screen_dc;
                self.src_dc = src_dc;
                self.src_bmp = src_bmp;
                self.old_src = SelectObject(src_dc, src_bmp);
                self.dst_dc = dst_dc;
                self.dst_bmp = dst_bmp;
                self.old_dst = SelectObject(dst_dc, dst_bmp);
                SetStretchBltMode(dst_dc, COLORONCOLOR);
                self.src_w = src_w;
                self.src_h = src_h;
                self.dst_w = dst_w;
                self.dst_h = dst_h;
            }

            let printed = PrintWindow(hwnd, self.src_dc, PW_RENDERFULLCONTENT) != 0
                || PrintWindow(hwnd, self.src_dc, 0) != 0;
            if !printed {
                let win_dc = GetDC(hwnd);
                if !win_dc.is_null() {
                    let _ = BitBlt(self.src_dc, 0, 0, src_w, src_h, win_dc, 0, 0, SRCCOPY);
                    ReleaseDC(hwnd, win_dc);
                }
            }

            let _ = StretchBlt(
                self.dst_dc,
                0,
                0,
                dst_w,
                dst_h,
                self.src_dc,
                0,
                0,
                src_w,
                src_h,
                SRCCOPY,
            );

            let row_stride = ((dst_w * 3 + 3) & !3) as usize;
            let pixel_bytes = row_stride * (dst_h as usize);
            if self.bgr_pixels.len() != pixel_bytes {
                self.bgr_pixels.resize(pixel_bytes, 0);
            }

            let mut bmi = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: dst_w,
                    biHeight: -dst_h,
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
                self.dst_dc,
                self.dst_bmp,
                0,
                dst_h as u32,
                self.bgr_pixels.as_mut_ptr() as *mut _,
                &mut bmi,
                DIB_RGB_COLORS,
            );
            if lines <= 0 {
                return None;
            }

            let w = dst_w as usize;
            let h = dst_h as usize;
            let rgb_len = w * h * 3;
            self.rgb_pixels.clear();
            if self.rgb_pixels.capacity() < rgb_len {
                self.rgb_pixels
                    .reserve(rgb_len - self.rgb_pixels.capacity());
            }
            for y in 0..h {
                let row = &self.bgr_pixels[y * row_stride..y * row_stride + w * 3];
                for &[b, g, r] in row.as_chunks::<3>().0 {
                    self.rgb_pixels.push(r);
                    self.rgb_pixels.push(g);
                    self.rgb_pixels.push(b);
                }
            }

            self.jpeg_buf.clear();
            let mut encoder = JpegEncoder::new_with_quality(&mut self.jpeg_buf, jpeg_quality);
            encoder
                .encode(
                    &self.rgb_pixels,
                    dst_w as u32,
                    dst_h as u32,
                    ColorType::Rgb8.into(),
                )
                .ok()?;
            Some(&self.jpeg_buf)
        }
    }
}

#[cfg(windows)]
impl Drop for ReusableCaptureBuffers {
    fn drop(&mut self) {
        self.release_gdi();
    }
}

#[cfg(windows)]
static MJPEG_STREAM_PORT: std::sync::OnceLock<Option<u16>> = std::sync::OnceLock::new();

#[cfg(windows)]
fn ensure_local_mjpeg_server() -> Option<u16> {
    *MJPEG_STREAM_PORT.get_or_init(|| {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").ok()?;
        let port = listener.local_addr().ok()?.port();
        std::thread::Builder::new()
            .name("dcc-viewport-mjpeg".to_string())
            .spawn(move || {
                for incoming in listener.incoming().flatten() {
                    std::thread::spawn(move || {
                        handle_mjpeg_client(incoming);
                    });
                }
            })
            .ok()?;
        Some(port)
    })
}

#[cfg(windows)]
struct WgcFrameSlot {
    seq: u64,
    jpeg: Vec<u8>,
}

#[cfg(windows)]
struct WgcMjpegFlags {
    max_width: u32,
    quality: u8,
    slot: std::sync::Arc<std::sync::Mutex<WgcFrameSlot>>,
}

#[cfg(windows)]
struct WgcMjpegHandler {
    max_width: u32,
    quality: u8,
    slot: std::sync::Arc<std::sync::Mutex<WgcFrameSlot>>,
    scratch_rgba: Vec<u8>,
    rgb_buf: Vec<u8>,
    jpeg_buf: Vec<u8>,
}

#[cfg(windows)]
impl windows_capture::capture::GraphicsCaptureApiHandler for WgcMjpegHandler {
    type Flags = WgcMjpegFlags;
    type Error = Box<dyn std::error::Error + Send + Sync>;

    fn new(ctx: windows_capture::capture::Context<Self::Flags>) -> Result<Self, Self::Error> {
        Ok(Self {
            max_width: ctx.flags.max_width,
            quality: ctx.flags.quality,
            slot: ctx.flags.slot,
            scratch_rgba: Vec::new(),
            rgb_buf: Vec::new(),
            jpeg_buf: Vec::with_capacity(64 * 1024),
        })
    }

    fn on_frame_arrived(
        &mut self,
        frame: &mut windows_capture::frame::Frame,
        _capture_control: windows_capture::graphics_capture_api::InternalCaptureControl,
    ) -> Result<(), Self::Error> {
        use image::codecs::jpeg::JpegEncoder;
        use image::ColorType;

        let src_w = frame.width() as usize;
        let src_h = frame.height() as usize;
        if src_w == 0 || src_h == 0 {
            return Ok(());
        }
        let fb = frame.buffer()?;
        let rgba = fb.as_nopadding_buffer(&mut self.scratch_rgba);
        if rgba.len() < src_w * src_h * 4 {
            return Ok(());
        }

        let max_w = self.max_width as usize;
        let (dst_w, dst_h) = if src_w > max_w {
            let scale = max_w as f64 / src_w as f64;
            (max_w, ((src_h as f64) * scale).round().max(1.0) as usize)
        } else {
            (src_w, src_h)
        };

        self.rgb_buf.clear();
        let needed = dst_w * dst_h * 3;
        if self.rgb_buf.capacity() < needed {
            self.rgb_buf.reserve(needed - self.rgb_buf.capacity());
        }
        for dy in 0..dst_h {
            let sy = (dy * src_h) / dst_h;
            let row_off = sy * src_w * 4;
            for dx in 0..dst_w {
                let sx = (dx * src_w) / dst_w;
                let idx = row_off + sx * 4;
                self.rgb_buf.push(rgba[idx]);
                self.rgb_buf.push(rgba[idx + 1]);
                self.rgb_buf.push(rgba[idx + 2]);
            }
        }

        self.jpeg_buf.clear();
        let mut encoder = JpegEncoder::new_with_quality(&mut self.jpeg_buf, self.quality);
        encoder.encode(
            &self.rgb_buf,
            dst_w as u32,
            dst_h as u32,
            ColorType::Rgb8.into(),
        )?;

        if let Ok(mut guard) = self.slot.lock() {
            guard.seq = guard.seq.wrapping_add(1);
            guard.jpeg.clear();
            guard.jpeg.extend_from_slice(&self.jpeg_buf);
        }
        Ok(())
    }

    fn on_closed(&mut self) -> Result<(), Self::Error> {
        Ok(())
    }
}

#[cfg(windows)]
struct ActiveWgcSession {
    hwnd: isize,
    slot: std::sync::Arc<std::sync::Mutex<WgcFrameSlot>>,
    control: Option<
        windows_capture::capture::CaptureControl<
            WgcMjpegHandler,
            Box<dyn std::error::Error + Send + Sync>,
        >,
    >,
}

#[cfg(windows)]
impl ActiveWgcSession {
    fn start(
        hwnd: isize,
        max_width: u32,
        quality: u8,
        frame_budget: std::time::Duration,
    ) -> Option<Self> {
        use windows_capture::capture::GraphicsCaptureApiHandler;
        use windows_capture::settings::{
            ColorFormat, CursorCaptureSettings, DirtyRegionSettings, DrawBorderSettings,
            MinimumUpdateIntervalSettings, SecondaryWindowSettings, Settings,
        };
        use windows_capture::window::Window;

        let slot = std::sync::Arc::new(std::sync::Mutex::new(WgcFrameSlot {
            seq: 0,
            jpeg: Vec::new(),
        }));
        let window = Window::from_raw_hwnd(hwnd as *mut std::ffi::c_void);
        let settings = Settings::new(
            window,
            CursorCaptureSettings::WithoutCursor,
            DrawBorderSettings::WithoutBorder,
            SecondaryWindowSettings::Default,
            MinimumUpdateIntervalSettings::Custom(frame_budget),
            DirtyRegionSettings::Default,
            ColorFormat::Rgba8,
            WgcMjpegFlags {
                max_width,
                quality,
                slot: std::sync::Arc::clone(&slot),
            },
        );
        let control = WgcMjpegHandler::start_free_threaded(settings).ok()?;
        Some(Self {
            hwnd,
            slot,
            control: Some(control),
        })
    }

    fn stop(&mut self) {
        if let Some(ctrl) = self.control.take() {
            let _ = ctrl.stop();
        }
    }
}

#[cfg(windows)]
impl Drop for ActiveWgcSession {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(windows)]
fn handle_mjpeg_client(mut stream: std::net::TcpStream) {
    use std::io::{Read, Write};
    use std::time::{Duration, Instant};

    let _ = stream.set_nodelay(true);
    let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
    let mut req_buf = [0u8; 2048];
    let n = match stream.read(&mut req_buf) {
        Ok(n) if n > 0 => n,
        _ => return,
    };
    let req_text = String::from_utf8_lossy(&req_buf[..n]);
    let first_line = req_text.lines().next().unwrap_or("");
    let path_and_query = first_line.split_whitespace().nth(1).unwrap_or("");
    if !path_and_query.starts_with("/stream") {
        let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n");
        return;
    }

    let query = path_and_query.split_once('?').map(|(_, q)| q).unwrap_or("");
    let mut dcc = String::from("maya");
    let mut preferred_pid: Option<u32> = None;
    let mut target_fps: u32 = 60;
    let mut max_width: i32 = 1080;
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            match k {
                "dcc" => dcc = v.to_lowercase(),
                "pid" => preferred_pid = v.parse::<u32>().ok().filter(|p| *p > 0),
                "fps" => target_fps = v.parse::<u32>().unwrap_or(60).clamp(1, 60),
                "w" => max_width = v.parse::<i32>().unwrap_or(1080).clamp(320, 1440),
                _ => {}
            }
        }
    }

    let header = concat!(
        "HTTP/1.1 200 OK\r\n",
        "Content-Type: multipart/x-mixed-replace; boundary=dccframe\r\n",
        "Cache-Control: no-cache, no-store, must-revalidate\r\n",
        "Access-Control-Allow-Origin: *\r\n",
        "Connection: keep-alive\r\n\r\n"
    );
    if stream.write_all(header.as_bytes()).is_err() {
        return;
    }

    let frame_budget = Duration::from_micros((1_000_000u64 / u64::from(target_fps)).max(16_000));
    let quality: u8 = if max_width <= 680 { 70 } else { 78 };
    let mut buffers = ReusableCaptureBuffers::new();
    let mut cached_hwnd: Option<isize> = None;
    let mut last_lookup = Instant::now() - Duration::from_secs(5);
    let mut wgc_session: Option<ActiveWgcSession> = None;
    let mut last_wgc_seq: u64 = 0;
    let mut local_jpeg = Vec::with_capacity(64 * 1024);

    loop {
        let tick_start = Instant::now();
        if cached_hwnd.is_none() || last_lookup.elapsed() >= Duration::from_secs(1) {
            cached_hwnd = find_dcc_window(&dcc, preferred_pid, false).map(|f| f.hwnd);
            last_lookup = Instant::now();
        }
        let Some(hwnd) = cached_hwnd else {
            wgc_session = None;
            std::thread::sleep(Duration::from_millis(120));
            continue;
        };

        // Prefer GPU-accelerated Windows.Graphics.Capture (captures occluded DX11/DX12/OpenGL/Vulkan
        // child viewports like Maya Viewport 2.0, Houdini Scene View, and Unreal Engine 5.7 cleanly!)
        if wgc_session.as_ref().map(|s| s.hwnd) != Some(hwnd) {
            wgc_session = ActiveWgcSession::start(hwnd, max_width as u32, quality, frame_budget);
            last_wgc_seq = 0;
        }

        let mut sent = false;
        if let Some(ref wgc) = wgc_session {
            if let Ok(guard) = wgc.slot.lock() {
                if guard.seq != 0 && !guard.jpeg.is_empty() && guard.seq != last_wgc_seq {
                    last_wgc_seq = guard.seq;
                    local_jpeg.clear();
                    local_jpeg.extend_from_slice(&guard.jpeg);
                    sent = true;
                } else if guard.seq != 0 && !guard.jpeg.is_empty() {
                    // WGC is healthy and alive; wait for next dirty GPU frame without falling back to GDI
                    drop(guard);
                    let elapsed = tick_start.elapsed();
                    if elapsed < frame_budget {
                        std::thread::sleep(frame_budget - elapsed);
                    }
                    continue;
                }
            }
        }

        if sent {
            let part_header = format!(
                "--dccframe\r\nContent-Type: image/jpeg\r\nContent-Length: {}\r\n\r\n",
                local_jpeg.len()
            );
            if stream.write_all(part_header.as_bytes()).is_err()
                || stream.write_all(&local_jpeg).is_err()
                || stream.write_all(b"\r\n").is_err()
            {
                break;
            }
        } else if let Some(jpeg) = buffers.capture_jpeg(hwnd, max_width, quality) {
            let part_header = format!(
                "--dccframe\r\nContent-Type: image/jpeg\r\nContent-Length: {}\r\n\r\n",
                jpeg.len()
            );
            if stream.write_all(part_header.as_bytes()).is_err()
                || stream.write_all(jpeg).is_err()
                || stream.write_all(b"\r\n").is_err()
            {
                break;
            }
        } else {
            cached_hwnd = None;
            wgc_session = None;
            std::thread::sleep(Duration::from_millis(60));
            continue;
        }

        let elapsed = tick_start.elapsed();
        if elapsed < frame_budget {
            std::thread::sleep(frame_budget - elapsed);
        }
    }
}

#[cfg(windows)]
fn capture_hwnd_as_jpeg_data_url(
    hwnd_raw: isize,
    max_capture_width: i32,
    jpeg_quality: u8,
) -> Option<(String, u32, u32)> {
    use base64::Engine as _;
    use image::codecs::jpeg::JpegEncoder;
    use image::ColorType;
    use windows_sys::Win32::Foundation::{HWND, RECT};
    use windows_sys::Win32::Graphics::Gdi::{
        BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC,
        GetDIBits, ReleaseDC, SelectObject, SetStretchBltMode, StretchBlt, BITMAPINFO,
        BITMAPINFOHEADER, BI_RGB, COLORONCOLOR, DIB_RGB_COLORS, HALFTONE, SRCCOPY,
    };
    use windows_sys::Win32::Storage::Xps::PrintWindow;
    use windows_sys::Win32::UI::WindowsAndMessaging::GetWindowRect;

    const PW_RENDERFULLCONTENT: u32 = 2;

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

        let (dst_w, dst_h) = if src_w > max_capture_width {
            let scale = max_capture_width as f64 / src_w as f64;
            (
                max_capture_width,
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
            // Use fast COLORONCOLOR for smaller multi-screen tiles and HALFTONE for hero views.
            SetStretchBltMode(dst_dc, if dst_w <= 640 { COLORONCOLOR } else { HALFTONE });
            let _ = StretchBlt(
                dst_dc, 0, 0, dst_w, dst_h, src_dc, 0, 0, src_w, src_h, SRCCOPY,
            );

            let row_stride = ((dst_w * 3 + 3) & !3) as usize;
            let pixel_bytes = row_stride * (dst_h as usize);
            let mut bgr_pixels = vec![0u8; pixel_bytes];

            // Negative biHeight requests a top-down DIB directly, avoiding a full-frame row flip.
            let mut bmi = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: dst_w,
                    biHeight: -dst_h,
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
                bgr_pixels.as_mut_ptr() as *mut _,
                &mut bmi,
                DIB_RGB_COLORS,
            );

            if lines > 0 {
                let w = dst_w as usize;
                let h = dst_h as usize;
                let mut rgb = Vec::with_capacity(w * h * 3);
                for y in 0..h {
                    let row = &bgr_pixels[y * row_stride..y * row_stride + w * 3];
                    for &[b, g, r] in row.as_chunks::<3>().0 {
                        rgb.push(r);
                        rgb.push(g);
                        rgb.push(b);
                    }
                }

                let mut jpeg_buf = Vec::with_capacity(48 * 1024);
                let mut encoder = JpegEncoder::new_with_quality(&mut jpeg_buf, jpeg_quality);
                if encoder
                    .encode(&rgb, dst_w as u32, dst_h as u32, ColorType::Rgb8.into())
                    .is_ok()
                {
                    let b64 = base64::engine::general_purpose::STANDARD.encode(&jpeg_buf);
                    encoded_result = Some((
                        format!("data:image/jpeg;base64,{b64}"),
                        dst_w as u32,
                        dst_h as u32,
                    ));
                }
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
fn capture_live_frame_impl(
    dcc: &str,
    preferred_pid: Option<u32>,
    max_capture_width: i32,
    jpeg_quality: u8,
) -> DccLiveFramePayload {
    let started = std::time::Instant::now();
    let Some(found) = find_dcc_window(dcc, preferred_pid, true) else {
        return DccLiveFramePayload {
            ok: false,
            dcc: dcc.to_string(),
            live_window_found: false,
            iconic: None,
            source: "none".to_string(),
            window_title: None,
            pid: None,
            width: None,
            height: None,
            frame_ms: None,
            frame_url: None,
        };
    };

    if found.iconic {
        return DccLiveFramePayload {
            ok: false,
            dcc: dcc.to_string(),
            live_window_found: true,
            iconic: Some(true),
            source: "win32_dwm".to_string(),
            window_title: Some(found.title),
            pid: Some(found.pid),
            width: None,
            height: None,
            frame_ms: None,
            frame_url: None,
        };
    }

    let captured = capture_hwnd_as_jpeg_data_url(found.hwnd, max_capture_width, jpeg_quality);
    let elapsed_ms = started.elapsed().as_millis() as u64;
    let (frame_url, width, height) = match captured {
        Some((url, w, h)) => (Some(url), Some(w), Some(h)),
        None => (None, None, None),
    };
    DccLiveFramePayload {
        ok: frame_url.is_some(),
        dcc: dcc.to_string(),
        live_window_found: true,
        iconic: Some(false),
        source: "win32_dwm".to_string(),
        window_title: Some(found.title),
        pid: Some(found.pid),
        width,
        height,
        frame_ms: Some(elapsed_ms),
        frame_url,
    }
}

#[cfg(windows)]
fn wake_window_behind_impl(dcc: &str, preferred_pid: Option<u32>) -> SnapDccWindowResult {
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, ShowWindow, HWND_BOTTOM, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
        SW_SHOWNOACTIVATE,
    };

    let Some(found) = find_dcc_window(dcc, preferred_pid, true) else {
        return SnapDccWindowResult {
            ok: false,
            dcc: dcc.to_string(),
            mode: Some("wake-behind".to_string()),
            title: None,
            reason: Some(format!("No {} window found to wake", dcc.to_uppercase())),
        };
    };

    unsafe {
        let hwnd = found.hwnd as HWND;
        let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        let _ = SetWindowPos(
            hwnd,
            HWND_BOTTOM,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        );
    }

    SnapDccWindowResult {
        ok: true,
        dcc: dcc.to_string(),
        mode: Some("wake-behind".to_string()),
        title: Some(found.title),
        reason: None,
    }
}

#[cfg(not(windows))]
fn capture_live_frame_impl(
    dcc: &str,
    _preferred_pid: Option<u32>,
    _max_capture_width: i32,
    _jpeg_quality: u8,
) -> DccLiveFramePayload {
    DccLiveFramePayload {
        ok: false,
        dcc: dcc.to_string(),
        live_window_found: false,
        iconic: None,
        source: "none".to_string(),
        window_title: None,
        pid: None,
        width: None,
        height: None,
        frame_ms: None,
        frame_url: None,
    }
}

#[cfg(not(windows))]
fn wake_window_behind_impl(dcc: &str, _preferred_pid: Option<u32>) -> SnapDccWindowResult {
    SnapDccWindowResult {
        ok: false,
        dcc: dcc.to_string(),
        mode: Some("wake-behind".to_string()),
        title: None,
        reason: Some("wake-behind is only supported on Windows".to_string()),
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

    let Some(found) = find_dcc_window(dcc, None, true) else {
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

    let Some(found) = find_dcc_window(dcc, None, false) else {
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

#[cfg(test)]
mod tests {
    use super::{classify_dcc_window, matches_viewport_candidate};

    #[test]
    fn classifies_houdini_unreal_speedtree_maya_and_rejects_shells() {
        assert_eq!(
            classify_dcc_window("houdini", "WillowReview.hip - Houdini FX 21.0.440"),
            Some("houdini")
        );
        assert_eq!(
            classify_dcc_window("houdini", "Houdini Console"),
            Some("houdini")
        );
        assert_eq!(
            classify_dcc_window("SpeedTree_Modeler", "SpeedTree Modeler 10.2.0"),
            Some("speedtree")
        );
        assert_eq!(
            classify_dcc_window("UnrealEditor", "CuaStreetLab - 虚幻编辑器"),
            Some("unreal")
        );
        assert_eq!(
            classify_dcc_window("maya", "Autodesk Maya 2026: shot.ma"),
            Some("maya")
        );
        assert_eq!(
            classify_dcc_window("chrome", "Houdini Documentation - Google Chrome"),
            None
        );
        assert_eq!(classify_dcc_window("pwsh", "Houdini build terminal"), None);
        assert_eq!(classify_dcc_window("dcc-mcp-desktop", "DCC Buddy"), None);
    }

    #[test]
    fn viewport_lookup_rejects_helpers_even_when_the_title_or_pid_matches() {
        for helper in ["explorer", "firefox", "dcc-mcp-desktop"] {
            for (dcc, title) in [
                ("substance3dpainter", "adobe substance 3d painter"),
                ("substance3ddesigner", "substance 3d designer"),
                ("marmoset", "marmoset toolbag"),
                ("gaea", "quadspinner gaea"),
                ("lumion", "lumion"),
            ] {
                assert_eq!(classify_dcc_window(helper, title), None);
                for pid_matches in [false, true] {
                    assert!(
                        !matches_viewport_candidate(dcc, helper, title, pid_matches),
                        "{helper} was accepted for {dcc} (PID match: {pid_matches})"
                    );
                }
            }
        }
    }

    #[test]
    fn helper_filter_handles_a_lowercased_extension_after_process_lookup() {
        // Windows paths ending in mixed-case .Exe can keep their suffix after lookup.
        let title = "adobe substance 3d painter";
        assert_eq!(classify_dcc_window("explorer.exe", title), None);
        assert!(!matches_viewport_candidate(
            "substance3dpainter",
            "explorer.exe",
            title,
            true
        ));
    }

    #[test]
    fn viewport_lookup_preserves_supported_window_matches() {
        assert!(matches_viewport_candidate(
            "substance3dpainter",
            "substance 3d painter",
            "untitled",
            false
        ));
        assert!(matches_viewport_candidate(
            "marmoset",
            "",
            "marmoset toolbag",
            false
        ));
        assert!(matches_viewport_candidate("maya", "", "untitled", true));
        assert!(!matches_viewport_candidate("maya", "", "untitled", false));
    }
}
