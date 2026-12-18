//! A bounded, exact-window DCC-CUA transport. No pixels, UI trees, text input or selectors.
#[cfg(windows)]
pub(crate) mod automatic;
#[cfg(windows)]
pub(crate) mod region;
#[cfg(windows)]
pub(crate) mod workbench;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines},
    process::{Child, ChildStdin, ChildStdout, Command},
    time::timeout,
};

type Result<T> = std::result::Result<T, &'static str>;

pub struct DccCuaSurfaceAdapter {
    pub executable: &'static str,
    pub install_relative: &'static str,
    pub class: &'static str,
    pub label: &'static str,
    pub navigation_profile: Option<&'static str>,
    pub targets: &'static [GuideTarget],
}

#[derive(Serialize)]
pub struct GuideTarget {
    pub name: &'static str,
    pub roles: &'static [&'static str],
}

// Hold a deny-write/deny-delete handle across discovery and all scoped grants.
// A single task-jsonl child stays local to this attempt. A grant never survives
// a step change, and a failed stop drops the process instead of caching it.
struct Provider {
    binary: PathBuf,
    local_route: bool,
    _image: Option<std::fs::File>,
    connection: tokio::sync::Mutex<Option<Connection>>,
}

#[derive(Clone, Serialize)]
pub struct NativeTarget {
    pub pid: u32,
    pub hwnd: u64,
    pub runtime: &'static str,
    pub guide_target: bool,
    pub navigation: bool,
    pub navigation_hints: bool,
    pub navigation_bot: bool,
    pub workbench_region: bool,
    pub workbench_auto: bool,
    pub workbench_probe: bool,
    #[serde(skip)]
    pub workbench_auto_consent: bool,
    #[serde(skip)]
    pub workbench_rail: bool,
    #[serde(skip)]
    pub workbench_panel: bool,
    #[serde(skip)]
    birth: u64,
    #[serde(skip)]
    provider: Arc<Provider>,
    #[serde(skip)]
    foreground_at_discovery: bool,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Window {
    app_name: String,
    class_name: String,
    pid: u32,
    window_id: u64,
    owner_window_id: u64,
    metadata_complete: bool,
    is_on_screen: bool,
    minimized: bool,
    is_foreground: bool,
    bounds: Option<Rect>,
    dpi_scale: Option<f64>,
}

fn choose_window(bytes: &[u8], spec: &DccCuaSurfaceAdapter) -> Result<Window> {
    // Ignore titles and every other field outside the discovery contract.
    let candidates: Vec<Window> = serde_json::from_slice(bytes).map_err(|_| "cua")?;
    let empty = candidates.is_empty();
    let mut eligible = candidates.into_iter().filter(|w| {
        w.app_name.eq_ignore_ascii_case(spec.executable)
            && w.class_name == spec.class
            && w.pid != 0
            && w.window_id != 0
            && w.metadata_complete
            && w.owner_window_id == 0
            && (w.is_on_screen || w.minimized)
    });
    let found = eligible
        .next()
        .ok_or(if empty { "notRunning" } else { "tray" })?;
    if eligible.next().is_some() {
        return Err("ambiguous");
    }
    Ok(found)
}

#[cfg(test)]
fn choose(bytes: &[u8], spec: &DccCuaSurfaceAdapter) -> Result<(u32, u64)> {
    choose_window(bytes, spec).map(|w| (w.pid, w.window_id))
}

// Exact discovery metadata may position the companion, never authorize input.
// The first live state read pins the native generation independently.
fn foreground_geometry(window: &Window, target: &NativeTarget) -> Result<Placement> {
    if window.pid != target.pid || window.window_id != target.hwnd {
        return Err("changed");
    }
    if !window.is_foreground
        || window.minimized
        || !window.is_on_screen
        || !window.metadata_complete
        || window.owner_window_id != 0
    {
        return Err("focus");
    }
    let rect = window.bounds.ok_or("changed")?;
    if rect.width < 1
        || rect.height < 1
        || rect.x.checked_add(rect.width).is_none()
        || rect.y.checked_add(rect.height).is_none()
    {
        return Err("changed");
    }
    Ok(Placement {
        generation: None,
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        scale: window.dpi_scale.unwrap_or(1.).clamp(1., 4.),
    })
}

#[test]
fn only_the_current_foreground_owner_can_display_a_passive_hint() {
    let mut w = Window {
        pid: 17,
        window_id: 123,
        metadata_complete: true,
        is_foreground: true,
        is_on_screen: true,
        bounds: Some(Rect {
            x: -910,
            y: 54,
            width: 850,
            height: 620,
        }),
        dpi_scale: Some(1.5),
        ..Window::default()
    };
    let t = NativeTarget::fixture();
    let frame = foreground_geometry(&w, &t).unwrap();
    assert!(frame.generation.is_none());
    assert_eq!(frame.x, -910);
    w.is_foreground = false;
    assert!(foreground_geometry(&w, &t).is_err());
    w.is_foreground = true;
    w.minimized = true;
    assert!(foreground_geometry(&w, &t).is_err());
    w.minimized = false;
    w.window_id = 124;
    assert!(foreground_geometry(&w, &t).is_err());
}

fn file_digest(file: &mut std::fs::File) -> std::io::Result<String> {
    use std::io::Read;
    let mut hash = ring::digest::Context::new(&ring::digest::SHA256);
    let mut buf = vec![0; 256 * 1024];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hash.update(&buf[..n]);
    }
    Ok(hash
        .finish()
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect())
}

fn runtime_candidates(
    preview: Option<PathBuf>,
    fallback: [Option<PathBuf>; 3],
) -> Result<[Option<PathBuf>; 3]> {
    // A bundled guide runtime is an atomic part of the build. An unreadable,
    // broken or obsolete file must never select an older installation.
    let Some(path) = preview else {
        return Ok(fallback);
    };
    match path.symlink_metadata() {
        Ok(_) => Ok([Some(path), None, None]),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(fallback),
        Err(_) => Err("runtimeMissing"),
    }
}

#[test]
fn a_present_guide_runtime_never_falls_back_to_the_installed_version() {
    let dir = tempfile::tempdir().unwrap();
    let preview = dir.path().join("dcc-cua.exe");
    let fallback = [
        None,
        Some(PathBuf::from("installed")),
        Some(PathBuf::from("bundled")),
    ];
    assert_eq!(
        runtime_candidates(Some(preview.clone()), fallback.clone()).unwrap(),
        fallback
    );
    std::fs::write(&preview, b"unrecognized candidate").unwrap();
    assert_eq!(
        runtime_candidates(Some(preview.clone()), fallback).unwrap(),
        [Some(preview), None, None]
    );
}

fn runtime_path() -> Result<(Arc<Provider>, &'static str)> {
    // Neither a webview nor an untrusted PATH can choose a control binary.
    let installed =
        std::env::var_os("LOCALAPPDATA").map(|p| PathBuf::from(p).join("dcc-mcp/bin/dcc-cua.exe"));
    let bundled = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|dir| dir.join("dcc-cua.exe")));
    let isolated = if cfg!(test) {
        std::env::var_os("DCC_BUDDY_GUIDE_CUA").map(PathBuf::from)
    } else {
        None
    };
    let preview = bundled
        .as_ref()
        .and_then(|path| path.parent())
        .map(|dir| dir.join("guide-provider/dcc-cua.exe"));
    let candidates = runtime_candidates(preview, [isolated, installed, bundled])?;
    for path in candidates.into_iter().flatten() {
        if !path.is_absolute() || !path.ends_with("dcc-cua.exe") {
            continue;
        }
        #[cfg(windows)]
        if !matches!(path.components().next(), Some(std::path::Component::Prefix(p)) if matches!(p.kind(),std::path::Prefix::Disk(_)))
        {
            continue;
        }
        let mut options = std::fs::OpenOptions::new();
        options.read(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            options.share_mode(1); // FILE_SHARE_READ
        }
        let Ok(mut file) = options.open(&path) else {
            continue;
        };
        let Ok(digest) = file_digest(&mut file) else {
            continue;
        };
        let (version, local_route) = match digest.as_str() {
            "de1590267dceb2f968d22a701214ef958c5d3fa0210ea38712cde894a5cd7a4b" => ("1.31.1", true),
            "7d18ea1392b2f15ef39c89ce14ed7553deb0df8d6cb4690ed23b5ed3e49308be" => ("1.31.1", true),
            "920d78a97272be1e448cb32b46eac343cd780d94f3e0424ccc6e57553f881236" => ("1.31.1", true),
            "6b7c73b89c3d52f28d6cc13f8d554e5750a373ead3e01f682c6874113db797e7" => ("1.31.0", true),
            "bbd812bbae57ef7ce9f7cd347c409538b6c6aac0f9e4812c76a554d4abe95b97" => ("1.31.0", true),
            "4583055ef957463d4c7eab0dee14c75854bed9031e5dd489c58e498dc90a6c79" => ("1.31.0", true),
            "4f51f1e80647c6096c354cfff92ab4350cf0a9a50825824bc0b9219b47d6da3f" => ("1.31.0", true),
            "5f40af0c60a28ccf81ee60748ebd2d612d020ee521e2074e58ab14f0f01e3881" => ("1.31.0", true),
            "b080b891d741ae90e827635026e9f6c1814ff3099450fa61e0f708a7b0a48da9" => ("1.31.0", true),
            "fa74a90bdb9a84e6c2d662698a7e2c453c296d113ad0c70a116b890c323af779" => ("1.30.1", false),
            "3dce95b07d4154ef5904b92b1561a9c8ebd3cea44870ec3ce4e9639e685ae9eb" => ("1.29.0", false),
            _ => continue,
        };
        let provider = Provider {
            binary: path,
            local_route,
            _image: Some(file),
            connection: tokio::sync::Mutex::new(None),
        };
        return Ok((Arc::new(provider), version));
    }
    Err("runtimeMissing")
}

fn command(binary: &Path) -> Command {
    let mut cmd = Command::new(binary);
    cmd.kill_on_drop(true)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .env("DCC_CUA_NO_UPDATE_CHECK", "1")
        .env("DCC_MCP_DISABLE_UPDATE_CHECK", "1")
        .env("DCC_BUDDY_DISABLE", "1");
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    cmd
}

async fn output(path: &Path, args: &[&str]) -> Result<Vec<u8>> {
    let out = timeout(Duration::from_secs(24), command(path).args(args).output())
        .await
        .map_err(|_| "cua")?
        .map_err(|_| "cua")?;
    if !out.status.success() {
        return Err("cua");
    }
    Ok(out.stdout)
}

fn guide_capability(manifest: &Value, runtime: &str, local_route: bool) -> Result<bool> {
    if manifest["version"] != runtime || manifest["name"] != "dcc-cua" {
        return Err("runtimeMissing");
    }
    let exact = manifest["host"]["capabilities"]
        .as_array()
        .is_some_and(|list| list.iter().any(|item| item == "guide_target_v1"));
    // Never fall back to a different Host when a pinned local artifact is incomplete.
    if local_route && !exact {
        return Err("runtimeMissing");
    }
    Ok(local_route && exact)
}

#[test]
fn local_transport_requires_a_matching_pin_and_manifest_not_a_specific_patch() {
    let manifest =
        json!({"name":"dcc-cua","version":"1.31.1","host":{"capabilities":["guide_target_v1"]}});
    assert_eq!(guide_capability(&manifest, "1.31.1", true), Ok(true));
    assert_eq!(
        guide_capability(&manifest, "1.31.0", true),
        Err("runtimeMissing")
    );
    let bare = json!({"name":"dcc-cua","version":"1.31.1","host":{"capabilities":[]}});
    assert_eq!(
        guide_capability(&bare, "1.31.1", true),
        Err("runtimeMissing")
    );
    assert_eq!(guide_capability(&manifest, "1.31.1", false), Ok(false));
}

pub async fn discover(spec: &DccCuaSurfaceAdapter) -> Result<NativeTarget> {
    let (provider, runtime) = tokio::task::spawn_blocking(runtime_path)
        .await
        .map_err(|_| "cua")??;
    crate::startup_milestone("guide provider verified");
    let binary = &provider.binary;
    let (metadata, local_windows) = tokio::try_join!(output(binary, &["manifest"]), async {
        if provider.local_route {
            output(
                binary,
                &["list", "--app", spec.executable, "--via", "local"],
            )
            .await
            .map(Some)
        } else {
            Ok(None)
        }
    })?;
    let manifest: Value = serde_json::from_slice(&metadata).map_err(|_| "cua")?;
    let guide_target = guide_capability(&manifest, runtime, provider.local_route)?;
    let navigation = guide_target
        && spec.navigation_profile.is_some()
        && manifest
            .pointer("/host/capabilities")
            .and_then(Value::as_array)
            .is_some_and(|items| items.iter().any(|item| item == "scoped_navigation_v1"));
    if !guide_target && output(binary, &["ping"]).await.is_err() {
        output(binary, &["host-ensure"]).await?;
        output(binary, &["ping"]).await?;
    }
    let windows = match local_windows {
        Some(items) => items,
        None => output(binary, &["list", "--app", spec.executable, "--via", "host"]).await?,
    };
    let found = choose_window(&windows, spec)?;
    let (pid, hwnd) = (found.pid, found.window_id);
    let target = NativeTarget {
        pid,
        hwnd,
        birth: super::trusted_app::identity(pid, spec.install_relative)?,
        foreground_at_discovery: found.is_foreground && !found.minimized && found.is_on_screen,
        runtime,
        guide_target,
        navigation,
        workbench_panel: navigation
            && manifest["host"]["capabilities"]
                .as_array()
                .is_some_and(|items| items.iter().any(|i| i == "workbench_panel_v1")),
        workbench_rail: navigation
            && manifest["host"]["capabilities"]
                .as_array()
                .is_some_and(|items| items.iter().any(|i| i == "workbench_rail_v1")),
        workbench_auto_consent: navigation
            && manifest
                .pointer("/host/capabilities")
                .and_then(Value::as_array)
                .is_some_and(|items| items.iter().any(|i| i == "workbench_auto_consent_v1")),
        workbench_probe: navigation
            && manifest
                .pointer("/host/capabilities")
                .and_then(Value::as_array)
                .is_some_and(|list| list.iter().any(|i| i == "workbench_auto_probe_v1")),
        workbench_auto: navigation
            && manifest
                .pointer("/host/capabilities")
                .and_then(Value::as_array)
                .is_some_and(|items| items.iter().any(|i| i == "workbench_auto_v1")),
        workbench_region: navigation
            && manifest
                .pointer("/host/capabilities")
                .and_then(Value::as_array)
                .is_some_and(|items| items.iter().any(|i| i == "workbench_region_v1")),
        navigation_bot: navigation
            && manifest
                .pointer("/host/capabilities")
                .and_then(Value::as_array)
                .is_some_and(|items| items.iter().any(|i| i == "scoped_navigation_bot_v1")),
        navigation_hints: navigation
            && manifest
                .pointer("/host/capabilities")
                .and_then(Value::as_array)
                .is_some_and(|items| {
                    items
                        .iter()
                        .any(|item| item == "scoped_navigation_hints_v1")
                }),
        provider,
    };
    if guide_target {
        // Warm the local transport while the user reviews the exact binding.
        // This does not start a task or obtain permission to observe/input.
        *target.provider.connection.lock().await = Some(Connection::new(&target)?);
    }
    Ok(target)
}

#[cfg(all(windows, debug_assertions))]
pub(super) async fn local_fixture(hwnd: u64) -> Result<NativeTarget> {
    if hwnd == 0 || !super::live::fixture_enabled() {
        return Err("wrong_window");
    }
    let (provider, runtime) = tokio::task::spawn_blocking(runtime_path)
        .await
        .map_err(|_| "cua")??;
    let manifest: Value = serde_json::from_slice(&output(&provider.binary, &["manifest"]).await?)
        .map_err(|_| "protocol")?;
    if !guide_capability(&manifest, runtime, provider.local_route)?
        || !manifest["host"]["capabilities"]
            .as_array()
            .is_some_and(|v| v.iter().any(|i| i == "scoped_navigation_hints_v1"))
    {
        return Err("runtimeMissing");
    }
    Ok(NativeTarget {
        pid: std::process::id(),
        hwnd,
        birth: 0,
        runtime,
        provider,
        guide_target: true,
        navigation: false,
        navigation_hints: false,
        navigation_bot: false,
        workbench_region: false,
        workbench_auto: false,
        workbench_probe: false,
        workbench_auto_consent: false,
        workbench_rail: false,
        workbench_panel: false,
        foreground_at_discovery: false,
    })
}

pub(super) fn local_host(target: &NativeTarget) -> bool {
    cfg!(all(debug_assertions, windows))
        && target.pid == std::process::id()
        && target.birth == 0
        && super::live::fixture_enabled()
}

fn valid_launch_path(relative: &Path, executable: &str) -> bool {
    relative
        .components()
        .all(|part| matches!(part, std::path::Component::Normal(_)))
        && relative.file_name() == Some(std::ffi::OsStr::new(executable))
}

#[test]
fn launch_paths_are_relative_and_must_match_the_declared_executable() {
    assert!(valid_launch_path(
        Path::new("WXWork/WXWork.exe"),
        "WXWork.exe"
    ));
    for path in ["", "../WXWork.exe", "/WXWork.exe", "WXWork/Other.exe"] {
        assert!(!valid_launch_path(Path::new(path), "WXWork.exe"));
    }
}

pub(super) fn launch_candidate(spec: &DccCuaSurfaceAdapter) -> Result<PathBuf> {
    if !valid_launch_path(Path::new(spec.install_relative), spec.executable) {
        return Err("installation");
    }
    // A tray-only process may have no enumerable windows. Do not launch a
    // second instance just because its first window is hidden or loading.
    if super::trusted_app::running(spec.executable)? {
        return Err("tray");
    }
    super::trusted_app::installation(spec.install_relative).ok_or("installation")
}

pub async fn launch(
    spec: &DccCuaSurfaceAdapter,
    cancel: Option<&AtomicBool>,
) -> Result<NativeTarget> {
    // Recheck at the point of use. A user may have started the application
    // independently while the launch offer was visible.
    match discover(spec).await {
        Err("notRunning") => {}
        result => return result,
    }
    let path = launch_candidate(spec)?;
    let mut child = Command::new(&path);
    child
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .current_dir(path.parent().ok_or("installation")?);
    if cancel.is_some_and(|flag| flag.load(Ordering::Acquire)) {
        return Err("interrupted");
    }
    let mut process = child.spawn().map_err(|_| "installation")?;
    tokio::spawn(async move {
        let _ = process.wait().await;
    });
    for _ in 0..4 {
        tokio::time::sleep(Duration::from_millis(800)).await;
        if cancel.is_some_and(|flag| flag.load(Ordering::Acquire)) {
            return Err("interrupted");
        }
        match discover(spec).await {
            Err("notRunning" | "tray") => continue,
            result => return result,
        }
    }
    Err("login")
}

struct Connection {
    child: Child,
    writer: ChildStdin,
    lines: Lines<BufReader<ChildStdout>>,
    seq: u32,
}

// On Windows a minimized owner can still be reported as foreground
// during the transition. Activation alone cannot restore that state.
fn focus_operation(state: &Value) -> Option<&'static str> {
    if state["minimized"] == true {
        Some("restore_activate")
    } else if state["foreground"] != true {
        Some("activate")
    } else {
        None
    }
}

#[test]
fn minimized_foreground_hosts_still_need_one_restore() {
    assert_eq!(
        focus_operation(&json!({"foreground":true,"minimized":true})),
        Some("restore_activate")
    );
    assert_eq!(
        focus_operation(&json!({"foreground":false,"minimized":true})),
        Some("restore_activate")
    );
    assert_eq!(
        focus_operation(&json!({"foreground":false,"minimized":false})),
        Some("activate")
    );
    assert_eq!(
        focus_operation(&json!({"foreground":true,"minimized":false})),
        None
    );
}

impl Connection {
    fn new(target: &NativeTarget) -> Result<Self> {
        let mut child = command(&target.provider.binary)
            .args([
                "task-jsonl",
                "--via",
                if target.guide_target { "local" } else { "host" },
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .map_err(|_| "cua")?;
        let writer = child.stdin.take().ok_or("cua")?;
        let lines = BufReader::new(child.stdout.take().ok_or("cua")?).lines();
        Ok(Self {
            child,
            writer,
            lines,
            seq: 0,
        })
    }

    async fn call(&mut self, name: &str, args: Value) -> Result<Value> {
        let is_guide = name == "dcc_cua_task_call"
            && matches!(
                args["method"].as_str(),
                Some(
                    "guide_target"
                        | "navigation_observe"
                        | "workbench_region_locate"
                        | "workbench_auto_observe"
                        | "workbench_auto_confirm"
                )
            );
        self.seq += 1;
        let mut line = json!({"id":self.seq,"name":name,"arguments":args}).to_string();
        line.push('\n');
        timeout(Duration::from_secs(35), async {
            self.writer
                .write_all(line.as_bytes())
                .await
                .map_err(|_| "transport")?;
            let response = self
                .lines
                .next_line()
                .await
                .map_err(|_| "transport")?
                .ok_or("transport")?;
            let envelope: Value = serde_json::from_str(&response).map_err(|_| "protocol")?;
            super::guide_protocol::decode(envelope, self.seq, name == "start_task", is_guide)
        })
        .await
        .map_err(|_| "transport")?
    }

    async fn state(&mut self, id: &str, target: &NativeTarget) -> Result<Value> {
        let result = self
            .call(
                "dcc_cua_task_call",
                json!({"task_id":id,"method":"get_window_state","params":{}}),
            )
            .await?;
        let state = &result["state"];
        if state["process_id"] != target.pid
            || state["window_handle"] != target.hwnd
            || state["exists"] != true
        {
            return Err("changed");
        }
        Ok(state.clone())
    }

    async fn focus(
        &mut self,
        id: &str,
        target: &NativeTarget,
        prior: Option<Placement>,
        cancelled: &AtomicBool,
    ) -> Result<Placement> {
        let before = self.state(id, target).await?;
        if !before["native_instance"].is_object() {
            return Err("changed");
        }
        let generation: [u8; 32] =
            Sha256::digest(before["native_instance"].to_string().as_bytes()).into();
        if prior.is_some_and(|p| p.generation != Some(generation)) {
            return Err("changed");
        }
        if cancelled.load(Ordering::Acquire) {
            return Err("changed");
        }
        if let Some(operation) = focus_operation(&before) {
            self.call(
                "dcc_cua_task_call",
                json!({"task_id":id,"method":"change_window_state",
                "params":{"operation":operation}}),
            )
            .await
            .map_err(|e| if e == "cua" { "focus" } else { e })?;
        }
        // Activation is asynchronous. Read back only this exact generation,
        // without sending any second activation or stealing a later focus.
        let mut remaining = 7;
        let after = loop {
            if cancelled.load(Ordering::Acquire) {
                return Err("changed");
            }
            let state = self.state(id, target).await?;
            if state["native_instance"] != before["native_instance"] {
                return Err("changed");
            }
            if state["foreground"] == true && state["visible"] == true && state["minimized"] != true
            {
                break state;
            }
            if remaining == 0 {
                return Err("focus");
            }
            remaining -= 1;
            tokio::time::sleep(Duration::from_millis(70)).await;
        };
        let [x, y, width, height] = bounds(&after)?;
        if width <= 0 || height <= 0 {
            return Err("changed");
        }
        Ok(Placement {
            generation: Some(generation),
            x,
            y,
            width,
            height,
            scale: after["dpi_scale"].as_f64().unwrap_or(1.).clamp(1., 4.),
        })
    }
}

#[derive(Clone, Copy, PartialEq)]
#[cfg_attr(test, derive(Debug))]
pub struct Placement {
    pub generation: Option<[u8; 32]>,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub scale: f64,
}

/// A user gesture must already have selected and displayed the exact target.
type Progress<'a> = dyn FnMut(usize, Rect) -> Result<()> + Send + 'a;
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartAt {
    Workspace,
    Bot,
}

impl StartAt {
    pub fn index(self) -> usize {
        usize::from(self == Self::Bot)
    }
    pub fn validate(self, target: &NativeTarget, automatic: bool) -> Result<()> {
        if self == Self::Bot && (!target.navigation_hints || (automatic && !target.navigation_bot))
        {
            return Err("profileMismatch");
        }
        if automatic && !target.navigation {
            return Err("runtimeMissing");
        }
        Ok(())
    }

    fn authorize(
        self,
        spec: &DccCuaSurfaceAdapter,
        target: &NativeTarget,
        automatic: bool,
        args: &mut Value,
    ) -> Result<()> {
        self.validate(target, automatic)?;
        let single = self == Self::Bot && target.navigation_bot;
        let profile = if single {
            "wecom_workbench_robot_only"
        } else {
            spec.navigation_profile.ok_or("profileMismatch")?
        };
        args["navigation_profile"] = json!(profile);
        args["observation_mode"] = json!("semantic");
        args["allowed_methods"] = json!(["navigation_observe"]);
        args["allowed_actions"] = json!([]);
        if automatic {
            let action = if single {
                "navigation_click_bot"
            } else {
                "navigation_click"
            };
            args["allowed_methods"] = json!(["navigation_observe", "navigation_click"]);
            args["allowed_actions"] = json!([{"action":action,"input_kind":"navigation",
                "authorization_category":"navigation","secret_input":false}]);
        }
        Ok(())
    }
}

enum Operation<'a> {
    Focus(Option<Placement>, &'a AtomicBool),
    Locate(usize),
    Observe(StartAt, usize),
    Geometry(Placement),
    Follow(
        Placement,
        &'a AtomicBool,
        &'a mut (dyn FnMut(Option<Placement>) -> bool + Send),
    ),
    Navigate(StartAt, &'a AtomicBool, &'a mut Progress<'a>),
}

#[derive(Deserialize, Debug, Clone, Copy, PartialEq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

fn unique_rect(result: &Value) -> Option<Rect> {
    if result["ok"] != true
        || result["status"] != "unique"
        || result["coordinate_space"] != "physical_desktop_pixels"
    {
        return None;
    }
    valid_bounds(result)
}

fn valid_bounds(result: &Value) -> Option<Rect> {
    let rect: Rect = serde_json::from_value(result.get("bounds")?.clone()).ok()?;
    (rect.width > 0
        && rect.height > 0
        && rect.x.checked_add(rect.width).is_some()
        && rect.y.checked_add(rect.height).is_some())
    .then_some(rect)
}

enum Response {
    Activated(Placement),
    Point(Option<Rect>),
    Followed,
    Navigation(Navigation),
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Navigation {
    Manual(usize),
    Hint(usize, Rect),
    Dispatched,
    Uncertain(usize),
}

fn hint_rect(value: &Value) -> Option<Rect> {
    if value["ok"] != true
        || value["status"] != "hint_only"
        || value["click_allowed"] != false
        || !value["target_ref"].is_null()
        || value["coordinate_space"] != "physical_desktop_pixels"
    {
        return None;
    }
    valid_bounds(value)
}

fn reference(value: &Value) -> Option<(&str, Duration)> {
    unique_rect(value)?;
    if value["click_allowed"] != true {
        return None;
    }
    let token = value["target_ref"].as_str()?.trim();
    let ttl = value["ttl_ms"].as_u64()?.min(3000);
    if token.is_empty() || ttl == 0 {
        return None;
    }
    Some((token, Duration::from_millis(ttl)))
}

trait NavigationWire: Send {
    fn request(&mut self, args: Value) -> impl std::future::Future<Output = Result<Value>> + Send;

    async fn navigate(
        &mut self,
        id: &str,
        cancelled: &AtomicBool,
        point: &mut Progress<'_>,
    ) -> Result<Response> {
        self.navigate_from(id, StartAt::Workspace, cancelled, point)
            .await
    }

    async fn navigate_from(
        &mut self,
        id: &str,
        start: StartAt,
        cancelled: &AtomicBool,
        point: &mut Progress<'_>,
    ) -> Result<Response> {
        for index in start.index()..2 {
            if index == 1 && start == StartAt::Workspace {
                // Only one read of the destination is allowed after dispatch.
                // Give the host a moment to materialize its new navigation items.
                tokio::time::sleep(Duration::from_millis(650)).await;
            }
            if cancelled.load(Ordering::Acquire) {
                return Err("changed");
            }
            let observed = self
                .request(
                    json!({"task_id":id,"method":"navigation_observe","params":{"index":index}}),
                )
                .await;
            // The runtime issues the short-lived reference after matching. It
            // checks its own monotonic deadline and identity again on dispatch.
            let started = std::time::Instant::now();
            if let Err(code) = observed {
                if code != "unavailable" {
                    return Err(code);
                }
            }
            if let Some(rect) = observed.as_ref().ok().and_then(hint_rect) {
                return Ok(Response::Navigation(Navigation::Hint(index, rect)));
            }
            let Some((token, ttl)) = observed.as_ref().ok().and_then(reference) else {
                return Ok(Response::Navigation(Navigation::Manual(index)));
            };
            if cancelled.load(Ordering::Acquire) {
                return Err("changed");
            }
            let rect = observed
                .as_ref()
                .ok()
                .and_then(unique_rect)
                .ok_or("changed")?;
            point(index, rect)?;
            // Render a directional cue before the one authorized dispatch.
            tokio::time::sleep(Duration::from_millis(400)).await;
            if cancelled.load(Ordering::Acquire) {
                return Err("changed");
            }
            if started.elapsed() >= ttl {
                return Ok(Response::Navigation(Navigation::Manual(index)));
            }
            let result = self
                .request(json!({"task_id":id,"method":"navigation_click",
                "params":{"index":index,"target_ref":token}}))
                .await;
            if let Err(
                code @ ("interrupted" | "denied" | "protection" | "changed" | "navigationRefused"
                | "guideRefused" | "navigationTimeout" | "targetUnavailable"
                | "profileMismatch"),
            ) = result
            {
                return Err(code);
            }
            if !result.is_ok_and(|r| r["ok"] == true && r["status"] == "dispatched") {
                return Ok(Response::Navigation(Navigation::Uncertain(index)));
            }
        }
        Ok(Response::Navigation(Navigation::Dispatched))
    }
}

impl NavigationWire for Connection {
    async fn request(&mut self, args: Value) -> Result<Value> {
        self.call("dcc_cua_task_call", args).await
    }
}

impl Connection {
    async fn follow(
        &mut self,
        id: &str,
        target: &NativeTarget,
        initial: Placement,
        cancelled: &AtomicBool,
        update: &mut (dyn FnMut(Option<Placement>) -> bool + Send),
    ) -> Result<Response> {
        let mut initial = initial;
        while !cancelled.load(Ordering::Acquire) {
            let state = timeout(Duration::from_secs(2), self.state(id, target))
                .await
                .map_err(|_| "changed")??;
            if initial.generation.is_none() {
                if !state["native_instance"].is_object() {
                    return Err("changed");
                }
                initial.generation =
                    Some(Sha256::digest(state["native_instance"].to_string().as_bytes()).into());
            }
            let frame = frame(&state, initial)?;
            if cancelled.load(Ordering::Acquire) || !update(frame) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(160)).await;
        }
        Ok(Response::Followed)
    }
}

fn bounds(state: &Value) -> Result<[i32; 4]> {
    let key = if state["visible_bounds"].is_array() {
        "visible_bounds"
    } else {
        "bounds"
    };
    serde_json::from_value(state[key].clone()).map_err(|_| "changed")
}

fn validated_frame(state: &Value, mut initial: Placement) -> Result<Option<Placement>> {
    if initial.generation.is_none() && state["native_instance"].is_object() {
        initial.generation =
            Some(Sha256::digest(state["native_instance"].to_string().as_bytes()).into())
    }
    frame(state, initial)
}

/// Resolve the provider's visible bounds and native generation before requesting
/// an anchor. Inventory outer bounds are only suitable for the initial shell.
pub(super) async fn authoritative(
    spec: &DccCuaSurfaceAdapter,
    target: &NativeTarget,
    initial: Placement,
) -> Result<Placement> {
    match run(spec, target, Operation::Geometry(initial)).await? {
        Response::Activated(p) => Ok(p),
        _ => Err("changed"),
    }
}

fn frame(state: &Value, initial: Placement) -> Result<Option<Placement>> {
    let generation: [u8; 32] =
        Sha256::digest(state["native_instance"].to_string().as_bytes()).into();
    if !state["native_instance"].is_object() || Some(generation) != initial.generation {
        #[cfg(windows)]
        super::live::native_coach::diagnostics::record(
            super::live::native_coach::diagnostics::Stage::FrameGenerationChanged,
        );
        return Err("changed");
    }
    if state["minimized"] != false || state["foreground"] != true || state["visible"] != true {
        return Ok(None);
    }
    let [x, y, width, height] = bounds(state)?;
    if width <= 0 || height <= 0 {
        return Ok(None);
    }
    Ok(Some(Placement {
        x,
        y,
        width,
        height,
        generation: Some(generation),
        scale: state["dpi_scale"]
            .as_f64()
            .unwrap_or(initial.scale)
            .clamp(1., 4.),
    }))
}

pub async fn follow(
    spec: &DccCuaSurfaceAdapter,
    target: &NativeTarget,
    initial: Placement,
    cancelled: &AtomicBool,
    mut update: impl FnMut(Option<Placement>) -> bool + Send,
) -> Result<()> {
    run(
        spec,
        target,
        Operation::Follow(initial, cancelled, &mut update),
    )
    .await
    .map(|_| ())
}

pub async fn navigate(
    spec: &DccCuaSurfaceAdapter,
    target: &NativeTarget,
    cancelled: &AtomicBool,
    point: impl FnMut(usize, Rect) -> Result<()> + Send,
) -> Result<Navigation> {
    navigate_from(spec, target, StartAt::Workspace, cancelled, point).await
}

pub async fn navigate_from(
    spec: &DccCuaSurfaceAdapter,
    target: &NativeTarget,
    start: StartAt,
    cancelled: &AtomicBool,
    mut point: impl FnMut(usize, Rect) -> Result<()> + Send,
) -> Result<Navigation> {
    start.validate(target, true)?;
    match run(
        spec,
        target,
        Operation::Navigate(start, cancelled, &mut point),
    )
    .await?
    {
        Response::Navigation(outcome) => Ok(outcome),
        _ => Err("cua"),
    }
}

pub async fn enter(
    spec: &DccCuaSurfaceAdapter,
    target: &NativeTarget,
    direct: bool,
    cancelled: &AtomicBool,
) -> Result<Placement> {
    if direct && target.guide_target && target.foreground_at_discovery {
        // A direct launch can already have the intended host in front. A
        // changed foreground cancels this path instead of grabbing it back.
        let pid = target.pid.to_string();
        let hwnd = target.hwnd.to_string();
        let bytes = output(
            &target.provider.binary,
            &[
                "list",
                "--pid",
                &pid,
                "--window-id",
                &hwnd,
                "--via",
                "local",
            ],
        )
        .await?;
        if cancelled.load(Ordering::Acquire)
            || super::trusted_app::identity(target.pid, spec.install_relative)? != target.birth
        {
            return Err("changed");
        }
        let geometry = foreground_geometry(&choose_window(&bytes, spec)?, target)?;
        crate::startup_milestone("guide foreground confirmed");
        return Ok(geometry);
    }
    transfer(spec, target, None, cancelled).await
}

pub(super) async fn transfer(
    spec: &DccCuaSurfaceAdapter,
    target: &NativeTarget,
    prior: Option<Placement>,
    cancelled: &AtomicBool,
) -> Result<Placement> {
    match run(spec, target, Operation::Focus(prior, cancelled)).await? {
        Response::Activated(p) => Ok(p),
        _ => Err("cua"),
    }
}

pub async fn locate(
    spec: &DccCuaSurfaceAdapter,
    target: &NativeTarget,
    index: usize,
) -> Result<Option<Rect>> {
    locate_from(spec, target, StartAt::Workspace, index).await
}

pub async fn locate_from(
    spec: &DccCuaSurfaceAdapter,
    target: &NativeTarget,
    start: StartAt,
    index: usize,
) -> Result<Option<Rect>> {
    start.validate(target, false)?;
    if index < start.index() {
        return Err("profileMismatch");
    }
    if !target.guide_target {
        return Ok(None);
    }
    if index >= spec.targets.len() {
        return Err("changed");
    }
    let operation = if target.navigation && target.navigation_hints {
        Operation::Observe(start, index)
    } else {
        Operation::Locate(index)
    };
    match run(spec, target, operation).await? {
        Response::Point(rect) => Ok(rect),
        _ => Err("cua"),
    }
}

fn bound(grant: &Value, target: &NativeTarget) -> bool {
    grant["ok"] == true
        && grant["status"] == "started"
        && grant["provider"] == "dcc-cua"
        && grant["runtime_version"] == target.runtime
        && grant["target"]["process_id"] == target.pid
        && grant["target"]["window_handle"] == target.hwnd
}

async fn release(conn: &mut Connection, id: &str) -> Result<()> {
    let stopped = conn
        .call("stop_task", json!({"task_id":id}))
        .await
        .map_err(|_| "cleanup")?;
    if stopped["status"] != "stopped" || stopped["cleanup"]["success"] != true {
        return Err("cleanup");
    }
    Ok(())
}

async fn run(
    spec: &DccCuaSurfaceAdapter,
    target: &NativeTarget,
    operation: Operation<'_>,
) -> Result<Response> {
    let fixture = local_host(target);
    if fixture {
        if !matches!(operation, Operation::Follow(..) | Operation::Focus(..)) {
            return Err("wrong_window");
        }
    } else if super::trusted_app::identity(target.pid, spec.install_relative)? != target.birth {
        return Err("changed");
    }
    let mut session = target.provider.connection.lock().await;
    let mut conn = match session.take() {
        Some(conn) if conn.child.id().is_some() => conn,
        _ => Connection::new(target)?,
    };
    let mut args = json!({"surface":"window","application_label":spec.label,
        "target_process_id":target.pid,"target_window_handle":target.hwnd,"allowed_actions":[]});
    if fixture {
        args["application_label"] = json!("DCC Buddy fixture")
    }
    match operation {
        Operation::Focus(_, cancelled) => {
            if cancelled.load(Ordering::Acquire) {
                return Err("changed");
            }
            args["observation_mode"] = json!("pixels_only");
            args["allowed_methods"] = json!(["get_window_state", "change_window_state"]);
        }
        Operation::Locate(_) => {
            args["observation_mode"] = json!("semantic");
            args["allowed_methods"] = json!(["guide_target"]);
            args["guide_targets"] = json!(spec.targets);
        }
        Operation::Follow(..) | Operation::Geometry(_) => {
            args["observation_mode"] = json!("pixels_only");
            args["allowed_methods"] = json!(["get_window_state"]);
        }
        Operation::Observe(start, index) => {
            if index < start.index() {
                return Err("profileMismatch");
            }
            start.authorize(spec, target, false, &mut args)?;
        }
        Operation::Navigate(start, ..) => start.authorize(spec, target, true, &mut args)?,
    }
    crate::startup_milestone("guide grant requested");
    let grant = conn.call("start_task", args).await?;
    crate::startup_milestone("guide grant received");
    let id = grant["task_id"]
        .as_str()
        .filter(|id| !id.is_empty())
        .ok_or("protocol")?;
    let result = if bound(&grant, target) {
        match operation {
            Operation::Geometry(initial) => match conn.state(id, target).await {
                Ok(state) => validated_frame(&state, initial)
                    .and_then(|p| p.ok_or("focus"))
                    .map(Response::Activated),
                Err(e) => Err(e),
            },
            Operation::Follow(initial, cancelled, update) => {
                conn.follow(id, target, initial, cancelled, update).await
            }
            Operation::Navigate(StartAt::Workspace, cancelled, point) => {
                conn.navigate(id, cancelled, point).await
            }
            Operation::Navigate(StartAt::Bot, cancelled, point) => {
                conn.navigate_from(id, StartAt::Bot, cancelled, point).await
            }
            Operation::Focus(prior, cancelled) => conn
                .focus(id, target, prior, cancelled)
                .await
                .map(Response::Activated),
            Operation::Observe(_, index) => conn
                .call(
                    "dcc_cua_task_call",
                    json!({"task_id":id,"method":"navigation_observe","params":{"index":index}}),
                )
                .await
                .map(|data| Response::Point(hint_rect(&data).or_else(|| unique_rect(&data)))),
            Operation::Locate(index) => conn
                .call(
                    "dcc_cua_task_call",
                    json!({"task_id":id,
                "method":"guide_target","params":{"index":index}}),
                )
                .await
                .map(|data| Response::Point(unique_rect(&data))),
        }
    } else {
        Err("changed")
    };
    release(&mut conn, id).await?;
    if result.is_ok() {
        *session = Some(conn);
    }
    result
}

#[test]
fn tracking_requires_the_original_visible_foreground_generation() {
    let instance = json!({"hwnd":123,"pid":17,"created":100});
    let generation = Sha256::digest(instance.to_string().as_bytes()).into();
    let initial = Placement {
        x: 0,
        y: 0,
        width: 1300,
        height: 900,
        scale: 1.,
        generation: Some(generation),
    };
    let mut current = json!({"native_instance":instance,"foreground":true,"visible":true,"minimized":false,"bounds":[0,0,1300,900]});
    assert!(frame(&current, initial).unwrap() == Some(initial));
    for (key, hidden) in [
        ("minimized", true),
        ("foreground", false),
        ("visible", false),
    ] {
        current[key] = json!(hidden);
        assert!(frame(&current, initial).unwrap().is_none());
        current[key] = json!(!hidden);
        assert!(frame(&current, initial).unwrap() == Some(initial));
    }
    current["visible_bounds"] = json!([-1700, 20, 1540, 1120]);
    current["dpi_scale"] = json!(1.5);
    let moved = frame(&current, initial).unwrap().unwrap();
    assert_eq!(
        (moved.x, moved.y, moved.width, moved.height, moved.scale),
        (-1700, 20, 1540, 1120, 1.5)
    );
    current["native_instance"]["created"] = json!(101);
    assert!(frame(&current, initial).is_err());
}

#[test]
fn navigation_requires_unique_fresh_single_use_references() {
    let ok = json!({"ok":true,"status":"unique","coordinate_space":"physical_desktop_pixels",
        "bounds":{"x":-1200,"y":30,"width":90,"height":21},"click_allowed":true,"ttl_ms":700,"target_ref":"single-use"});
    assert_eq!(
        reference(&ok),
        Some(("single-use", Duration::from_millis(700)))
    );
    for (key, bad) in [
        ("ttl_ms", json!(0)),
        ("click_allowed", Value::Null),
        ("click_allowed", json!(false)),
        ("target_ref", json!(" ")),
        ("status", json!("missing")),
        ("status", json!("ambiguous")),
        ("bounds", Value::Null),
        ("ok", json!(false)),
    ] {
        let mut wrong = ok.clone();
        wrong[key] = bad;
        assert!(reference(&wrong).is_none())
    }
}

#[test]
fn discovery_excludes_helpers_and_refuses_ambiguous_windows() {
    let spec = DccCuaSurfaceAdapter {
        executable: "host.exe",
        install_relative: "Vendor/host.exe",
        class: "Main",
        label: "host",
        navigation_profile: None,
        targets: &[],
    };
    let row = json!({"app_name":"host.exe","class_name":"Main","pid":17,"window_id":123,
        "owner_window_id":0,"metadata_complete":true,"is_on_screen":true,"minimized":false});
    let mut other = row.clone();
    other["class_name"] = json!("Preview");
    assert_eq!(
        choose(json!([row, other]).to_string().as_bytes(), &spec),
        Ok((17, 123))
    );
    assert_eq!(
        choose(json!([row, row]).to_string().as_bytes(), &spec),
        Err("ambiguous")
    );
    assert_eq!(
        choose(json!([other]).to_string().as_bytes(), &spec),
        Err("tray")
    );
    assert_eq!(choose(b"[]", &spec), Err("notRunning"));
}

#[cfg(test)]
impl NativeTarget {
    pub(super) fn fixture() -> Self {
        Self {
            pid: 17,
            hwnd: 123,
            runtime: "test",
            guide_target: false,
            navigation: false,
            navigation_hints: false,
            navigation_bot: false,
            workbench_region: false,
            workbench_auto: false,
            workbench_probe: false,
            workbench_auto_consent: false,
            workbench_rail: false,
            workbench_panel: false,
            provider: Arc::new(Provider {
                binary: PathBuf::new(),
                local_route: true,
                _image: None,
                connection: tokio::sync::Mutex::new(None),
            }),
            birth: 1,
            foreground_at_discovery: false,
        }
    }
}

#[test]
fn hints_only_use_valid_unique_physical_rectangles() {
    let ok = json!({"ok":true,"status":"unique","coordinate_space":"physical_desktop_pixels","bounds":{"x":-230,"y":10,"width":70,"height":30}});
    assert_eq!(unique_rect(&ok).unwrap().x, -230);
    for (path, value) in [
        ("/bounds/width", json!(0)),
        ("/bounds/x", json!(i32::MAX)),
        ("/status", json!("ambiguous")),
        ("/coordinate_space", json!("logical")),
        ("/ok", json!(false)),
    ] {
        let mut copy = ok.clone();
        *copy.pointer_mut(path).unwrap() = value;
        assert!(unique_rect(&copy).is_none());
    }
}

#[cfg(windows)]
#[tokio::test]
#[ignore = "Explicit local preflight: installation and exact window metadata only"]
async fn verify_installed_surface_metadata() {
    let spec = DccCuaSurfaceAdapter {
        executable: "WXWork.exe",
        install_relative: "WXWork/WXWork.exe",
        class: "WeWorkWindow",
        label: "WeCom",
        navigation_profile: Some("wecom_workbench_robot"),
        targets: &[],
    };
    let target = discover(&spec).await.expect("metadata discovery");
    assert!(target.guide_target && target.provider.local_route);
    assert!(target.pid > 0 && target.hwnd > 0 && target.birth > 0);
    let next = discover(&spec).await.unwrap();
    assert_eq!(
        (target.pid, target.hwnd, target.birth),
        (next.pid, next.hwnd, next.birth)
    );
}

#[cfg(test)]
mod navigation_tests {
    use super::*;

    #[derive(Default)]
    struct Wire {
        calls: Vec<Value>,
        deny: Option<(usize, &'static str)>,
        hint: Option<usize>,
    }

    impl NavigationWire for Wire {
        async fn request(&mut self, args: Value) -> Result<Value> {
            let index = args["params"]["index"].as_u64().unwrap() as usize;
            let method = args["method"].as_str().unwrap();
            self.calls.push(args.clone());
            assert_eq!(args["task_id"], "scope");
            assert!(index < 2);
            let token = format!("reference-{index}");
            if self.deny == Some((index, method)) {
                return Err("unavailable");
            }
            if method == "navigation_observe" {
                assert_eq!(args["params"], json!({"index":index}));
                if self.hint == Some(index) {
                    return Ok(json!({"ok":true,"status":"hint_only","click_allowed":false,
                        "coordinate_space":"physical_desktop_pixels","bounds":{"x":-800,"y":40,"width":100,"height":30}}));
                }
                return Ok(
                    json!({"ok":true,"status":"unique","click_allowed":true,"target_ref":token,"ttl_ms":3000,
                    "coordinate_space":"physical_desktop_pixels","bounds":{"x":-900,"y":42,"width":100,"height":45}}),
                );
            }
            assert_eq!(method, "navigation_click");
            assert_eq!(args["params"], json!({"index":index,"target_ref":token}));
            Ok(json!({"ok":true,"status":"dispatched","verified":false}))
        }
    }

    #[test]
    fn continuation_has_separate_authority_and_never_downgrades_automatic_to_step_zero() {
        let spec = DccCuaSurfaceAdapter {
            executable: "host.exe",
            install_relative: "Host/host.exe",
            class: "Host",
            label: "Host",
            navigation_profile: Some("wecom_workbench_robot"),
            targets: &[],
        };
        let mut t = NativeTarget::fixture();
        let mut args = json!({});
        assert_eq!(
            StartAt::Bot.authorize(&spec, &t, false, &mut args),
            Err("profileMismatch")
        );
        t.navigation = true;
        t.navigation_hints = true;
        StartAt::Bot.authorize(&spec, &t, false, &mut args).unwrap();
        assert_eq!(
            args,
            json!({"navigation_profile":"wecom_workbench_robot","allowed_methods":["navigation_observe"],"allowed_actions":[],"observation_mode":"semantic"})
        );
        assert_eq!(
            StartAt::Bot.authorize(&spec, &t, true, &mut args),
            Err("profileMismatch")
        );
        t.navigation_bot = true;
        StartAt::Bot.authorize(&spec, &t, true, &mut args).unwrap();
        assert_eq!(args["navigation_profile"], "wecom_workbench_robot_only");
        assert_eq!(
            args["allowed_methods"],
            json!(["navigation_observe", "navigation_click"])
        );
        assert_eq!(
            args["allowed_actions"],
            json!([{"action":"navigation_click_bot","input_kind":"navigation","authorization_category":"navigation","secret_input":false}])
        );
        StartAt::Bot.authorize(&spec, &t, false, &mut args).unwrap();
        assert_eq!(args["navigation_profile"], "wecom_workbench_robot_only");
        assert_eq!(args["allowed_actions"], json!([]));
        assert_eq!(args["allowed_methods"], json!(["navigation_observe"]));
    }

    #[tokio::test]
    async fn bot_only_observation_cannot_address_the_workbench_index() {
        let mut t = NativeTarget::fixture();
        t.guide_target = true;
        t.navigation = true;
        t.navigation_hints = true;
        t.navigation_bot = true;
        let spec = DccCuaSurfaceAdapter {
            executable: "host.exe",
            install_relative: "Host/host.exe",
            class: "Host",
            label: "Host",
            navigation_profile: Some("wecom_workbench_robot"),
            targets: &[],
        };
        assert_eq!(
            locate_from(&spec, &t, StartAt::Bot, 0).await,
            Err("profileMismatch")
        );
    }

    #[tokio::test]
    async fn continuation_issues_at_most_one_bot_click_and_never_requests_index_zero() {
        for (hint, deny, count) in [
            (None, None, 2),
            (Some(1), None, 1),
            (None, Some((1, "navigation_observe")), 1),
            (None, Some((1, "navigation_click")), 2),
        ] {
            let mut wire = Wire {
                hint,
                deny,
                ..Wire::default()
            };
            let result = wire
                .navigate_from(
                    "scope",
                    StartAt::Bot,
                    &AtomicBool::new(false),
                    &mut |i, _| {
                        assert_eq!(i, 1);
                        Ok(())
                    },
                )
                .await
                .unwrap();
            assert_eq!(wire.calls.len(), count);
            assert!(wire.calls.iter().all(|call| call["params"]["index"] == 1));
            match (hint, deny) {
                (Some(_), _) => assert!(matches!(
                    result,
                    Response::Navigation(Navigation::Hint(1, _))
                )),
                (_, Some((1, "navigation_click"))) => assert!(matches!(
                    result,
                    Response::Navigation(Navigation::Uncertain(1))
                )),
                (_, Some(_)) => assert!(matches!(
                    result,
                    Response::Navigation(Navigation::Manual(1))
                )),
                _ => assert!(matches!(
                    result,
                    Response::Navigation(Navigation::Dispatched)
                )),
            }
        }
    }

    #[tokio::test]
    async fn second_hint_preserves_geometry_without_second_click() {
        let mut wire = Wire {
            hint: Some(1),
            ..Wire::default()
        };
        let mut clicked = Vec::new();
        let result = wire
            .navigate("scope", &AtomicBool::new(false), &mut |index, _| {
                clicked.push(index);
                Ok(())
            })
            .await;
        assert!(matches!(
            result,
            Ok(Response::Navigation(Navigation::Hint(
                1,
                Rect { x: -800, .. }
            )))
        ));
        assert_eq!(clicked, [0]);
        assert_eq!(wire.calls.len(), 3);
        assert_eq!(wire.calls.last().unwrap()["method"], "navigation_observe");
    }

    #[tokio::test]
    async fn points_at_each_unique_target_and_stops_after_the_second_delivery() {
        let mut wire = Wire::default();
        let mut visible = vec![];
        let result = wire
            .navigate("scope", &AtomicBool::new(false), &mut |index, rect| {
                visible.push((index, rect.x));
                Ok(())
            })
            .await;
        assert!(matches!(
            result,
            Ok(Response::Navigation(Navigation::Dispatched))
        ));
        assert_eq!(visible, [(0, -900), (1, -900)]);
        assert_eq!(wire.calls.len(), 4);
    }

    #[tokio::test]
    async fn cancellation_or_refusal_cannot_dispatch_or_replay_input() {
        let mut wire = Wire::default();
        let cancelled = AtomicBool::new(false);
        let result = wire
            .navigate("scope", &cancelled, &mut |_, _| {
                cancelled.store(true, Ordering::Release);
                Ok(())
            })
            .await;
        assert!(matches!(result, Err("changed")));
        assert_eq!(wire.calls.len(), 1);
        for (index, method, outcome, expected) in [
            (0, "navigation_observe", Navigation::Manual(0), 1),
            (0, "navigation_click", Navigation::Uncertain(0), 2),
            (1, "navigation_observe", Navigation::Manual(1), 3),
            (1, "navigation_click", Navigation::Uncertain(1), 4),
        ] {
            let mut wire = Wire {
                deny: Some((index, method)),
                ..Wire::default()
            };
            let response = wire
                .navigate("scope", &AtomicBool::new(false), &mut |_, _| Ok(()))
                .await;
            assert!(matches!(response,Ok(Response::Navigation(n)) if n==outcome));
            assert_eq!(wire.calls.len(), expected);
        }
    }
}

#[test]
fn advisory_geometry_can_never_authorize_input() {
    let mut v = json!({"ok":true,"status":"hint_only","click_allowed":false,"coordinate_space":"physical_desktop_pixels","bounds":{"x":40,"y":10,"width":60,"height":18}});
    assert!(hint_rect(&v).is_some());
    v["ok"] = json!(false);
    assert!(hint_rect(&v).is_none());
    v["ok"] = json!(true);
    assert!(reference(&v).is_none());
    v["target_ref"] = json!("unexpected");
    v["ttl_ms"] = json!(3000);
    assert!(hint_rect(&v).is_none());
    v["status"] = json!("unique");
    assert!(reference(&v).is_none());
}

#[cfg(test)]
mod geometry_regression {
    use super::*;
    #[test]
    fn first_anchor_uses_provider_visible_bounds_and_detects_later_moves() {
        let outer = Placement {
            x: -1948,
            y: -8,
            width: 1936,
            height: 1096,
            scale: 1.5,
            generation: None,
        };
        let mut state = json!({"native_instance":{"serial":1},"foreground":true,"visible":true,"minimized":false,
            "bounds":[-1948,-8,1936,1096],"visible_bounds":[-1940,0,1920,1080],"dpi_scale":1.5});
        let actual = validated_frame(&state, outer).unwrap().unwrap();
        assert_eq!(actual.x, -1940);
        assert!(actual.generation.is_some());
        assert!(frame(&state, actual).unwrap() == Some(actual));
        state["visible_bounds"][0] = json!(-1932);
        assert!(frame(&state, actual).unwrap() != Some(actual));
        state["native_instance"]["serial"] = json!(2);
        assert!(validated_frame(&state, actual).is_err());
    }
}
