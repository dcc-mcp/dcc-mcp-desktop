//! Exact local window discovery only. DCC-CUA authorizes subsequent task actions.
use super::{app_key, load_settings, ComputerControlSettings, DCC_CUA_SIDECAR};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::HashMap, time::Duration};
use tauri::{Manager, Webview, Wry};
use tauri_plugin_shell::{process::CommandEvent, ShellExt};

const UNAVAILABLE: &str = "Desktop target discovery unavailable";
const INVALID: &str = "Desktop target unavailable or not allowed";

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    app_id: String,
    name: String,
    pid: u32,
    hwnd: u64,
    title: String,
}

#[derive(Debug, Serialize)]
pub struct TaskTargets {
    enabled: bool,
    targets: Vec<Target>,
}

#[tauri::command]
pub async fn desktop_task_targets(webview: Webview<Wry>) -> Result<TaskTargets, &'static str> {
    discover(&webview).await
}

#[tauri::command]
pub async fn desktop_task_validate(
    webview: Webview<Wry>,
    target: Target,
) -> Result<Target, &'static str> {
    validate(discover(&webview).await?.targets, &target)
}

fn validate(fresh: Vec<Target>, requested: &Target) -> Result<Target, &'static str> {
    fresh
        .into_iter()
        .find(|item| {
            item.app_id == requested.app_id
                && item.pid == requested.pid
                && item.hwnd == requested.hwnd
        })
        .ok_or(INVALID)
}

fn allowed_caller(webview: &str, window: &str) -> bool {
    matches!(webview, "main" | "tray") && webview == window
}

async fn discover(webview: &Webview<Wry>) -> Result<TaskTargets, &'static str> {
    if !allowed_caller(webview.label(), webview.window().label()) {
        return Err(UNAVAILABLE);
    }
    let app = webview.app_handle();
    let settings = load_settings(app);
    if !settings.general_enabled || settings.allowed_apps.is_empty() {
        return Ok(TaskTargets {
            enabled: settings.general_enabled,
            targets: vec![],
        });
    }
    let (mut apps, windows) = local_inventory(webview).await?;
    // A grant may have been revoked while the sidecar was running.
    let settings = load_settings(app);
    normalize_apps_with_verified_windows(&settings, &mut apps, &windows, std::process::id());
    let targets = collect_targets(
        &settings,
        apps["apps"].as_array().ok_or(UNAVAILABLE)?,
        windows.as_array().ok_or(UNAVAILABLE)?,
        std::process::id(),
    );
    Ok(TaskTargets {
        enabled: settings.general_enabled,
        targets,
    })
}

/// Adds only verified on-screen window evidence to running app rows. A failed
/// or non-array window query never changes the apps response.
pub(super) fn normalize_apps_with_verified_windows(
    settings: &ComputerControlSettings,
    apps: &mut Value,
    windows: &Value,
    own_pid: u32,
) {
    let Some(window_rows) = windows.as_array() else {
        return;
    };
    let Some(app_rows) = apps.get_mut("apps").and_then(Value::as_array_mut) else {
        return;
    };
    let supplemental = supplemental_pids(settings, app_rows, window_rows, own_pid);
    for app in app_rows {
        let Some(pid) = app["pid"]
            .as_u64()
            .and_then(|value| u32::try_from(value).ok())
        else {
            continue;
        };
        if !supplemental.contains(&pid) {
            continue;
        }
        let evidence: Vec<Value> = window_rows
            .iter()
            .filter(|window| window["pid"].as_u64() == Some(u64::from(pid)))
            .cloned()
            .collect();
        if !evidence.is_empty() {
            app["windows"] = Value::Array(evidence);
        }
    }
}

pub(super) async fn local_inventory(
    webview: &Webview<Wry>,
) -> Result<(Value, Value), &'static str> {
    if !allowed_caller(webview.label(), webview.window().label()) {
        return Err(UNAVAILABLE);
    }
    let timeout = Duration::from_secs(4);
    let apps = tokio::time::timeout(timeout, query(webview, &["apps", "--via", "local"]))
        .await
        .map_err(|_| UNAVAILABLE)??;
    // The settings picker can still show the original app rows on a list failure.
    // Task discovery requires an actual array and rejects missing window evidence.
    let windows = tokio::time::timeout(
        timeout,
        query(webview, &["list", "--on-screen", "--via", "local"]),
    )
    .await
    .ok()
    .and_then(Result::ok)
    .unwrap_or(Value::Null);
    Ok((apps, windows))
}

async fn query(webview: &Webview<Wry>, args: &[&str]) -> Result<Value, &'static str> {
    let (mut events, _child) = webview
        .app_handle()
        .shell()
        .sidecar(DCC_CUA_SIDECAR)
        .map_err(|_| UNAVAILABLE)?
        .args(args.iter().copied())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| UNAVAILABLE)?;
    let mut output = Vec::new();
    while let Some(event) = events.recv().await {
        match event {
            CommandEvent::Stdout(line) => {
                if output.len() + line.len() > 8 * 1024 * 1024 {
                    return Err(UNAVAILABLE);
                }
                output.extend(line);
                output.push(b'\n');
            }
            CommandEvent::Terminated(status) if status.code == Some(0) => {
                return serde_json::from_slice(&output).map_err(|_| UNAVAILABLE)
            }
            CommandEvent::Terminated(_) | CommandEvent::Error(_) => return Err(UNAVAILABLE),
            _ => {}
        }
    }
    Err(UNAVAILABLE)
}

fn browser_allowed(settings: &ComputerControlSettings, name: &str, is_browser: bool) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    let stem = lower.strip_suffix(".exe").unwrap_or(&lower);
    match stem {
        "chrome" | "google chrome" => settings.chrome.enabled,
        "msedge" | "microsoft edge" | "edge" => settings.edge.enabled,
        _ if is_browser => false,
        _ => {
            ![
                "browser",
                "firefox",
                "chromium",
                "brave",
                "vivaldi",
                "opera",
                "safari",
                "waterfox",
                "librewolf",
                "floorp",
                "msedge",
                "chrome",
                "iexplore",
                "yandex",
                "duckduckgo",
                "maxthon",
                "360se",
                "360safe",
                "microsoft edge",
                "internet explorer",
                "qqbrowse",
                "thorium",
                "seamonkey",
                "sogouexplorer",
            ]
            .iter()
            .any(|browser| stem.contains(browser))
                && !matches!(stem, "arc" | "zen" | "dia" | "comet" | "atlas")
        }
    }
}

fn allowed_id(
    settings: &ComputerControlSettings,
    name: &str,
    path: Option<&str>,
) -> Option<String> {
    let id = app_key(name, path);
    if name.is_empty() {
        return None;
    }
    if let Some(exe) = path.and_then(|path| path.rsplit(['/', '\\']).next()) {
        if !browser_allowed(settings, exe, false) {
            return None;
        }
    }
    settings
        .allowed_apps
        .iter()
        .find(|grant| {
            grant.name.trim().eq_ignore_ascii_case(name)
                && grant.id == id
                && grant.id == app_key(&grant.name, grant.path.as_deref())
                && grant.path.as_deref().is_some_and(|p| !p.trim().is_empty()) == path.is_some()
        })
        .map(|_| id)
}

fn collect_targets(
    settings: &ComputerControlSettings,
    apps: &[Value],
    windows: &[Value],
    own_pid: u32,
) -> Vec<Target> {
    if !settings.general_enabled {
        return vec![];
    }
    verified_windows(settings, apps, windows, own_pid)
        .filter_map(|view| {
            Some(Target {
                app_id: allowed_id(settings, view.name, view.path)?,
                name: view.name.into(),
                pid: view.pid,
                hwnd: view.hwnd,
                title: view.title.into(),
            })
        })
        .collect()
}

struct WindowMatch<'a> {
    name: &'a str,
    path: Option<&'a str>,
    pid: u32,
    hwnd: u64,
    title: &'a str,
}

// A picker entry is evidence for display only. Never offer a name-only
// replacement for an existing executable-path grant.
pub(super) fn supplemental_pids(
    settings: &ComputerControlSettings,
    apps: &[Value],
    windows: &[Value],
    own_pid: u32,
) -> std::collections::HashSet<u32> {
    let running_pathless: HashMap<u32, &str> =
        apps.iter()
            .filter_map(|app| {
                if app["running"] != true || app["launch_path"].is_string() {
                    return None;
                }
                let pid = u32::try_from(app["pid"].as_u64()?).ok()?;
                if pid == 0 || pid == own_pid {
                    return None;
                }
                let name = app["name"].as_str()?.trim();
                if settings.allowed_apps.iter().any(|grant| {
                    grant.path.is_some() && grant.name.trim().eq_ignore_ascii_case(name)
                }) || !browser_allowed(settings, name, app["is_browser"] == true)
                {
                    return None;
                }
                Some((pid, name))
            })
            .collect();
    windows
        .iter()
        .filter_map(|window| {
            let pid = u32::try_from(window["pid"].as_u64()?).ok()?;
            let name = running_pathless.get(&pid)?;
            let app_name = window["app_name"].as_str()?.trim();
            if !app_name.eq_ignore_ascii_case(name)
                || window["metadata_complete"] != true
                || window["is_on_screen"] != true
                || window["minimized"] != false
                || window["access_denied"] == true
                || window["title"].as_str().is_none_or(str::is_empty)
                || !window
                    .get("owner_window_id")
                    .is_some_and(|id| id.is_null() || id.as_u64() == Some(0))
            {
                return None;
            }
            Some(pid)
        })
        .collect()
}

fn verified_windows<'a>(
    settings: &'a ComputerControlSettings,
    apps: &'a [Value],
    windows: &'a [Value],
    own_pid: u32,
) -> impl Iterator<Item = WindowMatch<'a>> {
    let mut processes = HashMap::new();
    for app in apps {
        if app["running"] != true {
            continue;
        }
        let Some(pid) = app["pid"].as_u64().and_then(|id| u32::try_from(id).ok()) else {
            continue;
        };
        if pid == 0 || pid == own_pid {
            continue;
        }
        processes
            .entry(pid)
            .and_modify(|row| *row = None)
            .or_insert(Some(app));
    }
    let mut counts = HashMap::new();
    for hwnd in windows.iter().filter_map(|w| w["window_id"].as_u64()) {
        *counts.entry(hwnd).or_insert(0usize) += 1;
    }
    windows.iter().filter_map(move |window| {
        let hwnd = window["window_id"].as_u64()?;
        let pid = u32::try_from(window["pid"].as_u64()?).ok()?;
        let app = processes.get(&pid).copied().flatten()?;
        let name = app["name"].as_str()?.trim();
        let title = window["title"].as_str()?.trim();
        let is_browser = app["is_browser"] == true || window["is_browser"] == true;
        if !browser_allowed(settings, name, is_browser) {
            return None;
        }
        if !(1..=(1u64 << 53) - 1).contains(&hwnd)
            || counts[&hwnd] != 1
            || window["metadata_complete"] != true
            || window["accessible"] == false
            || window["access_denied"] == true
            || window["is_on_screen"] != true
            || window["minimized"] != false
            || title.is_empty()
            || !window
                .get("owner_window_id")
                .is_some_and(|id| id.is_null() || id.as_u64() == Some(0))
            || !window["app_name"]
                .as_str()?
                .trim()
                .eq_ignore_ascii_case(name)
        {
            return None;
        }
        let path = match &app["launch_path"] {
            Value::Null => None,
            Value::String(path) if !path.trim().is_empty() => Some(path.as_str()),
            _ => return None,
        };
        Some(WindowMatch {
            name,
            path,
            pid,
            hwnd,
            title,
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::computer_control::AllowedApp;
    use serde_json::json;

    fn settings(name: &str, path: Option<&str>) -> ComputerControlSettings {
        ComputerControlSettings {
            general_enabled: true,
            allowed_apps: vec![AllowedApp {
                id: app_key(name, path),
                name: name.into(),
                path: path.map(String::from),
            }],
            ..Default::default()
        }
    }

    fn app() -> Value {
        json!({"name":"blender.exe","pid":42,"running":true,"launch_path":null,"windows":[]})
    }

    fn window() -> Value {
        json!({"app_name":"Blender.exe","pid":42,"window_id":77,"minimized":false,
            "is_on_screen":true,"title":"Scene","owner_window_id":null,"metadata_complete":true})
    }

    #[test]
    fn picker_supplements_only_verified_running_hosts_without_granting_access() {
        let mut host = app();
        host["pid"] = json!(14884);
        let mut view = window();
        view["pid"] = json!(14884);
        let apps = json!({"apps":[host, {"name":"helper.exe","pid":2,"running":true,
            "launch_path":null,"windows":[]} ]});
        let settings = ComputerControlSettings::default();
        let pick = |windows| crate::computer_control::picker_apps(&apps, &windows, &settings, 1);
        let rows = pick(json!([view]));
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].id, "blender.exe");
        assert_eq!(rows[0].pid, Some(14884));
        assert!(rows[0].path.is_none() && rows[0].running);
        assert!(pick(Value::Null).is_empty());
        assert!(pick(json!([window()])).is_empty());
        for (key, value) in [
            ("app_name", json!("other.exe")),
            ("minimized", json!(true)),
            ("metadata_complete", json!(false)),
            ("is_on_screen", json!(false)),
        ] {
            let mut invalid = view.clone();
            invalid[key] = value;
            assert!(pick(json!([invalid])).is_empty(), "{key}");
        }
        assert!(
            collect_targets(&settings, apps["apps"].as_array().unwrap(), &[view], 1).is_empty()
        );
    }

    #[test]
    fn picker_does_not_offer_stopped_or_path_downgraded_hosts() {
        let mut apps = json!({"apps":[app()]});
        let windows = json!([window()]);
        let policy = settings("blender.exe", Some(r"C:\Apps\blender.exe"));
        assert!(crate::computer_control::picker_apps(&apps, &windows, &policy, 1).is_empty());
        apps["apps"][0]["running"] = json!(false);
        assert!(crate::computer_control::picker_apps(
            &apps,
            &windows,
            &ComputerControlSettings::default(),
            1
        )
        .is_empty());
    }

    #[test]
    fn normalizes_verified_blender_window_evidence_before_target_collection() {
        let mut apps = json!({
            "apps": [{
                "name": "blender.exe",
                "pid": 14884,
                "running": true,
                "launch_path": null,
                "windows": []
            }]
        });
        let windows = json!([window()]);
        apps["apps"][0]["pid"] = json!(14884);
        let mut view = windows[0].clone();
        view["pid"] = json!(14884);
        let policy = settings("blender.exe", None);

        normalize_apps_with_verified_windows(&policy, &mut apps, &json!([view]), 1);

        assert_eq!(apps["apps"][0]["windows"].as_array().unwrap().len(), 1);
        let targets = collect_targets(
            &policy,
            apps["apps"].as_array().unwrap(),
            apps["apps"][0]["windows"].as_array().unwrap(),
            1,
        );
        assert_eq!(targets[0].pid, 14884);
        assert_eq!(targets[0].name, "blender.exe");
    }

    #[test]
    fn failed_window_query_does_not_supplement_apps() {
        let mut apps = json!({
            "apps": [{
                "name": "blender.exe",
                "pid": 14884,
                "running": true,
                "launch_path": null,
                "windows": []
            }]
        });
        let policy = settings("blender.exe", None);
        normalize_apps_with_verified_windows(&policy, &mut apps, &Value::Null, 1);
        assert!(apps["apps"][0]["windows"].as_array().unwrap().is_empty());
    }

    #[test]
    fn only_matching_main_and_tray_can_discover() {
        assert!(allowed_caller("main", "main"));
        assert!(allowed_caller("tray", "tray"));
        assert!(!allowed_caller("tray", "main"));
        assert!(!allowed_caller("pet", "pet"));
    }

    #[test]
    fn validates_exact_identity_and_refreshes_display_fields() {
        let fresh = || collect_targets(&settings("Blender.exe", None), &[app()], &[window()], 1);
        let mut request: Target = serde_json::from_value(json!({
            "appId":"blender.exe","name":"fake","pid":42,"hwnd":77,"title":"old"
        }))
        .unwrap();
        let target = validate(fresh(), &request).unwrap();
        assert_eq!(target.name, "blender.exe");
        assert_eq!(target.title, "Scene");
        assert_eq!(
            serde_json::to_value(target).unwrap()["appId"],
            "blender.exe"
        );
        request.hwnd += 1;
        assert!(validate(fresh(), &request).is_err());
        request.hwnd -= 1;
        request.pid += 1;
        assert!(validate(fresh(), &request).is_err());
        request.pid -= 1;
        request.app_id = "other.exe".into();
        assert!(validate(fresh(), &request).is_err());
        assert!(validate(vec![], &request).is_err());
    }

    #[test]
    fn rejects_disabled_unlisted_self_stopped_and_ambiguous() {
        let mut policy = settings("blender.exe", None);
        let check = |p: &ComputerControlSettings, apps: &[Value], windows: &[Value], own| {
            assert!(collect_targets(p, apps, windows, own).is_empty())
        };
        check(&policy, &[app()], &[window()], 42);
        check(&policy, &[app(), app()], &[window()], 1);
        check(&policy, &[app()], &[window(), window()], 1);
        let mut stopped = app();
        stopped["running"] = json!(false);
        check(&policy, &[stopped], &[window()], 1);
        policy.general_enabled = false;
        check(&policy, &[app()], &[window()], 1);
        check(&settings("other.exe", None), &[app()], &[window()], 1);
    }

    #[test]
    fn excludes_incomplete_owned_hidden_or_mismatched_windows() {
        for (key, value) in [
            ("metadata_complete", json!(false)),
            ("accessible", json!(false)),
            ("access_denied", json!(true)),
            ("is_on_screen", json!(false)),
            ("minimized", json!(true)),
            ("owner_window_id", json!(11)),
            ("window_id", json!(0)),
            ("window_id", json!(1u64 << 53)),
            ("title", json!(" ")),
            ("pid", json!(43)),
            ("app_name", json!("other.exe")),
        ] {
            let mut w = window();
            w[key] = value;
            assert!(
                collect_targets(&settings("blender.exe", None), &[app()], &[w], 1).is_empty(),
                "{key}"
            );
        }
    }

    #[test]
    fn path_grant_never_falls_back_to_name() {
        let policy = settings("blender.exe", Some(r"C:\Apps\Blender.exe"));
        let mut process = app();
        for path in [
            Value::Null,
            json!(r"D:\Other\blender.exe"),
            json!(r"c:\apps\blender.exe"),
        ] {
            let expected = usize::from(path == r"c:\apps\blender.exe");
            process["launch_path"] = path;
            assert_eq!(
                collect_targets(&policy, std::slice::from_ref(&process), &[window()], 1).len(),
                expected
            );
        }
    }

    #[test]
    fn browsers_require_their_own_switch_and_an_app_grant() {
        let eligible = |policy: &ComputerControlSettings, name: &str| {
            let mut process = app();
            process["name"] = json!(name);
            let mut view = window();
            view["app_name"] = json!(name);
            !collect_targets(policy, &[process], &[view], 1).is_empty()
        };
        let mut policy = settings("chrome.exe", None);
        assert!(!eligible(&policy, "chrome.exe"));
        policy.edge.enabled = true;
        assert!(!eligible(&policy, "chrome.exe"));
        policy.chrome.enabled = true;
        assert!(eligible(&policy, "chrome.exe"));
        assert!(!eligible(&policy, "msedge.exe"));
        policy.allowed_apps = settings("msedge.exe", None).allowed_apps;
        assert!(eligible(&policy, "msedge.exe"));
        assert!(!browser_allowed(&policy, "unknown.exe", true));
        for name in [
            "firefox.exe",
            "brave.exe",
            "chromium.exe",
            "opera.exe",
            "browser.exe",
        ] {
            policy.allowed_apps = settings(name, None).allowed_apps;
            assert!(!eligible(&policy, name));
        }
    }
}
