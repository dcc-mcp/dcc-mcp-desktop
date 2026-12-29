//! Computer Control: detects desktop apps, tracks the user's always-allowed list,
//! and registers the browser-extension native messaging host through the bundled
//! `dcc-cua` sidecar.
//!
//! Privacy defaults: every capability is OFF until the user turns it on.

use std::fs;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager, Runtime, Wry};
use tauri_plugin_shell::ShellExt;

/// Published Chrome Web Store id of "DCC-CUA Browser Provider".
/// Edge installs the same listing from the Chrome Web Store, so the id is shared.
pub const PUBLISHED_EXTENSION_ID: &str = "nnldjiodjadodfjfeheoiojhpfmhgnbi";

const SETTINGS_FILE: &str = "computer_control.json";
const DCC_CUA_SIDECAR: &str = "dcc-cua";

fn dcc_cua_needs_overlay_gate(args: &[String]) -> bool {
    matches!(
        args.first().map(String::as_str),
        Some(
            "snapshot"
                | "act"
                | "verify"
                | "restore-activate"
                | "set-window-frame"
                | "invoke-menu"
                | "clipboard-write"
                | "file-dialog"
                | "desktop-act"
        )
    )
}

struct CuaWindowGate<R: Runtime> {
    main: Option<tauri::WebviewWindow<R>>,
    pet: Option<tauri::WebviewWindow<R>>,
}

impl<R: Runtime> CuaWindowGate<R> {
    fn begin(app: &AppHandle<R>, args: &[String]) -> Self {
        if !dcc_cua_needs_overlay_gate(args) {
            return Self {
                main: None,
                pet: None,
            };
        }
        let mut main = None;
        if let Some(window) = app.get_webview_window("main") {
            if window.is_visible().unwrap_or(false) {
                let _ = window.hide();
                main = Some(window);
            }
        }
        let mut pet = None;
        if let Some(window) = app.get_webview_window("pet") {
            if window.is_visible().unwrap_or(false) {
                let _ = window.hide();
                pet = Some(window);
            }
        }
        Self { main, pet }
    }
}

impl<R: Runtime> Drop for CuaWindowGate<R> {
    fn drop(&mut self) {
        if let Some(window) = &self.main {
            let _ = window.show();
        }
        if let Some(window) = &self.pet {
            let _ = window.show();
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Browser {
    Chrome,
    Edge,
}

impl Browser {
    pub fn parse(value: &str) -> Result<Self, String> {
        match value.trim().to_ascii_lowercase().as_str() {
            "chrome" => Ok(Self::Chrome),
            "edge" => Ok(Self::Edge),
            other => Err(format!("unsupported browser: {other}")),
        }
    }

    fn cli_name(self) -> &'static str {
        match self {
            Self::Chrome => "chrome",
            Self::Edge => "edge",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AllowedApp {
    /// Stable key: lower-cased executable path, falling back to the app name.
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct BrowserControl {
    #[serde(default)]
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct ComputerControlSettings {
    /// Master switch for general computer use. Default: off.
    #[serde(default)]
    pub general_enabled: bool,
    #[serde(default)]
    pub chrome: BrowserControl,
    #[serde(default)]
    pub edge: BrowserControl,
    #[serde(default)]
    pub allowed_apps: Vec<AllowedApp>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct DetectedApp {
    pub id: String,
    pub name: String,
    pub path: Option<String>,
    pub pid: Option<u32>,
    pub running: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct BrowserExtensionStatus {
    pub browser: String,
    pub extension_id: String,
    pub native_host_registered: bool,
    pub manifest_path: Option<String>,
}

pub fn app_key(name: &str, path: Option<&str>) -> String {
    match path.map(str::trim).filter(|value| !value.is_empty()) {
        Some(path) => path.to_ascii_lowercase(),
        None => name.trim().to_ascii_lowercase(),
    }
}

/// Parses `dcc-cua apps` output. Nameless entries and helper processes without a
/// launch path or window are dropped so the list stays human-sized.
pub fn parse_apps(raw: &str) -> Vec<DetectedApp> {
    let Some(value) = last_json_value(raw) else {
        return Vec::new();
    };
    let mut seen = std::collections::BTreeSet::new();
    let mut apps = Vec::new();
    for item in value
        .get("apps")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let name = item
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if name.is_empty() {
            continue;
        }
        let path = item
            .get("launch_path")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned);
        let has_windows = item
            .get("windows")
            .and_then(Value::as_array)
            .is_some_and(|windows| !windows.is_empty());
        if path.is_none() && !has_windows {
            continue;
        }
        let id = app_key(&name, path.as_deref());
        if !seen.insert(id.clone()) {
            continue;
        }
        apps.push(DetectedApp {
            id,
            name,
            path,
            pid: item
                .get("pid")
                .and_then(Value::as_u64)
                .and_then(|pid| u32::try_from(pid).ok()),
            running: item
                .get("running")
                .and_then(Value::as_bool)
                .unwrap_or(false),
        });
    }
    apps.sort_by(|a, b| {
        b.running
            .cmp(&a.running)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    apps
}

pub fn parse_extension_status(browser: Browser, raw: &str) -> BrowserExtensionStatus {
    let value = last_json_value(raw).unwrap_or(Value::Null);
    BrowserExtensionStatus {
        browser: browser.cli_name().to_string(),
        extension_id: PUBLISHED_EXTENSION_ID.to_string(),
        native_host_registered: value
            .get("native_host_registered")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        manifest_path: value
            .get("manifest_path")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned),
    }
}

pub fn extension_args(action: &str, browser: Browser) -> Vec<String> {
    vec![
        "browser-extension".to_string(),
        action.to_string(),
        "--browser".to_string(),
        browser.cli_name().to_string(),
        "--extension-id".to_string(),
        PUBLISHED_EXTENSION_ID.to_string(),
    ]
}

/// Accepts both single-line JSON and pretty-printed JSON (dcc-cua prints the latter).
fn last_json_value(raw: &str) -> Option<Value> {
    if let Ok(value) = serde_json::from_str::<Value>(raw.trim()) {
        return Some(value);
    }
    let start = raw.find('{')?;
    serde_json::from_str::<Value>(raw[start..].trim()).ok()
}

fn settings_path<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("app data dir unavailable: {error}"))?;
    fs::create_dir_all(&dir)
        .map_err(|error| format!("cannot create {}: {error}", dir.display()))?;
    Ok(dir.join(SETTINGS_FILE))
}

pub fn load_settings<R: Runtime>(app: &AppHandle<R>) -> ComputerControlSettings {
    settings_path(app)
        .ok()
        .and_then(|path| fs::read_to_string(path).ok())
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn normalize(mut settings: ComputerControlSettings) -> ComputerControlSettings {
    let mut seen = std::collections::BTreeSet::new();
    settings.allowed_apps.retain(|app| {
        let key = app_key(&app.name, app.path.as_deref());
        !app.name.trim().is_empty() && seen.insert(key)
    });
    for app in &mut settings.allowed_apps {
        app.id = app_key(&app.name, app.path.as_deref());
    }
    settings
}

async fn run_dcc_cua<R: Runtime>(app: &AppHandle<R>, args: &[String]) -> Result<String, String> {
    let _window_gate = CuaWindowGate::begin(app, args);
    let output = app
        .shell()
        .sidecar(DCC_CUA_SIDECAR)
        .map_err(|error| format!("bundled dcc-cua is not configured: {error}"))?
        .args(args)
        .output()
        .await
        .map_err(|error| format!("failed to run dcc-cua: {error}"))?;
    if !output.status.success() {
        return Err(format!(
            "dcc-cua {} failed: {}",
            args.first().map(String::as_str).unwrap_or(""),
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

#[tauri::command]
pub fn computer_control_get_settings(app: AppHandle<Wry>) -> ComputerControlSettings {
    load_settings(&app)
}

#[tauri::command]
pub fn computer_control_save_settings(
    app: AppHandle<Wry>,
    settings: ComputerControlSettings,
) -> Result<ComputerControlSettings, String> {
    let settings = normalize(settings);
    let text = serde_json::to_string_pretty(&settings).map_err(|error| error.to_string())?;
    fs::write(settings_path(&app)?, text)
        .map_err(|error| format!("cannot save settings: {error}"))?;
    Ok(settings)
}

#[tauri::command]
pub async fn computer_control_list_apps(app: AppHandle<Wry>) -> Result<Vec<DetectedApp>, String> {
    let stdout = run_dcc_cua(&app, &["apps".to_string()]).await?;
    Ok(parse_apps(&stdout))
}

#[tauri::command]
pub async fn computer_control_browser_status(
    app: AppHandle<Wry>,
    browser: String,
) -> Result<BrowserExtensionStatus, String> {
    let browser = Browser::parse(&browser)?;
    let stdout = run_dcc_cua(&app, &extension_args("status", browser)).await?;
    Ok(parse_extension_status(browser, &stdout))
}

/// Registers the native messaging host for the published extension id (idempotent).
#[tauri::command]
pub async fn computer_control_install_browser_host(
    app: AppHandle<Wry>,
    browser: String,
) -> Result<BrowserExtensionStatus, String> {
    let browser = Browser::parse(&browser)?;
    run_dcc_cua(&app, &extension_args("install-native-host", browser)).await?;
    let stdout = run_dcc_cua(&app, &extension_args("status", browser)).await?;
    Ok(parse_extension_status(browser, &stdout))
}

#[cfg(test)]
mod tests {
    use super::*;

    const APPS: &str = r#"{
      "apps": [
        {"name":"wetype_update.exe","pid":1,"running":true,"launch_path":null,"windows":[]},
        {"name":"Blender","pid":22,"running":true,"launch_path":"C:\\Blender\\blender.exe","windows":[{}]},
        {"name":"Blender","pid":23,"running":true,"launch_path":"c:\\blender\\BLENDER.exe","windows":[]},
        {"name":"Alpha","pid":null,"running":false,"launch_path":"C:\\A\\a.exe","windows":[]},
        {"name":"  ","pid":5,"running":true,"launch_path":"C:\\x.exe","windows":[]}
      ]
    }"#;

    #[test]
    fn parse_apps_drops_helpers_dedupes_and_sorts_running_first() {
        let apps = parse_apps(APPS);
        let names: Vec<_> = apps.iter().map(|app| app.name.as_str()).collect();
        assert_eq!(names, vec!["Blender", "Alpha"]);
        assert_eq!(apps[0].pid, Some(22));
        assert!(!apps[1].running);
    }

    #[test]
    fn parse_apps_tolerates_garbage() {
        assert!(parse_apps("not json").is_empty());
    }

    #[test]
    fn parse_extension_status_reads_pretty_json() {
        let raw = "{\n \"native_host_registered\": true,\n \"manifest_path\": \"C:\\\\x\\\\chrome.json\"\n}";
        let status = parse_extension_status(Browser::Chrome, raw);
        assert!(status.native_host_registered);
        assert_eq!(status.extension_id, PUBLISHED_EXTENSION_ID);
        assert_eq!(status.manifest_path.as_deref(), Some("C:\\x\\chrome.json"));
        assert!(!parse_extension_status(Browser::Edge, "{}").native_host_registered);
    }

    #[test]
    fn extension_args_use_published_id() {
        let args = extension_args("install-native-host", Browser::Edge);
        assert_eq!(args[1], "install-native-host");
        assert_eq!(args[3], "edge");
        assert_eq!(args[5], PUBLISHED_EXTENSION_ID);
    }

    #[test]
    fn browser_parse_rejects_unknown() {
        assert!(Browser::parse("firefox").is_err());
        assert_eq!(Browser::parse(" Chrome ").unwrap(), Browser::Chrome);
    }

    #[test]
    fn settings_default_to_everything_off() {
        let settings = ComputerControlSettings::default();
        assert!(!settings.general_enabled && !settings.chrome.enabled && !settings.edge.enabled);
        assert!(settings.allowed_apps.is_empty());
    }

    #[test]
    fn normalize_dedupes_and_rekeys_allowed_apps() {
        let make = |name: &str, path: Option<&str>| AllowedApp {
            id: "stale".into(),
            name: name.into(),
            path: path.map(Into::into),
        };
        let settings = normalize(ComputerControlSettings {
            allowed_apps: vec![
                make("Blender", Some("C:\\B\\blender.exe")),
                make("Blender", Some("c:\\b\\BLENDER.EXE")),
                make("", None),
            ],
            ..Default::default()
        });
        assert_eq!(settings.allowed_apps.len(), 1);
        assert_eq!(settings.allowed_apps[0].id, "c:\\b\\blender.exe");
    }

    #[test]
    fn visual_cua_commands_yield_desktop_windows_but_discovery_does_not() {
        assert!(dcc_cua_needs_overlay_gate(&["snapshot".into()]));
        assert!(dcc_cua_needs_overlay_gate(&["act".into()]));
        assert!(dcc_cua_needs_overlay_gate(&["restore-activate".into()]));
        assert!(dcc_cua_needs_overlay_gate(&["desktop-act".into()]));
        assert!(!dcc_cua_needs_overlay_gate(&["apps".into()]));
        assert!(!dcc_cua_needs_overlay_gate(&["doctor".into()]));
    }
}
