use serde::Serialize;
use serde_json::Value;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize)]
pub struct DetectedAgent {
    pub id: String,
    pub display_name: String,
    pub version: String,
    pub installed: bool,
    pub connected: bool,
    pub config_path: Option<String>,
    pub supported_ingress: Vec<String>,
    pub supported_transports: Vec<String>,
    pub executable: Option<String>,
    pub default_args: Vec<String>,
    pub detected_from: Vec<String>,
    pub provider_count: Option<usize>,
    pub managed_config_supported: bool,
}

const OWNED_MARKER: &str = "dcc-mcp-desktop";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Ingress {
    Cli,
    Mcp,
    Dual,
}

impl Ingress {
    fn parse(value: &str) -> Result<Self, String> {
        match value {
            "cli" => Ok(Self::Cli),
            "mcp" => Ok(Self::Mcp),
            "dual" => Ok(Self::Dual),
            _ => Err(format!("unsupported ingress mode: {value}")),
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Cli => "cli",
            Self::Mcp => "mcp",
            Self::Dual => "dual",
        }
    }
}

#[derive(Debug, Clone)]
pub struct ProvisionOutput {
    pub changed_files: Vec<String>,
    pub backup_files: Vec<String>,
    pub message: String,
}

pub fn scan() -> Vec<DetectedAgent> {
    candidates()
        .into_iter()
        .map(|candidate| candidate.detect())
        .collect()
}

fn candidates() -> Vec<AgentCandidate> {
    vec![
        AgentCandidate::new(
            "codex",
            "Codex",
            "codex",
            vec![".codex/config.toml", ".codex/skills"],
            vec!["cli", "dual"],
            vec!["mcp"],
        ),
        AgentCandidate::new(
            "claude-code",
            "Claude Code",
            "claude",
            vec![".claude/settings.json", ".claude/plugins"],
            vec!["cli", "dual"],
            vec!["mcp"],
        ),
        AgentCandidate::new(
            "codebuddy",
            "CodeBuddy",
            "codebuddy",
            vec![".codebuddy"],
            vec!["cli", "dual"],
            vec!["acp"],
        ),
        AgentCandidate::config_only("workbuddy", "WorkBuddy", vec![".workbuddy"]),
        AgentCandidate::new(
            "gemini-cli",
            "Gemini CLI",
            "gemini",
            vec![".gemini/settings.json", ".gemini"],
            vec!["cli", "dual"],
            vec!["acp", "mcp"],
        ),
        AgentCandidate::new(
            "opencode",
            "OpenCode",
            "opencode",
            vec![".config/opencode", ".opencode"],
            vec!["cli", "dual"],
            vec!["acp", "mcp"],
        ),
        AgentCandidate::new(
            "cursor",
            "Cursor",
            "cursor",
            vec![".cursor/mcp.json", ".cursor"],
            vec!["mcp", "dual"],
            vec!["mcp", "stream"],
        ),
        AgentCandidate::new(
            "kimi-cli",
            "Kimi CLI",
            "kimi",
            vec![".kimi", ".kimi/config.json"],
            vec!["cli", "dual"],
            vec!["acp", "mcp"],
        ),
        AgentCandidate::new(
            "qwen-code",
            "Qwen Code",
            "qwen",
            vec![".qwen", ".qwen/settings.json"],
            vec!["cli", "dual"],
            vec!["acp", "mcp"],
        ),
        AgentCandidate::new(
            "goose",
            "Goose",
            "goose",
            vec![".config/goose", ".goose"],
            vec!["cli", "dual"],
            vec!["acp", "mcp"],
        ),
        AgentCandidate::new(
            "github-copilot",
            "GitHub Copilot",
            "copilot",
            vec![".copilot", ".config/gh"],
            vec!["cli", "dual"],
            vec!["acp", "mcp"],
        ),
        AgentCandidate::new(
            "hermes-agent",
            "Hermes Agent",
            "hermes",
            vec![".hermes", ".config/hermes"],
            vec!["cli", "dual"],
            vec!["acp", "mcp"],
        ),
        AgentCandidate::new(
            "kiro-cli",
            "Kiro CLI",
            "kiro-cli",
            vec![".kiro", ".config/kiro"],
            vec!["cli", "dual"],
            vec!["acp", "mcp"],
        ),
        AgentCandidate::new(
            "openclaw",
            "OpenClaw",
            "openclaw",
            vec![".openclaw", ".config/openclaw"],
            vec!["cli", "dual"],
            vec!["acp", "mcp"],
        ),
        AgentCandidate::new(
            "pi",
            "Pi",
            "pi",
            vec![".pi", ".config/pi"],
            vec!["cli", "dual"],
            vec!["acp", "mcp"],
        ),
        AgentCandidate::new(
            "magpie",
            "Magpie Gateway",
            "magpie",
            vec![".config/magpie/providers.json", ".config/magpie"],
            vec!["mcp", "dual"],
            vec!["stream", "mcp"],
        ),
    ]
}

struct AgentCandidate {
    id: &'static str,
    display_name: &'static str,
    command: Option<&'static str>,
    config_paths: Vec<&'static str>,
    supported_ingress: Vec<&'static str>,
    supported_transports: Vec<&'static str>,
}

impl AgentCandidate {
    fn new(
        id: &'static str,
        display_name: &'static str,
        command: &'static str,
        config_paths: Vec<&'static str>,
        supported_ingress: Vec<&'static str>,
        supported_transports: Vec<&'static str>,
    ) -> Self {
        Self {
            id,
            display_name,
            command: Some(command),
            config_paths,
            supported_ingress,
            supported_transports,
        }
    }

    fn config_only(
        id: &'static str,
        display_name: &'static str,
        config_paths: Vec<&'static str>,
    ) -> Self {
        Self {
            id,
            display_name,
            command: None,
            config_paths,
            supported_ingress: vec![],
            supported_transports: vec![],
        }
    }

    fn detect(&self) -> DetectedAgent {
        let (executable_path, blocked) = self.command.map(discover_command).unwrap_or_default();
        let paths = self
            .config_paths
            .iter()
            .map(|relative| home_config_path(relative))
            .collect::<Vec<_>>();
        let mut result = self.detect_with(executable_path, paths, agent_config_path(self.id).ok());
        if blocked {
            result.detected_from.push("not_executable".to_string());
        }
        result
    }

    fn detect_with(
        &self,
        executable_path: Option<PathBuf>,
        paths: Vec<PathBuf>,
        owned_path: Option<PathBuf>,
    ) -> DetectedAgent {
        let command_installed = executable_path.is_some();
        let existing_path = paths.iter().find(|path| path.exists());
        let config_installed = existing_path.is_some();
        let installed = command_installed || config_installed;
        let mut detected_from = Vec::new();
        if command_installed {
            detected_from.push("PATH".to_string());
        }
        if config_installed {
            detected_from.push("config".to_string());
        }
        if owned_path
            .as_deref()
            .is_some_and(|path| config_contains(path, OWNED_MARKER))
        {
            detected_from.push("dcc-mcp config".to_string());
        }
        let provider_count = if self.id == "magpie" {
            existing_path.and_then(read_provider_count)
        } else {
            None
        };

        DetectedAgent {
            id: self.id.to_string(),
            display_name: self.display_name.to_string(),
            version: if command_installed {
                // CueMesh owns runtime and login probes. Never spawn arbitrary PATH entries at boot.
                "detected".to_string()
            } else if config_installed {
                "config detected".to_string()
            } else {
                "not detected".to_string()
            },
            installed,
            connected: paths.iter().any(|path| config_contains(path, OWNED_MARKER))
                || owned_path
                    .as_deref()
                    .is_some_and(|path| config_contains(path, OWNED_MARKER)),
            config_path: existing_path.map(|path| path.to_string_lossy().into_owned()),
            supported_ingress: self
                .supported_ingress
                .iter()
                .map(|value| (*value).to_string())
                .collect(),
            supported_transports: self
                .supported_transports
                .iter()
                .map(|value| (*value).to_string())
                .collect(),
            executable: executable_path.map(|path| path.to_string_lossy().into_owned()),
            default_args: self.default_args(),
            detected_from,
            provider_count,
            managed_config_supported: owned_path.is_some(),
        }
    }

    fn default_args(&self) -> Vec<String> {
        match self.id {
            "gemini-cli" | "codebuddy" => vec!["--acp".to_string()],
            "opencode" => vec!["acp".to_string()],
            "kimi-cli" => vec!["acp".to_string()],
            _ => Vec::new(),
        }
    }
}

pub fn provision(agent_id: &str, mode: &str, enabled: bool) -> Result<ProvisionOutput, String> {
    if agent_id.trim().is_empty() {
        return Err("agent id cannot be empty".to_string());
    }
    let ingress = Ingress::parse(mode)?;
    let gateway = if enabled {
        Some(format!(
            "http://{}:{}",
            crate::sidecar::GATEWAY_HOST,
            crate::sidecar::configured_gateway_port()?
        ))
    } else {
        None
    };
    let path = agent_config_path(agent_id)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("failed to create {}: {error}", parent.display()))?;
    }
    let backup_files = backup_file(&path)?;
    let content = managed_config_content(
        agent_id,
        ingress,
        gateway.as_deref(),
        path.extension().and_then(|value| value.to_str()) == Some("md"),
    );
    fs::write(&path, content)
        .map_err(|error| format!("failed to write {}: {error}", path.display()))?;
    Ok(ProvisionOutput {
        changed_files: vec![path.to_string_lossy().into_owned()],
        backup_files,
        message: format!("Updated owned dcc-mcp configuration for {agent_id}."),
    })
}

fn managed_config_content(
    agent_id: &str,
    ingress: Ingress,
    gateway: Option<&str>,
    markdown: bool,
) -> String {
    if markdown {
        if let Some(gateway) = gateway {
            format!(
                "# Managed by {OWNED_MARKER}\n{{\n  \"agent\": \"{agent_id}\",\n  \"ingress\": \"{}\",\n  \"gateway\": \"{}\"\n}}\n",
                ingress.as_str(), gateway
            )
        } else {
            format!("# Managed by {OWNED_MARKER}\n{{\n  \"agent\": \"{agent_id}\",\n  \"enabled\": false\n}}\n")
        }
    } else if let Some(gateway) = gateway {
        serde_json::json!({
            "_managed_by": OWNED_MARKER,
            "agent": agent_id,
            "ingress": ingress.as_str(),
            "gateway": gateway,
            "cuemesh_artifacts_mcp": "http://127.0.0.1:7474/mcp"
        })
        .to_string()
    } else {
        serde_json::json!({
            "_managed_by": OWNED_MARKER,
            "agent": agent_id,
            "enabled": false
        })
        .to_string()
    }
}

fn home_config_path(relative: &str) -> PathBuf {
    let home = env::var("USERPROFILE")
        .or_else(|_| env::var("HOME"))
        .unwrap_or_else(|_| ".".to_string());
    PathBuf::from(home).join(relative)
}

fn read_provider_count(path: &PathBuf) -> Option<usize> {
    let content = fs::read_to_string(path).ok()?;
    let value: Value = serde_json::from_str(&content).ok()?;
    value
        .get("providers")
        .and_then(Value::as_object)
        .map(|providers| providers.len())
}

fn agent_config_path(agent_id: &str) -> Result<PathBuf, String> {
    match agent_id {
        "codex" => Ok(home_config_path(".codex/skills/dcc-mcp/SKILL.md")),
        "claude-code" => Ok(home_config_path(
            ".claude/plugins/dcc-mcp/.claude-plugin/plugin.json",
        )),
        "gemini-cli" => Ok(home_config_path(".gemini/dcc-mcp.json")),
        "opencode" => Ok(home_config_path(".config/opencode/dcc-mcp.json")),
        "cursor" => Ok(home_config_path(".cursor/dcc-mcp.json")),
        "kimi-cli" => Ok(home_config_path(".kimi/dcc-mcp.json")),
        "qwen-code" => Ok(home_config_path(".qwen/dcc-mcp.json")),
        "goose" => Ok(home_config_path(".config/goose/dcc-mcp.json")),
        "github-copilot" => Ok(home_config_path(".copilot/dcc-mcp.json")),
        "hermes-agent" => Ok(home_config_path(".hermes/dcc-mcp.json")),
        "kiro-cli" => Ok(home_config_path(".kiro/dcc-mcp.json")),
        "openclaw" => Ok(home_config_path(".openclaw/dcc-mcp.json")),
        "pi" => Ok(home_config_path(".pi/dcc-mcp.json")),
        "magpie" => Ok(home_config_path(".config/magpie/dcc-mcp.json")),
        _ => Err(format!("unsupported agent id: {agent_id}")),
    }
}

fn backup_file(path: &Path) -> Result<Vec<String>, String> {
    if !path.exists() {
        return Ok(Vec::new());
    }
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let backup = path.with_extension(format!("dcc-mcp-desktop-{timestamp}.bak"));
    fs::copy(path, &backup)
        .map_err(|error| format!("failed to back up {}: {error}", path.display()))?;
    Ok(vec![backup.to_string_lossy().into_owned()])
}

fn config_contains(path: &Path, needle: &str) -> bool {
    fs::read_to_string(path)
        .map(|content| content.contains(needle))
        .unwrap_or(false)
}

// Mirror CueMesh's WorkBuddy Code aliases without treating the desktop app as a CLI.
fn discover_command(command: &str) -> (Option<PathBuf>, bool) {
    let explicit = (command == "codebuddy")
        .then(|| env::var_os("WORKBUDDY_CODE_BIN"))
        .flatten()
        .map(|s| s.to_string_lossy().trim().to_owned())
        .filter(|s| !s.is_empty());
    let paths = env::var_os("PATH").unwrap_or_default();
    resolve_command(
        command,
        explicit.as_deref().map(Path::new),
        env::split_paths(&paths),
    )
}

fn resolve_command(
    command: &str,
    explicit: Option<&Path>,
    paths: impl Iterator<Item = PathBuf>,
) -> (Option<PathBuf>, bool) {
    let mut blocked = false;
    let roots: Vec<_> = paths.filter(|p| p.is_absolute()).collect();
    let names = match explicit {
        Some(path) if path.is_absolute() => vec![path.to_path_buf()],
        Some(path)
            if matches!(
                path.components().next(),
                Some(std::path::Component::Normal(_))
            ) && path.components().count() == 1 =>
        {
            vec![path.to_path_buf()]
        }
        Some(_) => return (None, true),
        None if command == "codebuddy" => ["codebuddy", "workbuddy-code", "codebuddy-code"]
            .into_iter()
            .map(PathBuf::from)
            .collect(),
        None => vec![PathBuf::from(command)],
    };
    for name in names {
        let bases = if name.is_absolute() {
            vec![name]
        } else {
            roots.iter().map(|dir| dir.join(&name)).collect()
        };
        for base in bases {
            let files = if cfg!(windows) && base.extension().is_none() {
                ["exe", "cmd", "bat", "com"]
                    .map(|ext| base.with_extension(ext))
                    .to_vec()
            } else {
                vec![base]
            };
            for path in files {
                let Ok(meta) = path.metadata() else { continue };
                if is_executable(&path, &meta) {
                    return (Some(path), false);
                }
                blocked = true;
            }
        }
    }
    (None, blocked)
}

fn is_executable(_path: &Path, meta: &fs::Metadata) -> bool {
    if !meta.is_file() || meta.len() == 0 {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(windows)]
    {
        _path
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| {
                matches!(
                    ext.to_ascii_lowercase().as_str(),
                    "exe" | "cmd" | "bat" | "com"
                )
            })
    }
    #[cfg(not(any(unix, windows)))]
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workbuddy_aliases_are_metadata_only_and_never_override_an_explicit_path() {
        let root = env::temp_dir().join(format!("dcc-buddy-path-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        let resolve = |explicit| resolve_command("codebuddy", explicit, [root.clone()].into_iter());
        assert_eq!(resolve(None), (None, false));
        for invalid in [".", "..", "relative/command"] {
            assert_eq!(resolve(Some(Path::new(invalid))), (None, true));
        }
        for name in ["workbuddy-code", "codebuddy-code", "codebuddy"] {
            let path = if cfg!(windows) {
                root.join(name).with_extension("cmd")
            } else {
                root.join(name)
            };
            fs::write(&path, "").unwrap();
            assert_eq!(resolve(None), (None, true));
            fs::write(&path, "test fixture").unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                assert_eq!(resolve(None), (None, true));
                fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
            }
            assert_eq!(resolve(None), (Some(path.clone()), false));
            assert_eq!(resolve(Some(Path::new("unknown"))), (None, false));
            fs::remove_file(path).unwrap();
        }
        fs::remove_dir(root).unwrap();
    }

    #[test]
    fn owned_agent_config_uses_the_selected_gateway() {
        let gateway = "http://127.0.0.1:19865";
        let json: Value = serde_json::from_str(&managed_config_content(
            "codebuddy",
            Ingress::Mcp,
            Some(gateway),
            false,
        ))
        .unwrap();
        assert_eq!(json["gateway"], gateway);
        let markdown = managed_config_content("codex", Ingress::Dual, Some(gateway), true);
        assert!(markdown.contains(&format!("\"gateway\": \"{gateway}\"")));
        assert!(!managed_config_content("codex", Ingress::Dual, None, true).contains("gateway"));
    }

    #[test]
    fn workbuddy_config_does_not_make_codebuddy_appear_installed() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = env::temp_dir().join(format!(
            "dcc-agent-discovery-{}-{nonce}",
            std::process::id()
        ));
        let workbuddy_config = root.join(".workbuddy");
        fs::create_dir_all(&workbuddy_config).unwrap();
        let agents = candidates();
        assert!(agents
            .iter()
            .find(|candidate| candidate.id == "workbuddy")
            .unwrap()
            .command
            .is_none());
        let inspect = |id: &str| {
            let candidate = agents.iter().find(|candidate| candidate.id == id).unwrap();
            let paths = candidate
                .config_paths
                .iter()
                .map(|path| root.join(path))
                .collect();
            candidate.detect_with(None, paths, None)
        };
        let codebuddy = inspect("codebuddy");
        let workbuddy = inspect("workbuddy");
        assert!(!codebuddy.installed);
        assert!(codebuddy.executable.is_none());
        assert!(!codebuddy.managed_config_supported);
        assert!(workbuddy.installed);
        assert_eq!(workbuddy.version, "config detected");
        assert!(workbuddy.executable.is_none());
        assert!(workbuddy.supported_transports.is_empty());
        assert!(!workbuddy.managed_config_supported);
        fs::remove_dir(&workbuddy_config).unwrap();
        fs::remove_dir(&root).unwrap();
    }
}
