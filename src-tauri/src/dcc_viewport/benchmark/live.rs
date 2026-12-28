//! Isolated Wry runtime with detached image decoding. No workbench setup or input commands.
use super::*;
use std::borrow::Cow;
use std::os::windows::io::FromRawHandle;
use std::sync::{Mutex, OnceLock};
use tauri::utils::assets::{AssetKey, AssetsIter, CspHash};
use tauri::{AppHandle, WebviewWindowBuilder, Wry};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Environment8, COREWEBVIEW2_PROCESS_KIND_RENDERER,
};
use windows_core::Interface;
use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetWindowThreadProcessId, IsIconic, IsWindowVisible,
};

struct Run {
    case: Case,
    pid: u32,
    hwnd: isize,
    origin: Instant,
    request: Mutex<Option<String>>,
    processes: OnceLock<Vec<OwnedHandle>>,
    native: Mutex<Vec<Native>>,
    reader: OnceLock<Reader>,
}

// A new test process owns exactly one case, one target and at most one HTTP reader.
static RUN: OnceLock<Run> = OnceLock::new();

pub(in crate::dcc_viewport) fn allowed(hwnd: isize) -> bool {
    let Some(run) = RUN.get() else { return true };
    if run.hwnd != hwnd {
        return false;
    }
    let mut pid = 0;
    unsafe {
        GetWindowThreadProcessId(hwnd as _, &mut pid) != 0
            && pid == run.pid
            && IsWindowVisible(hwnd as _) != 0
            && IsIconic(hwnd as _) == 0
    }
}

// A fixture mismatch must never fall through to normal DCC matching.
pub(in crate::dcc_viewport) fn buddy_fixture(pid: Option<u32>, title: &str) -> Option<bool> {
    let run = RUN.get().filter(|r| r.case.buddy_fixture)?;
    Some(matches_buddy(run.pid, pid, title))
}

fn matches_buddy(bound: u32, requested: Option<u32>, title: &str) -> bool {
    requested == Some(bound) && title.contains("dcc buddy")
}

#[test]
fn buddy_fixture_requires_both_product_identity_and_the_bound_pid() {
    assert!(matches_buddy(12, Some(12), "dcc buddy"));
    assert!(!matches_buddy(12, Some(13), "dcc buddy"));
    assert!(!matches_buddy(12, None, "dcc buddy"));
    assert!(!matches_buddy(12, Some(12), "untitled scene"));
    assert_eq!(buddy_fixture(Some(12), "dcc buddy"), None);
}

pub(in crate::dcc_viewport) fn allow_stream(path: &str) -> bool {
    let Some(run) = RUN.get() else { return true };
    let mut wanted = run.request.lock().unwrap();
    if wanted.as_deref() != Some(path) {
        return false;
    }
    *wanted = None;
    true
}

pub(in crate::dcc_viewport) fn record(sample: Sample) {
    if let Some(run) = RUN.get() {
        let mut frames = run.native.lock().unwrap();
        if frames.len() < run.case.count() {
            frames.push(sample.sending(run.origin, run.processes.get().unwrap()));
        }
    }
}

fn processes(
    view: tauri::webview::PlatformWebview,
) -> Result<Vec<OwnedHandle>, Box<dyn std::error::Error>> {
    // Only this fresh profile's WebView2 environment. Keep handles for the whole run
    // so PID reuse cannot include CPU from another application.
    unsafe {
        let env: ICoreWebView2Environment8 = view.environment().cast()?;
        let list = env.GetProcessInfos()?;
        let mut count = 0;
        list.Count(&mut count)?;
        let mut handles = Vec::new();
        let mut renderer = false;
        for i in 0..count {
            let info = list.GetValueAtIndex(i)?;
            let mut kind = Default::default();
            info.Kind(&mut kind)?;
            renderer |= kind == COREWEBVIEW2_PROCESS_KIND_RENDERER;
            let mut pid = 0;
            info.ProcessId(&mut pid)?;
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, u32::try_from(pid)?);
            if process.is_null() {
                return Err(std::io::Error::last_os_error().into());
            }
            handles.push(OwnedHandle::from_raw_handle(process));
        }
        if !renderer {
            return Err("WebView2 renderer CPU unavailable".into());
        }
        Ok(handles)
    }
}

#[tauri::command]
fn viewport_clock() -> f64 {
    ms(RUN.get().unwrap().origin.elapsed())
}

#[tauri::command]
async fn viewport_start(webview: tauri::Webview<Wry>) -> Result<serde_json::Value, String> {
    let run = RUN.get().unwrap();
    let (tx, rx) = tokio::sync::oneshot::channel();
    webview
        .with_webview(move |view| {
            let _ = tx.send(processes(view).map_err(|e| e.to_string()));
        })
        .map_err(|e| e.to_string())?;
    let handles = rx.await.map_err(|e| e.to_string())??;
    run.processes.set(handles).map_err(|_| "duplicate reader")?;
    let case = &run.case;
    let mut url = None;
    if case.path == "mjpeg" {
        let base = super::super::get_dcc_viewport_stream_url(
            "fixture".into(),
            Some(run.pid),
            Some(case.fps),
            Some(case.width),
        )
        .await
        .ok_or("stream unavailable")?;
        let stream = format!("{base}&run={}", uuid::Uuid::new_v4());
        let parsed = tauri::Url::parse(&stream).map_err(|e| e.to_string())?;
        *run.request.lock().unwrap() =
            Some(format!("{}?{}", parsed.path(), parsed.query().unwrap()));
        url = Some(stream);
    }
    Ok(serde_json::json!({
        "url": url, "pid": run.pid, "quality": case.quality(), "width": case.width,
        "fps": case.fps, "count": case.count(),
    }))
}

#[tauri::command]
fn viewport_finish(app: AppHandle<Wry>, result: Option<Reader>, phase: String) {
    if let Some(reader) = result {
        let _ = RUN.get().unwrap().reader.set(reader);
        app.exit(0);
    } else {
        eprintln!("Viewport measurement failed during {phase}");
        app.exit(1);
    }
}

struct EmptyPage;

impl tauri::Assets<Wry> for EmptyPage {
    fn get(&self, _: &AssetKey) -> Option<Cow<'_, [u8]>> {
        Some(Cow::Borrowed(b"<!doctype html><meta charset=utf-8>"))
    }

    fn iter(&self) -> Box<AssetsIter<'_>> {
        Box::new(std::iter::empty())
    }

    fn csp_hashes(&self, _: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        Box::new(std::iter::empty())
    }
}

pub(super) fn measure(case: Case) {
    let pid = std::env::var("DCC_BUDDY_VIEWPORT_PID")
        .unwrap()
        .parse::<u32>()
        .unwrap();
    let hwnd = std::env::var("DCC_BUDDY_VIEWPORT_HWND")
        .unwrap()
        .parse::<isize>()
        .unwrap();
    assert!(pid > 0 && hwnd > 0 && pid != std::process::id());
    let run = RUN.get_or_init(|| Run {
        native: Mutex::new(Vec::with_capacity(case.count())),
        case,
        pid,
        hwnd,
        origin: Instant::now(),
        request: Mutex::default(),
        processes: OnceLock::new(),
        reader: OnceLock::new(),
    });
    assert!(
        allowed(hwnd),
        "authorized window is unavailable, hidden or minimized"
    );
    assert!(
        super::super::find_dcc_window("fixture", Some(pid), false).is_some(),
        "target does not match the chosen live fixture"
    );
    let profile = tempfile::tempdir().unwrap();
    let data = profile.path().to_owned();
    let app = tauri::Builder::default()
        .any_thread()
        .invoke_handler(tauri::generate_handler![
            viewport_clock,
            viewport_start,
            viewport_finish,
            super::super::capture_dcc_live_frame,
        ])
        .setup(move |app| {
            WebviewWindowBuilder::new(app, "viewport-benchmark", Default::default())
                .visible(false)
                .focused(false)
                .focusable(false)
                .skip_taskbar(true)
                .data_directory(data)
                .additional_browser_args(
                    "--disable-background-timer-throttling --disable-renderer-backgrounding",
                )
                .initialization_script(include_str!(
                    "../../../../scripts/viewport-benchmark/reader.cjs"
                ))
                .build()?;
            Ok(())
        })
        .build(tauri::test::mock_context(EmptyPage))
        .unwrap();
    assert_eq!(app.run_return(|_, _| {}), 0, "WebView2 measurement failed");
    assert!(allowed(hwnd), "target changed during the measurement");
    emit(
        &run.case,
        &run.native.lock().unwrap(),
        run.reader.get().expect("no reader result"),
        &[],
    );
}
