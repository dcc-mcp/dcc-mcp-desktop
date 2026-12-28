use serde::{Deserialize, Serialize};
#[cfg(test)]
use serde_json::Value;
use std::env;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub(crate) mod install_detection;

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
    pub preferred_executable: Option<String>,
    pub managed_executable: Option<String>,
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
    let locations = install_detection::InstallLocations::read(|key| env::var_os(key));
    candidates()
        .into_iter()
        .map(|candidate| candidate.detect(&locations))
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
            "cursor-agent",
            vec![".cursor/mcp.json", ".cursor"],
            vec!["mcp", "dual"],
            vec!["mcp", "stream"],
        ),
        AgentCandidate::new(
            "antigravity",
            "Google Antigravity",
            "agy",
            vec![".gemini/antigravity", ".gemini/settings.json"],
            vec!["cli", "dual"],
            vec!["acp"],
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
            vec![".config/magpie"],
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

    fn detect(&self, locations: &install_detection::InstallLocations) -> DetectedAgent {
        let (executable_path, blocked) = self.command.map(discover_command).unwrap_or_default();
        let paths = self
            .config_paths
            .iter()
            .map(|relative| home_config_path(relative))
            .collect::<Vec<_>>();
        let mut result = self.detect_with(executable_path, paths, agent_config_path(self.id).ok());
        // Installation hints must never promote a new path to a launchable command.
        if result.executable.is_none() {
            if let Some(hint) = locations.hint(self.id, self.command, blocked) {
                result.detected_from.push(hint.into());
            }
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
        let magpie = self.id == "magpie";
        let existing_path = paths
            .iter()
            .find(|path| if magpie { path.is_dir() } else { path.exists() });
        let config_installed = existing_path.is_some();
        let installed = command_installed || config_installed;
        let mut detected_from = Vec::new();
        if command_installed {
            detected_from.push("PATH".to_string());
        }
        if config_installed {
            detected_from.push("config".to_string());
        }
        // Magpie's directory is only an installation hint. Provider data is
        // private and cannot establish a Desktop binding.
        let owned = owned_path.as_deref().is_some_and(|path| {
            if magpie {
                magpie_binding_enabled(path)
            } else {
                config_contains(path, OWNED_MARKER)
            }
        });
        if owned {
            detected_from.push("dcc-mcp config".to_string());
        }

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
            connected: owned
                || (!magpie && paths.iter().any(|path| config_contains(path, OWNED_MARKER))),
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
            preferred_executable: None,
            managed_executable: None,
            default_args: self.default_args(),
            detected_from,
            provider_count: None,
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

#[derive(Deserialize)]
struct MagpieBinding {
    #[serde(rename = "_managed_by")]
    owner: String,
    agent: String,
    ingress: String,
    gateway: String,
    #[serde(default = "binding_enabled_by_default")]
    enabled: bool,
}

// managed_config_content omits enabled for active bindings.
fn binding_enabled_by_default() -> bool {
    true
}

fn magpie_binding_enabled(path: &Path) -> bool {
    const MAX_BYTES: u64 = 64 * 1024;
    if path.file_name().is_none_or(|name| name != "dcc-mcp.json")
        || !path
            .symlink_metadata()
            .is_ok_and(|meta| meta.is_file() && meta.len() <= MAX_BYTES)
    {
        return false;
    }
    let Ok(file) = fs::File::open(path) else {
        return false;
    };
    // Bound the read itself even if the file grows after the metadata check.
    let mut bytes = Vec::new();
    if file.take(MAX_BYTES + 1).read_to_end(&mut bytes).is_err() || bytes.len() as u64 > MAX_BYTES {
        return false;
    }
    let Ok(binding) = serde_json::from_slice::<MagpieBinding>(&bytes) else {
        return false;
    };
    binding.enabled
        && binding.owner == OWNED_MARKER
        && binding.agent == "magpie"
        && matches!(binding.ingress.as_str(), "mcp" | "dual")
        && binding
            .gateway
            .strip_prefix("http://")
            .filter(|authority| !authority.contains('%'))
            .and_then(|authority| authority.parse::<std::net::SocketAddr>().ok())
            .is_some_and(|address| address.ip().is_loopback() && address.port() != 0)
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

pub(crate) fn find_command(command: &str) -> Option<PathBuf> {
    let probe = if cfg!(windows) { "where" } else { "which" };
    let mut process = std::process::Command::new(probe);
    process.arg(command);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        process.creation_flags(0x08000000);
    }
    let output = process.output().ok()?;
    if !output.status.success() {
        return None;
    }
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .next()
        .map(|value| PathBuf::from(value.trim()))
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

    fn inspect_fixture(id: &str, unrelated: Option<&str>, binding: Option<&str>) -> DetectedAgent {
        let root = tempfile::tempdir().unwrap();
        let owned = root.path().join("dcc-mcp.json");
        let mut paths = vec![root.path().to_path_buf()];
        if let Some(content) = unrelated {
            let other = root.path().join("unrelated.json");
            fs::write(&other, content).unwrap();
            paths.insert(0, other);
        }
        if let Some(content) = binding {
            fs::write(&owned, content).unwrap();
        }
        candidates()
            .into_iter()
            .find(|candidate| candidate.id == id)
            .unwrap()
            .detect_with(None, paths, Some(owned))
    }

    fn check_magpie(binding: &str, expected: bool) {
        let result = inspect_fixture("magpie", None, Some(binding));
        assert_eq!(result.connected, expected);
        assert_eq!(
            result.detected_from.iter().any(|s| s == "dcc-mcp config"),
            expected
        );
    }

    #[test]
    fn magpie_uses_only_the_directory_for_installation_discovery() {
        let candidate = candidates().into_iter().find(|c| c.id == "magpie").unwrap();
        assert_eq!(candidate.config_paths, [".config/magpie"]);
        let result = inspect_fixture("magpie", None, None);
        assert!(result.installed);
        assert!(!result.connected);
        assert_eq!(result.provider_count, None);
    }

    #[test]
    fn magpie_does_not_count_providers_or_trust_markers_in_unrelated_files() {
        let unrelated = r#"{"providers":{"fixture":{}},"note":"dcc-mcp-desktop"}"#;
        let result = inspect_fixture("magpie", Some(unrelated), None);
        assert_eq!(result.provider_count, None);
        assert!(!result.connected);
        assert_eq!(result.detected_from, ["config"]);
    }

    #[test]
    fn magpie_honors_the_desktop_writer_and_explicit_disable() {
        for ingress in [Ingress::Mcp, Ingress::Dual] {
            let content =
                managed_config_content("magpie", ingress, Some("http://127.0.0.1:19865"), false);
            check_magpie(&content, true);
            let mut binding: Value = serde_json::from_str(&content).unwrap();
            binding["enabled"] = true.into();
            check_magpie(&binding.to_string(), true);
            binding["enabled"] = false.into();
            check_magpie(&binding.to_string(), false);
            check_magpie(
                &managed_config_content("magpie", ingress, None, false),
                false,
            );
        }
    }

    #[test]
    fn magpie_rejects_unowned_malformed_or_ambiguous_bindings() {
        for bad in [
            "dcc-mcp-desktop",
            r#"{"note":"dcc-mcp-desktop"}"#,
            r#"{"_managed_by":"dcc-mcp-desktop"}"#,
        ] {
            check_magpie(bad, false);
        }
        let valid =
            managed_config_content("magpie", Ingress::Mcp, Some("http://[::1]:65535"), false);
        for (field, value) in [
            ("_managed_by", Value::from("other")),
            ("agent", Value::from("other")),
            ("ingress", Value::from("cli")),
            ("enabled", Value::from("true")),
            ("enabled", Value::from(1)),
            ("enabled", Value::Null),
        ] {
            let mut binding: Value = serde_json::from_str(&valid).unwrap();
            binding[field] = value;
            check_magpie(&binding.to_string(), false);
        }
        check_magpie(
            &valid.replacen('{', r#"{"enabled":false,"enabled":true,"#, 1),
            false,
        );
    }

    #[test]
    fn magpie_requires_an_http_loopback_socket_address() {
        for gateway in ["http://127.0.0.1:1", "http://[::1]:65535"] {
            check_magpie(
                &managed_config_content("magpie", Ingress::Mcp, Some(gateway), false),
                true,
            );
        }
        for gateway in [
            "https://127.0.0.1:12",
            "http://localhost:12",
            "http://127.0.0.1",
            "http://127.0.0.1:0",
            "http://[::1]:65536",
            "http://0.0.0.0:12",
            "http://192.0.2.1:12",
            "http://[::]:12",
            "http://[::1%1]:12",
            "http://127.0.0.1:12/mcp",
            "http://127.0.0.1:12?x",
            "http://127.0.0.1:12#x",
            "http://user@127.0.0.1:12",
            "http://127.0.0.1.example.invalid:12",
        ] {
            check_magpie(
                &managed_config_content("magpie", Ingress::Mcp, Some(gateway), false),
                false,
            );
        }
    }

    #[test]
    fn magpie_never_accepts_a_truncated_binding() {
        let mut text =
            managed_config_content("magpie", Ingress::Mcp, Some("http://127.0.0.1:12"), false);
        text.push_str(&" ".repeat(64 * 1024 - text.len()));
        check_magpie(&text, true);
        text.push(' ');
        check_magpie(&text, false);
    }

    #[test]
    fn other_agents_keep_marker_discovery() {
        assert!(inspect_fixture("codex", Some(OWNED_MARKER), None).connected);
        assert!(inspect_fixture("codex", None, Some(OWNED_MARKER)).connected);
        assert!(!inspect_fixture("codex", None, None).connected);
    }
}
