//! Native OS Browser Kernel Surface (`WebView2` on Windows / `WKWebView` on macOS)
//! mounted directly inside the `main` Tauri window over the right pane's bounding box.
//! Zero iframe `X-Frame-Options` restrictions, shared persistent profile cookies, full WebGL/media.

use std::path::PathBuf;
use std::sync::Mutex;
use tauri::webview::WebviewBuilder;
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Url, WebviewUrl, Wry};

const EMBEDDED_BROWSER_LABEL: &str = "embedded_standard_browser";

#[derive(Default)]
pub struct EmbeddedBrowserState {
    last_url: Mutex<String>,
}

fn persistent_browser_profile_dir() -> PathBuf {
    std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::temp_dir())
        .join(".dcc-buddy")
        .join("browser-profile")
}

#[tauri::command]
pub fn sync_embedded_browser(
    app: AppHandle<Wry>,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    visible: bool,
) -> Result<(), String> {
    let state = app.state::<EmbeddedBrowserState>();

    if !visible || width < 20.0 || height < 20.0 {
        if let Some(existing) = app.get_webview(EMBEDDED_BROWSER_LABEL) {
            let _ = existing.hide();
        }
        return Ok(());
    }

    let parsed_url = Url::parse(&url)
        .or_else(|_| Url::parse("about:blank"))
        .map_err(|e| format!("invalid browser url: {e}"))?;

    if let Some(existing) = app.get_webview(EMBEDDED_BROWSER_LABEL) {
        let _ = existing.set_position(LogicalPosition::new(x, y));
        let _ = existing.set_size(LogicalSize::new(width, height));
        let _ = existing.show();

        let mut guard = state.last_url.lock().unwrap();
        if *guard != url {
            *guard = url;
            let _ = existing.navigate(parsed_url);
        }
        return Ok(());
    }

    let Some(main_win) = app.get_window("main") else {
        return Ok(());
    };

    let profile_dir = persistent_browser_profile_dir();
    let _ = std::fs::create_dir_all(&profile_dir);

    let builder = WebviewBuilder::new(
        EMBEDDED_BROWSER_LABEL,
        WebviewUrl::External(parsed_url),
    )
    .data_directory(profile_dir);

    let child = main_win
        .add_child(
            builder,
            LogicalPosition::new(x, y),
            LogicalSize::new(width, height),
        )
        .map_err(|e| format!("failed to mount standard native browser webview: {e}"))?;

    let _ = child.show();
    *state.last_url.lock().unwrap() = url;
    Ok(())
}

#[tauri::command]
pub fn embedded_browser_action(app: AppHandle<Wry>, action: String) -> Result<(), String> {
    let Some(webview) = app.get_webview(EMBEDDED_BROWSER_LABEL) else {
        return Ok(());
    };
    let script = match action.as_str() {
        "back" => "window.history.back();",
        "forward" => "window.history.forward();",
        "reload" => "window.location.reload();",
        _ => return Ok(()),
    };
    webview
        .eval(script)
        .map_err(|e| format!("browser action '{action}' failed: {e}"))
}
