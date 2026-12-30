//! Native OS Browser Kernel Surface (`WebView2` on Windows / `WKWebView` on macOS)
//! mounted directly inside the `main` Tauri window over the right pane's bounding box.
//! Zero iframe `X-Frame-Options` restrictions, shared persistent profile cookies, full WebGL/media.

use serde::{Deserialize, Serialize};
#[cfg(target_os = "windows")]
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::webview::{Color, DownloadEvent, WebviewBuilder};
use tauri::Emitter;
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Url, WebviewUrl, Wry};

static AGENT_OP_SEQ: AtomicU64 = AtomicU64::new(1);

pub const EMBEDDED_BROWSER_LABEL: &str = "embedded_standard_browser";
/// Fixed UUID (`dcc-embed-browser-store`) identifying the embedded browser's own
/// `WKWebsiteDataStore`, so clearing it can never touch the main window's data.
#[cfg(target_os = "macos")]
const EMBEDDED_BROWSER_DATA_STORE_ID: [u8; 16] = [
    0xdc, 0xc0, 0x00, 0x00, 0x65, 0x6d, 0x62, 0x65, 0x64, 0x64, 0x65, 0x64, 0x73, 0x74, 0x6f, 0x72,
];
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
const BROWSER_ELEMENT_COMMENT_EVENT: &str = "embedded-browser://element-comment";
const BROWSER_NAV_STATE_EVENT: &str = "embedded-browser://nav-state";
const BROWSER_DOWNLOAD_EVENT: &str = "embedded-browser://download";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserDownloadEventPayload {
    pub phase: String,
    pub file_name: String,
    pub path: Option<String>,
    pub url: String,
    pub bytes: Option<u64>,
    pub error: Option<String>,
}

fn resolve_user_downloads_dir(app: &AppHandle<Wry>) -> PathBuf {
    if let Ok(dir) = app.path().download_dir() {
        let _ = std::fs::create_dir_all(&dir);
        return dir;
    }
    let home = if cfg!(windows) {
        std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))
    } else {
        std::env::var_os("HOME")
    };
    let fallback = home
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("Downloads");
    let _ = std::fs::create_dir_all(&fallback);
    fallback
}

fn sanitize_download_filename(raw: &str) -> String {
    let normalized = raw.replace('\\', "/");
    let base = normalized.rsplit('/').next().unwrap_or("").trim();
    let cleaned: String = base
        .chars()
        .filter(|c| {
            !c.is_control() && !matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.').trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        return "download".to_string();
    }
    let mut out = String::new();
    for ch in trimmed.chars() {
        if out.len() + ch.len_utf8() > 180 {
            break;
        }
        out.push(ch);
    }
    if out.is_empty() {
        "download".to_string()
    } else {
        out
    }
}

fn percent_decode_utf8(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (
                (bytes[i + 1] as char).to_digit(16),
                (bytes[i + 2] as char).to_digit(16),
            ) {
                out.push(((hi << 4) | lo) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn extract_filename_from_content_disposition(header: &str) -> Option<String> {
    for part in header.split(';').map(str::trim) {
        let lower = part.to_ascii_lowercase();
        if lower.starts_with("filename*=") {
            let val = part[10..].trim().trim_matches('"');
            let encoded = val.split("''").nth(1).unwrap_or(val);
            let decoded = percent_decode_utf8(encoded);
            let safe = sanitize_download_filename(&decoded);
            if safe != "download" {
                return Some(safe);
            }
        }
    }
    for part in header.split(';').map(str::trim) {
        let lower = part.to_ascii_lowercase();
        if lower.starts_with("filename=") {
            let val = part[9..].trim().trim_matches('"');
            let safe = sanitize_download_filename(val);
            if safe != "download" {
                return Some(safe);
            }
        }
    }
    None
}

fn filename_from_url(url: &Url) -> String {
    let seg = url
        .path_segments()
        .and_then(|mut s| s.rfind(|part| !part.is_empty()))
        .unwrap_or("");
    let decoded = percent_decode_utf8(seg);
    sanitize_download_filename(&decoded)
}

fn allocate_unique_download_path(dir: &Path, filename: &str) -> PathBuf {
    let safe_name = sanitize_download_filename(filename);
    let candidate = dir.join(&safe_name);
    if !candidate.exists() {
        return candidate;
    }
    let path_obj = Path::new(&safe_name);
    let stem = path_obj
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("download");
    let ext = path_obj
        .extension()
        .and_then(|e| e.to_str())
        .filter(|e| !e.is_empty());
    for idx in 1..=999u32 {
        let numbered = match ext {
            Some(e) => format!("{stem} ({idx}).{e}"),
            None => format!("{stem} ({idx})"),
        };
        let next = dir.join(numbered);
        if !next.exists() {
            return next;
        }
    }
    dir.join(format!(
        "{stem}-{}",
        AGENT_OP_SEQ.fetch_add(1, Ordering::Relaxed)
    ))
}

fn attach_download_handler(
    builder: WebviewBuilder<Wry>,
    app: AppHandle<Wry>,
) -> WebviewBuilder<Wry> {
    builder.on_download(move |_webview, event| {
        match event {
            DownloadEvent::Requested { url, destination } => {
                let downloads_dir = resolve_user_downloads_dir(&app);
                let suggested = destination
                    .file_name()
                    .and_then(|n| n.to_str())
                    .map(sanitize_download_filename)
                    .filter(|s| s != "download")
                    .unwrap_or_else(|| filename_from_url(&url));
                let target = allocate_unique_download_path(&downloads_dir, &suggested);
                let file_name = target
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("download")
                    .to_string();
                let path_str = target.to_string_lossy().into_owned();
                *destination = target;
                let _ = app.emit_to(
                    "main",
                    BROWSER_DOWNLOAD_EVENT,
                    BrowserDownloadEventPayload {
                        phase: "started".to_string(),
                        file_name,
                        path: Some(path_str),
                        url: url.to_string(),
                        bytes: None,
                        error: None,
                    },
                );
            }
            DownloadEvent::Finished { url, path, success } => {
                let file_name = path
                    .as_ref()
                    .and_then(|p| p.file_name())
                    .and_then(|n| n.to_str())
                    .map(ToString::to_string)
                    .unwrap_or_else(|| filename_from_url(&url));
                let bytes = path
                    .as_ref()
                    .and_then(|p| std::fs::metadata(p).ok())
                    .map(|m| m.len());
                let path_str = path.map(|p| p.to_string_lossy().into_owned());
                let _ = app.emit_to(
                    "main",
                    BROWSER_DOWNLOAD_EVENT,
                    BrowserDownloadEventPayload {
                        phase: if success { "completed" } else { "failed" }.to_string(),
                        file_name,
                        path: path_str,
                        url: url.to_string(),
                        bytes,
                        error: (!success).then(|| "Browser download did not complete".to_string()),
                    },
                );
            }
            _ => {}
        }
        true
    })
}

/// Download a URL directly from the right-pane browser toolbar into the user's Downloads
/// directory, honoring `Content-Disposition` headers and emitting live download events.
#[tauri::command]
pub async fn download_browser_url(
    app: AppHandle<Wry>,
    url: String,
    suggested_name: Option<String>,
) -> Result<BrowserDownloadEventPayload, String> {
    let parsed = Url::parse(url.trim()).map_err(|e| format!("Invalid download URL: {e}"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("Only http:// and https:// URLs can be downloaded".to_string());
    }

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| format!("Failed to initialize download client: {e}"))?;

    let resp = client
        .get(parsed.clone())
        .send()
        .await
        .map_err(|e| format!("Download request failed: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("Download failed with HTTP {}", resp.status()));
    }

    let cd_name = resp
        .headers()
        .get(reqwest::header::CONTENT_DISPOSITION)
        .and_then(|v| v.to_str().ok())
        .and_then(extract_filename_from_content_disposition);
    let url_name = filename_from_url(&parsed);
    let initial_name = cd_name
        .or_else(|| {
            suggested_name
                .as_deref()
                .map(sanitize_download_filename)
                .filter(|s| s != "download")
        })
        .unwrap_or(url_name);

    let downloads_dir = resolve_user_downloads_dir(&app);
    let target = allocate_unique_download_path(&downloads_dir, &initial_name);
    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("download")
        .to_string();
    let path_str = target.to_string_lossy().into_owned();

    let _ = app.emit_to(
        "main",
        BROWSER_DOWNLOAD_EVENT,
        BrowserDownloadEventPayload {
            phase: "started".to_string(),
            file_name: file_name.clone(),
            path: Some(path_str.clone()),
            url: parsed.to_string(),
            bytes: None,
            error: None,
        },
    );

    let bytes_buf = match resp.bytes().await {
        Ok(b) => b,
        Err(err) => {
            let msg = format!("Failed reading download stream: {err}");
            let _ = app.emit_to(
                "main",
                BROWSER_DOWNLOAD_EVENT,
                BrowserDownloadEventPayload {
                    phase: "failed".to_string(),
                    file_name,
                    path: None,
                    url: parsed.to_string(),
                    bytes: None,
                    error: Some(msg.clone()),
                },
            );
            return Err(msg);
        }
    };

    if let Err(err) = std::fs::write(&target, &bytes_buf) {
        let msg = format!("Failed saving {}: {err}", target.display());
        let _ = app.emit_to(
            "main",
            BROWSER_DOWNLOAD_EVENT,
            BrowserDownloadEventPayload {
                phase: "failed".to_string(),
                file_name,
                path: None,
                url: parsed.to_string(),
                bytes: None,
                error: Some(msg.clone()),
            },
        );
        return Err(msg);
    }

    let payload = BrowserDownloadEventPayload {
        phase: "completed".to_string(),
        file_name,
        path: Some(path_str),
        url: parsed.to_string(),
        bytes: Some(bytes_buf.len() as u64),
        error: None,
    };
    let _ = app.emit_to("main", BROWSER_DOWNLOAD_EVENT, payload.clone());
    Ok(payload)
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserElementRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserElementCommentPayload {
    #[serde(default)]
    pub mode: Option<String>,
    pub url: String,
    pub tag: String,
    pub selector: String,
    pub text: String,
    #[serde(default)]
    pub outer_html: Option<String>,
    #[serde(default)]
    pub rect: Option<BrowserElementRect>,
    pub color: String,
    pub background: String,
    pub opacity: String,
    pub font: String,
    pub comment: String,
    #[serde(default)]
    pub element_count: Option<u32>,
    #[serde(default)]
    pub dispatch: Option<bool>,
}

pub struct EmbeddedBrowserState {
    profile_root: PathBuf,
    sync_gate: tokio::sync::Mutex<()>,
    last_url: Mutex<String>,
    last_theme: Mutex<String>,
    last_bounds: Mutex<Option<(i32, i32, i32, i32)>>,
    is_loading: Mutex<bool>,
    #[cfg(target_os = "windows")]
    pending_agent_ops: Mutex<HashMap<String, tokio::sync::oneshot::Sender<serde_json::Value>>>,
}

pub fn report_page_load(app: &AppHandle<Wry>, loading: bool) {
    if let Some(state) = app.try_state::<EmbeddedBrowserState>() {
        *state
            .is_loading
            .lock()
            .unwrap_or_else(|error| error.into_inner()) = loading;
    }
    let _ = app.emit_to(
        "main",
        BROWSER_NAV_STATE_EVENT,
        serde_json::json!({ "loading": loading }),
    );
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmbeddedBrowserAgentOp {
    pub action: String,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub selector: Option<String>,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub key: Option<String>,
    #[serde(default)]
    pub delta_y: Option<f64>,
    #[serde(default)]
    pub label: Option<String>,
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
    use webview2_com::{
        take_pwstr, HistoryChangedEventHandler, NavigationCompletedEventHandler,
        NavigationStartingEventHandler, WebMessageReceivedEventHandler,
    };
    use windows_core::{BOOL, PWSTR};

    let _ = webview.with_webview(move |platform| unsafe {
        let Ok(core) = platform.controller().CoreWebView2() else {
            return;
        };
        let mut msg_token = 0i64;
        let app_msg = app.clone();
        let handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let mut raw = PWSTR::null();
            if args.TryGetWebMessageAsString(&mut raw).is_ok() && !raw.is_null() {
                let text = take_pwstr(raw);
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(&text) {
                    let msg_type = val.get("type").and_then(|v| v.as_str());
                    if msg_type == Some("dcc-browser-comment") {
                        if let Ok(payload) = serde_json::from_value::<BrowserElementCommentPayload>(val) {
                            let _ = app_msg.emit(BROWSER_ELEMENT_COMMENT_EVENT, payload);
                        }
                    } else if msg_type == Some("dcc-browser-agent-result") {
                        if let Some(op_id) = val.get("opId").and_then(|v| v.as_str()) {
                            if let Some(st) = app_msg.try_state::<EmbeddedBrowserState>() {
                                if let Ok(mut pending) = st.pending_agent_ops.lock() {
                                    if let Some(tx) = pending.remove(op_id) {
                                        let _ = tx.send(val);
                                    }
                                }
                            }
                        }
                    }
                }
            }
            Ok(())
        }));
        let _ = core.add_WebMessageReceived(&handler, &mut msg_token);

        // Observe the actual native history. Changing the requested tab URL
        // here would ask the bounds synchronizer to navigate a second time.
        let mut history_token = 0i64;
        let app_history = app.clone();
        let history = HistoryChangedEventHandler::create(Box::new(move |sender, _| {
            let Some(browser) = sender else { return Ok(()) };
            let mut source = PWSTR::null();
            browser.Source(&mut source)?;
            let address = take_pwstr(source);
            let Ok(url) = Url::parse(&address) else { return Ok(()) };
            if !matches!(url.scheme(), "http" | "https")
                || !url.username().is_empty() || url.password().is_some()
            {
                return Ok(());
            }
            let mut back = BOOL::default();
            let mut forward = BOOL::default();
            browser.CanGoBack(&mut back)?;
            browser.CanGoForward(&mut forward)?;
            let _ = app_history.emit_to(
                "main",
                BROWSER_NAV_STATE_EVENT,
                serde_json::json!({
                    "location": url.as_str(), "canGoBack": back.as_bool(), "canGoForward": forward.as_bool()
                }),
            );
            Ok(())
        }));
        let _ = core.add_HistoryChanged(&history, &mut history_token);

        let mut start_token = 0i64;
        let app_start = app.clone();
        let start_handler = NavigationStartingEventHandler::create(Box::new(move |_, _| {
            report_page_load(&app_start, true);
            Ok(())
        }));
        let _ = core.add_NavigationStarting(&start_handler, &mut start_token);

        let mut done_token = 0i64;
        let app_done = app.clone();
        let done_handler = NavigationCompletedEventHandler::create(Box::new(move |_, _| {
            report_page_load(&app_done, false);
            Ok(())
        }));
        let _ = core.add_NavigationCompleted(&done_handler, &mut done_token);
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
  let dragBox = null;
  let dragStart = null;
  let dragged = false;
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
    if (dragBox) { dragBox.remove(); dragBox = null; }
    locked = false;
  }

  function openAnnotationPopover(meta) {
    removePopover();
    locked = true;
    const r = meta.rect;

    pinEl = document.createElement('div');
    pinEl.style.cssText = 'position:fixed;z-index:2147483646;width:18px;height:18px;border-radius:9999px 9999px 9999px 2px;background:#3b82f6;border:2px solid #ffffff;box-shadow:0 3px 10px rgba(0,0,0,0.4);pointer-events:none;';
    pinEl.style.left = Math.min(window.innerWidth - 24, r.x + r.width - 6) + 'px';
    pinEl.style.top = Math.max(6, r.y - 10) + 'px';
    document.documentElement.appendChild(pinEl);

    highlight.style.display = 'block';
    highlight.style.left = r.x + 'px';
    highlight.style.top = r.y + 'px';
    highlight.style.width = r.width + 'px';
    highlight.style.height = r.height + 'px';

    popoverEl = document.createElement('div');
    popoverEl.style.cssText = 'position:fixed;z-index:2147483647;width:316px;background:#1e1f22;color:#e4e4e7;border:1px solid #383a40;border-radius:14px;padding:12px;font-family:system-ui,-apple-system,sans-serif;font-size:12px;box-shadow:0 14px 36px rgba(0,0,0,0.55);';
    const left = Math.min(window.innerWidth - 332, Math.max(12, r.x));
    const top = Math.min(window.innerHeight - 256, Math.max(12, r.y + r.height + 10));
    popoverEl.style.left = left + 'px';
    popoverEl.style.top = top + 'px';

    const headerTag = meta.mode === 'region'
      ? ('Region ' + Math.round(r.width) + 'x' + Math.round(r.height))
      : ('&lt;' + meta.tag + '&gt;');
    const subMeta = meta.mode === 'region'
      ? (meta.elementCount + ' elements')
      : meta.selector.replace(/</g,'&lt;');

    popoverEl.innerHTML =
      '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">' +
        '<span style="font-family:ui-monospace,monospace;font-size:11px;color:#93c5fd;">' + headerTag + '</span>' +
        '<span style="font-size:10px;color:#71717a;max-width:190px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + subMeta + '</span>' +
      '</div>' +
      '<input id="__dcc_cmt_input" type="text" placeholder="Describe changes or ask Agent (Enter to send)..." style="width:100%;box-sizing:border-box;background:#141517;color:#f4f4f5;border:1px solid #3f3f46;border-radius:8px;padding:7px 9px;font-size:12px;outline:none;margin-bottom:8px;" />' +
      '<div style="display:grid;grid-template-columns:64px 1fr;gap:4px 8px;font-size:11px;color:#a1a1aa;margin-bottom:10px;">' +
        '<span>Text</span><span style="color:#e4e4e7;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + (meta.text || '-').replace(/</g,'&lt;') + '</span>' +
        '<span>Color</span><span style="color:#e4e4e7;font-family:ui-monospace,monospace;">' + (meta.color || '-') + '</span>' +
        '<span>Background</span><span style="color:#e4e4e7;font-family:ui-monospace,monospace;">' + (meta.background || '-') + '</span>' +
        '<span>Font</span><span style="color:#e4e4e7;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + ((meta.font || '-').split(',')[0]) + '</span>' +
      '</div>' +
      '<div style="display:flex;justify-content:flex-end;gap:6px;">' +
        '<button id="__dcc_cmt_cancel" type="button" style="background:#27272a;color:#d4d4d8;border:1px solid #3f3f46;border-radius:999px;padding:4px 11px;font-size:11px;cursor:pointer;">Cancel</button>' +
        '<button id="__dcc_cmt_pin" type="button" style="background:#27272a;color:#e4e4e7;border:1px solid #52525b;border-radius:999px;padding:4px 11px;font-size:11px;cursor:pointer;">Insert</button>' +
        '<button id="__dcc_cmt_send" type="button" style="background:#3b82f6;color:#ffffff;border:none;border-radius:999px;padding:4px 14px;font-size:11px;font-weight:600;cursor:pointer;">Send to Thread</button>' +
      '</div>';

    document.documentElement.appendChild(popoverEl);
    const input = popoverEl.querySelector('#__dcc_cmt_input');
    const cancelBtn = popoverEl.querySelector('#__dcc_cmt_cancel');
    const pinBtn = popoverEl.querySelector('#__dcc_cmt_pin');
    const sendBtn = popoverEl.querySelector('#__dcc_cmt_send');
    if (input) input.focus();

    function emitPayload(dispatch) {
      const comment = (input && input.value ? input.value.trim() : '') || (meta.mode === 'region' ? 'Inspect this selected region' : 'Inspect this element');
      const payload = {
        type: 'dcc-browser-comment',
        mode: meta.mode,
        url: window.location.href,
        tag: meta.tag,
        selector: meta.selector,
        text: meta.text,
        outerHtml: meta.outerHtml,
        rect: meta.rect,
        color: meta.color,
        background: meta.background,
        opacity: meta.opacity,
        font: meta.font,
        elementCount: meta.elementCount,
        comment,
        dispatch,
      };
      if (window.chrome && window.chrome.webview && window.chrome.webview.postMessage) {
        window.chrome.webview.postMessage(JSON.stringify(payload));
      }
      if (window.__dccPickerCleanup) window.__dccPickerCleanup();
    }

    if (cancelBtn) cancelBtn.addEventListener('click', () => { removePopover(); });
    if (pinBtn) pinBtn.addEventListener('click', () => emitPayload(false));
    if (sendBtn) sendBtn.addEventListener('click', () => emitPayload(true));
    if (input) input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); emitPayload(true); }
      if (ev.key === 'Escape') { removePopover(); }
    });
  }

  function onMouseDown(e) {
    if (locked || (popoverEl && popoverEl.contains(e.target))) return;
    if (e.button !== 0) return;
    dragStart = { x: e.clientX, y: e.clientY };
    dragged = false;
  }

  function onMove(e) {
    if (locked) return;
    if (dragStart) {
      const dx = e.clientX - dragStart.x;
      const dy = e.clientY - dragStart.y;
      if (Math.hypot(dx, dy) > 14) {
        dragged = true;
        if (!dragBox) {
          dragBox = document.createElement('div');
          dragBox.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483646;border:2px dashed #38bdf8;background:rgba(56,189,248,0.14);border-radius:6px;';
          document.documentElement.appendChild(dragBox);
        }
        const x = Math.min(dragStart.x, e.clientX);
        const y = Math.min(dragStart.y, e.clientY);
        dragBox.style.left = x + 'px';
        dragBox.style.top = y + 'px';
        dragBox.style.width = Math.abs(dx) + 'px';
        dragBox.style.height = Math.abs(dy) + 'px';
        highlight.style.display = 'none';
        badge.style.display = 'block';
        badge.textContent = 'Box ' + Math.round(Math.abs(dx)) + 'x' + Math.round(Math.abs(dy));
        badge.style.left = Math.max(8, x) + 'px';
        badge.style.top = Math.max(8, y - 24) + 'px';
        return;
      }
    }
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (!el || el === highlight || el === badge || (popoverEl && popoverEl.contains(el))) return;
    const r = el.getBoundingClientRect();
    highlight.style.display = 'block';
    highlight.style.left = r.left + 'px';
    highlight.style.top = r.top + 'px';
    highlight.style.width = r.width + 'px';
    highlight.style.height = r.height + 'px';
    badge.style.display = 'block';
    badge.textContent = '<' + el.tagName.toLowerCase() + '> · click or drag box';
    badge.style.left = Math.max(8, r.left) + 'px';
    badge.style.top = Math.max(8, r.top - 24) + 'px';
  }

  function onMouseUp(e) {
    if (!dragStart) return;
    const start = dragStart;
    dragStart = null;
    if (!dragged) return;
    e.preventDefault();
    e.stopPropagation();
    const x = Math.min(start.x, e.clientX);
    const y = Math.min(start.y, e.clientY);
    const width = Math.max(16, Math.abs(e.clientX - start.x));
    const height = Math.max(16, Math.abs(e.clientY - start.y));
    const hits = [];
    for (const el of document.querySelectorAll('h1,h2,h3,p,a,button,span,div,img,li,code')) {
      if (el === highlight || el === badge || el === dragBox) continue;
      const br = el.getBoundingClientRect();
      if (br.width < 4 || br.height < 4) continue;
      if (br.left < x + width && br.right > x && br.top < y + height && br.bottom > y) {
        const txt = (el.innerText || '').trim();
        if (txt && txt.length < 180) hits.push(txt);
        if (hits.length >= 6) break;
      }
    }
    openAnnotationPopover({
      mode: 'region',
      tag: 'region',
      selector: '',
      text: Array.from(new Set(hits)).join(' | ').slice(0, 180),
      outerHtml: '',
      rect: { x, y, width, height },
      color: '-',
      background: '-',
      opacity: '1',
      font: '-',
      elementCount: hits.length || 1,
    });
  }

  function onClick(e) {
    if (popoverEl && popoverEl.contains(e.target)) return;
    if (dragged) { dragged = false; e.preventDefault(); e.stopPropagation(); return; }
    e.preventDefault();
    e.stopPropagation();
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (!el || el === highlight || el === badge) return;
    const r = el.getBoundingClientRect();
    const cs = window.getComputedStyle(el);
    openAnnotationPopover({
      mode: 'element',
      tag: el.tagName.toLowerCase(),
      selector: cssSelector(el),
      text: (el.innerText || el.textContent || '').trim().slice(0, 160),
      outerHtml: (el.outerHTML || '').slice(0, 260),
      rect: { x: r.left, y: r.top, width: r.width, height: r.height },
      color: cs.color,
      background: cs.backgroundColor,
      opacity: cs.opacity,
      font: cs.fontFamily,
      elementCount: 1,
    });
  }

  function onKey(e) {
    if (e.key === 'Escape' && window.__dccPickerCleanup) {
      window.__dccPickerCleanup();
    }
  }

  document.addEventListener('mousedown', onMouseDown, true);
  document.addEventListener('mousemove', onMove, true);
  document.addEventListener('mouseup', onMouseUp, true);
  document.addEventListener('click', onClick, true);
  document.addEventListener('keydown', onKey, true);
  document.documentElement.style.cursor = 'crosshair';

  window.__dccPickerCleanup = function() {
    document.removeEventListener('mousedown', onMouseDown, true);
    document.removeEventListener('mousemove', onMove, true);
    document.removeEventListener('mouseup', onMouseUp, true);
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

#[cfg(not(windows))]
pub(crate) fn default_profile_root() -> PathBuf {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join(".dcc-buddy")
}

impl EmbeddedBrowserState {
    pub fn new(profile_root: PathBuf) -> Self {
        Self {
            profile_root,
            sync_gate: Default::default(),
            last_url: Default::default(),
            last_theme: Default::default(),
            last_bounds: Default::default(),
            is_loading: Default::default(),
            #[cfg(target_os = "windows")]
            pending_agent_ops: Default::default(),
        }
    }

    pub(crate) fn browser_profile_dir(&self) -> PathBuf {
        self.profile_root.join("browser-profile")
    }

    pub(crate) fn cdp_profile_dir(&self, browser_id: &str) -> PathBuf {
        self.profile_root.join(format!("cdp-{browser_id}-profile"))
    }
}

fn prepare_profile(dir: PathBuf) -> Result<PathBuf, String> {
    std::fs::create_dir_all(&dir)
        .map_err(|error| format!("Cannot prepare browser profile: {error}"))?;
    Ok(dir)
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
pub fn get_browser_auth_status(state: tauri::State<'_, EmbeddedBrowserState>) -> BrowserAuthStatus {
    let profile_dir = state.browser_profile_dir();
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
        cdp_shared_profile_dir: state
            .cdp_profile_dir("chrome")
            .to_string_lossy()
            .replace('\\', "/"),
        system_browsers: detect_system_browsers(),
    }
}

#[tauri::command]
pub fn launch_shared_cdp_browser(
    state: tauri::State<'_, EmbeddedBrowserState>,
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

    let cdp_profile = prepare_profile(state.cdp_profile_dir(&target.id))?;
    let mut user_data_arg = std::ffi::OsString::from("--user-data-dir=");
    user_data_arg.push(&cdp_profile);
    let mut cmd = Command::new(&target.executable);
    cmd.arg(format!("--remote-debugging-port={cdp_port}"))
        .arg(user_data_arg)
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
) -> Result<Option<bool>, String> {
    let state = app.state::<EmbeddedBrowserState>();
    // Serialize concurrent ResizeObserver / mount calls so we never race child creation.
    let _serial = state.sync_gate.lock().await;
    if crate::desktop_lifecycle::is_exiting(&app) {
        return Ok(None);
    }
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
            if let Ok(mut bounds_guard) = state.last_bounds.lock() {
                *bounds_guard = None;
            }
        }
        return Ok(None);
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
        let next_bounds = (
            x.round() as i32,
            y.round() as i32,
            width.round() as i32,
            height.round() as i32,
        );
        let bounds_changed = {
            let mut bounds_guard = state
                .last_bounds
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            if *bounds_guard != Some(next_bounds) {
                *bounds_guard = Some(next_bounds);
                true
            } else {
                false
            }
        };
        if bounds_changed {
            let _ = existing.set_position(LogicalPosition::new(x, y));
            let _ = existing.set_size(LogicalSize::new(width, height));
        }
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
            *state
                .is_loading
                .lock()
                .unwrap_or_else(|error| error.into_inner()) = true;
            let _ = existing.navigate(parsed_url);
            return Ok(Some(true));
        }
        let loading = *state
            .is_loading
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let _ = app.emit_to(
            "main",
            BROWSER_NAV_STATE_EVENT,
            serde_json::json!({ "loading": loading }),
        );
        return Ok(Some(loading));
    }

    let Some(_permit) = crate::DeferredWebviews::acquire(&app).await else {
        return Ok(None);
    };
    let Some(main_win) = app.get_window("main") else {
        return Ok(None);
    };

    // CRITICAL (Windows WebView2 / wry#583):
    // `Window::add_child` dispatches `run_on_main_thread` and pumps COM callbacks for
    // `CreateCoreWebView2EnvironmentWithOptions`. Running it from an `async` command inside
    // `spawn_blocking` ensures `WebMessageReceived` returns cleanly first and never deadlocks.
    let profile_dir = prepare_profile(state.browser_profile_dir())?;
    let bg_color = if is_dark {
        Color(15, 16, 18, 255)
    } else {
        Color(255, 255, 255, 255)
    };
    let app_for_dl = app.clone();
    let child = tauri::async_runtime::spawn_blocking(move || {
        let builder = WebviewBuilder::new(EMBEDDED_BROWSER_LABEL, WebviewUrl::External(parsed_url))
            .data_directory(profile_dir)
            .background_color(bg_color);
        let builder = attach_download_handler(builder, app_for_dl);
        // macOS: WKWebView ignores `data_directory`; a dedicated data store keeps
        // "clear browsing data" from wiping the main window's WKWebsiteDataStore.
        #[cfg(target_os = "macos")]
        let builder = builder.data_store_identifier(EMBEDDED_BROWSER_DATA_STORE_ID);
        #[cfg(target_os = "windows")]
        let builder = builder.additional_browser_args(
            "--disable-background-timer-throttling --disable-renderer-backgrounding --disable-features=TranslateUI",
        );
        main_win.add_child(
            builder,
            LogicalPosition::new(x, y),
            LogicalSize::new(width, height),
        )
    })
    .await
    .map_err(|error| format!("embedded browser task failed to join: {error}"))?
    .map_err(|error| format!("failed to mount standard native browser webview: {error}"))?;

    if crate::desktop_lifecycle::is_exiting(&app) {
        let _ = child.close();
        return Ok(None);
    }
    apply_webview2_color_scheme(&child, is_dark);
    attach_comment_bridge(&child, app.clone());
    *state
        .is_loading
        .lock()
        .unwrap_or_else(|error| error.into_inner()) = true;
    let _ = child.show();
    *state
        .last_url
        .lock()
        .unwrap_or_else(|error| error.into_inner()) = normalized;
    *state
        .last_theme
        .lock()
        .unwrap_or_else(|error| error.into_inner()) = theme_key.to_string();
    *state
        .last_bounds
        .lock()
        .unwrap_or_else(|error| error.into_inner()) = Some((
        x.round() as i32,
        y.round() as i32,
        width.round() as i32,
        height.round() as i32,
    ));
    Ok(Some(true))
}

/// The first explicit prefetch may need a hidden child. The caller holds
/// sync_gate, shared with normal mounts, for the entire creation and navigation.
async fn warm_up_embedded_browser(app: &AppHandle<Wry>, state: &EmbeddedBrowserState) {
    let Some(_permit) = crate::DeferredWebviews::acquire(app).await else {
        return;
    };
    let Some(main_win) = app.get_window("main") else {
        return;
    };

    let Ok(blank_url) = Url::parse("about:blank") else {
        return;
    };
    let Ok(profile_dir) = prepare_profile(state.browser_profile_dir()) else {
        return;
    };
    let app_for_dl = app.clone();
    let child_res = tauri::async_runtime::spawn_blocking(move || {
        let builder = WebviewBuilder::new(EMBEDDED_BROWSER_LABEL, WebviewUrl::External(blank_url))
            .focused(false)
            .data_directory(profile_dir)
            .background_color(Color(15, 16, 18, 255));
        let builder = attach_download_handler(builder, app_for_dl);
        // Same dedicated store as the visible path so pre-warmed and shown
        // webviews share one isolated, clearable data store on macOS.
        #[cfg(target_os = "macos")]
        let builder = builder.data_store_identifier(EMBEDDED_BROWSER_DATA_STORE_ID);
        #[cfg(target_os = "windows")]
        let builder = builder.additional_browser_args(
            "--disable-background-timer-throttling --disable-renderer-backgrounding --disable-features=TranslateUI",
        );
        main_win.add_child(
            builder,
            LogicalPosition::new(-10_000.0, -10_000.0),
            LogicalSize::new(1.0, 1.0),
        )
    })
    .await;

    if let Ok(Ok(child)) = child_res {
        if crate::desktop_lifecycle::is_exiting(app) {
            let _ = child.close();
            return;
        }
        let _ = child.hide();
        apply_webview2_color_scheme(&child, true);
        attach_comment_bridge(&child, app.clone());
        *state
            .last_url
            .lock()
            .unwrap_or_else(|error| error.into_inner()) = "about:blank".to_string();
        *state
            .last_theme
            .lock()
            .unwrap_or_else(|error| error.into_inner()) = "dark".to_string();
    }
}

/// Speculatively navigates the pre-warmed hidden embedded browser (e.g. on link hover)
/// without hijacking an actively visible page.
#[tauri::command]
pub async fn prefetch_embedded_browser(app: AppHandle<Wry>, url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if trimmed.is_empty() || trimmed.starts_with("aurora://") {
        return Ok(());
    }
    let normalized = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };
    let Ok(parsed_url) = Url::parse(&normalized) else {
        return Ok(());
    };
    let state = app.state::<EmbeddedBrowserState>();
    let _serial = state.sync_gate.lock().await;
    if crate::desktop_lifecycle::is_exiting(&app) {
        return Ok(());
    }
    if app.get_webview(EMBEDDED_BROWSER_LABEL).is_none() {
        warm_up_embedded_browser(&app, &state).await;
    }
    let Some(existing) = app.get_webview(EMBEDDED_BROWSER_LABEL) else {
        return Ok(());
    };
    let is_hidden = state
        .last_bounds
        .lock()
        .map(|guard| guard.is_none())
        .unwrap_or(false);
    if !is_hidden {
        return Ok(());
    }
    let should_navigate = {
        let mut guard = state
            .last_url
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if *guard != normalized {
            *guard = normalized;
            true
        } else {
            false
        }
    };
    if should_navigate {
        let _ = existing.navigate(parsed_url);
    }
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
    if let Some(selector) = action.strip_prefix("highlight:") {
        let escaped = serde_json::to_string(selector).unwrap_or_else(|_| "\"\"".to_string());
        let script = format!(
            r#"(function(){{
              const sel = {escaped};
              if (!sel) return;
              const el = document.querySelector(sel);
              if (!el) return;
              el.scrollIntoView({{ behavior: 'smooth', block: 'center' }});
              const r = el.getBoundingClientRect();
              const ring = document.createElement('div');
              ring.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483646;border:2px solid #3b82f6;background:rgba(59,130,246,0.16);border-radius:6px;transition:opacity 400ms ease;';
              ring.style.left = r.left + 'px';
              ring.style.top = r.top + 'px';
              ring.style.width = r.width + 'px';
              ring.style.height = r.height + 'px';
              document.documentElement.appendChild(ring);
              setTimeout(() => {{ ring.style.opacity = '0'; }}, 1400);
              setTimeout(() => {{ ring.remove(); }}, 1850);
            }})();"#
        );
        return webview
            .eval(&script)
            .map_err(|error| format!("browser highlight failed: {error}"));
    }
    if action == "reload" {
        if let Some(state) = app.try_state::<EmbeddedBrowserState>() {
            *state
                .is_loading
                .lock()
                .unwrap_or_else(|error| error.into_inner()) = true;
        }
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

/// Executes a structured Agent automation operation inside the native embedded browser
/// (`navigate`, `click`, `fill`, `press`, `scroll`, `highlight`, `extract`, `status`) with
/// visible in-page Agent Buddy visual target feedback and verified DOM readback.
#[tauri::command]
pub async fn embedded_browser_agent_op(
    app: AppHandle<Wry>,
    op: EmbeddedBrowserAgentOp,
) -> Result<serde_json::Value, String> {
    let Some(webview) = app.get_webview(EMBEDDED_BROWSER_LABEL) else {
        return Ok(serde_json::json!({
            "ok": false,
            "action": op.action,
            "error": "embedded_standard_browser is not mounted"
        }));
    };

    if op.action == "navigate" {
        let target = op.url.as_deref().unwrap_or("").trim();
        if target.is_empty() {
            return Ok(serde_json::json!({
                "ok": false,
                "action": "navigate",
                "error": "url is required"
            }));
        }
        let normalized = if target.starts_with("http://")
            || target.starts_with("https://")
            || target.starts_with("about:")
        {
            target.to_string()
        } else {
            format!("https://{target}")
        };
        let parsed = Url::parse(&normalized)
            .map_err(|error| format!("invalid embedded browser url: {error}"))?;
        webview
            .navigate(parsed)
            .map_err(|error| format!("embedded browser navigate failed: {error}"))?;
        if let Some(st) = app.try_state::<EmbeddedBrowserState>() {
            if let Ok(mut guard) = st.last_url.lock() {
                *guard = normalized.clone();
            }
        }
        return Ok(serde_json::json!({
            "ok": true,
            "action": "navigate",
            "url": normalized
        }));
    }

    let op_id = format!("bop_{}", AGENT_OP_SEQ.fetch_add(1, Ordering::Relaxed));
    let op_json = serde_json::to_string(&op).unwrap_or_else(|_| "{}".to_string());
    let op_id_json = serde_json::to_string(&op_id).unwrap_or_else(|_| "\"\"".to_string());

    let script = format!(
        r#"(function(){{
  const op = {op_json};
  const opId = {op_id_json};
  const post = (payload) => {{
    try {{
      if (window.chrome && window.chrome.webview && window.chrome.webview.postMessage) {{
        window.chrome.webview.postMessage(JSON.stringify(Object.assign({{ type: 'dcc-browser-agent-result', opId }}, payload)));
      }}
    }} catch (_e) {{}}
  }};
  const showBuddyCue = (el, label) => {{
    try {{
      if (!el || !el.getBoundingClientRect) return;
      el.scrollIntoView({{ behavior: 'instant', block: 'center' }});
      const r = el.getBoundingClientRect();
      const ring = document.createElement('div');
      ring.setAttribute('data-dcc-agent-cue', 'true');
      ring.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483646;border:2px solid #16B9E6;background:rgba(22,185,230,0.14);border-radius:6px;transition:opacity 320ms ease;';
      ring.style.left = Math.max(0, r.left - 3) + 'px';
      ring.style.top = Math.max(0, r.top - 3) + 'px';
      ring.style.width = Math.max(12, r.width + 6) + 'px';
      ring.style.height = Math.max(12, r.height + 6) + 'px';
      const tag = document.createElement('div');
      tag.textContent = label || 'DCC Buddy';
      tag.style.cssText = 'position:absolute;top:-24px;left:0;background:#111318;color:#f4f4f5;border:1px solid #16B9E6;border-radius:999px;padding:1px 8px;font:600 11px/1.5 -apple-system,Segoe UI,sans-serif;white-space:nowrap;';
      ring.appendChild(tag);
      document.documentElement.appendChild(ring);
      setTimeout(() => {{ ring.style.opacity = '0'; }}, 950);
      setTimeout(() => {{ ring.remove(); }}, 1350);
    }} catch (_e) {{}}
  }};
  try {{
    const action = op.action || 'status';
    const sel = op.selector || '';
    const el = sel ? document.querySelector(sel) : null;
    if ((action === 'click' || action === 'fill' || action === 'highlight') && !el) {{
      post({{ ok: false, action, selector: sel, error: 'Element not found: ' + sel, url: location.href, title: document.title }});
      return;
    }}
    if (action === 'click' && el) {{
      showBuddyCue(el, op.label || 'Agent Click');
      el.focus && el.focus();
      el.click();
      post({{ ok: true, action, selector: sel, tag: el.tagName, text: (el.innerText || el.textContent || '').trim().slice(0, 240), url: location.href, title: document.title }});
      return;
    }}
    if (action === 'fill' && el) {{
      showBuddyCue(el, op.label || 'Agent Type');
      const val = op.text || '';
      el.focus && el.focus();
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, val); else el.value = val;
      el.dispatchEvent(new Event('input', {{ bubbles: true }}));
      el.dispatchEvent(new Event('change', {{ bubbles: true }}));
      post({{ ok: true, action, selector: sel, value: el.value, url: location.href, title: document.title }});
      return;
    }}
    if (action === 'press') {{
      const target = el || document.activeElement || document.body;
      const key = op.key || 'Enter';
      target.dispatchEvent(new KeyboardEvent('keydown', {{ key, bubbles: true }}));
      target.dispatchEvent(new KeyboardEvent('keyup', {{ key, bubbles: true }}));
      post({{ ok: true, action, key, url: location.href, title: document.title }});
      return;
    }}
    if (action === 'scroll') {{
      const dy = typeof op.deltaY === 'number' ? op.deltaY : 320;
      window.scrollBy({{ top: dy, behavior: 'instant' }});
      post({{ ok: true, action, scrollY: Math.round(window.scrollY), scrollHeight: document.documentElement.scrollHeight, url: location.href, title: document.title }});
      return;
    }}
    if (action === 'highlight' && el) {{
      showBuddyCue(el, op.label || 'Agent Focus');
      post({{ ok: true, action, selector: sel, url: location.href, title: document.title }});
      return;
    }}
    const node = el || document.body;
    const text = ((node && (node.innerText || node.textContent)) || '').replace(/\s+/g, ' ').trim().slice(0, 1200);
    const headings = Array.from(document.querySelectorAll('h1,h2,h3')).slice(0, 8).map((h) => (h.textContent || '').trim()).filter(Boolean);
    const interactiveCount = document.querySelectorAll('a,button,input,textarea,select,[role="button"]').length;
    post({{ ok: true, action, selector: sel || null, url: location.href, title: document.title, text, headings, interactiveCount, scrollY: Math.round(window.scrollY) }});
  }} catch (err) {{
    post({{ ok: false, action: op.action, error: String(err && err.message ? err.message : err), url: location.href }});
  }}
}})();"#
    );

    #[cfg(target_os = "windows")]
    {
        let (tx, rx) = tokio::sync::oneshot::channel();
        let state = app.state::<EmbeddedBrowserState>();
        {
            let mut pending = state
                .pending_agent_ops
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            pending.insert(op_id.clone(), tx);
        }
        if let Err(error) = webview.eval(&script) {
            if let Ok(mut pending) = state.pending_agent_ops.lock() {
                pending.remove(&op_id);
            }
            return Err(format!("embedded browser agent eval failed: {error}"));
        }
        match tokio::time::timeout(Duration::from_secs(4), rx).await {
            Ok(Ok(val)) => Ok(val),
            _ => {
                if let Ok(mut pending) = state.pending_agent_ops.lock() {
                    pending.remove(&op_id);
                }
                Ok(agent_op_timeout_result(&op.action))
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        webview
            .eval(&script)
            .map_err(|error| format!("embedded browser agent eval failed: {error}"))?;
        Ok(agent_op_unsupported_result(&op.action))
    }
}

/// Tear down the child before exit so subprocesses can release the selected profile.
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

/// Returns whether a macOS marketing version string supports custom
/// `WKWebsiteDataStore` identifiers (introduced in macOS 14).
#[cfg(any(target_os = "macos", test))]
fn macos_version_supports_isolated_store(version: &str) -> bool {
    version
        .trim()
        .split('.')
        .next()
        .and_then(|major| major.parse::<u32>().ok())
        .is_some_and(|major| major >= 14)
}

#[cfg(target_os = "macos")]
fn macos_supports_isolated_data_store() -> bool {
    let Ok(output) = Command::new("sw_vers").arg("-productVersion").output() else {
        return false;
    };
    let Ok(version) = String::from_utf8(output.stdout) else {
        return false;
    };
    macos_version_supports_isolated_store(&version)
}

/// How long to wait for a native clear-browsing-data completion callback before
/// treating the outcome as unknown. Keeping this shared across platforms makes
/// the "success is reported only after native completion" contract identical on
/// Windows, macOS and Linux.
const CLEAR_DATA_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);

/// Turns a timed-out native clear into an explicit "result unknown" error so the
/// UI never shows a success confirmation while data may still be present. Shared
/// by all platforms; platform-specific tests below verify the timeout path.
fn clear_data_recv_result(
    received: Result<Result<(), String>, std::sync::mpsc::RecvTimeoutError>,
) -> Result<(), String> {
    match received {
        Ok(result) => result,
        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
            Err("browsing data clear timed out; result is unknown".to_string())
        }
        Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
            Err("browsing data clear callback was lost; result is unknown".to_string())
        }
    }
}

/// Turns a timed-out embedded-browser operation readback into an explicit
/// "result unknown" outcome. A timeout must never be reported as success:
/// callers record success telemetry and Buddy completion from `ok`, so a false
/// success would mark an unread operation as done.
/// Only the Windows readback path can time out waiting on the WebView2 bridge.
#[cfg(target_os = "windows")]
fn agent_op_timeout_result(action: &str) -> serde_json::Value {
    serde_json::json!({
        "ok": false,
        "action": action,
        "error": "embedded browser readback timed out; result is unknown",
        "timedOutReadback": true
    })
}

/// Result for an operation whose readback bridge is unavailable on the current
/// platform. The WebView2 postMessage bridge only exists on Windows, so on
/// macOS/Linux the operation's actual outcome cannot be inspected; report that
/// honestly instead of claiming success.
#[cfg(not(target_os = "windows"))]
fn agent_op_unsupported_result(action: &str) -> serde_json::Value {
    serde_json::json!({
        "ok": false,
        "action": action,
        "error": "embedded browser agent result readback is only supported on Windows"
    })
}

/// Clears cookies, cache and site storage of the embedded browser webview.
/// Returns `false` when the browser surface is not open (nothing was cleared).
#[tauri::command]
pub async fn clear_embedded_browser_data(app: AppHandle<Wry>) -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    if !macos_supports_isolated_data_store() {
        return Err(
            "clearing browsing data requires macOS 14 or newer to keep app data isolated"
                .to_string(),
        );
    }

    let Some(webview) = app.get_webview(EMBEDDED_BROWSER_LABEL) else {
        return Ok(false);
    };

    #[cfg(target_os = "windows")]
    {
        use webview2_com::{
            ClearBrowsingDataCompletedHandler,
            Microsoft::Web::WebView2::Win32::{ICoreWebView2Profile2, ICoreWebView2_13},
        };
        use windows_core::Interface;

        // `Webview::clear_all_browsing_data` only reports that the native call was
        // dispatched; its completion handler discards errors. Drive the COM operation
        // directly so success is reported only after the native clear actually finishes,
        // and dispatch failures or HRESULT errors reach the user.
        let (tx, rx) = std::sync::mpsc::channel::<Result<(), String>>();
        let dispatch = webview.with_webview(move |platform| unsafe {
            let outcome = (|| -> Result<(), String> {
                let core = platform
                    .controller()
                    .CoreWebView2()
                    .map_err(|error| format!("failed to access WebView2 core: {error}"))?;
                let profile = core
                    .cast::<ICoreWebView2_13>()
                    .and_then(|core13| core13.Profile())
                    .and_then(|profile| profile.cast::<ICoreWebView2Profile2>())
                    .map_err(|error| format!("failed to access WebView2 profile: {error}"))?;
                let completed_tx = tx.clone();
                let handler = ClearBrowsingDataCompletedHandler::create(Box::new(
                    move |result: windows_core::Result<()>| {
                        let _ = completed_tx
                            .send(result.map_err(|error| {
                                format!("failed to clear browsing data: {error}")
                            }));
                        Ok(())
                    },
                ));
                profile
                    .ClearBrowsingDataAll(&handler)
                    .map_err(|error| format!("failed to clear browsing data: {error}"))
            })();
            if let Err(error) = outcome {
                let _ = tx.send(Err(error));
            }
        });
        dispatch.map_err(|error| format!("failed to dispatch browsing data clear: {error}"))?;
        // The main thread keeps pumping the event loop, so the WebView2 completion
        // callback can fire while this blocking receive waits for its result.
        let result = tauri::async_runtime::spawn_blocking(move || {
            clear_data_recv_result(rx.recv_timeout(CLEAR_DATA_TIMEOUT))
        })
        .await
        .map_err(|error| format!("browsing data clear task failed: {error}"))?;
        result?;
        Ok(true)
    }

    #[cfg(target_os = "macos")]
    {
        use block2::RcBlock;
        use objc2::MainThreadMarker;
        use objc2_foundation::NSDate;
        use objc2_web_kit::{WKWebView, WKWebsiteDataStore};

        // Wry's `clear_all_browsing_data` passes an empty completion block and
        // discards the outcome, so success would be reported before data is gone.
        // Drive WKWebsiteDataStore directly and wait for its completion block.
        let (tx, rx) = std::sync::mpsc::channel::<Result<(), String>>();
        let dispatch = webview.with_webview(move |platform| {
            let outcome = (|| -> Result<(), String> {
                let mtm = MainThreadMarker::new()
                    .ok_or_else(|| "browsing data clear requires the main thread".to_string())?;
                let webview = unsafe { &*platform.inner().cast::<WKWebView>() };
                let store = unsafe { webview.configuration().websiteDataStore() };

                // Only clear a store we can confirm is the embedded browser's own
                // isolated store. A missing/mismatched identifier means we cannot
                // prove main-window data is safe, so refuse and report the unknown
                // instead of silently clearing (or claiming success).
                let actual = unsafe { store.identifier() }.map(|id| id.as_bytes());
                if actual.as_ref() != Some(&EMBEDDED_BROWSER_DATA_STORE_ID) {
                    return Err(
                        "embedded browser data store is not isolated; result is unknown"
                            .to_string(),
                    );
                }

                let types = unsafe { WKWebsiteDataStore::allWebsiteDataTypes(mtm) };
                let date = NSDate::dateWithTimeIntervalSince1970(0.0);
                let completed_tx = tx.clone();
                let handler = RcBlock::new(move || {
                    let _ = completed_tx.send(Ok(()));
                });
                unsafe {
                    store
                        .removeDataOfTypes_modifiedSince_completionHandler(&types, &date, &handler);
                }
                Ok(())
            })();
            if let Err(error) = outcome {
                let _ = tx.send(Err(error));
            }
        });
        dispatch.map_err(|error| format!("failed to dispatch browsing data clear: {error}"))?;
        let result = tauri::async_runtime::spawn_blocking(move || {
            clear_data_recv_result(rx.recv_timeout(CLEAR_DATA_TIMEOUT))
        })
        .await
        .map_err(|error| format!("browsing data clear task failed: {error}"))?;
        result?;
        Ok(true)
    }

    #[cfg(target_os = "linux")]
    {
        use webkit2gtk::{WebContextExt, WebViewExt, WebsiteDataManagerExtManual};

        // Wry's `clear_all_browsing_data` passes an empty callback and ignores
        // both errors and a missing data manager. Drive WebKitGTK directly and
        // wait for the async completion so success means the data is gone.
        let (tx, rx) = std::sync::mpsc::channel::<Result<(), String>>();
        let dispatch = webview.with_webview(move |platform| {
            let outcome = (|| -> Result<(), String> {
                let webview = platform.inner();
                let context = webview.context().ok_or_else(|| {
                    "failed to access WebKit context; result is unknown".to_string()
                })?;
                let manager = context.website_data_manager().ok_or_else(|| {
                    "failed to access WebKit website data manager; result is unknown".to_string()
                })?;
                let completed_tx = tx.clone();
                manager.clear(
                    webkit2gtk::WebsiteDataTypes::ALL,
                    webkit2gtk::glib::TimeSpan::from_seconds(0),
                    None::<&webkit2gtk::gio::Cancellable>,
                    move |result| {
                        let _ = completed_tx
                            .send(result.map_err(|error| {
                                format!("failed to clear browsing data: {error}")
                            }));
                    },
                );
                Ok(())
            })();
            if let Err(error) = outcome {
                let _ = tx.send(Err(error));
            }
        });
        dispatch.map_err(|error| format!("failed to dispatch browsing data clear: {error}"))?;
        let result = tauri::async_runtime::spawn_blocking(move || {
            clear_data_recv_result(rx.recv_timeout(CLEAR_DATA_TIMEOUT))
        })
        .await
        .map_err(|error| format!("browsing data clear task failed: {error}"))?;
        result?;
        Ok(true)
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
        // The clear command is only wired for desktop platforms with a verified
        // native completion signal. On any other platform we cannot confirm the
        // outcome, so report it explicitly instead of claiming success.
        let _ = &webview;
        Err(
            "clearing browsing data is not supported on this platform; result is unknown"
                .to_string(),
        )
    }
}

#[cfg(test)]
mod tests {
    #[cfg(target_os = "windows")]
    use super::agent_op_timeout_result;
    #[cfg(not(target_os = "windows"))]
    use super::agent_op_unsupported_result;
    use super::{
        clear_data_recv_result, macos_version_supports_isolated_store, CLEAR_DATA_TIMEOUT,
    };
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    #[test]
    fn browser_and_cdp_reuse_their_own_directories_and_fail_closed() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("account");
        let first = super::EmbeddedBrowserState::new(root.clone());
        let sidebar = super::prepare_profile(first.browser_profile_dir()).unwrap();
        let chrome = super::prepare_profile(first.cdp_profile_dir("chrome")).unwrap();
        assert_ne!(sidebar, chrome);
        let marker = sidebar.join("test-marker");
        std::fs::write(&marker, b"session").unwrap();
        drop(first);
        let restarted = super::EmbeddedBrowserState::new(root);
        assert_eq!(
            super::prepare_profile(restarted.browser_profile_dir()).unwrap(),
            sidebar
        );
        assert_eq!(restarted.cdp_profile_dir("chrome"), chrome);
        assert_eq!(std::fs::read(&marker).unwrap(), b"session");
        let blocked = super::EmbeddedBrowserState::new(marker);
        assert!(super::prepare_profile(blocked.browser_profile_dir()).is_err());
        assert!(super::prepare_profile(blocked.cdp_profile_dir("edge")).is_err());
    }

    #[test]
    fn isolated_store_requires_macos_14_or_newer() {
        assert!(macos_version_supports_isolated_store("14.0"));
        assert!(macos_version_supports_isolated_store("15.2.1"));
        assert!(macos_version_supports_isolated_store("26.1"));
    }

    #[test]
    fn isolated_store_rejects_older_or_unparseable_versions() {
        assert!(!macos_version_supports_isolated_store("13.6.1"));
        assert!(!macos_version_supports_isolated_store("10.15.7"));
        assert!(!macos_version_supports_isolated_store(""));
        assert!(!macos_version_supports_isolated_store("unknown"));
    }

    // The native branches all send their completion through an mpsc channel and
    // resolve it through `clear_data_recv_result`. These tests exercise that
    // contract on every platform (no macOS/Linux toolchain required to run them).

    #[test]
    fn delayed_native_completion_is_reported_after_it_arrives() {
        let (tx, rx) = mpsc::channel::<Result<(), String>>();
        let start = Instant::now();
        let producer = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(30));
            let _ = tx.send(Ok(()));
        });
        let result = clear_data_recv_result(rx.recv_timeout(CLEAR_DATA_TIMEOUT));
        producer.join().unwrap();
        assert!(result.is_ok(), "delayed success must be reported");
        assert!(
            start.elapsed() >= Duration::from_millis(20),
            "caller must wait for the native completion"
        );
    }

    #[test]
    fn native_failure_is_propagated_for_retry() {
        let (tx, rx) = mpsc::channel::<Result<(), String>>();
        tx.send(Err(
            "failed to clear browsing data: native error".to_string()
        ))
        .unwrap();
        let error = clear_data_recv_result(rx.recv_timeout(CLEAR_DATA_TIMEOUT)).unwrap_err();
        assert!(error.contains("native error"));
    }

    #[test]
    fn missing_data_manager_error_is_propagated() {
        // Mirrors the error a missing WebKit data manager / non-isolated store sends.
        let (tx, rx) = mpsc::channel::<Result<(), String>>();
        tx.send(Err(
            "failed to access WebKit website data manager; result is unknown".to_string(),
        ))
        .unwrap();
        let error = clear_data_recv_result(rx.recv_timeout(CLEAR_DATA_TIMEOUT)).unwrap_err();
        assert!(error.contains("result is unknown"));
    }

    #[test]
    fn timeout_is_reported_as_unknown_not_success() {
        let (tx, rx) = mpsc::channel::<Result<(), String>>();
        let held = tx; // keep sender alive so the channel is not disconnected
        let received = rx.recv_timeout(Duration::from_millis(10));
        let error = clear_data_recv_result(received).unwrap_err();
        assert!(error.contains("unknown"), "timeout must not claim success");
        drop(held);
    }

    #[test]
    fn disconnected_callback_is_reported_as_unknown() {
        let (tx, rx) = mpsc::channel::<Result<(), String>>();
        drop(tx);
        let error = clear_data_recv_result(rx.recv_timeout(CLEAR_DATA_TIMEOUT)).unwrap_err();
        assert!(error.contains("unknown"));
    }

    #[test]
    #[cfg(target_os = "windows")]
    fn agent_op_timeout_is_not_reported_as_success() {
        let result = agent_op_timeout_result("extract");
        assert_eq!(result["ok"], false);
        assert_eq!(result["action"], "extract");
        assert_eq!(result["timedOutReadback"], true);
        assert!(result["error"]
            .as_str()
            .map(|e| e.contains("unknown"))
            .unwrap_or(false));
    }

    #[test]
    #[cfg(not(target_os = "windows"))]
    fn agent_op_unsupported_platform_is_not_reported_as_success() {
        let result = agent_op_unsupported_result("status");
        assert_eq!(result["ok"], false);
        assert_eq!(result["action"], "status");
        assert!(result["error"]
            .as_str()
            .map(|e| !e.is_empty())
            .unwrap_or(false));
    }

    #[test]
    fn download_filename_sanitization_and_collision_dedup_work_cleanly() {
        assert_eq!(
            super::sanitize_download_filename("../../evil/GuideKit.zip"),
            "GuideKit.zip"
        );
        assert_eq!(
            super::sanitize_download_filename("report:final*?.pdf"),
            "reportfinal.pdf"
        );
        assert_eq!(super::sanitize_download_filename("   "), "download");
        assert_eq!(
            super::extract_filename_from_content_disposition(
                "attachment; filename=\"GuideKit.zip\""
            ),
            Some("GuideKit.zip".to_string())
        );
        assert_eq!(
            super::extract_filename_from_content_disposition(
                "attachment; filename*=UTF-8''GuideKit%20v1.zip"
            ),
            Some("GuideKit v1.zip".to_string())
        );

        let dir = tempfile::tempdir().expect("tempdir");
        let first = super::allocate_unique_download_path(dir.path(), "GuideKit.zip");
        assert_eq!(first, dir.path().join("GuideKit.zip"));
        std::fs::write(&first, b"zip1").unwrap();
        let second = super::allocate_unique_download_path(dir.path(), "GuideKit.zip");
        assert_eq!(second, dir.path().join("GuideKit (1).zip"));
    }
}
