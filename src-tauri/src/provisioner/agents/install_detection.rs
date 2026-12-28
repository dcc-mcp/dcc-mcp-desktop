//! Metadata-only installation hints. These paths are never returned to a launcher.
use std::ffi::OsString;
use std::path::{Path, PathBuf};

pub(crate) struct InstallLocations {
    roots: Vec<PathBuf>,
    local_apps: Option<PathBuf>,
    programs: Vec<PathBuf>,
    codebuddy_pinned: bool,
    limited: bool,
}

fn local_root(path: &Path) -> bool {
    if !path.is_absolute()
        || path
            .components()
            .any(|part| matches!(part, std::path::Component::ParentDir))
    {
        return false;
    }
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        matches!(path.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_)))
    }
    #[cfg(not(windows))]
    true
}

fn has_command(root: &Path, command: &str) -> bool {
    #[cfg(windows)]
    let extensions = ["exe", "cmd", "bat", "com"];
    #[cfg(not(windows))]
    let extensions = [""];
    extensions.iter().any(|extension| {
        let file = root.join(command).with_extension(extension);
        let Ok(metadata) = file.symlink_metadata() else {
            return false;
        };
        if !metadata.is_file() || metadata.len() == 0 {
            return false;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            metadata.permissions().mode() & 0o111 != 0
        }
        #[cfg(not(unix))]
        true
    })
}

// NVM for Windows keeps global package shims inside individual version directories.
// Inspect one bounded directory level and never infer which version is active.
fn nvm_versions(root: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(root) else {
        return vec![];
    };
    entries
        .take(64)
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name();
            let version = name.to_str()?.strip_prefix('v')?;
            let mut parts = version.split('.');
            let number = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
            if !(0..3).all(|_| parts.next().is_some_and(number)) || parts.next().is_some() {
                return None;
            }
            entry.file_type().ok()?.is_dir().then(|| entry.path())
        })
        .collect()
}

impl InstallLocations {
    pub(crate) fn read(get: impl Fn(&str) -> Option<OsString>) -> Self {
        let base = |key| get(key).map(PathBuf::from).filter(|path| local_root(path));
        let path = get("PATH").unwrap_or_default();
        let mut roots: Vec<_> = std::env::split_paths(&path)
            .filter(|p| local_root(p))
            .collect();
        let home = if cfg!(windows) {
            base("USERPROFILE").or_else(|| base("HOME"))
        } else {
            base("HOME")
        };
        let system = base("SystemRoot");
        let limited = home.is_none()
            || roots
                .iter()
                .all(|p| system.as_ref().is_some_and(|sys| p.starts_with(sys)));
        let local_apps = base("LOCALAPPDATA");
        let mut add = |dir: Option<PathBuf>, children: &[&str]| {
            if let Some(dir) = dir {
                for child in children {
                    let path = dir.join(child);
                    if !roots.contains(&path) {
                        roots.push(path);
                    }
                }
            }
        };
        add(home.clone(), &[".local/bin", ".bun/bin", ".opencode/bin"]);
        add(base("PNPM_HOME"), &[""]);
        add(base("VOLTA_HOME"), &["bin"]);
        if cfg!(windows) {
            add(home, &["scoop/shims", "AppData/Roaming/npm"]);
            add(base("APPDATA"), &["npm"]);
            add(
                local_apps.clone(),
                &[
                    "pnpm",
                    "Volta/bin",
                    "Microsoft/WinGet/Links",
                    "Programs/nodejs",
                ],
            );
            add(base("ProgramFiles"), &["nodejs"]);
            add(base("ProgramFiles(x86)"), &["nodejs"]);
            add(base("NVM_SYMLINK"), &[""]);
            if let Some(root) =
                base("NVM_HOME").or_else(|| base("ProgramFiles").map(|p| p.join("nvm")))
            {
                roots.extend(nvm_versions(&root));
            }
        }
        let programs = [
            local_apps.as_ref().map(|p| p.join("Programs")),
            base("ProgramFiles"),
            base("ProgramFiles(x86)"),
        ]
        .into_iter()
        .flatten()
        .collect();
        let codebuddy_pinned =
            get("WORKBUDDY_CODE_BIN").is_some_and(|v| !v.to_string_lossy().trim().is_empty());
        Self {
            roots,
            local_apps,
            programs,
            codebuddy_pinned,
            limited,
        }
    }

    pub(crate) fn limited(&self) -> bool {
        self.limited
    }

    // Only called after the existing launch resolver has returned no executable.
    pub(crate) fn hint(
        &self,
        id: &str,
        command: Option<&str>,
        blocked: bool,
    ) -> Option<&'static str> {
        if self.codebuddy_pinned && id == "codebuddy" {
            return Some("not_executable");
        }
        if command.is_some_and(|name| self.found(name)) {
            return Some("local executable");
        }
        if id == "antigravity" && self.found("antigravity") {
            // The IDE launcher is not the agy chat command.
            return Some("desktop app");
        }
        if cfg!(windows) {
            let app = match id {
                "workbuddy" => Some("WorkBuddy"),
                "cursor" => Some("Cursor"),
                "antigravity" => Some("Antigravity"),
                _ => None,
            };
            if app.is_some_and(|name| {
                self.programs.iter().any(|root| {
                    root.join(name)
                        .join(format!("{name}.exe"))
                        .symlink_metadata()
                        .is_ok_and(|meta| meta.is_file() && meta.len() > 0)
                })
            }) {
                return Some("desktop app");
            }
        }
        if blocked {
            return Some("not_executable");
        }
        self.limited.then_some("limited search")
    }

    fn found(&self, command: &str) -> bool {
        let names: &[&str] = match command {
            "codebuddy" => &["codebuddy", "workbuddy-code", "codebuddy-code"],
            "copilot" => &["copilot", "gh-copilot"],
            "cursor-agent" => &["cursor-agent", "cursor-cli"],
            _ => &[command],
        };
        let matches = |root: &Path| names.iter().any(|name| has_command(root, name));
        if self.roots.iter().any(|root| matches(root)) {
            return true;
        }
        if cfg!(windows) && matches!(command, "agy" | "antigravity") {
            for root in &self.programs {
                let app = root.join("Antigravity");
                if matches(&app.join("resources/app/bin")) || matches(&app.join("bin")) {
                    return true;
                }
            }
        }
        let Some(local) = &self.local_apps else {
            return false;
        };
        let folders: &[&str] = match command {
            "agy" => &["agy/bin"],
            "cursor-agent" => &["cursor-agent", "Programs/cursor/resources/app/bin"],
            _ => &[],
        };
        folders.iter().any(|folder| matches(&local.join(folder)))
    }

    pub(crate) fn node_pair(&self) -> bool {
        self.roots
            .iter()
            .any(|root| has_command(root, "node") && has_command(root, "npm"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct Fixture(PathBuf, std::cell::RefCell<Vec<PathBuf>>);

    impl Drop for Fixture {
        fn drop(&mut self) {
            for file in self.1.get_mut().drain(..) {
                let _ = fs::remove_file(&file);
                for dir in file
                    .ancestors()
                    .skip(1)
                    .take_while(|p| p.starts_with(&self.0))
                {
                    let _ = fs::remove_dir(dir);
                }
            }
            let _ = fs::remove_dir(&self.0);
        }
    }

    impl Fixture {
        fn new() -> Self {
            let nonce = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let root = std::env::temp_dir().join(format!("buddy-install-{nonce}"));
            fs::create_dir(&root).unwrap();
            Self(root, std::cell::RefCell::new(vec![]))
        }

        fn add(&self, path: &str) -> PathBuf {
            let item = self.0.join(path);
            fs::create_dir_all(item.parent().unwrap()).unwrap();
            fs::write(&item, b"inert fixture").unwrap();
            self.1.borrow_mut().push(item.clone());
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&item, fs::Permissions::from_mode(0o700)).unwrap();
            }
            item
        }

        fn inventory(&self) -> InstallLocations {
            InstallLocations::read(|key| match key {
                "USERPROFILE" | "HOME" => Some(self.0.clone().into_os_string()),
                "ProgramFiles" => Some(self.0.join("Programs").into_os_string()),
                "LOCALAPPDATA" => Some(self.0.join("Local").into_os_string()),
                "APPDATA" => Some(self.0.join("Roaming").into_os_string()),
                "PATH" => Some(self.0.join("path").into_os_string()),
                _ => None,
            })
        }
    }

    #[test]
    fn local_commands_do_not_require_configuration_or_a_shell() {
        let fixture = Fixture::new();
        let locations = fixture.inventory();
        assert!(!locations.limited());
        assert!(!locations.found("claude"));
        fixture.add(if cfg!(windows) {
            ".local/bin/claude.exe"
        } else {
            ".local/bin/claude"
        });
        assert!(locations.found("claude"));
        assert!(!locations.found("codex"));
    }

    #[cfg(windows)]
    #[test]
    fn finds_user_shims_and_machine_installs_when_process_path_is_stale() {
        let fixture = Fixture::new();
        let locations = fixture.inventory();
        for (file, command) in [
            ("Programs/nodejs/claude.cmd", "claude"),
            ("Roaming/npm/gemini.cmd", "gemini"),
            ("Local/pnpm/codex.cmd", "codex"),
            ("Local/Volta/bin/opencode.exe", "opencode"),
            ("Local/Microsoft/WinGet/Links/copilot.exe", "copilot"),
            (
                "Local/Programs/Antigravity/resources/app/bin/agy.cmd",
                "agy",
            ),
            ("scoop/shims/openclaw.cmd", "openclaw"),
            (".bun/bin/qwen.exe", "qwen"),
            ("Roaming/npm/workbuddy-code.cmd", "codebuddy"),
            ("Roaming/npm/cursor-agent.cmd", "cursor-agent"),
        ] {
            assert!(
                !locations.found(command),
                "unexpected preexisting fixture: {command}"
            );
            fixture.add(file);
            assert!(locations.found(command), "missed {command}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn configuration_desktop_apps_and_invalid_shims_do_not_establish_a_cli() {
        let fixture = Fixture::new();
        let locations = fixture.inventory();
        fixture.add("Roaming/npm/cursor.exe");
        fixture.add("Roaming/npm/agent.cmd");
        fixture.add("Roaming/npm/workbuddy.exe");
        fixture.add("Roaming/npm/claude.ps1");
        let empty = fixture.add("Roaming/npm/codebuddy.cmd");
        fs::write(empty, []).unwrap();
        fs::create_dir(fixture.0.join("Roaming/npm/codex.exe")).unwrap();
        for command in ["cursor-agent", "codebuddy", "codex", "claude"] {
            assert!(!locations.found(command));
        }
        fs::remove_dir(fixture.0.join("Roaming/npm/codex.exe")).unwrap();
    }

    #[test]
    fn missing_or_relative_scope_is_inconclusive() {
        let locations = InstallLocations::read(|_| None);
        assert!(locations.limited());
        assert!(!locations.found("codex"));
        let relative = InstallLocations::read(|_| Some("relative".into()));
        assert!(relative.limited());
        assert!(!relative.found("codex"));
    }

    #[cfg(windows)]
    #[test]
    fn checks_known_per_user_and_versioned_roots_without_searching_arbitrary_folders() {
        let fixture = Fixture::new();
        fixture.add("Local/cursor-agent/cursor-agent.cmd");
        fixture.add("Local/agy/bin/agy.exe");
        fixture.add("Programs/nvm/v24.21.0/openclaw.cmd");
        fixture.add("Programs/nvm/other/claude.cmd");
        fixture.add("Programs/nvm/v1.2.3/unrelated/codex.cmd");
        let locations = fixture.inventory();
        for tool in ["cursor-agent", "agy", "openclaw"] {
            assert!(locations.found(tool), "missed {tool}");
        }
        assert!(!locations.found("claude"));
        assert!(!locations.found("codex"));
    }

    #[cfg(windows)]
    #[test]
    fn a_system_only_path_is_not_proof_of_absence() {
        let fixture = Fixture::new();
        let locations = InstallLocations::read(|key| match key {
            "SystemRoot" => Some(fixture.0.join("Windows").into_os_string()),
            "PATH" => Some(fixture.0.join("Windows/System32").into_os_string()),
            "USERPROFILE" => Some(fixture.0.clone().into_os_string()),
            _ => None,
        });
        assert!(locations.limited());
    }

    #[cfg(windows)]
    #[test]
    fn desktop_apps_are_display_evidence_only_and_never_become_cli_aliases() {
        let fixture = Fixture::new();
        fixture.add("Local/Programs/WorkBuddy/WorkBuddy.exe");
        fixture.add("Local/Programs/cursor/Cursor.exe");
        let locations = fixture.inventory();
        assert_eq!(
            locations.hint("workbuddy", None, false),
            Some("desktop app")
        );
        assert_eq!(
            locations.hint("cursor", Some("cursor-agent"), false),
            Some("desktop app")
        );
        assert_eq!(locations.hint("codebuddy", Some("codebuddy"), false), None);
        assert!(!locations.found("cursor-agent"));
    }

    #[cfg(windows)]
    #[test]
    fn never_substitutes_a_secondary_install_for_a_missing_explicit_codebuddy_binary() {
        let fixture = Fixture::new();
        fixture.add("Local/pnpm/workbuddy-code.cmd");
        let locations = InstallLocations::read(|key| match key {
            "LOCALAPPDATA" | "USERPROFILE" => Some(fixture.0.join("Local").into_os_string()),
            "WORKBUDDY_CODE_BIN" => Some(fixture.0.join("missing.exe").into_os_string()),
            _ => None,
        });
        assert_eq!(
            locations.hint("codebuddy", Some("codebuddy"), false),
            Some("not_executable")
        );
    }

    #[cfg(windows)]
    #[test]
    fn antigravity_launchers_are_distinct_from_the_agy_command() {
        for file in [
            "path/antigravity.cmd",
            "Local/Programs/Antigravity/Antigravity.exe",
            "Local/Programs/Antigravity/resources/app/bin/antigravity.cmd",
            "Programs/Antigravity/bin/antigravity.exe",
        ] {
            let fixture = Fixture::new();
            fixture.add(file);
            let locations = fixture.inventory();
            assert_eq!(
                locations.hint("antigravity", Some("agy"), false),
                Some("desktop app")
            );
            assert!(!locations.found("agy"));
            assert!(!locations.found("gemini"));
        }
    }

    #[cfg(windows)]
    #[test]
    fn antigravity_requires_an_actual_file_and_never_uses_gemini_as_proof() {
        let fixture = Fixture::new();
        let locations = fixture.inventory();
        fixture.add("path/gemini.cmd");
        fixture.add(".gemini/antigravity/settings.json");
        fixture.add("Programs/Other/agy.exe");
        let empty = fixture.add("Local/Programs/Antigravity/bin/antigravity.cmd");
        fs::write(empty, []).unwrap();
        assert_eq!(locations.hint("antigravity", Some("agy"), false), None);
        assert_eq!(
            locations.hint("antigravity", Some("agy"), true),
            Some("not_executable")
        );
        fixture.add("Programs/Antigravity/resources/app/bin/agy.cmd");
        assert_eq!(
            locations.hint("antigravity", Some("agy"), false),
            Some("local executable")
        );
    }

    #[cfg(windows)]
    #[test]
    fn a_node_prerequisite_requires_a_matching_npm_companion() {
        let fixture = Fixture::new();
        let locations = fixture.inventory();
        fixture.add("path/node.exe");
        fixture.add("Roaming/npm/npm.cmd");
        assert!(!locations.node_pair());
        fixture.add("path/npm.cmd");
        assert!(locations.node_pair());
    }
}
