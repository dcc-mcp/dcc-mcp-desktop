//! First-use managed agent installation.
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

const PINNED_VX_VERSION: &str = "0.9.38";
const INSTALL_TIMEOUT: Duration = Duration::from_secs(15 * 60);
const PROBE_TIMEOUT: Duration = Duration::from_secs(10);

/// Returns the expected SHA-256 digest of the uncompressed `vx` 0.9.38 binary
/// for the given Rust `target_os`, `target_arch`, and `target_env`.
fn pinned_vx_sha256_for_target(os: &str, arch: &str, env: &str) -> Option<&'static str> {
    match (os, arch, env) {
        ("windows", "x86_64", _) => {
            Some("8778fb5e0c8b6c53f4bb3b8b82e0ed0ed5df2f525a91dd72d688aea1709c80b9")
        }
        ("macos", "aarch64", _) => {
            Some("39e92f4d19ecfb1b4c36ce940bfe6c66fc69c339ed6a8893123c34b9caf24588")
        }
        ("macos", "x86_64", _) => {
            Some("a22475529766798289f4b977d45f7b0e72c7ffe831c8b90b1f2a93f3b2b6c1f6")
        }
        ("linux", "x86_64", "gnu") => {
            Some("99312d973fb501c70b0a102840f616f07306427f6daf46880862904df7bfe619")
        }
        ("linux", "aarch64", "gnu") => {
            Some("d2c7d1f12586eaf10cdb92c57835a57c741ad03ddcc9f8a4410dcc3a980dfcf8")
        }
        ("linux", "x86_64", "musl") => {
            Some("9110152e31beaaf122c514ed0546c3339922809cbd5dd69409050a818292bee7")
        }
        ("linux", "aarch64", "musl") => {
            Some("b78b687b5cd43643612fd873f43c765fea3c88f01073d030d3f75b7bcab8686f")
        }
        _ => None,
    }
}

fn pinned_vx_sha256() -> Option<&'static str> {
    let env = if cfg!(target_env = "musl") {
        "musl"
    } else if cfg!(target_env = "gnu") {
        "gnu"
    } else {
        ""
    };
    pinned_vx_sha256_for_target(std::env::consts::OS, std::env::consts::ARCH, env)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentInstallPlan {
    pub id: &'static str,
    pub display_name: &'static str,
    pub support: &'static str,
    pub official_url: &'static str,
    pub vx_tool: Option<&'static str>,
    pub display_command: Option<&'static str>,
    pub scope: &'static str,
    pub managed_entrypoint_available: bool,
    pub managed_executable: Option<String>,
    pub native_prerequisite_detected: bool,
    pub search_limited: bool,
    pub execution_allowed: bool,
    pub blocked_reason: Option<&'static str>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentInstallResult {
    pub agent_id: String,
    pub status: &'static str,
    pub scope: &'static str,
    pub command: Option<&'static str>,
    pub verified_by_vx: bool,
    pub current_process_available: bool,
    pub managed_entrypoint_available: bool,
    pub exit_code: Option<i32>,
}

#[derive(Debug, Clone, Copy)]
struct Recipe {
    id: &'static str,
    display_name: &'static str,
    vx_tool: Option<&'static str>,
    install_args: &'static [&'static str],
    probe_args: &'static [&'static str],
    display_command: Option<&'static str>,
    official_url: &'static str,
    support: &'static str,
    binary_name: Option<&'static str>,
}

const RECIPES: &[Recipe] = &[
    Recipe {
        id: "codex",
        display_name: "Codex",
        vx_tool: Some("codex"),
        install_args: &["install", "codex"],
        probe_args: &["which", "codex"],
        display_command: Some("vx install codex"),
        official_url: "https://openai.com/codex",
        support: "vx",
        binary_name: Some("codex"),
    },
    Recipe {
        id: "claude-code",
        display_name: "Claude Code",
        vx_tool: Some("claude"),
        install_args: &["install", "claude"],
        probe_args: &["which", "claude"],
        display_command: Some("vx install claude"),
        official_url: "https://claude.ai/download",
        support: "vx",
        binary_name: Some("claude"),
    },
    Recipe {
        id: "github-copilot",
        display_name: "GitHub Copilot CLI",
        vx_tool: Some("copilot"),
        install_args: &["install", "copilot"],
        probe_args: &["which", "copilot"],
        display_command: Some("vx install copilot"),
        official_url: "https://github.com/features/copilot",
        support: "vx",
        binary_name: Some("copilot"),
    },
    Recipe {
        id: "gemini-cli",
        display_name: "Gemini CLI",
        vx_tool: Some("gemini"),
        install_args: &["install", "gemini"],
        probe_args: &["which", "gemini"],
        display_command: Some("vx install gemini"),
        official_url: "https://github.com/google-gemini/gemini-cli",
        support: "vx",
        binary_name: Some("gemini"),
    },
    Recipe {
        id: "openclaw",
        display_name: "OpenClaw",
        vx_tool: Some("openclaw"),
        install_args: &["install", "openclaw"],
        probe_args: &["which", "openclaw"],
        display_command: Some("vx install openclaw"),
        official_url: "https://openclaw.ai",
        support: "vx",
        binary_name: Some("openclaw"),
    },
    Recipe {
        id: "opencode",
        display_name: "OpenCode",
        vx_tool: Some("opencode"),
        install_args: &["install", "opencode"],
        probe_args: &["which", "opencode"],
        display_command: Some("vx install opencode"),
        official_url: "https://opencode.ai",
        support: "vx",
        binary_name: Some("opencode"),
    },
    Recipe {
        id: "node",
        display_name: "Node.js 22 + npm",
        vx_tool: Some("node@22"),
        install_args: &["install", "node@22"],
        probe_args: &["which", "node"],
        display_command: Some("vx install node@22"),
        official_url: "https://nodejs.org/en/download",
        support: "vx",
        binary_name: None,
    },
    Recipe {
        id: "codebuddy",
        display_name: "CodeBuddy",
        vx_tool: Some("codebuddy"),
        install_args: &["pkg", "install", "npm:@tencent-ai/codebuddy-code"],
        probe_args: &["where", "codebuddy", "--json"],
        display_command: Some("vx pkg install npm:@tencent-ai/codebuddy-code"),
        official_url: "https://copilot.tencent.com",
        support: "vx",
        binary_name: Some("codebuddy"),
    },
    Recipe {
        id: "workbuddy",
        display_name: "WorkBuddy",
        vx_tool: None,
        install_args: &[],
        probe_args: &[],
        display_command: None,
        official_url: "https://copilot.tencent.com",
        support: "official",
        binary_name: Some("codebuddy"),
    },
    Recipe {
        id: "cursor",
        display_name: "Cursor",
        vx_tool: None,
        install_args: &[],
        probe_args: &[],
        display_command: None,
        official_url: "https://cursor.com/downloads",
        support: "official",
        binary_name: Some("cursor"),
    },
    Recipe {
        id: "antigravity",
        display_name: "Google Antigravity",
        vx_tool: None,
        install_args: &[],
        probe_args: &[],
        display_command: None,
        official_url: "https://antigravity.google/download",
        support: "official",
        binary_name: None,
    },
];

#[derive(Debug, Clone)]
struct ManagedVx {
    exe: PathBuf,
    home: PathBuf,
    root: PathBuf,
}

fn recipe(id: &str) -> Option<Recipe> {
    RECIPES.iter().copied().find(|r| r.id == id)
}

fn app_root() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .map(|p| {
                p.join("Dcc Buddy")
                    .join("managed")
                    .join("vx")
                    .join(PINNED_VX_VERSION)
            })
    }
    #[cfg(not(windows))]
    {
        std::env::var_os("HOME").map(PathBuf::from).map(|p| {
            p.join(format!(
                ".local/share/dcc-buddy/managed/vx/{PINNED_VX_VERSION}"
            ))
        })
    }
}

fn digest(path: &Path) -> Option<String> {
    let bytes = fs::read(path).ok()?;
    Some(format!("{:x}", Sha256::digest(bytes)))
}

fn command_for(path: &Path, args: &[&str]) -> Command {
    let script = path
        .extension()
        .and_then(|v| v.to_str())
        .is_some_and(|v| matches!(v.to_ascii_lowercase().as_str(), "cmd" | "bat"));
    let mut command = if cfg!(windows) && script {
        let mut c = Command::new("cmd");
        c.args(["/D", "/C"]).arg(path);
        c
    } else {
        Command::new(path)
    };
    command.args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    command
}

fn existing_managed_vx() -> Option<ManagedVx> {
    let expected = pinned_vx_sha256()?;
    let root = app_root()?;
    let exe = root.join(if cfg!(windows) { "vx.exe" } else { "vx" });
    (digest(&exe).as_deref() == Some(expected)).then(|| ManagedVx {
        exe,
        home: root.join("vx-home"),
        root,
    })
}

fn prepare_vx_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

fn publish_verified_binary(
    source: &Path,
    dest: &Path,
    expected_sha256: &str,
) -> Result<(), &'static str> {
    let parent = dest.parent().ok_or("managed_path_unavailable")?;
    fs::create_dir_all(parent).map_err(|_| "managed_path_unavailable")?;
    let temp = tempfile::NamedTempFile::new_in(parent).map_err(|_| "managed_copy_failed")?;
    fs::copy(source, temp.path()).map_err(|_| "managed_copy_failed")?;
    #[cfg(unix)]
    if let Ok(meta) = fs::metadata(source) {
        let _ = fs::set_permissions(temp.path(), meta.permissions());
    }
    if digest(temp.path()).as_deref() != Some(expected_sha256) {
        return Err("managed_copy_unverified");
    }
    temp.persist(dest).map_err(|_| "managed_copy_failed")?;
    Ok(())
}

// The four packaged targets can bootstrap without changing the user's PATH.
// Only the explicit installation command may fetch an archive.
fn vx_archive(target: &str) -> Option<crate::voice_runtime::ArtifactSpec> {
    let (os, arch, env, archive_hash) = match target {
        "x86_64-pc-windows-msvc" => (
            "windows",
            "x86_64",
            "msvc",
            "c1525c11f8ca590e284643413d495f4ec2901ea36d996fb911dafcf05cfe0d33",
        ),
        "aarch64-apple-darwin" => (
            "macos",
            "aarch64",
            "",
            "caf3f2f4d32b6534fdb713af86db80be7e354fde39920073b85caf4d02a4fb50",
        ),
        "x86_64-apple-darwin" => (
            "macos",
            "x86_64",
            "",
            "7dba3d7bc5838f94da0998dcc3962415c14110981a793290dd2b8609d754f7aa",
        ),
        "x86_64-unknown-linux-gnu" => (
            "linux",
            "x86_64",
            "gnu",
            "ebe1afe2f0d4a64918b1bf1b3273a7c5b32f21797d58daeddba5325692d74e9e",
        ),
        _ => return None,
    };
    let (extension, member) = if os == "windows" {
        ("zip", "vx.exe".to_owned())
    } else {
        ("tar.gz", format!("vx-{target}/vx"))
    };
    Some(crate::voice_runtime::ArtifactSpec {
        asset: format!("vx-{PINNED_VX_VERSION}-{target}.{extension}"),
        archive_sha256: Some(archive_hash.into()),
        archive_member: Some(member),
        sha256: pinned_vx_sha256_for_target(os, arch, env)?.into(),
        ..Default::default()
    })
}

fn host_archive() -> Option<crate::voice_runtime::ArtifactSpec> {
    let spec = vx_archive(crate::voice_runtime::current_target_key())?;
    (spec.sha256 == pinned_vx_sha256()?).then_some(spec)
}

fn bootstrap_vx(
    dest: &Path,
    spec: &crate::voice_runtime::ArtifactSpec,
    fetch: impl FnOnce(&str, u64) -> Result<Vec<u8>, String>,
) -> Result<(), &'static str> {
    let url = format!(
        "https://github.com/vx-org/vx/releases/download/v{PINNED_VX_VERSION}/{}",
        spec.asset
    );
    let bytes = fetch(&url, 32 * 1024 * 1024).map_err(|_| "dependency_install_failed")?;
    let files = crate::voice_runtime::validate_artifact_bytes(&bytes, spec)
        .map_err(|_| "vx_source_untrusted")?;
    let [file] = files.as_slice() else {
        return Err("vx_source_untrusted");
    };
    let parent = dest.parent().ok_or("managed_path_unavailable")?;
    fs::create_dir_all(parent).map_err(|_| "managed_path_unavailable")?;
    let staged = tempfile::NamedTempFile::new_in(parent).map_err(|_| "managed_copy_failed")?;
    fs::write(staged.path(), &file.bytes).map_err(|_| "managed_copy_failed")?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(staged.path(), fs::Permissions::from_mode(0o700))
            .map_err(|_| "managed_copy_failed")?;
    }
    publish_verified_binary(staged.path(), dest, &spec.sha256)
}

fn prepare_managed_vx() -> Result<ManagedVx, &'static str> {
    let _guard = prepare_vx_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(vx) = existing_managed_vx() {
        return Ok(vx);
    }
    let expected = pinned_vx_sha256().ok_or("vx_source_untrusted")?;
    let root = app_root().ok_or("managed_path_unavailable")?;
    let exe = root.join(if cfg!(windows) { "vx.exe" } else { "vx" });
    let source = crate::provisioner::agents::find_command("vx");
    if let Some(path) = source
        .as_ref()
        .filter(|p| digest(p).as_deref() == Some(expected))
    {
        publish_verified_binary(path, &exe, expected)?;
    } else if let Some(spec) = host_archive() {
        bootstrap_vx(&exe, &spec, crate::voice_runtime::http_fetch)?;
    } else {
        return Err(if source.is_some() {
            "vx_source_untrusted"
        } else {
            "vx_missing"
        });
    }
    Ok(ManagedVx {
        exe,
        home: root.join("vx-home"),
        root,
    })
}

fn limited_path() -> String {
    #[cfg(windows)]
    {
        format!(
            r"{};{}\System32;{}\System32\WindowsPowerShell\v1.0",
            std::env::var("SystemRoot").unwrap_or_default(),
            std::env::var("SystemRoot").unwrap_or_default(),
            std::env::var("SystemRoot").unwrap_or_default()
        )
    }
    #[cfg(not(windows))]
    {
        "/usr/bin:/bin".to_string()
    }
}

fn wait_child_with_timeout(child: &mut Child, timeout: Duration) -> Option<ExitStatus> {
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Some(status),
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(50)),
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
            _ => return None,
        }
    }
}

fn run_vx(vx: &ManagedVx, args: &[&str]) -> (bool, Option<i32>) {
    let mut child = match command_for(&vx.exe, args)
        .current_dir(&vx.root)
        .env("VX_HOME", &vx.home)
        .env("PATH", limited_path())
        .env("CI", "1")
        .env("VX_NO_UPDATE_CHECK", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    {
        Ok(v) => v,
        Err(_) => return (false, None),
    };
    match wait_child_with_timeout(&mut child, INSTALL_TIMEOUT) {
        Some(status) => (status.success(), status.code()),
        None => (false, None),
    }
}

fn parse_tool_path(text: &str) -> Option<PathBuf> {
    if let Ok(json) = serde_json::from_str::<Value>(text) {
        if let Some(path) = json_path(&json) {
            return Some(path);
        }
    }
    for line in text.lines() {
        let v = line
            .trim()
            .strip_prefix("path:")
            .unwrap_or(line.trim())
            .trim()
            .trim_matches('"');
        let p = PathBuf::from(v);
        if p.is_file() {
            return Some(p);
        }
    }
    None
}

fn managed_tool_path(vx: &ManagedVx, recipe: Recipe) -> Option<PathBuf> {
    let mut child = command_for(&vx.exe, recipe.probe_args)
        .current_dir(&vx.root)
        .env("VX_HOME", &vx.home)
        .env("PATH", limited_path())
        .env("CI", "1")
        .env("VX_NO_UPDATE_CHECK", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let stdout = child.stdout.take();
    let reader = stdout.map(|mut pipe| {
        thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = pipe.read_to_end(&mut buf);
            buf
        })
    });
    let status = wait_child_with_timeout(&mut child, PROBE_TIMEOUT);
    let out_bytes = reader
        .and_then(|handle| handle.join().ok())
        .unwrap_or_default();
    if !status.is_some_and(|s| s.success()) {
        return None;
    }
    let text = String::from_utf8_lossy(&out_bytes);
    parse_tool_path(&text)
}

pub(crate) fn managed_executable_for(agent_id: &str) -> Option<String> {
    let r = recipe(agent_id)?;
    if r.support != "vx" {
        return None;
    }
    let vx = existing_managed_vx()?;
    managed_tool_path(&vx, r).map(|path| path.to_string_lossy().into_owned())
}

fn json_path(value: &Value) -> Option<PathBuf> {
    match value {
        Value::Object(map) => {
            for key in ["path", "executable", "target"] {
                if let Some(Value::String(path)) = map.get(key) {
                    let path = PathBuf::from(path);
                    if path.is_file() {
                        return Some(path);
                    }
                }
            }
            map.values().find_map(json_path)
        }
        Value::Array(items) => items.iter().find_map(json_path),
        _ => None,
    }
}

pub fn plans() -> Vec<AgentInstallPlan> {
    let locations = crate::provisioner::agents::install_detection::InstallLocations::read(|key| {
        std::env::var_os(key)
    });
    let existing_vx = existing_managed_vx();
    let allowed = existing_vx.is_some()
        || (app_root().is_some() && host_archive().is_some())
        || pinned_vx_sha256().is_some_and(|expected| {
            crate::provisioner::agents::find_command("vx")
                .and_then(|p| digest(&p))
                .as_deref()
                == Some(expected)
        });
    RECIPES
        .iter()
        .map(|r| {
            let managed_executable = existing_vx
                .as_ref()
                .filter(|_| r.support == "vx")
                .and_then(|vx| managed_tool_path(vx, *r))
                .map(|path| path.to_string_lossy().into_owned());
            AgentInstallPlan {
                id: r.id,
                display_name: r.display_name,
                support: r.support,
                official_url: r.official_url,
                vx_tool: r.vx_tool,
                display_command: r.display_command,
                scope: if r.vx_tool.is_some() {
                    "vx_managed"
                } else {
                    "official"
                },
                managed_entrypoint_available: r.vx_tool.is_some(),
                managed_executable,
                // Node is a prerequisite, not an agent. File presence cannot verify its version.
                native_prerequisite_detected: r.id == "node" && locations.node_pair(),
                search_limited: locations.limited(),
                execution_allowed: allowed && r.vx_tool.is_some(),
                blocked_reason: if r.vx_tool.is_some() && !allowed {
                    Some("trusted_vx_0_9_38_required")
                } else {
                    None
                },
            }
        })
        .collect()
}

pub(crate) fn enrich_detected_agents(
    mut agents: Vec<crate::provisioner::agents::DetectedAgent>,
) -> Vec<crate::provisioner::agents::DetectedAgent> {
    let Some(vx) = existing_managed_vx() else {
        return agents;
    };
    for r in RECIPES
        .iter()
        .filter(|r| r.support == "vx" && r.binary_name.is_some())
    {
        let Some(path) = managed_tool_path(&vx, *r) else {
            continue;
        };
        let id = r.id;
        if let Some(agent) = agents.iter_mut().find(|a| a.id == id) {
            if agent
                .executable
                .as_deref()
                .is_some_and(|current| current != path.to_string_lossy())
            {
                agent.detected_from.push("PATH conflict preserved".into());
            }
            agent.managed_executable = Some(path.to_string_lossy().into_owned());
            if agent.executable.is_none() {
                agent.preferred_executable = Some(path.to_string_lossy().into_owned());
            }
            agent.detected_from.push("VX managed".into());
            agent.installed = true;
        } else if r.binary_name.is_some() {
            agents.push(crate::provisioner::agents::DetectedAgent {
                id: id.into(),
                display_name: r.display_name.into(),
                version: "VX managed".into(),
                installed: true,
                connected: false,
                config_path: None,
                supported_ingress: vec!["cli".into(), "dual".into()],
                supported_transports: vec!["acp".into()],
                executable: None,
                preferred_executable: Some(path.to_string_lossy().into_owned()),
                managed_executable: Some(path.to_string_lossy().into_owned()),
                default_args: Vec::new(),
                detected_from: vec!["VX managed".into()],
                provider_count: None,
                managed_config_supported: false,
            });
        }
    }
    agents
}

pub fn install(agent_id: &str) -> AgentInstallResult {
    let Some(r) = recipe(agent_id) else {
        return result(
            agent_id,
            ResultData {
                status: "unsupported",
                scope: "none",
                command: None,
                verified: false,
                current: false,
                managed: false,
                exit: None,
            },
        );
    };
    let Some(_tool) = r.vx_tool else {
        return result(
            agent_id,
            ResultData {
                status: "official_only",
                scope: "official",
                command: None,
                verified: false,
                current: false,
                managed: false,
                exit: None,
            },
        );
    };
    let vx = match prepare_managed_vx() {
        Ok(v) => v,
        Err(status) => {
            return result(
                agent_id,
                ResultData {
                    status,
                    scope: "none",
                    command: r.display_command,
                    verified: false,
                    current: false,
                    managed: false,
                    exit: None,
                },
            )
        }
    };
    if agent_id == "codebuddy" {
        let (node_ok, node_code) = run_vx(&vx, &["install", "node@22"]);
        if !node_ok {
            return result(
                agent_id,
                ResultData {
                    status: "dependency_install_failed",
                    scope: "vx_managed",
                    command: r.display_command,
                    verified: false,
                    current: false,
                    managed: false,
                    exit: node_code,
                },
            );
        }
    }
    let (success, code) = run_vx(&vx, r.install_args);
    let verified = success && managed_tool_path(&vx, r).is_some();
    result(
        agent_id,
        ResultData {
            status: if success {
                "completed"
            } else if code.is_none() {
                "timed_out_or_failed"
            } else {
                "failed"
            },
            scope: "vx_managed",
            command: r.display_command,
            verified,
            current: false,
            managed: verified,
            exit: code,
        },
    )
}

struct ResultData {
    status: &'static str,
    scope: &'static str,
    command: Option<&'static str>,
    verified: bool,
    current: bool,
    managed: bool,
    exit: Option<i32>,
}

fn result(agent_id: &str, data: ResultData) -> AgentInstallResult {
    AgentInstallResult {
        agent_id: agent_id.into(),
        status: data.status,
        scope: data.scope,
        command: data.command,
        verified_by_vx: data.verified,
        current_process_available: data.current,
        managed_entrypoint_available: data.managed,
        exit_code: data.exit,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bootstrap_rejects_invalid_downloads_before_replacing_files() {
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("existing");
        fs::write(&dest, b"original").unwrap();
        assert!(vx_archive("unsupported").is_none());
        let spec = vx_archive("x86_64-pc-windows-msvc").unwrap();
        assert_eq!(
            bootstrap_vx(&dest, &spec, |url, limit| {
                assert_eq!(url, "https://github.com/vx-org/vx/releases/download/v0.9.38/vx-0.9.38-x86_64-pc-windows-msvc.zip");
                assert_eq!(limit, 32 * 1024 * 1024);
                Err("offline".into())
            }),
            Err("dependency_install_failed")
        );
        assert_eq!(
            bootstrap_vx(&dest, &spec, |_, _| Ok(b"corrupt".to_vec())),
            Err("vx_source_untrusted")
        );
        assert_eq!(fs::read(&dest).unwrap(), b"original");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn bootstrap_verifies_member_before_publish() {
        use std::io::Write;
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("managed").join("vx.exe");
        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        zip.start_file("vx.exe", zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(b"fixture").unwrap();
        let bytes = zip.finish().unwrap().into_inner();
        let mut spec = vx_archive("x86_64-pc-windows-msvc").unwrap();
        spec.archive_sha256 = Some(format!("{:x}", Sha256::digest(&bytes)));
        assert_eq!(
            bootstrap_vx(&dest, &spec, |_, _| Ok(bytes.clone())),
            Err("vx_source_untrusted")
        );
        assert!(!dest.exists());
        spec.sha256 = format!("{:x}", Sha256::digest(b"fixture"));
        bootstrap_vx(&dest, &spec, |_, _| Ok(bytes)).unwrap();
        assert_eq!(fs::read(&dest).unwrap(), b"fixture");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(dest.metadata().unwrap().permissions().mode() & 0o777, 0o700);
        }
    }

    #[test]
    fn recipes_are_allowlisted() {
        assert_eq!(recipe("codex").unwrap().vx_tool, Some("codex"));
        assert!(recipe("agent").is_none());
        assert_eq!(recipe("codebuddy").unwrap().support, "vx");
    }
    #[test]
    fn plans_do_not_offer_system_scope() {
        assert!(plans().iter().all(|p| p.scope != "system"));
    }
    #[test]
    fn vx_digests_are_selected_by_target() {
        let win = pinned_vx_sha256_for_target("windows", "x86_64", "msvc").unwrap();
        let mac_arm = pinned_vx_sha256_for_target("macos", "aarch64", "").unwrap();
        let mac_x64 = pinned_vx_sha256_for_target("macos", "x86_64", "").unwrap();
        let linux_gnu_x64 = pinned_vx_sha256_for_target("linux", "x86_64", "gnu").unwrap();
        let linux_gnu_arm = pinned_vx_sha256_for_target("linux", "aarch64", "gnu").unwrap();
        let linux_musl_x64 = pinned_vx_sha256_for_target("linux", "x86_64", "musl").unwrap();
        let linux_musl_arm = pinned_vx_sha256_for_target("linux", "aarch64", "musl").unwrap();
        let unique: std::collections::HashSet<&str> = [
            win,
            mac_arm,
            mac_x64,
            linux_gnu_x64,
            linux_gnu_arm,
            linux_musl_x64,
            linux_musl_arm,
        ]
        .into_iter()
        .collect();
        assert_eq!(unique.len(), 7);
        assert!(pinned_vx_sha256_for_target("freebsd", "x86_64", "").is_none());
        assert!(pinned_vx_sha256_for_target("linux", "x86_64", "uclibc").is_none());
    }

    #[test]
    fn publish_verified_binary_is_atomic_and_rejects_mismatch() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("source.bin");
        let dest = dir.path().join("vx.bin");
        fs::write(&src, b"trusted-vx-payload").unwrap();
        let expected = digest(&src).unwrap();

        assert_eq!(
            publish_verified_binary(&src, &dest, "0000"),
            Err("managed_copy_unverified")
        );
        assert!(!dest.exists());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);

        // Replacing an existing corrupt file must succeed atomically.
        fs::write(&dest, b"corrupt-payload").unwrap();
        assert_eq!(publish_verified_binary(&src, &dest, &expected), Ok(()));
        assert_eq!(digest(&dest).as_deref(), Some(expected.as_str()));

        let handles: Vec<_> = (0..4)
            .map(|_| {
                let src = src.clone();
                let dest = dest.clone();
                let expected = expected.clone();
                thread::spawn(move || {
                    let _guard = prepare_vx_lock()
                        .lock()
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    publish_verified_binary(&src, &dest, &expected)
                })
            })
            .collect();
        for handle in handles {
            assert_eq!(handle.join().unwrap(), Ok(()));
        }
        assert_eq!(digest(&dest).as_deref(), Some(expected.as_str()));
    }

    #[test]
    fn wait_child_with_timeout_kills_stalled_process() {
        // Reuse this test binary so neither a shell nor a network utility can
        // exit early or leave a grandchild running after the timeout.
        const FIXTURE: &str = "DCC_BUDDY_STALLED_INSTALL_TEST_CHILD";
        if std::env::var_os(FIXTURE).is_some() {
            thread::sleep(Duration::from_secs(10));
            return;
        }
        let mut child = command_for(&std::env::current_exe().unwrap(), &[])
            .args([
                "--exact",
                "agent_install::tests::wait_child_with_timeout_kills_stalled_process",
            ])
            .env(FIXTURE, "1")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();

        let started = Instant::now();
        assert!(wait_child_with_timeout(&mut child, Duration::from_millis(200)).is_none());
        assert!(child.try_wait().unwrap().is_some());
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn parse_tool_path_reads_json_and_prefixed_lines() {
        let dir = tempfile::tempdir().unwrap();
        let bin = dir.path().join("tool.exe");
        fs::write(&bin, b"ok").unwrap();
        let json = serde_json::json!({ "path": bin.to_string_lossy() }).to_string();
        assert_eq!(parse_tool_path(&json).as_deref(), Some(bin.as_path()));
        let line = format!("path: \"{}\"\n", bin.to_string_lossy());
        assert_eq!(parse_tool_path(&line).as_deref(), Some(bin.as_path()));
        assert!(parse_tool_path("not a real path").is_none());
    }
}
