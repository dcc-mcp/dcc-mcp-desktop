//! First-use managed agent installation.
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

const PINNED_VX_VERSION: &str = "0.9.38";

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

fn prepare_managed_vx() -> Result<ManagedVx, &'static str> {
    if let Some(vx) = existing_managed_vx() {
        return Ok(vx);
    }
    let expected = pinned_vx_sha256().ok_or("vx_source_untrusted")?;
    let source = crate::provisioner::agents::find_command("vx").ok_or("vx_missing")?;
    if digest(&source).as_deref() != Some(expected) {
        return Err("vx_source_untrusted");
    }
    let root = app_root().ok_or("managed_path_unavailable")?;
    fs::create_dir_all(&root).map_err(|_| "managed_path_unavailable")?;
    let exe = root.join(if cfg!(windows) { "vx.exe" } else { "vx" });
    fs::copy(&source, &exe).map_err(|_| "managed_copy_failed")?;
    if digest(&exe).as_deref() != Some(expected) {
        return Err("managed_copy_unverified");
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
    let deadline = Instant::now() + Duration::from_secs(15 * 60);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return (status.success(), status.code()),
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(100)),
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return (false, None);
            }
            _ => return (false, None),
        }
    }
}

fn managed_tool_available(vx: &ManagedVx, recipe: Recipe) -> bool {
    run_vx(vx, recipe.probe_args).0
}

fn managed_tool_path(vx: &ManagedVx, recipe: Recipe) -> Option<PathBuf> {
    let out = command_for(&vx.exe, recipe.probe_args)
        .current_dir(&vx.root)
        .env("VX_HOME", &vx.home)
        .env("PATH", limited_path())
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    if let Ok(json) = serde_json::from_str::<Value>(&text) {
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
    let allowed = existing_managed_vx().is_some()
        || pinned_vx_sha256().is_some_and(|expected| {
            crate::provisioner::agents::find_command("vx")
                .and_then(|p| digest(&p))
                .as_deref()
                == Some(expected)
        });
    RECIPES
        .iter()
        .map(|r| AgentInstallPlan {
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
            execution_allowed: allowed && r.vx_tool.is_some(),
            blocked_reason: if r.vx_tool.is_some() && !allowed {
                Some("trusted_vx_0_9_38_required")
            } else {
                None
            },
        })
        .collect()
}

pub(crate) fn enrich_detected_agents(
    mut agents: Vec<crate::provisioner::agents::DetectedAgent>,
) -> Vec<crate::provisioner::agents::DetectedAgent> {
    let Some(vx) = existing_managed_vx() else {
        return agents;
    };
    for r in RECIPES.iter().filter(|r| r.support == "vx") {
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
    let verified = success && managed_tool_available(&vx, r) && managed_tool_path(&vx, r).is_some();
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
}
