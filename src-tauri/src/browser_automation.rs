//! In-process native browser automation driver for `dcc-mcp-desktop`.
//!
//! Architecture synthesized from REA teardown of Google Antigravity and OpenAI Codex Desktop:
//! - Windows: drives each embedded child WebView2 strictly in-process via
//!   `ICoreWebView2::CallDevToolsProtocolMethod` (zero TCP debugging ports exposed,
//!   immune to WebView2 Runtime 150 elevated-process `--remote-debugging-port` blocking,
//!   zero OS cursor hijacking, shares `~/.dcc-buddy/browser-profile` persistent login cookies).
//! - Non-Windows (macOS / Linux): exposes the exact same cross-platform contract with explicit
//!   capability diagnostics so builds and tests remain portable everywhere.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{Webview, Wry};

const DEFAULT_CDP_TIMEOUT_MS: u64 = 12_000;
const MAX_WAIT_TIMEOUT_MS: u64 = 15_000;
const MAX_TEXT_CONTEXT_CHARS: usize = 32_000;
const MAX_SNAPSHOT_ELEMENTS: usize = 200;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CachedElement {
    pub ref_id: String,
    pub role: String,
    pub name: String,
    pub tag: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub is_password: bool,
    pub disabled: bool,
    pub value: Option<String>,
    pub href: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TabSnapshot {
    pub snapshot_id: String,
    pub tab_id: String,
    pub url: String,
    pub title: String,
    pub viewport: ViewportMetrics,
    pub outline_markdown: String,
    pub elements: Vec<CachedElement>,
    pub screenshot_png_base64: Option<String>,
    pub truncated: bool,
    pub created_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ViewportMetrics {
    pub width: f64,
    pub height: f64,
    pub scroll_x: f64,
    pub scroll_y: f64,
    pub device_pixel_ratio: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TabContextRead {
    pub tab_id: String,
    pub url: String,
    pub title: String,
    pub selection: String,
    pub text: String,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConsoleLogEntry {
    pub level: String,
    pub message: String,
    pub timestamp_ms: u64,
}

#[derive(Default)]
pub struct SnapshotCache {
    by_tab: Mutex<HashMap<String, CachedTabSnapshot>>,
    seq: Mutex<u64>,
}

#[derive(Debug, Clone)]
struct CachedTabSnapshot {
    snapshot_id: String,
    url: String,
    elements: HashMap<String, CachedElement>,
}

impl SnapshotCache {
    pub fn store(&self, tab_id: &str, url: &str, elements: &[CachedElement]) -> String {
        let next_seq = {
            let mut s = self.seq.lock().unwrap_or_else(|e| e.into_inner());
            *s += 1;
            *s
        };
        let snapshot_id = format!("sb_{next_seq}");
        let map = elements
            .iter()
            .cloned()
            .map(|el| (el.ref_id.clone(), el))
            .collect();
        let mut guard = self.by_tab.lock().unwrap_or_else(|e| e.into_inner());
        guard.insert(
            tab_id.to_string(),
            CachedTabSnapshot {
                snapshot_id: snapshot_id.clone(),
                url: url.to_string(),
                elements: map,
            },
        );
        snapshot_id
    }

    pub fn resolve(&self, tab_id: &str, ref_id: &str) -> Option<(String, CachedElement)> {
        let guard = self.by_tab.lock().unwrap_or_else(|e| e.into_inner());
        let snap = guard.get(tab_id)?;
        let el = snap.elements.get(ref_id)?.clone();
        Some((snap.snapshot_id.clone(), el))
    }

    pub fn invalidate(&self, tab_id: &str) {
        let mut guard = self.by_tab.lock().unwrap_or_else(|e| e.into_inner());
        guard.remove(tab_id);
    }

    #[allow(dead_code)]
    pub fn last_url(&self, tab_id: &str) -> Option<String> {
        let guard = self.by_tab.lock().unwrap_or_else(|e| e.into_inner());
        guard.get(tab_id).map(|s| s.url.clone())
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Returns whether a raw CDP method is safe for origin-scoped developer inspection.
/// Blocks cookie/credential/storage exfiltration and browser-level escapes (aligned with
/// Codex's origin-scoped `cdp` capability and Antigravity's guest debugger boundaries).
pub fn is_allowed_raw_cdp_method(method: &str) -> bool {
    let trimmed = method.trim();
    if trimmed.is_empty() || !trimmed.contains('.') {
        return false;
    }

    const BLOCKED_EXACT: &[&str] = &[
        "Network.getAllCookies",
        "Network.getCookies",
        "Network.setCookie",
        "Network.setCookies",
        "Network.deleteCookies",
        "Network.clearBrowserCookies",
        "Storage.getCookies",
        "Storage.setCookies",
        "Storage.clearCookies",
        "Page.setDownloadBehavior",
        "Browser.setDownloadBehavior",
        "Target.createBrowserContext",
        "Target.disposeBrowserContext",
        "Target.createTarget",
    ];
    if BLOCKED_EXACT
        .iter()
        .any(|b| b.eq_ignore_ascii_case(trimmed))
    {
        return false;
    }

    const ALLOWED_PREFIXES: &[&str] = &[
        "Accessibility.",
        "CSS.",
        "Console.",
        "DOM.",
        "DOMSnapshot.",
        "Emulation.setEmulatedMedia",
        "Log.",
        "Page.captureScreenshot",
        "Page.getFrameTree",
        "Page.getLayoutMetrics",
        "Page.getNavigationHistory",
        "Performance.",
        "Runtime.evaluate",
        "Runtime.getProperties",
    ];
    ALLOWED_PREFIXES
        .iter()
        .any(|prefix| trimmed.starts_with(prefix))
}

/// Low-level in-process CDP invocation against a live Tauri child WebView.
#[cfg(windows)]
pub async fn call_cdp(
    webview: &Webview<Wry>,
    method: &str,
    params: Value,
    timeout_ms: Option<u64>,
) -> Result<Value, String> {
    use tokio::sync::oneshot;
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows_core::HSTRING;

    let method_owned = method.to_string();
    let params_json = serde_json::to_string(&params)
        .map_err(|err| format!("failed to serialize CDP params for {method_owned}: {err}"))?;
    let (tx, rx) = oneshot::channel::<Result<String, String>>();
    let tx_cell = std::sync::Arc::new(Mutex::new(Some(tx)));
    let tx_for_err = std::sync::Arc::clone(&tx_cell);
    let method_for_closure = method_owned.clone();

    webview
        .with_webview(move |platform_webview| {
            let send_once = |res: Result<String, String>| {
                if let Ok(mut guard) = tx_cell.lock() {
                    if let Some(sender) = guard.take() {
                        let _ = sender.send(res);
                    }
                }
            };

            let controller = platform_webview.controller();
            let core = match unsafe { controller.CoreWebView2() } {
                Ok(c) => c,
                Err(err) => {
                    send_once(Err(format!("WebView2 CoreWebView2 unavailable: {err}")));
                    return;
                }
            };

            let method_h = HSTRING::from(method_for_closure.as_str());
            let params_h = HSTRING::from(params_json.as_str());
            let tx_cb = std::sync::Arc::clone(&tx_cell);
            let method_cb = method_for_closure.clone();

            let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                move |hr, result_json| {
                    let outcome = match hr {
                        Ok(()) => Ok(result_json),
                        Err(err) => Err(format!("CDP {method_cb} failed: {err}")),
                    };
                    if let Ok(mut guard) = tx_cb.lock() {
                        if let Some(sender) = guard.take() {
                            let _ = sender.send(outcome);
                        }
                    }
                    Ok(())
                },
            ));

            if let Err(err) =
                unsafe { core.CallDevToolsProtocolMethod(&method_h, &params_h, &handler) }
            {
                send_once(Err(format!(
                    "CallDevToolsProtocolMethod({method_for_closure}) dispatch error: {err}"
                )));
            }
        })
        .map_err(|err| {
            if let Ok(mut guard) = tx_for_err.lock() {
                let _ = guard.take();
            }
            format!("with_webview dispatch failed for {method_owned}: {err}")
        })?;

    let wait_ms = timeout_ms
        .unwrap_or(DEFAULT_CDP_TIMEOUT_MS)
        .clamp(250, 30_000);
    let raw = tokio::time::timeout(Duration::from_millis(wait_ms), rx)
        .await
        .map_err(|_| format!("CDP {method_owned} timed out after {wait_ms}ms"))?
        .map_err(|_| format!("CDP {method_owned} channel closed before completion"))??;

    if raw.trim().is_empty() {
        return Ok(json!({}));
    }
    serde_json::from_str::<Value>(&raw)
        .map_err(|err| format!("CDP {method_owned} returned invalid JSON: {err}"))
}

#[cfg(not(windows))]
pub async fn call_cdp(
    _webview: &Webview<Wry>,
    method: &str,
    _params: Value,
    _timeout_ms: Option<u64>,
) -> Result<Value, String> {
    Err(format!(
        "In-process CDP ({method}) requires Windows WebView2; WebKit script bridge adapter is pending on this OS"
    ))
}

/// Evaluate a self-contained read/mutation expression via CDP `Runtime.evaluate` and unpack `result.value`.
pub async fn eval_cdp_json(
    webview: &Webview<Wry>,
    expression: &str,
    await_promise: bool,
) -> Result<Value, String> {
    let resp = call_cdp(
        webview,
        "Runtime.evaluate",
        json!({
            "expression": expression,
            "returnByValue": true,
            "awaitPromise": await_promise,
            "userGesture": true,
        }),
        None,
    )
    .await?;

    if let Some(exc) = resp.get("exceptionDetails") {
        let text = exc
            .pointer("/exception/description")
            .or_else(|| exc.get("text"))
            .and_then(Value::as_str)
            .unwrap_or("JavaScript evaluation threw an exception");
        return Err(format!("page script error: {text}"));
    }

    Ok(resp
        .pointer("/result/value")
        .cloned()
        .unwrap_or(Value::Null))
}

/// Fast 1-call context read (inspired by Codex `browser_user_get_tab_context`).
/// Fails closed if `expected_url` is provided and no longer matches the live page URL.
pub async fn get_tab_context(
    webview: &Webview<Wry>,
    tab_id: &str,
    expected_url: Option<&str>,
) -> Result<TabContextRead, String> {
    let script = format!(
        r#"(() => {{
  const maxChars = {MAX_TEXT_CONTEXT_CHARS};
  const sel = (window.getSelection && String(window.getSelection())) || '';
  const bodyText = (document.body && document.body.innerText) ? document.body.innerText : '';
  const clean = bodyText.replace(/\r\n/g, '\n').replace(/\n{{3,}}/g, '\n\n').trim();
  const truncated = clean.length > maxChars;
  return {{
    url: String(window.location.href || ''),
    title: String(document.title || ''),
    selection: sel.slice(0, 8000),
    text: truncated ? clean.slice(0, maxChars) : clean,
    truncated
  }};
}})()"#
    );

    let val = eval_cdp_json(webview, &script, false).await?;
    let url = val
        .get("url")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    if let Some(expected) = expected_url {
        let exp = expected.trim();
        if !exp.is_empty() && url != exp {
            return Err(format!(
                "tab_url_mismatch: expected '{exp}' but live tab is at '{url}'"
            ));
        }
    }

    Ok(TabContextRead {
        tab_id: tab_id.to_string(),
        url,
        title: val
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        selection: val
            .get("selection")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        text: val
            .get("text")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        truncated: val
            .get("truncated")
            .and_then(Value::as_bool)
            .unwrap_or(false),
    })
}

/// Capture a compact semantic interactive outline + cached element coordinates + optional PNG screenshot.
pub async fn snapshot_tab(
    webview: &Webview<Wry>,
    cache: &SnapshotCache,
    tab_id: &str,
    mode: &str,
    max_elements: Option<usize>,
) -> Result<TabSnapshot, String> {
    let limit = max_elements
        .unwrap_or(MAX_SNAPSHOT_ELEMENTS)
        .clamp(10, MAX_SNAPSHOT_ELEMENTS);

    let script = format!(
        r#"(() => {{
  const MAX_EL = {limit};
  const vw = window.innerWidth || 0;
  const vh = window.innerHeight || 0;
  const selector = [
    'a[href]',
    'button',
    'input',
    'textarea',
    'select',
    '[role="button"]',
    '[role="link"]',
    '[role="textbox"]',
    '[role="searchbox"]',
    '[role="combobox"]',
    '[role="checkbox"]',
    '[role="radio"]',
    '[role="switch"]',
    '[role="tab"]',
    '[role="menuitem"]',
    '[contenteditable="true"]',
    '[tabindex]:not([tabindex="-1"])'
  ].join(',');

  // Ensure a passive console ring buffer is installed without touching public APIs
  const LOG_SYM = Symbol.for('dcc_mcp_sidebar_console_logs');
  if (!window[LOG_SYM]) {{
    const buf = [];
    window[LOG_SYM] = buf;
    for (const lvl of ['warn', 'error']) {{
      const orig = console[lvl];
      if (typeof orig === 'function') {{
        console[lvl] = function(...args) {{
          try {{
            const msg = args.map((a) => typeof a === 'string' ? a : JSON.stringify(a)).join(' ').slice(0, 512);
            buf.push({{ level: lvl, message: msg, timestamp_ms: Date.now() }});
            if (buf.length > 80) buf.shift();
          }} catch (_) {{}}
          return orig.apply(this, args);
        }};
      }}
    }}
  }}

  const REF_MAP_SYM = Symbol.for('dcc_mcp_sidebar_ref_map');
  const refMap = new Map();
  window[REF_MAP_SYM] = refMap;

  const isVisible = (el) => {{
    const style = window.getComputedStyle(el);
    if (!style || style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    return rect.width >= 2 && rect.height >= 2;
  }};

  const labelFor = (el) => {{
    const aria = el.getAttribute('aria-label');
    if (aria && aria.trim()) return aria.trim();
    const labelledBy = el.getAttribute('aria-labelledby');
    if (labelledBy) {{
      const txt = labelledBy.split(/\s+/).map((id) => document.getElementById(id)?.innerText || '').join(' ').trim();
      if (txt) return txt;
    }}
    if (el.id) {{
      const lbl = document.querySelector(`label[for="${{CSS.escape(el.id)}}"]`);
      if (lbl && lbl.innerText && lbl.innerText.trim()) return lbl.innerText.trim();
    }}
    const closestLabel = el.closest && el.closest('label');
    if (closestLabel && closestLabel.innerText && closestLabel.innerText.trim()) {{
      return closestLabel.innerText.trim();
    }}
    const placeholder = el.getAttribute('placeholder');
    if (placeholder && placeholder.trim()) return placeholder.trim();
    const title = el.getAttribute('title');
    if (title && title.trim()) return title.trim();
    const text = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
    return text.slice(0, 120);
  }};

  const roleFor = (el) => {{
    const explicit = el.getAttribute('role');
    if (explicit) return explicit.toLowerCase();
    const tag = el.tagName.toLowerCase();
    if (tag === 'a') return 'link';
    if (tag === 'button') return 'button';
    if (tag === 'select') return 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'input') {{
      const t = (el.getAttribute('type') || 'text').toLowerCase();
      if (t === 'submit' || t === 'button' || t === 'reset') return 'button';
      if (t === 'checkbox') return 'checkbox';
      if (t === 'radio') return 'radio';
      if (t === 'search') return 'searchbox';
      return 'textbox';
    }}
    if (el.isContentEditable) return 'textbox';
    return tag;
  }};

  const rawNodes = Array.from(document.querySelectorAll(selector));
  const scored = [];
  for (const el of rawNodes) {{
    if (!isVisible(el)) continue;
    const rect = el.getBoundingClientRect();
    const inViewport = rect.bottom >= 0 && rect.top <= vh && rect.right >= 0 && rect.left <= vw;
    scored.push({{ el, rect, inViewport }});
  }}
  // Rank visible viewport controls first, then offscreen controls in reading order
  scored.sort((a, b) => {{
    if (a.inViewport !== b.inViewport) return a.inViewport ? -1 : 1;
    if (Math.abs(a.rect.top - b.rect.top) > 12) return a.rect.top - b.rect.top;
    return a.rect.left - b.rect.left;
  }});

  const truncated = scored.length > MAX_EL;
  const chosen = scored.slice(0, MAX_EL);
  const elements = [];
  const lines = [];
  chosen.forEach((item, idx) => {{
    const refId = `e${{idx + 1}}`;
    const el = item.el;
    refMap.set(refId, el);
    const tag = el.tagName.toLowerCase();
    const inputType = tag === 'input' ? (el.getAttribute('type') || 'text').toLowerCase() : '';
    const isPassword = inputType === 'password' || (el.getAttribute('autocomplete') || '').toLowerCase().includes('password');
    const role = roleFor(el);
    const name = labelFor(el).replace(/\s+/g, ' ').slice(0, 120);
    const disabled = Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true');
    const rawVal = !isPassword && ('value' in el) && typeof el.value === 'string' ? el.value.slice(0, 120) : null;
    const href = tag === 'a' ? (el.getAttribute('href') || '').slice(0, 180) : null;
    const cx = Math.round((item.rect.left + item.rect.width / 2) * 10) / 10;
    const cy = Math.round((item.rect.top + item.rect.height / 2) * 10) / 10;
    elements.push({{
      ref_id: refId,
      role,
      name,
      tag,
      x: cx,
      y: cy,
      width: Math.round(item.rect.width),
      height: Math.round(item.rect.height),
      is_password: isPassword,
      disabled,
      value: rawVal,
      href
    }});
    const attrs = [];
    if (isPassword) attrs.push('password');
    if (disabled) attrs.push('disabled');
    if (rawVal) attrs.push(`value=${{JSON.stringify(rawVal)}}`);
    if (!item.inViewport) attrs.push('offscreen');
    const suffix = attrs.length ? ` (${{attrs.join(', ')}})` : '';
    lines.push(`[${{refId}}] ${{role}} ${{JSON.stringify(name)}}${{suffix}}`);
  }});

  return {{
    url: String(window.location.href || ''),
    title: String(document.title || ''),
    viewport: {{
      width: vw,
      height: vh,
      scroll_x: window.scrollX || 0,
      scroll_y: window.scrollY || 0,
      device_pixel_ratio: window.devicePixelRatio || 1
    }},
    elements,
    outline: lines.join('\n'),
    truncated
  }};
}})()"#
    );

    let val = eval_cdp_json(webview, &script, false).await?;
    let url = val
        .get("url")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let title = val
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let viewport: ViewportMetrics = val
        .get("viewport")
        .cloned()
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();
    let elements: Vec<CachedElement> = val
        .get("elements")
        .cloned()
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();
    let outline_markdown = val
        .get("outline")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let truncated = val
        .get("truncated")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    let snapshot_id = cache.store(tab_id, &url, &elements);

    let screenshot_png_base64 = if matches!(mode, "screenshot" | "both") {
        let shot = call_cdp(
            webview,
            "Page.captureScreenshot",
            json!({ "format": "png", "fromSurface": true }),
            None,
        )
        .await?;
        shot.get("data")
            .and_then(Value::as_str)
            .map(ToString::to_string)
    } else {
        None
    };

    Ok(TabSnapshot {
        snapshot_id,
        tab_id: tab_id.to_string(),
        url,
        title,
        viewport,
        outline_markdown,
        elements,
        screenshot_png_base64,
        truncated,
        created_at_ms: now_ms(),
    })
}

/// Scroll a cached ref into view and fetch its fresh live center coordinates, checking
/// password/disabled safety before returning coordinates.
async fn resolve_live_ref_point(
    webview: &Webview<Wry>,
    cache: &SnapshotCache,
    tab_id: &str,
    ref_id: &str,
    forbid_password: bool,
) -> Result<(f64, f64, bool), String> {
    let (_snap_id, cached) = cache.resolve(tab_id, ref_id).ok_or_else(|| {
        format!(
            "unknown or stale element ref '{ref_id}'; take a fresh sidebar_browser_snapshot first"
        )
    })?;

    if forbid_password && cached.is_password {
        return Err("handoff_required: Refusing to automate password input; call sidebar_browser_request_handoff(reason='authentication') so the user can sign in directly.".to_string());
    }

    let ref_json = serde_json::to_string(ref_id).unwrap_or_else(|_| "\"\"".to_string());
    let script = format!(
        r#"(() => {{
  const map = window[Symbol.for('dcc_mcp_sidebar_ref_map')];
  const el = map ? map.get({ref_json}) : null;
  if (!el || !el.isConnected) return {{ ok: false, reason: 'stale' }};
  const tag = (el.tagName || '').toLowerCase();
  const isPassword = tag === 'input' && ((el.getAttribute('type') || '').toLowerCase() === 'password');
  if (el.scrollIntoView) el.scrollIntoView({{ block: 'center', inline: 'center', behavior: 'instant' }});
  const r = el.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) return {{ ok: false, reason: 'hidden' }};
  return {{
    ok: true,
    x: r.left + r.width / 2,
    y: r.top + r.height / 2,
    is_password: isPassword
  }};
}})()"#
    );

    let live = eval_cdp_json(webview, &script, false).await?;
    if live.get("ok").and_then(Value::as_bool) != Some(true) {
        let reason = live
            .get("reason")
            .and_then(Value::as_str)
            .unwrap_or("unavailable");
        return Err(format!(
            "locator_invalid: element '{ref_id}' is {reason}; take a fresh sidebar_browser_snapshot"
        ));
    }
    let is_password = live
        .get("is_password")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    if forbid_password && is_password {
        return Err("handoff_required: Refusing to automate password input; call sidebar_browser_request_handoff(reason='authentication').".to_string());
    }
    let x = live.get("x").and_then(Value::as_f64).unwrap_or(cached.x);
    let y = live.get("y").and_then(Value::as_f64).unwrap_or(cached.y);
    Ok((x, y, is_password))
}

/// Click a cached element ref or viewport coordinates using trusted CDP `Input.dispatchMouseEvent`.
#[allow(clippy::too_many_arguments)]
pub async fn click_tab(
    webview: &Webview<Wry>,
    cache: &SnapshotCache,
    tab_id: &str,
    ref_id: Option<&str>,
    x: Option<f64>,
    y: Option<f64>,
    button: &str,
    click_count: u32,
) -> Result<Value, String> {
    let (tx, ty) = if let Some(r) = ref_id {
        let (rx, ry, _) = resolve_live_ref_point(webview, cache, tab_id, r, false).await?;
        (rx, ry)
    } else if let (Some(cx), Some(cy)) = (x, y) {
        (cx, cy)
    } else {
        return Err("click requires either ref_id or (x, y) coordinates".to_string());
    };

    let cdp_button = match button {
        "right" => "right",
        "middle" => "middle",
        _ => "left",
    };
    let count = click_count.clamp(1, 3);

    let _ = call_cdp(
        webview,
        "Input.dispatchMouseEvent",
        json!({ "type": "mouseMoved", "x": tx, "y": ty }),
        None,
    )
    .await?;

    for idx in 1..=count {
        let _ = call_cdp(
            webview,
            "Input.dispatchMouseEvent",
            json!({
                "type": "mousePressed",
                "x": tx,
                "y": ty,
                "button": cdp_button,
                "clickCount": idx
            }),
            None,
        )
        .await?;
        let _ = call_cdp(
            webview,
            "Input.dispatchMouseEvent",
            json!({
                "type": "mouseReleased",
                "x": tx,
                "y": ty,
                "button": cdp_button,
                "clickCount": idx
            }),
            None,
        )
        .await?;
    }

    Ok(json!({
        "ok": true,
        "tab_id": tab_id,
        "x": tx,
        "y": ty,
        "button": cdp_button,
        "click_count": count
    }))
}

/// Type text via trusted CDP `Input.insertText` (Unicode/IME-safe), refusing password fields.
pub async fn type_tab(
    webview: &Webview<Wry>,
    cache: &SnapshotCache,
    tab_id: &str,
    ref_id: Option<&str>,
    text: &str,
    replace: bool,
    submit: bool,
) -> Result<Value, String> {
    if let Some(r) = ref_id {
        let (rx, ry, _) = resolve_live_ref_point(webview, cache, tab_id, r, true).await?;
        let _ = click_tab(webview, cache, tab_id, None, Some(rx), Some(ry), "left", 1).await?;
    } else {
        // Check currently focused element is not a password input
        let focused_pw = eval_cdp_json(
            webview,
            "(() => { const a = document.activeElement; return Boolean(a && a.tagName === 'INPUT' && (a.type || '').toLowerCase() === 'password'); })()",
            false,
        )
        .await?;
        if focused_pw.as_bool() == Some(true) {
            return Err("handoff_required: Focused element is a password input; call sidebar_browser_request_handoff(reason='authentication').".to_string());
        }
    }

    if replace {
        // Select all & clear cleanly on the active editable element
        let _ = eval_cdp_json(
            webview,
            r#"(() => {
  const el = document.activeElement;
  if (!el) return false;
  if ('value' in el && typeof el.value === 'string') {
    el.focus();
    if (typeof el.select === 'function') el.select();
    el.value = '';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }
  if (el.isContentEditable) {
    document.execCommand('selectAll', false);
    document.execCommand('delete', false);
    return true;
  }
  return false;
})()"#,
            false,
        )
        .await?;
    }

    if !text.is_empty() {
        let _ = call_cdp(webview, "Input.insertText", json!({ "text": text }), None).await?;
    }

    if submit {
        for ev_type in ["rawKeyDown", "keyUp"] {
            let _ = call_cdp(
                webview,
                "Input.dispatchKeyEvent",
                json!({
                    "type": ev_type,
                    "key": "Enter",
                    "code": "Enter",
                    "windowsVirtualKeyCode": 13,
                    "nativeVirtualKeyCode": 13,
                    "text": if ev_type == "rawKeyDown" { "\r" } else { "" }
                }),
                None,
            )
            .await?;
        }
    }

    Ok(json!({
        "ok": true,
        "tab_id": tab_id,
        "chars_typed": text.chars().count(),
        "replaced": replace,
        "submitted": submit
    }))
}

/// Select an option on a native HTML `<select>` element by value or visible label.
pub async fn select_tab(
    webview: &Webview<Wry>,
    cache: &SnapshotCache,
    tab_id: &str,
    ref_id: &str,
    value: Option<&str>,
    label: Option<&str>,
) -> Result<Value, String> {
    if cache.resolve(tab_id, ref_id).is_none() {
        return Err(format!(
            "unknown or stale element ref '{ref_id}'; take a fresh sidebar_browser_snapshot first"
        ));
    }
    if value.is_none() && label.is_none() {
        return Err("select requires either value or label".to_string());
    }

    let ref_json = serde_json::to_string(ref_id).unwrap_or_else(|_| "\"\"".to_string());
    let val_json = serde_json::to_string(&value).unwrap_or_else(|_| "null".to_string());
    let lbl_json = serde_json::to_string(&label).unwrap_or_else(|_| "null".to_string());

    let script = format!(
        r#"(() => {{
  const map = window[Symbol.for('dcc_mcp_sidebar_ref_map')];
  const el = map ? map.get({ref_json}) : null;
  if (!el || !el.isConnected || el.tagName.toLowerCase() !== 'select') {{
    return {{ ok: false, error: 'Target ref is not a connected native <select>' }};
  }}
  if (el.disabled) return {{ ok: false, error: 'Target <select> is disabled' }};
  const targetValue = {val_json};
  const targetLabel = {lbl_json};
  const matches = Array.from(el.options).filter((opt) => {{
    if (opt.disabled) return false;
    if (targetValue !== null) return opt.value === targetValue;
    return (opt.label || opt.textContent || '').trim() === targetLabel;
  }});
  if (matches.length !== 1) {{
    return {{ ok: false, error: `Expected 1 matching option, found ${{matches.length}}` }};
  }}
  const chosen = matches[0];
  if (el.value !== chosen.value) {{
    el.value = chosen.value;
    el.dispatchEvent(new Event('input', {{ bubbles: true }}));
    el.dispatchEvent(new Event('change', {{ bubbles: true }}));
  }}
  return {{ ok: true, value: chosen.value, label: (chosen.label || chosen.textContent || '').trim() }};
}})()"#
    );

    let res = eval_cdp_json(webview, &script, false).await?;
    if res.get("ok").and_then(Value::as_bool) != Some(true) {
        let err = res
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("select_option failed");
        return Err(err.to_string());
    }
    Ok(res)
}

/// Pointer operations: hover, scroll, double_click, right_click, drag.
#[allow(clippy::too_many_arguments)]
pub async fn pointer_tab(
    webview: &Webview<Wry>,
    cache: &SnapshotCache,
    tab_id: &str,
    action: &str,
    ref_id: Option<&str>,
    x: Option<f64>,
    y: Option<f64>,
    to_x: Option<f64>,
    to_y: Option<f64>,
    delta_x: Option<f64>,
    delta_y: Option<f64>,
) -> Result<Value, String> {
    let (px, py) = if let Some(r) = ref_id {
        let (rx, ry, _) = resolve_live_ref_point(webview, cache, tab_id, r, false).await?;
        (rx, ry)
    } else {
        (x.unwrap_or(400.0), y.unwrap_or(300.0))
    };

    match action {
        "hover" => {
            let _ = call_cdp(
                webview,
                "Input.dispatchMouseEvent",
                json!({ "type": "mouseMoved", "x": px, "y": py }),
                None,
            )
            .await?;
            Ok(json!({ "ok": true, "action": "hover", "x": px, "y": py }))
        }
        "double_click" => click_tab(webview, cache, tab_id, None, Some(px), Some(py), "left", 2).await,
        "right_click" => click_tab(webview, cache, tab_id, None, Some(px), Some(py), "right", 1).await,
        "scroll" => {
            let dx = delta_x.unwrap_or(0.0);
            let dy = delta_y.unwrap_or(480.0);
            let _ = call_cdp(
                webview,
                "Input.dispatchMouseEvent",
                json!({
                    "type": "mouseWheel",
                    "x": px,
                    "y": py,
                    "deltaX": dx,
                    "deltaY": dy
                }),
                None,
            )
            .await?;
            Ok(json!({ "ok": true, "action": "scroll", "x": px, "y": py, "delta_x": dx, "delta_y": dy }))
        }
        "drag" => {
            let ex = to_x.ok_or_else(|| "drag requires to_x".to_string())?;
            let ey = to_y.ok_or_else(|| "drag requires to_y".to_string())?;
            let _ = call_cdp(
                webview,
                "Input.dispatchMouseEvent",
                json!({ "type": "mouseMoved", "x": px, "y": py }),
                None,
            )
            .await?;
            let _ = call_cdp(
                webview,
                "Input.dispatchMouseEvent",
                json!({ "type": "mousePressed", "x": px, "y": py, "button": "left", "clickCount": 1 }),
                None,
            )
            .await?;
            let steps = 8usize;
            for step in 1..=steps {
                let t = step as f64 / steps as f64;
                let ix = px + (ex - px) * t;
                let iy = py + (ey - py) * t;
                let _ = call_cdp(
                    webview,
                    "Input.dispatchMouseEvent",
                    json!({ "type": "mouseMoved", "x": ix, "y": iy, "button": "left", "buttons": 1 }),
                    None,
                )
                .await?;
            }
            let _ = call_cdp(
                webview,
                "Input.dispatchMouseEvent",
                json!({ "type": "mouseReleased", "x": ex, "y": ey, "button": "left", "clickCount": 1 }),
                None,
            )
            .await?;
            Ok(json!({ "ok": true, "action": "drag", "from": [px, py], "to": [ex, ey] }))
        }
        other => Err(format!(
            "unsupported pointer action '{other}'; expected hover|scroll|double_click|right_click|drag"
        )),
    }
}

/// Bounded wait until text appears, CSS selector matches, or URL contains a substring.
pub async fn wait_tab(
    webview: &Webview<Wry>,
    text: Option<&str>,
    selector: Option<&str>,
    url_contains: Option<&str>,
    timeout_ms: Option<u64>,
) -> Result<Value, String> {
    let budget_ms = timeout_ms.unwrap_or(5_000).clamp(100, MAX_WAIT_TIMEOUT_MS);
    if text.is_none() && selector.is_none() && url_contains.is_none() {
        tokio::time::sleep(Duration::from_millis(budget_ms.min(5_000))).await;
        return Ok(json!({ "ok": true, "waited_ms": budget_ms.min(5_000) }));
    }

    let text_json = serde_json::to_string(&text).unwrap_or_else(|_| "null".to_string());
    let sel_json = serde_json::to_string(&selector).unwrap_or_else(|_| "null".to_string());
    let url_json = serde_json::to_string(&url_contains).unwrap_or_else(|_| "null".to_string());
    let deadline = std::time::Instant::now() + Duration::from_millis(budget_ms);

    let probe = format!(
        r#"(() => {{
  const wantText = {text_json};
  const wantSel = {sel_json};
  const wantUrl = {url_json};
  const url = String(window.location.href || '');
  const okUrl = !wantUrl || url.includes(wantUrl);
  const okSel = !wantSel || Boolean(document.querySelector(wantSel));
  const okText = !wantText || ((document.body && document.body.innerText) || '').includes(wantText);
  return {{ matched: okUrl && okSel && okText, url, title: String(document.title || '') }};
}})()"#
    );

    loop {
        let res = eval_cdp_json(webview, &probe, false).await?;
        if res.get("matched").and_then(Value::as_bool) == Some(true) {
            return Ok(json!({
                "ok": true,
                "matched": true,
                "url": res.get("url").and_then(Value::as_str).unwrap_or(""),
                "title": res.get("title").and_then(Value::as_str).unwrap_or("")
            }));
        }
        if std::time::Instant::now() >= deadline {
            return Err(format!("wait condition timed out after {budget_ms}ms"));
        }
        tokio::time::sleep(Duration::from_millis(180)).await;
    }
}

/// Read buffered console warnings/errors captured in the tab.
pub async fn console_logs_tab(webview: &Webview<Wry>) -> Result<Vec<ConsoleLogEntry>, String> {
    let val = eval_cdp_json(
        webview,
        "(() => Array.isArray(window[Symbol.for('dcc_mcp_sidebar_console_logs')]) ? window[Symbol.for('dcc_mcp_sidebar_console_logs')].slice(-80) : [])()",
        false,
    )
    .await?;
    Ok(serde_json::from_value(val).unwrap_or_default())
}

/// Origin-scoped raw CDP passthrough for developer debugging (allowlisted commands only).
pub async fn cdp_raw_tab(
    webview: &Webview<Wry>,
    method: &str,
    params: Value,
) -> Result<Value, String> {
    if !is_allowed_raw_cdp_method(method) {
        return Err(format!(
            "cdp_method_blocked: '{method}' is not permitted on the origin-scoped sidebar browser CDP bridge"
        ));
    }
    call_cdp(webview, method, params, None).await
}

/// Synchronizes the embedded WebView's CSS `prefers-color-scheme` media feature via in-process CDP
/// so websites update live when the desktop client switches between light and dark themes.
pub async fn set_emulated_color_scheme(webview: &Webview<Wry>, is_dark: bool) {
    if !cfg!(windows) {
        return;
    }
    let value = if is_dark { "dark" } else { "light" };
    let _ = call_cdp(
        webview,
        "Emulation.setEmulatedMedia",
        json!({
            "features": [
                {
                    "name": "prefers-color-scheme",
                    "value": value
                }
            ]
        }),
        Some(1_500),
    )
    .await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn raw_cdp_allowlist_blocks_cookie_and_browser_escapes() {
        assert!(!is_allowed_raw_cdp_method("Network.getAllCookies"));
        assert!(!is_allowed_raw_cdp_method("Network.getCookies"));
        assert!(!is_allowed_raw_cdp_method("Storage.getCookies"));
        assert!(!is_allowed_raw_cdp_method("Browser.close"));
        assert!(!is_allowed_raw_cdp_method("Target.createBrowserContext"));
        assert!(!is_allowed_raw_cdp_method(""));
        assert!(!is_allowed_raw_cdp_method("DOM"));
    }

    #[test]
    fn raw_cdp_allowlist_permits_scoped_inspection_commands() {
        assert!(is_allowed_raw_cdp_method("DOM.getDocument"));
        assert!(is_allowed_raw_cdp_method("Accessibility.getFullAXTree"));
        assert!(is_allowed_raw_cdp_method("Page.captureScreenshot"));
        assert!(is_allowed_raw_cdp_method("Page.getLayoutMetrics"));
        assert!(is_allowed_raw_cdp_method("Runtime.evaluate"));
    }

    #[test]
    fn snapshot_cache_stores_resolves_and_invalidates_per_tab() {
        let cache = SnapshotCache::default();
        let snap1 = cache.store(
            "tab-1",
            "https://example.com",
            &[CachedElement {
                ref_id: "e1".into(),
                role: "button".into(),
                name: "Submit".into(),
                tag: "button".into(),
                x: 100.0,
                y: 200.0,
                width: 80.0,
                height: 32.0,
                is_password: false,
                disabled: false,
                value: None,
                href: None,
            }],
        );
        assert!(snap1.starts_with("sb_"));
        let (resolved_snap, el) = cache.resolve("tab-1", "e1").expect("element cached");
        assert_eq!(resolved_snap, snap1);
        assert_eq!(el.name, "Submit");
        cache.invalidate("tab-1");
        assert!(cache.resolve("tab-1", "e1").is_none());
    }
}
