use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use sidecarkit::AtomicBinarySwap;
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_shell::ShellExt;

use crate::sidecar::BuddySidecarManager;

mod catalog;

const SIDECAR_PINS: &str = include_str!("../../config/sidecars.json");
const RELEASE_CHECK_TIMEOUT: Duration = Duration::from_secs(6);
const RELEASE_DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(120);
const VERSION_PROBE_TIMEOUT: Duration = Duration::from_secs(4);
const CLI_UPGRADE_TIMEOUT: Duration = Duration::from_secs(120);
const USER_AGENT: &str = "dcc-mcp-desktop-updater/1.0";

static UPGRADE_SERIALIZER: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();

fn upgrade_lock() -> &'static tokio::sync::Mutex<()> {
    UPGRADE_SERIALIZER.get_or_init(|| tokio::sync::Mutex::new(()))
}

#[derive(Debug, Clone, Serialize)]
pub struct RuntimeUpdateStatus {
    pub component: String,
    pub installed_version: Option<String>,
    pub latest_version: Option<String>,
    pub update_available: bool,
    pub installed_path: Option<String>,
    pub release_url: Option<String>,
    pub status: String,
    pub update_supported: bool,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ComponentVersionStatus {
    pub id: String,
    pub label: String,
    pub repo: Option<String>,
    pub version: Option<String>,
    pub path: Option<String>,
    pub status: String,
    pub managed_by: String,
    pub update_supported: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct EcosystemComponentCheck {
    pub id: String,
    pub repo: String,
    pub installed_version: Option<String>,
    pub latest_version: Option<String>,
    pub installed_path: Option<String>,
    pub managed_by: String,
    pub update_available: bool,
    pub release_url: Option<String>,
    pub status: String,
    pub error: Option<String>,
    pub publication_note: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct EcosystemUpdateCheckReport {
    pub channel: String,
    pub checked_at: String,
    pub components: Vec<EcosystemComponentCheck>,
    pub errors: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ComponentUpgradeReport {
    pub ok: bool,
    pub component_id: String,
    pub executed: bool,
    pub upgraded: bool,
    pub previous_version: Option<String>,
    pub installed_version: Option<String>,
    pub latest_version: Option<String>,
    pub installed_path: Option<String>,
    pub restart_required: bool,
    pub restarted: bool,
    pub message: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone)]
struct ProbedBinary {
    version: Option<String>,
    path: Option<PathBuf>,
    managed_by: String,
    status: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ReleaseRef {
    version: String,
    tag: String,
    release_url: String,
    checksums: Vec<String>,
    pending: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum SemverPreId {
    Numeric(u64),
    AlphaNumeric(String),
}

impl Ord for SemverPreId {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        match (self, other) {
            (Self::Numeric(a), Self::Numeric(b)) => a.cmp(b),
            (Self::Numeric(_), Self::AlphaNumeric(_)) => std::cmp::Ordering::Less,
            (Self::AlphaNumeric(_), Self::Numeric(_)) => std::cmp::Ordering::Greater,
            (Self::AlphaNumeric(a), Self::AlphaNumeric(b)) => a.cmp(b),
        }
    }
}

impl PartialOrd for SemverPreId {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ParsedSemver {
    major: u64,
    minor: u64,
    patch: u64,
    pre: Vec<SemverPreId>,
}

impl Ord for ParsedSemver {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        (self.major, self.minor, self.patch)
            .cmp(&(other.major, other.minor, other.patch))
            .then_with(|| match (self.pre.is_empty(), other.pre.is_empty()) {
                (true, true) => std::cmp::Ordering::Equal,
                (true, false) => std::cmp::Ordering::Greater,
                (false, true) => std::cmp::Ordering::Less,
                (false, false) => self.pre.cmp(&other.pre),
            })
    }
}

impl PartialOrd for ParsedSemver {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}

pub(crate) fn normalize_component_id(raw: &str) -> &str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "dcc-mcp" | "cli" | "dccmcp" | "dcc-mcp-cli" => "dcc-mcp",
        "dcc-cua" | "cua" => "dcc-cua",
        "agent-buddy" | "dcc-buddy" | "agent-buddy-daemon" | "dcc-buddy-daemon" => "agent-buddy",
        "cuemesh" | "cuemesh-kernel" => "cuemesh",
        "server" | "dcc-mcp-server" | "core" => "server",
        "dcc-mcp-desktop" | "desktop" => "dcc-mcp-desktop",
        _ => raw.trim(),
    }
}

fn repo_for_component(component_id: &str) -> Option<&'static str> {
    match normalize_component_id(component_id) {
        "dcc-mcp" => Some("dcc-mcp/dcc-mcp-cli"),
        "dcc-cua" => Some("dcc-mcp/dcc-cua"),
        "agent-buddy" => Some("dcc-mcp/agent-buddy"),
        "cuemesh" => Some("dcc-mcp/cuemesh"),
        "server" => Some("dcc-mcp/dcc-mcp-core"),
        "dcc-mcp-desktop" => Some("dcc-mcp/dcc-mcp-desktop"),
        _ => None,
    }
}

fn parse_semver(version: &str) -> Option<ParsedSemver> {
    let trimmed = version
        .trim()
        .trim_matches(|c: char| matches!(c, '(' | ')' | ',' | ';'))
        .trim_start_matches('v');
    let without_build = trimmed.split('+').next()?;
    let (core, pre_str) = match without_build.split_once('-') {
        Some((core, pre)) => (core, Some(pre)),
        None => (without_build, None),
    };
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next()?.parse::<u64>().ok()?;
    let patch = parts.next()?.parse::<u64>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    let pre = match pre_str {
        Some("") => return None,
        Some(raw) => raw
            .split('.')
            .map(|id| {
                if id.is_empty() {
                    return None;
                }
                if id.bytes().all(|b| b.is_ascii_digit()) {
                    id.parse::<u64>().ok().map(SemverPreId::Numeric)
                } else if id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
                    Some(SemverPreId::AlphaNumeric(id.to_string()))
                } else {
                    None
                }
            })
            .collect::<Option<Vec<_>>>()?,
        None => Vec::new(),
    };
    Some(ParsedSemver {
        major,
        minor,
        patch,
        pre,
    })
}

pub(crate) fn extract_semver(output: &str) -> Option<String> {
    for line in output.lines().map(str::trim).filter(|l| !l.is_empty()) {
        for token in line.split_whitespace() {
            let cleaned = token
                .trim_matches(|c: char| matches!(c, '(' | ')' | ',' | ';'))
                .trim_start_matches('v');
            if parse_semver(cleaned).is_some() {
                return Some(cleaned.to_string());
            }
        }
    }
    None
}

pub(crate) fn is_newer_semver(installed: Option<&str>, latest: Option<&str>) -> bool {
    let (Some(inst), Some(lat)) = (installed, latest) else {
        return false;
    };
    match (parse_semver(inst), parse_semver(lat)) {
        (Some(a), Some(b)) => b > a,
        _ => false,
    }
}

fn exe_file_name(stem: &str) -> String {
    if cfg!(windows) && !stem.ends_with(".exe") {
        format!("{stem}.exe")
    } else {
        stem.to_string()
    }
}

pub(crate) fn canonical_user_bin_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
            return Some(PathBuf::from(local_app_data).join("dcc-mcp").join("bin"));
        }
    }
    if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
        return Some(PathBuf::from(home).join(".dcc-mcp").join("bin"));
    }
    None
}

pub(crate) fn user_bin_candidates(names: &[&str]) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(primary) = canonical_user_bin_dir() {
        dirs.push(primary);
    }
    if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
        let home_dir = PathBuf::from(home);
        for extra in [
            home_dir.join(".dcc-mcp").join("bin"),
            home_dir.join(".local").join("bin"),
            home_dir.join(".cuemesh-superagent").join("bin"),
        ] {
            if !dirs.contains(&extra) {
                dirs.push(extra);
            }
        }
    }
    let mut out = Vec::new();
    for dir in dirs {
        for name in names {
            out.push(dir.join(exe_file_name(name)));
        }
    }
    out
}

fn candidate_binary_paths(names: &[&str]) -> Vec<(PathBuf, &'static str)> {
    let mut candidates: Vec<(PathBuf, &'static str)> = Vec::new();
    let mut seen = std::collections::HashSet::new();

    let mut push_dir = |dir: PathBuf, source: &'static str| {
        for name in names {
            let path = dir.join(exe_file_name(name));
            if seen.insert(path.clone()) {
                candidates.push((path, source));
            }
        }
    };

    if let Some(primary) = canonical_user_bin_dir() {
        push_dir(primary, "User bin (~/.dcc-mcp/bin)");
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            push_dir(dir.to_path_buf(), "DCC Buddy sidecar");
            if dir.ends_with("deps") {
                if let Some(parent) = dir.parent() {
                    push_dir(parent.to_path_buf(), "DCC Buddy sidecar");
                }
            }
        }
    }
    if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
        let home_dir = PathBuf::from(home);
        push_dir(
            home_dir.join(".dcc-mcp").join("bin"),
            "User bin (~/.dcc-mcp/bin)",
        );
        push_dir(
            home_dir.join(".cuemesh-superagent").join("bin"),
            "CueMesh runtime binary",
        );
        push_dir(home_dir.join(".local").join("bin"), "User local bin");
        push_dir(home_dir.join(".cargo").join("bin"), "Cargo bin");
    }
    if let Some(path_os) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_os) {
            push_dir(dir, "PATH installation");
        }
    }
    candidates
}

fn hide_console_window(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    #[cfg(not(windows))]
    {
        let _ = cmd;
    }
}

fn run_command_bounded(
    bin: &Path,
    args: &[&str],
    timeout: Duration,
    extra_env: &[(&str, &str)],
) -> Result<(bool, String, String), String> {
    let mut cmd = Command::new(bin);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for (k, v) in extra_env {
        cmd.env(k, v);
    }
    hide_console_window(&mut cmd);
    let mut child = cmd
        .spawn()
        .map_err(|err| format!("failed to spawn {}: {err}", bin.display()))?;

    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let stdout_reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut s) = stdout_pipe {
            let _ = std::io::Read::read_to_end(&mut s, &mut buf);
        }
        buf
    });
    let stderr_reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut s) = stderr_pipe {
            let _ = std::io::Read::read_to_end(&mut s, &mut buf);
        }
        buf
    });

    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    break None;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            Err(err) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("wait failed for {}: {err}", bin.display()));
            }
        }
    };

    let stdout_bytes = stdout_reader.join().unwrap_or_default();
    let stderr_bytes = stderr_reader.join().unwrap_or_default();
    let Some(exit_status) = status else {
        return Err(format!(
            "timed out after {}s running {}",
            timeout.as_secs(),
            bin.display()
        ));
    };
    Ok((
        exit_status.success(),
        String::from_utf8_lossy(&stdout_bytes).into_owned(),
        String::from_utf8_lossy(&stderr_bytes).into_owned(),
    ))
}

pub(crate) fn probe_binary_version_bounded(path: &Path) -> Option<String> {
    if !path.is_file() {
        return None;
    }
    let (ok, stdout, _) = run_command_bounded(
        path,
        &["--version"],
        VERSION_PROBE_TIMEOUT,
        &[
            ("DCC_MCP_DISABLE_UPDATE_CHECK", "1"),
            ("DCC_CUA_NO_UPDATE_CHECK", "1"),
            ("DCC_MCP_CLI_AUTO_UPDATE", "false"),
        ],
    )
    .ok()?;
    if !ok {
        return None;
    }
    extract_semver(&stdout)
}

fn probe_binary_version_sync(path: &Path) -> Option<String> {
    probe_binary_version_bounded(path)
}

fn probe_best_on_disk(names: &[&str]) -> Option<ProbedBinary> {
    let mut best: Option<ProbedBinary> = None;
    for (path, source) in candidate_binary_paths(names) {
        let Some(ver) = probe_binary_version_sync(&path) else {
            continue;
        };
        let replace = match best.as_ref() {
            None => true,
            Some(current) => is_newer_semver(current.version.as_deref(), Some(&ver)),
        };
        if replace {
            best = Some(ProbedBinary {
                version: Some(ver),
                path: Some(path),
                managed_by: source.to_string(),
                status: "installed".to_string(),
            });
        }
    }
    best
}

async fn probe_sidecar_fallback<R: Runtime>(
    app: &AppHandle<R>,
    sidecar_name: &str,
) -> Option<ProbedBinary> {
    let output = app
        .shell()
        .sidecar(sidecar_name)
        .ok()?
        .args(["--version"])
        .output()
        .await
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let ver = extract_semver(&String::from_utf8_lossy(&output.stdout))?;
    let exe_path = std::env::current_exe().ok().and_then(|exe| {
        let candidate = exe.parent()?.join(exe_file_name(sidecar_name));
        candidate.is_file().then_some(candidate)
    });
    Some(ProbedBinary {
        version: Some(ver),
        path: exe_path,
        managed_by: "DCC Buddy bundled sidecar".to_string(),
        status: "installed".to_string(),
    })
}

async fn probe_best_component_binary<R: Runtime>(
    app: &AppHandle<R>,
    names: &[&str],
    sidecar_name: Option<&str>,
) -> ProbedBinary {
    let disk_names: Vec<String> = names.iter().map(|s| (*s).to_string()).collect();
    let disk = tauri::async_runtime::spawn_blocking(move || {
        let refs: Vec<&str> = disk_names.iter().map(String::as_str).collect();
        probe_best_on_disk(&refs)
    })
    .await
    .ok()
    .flatten();

    // The normal on-disk search already includes the bundled executable.
    // Use the shell fallback only when the installation layout hides it.
    let bundled = match sidecar_name {
        Some(name)
            if std::env::current_exe()
                .ok()
                .and_then(|p| p.parent().map(|d| d.join(exe_file_name(name))))
                .is_none_or(|path| !path.is_file()) =>
        {
            tokio::time::timeout(VERSION_PROBE_TIMEOUT, probe_sidecar_fallback(app, name))
                .await
                .ok()
                .flatten()
        }
        _ => None,
    };

    match (disk, bundled) {
        (Some(d), Some(b)) => {
            if is_newer_semver(d.version.as_deref(), b.version.as_deref()) {
                b
            } else {
                d
            }
        }
        (Some(d), None) => d,
        (None, Some(b)) => b,
        (None, None) => ProbedBinary {
            version: None,
            path: None,
            managed_by: "Not installed".to_string(),
            status: "missing".to_string(),
        },
    }
}

async fn probe_cuemesh_installation() -> ProbedBinary {
    let embedded_ver = crate::cuemesh_host::CUEMESH_EMBEDDED_VERSION.to_string();
    let embedded_path = std::env::current_exe().ok();
    let disk = tauri::async_runtime::spawn_blocking(|| probe_best_on_disk(&["cuemesh"]))
        .await
        .ok()
        .flatten();
    match disk {
        Some(found) => {
            if is_newer_semver(found.version.as_deref(), Some(&embedded_ver)) {
                ProbedBinary {
                    version: Some(embedded_ver),
                    path: embedded_path,
                    managed_by: "Embedded CueMesh Runtime (in-process)".to_string(),
                    status: "ready".to_string(),
                }
            } else {
                ProbedBinary {
                    version: found.version,
                    path: found.path,
                    managed_by: format!("Standalone CueMesh CLI · embedded kernel v{embedded_ver}"),
                    status: "installed".to_string(),
                }
            }
        }
        None => ProbedBinary {
            version: Some(embedded_ver),
            path: embedded_path,
            managed_by: "Embedded CueMesh Runtime (in-process)".to_string(),
            status: "ready".to_string(),
        },
    }
}

pub async fn component_versions<R: Runtime>(app: &AppHandle<R>) -> Vec<ComponentVersionStatus> {
    let (server, cli, buddy, cua, cuemesh) = tokio::join!(
        probe_best_component_binary(app, &["dcc-mcp-server"], Some("dcc-mcp-server")),
        probe_best_component_binary(app, &["dccmcp"], Some(crate::sidecar::CLI_SIDECAR)),
        probe_best_component_binary(
            app,
            &["agent-buddy-daemon", "dcc-buddy-daemon"],
            Some(crate::sidecar::BUDDY_SIDECAR),
        ),
        probe_best_component_binary(app, &["dcc-cua"], Some("dcc-cua")),
        probe_cuemesh_installation(),
    );

    let core_release = pinned_release_tag("dcc-mcp-server");
    let embedded_sdk_version = dcc_mcp_gateway::GatewayConfig::default().server_version;

    vec![
        ComponentVersionStatus {
            id: "desktop".to_string(),
            label: "DCC Buddy".to_string(),
            repo: Some("dcc-mcp/dcc-mcp-desktop".to_string()),
            version: Some(env!("CARGO_PKG_VERSION").to_string()),
            path: std::env::current_exe()
                .ok()
                .map(|path| path.to_string_lossy().into_owned()),
            status: "installed".to_string(),
            managed_by: "DCC Buddy updater".to_string(),
            update_supported: true,
        },
        ComponentVersionStatus {
            id: "sdk".to_string(),
            label: "dcc-mcp-sdk (in-process)".to_string(),
            repo: Some("dcc-mcp/dcc-mcp-core".to_string()),
            version: Some(embedded_sdk_version),
            path: None,
            status: "ready".to_string(),
            managed_by: "Embedded Rust SDK".to_string(),
            update_supported: false,
        },
        ComponentVersionStatus {
            id: "server".to_string(),
            label: "dcc-mcp Server".to_string(),
            repo: Some("dcc-mcp/dcc-mcp-core".to_string()),
            version: server.version,
            path: server.path.map(|p| p.to_string_lossy().into_owned()),
            status: server.status,
            managed_by: server.managed_by,
            update_supported: true,
        },
        ComponentVersionStatus {
            id: "cli".to_string(),
            label: "dccmcp CLI".to_string(),
            repo: Some("dcc-mcp/dcc-mcp-cli".to_string()),
            version: cli.version,
            path: cli.path.map(|p| p.to_string_lossy().into_owned()),
            status: cli.status,
            managed_by: cli.managed_by,
            update_supported: true,
        },
        ComponentVersionStatus {
            id: "agent-buddy-daemon".to_string(),
            label: "Agent Buddy".to_string(),
            repo: Some("dcc-mcp/agent-buddy".to_string()),
            version: buddy.version,
            path: buddy.path.map(|p| p.to_string_lossy().into_owned()),
            status: buddy.status,
            managed_by: buddy.managed_by,
            update_supported: true,
        },
        ComponentVersionStatus {
            id: "dcc-cua".to_string(),
            label: "DCC-CUA".to_string(),
            repo: Some("dcc-mcp/dcc-cua".to_string()),
            version: cua.version,
            path: cua.path.map(|p| p.to_string_lossy().into_owned()),
            status: cua.status,
            managed_by: cua.managed_by,
            update_supported: true,
        },
        ComponentVersionStatus {
            id: "cuemesh".to_string(),
            label: "CueMesh Kernel".to_string(),
            repo: Some("dcc-mcp/cuemesh".to_string()),
            version: cuemesh.version,
            path: cuemesh.path.map(|p| p.to_string_lossy().into_owned()),
            status: cuemesh.status,
            managed_by: cuemesh.managed_by,
            update_supported: true,
        },
        ComponentVersionStatus {
            id: "core".to_string(),
            label: "dcc-mcp-core release".to_string(),
            repo: Some("dcc-mcp/dcc-mcp-core".to_string()),
            status: if core_release.is_some() {
                "pinned"
            } else {
                "unknown"
            }
            .to_string(),
            version: core_release,
            path: None,
            managed_by: "config/sidecars.json".to_string(),
            update_supported: false,
        },
    ]
}

fn pinned_release_tag(binary: &str) -> Option<String> {
    let pins: Value = serde_json::from_str(SIDECAR_PINS).ok()?;
    let tag = pins["binaries"]
        .as_array()?
        .iter()
        .find(|entry| entry["name"] == binary)?["releaseTag"]
        .as_str()?;
    Some(tag.trim_start_matches('v').to_string())
}

fn parse_official_release_redirect(
    repo: &str,
    location: &str,
    allow_prerelease: bool,
) -> Result<ReleaseRef, String> {
    let expected_https = format!("https://github.com/{repo}/releases/tag/");
    let expected_path = format!("/{repo}/releases/tag/");
    let raw_tag = location
        .trim()
        .strip_prefix(&expected_https)
        .or_else(|| location.trim().strip_prefix(&expected_path))
        .ok_or_else(|| format!("unexpected redirect location for {repo}: {location}"))?;
    let tag = raw_tag
        .split(['?', '#'])
        .next()
        .unwrap_or("")
        .trim_end_matches('/');
    if tag.is_empty() || tag.contains('/') {
        return Err(format!("invalid release tag in redirect for {repo}: {tag}"));
    }
    let clean = tag.trim_start_matches('v');
    let parsed =
        parse_semver(clean).ok_or_else(|| format!("non-semver release tag for {repo}: {tag}"))?;
    if !allow_prerelease && !parsed.pre.is_empty() {
        return Err(format!(
            "stable channel rejected prerelease tag for {repo}: {tag}"
        ));
    }
    Ok(ReleaseRef {
        version: clean.to_string(),
        tag: tag.to_string(),
        release_url: format!("https://github.com/{repo}/releases/tag/{tag}"),
        checksums: Vec::new(),
        pending: None,
    })
}

async fn check_component<R: Runtime>(
    app: &AppHandle<R>,
    id: &str,
    channel: &str,
    progress: Option<&tauri::ipc::Channel<EcosystemComponentCheck>>,
) -> EcosystemComponentCheck {
    let probe = async {
        match id {
            "dcc-mcp" => {
                probe_best_component_binary(app, &["dccmcp"], Some(crate::sidecar::CLI_SIDECAR))
                    .await
            }
            "dcc-cua" => probe_best_component_binary(app, &["dcc-cua"], Some("dcc-cua")).await,
            "agent-buddy" => {
                probe_best_component_binary(
                    app,
                    &["agent-buddy-daemon", "dcc-buddy-daemon"],
                    Some(crate::sidecar::BUDDY_SIDECAR),
                )
                .await
            }
            "cuemesh" => probe_cuemesh_installation().await,
            _ => unreachable!(),
        }
    };
    let (local, remote) = tokio::join!(
        tokio::time::timeout(RELEASE_CHECK_TIMEOUT, probe),
        catalog::resolve(id, channel),
    );
    let (probed, release) = match local {
        Ok(p) => {
            let release = remote.and_then(|r| r.for_installed(p.version.as_deref()));
            (p, release)
        }
        Err(_) => (
            ProbedBinary {
                version: None,
                path: None,
                managed_by: String::new(),
                status: "unknown".into(),
            },
            Err(format!(
                "Local version probe timed out for {id}. Retry the check."
            )),
        ),
    };
    let (latest_version, release_url, error, publication_note) = match release {
        Ok(release) => (
            Some(release.version),
            Some(release.release_url),
            None,
            release.pending,
        ),
        Err(error) => (None, None, Some(error), None),
    };
    let update_available = is_newer_semver(probed.version.as_deref(), latest_version.as_deref());
    let status = if error.is_some() {
        "check_failed"
    } else if update_available {
        "update_available"
    } else if probed.version.is_some() {
        "up_to_date"
    } else {
        "not_installed"
    };
    let result = EcosystemComponentCheck {
        id: id.into(),
        repo: repo_for_component(id).unwrap_or_default().into(),
        installed_version: probed.version,
        latest_version,
        installed_path: probed.path.map(|p| p.to_string_lossy().into_owned()),
        managed_by: probed.managed_by,
        update_available,
        release_url,
        status: status.into(),
        error,
        publication_note,
    };
    if let Some(progress) = progress {
        let _ = progress.send(result.clone());
    }
    result
}

pub async fn check_ecosystem_updates<R: Runtime>(
    app: &AppHandle<R>,
    channel: Option<String>,
    on_component: Option<tauri::ipc::Channel<EcosystemComponentCheck>>,
) -> EcosystemUpdateCheckReport {
    let channel = if channel.as_deref() == Some("nightly") {
        "nightly"
    } else {
        "stable"
    };
    // The signed desktop updater owns the desktop feed, including bridge policy.
    let progress = on_component.as_ref();
    let (cli, cua, buddy, cue) = tokio::join!(
        check_component(app, "dcc-mcp", channel, progress),
        check_component(app, "dcc-cua", channel, progress),
        check_component(app, "agent-buddy", channel, progress),
        check_component(app, "cuemesh", channel, progress),
    );
    let components = vec![cli, cua, buddy, cue];
    let errors = components
        .iter()
        .filter_map(|row| row.error.clone().map(|error| (row.id.clone(), error)))
        .collect();
    EcosystemUpdateCheckReport {
        channel: channel.into(),
        checked_at: chrono::Utc::now().to_rfc3339(),
        components,
        errors,
    }
}

fn parse_sha256_sidecar(text: &str) -> Option<String> {
    let token = text
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())?
        .split_whitespace()
        .next()?
        .trim()
        .trim_start_matches("sha256:");
    if token.len() == 64 && token.bytes().all(|b| b.is_ascii_hexdigit()) {
        Some(token.to_ascii_lowercase())
    } else {
        None
    }
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

fn build_download_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .https_only(true)
        .timeout(RELEASE_DOWNLOAD_TIMEOUT)
        .user_agent(USER_AGENT)
        .build()
        .map_err(|err| format!("failed to build download HTTP client: {err}"))
}

const CHECKSUM_MANIFESTS: &[&str] = &[
    "SHA256SUMS",
    "SHA256SUMS.txt",
    "checksums.txt",
    #[cfg(target_os = "macos")]
    "dcc-mcp-core-release-checksums-macos-universal2.txt",
    #[cfg(windows)]
    "dcc-mcp-core-release-checksums-windows-x86_64.txt",
    #[cfg(target_os = "linux")]
    "dcc-mcp-core-release-checksums-linux-x86_64.txt",
];

fn parse_checksum_for_asset(text: &str, asset_name: &str, dedicated: bool) -> Option<String> {
    text.lines().find_map(|line| {
        let mut parts = line.split_whitespace();
        let digest = parts.next()?;
        match parts.next() {
            Some(name) if name.trim_start_matches('*') == asset_name => {
                parse_sha256_sidecar(digest)
            }
            None if dedicated => parse_sha256_sidecar(digest),
            _ => None,
        }
    })
}

async fn download_verified_asset(
    repo: &str,
    release: &ReleaseRef,
    asset_name: &str,
) -> Result<(Vec<u8>, String), String> {
    let client = build_download_client()?;
    let base = format!(
        "https://github.com/{repo}/releases/download/{}",
        release.tag
    );
    download_from(&client, &base, &release.checksums, asset_name).await
}

async fn download_from(
    client: &reqwest::Client,
    base: &str,
    checksums: &[String],
    asset_name: &str,
) -> Result<(Vec<u8>, String), String> {
    let mut expected_sha = None;
    for checksum in checksums {
        let sha_url = format!("{base}/{checksum}");
        let body = catalog::get(client, &sha_url, "Checksum download", checksum)
            .await?
            .text()
            .await
            .map_err(|_| format!("Cannot read {checksum}. Retry the download."))?;
        let dedicated = *checksum == format!("{asset_name}.sha256");
        expected_sha = parse_checksum_for_asset(&body, asset_name, dedicated);
        if expected_sha.is_some() || dedicated {
            // Never bypass a malformed dedicated checksum or a digest mismatch.
            break;
        }
    }
    let expected_sha =
        expected_sha.ok_or_else(|| format!("Missing or invalid SHA-256 for {asset_name}"))?;
    let asset_url = format!("{base}/{asset_name}");
    let bytes = catalog::get(client, &asset_url, "Package download", asset_name)
        .await?
        .bytes()
        .await
        .map_err(|_| format!("Cannot read {asset_name}. Retry the download."))?
        .to_vec();

    let actual_sha = sha256_hex(&bytes);
    if actual_sha != expected_sha {
        return Err(format!(
            "SHA-256 mismatch for {asset_name}: expected {expected_sha}, got {actual_sha}"
        ));
    }
    Ok((bytes, actual_sha))
}

#[cfg(windows)]
fn extract_member_from_zip(archive_bytes: &[u8], member_name: &str) -> Result<Vec<u8>, String> {
    use std::io::{Cursor, Read};
    let mut archive = zip::ZipArchive::new(Cursor::new(archive_bytes))
        .map_err(|err| format!("invalid zip archive: {err}"))?;
    for idx in 0..archive.len() {
        let mut entry = archive
            .by_index(idx)
            .map_err(|err| format!("failed reading zip entry {idx}: {err}"))?;
        if entry.is_dir() {
            continue;
        }
        let Some(enclosed) = entry.enclosed_name() else {
            continue;
        };
        let matches = enclosed
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.eq_ignore_ascii_case(member_name));
        if matches {
            let mut out = Vec::with_capacity(entry.size() as usize);
            entry
                .read_to_end(&mut out)
                .map_err(|err| format!("failed extracting {member_name}: {err}"))?;
            return Ok(out);
        }
    }
    Err(format!(
        "archive does not contain expected executable {member_name}"
    ))
}

#[cfg(not(windows))]
fn extract_member_from_tar_gz(archive_bytes: &[u8], member_name: &str) -> Result<Vec<u8>, String> {
    let temp_dir = tempfile::tempdir().map_err(|err| format!("tempdir failed: {err}"))?;
    let archive_path = temp_dir.path().join("release.tar.gz");
    fs::write(&archive_path, archive_bytes)
        .map_err(|err| format!("failed staging archive: {err}"))?;
    let out = Command::new("tar")
        .args(["-xzf"])
        .arg(&archive_path)
        .arg("-C")
        .arg(temp_dir.path())
        .output()
        .map_err(|err| format!("failed invoking tar: {err}"))?;
    if !out.status.success() {
        return Err(format!(
            "tar extraction failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    fn find_file(dir: &Path, target_name: &str) -> Option<PathBuf> {
        for entry in fs::read_dir(dir).ok()?.flatten() {
            let path = entry.path();
            if path.is_file()
                && path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n == target_name)
            {
                return Some(path);
            }
            if path.is_dir() {
                if let Some(found) = find_file(&path, target_name) {
                    return Some(found);
                }
            }
        }
        None
    }
    let extracted = find_file(temp_dir.path(), member_name)
        .ok_or_else(|| format!("archive does not contain expected executable {member_name}"))?;
    fs::read(&extracted).map_err(|err| format!("failed reading extracted {member_name}: {err}"))
}

fn install_verified_binary_to_path(target_path: &Path, binary_bytes: &[u8]) -> Result<(), String> {
    let parent = target_path
        .parent()
        .ok_or_else(|| format!("invalid install path: {}", target_path.display()))?;
    fs::create_dir_all(parent)
        .map_err(|err| format!("failed creating directory {}: {err}", parent.display()))?;

    let binary_sha = sha256_hex(binary_bytes);
    let mut staged = tempfile::Builder::new()
        .prefix(".dcc-upgrade-")
        .suffix(std::env::consts::EXE_SUFFIX)
        .tempfile_in(parent)
        .map_err(|err| format!("failed creating staged file in {}: {err}", parent.display()))?;
    staged
        .write_all(binary_bytes)
        .map_err(|err| format!("failed writing staged binary: {err}"))?;
    staged
        .as_file()
        .sync_all()
        .map_err(|err| format!("failed flushing staged binary: {err}"))?;
    let (_, staged_path) = staged
        .keep()
        .map_err(|err| format!("failed persisting staged binary: {}", err.error))?;

    let swap_result = AtomicBinarySwap::apply_staged(target_path, &staged_path, &binary_sha);
    if swap_result.is_err() {
        let _ = fs::remove_file(&staged_path);
    }
    swap_result.map(|_| ()).map_err(|err| {
        format!(
            "atomic binary swap failed for {}: {err}",
            target_path.display()
        )
    })
}

/// Every managed runtime component is shipped as one native executable per
/// target. Reject a DLL, script, archive, or truncated header before the atomic
/// replacement.
fn validate_static_sidecar_bytes(component_id: &str, bytes: &[u8]) -> Result<(), String> {
    let native = if cfg!(windows) {
        is_valid_pe_executable(bytes)
    } else if cfg!(target_os = "linux") {
        is_valid_elf_header(bytes)
    } else if cfg!(target_os = "macos") {
        is_valid_macho_header(bytes)
    } else {
        false
    };
    if native {
        Ok(())
    } else {
        Err(format!(
            "{component_id} update is not a native static sidecar for this platform"
        ))
    }
}

fn is_valid_pe_executable(bytes: &[u8]) -> bool {
    const IMAGE_FILE_DLL: u16 = 0x2000;
    if bytes.len() < 64 || &bytes[..2] != b"MZ" {
        return false;
    }
    let Some(pe_offset_bytes) = bytes.get(0x3c..0x40) else {
        return false;
    };
    let pe_offset = u32::from_le_bytes([
        pe_offset_bytes[0],
        pe_offset_bytes[1],
        pe_offset_bytes[2],
        pe_offset_bytes[3],
    ]) as usize;
    let Some(header_end) = pe_offset.checked_add(24) else {
        return false;
    };
    if header_end > bytes.len() {
        return false;
    }
    if bytes.get(pe_offset..pe_offset + 4) != Some(b"PE\0\0") {
        return false;
    }
    let characteristics = u16::from_le_bytes([bytes[pe_offset + 22], bytes[pe_offset + 23]]);
    (characteristics & IMAGE_FILE_DLL) == 0
}

fn is_valid_elf_header(bytes: &[u8]) -> bool {
    if bytes.get(..4) != Some(b"\x7fELF") {
        return false;
    }
    match bytes.get(4) {
        Some(1) => bytes.len() >= 52, // ELF32 header size
        Some(2) => bytes.len() >= 64, // ELF64 header size
        _ => false,
    }
}

fn is_valid_macho_header(bytes: &[u8]) -> bool {
    match bytes.get(..4) {
        Some([0xcf, 0xfa, 0xed, 0xfe]) | Some([0xfe, 0xed, 0xfa, 0xcf]) => bytes.len() >= 32,
        Some([0xca, 0xfe, 0xba, 0xbe]) | Some([0xbe, 0xba, 0xfe, 0xca]) => bytes.len() >= 8,
        _ => false,
    }
}

fn asset_spec_for_component(
    component_id: &str,
    rel: &ReleaseRef,
) -> Result<(String, Option<String>), String> {
    match normalize_component_id(component_id) {
        "agent-buddy" => {
            #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
            return Ok(("agent-buddy-daemon-windows-x86_64.exe".to_string(), None));
            #[cfg(target_os = "macos")]
            return Ok(("agent-buddy-daemon-macos-universal2".to_string(), None));
            #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
            return Ok(("agent-buddy-daemon-linux-x86_64".to_string(), None));
            #[allow(unreachable_code)]
            Err("unsupported platform for agent-buddy-daemon".to_string())
        }
        "dcc-cua" => {
            #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
            return Ok((
                format!("dcc-cua-{}-x86_64-pc-windows-msvc.zip", rel.version),
                Some("dcc-cua.exe".to_string()),
            ));
            #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
            return Ok((
                format!("dcc-cua-{}-aarch64-apple-darwin.tar.gz", rel.version),
                Some("dcc-cua".to_string()),
            ));
            #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
            return Ok((
                format!("dcc-cua-{}-x86_64-apple-darwin.tar.gz", rel.version),
                Some("dcc-cua".to_string()),
            ));
            #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
            return Ok((
                format!("dcc-cua-{}-x86_64-unknown-linux-gnu.tar.gz", rel.version),
                Some("dcc-cua".to_string()),
            ));
            #[allow(unreachable_code)]
            Err("unsupported platform for dcc-cua".to_string())
        }
        "cuemesh" => {
            #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
            return Ok((
                format!("cuemesh-{}-windows-x86_64.zip", rel.tag),
                Some("cuemesh.exe".to_string()),
            ));
            #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
            return Ok((
                format!("cuemesh-{}-macos-aarch64.tar.gz", rel.tag),
                Some("cuemesh".to_string()),
            ));
            #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
            return Ok((
                format!("cuemesh-{}-linux-x86_64.tar.gz", rel.tag),
                Some("cuemesh".to_string()),
            ));
            #[allow(unreachable_code)]
            Err("unsupported platform for cuemesh".to_string())
        }
        "dcc-mcp" => {
            #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
            return Ok(("dccmcp-windows-x86_64.exe".to_string(), None));
            #[cfg(target_os = "macos")]
            return Ok(("dccmcp-macos-universal2".to_string(), None));
            #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
            return Ok(("dccmcp-linux-x86_64".to_string(), None));
            #[allow(unreachable_code)]
            Err("unsupported platform for dccmcp".to_string())
        }
        "server" => {
            #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
            return Ok(("dcc-mcp-server-windows-x86_64.exe".to_string(), None));
            #[cfg(target_os = "macos")]
            return Ok(("dcc-mcp-server-macos-universal2".to_string(), None));
            #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
            return Ok(("dcc-mcp-server-linux-x86_64".to_string(), None));
            #[allow(unreachable_code)]
            Err("unsupported platform for dcc-mcp-server".to_string())
        }
        other => Err(format!("unsupported upgrade component: {other}")),
    }
}

/// Keep the primary claim through discovery and installation. Additional
/// destinations (PATH, bundled siblings) can belong to other profiles.
struct UpdateLease {
    canonical_dir: PathBuf,
    _lock: fs::File,
}

impl UpdateLease {
    fn claim(dir: &Path) -> Result<Self, String> {
        let lock = dcc_mcp_desktop::app_migration::claim_sidecar_directory(dir)?;
        Ok(Self {
            canonical_dir: dir.canonicalize().map_err(|e| e.to_string())?,
            _lock: lock,
        })
    }

    fn with_destination<T>(
        &self,
        target: &Path,
        action: impl FnOnce() -> Result<T, String>,
    ) -> Result<T, String> {
        let dir = target
            .parent()
            .ok_or("Missing installation directory")?
            .canonicalize()
            .map_err(|e| e.to_string())?;
        let _extra = (dir != self.canonical_dir)
            .then(|| dcc_mcp_desktop::app_migration::claim_sidecar_directory(&dir))
            .transpose()?;
        action()
    }
}

async fn install_verified_targets(
    lease: &Arc<UpdateLease>,
    targets: Vec<PathBuf>,
    version: &str,
    bytes: Vec<u8>,
) -> Result<PathBuf, String> {
    let lease = Arc::clone(lease);
    let version = version.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let mut installed = None;
        let mut failure = None;
        for target in targets {
            let result = lease.with_destination(&target, || {
                // A secondary location may have changed during the download.
                if probe_binary_version_sync(&target)
                    .is_some_and(|v| !is_newer_semver(Some(&v), Some(&version)))
                {
                    return Ok(());
                }
                install_verified_binary_to_path(&target, &bytes)
            });
            match result {
                Ok(()) => {
                    installed.get_or_insert(target);
                }
                Err(error) => {
                    failure.get_or_insert(error);
                }
            }
        }
        installed.ok_or_else(|| failure.unwrap_or_else(|| "No installation target".into()))
    })
    .await
    .map_err(|err| format!("binary swap task failed: {err}"))?
}

async fn download_and_install_release(
    lease: &Arc<UpdateLease>,
    component_id: &str,
    repo: &str,
    rel: &ReleaseRef,
    targets: &[PathBuf],
) -> Result<PathBuf, String> {
    if targets.is_empty() {
        return Err(format!(
            "no writable install target resolved for {component_id}"
        ));
    }
    let (asset_name, archive_member) = asset_spec_for_component(component_id, rel)?;
    let (asset_bytes, _) = download_verified_asset(repo, rel, &asset_name).await?;

    let binary_bytes = match archive_member {
        None => asset_bytes,
        Some(member) => tauri::async_runtime::spawn_blocking(move || {
            #[cfg(windows)]
            {
                extract_member_from_zip(&asset_bytes, &member)
            }
            #[cfg(not(windows))]
            {
                extract_member_from_tar_gz(&asset_bytes, &member)
            }
        })
        .await
        .map_err(|err| format!("archive extraction task failed: {err}"))??,
    };

    validate_static_sidecar_bytes(component_id, &binary_bytes)?;
    install_verified_targets(lease, targets.to_vec(), &rel.version, binary_bytes).await
}

fn run_command_capture_sync(bin: &Path, args: &[&str]) -> Result<(bool, String), String> {
    let (ok, stdout, stderr) = run_command_bounded(
        bin,
        args,
        CLI_UPGRADE_TIMEOUT,
        &[
            ("DCC_MCP_CLI_AUTO_UPDATE", "false"),
            ("DCC_MCP_CLI_NO_UPDATE_MAINTENANCE", "true"),
        ],
    )?;
    let stdout_t = stdout.trim().to_string();
    let stderr_t = stderr.trim().to_string();
    let detail = if !stdout_t.is_empty() {
        stdout_t
    } else {
        stderr_t
    };
    Ok((ok, detail))
}

fn preferred_user_dccmcp_binary() -> Option<PathBuf> {
    user_bin_candidates(&["dccmcp"])
        .into_iter()
        .find(|candidate| candidate.is_file())
}

async fn try_dccmcp_ensure_component<R: Runtime>(
    app: &AppHandle<R>,
    dccmcp_component_name: &str,
) -> Result<(bool, String), String> {
    let comp_name = dccmcp_component_name.to_string();
    if let Some(user_cli) = preferred_user_dccmcp_binary() {
        return tauri::async_runtime::spawn_blocking(move || {
            run_command_capture_sync(
                &user_cli,
                &[
                    "--no-update-maintenance",
                    "--output",
                    "json",
                    "components",
                    "ensure",
                    &comp_name,
                    "--yes",
                ],
            )
        })
        .await
        .map_err(|err| format!("dccmcp ensure task failed: {err}"))?;
    }

    let args = vec![
        "--no-update-maintenance".to_string(),
        "--output".to_string(),
        "json".to_string(),
        "components".to_string(),
        "ensure".to_string(),
        comp_name,
        "--yes".to_string(),
    ];
    let out = crate::sidecar::run_cli(app, &args).await?;
    let detail = if !out.stdout.trim().is_empty() {
        out.stdout.trim().to_string()
    } else {
        out.stderr.trim().to_string()
    };
    Ok((out.success, detail))
}

fn meets_target(observed: Option<&str>, expected: &str) -> bool {
    matches!((observed.and_then(parse_semver), parse_semver(expected)), (Some(actual), Some(target)) if actual >= target)
}

pub async fn upgrade_ecosystem_component<R: Runtime>(
    app: &AppHandle<R>,
    raw_component_id: &str,
    channel: Option<String>,
    expected_version: Option<String>,
) -> ComponentUpgradeReport {
    let _upgrade_guard = upgrade_lock().lock().await;
    let cid = normalize_component_id(raw_component_id).to_string();
    let resolved_channel = match channel.as_deref().map(str::trim) {
        Some("nightly") => "nightly",
        _ => "stable",
    };

    if cid == "dcc-mcp-desktop" {
        return ComponentUpgradeReport {
            ok: false,
            component_id: cid,
            executed: false,
            upgraded: false,
            previous_version: Some(env!("CARGO_PKG_VERSION").to_string()),
            installed_version: Some(env!("CARGO_PKG_VERSION").to_string()),
            latest_version: None,
            installed_path: std::env::current_exe()
                .ok()
                .map(|p| p.to_string_lossy().into_owned()),
            restart_required: false,
            restarted: false,
            message: "DCC Buddy desktop updates are managed by the signed Tauri app updater."
                .to_string(),
            error: Some(
                "Use the Desktop App Updater card to check and install DCC Buddy releases."
                    .to_string(),
            ),
        };
    }

    let Some(repo) = repo_for_component(&cid) else {
        return ComponentUpgradeReport {
            ok: false,
            component_id: cid.clone(),
            executed: false,
            upgraded: false,
            previous_version: None,
            installed_version: None,
            latest_version: None,
            installed_path: None,
            restart_required: false,
            restarted: false,
            message: format!("Unknown ecosystem component: {cid}"),
            error: Some(format!("Unknown ecosystem component: {cid}")),
        };
    };

    let release = match catalog::resolve(&cid, resolved_channel).await.and_then(|release| {
        if expected_version.as_deref().is_some_and(|expected| expected != release.version) {
            Err("The offered component version has changed. Check for updates again before installing.".to_string())
        } else {
            Ok(release)
        }
    }) {
        Ok(rel) => rel,
        Err(err) => {
            return ComponentUpgradeReport {
                ok: false,
                component_id: cid,
                executed: false,
                upgraded: false,
                previous_version: None,
                installed_version: None,
                latest_version: None,
                installed_path: None,
                restart_required: false,
                restarted: false,
                message: format!("Failed to resolve latest official release for {repo}"),
                error: Some(err),
            };
        }
    };

    // Acquire before probing. A failed claim still reports observed versions,
    // but must never authorize an install based on an unlocked probe.
    let target = canonical_user_bin_dir()
        .ok_or_else(|| "LOCALAPPDATA / HOME environment variable is not set.".to_string())
        .and_then(|dir| UpdateLease::claim(&dir).map(|lease| (dir, Arc::new(lease))));
    let before = match cid.as_str() {
        "dcc-mcp" => {
            probe_best_component_binary(app, &["dccmcp"], Some(crate::sidecar::CLI_SIDECAR)).await
        }
        "dcc-cua" => probe_best_component_binary(app, &["dcc-cua"], Some("dcc-cua")).await,
        "agent-buddy" => {
            probe_best_component_binary(
                app,
                &["agent-buddy-daemon", "dcc-buddy-daemon"],
                Some(crate::sidecar::BUDDY_SIDECAR),
            )
            .await
        }
        "cuemesh" => probe_cuemesh_installation().await,
        "server" => {
            probe_best_component_binary(app, &["dcc-mcp-server"], Some("dcc-mcp-server")).await
        }
        _ => unreachable!(),
    };

    let previous_version = before.version.clone();
    let (bin_dir, sidecar_lease) = match target {
        Ok(owned) => owned,
        Err(error) => {
            return ComponentUpgradeReport {
                ok: false,
                component_id: cid,
                executed: false,
                upgraded: false,
                previous_version,
                installed_version: before.version,
                latest_version: Some(release.version),
                installed_path: before.path.map(|p| p.to_string_lossy().into_owned()),
                restart_required: false,
                restarted: false,
                message: "Unable to prepare the user binary directory.".to_string(),
                error: Some(error),
            }
        }
    };

    let release = match release.for_installed(previous_version.as_deref()) {
        Ok(release) => release,
        Err(error) => {
            return ComponentUpgradeReport {
                ok: false,
                component_id: cid,
                executed: false,
                upgraded: false,
                previous_version,
                installed_version: before.version,
                latest_version: None,
                installed_path: before.path.map(|p| p.to_string_lossy().into_owned()),
                restart_required: false,
                restarted: false,
                message: error.clone(),
                error: Some(error),
            }
        }
    };
    let mut restarted = false;
    let mut restart_required = false;
    let mut notes: Vec<String> = Vec::new();
    let upgrade_res: Result<PathBuf, String> = match cid.as_str() {
        "dcc-cua" => {
            let target_path = bin_dir.join(exe_file_name("dcc-cua"));
            if !is_newer_semver(previous_version.as_deref(), Some(&release.version))
                && previous_version.is_some()
            {
                notes.push(format!("dcc-cua is already at v{}", release.version));
                Ok(before.path.clone().unwrap_or(target_path))
            } else {
                let mut satisfied_path: Option<PathBuf> = None;
                if release.pending.is_none()
                    && matches!(
                        try_dccmcp_ensure_component(app, "dcc-cua").await,
                        Ok((true, _))
                    )
                {
                    let check =
                        probe_best_component_binary(app, &["dcc-cua"], Some("dcc-cua")).await;
                    if check.version.is_some()
                        && !is_newer_semver(check.version.as_deref(), Some(&release.version))
                    {
                        satisfied_path = check.path.or_else(|| Some(target_path.clone()));
                        notes.push("Reconciled via official dccmcp component manifest".to_string());
                    }
                }
                if let Some(path) = satisfied_path {
                    Ok(path)
                } else {
                    let mut targets = vec![target_path.clone()];
                    if let Some(existing) = before.path.as_ref() {
                        if existing != &target_path && existing.is_file() {
                            targets.push(existing.clone());
                        }
                    }
                    download_and_install_release(
                        &sidecar_lease,
                        "dcc-cua",
                        repo,
                        &release,
                        &targets,
                    )
                    .await
                }
            }
        }
        "agent-buddy" => {
            let primary = bin_dir.join(exe_file_name("agent-buddy-daemon"));
            let legacy_alias = bin_dir.join(exe_file_name("dcc-buddy-daemon"));
            let user_buddy_latest = [primary.as_path(), legacy_alias.as_path()]
                .into_iter()
                .filter_map(probe_binary_version_sync)
                .any(|v| !is_newer_semver(Some(&v), Some(&release.version)));
            let already_latest =
                !is_newer_semver(previous_version.as_deref(), Some(&release.version))
                    && previous_version.is_some()
                    && user_buddy_latest;
            if already_latest {
                notes.push(format!(
                    "agent-buddy-daemon is already at v{}",
                    release.version
                ));
                Ok(before.path.clone().unwrap_or(primary))
            } else {
                // Download and verify the official release asset BEFORE stopping the running daemon,
                // so a network/checksum error never leaves Buddy offline.
                let (asset_name, _) = match asset_spec_for_component("agent-buddy", &release) {
                    Ok(spec) => spec,
                    Err(err) => {
                        return ComponentUpgradeReport {
                            ok: false,
                            component_id: cid,
                            executed: false,
                            upgraded: false,
                            previous_version,
                            installed_version: before.version,
                            latest_version: Some(release.version),
                            installed_path: before.path.map(|p| p.to_string_lossy().into_owned()),
                            restart_required: false,
                            restarted: false,
                            message: err.clone(),
                            error: Some(err),
                        };
                    }
                };
                match download_verified_asset(repo, &release, &asset_name).await {
                    Err(err) => Err(err),
                    Ok((binary_bytes, _)) => {
                        if let Err(err) =
                            validate_static_sidecar_bytes("agent-buddy", &binary_bytes)
                        {
                            Err(err)
                        } else {
                            let buddy_mgr = app.try_state::<Arc<BuddySidecarManager<R>>>();
                            if let Some(mgr) = buddy_mgr.as_ref() {
                                let mgr_ref = Arc::clone(mgr.inner());
                                let _ = tauri::async_runtime::spawn_blocking(move || {
                                    let _ = mgr_ref.stop_for_upgrade();
                                })
                                .await;
                            }

                            // Best-effort reconcile paired skills via canonical `dccmcp components ensure dcc-buddy`.
                            if release.pending.is_none()
                                && matches!(
                                    try_dccmcp_ensure_component(app, "dcc-buddy").await,
                                    Ok((true, _))
                                )
                            {
                                notes.push(
                                    "Reconciled dcc-buddy skills via dccmcp manifest".to_string(),
                                );
                            }

                            let mut targets = vec![primary.clone()];
                            if legacy_alias.is_file() {
                                targets.push(legacy_alias);
                            }
                            if let Ok(exe) = std::env::current_exe() {
                                if let Some(sibling) = exe
                                    .parent()
                                    .map(|d| d.join(exe_file_name("agent-buddy-daemon")))
                                {
                                    if sibling.is_file() && !targets.contains(&sibling) {
                                        targets.push(sibling);
                                    }
                                }
                            }

                            let swap_res = install_verified_targets(
                                &sidecar_lease,
                                targets,
                                &release.version,
                                binary_bytes,
                            )
                            .await;

                            if let Some(mgr) = buddy_mgr.as_ref() {
                                let mgr_ref = Arc::clone(mgr.inner());
                                match tauri::async_runtime::spawn_blocking(move || {
                                    mgr_ref.restart_for_upgrade()
                                })
                                .await
                                {
                                    Ok(Ok(status))
                                        if meets_target(
                                            status.version.as_deref(),
                                            &release.version,
                                        ) =>
                                    {
                                        restarted = true;
                                        notes.push(
                                            "Restarted live agent-buddy-daemon automatically"
                                                .to_string(),
                                        );
                                    }
                                    Ok(Ok(status)) => {
                                        return ComponentUpgradeReport {
                                            ok: false, component_id: cid, executed: true, upgraded: false, previous_version,
                                            installed_version: status.version, latest_version: Some(release.version),
                                            installed_path: None, restart_required: true, restarted: false,
                                            message: "The daemon did not confirm the requested version.".into(),
                                            error: Some("The running daemon version could not be confirmed. Restart DCC Buddy and check again.".into()),
                                        };
                                    }
                                    Ok(Err(restart_err)) => {
                                        return ComponentUpgradeReport {
                                            ok: false,
                                            component_id: cid,
                                            executed: true,
                                            upgraded: false,
                                            previous_version,
                                            installed_version: swap_res
                                                .as_ref()
                                                .ok()
                                                .and_then(|p| probe_binary_version_sync(p)),
                                            latest_version: Some(release.version),
                                            installed_path: swap_res
                                                .as_ref()
                                                .ok()
                                                .map(|p| p.to_string_lossy().into_owned()),
                                            restart_required: true,
                                            restarted: false,
                                            message: format!(
                                                "Installed new agent-buddy-daemon but live daemon restart failed: {restart_err}"
                                            ),
                                            error: Some(restart_err),
                                        };
                                    }
                                    Err(join_err) => {
                                        let msg =
                                            format!("daemon restart task panicked: {join_err}");
                                        return ComponentUpgradeReport {
                                            ok: false,
                                            component_id: cid,
                                            executed: true,
                                            upgraded: false,
                                            previous_version,
                                            installed_version: None,
                                            latest_version: Some(release.version),
                                            installed_path: None,
                                            restart_required: true,
                                            restarted: false,
                                            message: msg.clone(),
                                            error: Some(msg),
                                        };
                                    }
                                }
                            }
                            swap_res
                        }
                    }
                }
            }
        }
        "cuemesh" => {
            let primary = bin_dir.join(exe_file_name("cuemesh"));
            let standalone_ver = before
                .path
                .as_deref()
                .filter(|p| std::env::current_exe().ok().as_deref() != Some(*p))
                .and_then(probe_binary_version_sync)
                .or_else(|| probe_binary_version_sync(&primary));
            let already_latest =
                !is_newer_semver(previous_version.as_deref(), Some(&release.version))
                    && previous_version.is_some()
                    && standalone_ver
                        .as_deref()
                        .is_some_and(|v| !is_newer_semver(Some(v), Some(&release.version)));
            if already_latest {
                notes.push(format!("cuemesh is already at v{}", release.version));
                Ok(before.path.clone().unwrap_or(primary))
            } else {
                let mut targets = vec![primary.clone()];
                if let Ok(exe) = std::env::current_exe() {
                    if let Some(sibling) = exe.parent().map(|d| d.join(exe_file_name("cuemesh"))) {
                        if sibling.is_file() && !targets.contains(&sibling) {
                            targets.push(sibling);
                        }
                    }
                }
                if let Some(existing) = before.path.as_ref() {
                    let is_desktop_self = std::env::current_exe()
                        .ok()
                        .is_some_and(|cur| &cur == existing);
                    if !is_desktop_self && existing.is_file() && !targets.contains(existing) {
                        targets.push(existing.clone());
                    }
                }
                let installed = download_and_install_release(
                    &sidecar_lease,
                    "cuemesh",
                    repo,
                    &release,
                    &targets,
                )
                .await;
                if installed.is_ok()
                    && is_newer_semver(
                        Some(crate::cuemesh_host::CUEMESH_EMBEDDED_VERSION),
                        Some(&release.version),
                    )
                {
                    // Do not tell users to restart Desktop to activate a standalone CLI update;
                    // the embedded in-process kernel ships with DCC Buddy app updates.
                    notes.push(format!(
                        "Standalone cuemesh CLI updated to v{}; embedded kernel remains v{} until the next DCC Buddy release.",
                        release.version,
                        crate::cuemesh_host::CUEMESH_EMBEDDED_VERSION
                    ));
                }
                installed
            }
        }
        "dcc-mcp" => {
            let primary = bin_dir.join(exe_file_name("dccmcp"));
            if !is_newer_semver(previous_version.as_deref(), Some(&release.version))
                && previous_version.is_some()
            {
                notes.push(format!("dccmcp is already at v{}", release.version));
                Ok(before.path.clone().unwrap_or(primary))
            } else {
                let mut satisfied_path: Option<PathBuf> = None;
                if let Some(user_cli) =
                    preferred_user_dccmcp_binary().filter(|_| release.pending.is_none())
                {
                    let user_cli_for_run = user_cli.clone();
                    let lease = Arc::clone(&sidecar_lease);
                    if let Ok(Ok((true, _))) = tauri::async_runtime::spawn_blocking(move || {
                        lease.with_destination(&user_cli_for_run, || {
                            run_command_capture_sync(
                                &user_cli_for_run,
                                &[
                                    "--no-update-maintenance",
                                    "--output",
                                    "json",
                                    "update",
                                    "apply",
                                    "--yes",
                                ],
                            )
                        })
                    })
                    .await
                    {
                        let check = probe_best_component_binary(
                            app,
                            &["dccmcp"],
                            Some(crate::sidecar::CLI_SIDECAR),
                        )
                        .await;
                        if check.version.is_some()
                            && !is_newer_semver(check.version.as_deref(), Some(&release.version))
                        {
                            satisfied_path = check.path.or(Some(user_cli));
                            notes.push("Updated via dccmcp update apply".to_string());
                        }
                    }
                }
                if let Some(path) = satisfied_path {
                    Ok(path)
                } else {
                    download_and_install_release(
                        &sidecar_lease,
                        "dcc-mcp",
                        repo,
                        &release,
                        &[primary],
                    )
                    .await
                }
            }
        }
        "server" => {
            let primary = bin_dir.join(exe_file_name("dcc-mcp-server"));
            if !is_newer_semver(previous_version.as_deref(), Some(&release.version))
                && previous_version.is_some()
            {
                notes.push(format!("dcc-mcp-server is already at v{}", release.version));
                Ok(before.path.clone().unwrap_or(primary))
            } else {
                download_and_install_release(&sidecar_lease, "server", repo, &release, &[primary])
                    .await
            }
        }
        _ => Err(format!("unsupported upgrade component: {cid}")),
    };

    match upgrade_res {
        Ok(target_path) => {
            // A newer copy elsewhere on PATH cannot verify the selected destination.
            let observed = if cid == "cuemesh"
                && std::env::current_exe().ok().as_ref() == Some(&target_path)
            {
                Some(crate::cuemesh_host::CUEMESH_EMBEDDED_VERSION.to_string())
            } else {
                let path = target_path.clone();
                tauri::async_runtime::spawn_blocking(move || probe_binary_version_sync(&path))
                    .await
                    .ok()
                    .flatten()
            };
            let verified_ver = observed;
            let verified_path = Some(target_path);
            let upgraded = previous_version.is_none()
                || is_newer_semver(previous_version.as_deref(), verified_ver.as_deref());
            let still_behind = !meets_target(verified_ver.as_deref(), &release.version);
            if still_behind {
                let err = format!(
                    "{cid} could not be verified at v{} after upgrade attempt (observed {})",
                    release.version,
                    verified_ver.as_deref().unwrap_or("unknown")
                );
                return ComponentUpgradeReport {
                    ok: false,
                    component_id: cid,
                    executed: false,
                    upgraded: false,
                    previous_version,
                    installed_version: verified_ver,
                    latest_version: Some(release.version),
                    installed_path: verified_path.map(|p| p.to_string_lossy().into_owned()),
                    restart_required,
                    restarted,
                    message: err.clone(),
                    error: Some(err),
                };
            }
            if upgraded
                && matches!(cid.as_str(), "dcc-cua" | "server" | "agent-buddy")
                && !restarted
            {
                restart_required = true;
                notes.push("Installed on disk. Restart the running component and check its version before use.".into());
            }
            if let Some(pending) = &release.pending {
                notes.push(pending.clone());
            }
            let summary = if !notes.is_empty() {
                notes.join(" · ")
            } else if upgraded {
                format!(
                    "Upgraded {cid} from v{} to v{} (SHA-256 verified)",
                    previous_version.as_deref().unwrap_or("0.0.0"),
                    verified_ver.as_deref().unwrap_or(&release.version)
                )
            } else {
                format!(
                    "{cid} v{} is verified up to date",
                    verified_ver.as_deref().unwrap_or(&release.version)
                )
            };
            ComponentUpgradeReport {
                ok: true,
                component_id: cid,
                executed: true,
                upgraded,
                previous_version,
                installed_version: verified_ver,
                latest_version: Some(release.version),
                installed_path: verified_path.map(|p| p.to_string_lossy().into_owned()),
                restart_required,
                restarted,
                message: summary,
                error: None,
            }
        }
        Err(err) => ComponentUpgradeReport {
            ok: false,
            component_id: cid.clone(),
            executed: false,
            upgraded: false,
            previous_version,
            installed_version: None,
            latest_version: Some(release.version),
            installed_path: None,
            restart_required,
            restarted,
            message: format!("Failed to upgrade {cid}: {err}"),
            error: Some(err),
        },
    }
}

pub async fn check_dcc_cua<R: Runtime>(app: &AppHandle<R>) -> RuntimeUpdateStatus {
    let probed = probe_best_component_binary(app, &["dcc-cua"], Some("dcc-cua")).await;
    let rel = catalog::resolve("dcc-cua", "stable")
        .await
        .and_then(|r| r.for_installed(probed.version.as_deref()));
    let (latest_version, release_url, err_note) = match rel {
        Ok(r) => (Some(r.version), Some(r.release_url), None),
        Err(err) => (None, None, Some(err)),
    };
    let update_available = is_newer_semver(probed.version.as_deref(), latest_version.as_deref());
    let status = if err_note.is_some() {
        "check_failed".to_string()
    } else if update_available {
        "update_available".to_string()
    } else if probed.version.is_some() {
        "ready".to_string()
    } else {
        "missing".to_string()
    };
    let message = match (
        probed.version.as_deref(),
        update_available,
        latest_version.as_deref(),
        err_note,
    ) {
        (None, _, Some(lat), _) => {
            format!("DCC-CUA is not installed. Official v{lat} is available to install.")
        }
        (None, _, None, Some(err)) => {
            format!("DCC-CUA is not installed (release check unavailable: {err}).")
        }
        (None, _, None, None) => "DCC-CUA is not installed.".to_string(),
        (Some(_), true, Some(lat), _) => {
            format!("DCC-CUA v{lat} is available from the official release.")
        }
        (Some(_), false, Some(lat), _) => format!("DCC-CUA v{lat} is up to date."),
        (Some(inst), _, None, Some(err)) => {
            format!("Installed DCC-CUA v{inst} verified; release check skipped: {err}")
        }
        (Some(inst), _, None, None) => format!("Installed DCC-CUA v{inst} verified."),
    };
    RuntimeUpdateStatus {
        component: "dcc-cua".to_string(),
        installed_version: probed.version,
        latest_version,
        update_available,
        installed_path: probed.path.map(|p| p.to_string_lossy().into_owned()),
        release_url,
        status,
        update_supported: true,
        message,
    }
}

pub async fn update_dcc_cua<R: Runtime>(app: &AppHandle<R>) -> Result<RuntimeUpdateStatus, String> {
    let report = upgrade_ecosystem_component(app, "dcc-cua", None, None).await;
    if !report.ok {
        return Err(report.error.unwrap_or(report.message));
    }
    Ok(RuntimeUpdateStatus {
        component: "dcc-cua".to_string(),
        installed_version: report.installed_version,
        latest_version: report.latest_version.clone(),
        update_available: false,
        installed_path: report.installed_path,
        release_url: report
            .latest_version
            .as_deref()
            .map(|v| format!("https://github.com/dcc-mcp/dcc-cua/releases/tag/v{v}")),
        status: if report.restart_required {
            "restart_required"
        } else {
            "ready"
        }
        .to_string(),
        update_supported: true,
        message: report.message,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pe_fixture(characteristics: u16) -> Vec<u8> {
        let mut bytes = vec![0u8; 0x80 + 24];
        bytes[0] = b'M';
        bytes[1] = b'Z';
        bytes[0x3c..0x40].copy_from_slice(&0x80u32.to_le_bytes());
        bytes[0x80..0x84].copy_from_slice(b"PE\0\0");
        bytes[0x80 + 22..0x80 + 24].copy_from_slice(&characteristics.to_le_bytes());
        bytes
    }

    #[test]
    fn rejects_non_native_and_truncated_sidecar_payloads_before_install() {
        assert!(validate_static_sidecar_bytes("dcc-cua", b"#!/bin/sh").is_err());
        assert!(validate_static_sidecar_bytes("dcc-cua", b"static executable").is_err());
        assert!(!is_valid_pe_executable(b"MZ"));
        assert!(!is_valid_pe_executable(&pe_fixture(0x2000)));
        assert!(!is_valid_elf_header(b"\x7fELF"));
        assert!(!is_valid_elf_header(b"\x7fELF\x02"));
        assert!(!is_valid_macho_header(&[
            0xcf, 0xfa, 0xed, 0xfe, 0, 0, 0, 0
        ]));
    }

    #[test]
    fn accepts_the_current_platform_native_header() {
        let header = if cfg!(windows) {
            pe_fixture(0x0002)
        } else if cfg!(target_os = "linux") {
            let mut elf = vec![0u8; 64];
            elf[..5].copy_from_slice(b"\x7fELF\x02");
            elf
        } else if cfg!(target_os = "macos") {
            let mut macho = vec![0u8; 32];
            macho[..4].copy_from_slice(&[0xcf, 0xfa, 0xed, 0xfe]);
            macho
        } else {
            Vec::new()
        };
        if header.is_empty() {
            assert!(validate_static_sidecar_bytes("dcc-cua", &header).is_err());
        } else {
            assert!(validate_static_sidecar_bytes("dcc-cua", &header).is_ok());
        }
    }

    #[test]
    fn normalizes_component_aliases_and_repositories() {
        assert_eq!(normalize_component_id("dcc-buddy"), "agent-buddy");
        assert_eq!(normalize_component_id("agent-buddy-daemon"), "agent-buddy");
        assert_eq!(normalize_component_id("cli"), "dcc-mcp");
        assert_eq!(normalize_component_id("dccmcp"), "dcc-mcp");
        assert_eq!(repo_for_component("dcc-buddy"), Some("dcc-mcp/agent-buddy"));
        assert_eq!(repo_for_component("dcc-mcp"), Some("dcc-mcp/dcc-mcp-cli"));
        assert_eq!(repo_for_component("cuemesh"), Some("dcc-mcp/cuemesh"));
        assert_eq!(repo_for_component("dcc-cua"), Some("dcc-mcp/dcc-cua"));
    }

    #[test]
    fn semver_extraction_and_comparison_handle_prefixed_outputs_and_prereleases() {
        assert_eq!(
            extract_semver("agent-buddy-daemon 0.3.7\n").as_deref(),
            Some("0.3.7")
        );
        assert_eq!(
            extract_semver("cuemesh 0.9.0 (529219c)\n").as_deref(),
            Some("0.9.0")
        );
        assert_eq!(extract_semver("dcc-cua 1.29.0").as_deref(), Some("1.29.0"));
        assert!(is_newer_semver(Some("0.3.0"), Some("0.3.7")));
        assert!(is_newer_semver(Some("0.9.0"), Some("0.10.0")));
        assert!(is_newer_semver(Some("0.4.0-rc.1"), Some("0.4.0")));
        assert!(!is_newer_semver(Some("0.3.7"), Some("0.3.7")));
        assert!(!is_newer_semver(Some("0.3.7"), Some("0.3.0")));
    }

    #[test]
    fn official_redirect_parser_accepts_valid_tags_and_rejects_foreign_or_prerelease() {
        let ok = parse_official_release_redirect(
            "dcc-mcp/agent-buddy",
            "https://github.com/dcc-mcp/agent-buddy/releases/tag/v0.3.7",
            false,
        )
        .unwrap();
        assert_eq!(ok.version, "0.3.7");
        assert_eq!(ok.tag, "v0.3.7");

        let rel = parse_official_release_redirect(
            "dcc-mcp/cuemesh",
            "/dcc-mcp/cuemesh/releases/tag/v0.9.0",
            false,
        )
        .unwrap();
        assert_eq!(rel.version, "0.9.0");

        assert!(parse_official_release_redirect(
            "dcc-mcp/agent-buddy",
            "https://github.com/dcc-mcp/agent-buddy/releases/tag/v0.4.0-rc.1",
            false,
        )
        .is_err());
        assert!(parse_official_release_redirect(
            "dcc-mcp/agent-buddy",
            "https://github.com/dcc-mcp/agent-buddy/releases/tag/v0.4.0-rc.1",
            true,
        )
        .is_ok());
        assert!(parse_official_release_redirect(
            "dcc-mcp/agent-buddy",
            "https://evil.example/dcc-mcp/agent-buddy/releases/tag/v0.3.7",
            false,
        )
        .is_err());
    }

    #[test]
    fn update_lease_covers_each_actual_destination_without_relocking_aliases() {
        let home = tempfile::tempdir().unwrap();
        let alternate = tempfile::tempdir().unwrap();
        let lease = UpdateLease::claim(home.path()).unwrap();
        let alias = home.path().join("child");
        fs::create_dir(&alias).unwrap();
        lease
            .with_destination(&alias.join("../tool"), || {
                assert!(UpdateLease::claim(home.path()).is_err());
                Ok(())
            })
            .unwrap();
        let tool = alternate.path().join("tool");
        let competitor = UpdateLease::claim(alternate.path()).unwrap();
        assert!(lease
            .with_destination(&tool, || -> Result<(), String> {
                panic!("cannot replace a target held by another updater")
            })
            .is_err());
        drop(competitor);
        lease
            .with_destination(&tool, || {
                assert!(UpdateLease::claim(alternate.path()).is_err());
                Ok(())
            })
            .unwrap();
        assert!(UpdateLease::claim(alternate.path()).is_ok());
    }

    #[test]
    #[cfg(windows)]
    #[ignore = "requires a checksum-verified release archive in an isolated fixture"]
    fn upgrade_an_isolated_cua_copy_and_read_back_the_exact_target() {
        let root = PathBuf::from(std::env::var_os("DCC_BUDDY_TEST_UPDATE_FIXTURE").unwrap());
        let archive = root.join("dcc-cua-1.32.0-x86_64-pc-windows-msvc.zip");
        let bytes = fs::read(&archive).unwrap();
        assert_eq!(
            sha256_hex(&bytes),
            "7de9d98c59e4c179927cf7c1f85062bbc53bee613d746c9a6ceff72b37c166a7"
        );
        let checksum = fs::read_to_string(archive.with_extension("zip.sha256")).unwrap();
        assert_eq!(sha256_hex(&bytes), parse_sha256_sidecar(&checksum).unwrap());
        let extracted = extract_member_from_zip(&bytes, "dcc-cua.exe").unwrap();
        let fixture = tempfile::tempdir_in(root).unwrap();
        let target = fixture.path().join("dcc-cua.exe");
        fs::copy("binaries/dcc-cua-x86_64-pc-windows-msvc.exe", &target).unwrap();
        let before = probe_binary_version_sync(&target).unwrap();
        assert!(is_newer_semver(Some(&before), Some("1.32.0")));
        install_verified_binary_to_path(&target, &extracted).unwrap();
        let observed = probe_binary_version_sync(&target).unwrap();
        assert_eq!(observed, "1.32.0");
        assert_eq!(
            probe_binary_version_sync(&target).as_deref(),
            Some("1.32.0")
        );
        println!("isolated copy: {before} -> {observed}, second process confirmed {observed}");
    }

    #[test]
    fn sha256_sidecar_parser_and_atomic_swap_work_safely() {
        let digest = sha256_hex(b"hello-upgrade");
        assert_eq!(
            parse_sha256_sidecar(&format!(
                "{digest}  agent-buddy-daemon-windows-x86_64.exe\n"
            ))
            .as_deref(),
            Some(digest.as_str())
        );
        assert_eq!(parse_sha256_sidecar("not-a-hash"), None);

        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("agent-buddy-daemon.exe");
        fs::write(&target, b"old-binary").unwrap();
        install_verified_binary_to_path(&target, b"new-binary").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"new-binary");
        assert_eq!(
            fs::read(AtomicBinarySwap::backup_path_for(&target)).unwrap(),
            b"old-binary"
        );
    }
}
