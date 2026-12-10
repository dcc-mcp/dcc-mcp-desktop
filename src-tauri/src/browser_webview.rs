//! Native OS Browser Kernel Surface (`WebView2` on Windows / `WKWebView` on macOS)
//! mounted directly inside the `main` Tauri window over the right pane's bounding box.
//! Zero iframe `X-Frame-Options` restrictions, shared persistent profile cookies, full WebGL/media.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::process::Command;
use std::sync::Mutex;
use tauri::webview::{Color, WebviewBuilder};
#[cfg(target_os = "windows")]
use tauri::Emitter;
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Url, WebviewUrl, Wry};

const EMBEDDED_BROWSER_LABEL: &str = "embedded_standard_browser";
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
const BROWSER_ELEMENT_COMMENT_EVENT: &str = "embedded-browser://element-comment";

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserElementCommentPayload {
    pub url: String,
    pub tag: String,
    pub selector: String,
    pub text: String,
    pub color: String,
    pub background: String,
    pub opacity: String,
    pub font: String,
    pub comment: String,
}

#[derive(Default)]
pub struct EmbeddedBrowserState {
    sync_gate: tokio::sync::Mutex<()>,
    last_url: Mutex<String>,
    last_theme: Mutex<String>,
}

#[cfg(target_os = "windows")]
fn apply_webview2_color_scheme(webview: &tauri::Webview<Wry>, dark: bool) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_13, COREWEBVIEW2_PREFERRED_COLOR_SCHEME_DARK,
        COREWEBVIEW2_PREFERRED_COLOR_SCHEME_LIGHT,
    };
    use windows_core::Interface;

    let _ = webview.with_webview(move |platform| unsafe {
        let Ok(core) = platform.controller().CoreWebView2() else {
            return;
        };
        let Ok(core13) = core.cast::<ICoreWebView2_13>() else {
            return;
        };
        if let Ok(profile) = core13.Profile() {
            let scheme = if dark {
                COREWEBVIEW2_PREFERRED_COLOR_SCHEME_DARK
            } else {
                COREWEBVIEW2_PREFERRED_COLOR_SCHEME_LIGHT
            };
            let _ = profile.SetPreferredColorScheme(scheme);
        }
    });
}

#[cfg(not(target_os = "windows"))]
fn apply_webview2_color_scheme(_webview: &tauri::Webview<Wry>, _dark: bool) {}

#[cfg(target_os = "windows")]
fn attach_comment_bridge(webview: &tauri::Webview<Wry>, app: AppHandle<Wry>) {
    use webview2_com::WebMessageReceivedEventHandler;
    use windows_core::PWSTR;

    let _ = webview.with_webview(move |platform| unsafe {
        let Ok(core) = platform.controller().CoreWebView2() else {
            return;
        };
        let mut token = 0i64;
        let handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let mut raw = PWSTR::null();
            if args.TryGetWebMessageAsString(&mut raw).is_ok() && !raw.is_null() {
                if let Ok(text) = raw.to_string() {
                    if let Ok(val) = serde_json::from_str::<serde_json::Value>(&text) {
                        if val.get("type").and_then(|v| v.as_str()) == Some("dcc-browser-comment") {
                            if let Ok(payload) =
                                serde_json::from_value::<BrowserElementCommentPayload>(val)
                            {
                                let _ = app.emit(BROWSER_ELEMENT_COMMENT_EVENT, payload);
                            }
                        }
                    }
                }
            }
            Ok(())
        }));
        let _ = core.add_WebMessageReceived(&handler, &mut token);
    });
}

#[cfg(not(target_os = "windows"))]
fn attach_comment_bridge(_webview: &tauri::Webview<Wry>, _app: AppHandle<Wry>) {}

const ELEMENT_PICKER_START_JS: &str = r#"(function(){
  if (window.__dccPickerCleanup) { window.__dccPickerCleanup(); }
  const highlight = document.createElement('div');
  highlight.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483645;border:2px solid #3b82f6;background:rgba(59,130,246,0.12);border-radius:4px;transition:all 60ms ease;display:none;';
  const badge = document.createElement('div');
  badge.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483646;background:#18181b;color:#f4f4f5;border:1px solid #3f3f46;border-radius:6px;padding:2px 7px;font:11px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;display:none;box-shadow:0 4px 12px rgba(0,0,0,0.45);';
  document.documentElement.appendChild(highlight);
  document.documentElement.appendChild(badge);
  let pinEl = null;
  let popoverEl = null;
  let locked = false;

  function cssSelector(el) {
    if (!el || el.nodeType !== 1) return '';
    if (el.id) return '#' + el.id;
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && parts.length < 4) {
      let s = cur.tagName.toLowerCase();
      if (cur.classList && cur.classList.length) {
        s += '.' + Array.from(cur.classList).slice(0, 2).join('.');
      }
      parts.unshift(s);
      cur = cur.parentElement;
    }
    return parts.join(' > ');
  }

  function removePopover() {
    if (pinEl) { pinEl.remove(); pinEl = null; }
    if (popoverEl) { popoverEl.remove(); popoverEl = null; }
    locked = false;
  }

  function onMove(e) {
    if (locked) return;
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (!el || el === highlight || el === badge || (popoverEl && popoverEl.contains(el))) return;
    const r = el.getBoundingClientRect();
    highlight.style.display = 'block';
    highlight.style.left = r.left + 'px';
    highlight.style.top = r.top + 'px';
    highlight.style.width = r.width + 'px';
    highlight.style.height = r.height + 'px';
    badge.style.display = 'block';
    badge.textContent = '<' + el.tagName.toLowerCase() + '>';
    badge.style.left = Math.max(8, r.left) + 'px';
    badge.style.top = Math.max(8, r.top - 24) + 'px';
  }

  function onClick(e) {
    if (popoverEl && popoverEl.contains(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (!el || el === highlight || el === badge) return;
    removePopover();
    locked = true;
    const r = el.getBoundingClientRect();
    const cs = window.getComputedStyle(el);
    const tag = el.tagName.toLowerCase();
    const selector = cssSelector(el);
    const text = (el.innerText || el.textContent || '').trim().slice(0, 140);

    pinEl = document.createElement('div');
    pinEl.style.cssText = 'position:fixed;z-index:2147483646;width:18px;height:18px;border-radius:9999px 9999px 9999px 2px;background:#3b82f6;border:2px solid #ffffff;box-shadow:0 3px 10px rgba(0,0,0,0.4);pointer-events:none;';
    pinEl.style.left = Math.min(window.innerWidth - 24, r.right - 6) + 'px';
    pinEl.style.top = Math.max(6, r.top - 10) + 'px';
    document.documentElement.appendChild(pinEl);

    popoverEl = document.createElement('div');
    popoverEl.style.cssText = 'position:fixed;z-index:2147483647;width:300px;background:#1e1f22;color:#e4e4e7;border:1px solid #383a40;border-radius:14px;padding:12px;font-family:system-ui,-apple-system,sans-serif;font-size:12px;box-shadow:0 14px 36px rgba(0,0,0,0.55);';
    const left = Math.min(window.innerWidth - 316, Math.max(12, r.left));
    const top = Math.min(window.innerHeight - 250, Math.max(12, r.bottom + 10));
    popoverEl.style.left = left + 'px';
    popoverEl.style.top = top + 'px';

    popoverEl.innerHTML =
      '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">' +
        '<span style="font-family:ui-monospace,monospace;font-size:11px;color:#a1a1aa;">&lt;' + tag + '&gt;</span>' +
        '<span style="font-size:10px;color:#71717a;max-width:190px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + selector.replace(/</g,'&lt;') + '</span>' +
      '</div>' +
      '<input id="__dcc_cmt_input" type="text" placeholder="Describe changes or ask Agent..." style="width:100%;box-sizing:border-box;background:#141517;color:#f4f4f5;border:1px solid #3f3f46;border-radius:8px;padding:7px 9px;font-size:12px;outline:none;margin-bottom:8px;" />' +
      '<div style="display:grid;grid-template-columns:64px 1fr;gap:4px 8px;font-size:11px;color:#a1a1aa;margin-bottom:10px;">' +
        '<span>Text</span><span style="color:#e4e4e7;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + (text || '-').replace(/</g,'&lt;') + '</span>' +
        '<span>Color</span><span style="color:#e4e4e7;font-family:ui-monospace,monospace;">' + cs.color + '</span>' +
        '<span>Background</span><span style="color:#e4e4e7;font-family:ui-monospace,monospace;">' + cs.backgroundColor + '</span>' +
        '<span>Font</span><span style="color:#e4e4e7;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + cs.fontFamily.split(',')[0] + '</span>' +
      '</div>' +
      '<div style="display:flex;justify-content:flex-end;gap:6px;">' +
        '<button id="__dcc_cmt_cancel" type="button" style="background:#27272a;color:#d4d4d8;border:1px solid #3f3f46;border-radius:999px;padding:4px 12px;font-size:11px;cursor:pointer;">Cancel</button>' +
        '<button id="__dcc_cmt_send" type="button" style="background:#3b82f6;color:#ffffff;border:none;border-radius:999px;padding:4px 14px;font-size:11px;font-weight:600;cursor:pointer;">Send to Agent</button>' +
      '</div>';

    document.documentElement.appendChild(popoverEl);
    const input = popoverEl.querySelector('#__dcc_cmt_input');
    const cancelBtn = popoverEl.querySelector('#__dcc_cmt_cancel');
    const sendBtn = popoverEl.querySelector('#__dcc_cmt_send');
    if (input) input.focus();

    function submit() {
      const comment = (input && input.value ? input.value.trim() : '') || 'Inspect this element';
      const payload = {
        type: 'dcc-browser-comment',
        url: window.location.href,
        tag,
        selector,
        text,
        color: cs.color,
        background: cs.backgroundColor,
        opacity: cs.opacity,
        font: cs.fontFamily,
        comment,
      };
      if (window.chrome && window.chrome.webview && window.chrome.webview.postMessage) {
        window.chrome.webview.postMessage(JSON.stringify(payload));
      }
      if (window.__dccPickerCleanup) window.__dccPickerCleanup();
    }

    if (cancelBtn) cancelBtn.addEventListener('click', () => { removePopover(); });
    if (sendBtn) sendBtn.addEventListener('click', submit);
    if (input) input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); submit(); }
      if (ev.key === 'Escape') { removePopover(); }
    });
  }

  function onKey(e) {
    if (e.key === 'Escape' && window.__dccPickerCleanup) {
      window.__dccPickerCleanup();
    }
  }

  document.addEventListener('mousemove', onMove, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('keydown', onKey, true);
  document.documentElement.style.cursor = 'crosshair';

  window.__dccPickerCleanup = function() {
    document.removeEventListener('mousemove', onMove, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKey, true);
    document.documentElement.style.cursor = '';
    highlight.remove();
    badge.remove();
    removePopover();
    delete window.__dccPickerCleanup;
  };
})();"#;

const ELEMENT_PICKER_STOP_JS: &str =
    "if (window.__dccPickerCleanup) { window.__dccPickerCleanup(); }";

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
#[allow(clippy::too_many_arguments)]
pub async fn sync_embedded_browser(
    app: AppHandle<Wry>,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    visible: bool,
    theme: Option<String>,
) -> Result<(), String> {
    let state = app.state::<EmbeddedBrowserState>();
    // Serialize concurrent ResizeObserver / mount calls so we never race child creation.
    let _serial = state.sync_gate.lock().await;
    let is_dark = theme
        .as_deref()
        .map(|t| !t.eq_ignore_ascii_case("light"))
        .unwrap_or(true);
    let theme_key = if is_dark { "dark" } else { "light" };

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

        let theme_changed = {
            let mut guard = state
                .last_theme
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            if *guard != theme_key {
                *guard = theme_key.to_string();
                true
            } else {
                false
            }
        };
        if theme_changed {
            apply_webview2_color_scheme(&existing, is_dark);
        }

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
    let bg_color = if is_dark {
        Color(15, 16, 18, 255)
    } else {
        Color(255, 255, 255, 255)
    };
    let child = tauri::async_runtime::spawn_blocking(move || {
        let builder = WebviewBuilder::new(EMBEDDED_BROWSER_LABEL, WebviewUrl::External(parsed_url))
            .data_directory(profile_dir)
            .background_color(bg_color);
        main_win.add_child(
            builder,
            LogicalPosition::new(x, y),
            LogicalSize::new(width, height),
        )
    })
    .await
    .map_err(|error| format!("embedded browser task failed to join: {error}"))?
    .map_err(|error| format!("failed to mount standard native browser webview: {error}"))?;

    apply_webview2_color_scheme(&child, is_dark);
    attach_comment_bridge(&child, app.clone());
    let _ = child.show();
    *state
        .last_url
        .lock()
        .unwrap_or_else(|error| error.into_inner()) = normalized;
    *state
        .last_theme
        .lock()
        .unwrap_or_else(|error| error.into_inner()) = theme_key.to_string();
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
    if action == "theme:dark" {
        apply_webview2_color_scheme(&webview, true);
        return Ok(());
    }
    if action == "theme:light" {
        apply_webview2_color_scheme(&webview, false);
        return Ok(());
    }
    let script = match action.as_str() {
        "back" => "window.history.back();",
        "forward" => "window.history.forward();",
        "reload" => "window.location.reload();",
        "picker:start" => ELEMENT_PICKER_START_JS,
        "picker:stop" => ELEMENT_PICKER_STOP_JS,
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
