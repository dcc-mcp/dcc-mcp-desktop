//! Native OS Browser Kernel Surface (`WebView2` on Windows / `WKWebView` on macOS)
//! mounted directly inside the `main` Tauri window over the right pane's bounding box.
//! Zero iframe `X-Frame-Options` restrictions, shared persistent profile cookies, full WebGL/media.

use serde::Serialize;
use std::path::PathBuf;
use std::process::Command;
use std::sync::Mutex;
use tauri::webview::{Color, WebviewBuilder};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Url, WebviewUrl, Wry};

const EMBEDDED_BROWSER_LABEL: &str = "embedded_standard_browser";

#[derive(Default)]
pub struct EmbeddedBrowserState {
    sync_gate: tokio::sync::Mutex<()>,
    last_url: Mutex<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DetectedSystemBrowser {
    pub id: String,
    pub name: String,
    pub executable: String,
    pub user_data_dir: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct BrowserAuthStatus {
    pub engine: String,
    pub persistent_profile_dir: String,
    pub webview_cookies_present: bool,
    pub webview_cookies_bytes: u64,
    pub cdp_shared_profile_dir: String,
    pub system_browsers: Vec<DetectedSystemBrowser>,
}

fn home_dcc_buddy_dir() -> PathBuf {
    let dir = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join(".dcc-buddy");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

fn persistent_browser_profile_dir() -> PathBuf {
    let dir = home_dcc_buddy_dir().join("browser-profile");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

fn persistent_cdp_profile_dir(browser_id: &str) -> PathBuf {
    let dir = home_dcc_buddy_dir().join(format!("cdp-{browser_id}-profile"));
    let _ = std::fs::create_dir_all(&dir);
    dir
}

fn detect_system_browsers() -> Vec<DetectedSystemBrowser> {
    let candidates: Vec<(&str, &str, Vec<PathBuf>, PathBuf)> = if cfg!(target_os = "windows") {
        let local_app_data = std::env::var("LOCALAPPDATA").unwrap_or_default();
        let pf = std::env::var("ProgramFiles").unwrap_or_else(|_| "C:\\Program Files".to_string());
        let pf86 = std::env::var("ProgramFiles(x86)")
            .unwrap_or_else(|_| "C:\\Program Files (x86)".to_string());
        vec![
            (
                "chrome",
                "Google Chrome",
                vec![
                    PathBuf::from(format!("{pf}\\Google\\Chrome\\Application\\chrome.exe")),
                    PathBuf::from(format!("{pf86}\\Google\\Chrome\\Application\\chrome.exe")),
                    PathBuf::from(format!(
                        "{local_app_data}\\Google\\Chrome\\Application\\chrome.exe"
                    )),
                ],
                PathBuf::from(format!("{local_app_data}\\Google\\Chrome\\User Data")),
            ),
            (
                "edge",
                "Microsoft Edge",
                vec![
                    PathBuf::from(format!("{pf86}\\Microsoft\\Edge\\Application\\msedge.exe")),
                    PathBuf::from(format!("{pf}\\Microsoft\\Edge\\Application\\msedge.exe")),
                ],
                PathBuf::from(format!("{local_app_data}\\Microsoft\\Edge\\User Data")),
            ),
        ]
    } else if cfg!(target_os = "macos") {
        let home = std::env::var("HOME").unwrap_or_default();
        vec![
            (
                "chrome",
                "Google Chrome",
                vec![PathBuf::from(
                    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
                )],
                PathBuf::from(format!("{home}/Library/Application Support/Google/Chrome")),
            ),
            (
                "edge",
                "Microsoft Edge",
                vec![PathBuf::from(
                    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
                )],
                PathBuf::from(format!("{home}/Library/Application Support/Microsoft Edge")),
            ),
        ]
    } else {
        let home = std::env::var("HOME").unwrap_or_default();
        vec![
            (
                "chrome",
                "Google Chrome",
                vec![
                    PathBuf::from("/usr/bin/google-chrome"),
                    PathBuf::from("/usr/bin/google-chrome-stable"),
                    PathBuf::from("/usr/bin/chromium"),
                    PathBuf::from("/usr/bin/chromium-browser"),
                ],
                PathBuf::from(format!("{home}/.config/google-chrome")),
            ),
            (
                "edge",
                "Microsoft Edge",
                vec![
                    PathBuf::from("/usr/bin/microsoft-edge"),
                    PathBuf::from("/usr/bin/microsoft-edge-stable"),
                ],
                PathBuf::from(format!("{home}/.config/microsoft-edge")),
            ),
        ]
    };

    let mut out = Vec::new();
    for (id, name, executables, data_dir) in candidates {
        if let Some(exe) = executables.into_iter().find(|path| path.is_file()) {
            out.push(DetectedSystemBrowser {
                id: id.to_string(),
                name: name.to_string(),
                executable: exe.to_string_lossy().into_owned(),
                user_data_dir: data_dir.to_string_lossy().into_owned(),
            });
        }
    }
    out
}

#[tauri::command]
pub fn get_browser_auth_status() -> BrowserAuthStatus {
    let profile_dir = persistent_browser_profile_dir();
    let cookie_candidates = [
        profile_dir
            .join("EBWebView")
            .join("Default")
            .join("Network")
            .join("Cookies"),
        profile_dir.join("Default").join("Network").join("Cookies"),
        profile_dir.join("Cookies"),
    ];
    let mut cookies_present = false;
    let mut cookies_bytes = 0_u64;
    for candidate in cookie_candidates {
        if let Ok(meta) = std::fs::metadata(&candidate) {
            if meta.is_file() {
                cookies_present = true;
                cookies_bytes = meta.len();
                break;
            }
        }
    }

    let engine = if cfg!(target_os = "windows") {
        "tauri-webview2-persistent"
    } else if cfg!(target_os = "macos") {
        "tauri-wkwebview-persistent"
    } else {
        "tauri-webkitgtk-persistent"
    };

    BrowserAuthStatus {
        engine: engine.to_string(),
        persistent_profile_dir: profile_dir.to_string_lossy().replace('\\', "/"),
        webview_cookies_present: cookies_present,
        webview_cookies_bytes: cookies_bytes,
        cdp_shared_profile_dir: persistent_cdp_profile_dir("chrome")
            .to_string_lossy()
            .replace('\\', "/"),
        system_browsers: detect_system_browsers(),
    }
}

#[tauri::command]
pub fn launch_shared_cdp_browser(
    browser_kind: Option<String>,
    port: Option<u16>,
    initial_url: Option<String>,
) -> Result<String, String> {
    let requested = browser_kind.unwrap_or_else(|| "chrome".to_string());
    let cdp_port = port.unwrap_or(9222);
    if cdp_port == 0 {
        return Err("CDP port must be between 1 and 65535".to_string());
    }

    let detected = detect_system_browsers();
    let target = detected
        .iter()
        .find(|browser| browser.id == requested)
        .or_else(|| detected.first())
        .ok_or_else(|| "No local Chrome or Edge installation found".to_string())?;

    let cdp_profile = persistent_cdp_profile_dir(&target.id);
    let mut cmd = Command::new(&target.executable);
    cmd.arg(format!("--remote-debugging-port={cdp_port}"))
        .arg(format!("--user-data-dir={}", cdp_profile.to_string_lossy()))
        .arg("--no-first-run")
        .arg("--no-default-browser-check");

    if let Some(raw_url) = initial_url {
        let trimmed = raw_url.trim();
        if !trimmed.is_empty() {
            let parsed = Url::parse(trimmed).map_err(|_| "Invalid initial URL".to_string())?;
            if !matches!(parsed.scheme(), "http" | "https") {
                return Err("Initial URL must use HTTP or HTTPS".to_string());
            }
            cmd.arg(parsed.to_string());
        }
    }

    cmd.spawn().map_err(|error| {
        format!(
            "Failed to launch {} with CDP port {cdp_port}: {error}",
            target.name
        )
    })?;

    Ok(format!(
        "Launched {} on CDP 127.0.0.1:{cdp_port} (persistent shared profile: {})",
        target.name,
        cdp_profile.to_string_lossy().replace('\\', "/")
    ))
}

#[tauri::command]
pub async fn sync_embedded_browser(
    app: AppHandle<Wry>,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    visible: bool,
) -> Result<(), String> {
    let state = app.state::<EmbeddedBrowserState>();
    // Serialize concurrent ResizeObserver / mount calls so we never race child creation.
    let _serial = state.sync_gate.lock().await;

    let trimmed = url.trim();
    let is_builtin = trimmed.is_empty() || trimmed.starts_with("aurora://");

    if !visible || is_builtin || width < 20.0 || height < 20.0 {
        if let Some(existing) = app.get_webview(EMBEDDED_BROWSER_LABEL) {
            let _ = existing.hide();
            let _ = existing.set_position(LogicalPosition::new(-10_000.0, -10_000.0));
            let _ = existing.set_size(LogicalSize::new(1.0, 1.0));
        }
        return Ok(());
    }

    let normalized = if trimmed.starts_with("http://")
        || trimmed.starts_with("https://")
        || trimmed.starts_with("about:")
    {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };

    let parsed_url = Url::parse(&normalized)
        .or_else(|_| Url::parse("about:blank"))
        .map_err(|error| format!("invalid browser url: {error}"))?;

    if let Some(existing) = app.get_webview(EMBEDDED_BROWSER_LABEL) {
        let _ = existing.set_position(LogicalPosition::new(x, y));
        let _ = existing.set_size(LogicalSize::new(width, height));
        let _ = existing.show();

        let should_navigate = {
            let mut guard = state
                .last_url
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            if *guard != normalized {
                *guard = normalized.clone();
                true
            } else {
                false
            }
        };
        if should_navigate {
            let _ = existing.navigate(parsed_url);
        }
        return Ok(());
    }

    let Some(main_win) = app.get_window("main").or_else(|| {
        app.get_webview_window("main")
            .map(|ww| ww.as_ref().window().clone())
    }) else {
        return Ok(());
    };

    // CRITICAL (Windows WebView2 / wry#583):
    // `Window::add_child` dispatches `run_on_main_thread` and pumps COM callbacks for
    // `CreateCoreWebView2EnvironmentWithOptions`. Running it from an `async` command inside
    // `spawn_blocking` ensures `WebMessageReceived` returns cleanly first and never deadlocks.
    let profile_dir = persistent_browser_profile_dir();
    let child = tauri::async_runtime::spawn_blocking(move || {
        let builder = WebviewBuilder::new(EMBEDDED_BROWSER_LABEL, WebviewUrl::External(parsed_url))
            .data_directory(profile_dir)
            .background_color(Color(255, 255, 255, 255));
        main_win.add_child(
            builder,
            LogicalPosition::new(x, y),
            LogicalSize::new(width, height),
        )
    })
    .await
    .map_err(|error| format!("embedded browser task failed to join: {error}"))?
    .map_err(|error| format!("failed to mount standard native browser webview: {error}"))?;

    let _ = child.show();
    *state
        .last_url
        .lock()
        .unwrap_or_else(|error| error.into_inner()) = normalized;
    Ok(())
}

#[tauri::command]
pub async fn embedded_browser_action(app: AppHandle<Wry>, action: String) -> Result<(), String> {
    let Some(webview) = app.get_webview(EMBEDDED_BROWSER_LABEL) else {
        return Ok(());
    };
    if action == "hide" {
        let _ = webview.hide();
        let _ = webview.set_position(LogicalPosition::new(-10_000.0, -10_000.0));
        let _ = webview.set_size(LogicalSize::new(1.0, 1.0));
        return Ok(());
    }
    let script = match action.as_str() {
        "back" => "window.history.back();",
        "forward" => "window.history.forward();",
        "reload" => "window.location.reload();",
        _ => return Ok(()),
    };
    webview
        .eval(script)
        .map_err(|error| format!("browser action '{action}' failed: {error}"))
}

/// Tear down the embedded child WebView2 / WKWebView cleanly before application exit
/// so sub-processes release `~/.dcc-buddy/browser-profile` locks cleanly.
pub fn destroy_embedded_browser<R: tauri::Runtime>(app: &AppHandle<R>) {
    if let Some(state) = app.try_state::<EmbeddedBrowserState>() {
        if let Ok(mut guard) = state.last_url.lock() {
            guard.clear();
        }
    }
    if let Some(webview) = app.get_webview(EMBEDDED_BROWSER_LABEL) {
        let _ = webview.hide();
        let _ = webview.close();
    }
}
