//! Local configuration and Assistant broker shared by the UI and headless entry points.
use std::env;
use std::path::{Path, PathBuf};

pub mod app_migration;
#[cfg(windows)]
pub mod embedded_assistant;
pub mod handoff_ledger;
pub mod project_folder;
pub mod voice;
#[cfg(windows)]
pub mod windows_tcp;
pub use dcc_voice_bridge as voice_bridge;

/// Desktop chat and the embedded broker share one native microphone owner.
pub fn voice_manager() -> std::sync::Arc<voice::VoiceManager> {
    static VOICE: std::sync::OnceLock<std::sync::Arc<voice::VoiceManager>> =
        std::sync::OnceLock::new();
    VOICE.get_or_init(Default::default).clone()
}

pub const GATEWAY_PORT: u16 = 9_765;
pub const GATEWAY_PORT_ENV: &str = "DCC_MCP_GATEWAY_PORT";

pub fn configured_gateway_port() -> Result<u16, String> {
    match env::var(GATEWAY_PORT_ENV) {
        Ok(value) => parse_gateway_port(Some(&value)),
        Err(env::VarError::NotPresent) => parse_gateway_port(None),
        Err(env::VarError::NotUnicode(_)) => Err(format!(
            "{GATEWAY_PORT_ENV} must contain a decimal TCP port from 1 to 65535"
        )),
    }
}

pub fn parse_gateway_port(value: Option<&str>) -> Result<u16, String> {
    let Some(value) = value else {
        return Ok(GATEWAY_PORT);
    };
    if value.is_empty() || !value.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(format!(
            "{GATEWAY_PORT_ENV} must contain a decimal TCP port from 1 to 65535"
        ));
    }
    value
        .parse::<u16>()
        .ok()
        .filter(|port| *port != 0)
        .ok_or_else(|| {
            format!("{GATEWAY_PORT_ENV} must contain a decimal TCP port from 1 to 65535")
        })
}

/// Resolve the canonical DCC Buddy data root (`DCC_BUDDY_HOME` -> `DCC_BUDDY_DATA_DIR` -> `~/.dcc-buddy`).
/// Subsystems keep isolated subdirectories underneath (`cuemesh/`, `feed/`, `profiles/`, `logs/`, `artifacts/`).
pub fn resolve_dcc_buddy_home() -> PathBuf {
    for key in ["DCC_BUDDY_HOME", "DCC_BUDDY_DATA_DIR"] {
        if let Some(explicit) = std::env::var_os(key).filter(|v| !v.is_empty()) {
            return PathBuf::from(explicit);
        }
    }
    let home = if cfg!(windows) {
        std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))
    } else {
        std::env::var_os("HOME")
    };
    home.map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join(".dcc-buddy")
}

pub fn resolve_cuemesh_home() -> PathBuf {
    if let Some(explicit) = std::env::var_os("CUEMESH_HOME").filter(|v| !v.is_empty()) {
        return PathBuf::from(explicit);
    }
    resolve_dcc_buddy_home().join("cuemesh")
}

/// Resolve a program name the way a shell would. On Windows `codex` is usually a
/// `.cmd` shim from npm, which `Command::new` will not find on its own, and the
/// extensionless file next to it is a POSIX shim Windows cannot execute.
pub fn resolve_program(program: &Path) -> Option<PathBuf> {
    let bare = program.extension().is_none()
        && program
            .parent()
            .map(|parent| parent.as_os_str().is_empty())
            .unwrap_or(true);
    if !bare {
        return program.exists().then(|| program.to_path_buf());
    }

    let path_var = std::env::var_os("PATH").unwrap_or_default();
    let extensions: &[&str] = if cfg!(windows) {
        &[".exe", ".cmd", ".bat"]
    } else {
        &["", ".exe", ".cmd", ".bat"]
    };
    for directory in std::env::split_paths(&path_var) {
        for extension in extensions {
            let candidate = directory.join(format!("{}{extension}", program.display()));
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

pub fn startup_diagnostic(message: &str) {
    use std::io::Write;
    let Some(path) = std::env::var_os("DCC_MCP_DESKTOP_STARTUP_LOG") else {
        return;
    };
    if let Ok(mut log) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
    {
        let _ = writeln!(log, "{message}");
    }
}
