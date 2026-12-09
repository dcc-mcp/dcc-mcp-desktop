//! Native OS Browser Kernel Multi-Tab Pool (`WebView2` on Windows / `WKWebView` on macOS)
//! mounted directly inside the `main` Tauri window over the right pane's bounding box.
//!
//! Features:
//! - Multi-tab child WebView pool keyed by `tab_id` (bounded hidden-tab LRU budget)
//! - Shared persistent login profile (`~/.dcc-buddy/browser-profile`) with zero `X-Frame-Options` limits
//! - Persisted origin authorization policy (`~/.dcc-buddy/sidebar-browser-policy.json`)
//! - Protected IdP/payment surface guard + URL/IMDS validation + ambient URL redaction
//! - Per-tab agent control ownership, human handoff (`authentication` / `captcha` / `payment` / `confirmation`),
//!   one-click user takeover/resume, and turn-end automatic release hooks.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::webview::{Color, WebviewBuilder};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Theme, Url, Webview, WebviewUrl, Wry,
};

use crate::browser_automation::{self, SnapshotCache};

const DEFAULT_TAB_ID: &str = "default";
const EMBEDDED_BROWSER_PREFIX: &str = "embedded_browser_";
pub const SIDEBAR_BROWSER_EVENT_CHANNEL: &str = "sidebar-browser://event";
const MAX_HIDDEN_TABS: usize = 12;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn webview_label_for_tab(tab_id: &str) -> String {
    let clean: String = tab_id
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c.to_ascii_lowercase()
            } else {
                '_'
            }
        })
        .take(48)
        .collect();
    let suffix = if clean.is_empty() {
        DEFAULT_TAB_ID.to_string()
    } else {
        clean
    };
    format!("{EMBEDDED_BROWSER_PREFIX}{suffix}")
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct BrowserHandoffRequest {
    pub reason: String,
    pub message: String,
    pub requested_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct OriginApprovalRequest {
    pub request_id: String,
    pub tab_id: String,
    pub origin: String,
    pub action: String,
    pub requested_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SidebarBrowserTabInfo {
    pub tab_id: String,
    pub webview_label: String,
    pub url: String,
    pub sanitized_url: String,
    pub origin: String,
    pub path: String,
    pub title: String,
    pub visible: bool,
    pub active: bool,
    pub authorized: bool,
    pub protected_surface: bool,
    pub controlled_by: Option<String>,
    pub owned_by: Option<String>,
    pub control_phase: String,
    pub handoff: Option<BrowserHandoffRequest>,
    pub last_active_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SidebarBrowserRuntimeSnapshot {
    pub engine: String,
    pub theme: String,
    pub in_process_cdp_supported: bool,
    pub mcp_online: bool,
    pub mcp_endpoint: Option<String>,
    pub active_tab_id: Option<String>,
    pub tabs: Vec<SidebarBrowserTabInfo>,
    pub authorized_origins: Vec<String>,
    pub pending_approval: Option<OriginApprovalRequest>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SidebarBrowserUiEvent {
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tab_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub origin: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub phase: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub controlled_by: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub handoff: Option<BrowserHandoffRequest>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub approval: Option<OriginApprovalRequest>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub background: Option<bool>,
}

#[derive(Debug, Clone)]
struct TabRecord {
    tab_id: String,
    webview_label: String,
    url: String,
    title: String,
    visible: bool,
    active: bool,
    controlled_by: Option<String>,
    owned_by: Option<String>,
    control_phase: String,
    handoff: Option<BrowserHandoffRequest>,
    last_active_ms: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct PersistedBrowserPolicy {
    #[serde(default)]
    authorized_origins: BTreeSet<String>,
}

#[derive(Default)]
struct BrowserPoolInner {
    tabs: BTreeMap<String, TabRecord>,
    active_tab_id: Option<String>,
    last_bounds: Option<(f64, f64, f64, f64)>,
    authorized_origins: BTreeSet<String>,
    pending_approval: Option<OriginApprovalRequest>,
    mcp_online: bool,
    mcp_endpoint: Option<String>,
    policy_loaded: bool,
    theme: String,
}

pub struct EmbeddedBrowserState {
    sync_gate: tokio::sync::Mutex<()>,
    inner: Mutex<BrowserPoolInner>,
    pub snapshots: Arc<SnapshotCache>,
}

impl Default for EmbeddedBrowserState {
    fn default() -> Self {
        Self {
            sync_gate: tokio::sync::Mutex::new(()),
            inner: Mutex::new(BrowserPoolInner::default()),
            snapshots: Arc::new(SnapshotCache::default()),
        }
    }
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

pub fn persistent_browser_profile_dir() -> PathBuf {
    let dir = home_dcc_buddy_dir().join("browser-profile");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

fn persistent_policy_path() -> PathBuf {
    home_dcc_buddy_dir().join("sidebar-browser-policy.json")
}

fn persistent_cdp_profile_dir(browser_id: &str) -> PathBuf {
    let dir = home_dcc_buddy_dir().join(format!("cdp-{browser_id}-profile"));
    let _ = std::fs::create_dir_all(&dir);
    dir
}

pub fn browser_engine_id() -> &'static str {
    if cfg!(target_os = "windows") {
        "tauri-webview2-inproc-cdp"
    } else if cfg!(target_os = "macos") {
        "tauri-wkwebview-persistent"
    } else {
        "tauri-webkitgtk-persistent"
    }
}

pub fn normalize_browser_theme(raw: &str) -> &'static str {
    if raw.trim().eq_ignore_ascii_case("light") {
        "light"
    } else {
        "dark"
    }
}

/// Returns the native WebView canvas fill color matching `--dcc-canvas` in `src/styles/tokens.css`:
/// - `dark`: `#18181b`
/// - `light`: `#ffffff`
pub fn browser_theme_background_color(theme: &str) -> Color {
    if normalize_browser_theme(theme) == "light" {
        Color(255, 255, 255, 255)
    } else {
        Color(24, 24, 27, 255)
    }
}

const NON_HTML_THEME_INIT_SCRIPT: &str = r#"(() => {
  const apply = (mode) => {
    try {
      const ct = String(document.contentType || '').toLowerCase();
      const isPlain = location.href === 'about:blank' || (ct !== '' && ct !== 'text/html' && ct !== 'application/xhtml+xml');
      if (!isPlain) return;
      const isDark = mode === 'dark';
      const bg = isDark ? '#18181b' : '#ffffff';
      const fg = isDark ? '#f0f0f2' : '#141413';
      if (document.documentElement) {
        document.documentElement.style.colorScheme = isDark ? 'dark' : 'light';
        document.documentElement.style.backgroundColor = bg;
        document.documentElement.style.color = fg;
      }
      if (document.body) {
        document.body.style.backgroundColor = bg;
        document.body.style.color = fg;
      }
    } catch (_) {}
  };
  const mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  const syncFromMedia = () => apply(mq && mq.matches ? 'dark' : 'light');
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', syncFromMedia, { once: true });
  } else {
    syncFromMedia();
  }
  if (mq && typeof mq.addEventListener === 'function') {
    mq.addEventListener('change', (ev) => apply(ev.matches ? 'dark' : 'light'));
  }
})();"#;

fn non_html_theme_eval_script(theme: &str) -> String {
    let mode = normalize_browser_theme(theme);
    format!(
        r#"(() => {{
  try {{
    const ct = String(document.contentType || '').toLowerCase();
    const isPlain = location.href === 'about:blank' || (ct !== '' && ct !== 'text/html' && ct !== 'application/xhtml+xml');
    if (!isPlain) return;
    const isDark = {mode:?} === 'dark';
    const bg = isDark ? '#18181b' : '#ffffff';
    const fg = isDark ? '#f0f0f2' : '#141413';
    if (document.documentElement) {{
      document.documentElement.style.colorScheme = isDark ? 'dark' : 'light';
      document.documentElement.style.backgroundColor = bg;
      document.documentElement.style.color = fg;
    }}
    if (document.body) {{
      document.body.style.backgroundColor = bg;
      document.body.style.color = fg;
    }}
  }} catch (_) {{}}
}})();"#
    )
}

#[cfg(windows)]
fn apply_native_color_scheme(webview: &Webview<Wry>, is_dark: bool) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_13, COREWEBVIEW2_PREFERRED_COLOR_SCHEME_DARK,
        COREWEBVIEW2_PREFERRED_COLOR_SCHEME_LIGHT,
    };
    use windows_core::Interface;

    let scheme = if is_dark {
        COREWEBVIEW2_PREFERRED_COLOR_SCHEME_DARK
    } else {
        COREWEBVIEW2_PREFERRED_COLOR_SCHEME_LIGHT
    };
    let _ = webview.with_webview(move |platform_webview| {
        if let Ok(core) = unsafe { platform_webview.controller().CoreWebView2() } {
            if let Ok(wv13) = core.cast::<ICoreWebView2_13>() {
                if let Ok(profile) = unsafe { wv13.Profile() } {
                    let _ = unsafe { profile.SetPreferredColorScheme(scheme) };
                }
            }
        }
    });
}

#[cfg(not(windows))]
fn apply_native_color_scheme(_webview: &Webview<Wry>, _is_dark: bool) {}

fn apply_theme_to_webview(webview: &Webview<Wry>, theme: &str) {
    let normalized = normalize_browser_theme(theme);
    let is_dark = normalized == "dark";
    let _ = webview.set_background_color(Some(browser_theme_background_color(normalized)));
    apply_native_color_scheme(webview, is_dark);
    let _ = webview.eval(non_html_theme_eval_script(normalized));
    let wv_clone = webview.clone();
    tauri::async_runtime::spawn(async move {
        browser_automation::set_emulated_color_scheme(&wv_clone, is_dark).await;
    });
}

pub fn is_loopback_origin(origin: &str) -> bool {
    let Ok(parsed) = Url::parse(origin) else {
        return false;
    };
    if !matches!(parsed.scheme(), "http" | "https") {
        return false;
    }
    let Some(host) = parsed.host_str() else {
        return false;
    };
    let clean = host.trim_matches(['[', ']']).to_ascii_lowercase();
    clean == "localhost" || clean == "127.0.0.1" || clean == "::1" || clean.ends_with(".localhost")
}

/// Validates navigation URLs for the embedded sidebar browser.
/// Allows only `http://`, `https://`, or `about:blank`; rejects embedded credentials
/// and cloud instance metadata endpoints (aligned with Antigravity `webviewBrowser.js`).
pub fn validate_browser_url(raw: &str) -> Result<Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("about:blank") {
        return Url::parse("about:blank").map_err(|e| format!("invalid url: {e}"));
    }
    let normalized = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else if trimmed.starts_with("localhost")
        || trimmed.starts_with("127.0.0.1")
        || trimmed.starts_with("[::1]")
    {
        format!("http://{trimmed}")
    } else if trimmed.contains("://") {
        return Err(format!(
            "unsupported_protocol: only http://, https://, and about:blank are allowed (got '{trimmed}')"
        ));
    } else {
        format!("https://{trimmed}")
    };

    let parsed = Url::parse(&normalized).map_err(|e| format!("invalid browser URL: {e}"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(format!(
            "unsupported_protocol: only http:// and https:// are allowed (got '{}')",
            parsed.scheme()
        ));
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(
            "credentials_in_url: URLs containing embedded credentials are not allowed".to_string(),
        );
    }
    if let Some(host) = parsed.host_str() {
        let lower = host.trim_matches(['[', ']']).to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "169.254.169.254" | "metadata.google.internal" | "metadata.goog" | "fd00:ec2::254"
        ) {
            return Err(
                "blocked_metadata_host: cloud instance metadata endpoints are blocked".to_string(),
            );
        }
    }
    Ok(parsed)
}

/// Strips query strings and fragments before exposing a URL in passive ambient context.
pub fn sanitize_url_for_ambient(raw: &str) -> (String, String, String) {
    let Ok(mut parsed) = Url::parse(raw.trim()) else {
        return (String::new(), String::new(), String::new());
    };
    if !matches!(parsed.scheme(), "http" | "https") {
        return (parsed.to_string(), String::new(), String::new());
    }
    let _ = parsed.set_username("");
    let _ = parsed.set_password(None);
    parsed.set_query(None);
    parsed.set_fragment(None);
    let origin = parsed.origin().ascii_serialization();
    let path = parsed.path().to_string();
    (parsed.to_string(), origin, path)
}

/// Detects protected payment checkout and identity-provider login surfaces where automated
/// mutations should pause and request explicit human handoff (Antigravity + Codex safety boundary).
pub fn is_protected_auth_or_payment_url(raw: &str) -> bool {
    let Ok(parsed) = Url::parse(raw.trim()) else {
        return false;
    };
    let Some(host) = parsed.host_str() else {
        return false;
    };
    let h = host
        .trim_matches(['[', ']'])
        .trim_end_matches('.')
        .to_ascii_lowercase();
    let bare = h.strip_prefix("www.").unwrap_or(&h);
    let path = parsed.path().to_ascii_lowercase();

    const PROTECTED_PAYMENT_HOSTS: &[&str] = &[
        "stripe.com",
        "m.stripe.network",
        "checkout.stripe.com",
        "paypal.com",
        "adyen.com",
        "braintreegateway.com",
        "checkout.com",
        "squareup.com",
        "klarna.com",
        "affirm.com",
        "pay.google.com",
        "payments.google.com",
        "wallet.google.com",
        "pay.amazon.com",
        "payments.amazon.com",
        "checkout.shopify.com",
        "alipay.com",
        "pay.weixin.qq.com",
    ];
    if PROTECTED_PAYMENT_HOSTS
        .iter()
        .any(|d| bare == *d || bare.ends_with(&format!(".{d}")))
    {
        return true;
    }

    const PROTECTED_IDP_HOSTS: &[&str] = &[
        "accounts.google.com",
        "login.microsoftonline.com",
        "login.live.com",
        "appleid.apple.com",
        "idmsa.apple.com",
        "signin.aws.amazon.com",
    ];
    if PROTECTED_IDP_HOSTS
        .iter()
        .any(|d| bare == *d || bare.ends_with(&format!(".{d}")))
    {
        return true;
    }

    if bare == "github.com"
        && (path.starts_with("/login")
            || path.starts_with("/sessions")
            || path.starts_with("/login/oauth"))
    {
        return true;
    }

    false
}

impl EmbeddedBrowserState {
    fn ensure_policy_loaded(inner: &mut BrowserPoolInner) {
        if inner.policy_loaded {
            return;
        }
        inner.policy_loaded = true;
        let path = persistent_policy_path();
        if let Ok(raw) = std::fs::read_to_string(&path) {
            if let Ok(parsed) = serde_json::from_str::<PersistedBrowserPolicy>(&raw) {
                inner.authorized_origins = parsed.authorized_origins;
            }
        }
    }

    fn persist_policy(origins: &BTreeSet<String>) {
        let policy = PersistedBrowserPolicy {
            authorized_origins: origins.clone(),
        };
        if let Ok(text) = serde_json::to_string_pretty(&policy) {
            let _ = std::fs::write(persistent_policy_path(), text);
        }
    }

    pub fn publish_mcp_runtime(&self, online: bool, endpoint: Option<String>) {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.mcp_online = online;
        guard.mcp_endpoint = endpoint;
    }

    pub fn is_origin_authorized(&self, origin: &str) -> bool {
        if origin.is_empty() {
            return false;
        }
        if is_loopback_origin(origin) {
            return true;
        }
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        Self::ensure_policy_loaded(&mut guard);
        guard.authorized_origins.contains(origin)
    }

    pub fn set_origin_authorized(
        &self,
        origin: &str,
        allowed: bool,
        app: Option<&AppHandle<Wry>>,
    ) -> SidebarBrowserRuntimeSnapshot {
        let canonical = Url::parse(origin.trim())
            .ok()
            .filter(|u| matches!(u.scheme(), "http" | "https"))
            .map(|u| u.origin().ascii_serialization())
            .unwrap_or_else(|| origin.trim().to_string());

        let snapshot = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            Self::ensure_policy_loaded(&mut guard);
            if !canonical.is_empty() {
                if allowed {
                    guard.authorized_origins.insert(canonical.clone());
                } else {
                    guard.authorized_origins.remove(&canonical);
                }
                Self::persist_policy(&guard.authorized_origins);
            }
            if guard
                .pending_approval
                .as_ref()
                .is_some_and(|p| p.origin == canonical)
            {
                guard.pending_approval = None;
            }
            Self::build_snapshot_locked(&guard)
        };

        if let Some(app_handle) = app {
            let _ = app_handle.emit(
                SIDEBAR_BROWSER_EVENT_CHANNEL,
                SidebarBrowserUiEvent {
                    kind: "origin_policy_changed".to_string(),
                    tab_id: None,
                    url: None,
                    title: None,
                    origin: Some(canonical),
                    phase: None,
                    controlled_by: None,
                    handoff: None,
                    approval: None,
                    background: None,
                },
            );
        }

        snapshot
    }

    pub fn request_origin_approval(
        &self,
        tab_id: &str,
        origin: &str,
        action: &str,
        app: &AppHandle<Wry>,
    ) -> OriginApprovalRequest {
        let req = OriginApprovalRequest {
            request_id: uuid::Uuid::new_v4().to_string(),
            tab_id: tab_id.to_string(),
            origin: origin.to_string(),
            action: action.to_string(),
            requested_at_ms: now_ms(),
        };
        {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            Self::ensure_policy_loaded(&mut guard);
            guard.pending_approval = Some(req.clone());
        }
        let _ = app.emit(
            SIDEBAR_BROWSER_EVENT_CHANNEL,
            SidebarBrowserUiEvent {
                kind: "approval_requested".to_string(),
                tab_id: Some(tab_id.to_string()),
                url: None,
                title: None,
                origin: Some(origin.to_string()),
                phase: None,
                controlled_by: None,
                handoff: None,
                approval: Some(req.clone()),
                background: None,
            },
        );
        req
    }

    pub fn snapshot(&self) -> SidebarBrowserRuntimeSnapshot {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        Self::ensure_policy_loaded(&mut guard);
        Self::build_snapshot_locked(&guard)
    }

    fn build_snapshot_locked(guard: &BrowserPoolInner) -> SidebarBrowserRuntimeSnapshot {
        let mut tabs: Vec<SidebarBrowserTabInfo> = guard
            .tabs
            .values()
            .map(|rec| {
                let (sanitized_url, origin, path) = sanitize_url_for_ambient(&rec.url);
                let authorized = !origin.is_empty()
                    && (is_loopback_origin(&origin) || guard.authorized_origins.contains(&origin));
                SidebarBrowserTabInfo {
                    tab_id: rec.tab_id.clone(),
                    webview_label: rec.webview_label.clone(),
                    url: rec.url.clone(),
                    sanitized_url,
                    origin,
                    path,
                    title: rec.title.clone(),
                    visible: rec.visible,
                    active: rec.active,
                    authorized,
                    protected_surface: is_protected_auth_or_payment_url(&rec.url),
                    controlled_by: rec.controlled_by.clone(),
                    owned_by: rec.owned_by.clone(),
                    control_phase: rec.control_phase.clone(),
                    handoff: rec.handoff.clone(),
                    last_active_ms: rec.last_active_ms,
                }
            })
            .collect();
        tabs.sort_by_key(|t| std::cmp::Reverse(t.last_active_ms));
        SidebarBrowserRuntimeSnapshot {
            engine: browser_engine_id().to_string(),
            theme: normalize_browser_theme(&guard.theme).to_string(),
            in_process_cdp_supported: cfg!(windows),
            mcp_online: guard.mcp_online,
            mcp_endpoint: guard.mcp_endpoint.clone(),
            active_tab_id: guard.active_tab_id.clone(),
            tabs,
            authorized_origins: guard.authorized_origins.iter().cloned().collect(),
            pending_approval: guard.pending_approval.clone(),
        }
    }

    pub fn current_theme(&self) -> &'static str {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        normalize_browser_theme(&guard.theme)
    }

    /// Synchronizes the host window and all mounted embedded browser child WebViews with the
    /// desktop client's active theme (`dark` or `light`).
    pub fn set_theme(&self, app: &AppHandle<Wry>, raw_theme: &str) -> String {
        let normalized = normalize_browser_theme(raw_theme);
        let is_dark = normalized == "dark";
        let labels: Vec<String> = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard.theme = normalized.to_string();
            guard
                .tabs
                .values()
                .map(|rec| rec.webview_label.clone())
                .collect()
        };

        let bg = browser_theme_background_color(normalized);
        let tauri_theme = if is_dark { Theme::Dark } else { Theme::Light };
        if let Some(main_win) = app.get_window("main").or_else(|| {
            app.get_webview_window("main")
                .map(|ww| ww.as_ref().window().clone())
        }) {
            let _ = main_win.set_theme(Some(tauri_theme));
            let _ = main_win.set_background_color(Some(bg));
        }

        for label in labels {
            if let Some(wv) = app.get_webview(&label) {
                apply_theme_to_webview(&wv, normalized);
            }
        }
        normalized.to_string()
    }

    pub fn resolve_tab_id(&self, requested: Option<&str>) -> Option<String> {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(id) = requested.map(str::trim).filter(|s| !s.is_empty()) {
            if guard.tabs.contains_key(id) {
                return Some(id.to_string());
            }
            return None;
        }
        guard
            .active_tab_id
            .clone()
            .filter(|id| guard.tabs.contains_key(id))
            .or_else(|| guard.tabs.keys().next().cloned())
    }

    pub fn tab_info(&self, tab_id: &str) -> Option<SidebarBrowserTabInfo> {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        Self::ensure_policy_loaded(&mut guard);
        let snap = Self::build_snapshot_locked(&guard);
        snap.tabs.into_iter().find(|t| t.tab_id == tab_id)
    }

    pub fn update_tab_live_metadata(&self, tab_id: &str, url: Option<&str>, title: Option<&str>) {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(rec) = guard.tabs.get_mut(tab_id) {
            if let Some(u) = url.map(str::trim).filter(|s| !s.is_empty()) {
                rec.url = u.to_string();
            }
            if let Some(t) = title.map(str::trim).filter(|s| !s.is_empty()) {
                rec.title = t.to_string();
            }
        }
    }

    pub fn set_control_phase(
        &self,
        tab_id: &str,
        owner: Option<&str>,
        phase: &str,
        app: &AppHandle<Wry>,
    ) {
        let (controlled_by, url) = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let Some(rec) = guard.tabs.get_mut(tab_id) else {
                return;
            };
            if let Some(o) = owner {
                rec.controlled_by = Some(o.to_string());
                rec.owned_by = Some(o.to_string());
            } else if phase == "idle" {
                rec.controlled_by = None;
            }
            rec.control_phase = phase.to_string();
            if phase != "handoff" {
                rec.handoff = None;
            }
            (rec.controlled_by.clone(), rec.url.clone())
        };
        let _ = app.emit(
            SIDEBAR_BROWSER_EVENT_CHANNEL,
            SidebarBrowserUiEvent {
                kind: "control_changed".to_string(),
                tab_id: Some(tab_id.to_string()),
                url: Some(url),
                title: None,
                origin: None,
                phase: Some(phase.to_string()),
                controlled_by,
                handoff: None,
                approval: None,
                background: None,
            },
        );
    }

    pub fn request_handoff(
        &self,
        tab_id: &str,
        reason: &str,
        message: &str,
        app: &AppHandle<Wry>,
    ) -> BrowserHandoffRequest {
        let req = BrowserHandoffRequest {
            reason: reason.to_string(),
            message: message.to_string(),
            requested_at_ms: now_ms(),
        };
        let url = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(rec) = guard.tabs.get_mut(tab_id) {
                rec.controlled_by = None;
                rec.control_phase = "handoff".to_string();
                rec.handoff = Some(req.clone());
                rec.url.clone()
            } else {
                String::new()
            }
        };
        let _ = app.emit(
            SIDEBAR_BROWSER_EVENT_CHANNEL,
            SidebarBrowserUiEvent {
                kind: "handoff_requested".to_string(),
                tab_id: Some(tab_id.to_string()),
                url: if url.is_empty() { None } else { Some(url) },
                title: None,
                origin: None,
                phase: Some("handoff".to_string()),
                controlled_by: None,
                handoff: Some(req.clone()),
                approval: None,
                background: None,
            },
        );
        req
    }

    pub fn user_takeover_or_resume(
        &self,
        tab_id: Option<&str>,
        action: &str,
        app: &AppHandle<Wry>,
    ) -> SidebarBrowserRuntimeSnapshot {
        let target_ids: Vec<String> = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            Self::ensure_policy_loaded(&mut guard);
            let ids: Vec<String> = if let Some(id) = tab_id.map(str::trim).filter(|s| !s.is_empty())
            {
                vec![id.to_string()]
            } else {
                guard.tabs.keys().cloned().collect()
            };
            for id in &ids {
                if let Some(rec) = guard.tabs.get_mut(id) {
                    if action == "resume" {
                        rec.handoff = None;
                        rec.control_phase = "idle".to_string();
                    } else {
                        rec.controlled_by = None;
                        rec.owned_by = None;
                        rec.handoff = None;
                        rec.control_phase = "idle".to_string();
                    }
                }
            }
            ids
        };

        for id in target_ids {
            let _ = app.emit(
                SIDEBAR_BROWSER_EVENT_CHANNEL,
                SidebarBrowserUiEvent {
                    kind: if action == "resume" {
                        "handoff_resumed".to_string()
                    } else {
                        "user_takeover".to_string()
                    },
                    tab_id: Some(id),
                    url: None,
                    title: None,
                    origin: None,
                    phase: Some("idle".to_string()),
                    controlled_by: None,
                    handoff: None,
                    approval: None,
                    background: None,
                },
            );
        }
        self.snapshot()
    }

    pub fn release_turn(&self, owner_id: Option<&str>, app: &AppHandle<Wry>) {
        let released_tabs: Vec<String> = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let mut released = Vec::new();
            for rec in guard.tabs.values_mut() {
                let matches_owner = match owner_id {
                    Some(o) if !o.trim().is_empty() => {
                        rec.controlled_by.as_deref() == Some(o)
                            || rec.owned_by.as_deref() == Some(o)
                    }
                    _ => rec.controlled_by.is_some() || rec.control_phase != "idle",
                };
                if matches_owner && rec.control_phase != "handoff" {
                    rec.controlled_by = None;
                    rec.control_phase = "idle".to_string();
                    released.push(rec.tab_id.clone());
                }
            }
            released
        };

        for id in released_tabs {
            let _ = app.emit(
                SIDEBAR_BROWSER_EVENT_CHANNEL,
                SidebarBrowserUiEvent {
                    kind: "control_changed".to_string(),
                    tab_id: Some(id),
                    url: None,
                    title: None,
                    origin: None,
                    phase: Some("idle".to_string()),
                    controlled_by: None,
                    handoff: None,
                    approval: None,
                    background: None,
                },
            );
        }
    }

    /// Ensures a live child WebView exists for `tab_id` (mounting it off-screen if `background`
    /// or over the last known pane bounds if visible) and returns its `Webview<Wry>`.
    #[allow(clippy::too_many_arguments)]
    pub async fn ensure_tab_webview(
        &self,
        app: &AppHandle<Wry>,
        tab_id: &str,
        url: &str,
        title: Option<&str>,
        bounds: Option<(f64, f64, f64, f64)>,
        visible: bool,
        emit_open_event: bool,
    ) -> Result<Webview<Wry>, String> {
        let _serial = self.sync_gate.lock().await;
        let parsed_url = validate_browser_url(url)?;
        let normalized = parsed_url.to_string();
        let label = webview_label_for_tab(tab_id);

        let effective_bounds = bounds.or_else(|| {
            self.inner
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .last_bounds
        });

        let (x, y, w, h) = if visible {
            effective_bounds.unwrap_or((640.0, 96.0, 640.0, 720.0))
        } else {
            (-10_000.0, -10_000.0, 1280.0, 800.0)
        };

        // Hide other tabs when showing this tab in the foreground pane
        if visible {
            let others: Vec<String> = {
                let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                guard.last_bounds = Some((x, y, w, h));
                guard.active_tab_id = Some(tab_id.to_string());
                let mut out = Vec::new();
                for rec in guard.tabs.values_mut() {
                    if rec.tab_id != tab_id {
                        rec.visible = false;
                        rec.active = false;
                        out.push(rec.webview_label.clone());
                    }
                }
                out
            };
            for other_label in others {
                if let Some(other_wv) = app.get_webview(&other_label) {
                    let _ = other_wv.hide();
                    let _ = other_wv.set_position(LogicalPosition::new(-10_000.0, -10_000.0));
                }
            }
        }

        if let Some(existing) = app.get_webview(&label) {
            if visible && w >= 20.0 && h >= 20.0 {
                let _ = existing.set_position(LogicalPosition::new(x, y));
                let _ = existing.set_size(LogicalSize::new(w, h));
                let _ = existing.show();
            } else if !visible {
                let _ = existing.hide();
                let _ = existing.set_position(LogicalPosition::new(-10_000.0, -10_000.0));
            }

            let should_navigate = {
                let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                let rec = guard
                    .tabs
                    .entry(tab_id.to_string())
                    .or_insert_with(|| TabRecord {
                        tab_id: tab_id.to_string(),
                        webview_label: label.clone(),
                        url: normalized.clone(),
                        title: title.unwrap_or("").to_string(),
                        visible,
                        active: visible,
                        controlled_by: None,
                        owned_by: None,
                        control_phase: "idle".to_string(),
                        handoff: None,
                        last_active_ms: now_ms(),
                    });
                rec.visible = visible;
                if visible {
                    rec.active = true;
                }
                rec.last_active_ms = now_ms();
                if let Some(t) = title.filter(|s| !s.trim().is_empty()) {
                    rec.title = t.to_string();
                }
                if rec.url != normalized {
                    rec.url = normalized.clone();
                    true
                } else {
                    false
                }
            };
            if should_navigate {
                self.snapshots.invalidate(tab_id);
                let _ = existing.navigate(parsed_url);
            }
            return Ok(existing);
        }

        // Enforce hidden-tab LRU eviction budget before adding a fresh child WebView
        self.evict_excess_hidden_tabs(app);

        let Some(main_win) = app.get_window("main").or_else(|| {
            app.get_webview_window("main")
                .map(|ww| ww.as_ref().window().clone())
        }) else {
            return Err(
                "main desktop window is not available to host embedded browser".to_string(),
            );
        };

        // CRITICAL (Windows WebView2 / wry#583):
        // `Window::add_child` dispatches `run_on_main_thread` and pumps COM callbacks for
        // `CreateCoreWebView2EnvironmentWithOptions`. Running it inside `spawn_blocking`
        // ensures Tauri IPC callbacks return cleanly first and never deadlock.
        let profile_dir = persistent_browser_profile_dir();
        let label_for_create = label.clone();
        let active_theme = self.current_theme();
        let initial_bg = browser_theme_background_color(active_theme);
        let child = tauri::async_runtime::spawn_blocking(move || {
            let builder = WebviewBuilder::new(label_for_create, WebviewUrl::External(parsed_url))
                .data_directory(profile_dir)
                .background_color(initial_bg)
                .initialization_script(NON_HTML_THEME_INIT_SCRIPT);
            main_win.add_child(
                builder,
                LogicalPosition::new(x, y),
                LogicalSize::new(w.max(320.0), h.max(240.0)),
            )
        })
        .await
        .map_err(|error| format!("embedded browser task failed to join: {error}"))?
        .map_err(|error| format!("failed to mount standard native browser webview: {error}"))?;

        apply_theme_to_webview(&child, active_theme);

        if visible && w >= 20.0 && h >= 20.0 {
            let _ = child.show();
        } else {
            let _ = child.hide();
        }

        let resolved_title = title
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| {
                Url::parse(&normalized)
                    .ok()
                    .and_then(|u| u.host_str().map(ToString::to_string))
                    .unwrap_or_else(|| "Browser".to_string())
            });

        {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            if visible || guard.active_tab_id.is_none() {
                guard.active_tab_id = Some(tab_id.to_string());
            }
            guard.tabs.insert(
                tab_id.to_string(),
                TabRecord {
                    tab_id: tab_id.to_string(),
                    webview_label: label,
                    url: normalized.clone(),
                    title: resolved_title.clone(),
                    visible,
                    active: visible,
                    controlled_by: None,
                    owned_by: None,
                    control_phase: "idle".to_string(),
                    handoff: None,
                    last_active_ms: now_ms(),
                },
            );
        }

        if emit_open_event {
            let _ = app.emit(
                SIDEBAR_BROWSER_EVENT_CHANNEL,
                SidebarBrowserUiEvent {
                    kind: "tab_opened".to_string(),
                    tab_id: Some(tab_id.to_string()),
                    url: Some(normalized),
                    title: Some(resolved_title),
                    origin: None,
                    phase: Some("idle".to_string()),
                    controlled_by: None,
                    handoff: None,
                    approval: None,
                    background: Some(!visible),
                },
            );
        }

        Ok(child)
    }

    pub async fn navigate_tab(
        &self,
        app: &AppHandle<Wry>,
        tab_id: &str,
        url: &str,
    ) -> Result<SidebarBrowserTabInfo, String> {
        let parsed = validate_browser_url(url)?;
        let normalized = parsed.to_string();
        let label = webview_label_for_tab(tab_id);
        let Some(webview) = app.get_webview(&label) else {
            let _ = self
                .ensure_tab_webview(app, tab_id, &normalized, None, None, true, true)
                .await?;
            return self
                .tab_info(tab_id)
                .ok_or_else(|| format!("tab '{tab_id}' disappeared after open"));
        };
        self.snapshots.invalidate(tab_id);
        webview
            .navigate(parsed)
            .map_err(|err| format!("failed to navigate tab '{tab_id}': {err}"))?;
        let new_title = Url::parse(&normalized)
            .ok()
            .and_then(|u| u.host_str().map(ToString::to_string));
        self.update_tab_live_metadata(tab_id, Some(&normalized), new_title.as_deref());
        let _ = app.emit(
            SIDEBAR_BROWSER_EVENT_CHANNEL,
            SidebarBrowserUiEvent {
                kind: "tab_navigated".to_string(),
                tab_id: Some(tab_id.to_string()),
                url: Some(normalized),
                title: new_title,
                origin: None,
                phase: None,
                controlled_by: None,
                handoff: None,
                approval: None,
                background: None,
            },
        );
        self.tab_info(tab_id)
            .ok_or_else(|| format!("tab '{tab_id}' not found"))
    }

    pub fn close_tab(&self, app: &AppHandle<Wry>, tab_id: &str) -> bool {
        let removed = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let rec = guard.tabs.remove(tab_id);
            if guard.active_tab_id.as_deref() == Some(tab_id) {
                guard.active_tab_id = guard.tabs.keys().next().cloned();
            }
            rec
        };
        self.snapshots.invalidate(tab_id);
        if let Some(rec) = removed {
            if let Some(wv) = app.get_webview(&rec.webview_label) {
                let _ = wv.hide();
                let _ = wv.close();
            }
            let _ = app.emit(
                SIDEBAR_BROWSER_EVENT_CHANNEL,
                SidebarBrowserUiEvent {
                    kind: "tab_closed".to_string(),
                    tab_id: Some(tab_id.to_string()),
                    url: None,
                    title: None,
                    origin: None,
                    phase: None,
                    controlled_by: None,
                    handoff: None,
                    approval: None,
                    background: None,
                },
            );
            return true;
        }
        false
    }

    pub fn get_webview_for_tab(&self, app: &AppHandle<Wry>, tab_id: &str) -> Option<Webview<Wry>> {
        let label = {
            let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            guard
                .tabs
                .get(tab_id)
                .map(|r| r.webview_label.clone())
                .unwrap_or_else(|| webview_label_for_tab(tab_id))
        };
        app.get_webview(&label)
    }

    fn evict_excess_hidden_tabs(&self, app: &AppHandle<Wry>) {
        let victims: Vec<(String, String)> = {
            let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            let mut hidden: Vec<(String, String, u64)> = guard
                .tabs
                .values()
                .filter(|r| {
                    !r.visible && !r.active && r.controlled_by.is_none() && r.handoff.is_none()
                })
                .map(|r| (r.tab_id.clone(), r.webview_label.clone(), r.last_active_ms))
                .collect();
            if hidden.len() <= MAX_HIDDEN_TABS {
                return;
            }
            hidden.sort_by_key(|(_, _, ts)| *ts);
            let remove_count = hidden.len() - MAX_HIDDEN_TABS;
            let mut out = Vec::with_capacity(remove_count);
            for (tid, lbl, _) in hidden.into_iter().take(remove_count) {
                guard.tabs.remove(&tid);
                out.push((tid, lbl));
            }
            out
        };

        for (tid, lbl) in victims {
            self.snapshots.invalidate(&tid);
            if let Some(wv) = app.get_webview(&lbl) {
                let _ = wv.hide();
                let _ = wv.close();
            }
        }
    }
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

    BrowserAuthStatus {
        engine: browser_engine_id().to_string(),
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
    tab_id: Option<String>,
    title: Option<String>,
    theme: Option<String>,
) -> Result<(), String> {
    let state = app.state::<Arc<EmbeddedBrowserState>>();
    if let Some(ref raw_theme) = theme {
        let normalized = normalize_browser_theme(raw_theme);
        if state.current_theme() != normalized {
            let _ = state.set_theme(&app, normalized);
        }
    }
    let resolved_tab_id = tab_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_TAB_ID);

    let trimmed = url.trim();
    let is_builtin = trimmed.is_empty() || trimmed.starts_with("aurora://");

    if !visible || is_builtin || width < 20.0 || height < 20.0 {
        let label = webview_label_for_tab(resolved_tab_id);
        if let Some(existing) = app.get_webview(&label) {
            let _ = existing.hide();
            let _ = existing.set_position(LogicalPosition::new(-10_000.0, -10_000.0));
        }
        let mut guard = state.inner.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(rec) = guard.tabs.get_mut(resolved_tab_id) {
            rec.visible = false;
        }
        return Ok(());
    }

    let _ = state
        .ensure_tab_webview(
            &app,
            resolved_tab_id,
            trimmed,
            title.as_deref(),
            Some((x, y, width, height)),
            true,
            false,
        )
        .await?;
    Ok(())
}

#[tauri::command]
pub async fn embedded_browser_action(
    app: AppHandle<Wry>,
    action: String,
    tab_id: Option<String>,
) -> Result<(), String> {
    let state = app.state::<Arc<EmbeddedBrowserState>>();
    let target_tab_id = state
        .resolve_tab_id(tab_id.as_deref())
        .unwrap_or_else(|| DEFAULT_TAB_ID.to_string());
    let Some(webview) = state.get_webview_for_tab(&app, &target_tab_id) else {
        return Ok(());
    };
    if action == "hide" {
        let _ = webview.hide();
        let _ = webview.set_position(LogicalPosition::new(-10_000.0, -10_000.0));
        return Ok(());
    }
    let script = match action.as_str() {
        "back" => "window.history.back();",
        "forward" => "window.history.forward();",
        "reload" => "window.location.reload();",
        _ => return Ok(()),
    };
    state.snapshots.invalidate(&target_tab_id);
    webview
        .eval(script)
        .map_err(|error| format!("browser action '{action}' failed: {error}"))
}

#[tauri::command]
pub fn close_embedded_browser_tab(app: AppHandle<Wry>, tab_id: String) -> bool {
    let state = app.state::<Arc<EmbeddedBrowserState>>();
    state.close_tab(&app, tab_id.trim())
}

#[tauri::command]
pub fn get_sidebar_browser_state(app: AppHandle<Wry>) -> SidebarBrowserRuntimeSnapshot {
    let state = app.state::<Arc<EmbeddedBrowserState>>();
    state.snapshot()
}

#[tauri::command]
pub fn authorize_sidebar_browser_origin(
    app: AppHandle<Wry>,
    origin: String,
    allowed: bool,
) -> SidebarBrowserRuntimeSnapshot {
    let state = app.state::<Arc<EmbeddedBrowserState>>();
    state.set_origin_authorized(&origin, allowed, Some(&app))
}

#[tauri::command]
pub fn sidebar_browser_takeover(
    app: AppHandle<Wry>,
    tab_id: Option<String>,
    action: String,
) -> SidebarBrowserRuntimeSnapshot {
    let state = app.state::<Arc<EmbeddedBrowserState>>();
    state.user_takeover_or_resume(tab_id.as_deref(), action.trim(), &app)
}

#[tauri::command]
pub fn set_embedded_browser_theme(app: AppHandle<Wry>, theme: String) -> String {
    let state = app.state::<Arc<EmbeddedBrowserState>>();
    state.set_theme(&app, &theme)
}

#[tauri::command]
pub fn release_sidebar_browser_turn(app: AppHandle<Wry>, owner_id: Option<String>) {
    let state = app.state::<Arc<EmbeddedBrowserState>>();
    state.release_turn(owner_id.as_deref(), &app);
}

/// Tear down all embedded child WebView2 / WKWebView instances cleanly before application exit
/// so sub-processes release `~/.dcc-buddy/browser-profile` locks cleanly.
pub fn destroy_embedded_browser<R: tauri::Runtime>(app: &AppHandle<R>) {
    let mut labels = Vec::new();
    if let Some(state) = app.try_state::<Arc<EmbeddedBrowserState>>() {
        if let Ok(mut guard) = state.inner.lock() {
            for rec in guard.tabs.values() {
                labels.push(rec.webview_label.clone());
            }
            guard.tabs.clear();
            guard.active_tab_id = None;
        }
    }
    labels.push("embedded_standard_browser".to_string());
    for label in labels {
        if let Some(webview) = app.get_webview(&label) {
            let _ = webview.hide();
            let _ = webview.close();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_browser_url_rejects_credentials_metadata_and_bad_schemes() {
        assert!(validate_browser_url("https://example.com/app").is_ok());
        assert!(validate_browser_url("http://127.0.0.1:5173/preview").is_ok());
        assert!(validate_browser_url("localhost:3000").is_ok());
        assert!(validate_browser_url("about:blank").is_ok());

        assert!(validate_browser_url("https://user:secret@example.com/private").is_err());
        assert!(validate_browser_url("javascript:alert(1)").is_err());
        assert!(validate_browser_url("file:///etc/passwd").is_err());
        assert!(validate_browser_url("http://169.254.169.254/latest/meta-data").is_err());
        assert!(validate_browser_url("http://metadata.google.internal/computeMetadata").is_err());
    }

    #[test]
    fn sanitize_url_strips_query_and_fragment_preserving_origin_and_path() {
        let (clean, origin, path) = sanitize_url_for_ambient(
            "https://studio.example.com/projects/42?access_token=topsecret#section-1",
        );
        assert_eq!(clean, "https://studio.example.com/projects/42");
        assert_eq!(origin, "https://studio.example.com");
        assert_eq!(path, "/projects/42");
        assert!(!clean.contains("topsecret"));
    }

    #[test]
    fn protected_auth_and_payment_surfaces_are_detected() {
        assert!(is_protected_auth_or_payment_url(
            "https://checkout.stripe.com/c/pay/cs_123"
        ));
        assert!(is_protected_auth_or_payment_url(
            "https://accounts.google.com/o/oauth2/v2/auth"
        ));
        assert!(is_protected_auth_or_payment_url(
            "https://github.com/login/oauth/authorize"
        ));
        assert!(!is_protected_auth_or_payment_url(
            "https://github.com/dcc-mcp/dcc-mcp-desktop"
        ));
        assert!(!is_protected_auth_or_payment_url("http://127.0.0.1:5173/"));
    }

    #[test]
    fn webview_label_sanitizes_tab_ids_deterministically() {
        assert_eq!(
            webview_label_for_tab("tab-browser-1"),
            "embedded_browser_tab-browser-1"
        );
        assert_eq!(
            webview_label_for_tab("Tab With Spaces/!"),
            "embedded_browser_tab_with_spaces__"
        );
        assert_eq!(webview_label_for_tab(""), "embedded_browser_default");
    }

    #[test]
    fn browser_theme_normalization_and_background_colors_match_client_tokens() {
        assert_eq!(normalize_browser_theme("light"), "light");
        assert_eq!(normalize_browser_theme(" LIGHT "), "light");
        assert_eq!(normalize_browser_theme("dark"), "dark");
        assert_eq!(normalize_browser_theme(""), "dark");

        assert_eq!(
            browser_theme_background_color("dark"),
            Color(24, 24, 27, 255)
        );
        assert_eq!(
            browser_theme_background_color("light"),
            Color(255, 255, 255, 255)
        );
    }
}
