//! Pure decisions for opt-in native engine registration. No environment discovery or launches.

use std::collections::HashSet;
use std::path::{Component, Path, PathBuf, Prefix};

/// An alternate or test profile must not reach back into the operator's login home.
pub(crate) fn host_allowed(
    loopback: bool,
    development: bool,
    present: impl Fn(&str) -> bool,
) -> bool {
    loopback
        && !development
        && ![
            "DCC_MCP_DESKTOP_ISOLATED",
            "DCC_BUDDY_HOME",
            "DCC_BUDDY_DATA_DIR",
            "DCC_BUDDY_CUEMESH_PORT",
            "DCC_BUDDY_PORTABLE_RESERVATION",
            "DCC_BUDDY_PORTABLE_RECOVERY_FILE",
            "CI",
            "CUEMESH_HOME",
            "CUEMESH_DIR",
            "CUEMESH_DATABASE_URL",
            "CUEMESH_WEB_DIR",
            "CODEX_HOME",
            "CLAUDE_CONFIG_DIR",
            "OPENAI_BASE_URL",
            "ANTHROPIC_BASE_URL",
            "SSL_CERT_DIR",
            "SSL_CERT_FILE",
        ]
        .into_iter()
        .any(present)
}

pub(crate) fn local_path(path: &Path) -> bool {
    if !path.is_absolute()
        || !matches!(path.components().next(),
        Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_)))
    {
        return false;
    }
    let Some(tail) = path.to_str().and_then(|s| s.get(3..)) else {
        return false;
    };
    tail.split(['/', '\\']).all(|segment| {
        let stem = segment.split('.').next().unwrap_or("").to_ascii_uppercase();
        !segment.is_empty()
            && !segment.ends_with(['.', ' '])
            && !segment.contains([':', '*', '?', '"', '<', '>', '|'])
            && !segment.chars().any(char::is_control)
            && !matches!(stem.as_str(), "CON" | "NUL" | "AUX" | "PRN")
            && !(stem.len() == 4
                && stem.as_bytes()[3].is_ascii_digit()
                && (stem.starts_with("COM") || stem.starts_with("LPT")))
    })
}

pub(crate) fn canonical_match(requested: &Path, canonical: &Path) -> bool {
    canonical
        .to_str()
        .and_then(|s| s.strip_prefix(r"\\?\"))
        .map(Path::new)
        .is_some_and(|path| local_path(path) && path == requested)
}

pub(crate) fn profile_matches(
    profile: &Path,
    selected: &Path,
    home: &Path,
    workspace: &Path,
) -> bool {
    [profile, selected, home, workspace]
        .into_iter()
        .all(local_path)
        && selected == profile
        && home == profile.join(".dcc-buddy/cuemesh")
        && workspace == home.join("workspace")
}

pub(crate) fn source_matches<S: AsRef<str>>(
    agent: &str,
    manifest: &str,
    path: &str,
    ids: &[S],
) -> bool {
    matches!(ids, [id] if id.as_ref() == agent)
        && matches!(
            (agent, manifest, path),
            (
                "voxy-lead",
                "dcc-desktop-voxy-lead",
                "desktop-voxy-lead.cuemesh.yaml"
            ) | ("dcc-main", "dcc-desktop-preview", "desktop.cuemesh.yaml")
        )
}

pub(crate) fn matches_bundled(actual: &str, expected: &str) -> bool {
    actual.replace("\r\n", "\n") == expected.replace("\r\n", "\n")
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Engine {
    Claude,
    Codex,
}

impl Engine {
    pub(crate) fn id(self) -> &'static str {
        match self {
            Self::Claude => "claude-code",
            Self::Codex => "codex",
        }
    }

    pub(crate) fn program(self) -> &'static str {
        match self {
            Self::Claude => "claude.exe",
            Self::Codex => "codex.exe",
        }
    }

    pub(crate) fn signed_by(self, organization: &str, original_name: &str) -> bool {
        original_name.eq_ignore_ascii_case(self.program())
            && match self {
                Self::Claude => matches!(organization, "Anthropic, PBC" | "Anthropic PBC"),
                Self::Codex => matches!(organization, "OpenAI, L.L.C." | "OpenAI OpCo, LLC"),
            }
    }

    /// Direct native binaries only. Never interpret a shell shim, package script or PATH entry.
    fn candidates(self, profile: &Path) -> Vec<PathBuf> {
        let npm = profile.join("AppData/Roaming/npm/node_modules");
        let mut files = vec![profile.join(".local/bin").join(self.program())];
        let (target, platform) = match std::env::consts::ARCH {
            "x86_64" => ("x86_64-pc-windows-msvc", "x64"),
            "aarch64" => ("aarch64-pc-windows-msvc", "arm64"),
            _ => return files,
        };
        match self {
            Self::Claude => {
                files.push(npm.join("@anthropic-ai/claude-code/bin/claude.exe"));
                files.push(npm.join(format!(
                    "@anthropic-ai/claude-code-win32-{platform}/claude.exe"
                )));
                files.push(profile.join("AppData/Local/Programs/ClaudeCode/claude.exe"));
            }
            Self::Codex => {
                let package = npm.join("@openai/codex");
                let binary = format!("vendor/{target}/codex/codex.exe");
                files.push(package.join(&binary));
                files.push(
                    npm.join(format!("@openai/codex-win32-{platform}"))
                        .join(&binary),
                );
                files.push(
                    package
                        .join(format!("node_modules/@openai/codex-win32-{platform}"))
                        .join(binary),
                );
            }
        }
        files
    }

    pub(crate) fn select_program<T>(
        self,
        profile: &Path,
        managed: &[(String, PathBuf)],
        mut inspect: impl FnMut(&Path) -> Option<(String, String, T)>,
    ) -> Option<(PathBuf, T)> {
        if !local_path(profile) {
            return None;
        }
        let mut candidates = self.candidates(profile);
        // Keep this boundary aligned with agent_install's pinned Windows VX root.
        // The installer attests VX, so the provider must still pass its own signature check.
        let root = profile.join("AppData/Local/Dcc Buddy/managed/vx/0.9.38");
        for (id, path) in managed {
            if id == self.id()
                && local_path(path)
                && path.ends_with(self.program())
                && (path.parent() == Some(root.as_path())
                    || path.starts_with(root.join("vx-home/store")))
                && !candidates.contains(path)
            {
                candidates.push(path.clone());
            }
        }
        let mut verified = candidates.into_iter().filter_map(|path| {
            let (publisher, original_name, pin) = inspect(&path)?;
            self.signed_by(&publisher, &original_name)
                .then_some((path, pin))
        });
        let only = verified.next()?;
        verified.next().is_none().then_some(only)
    }

    /// Project only IDs declared for this provider. Do not interpret capabilities, URLs or defaults.
    pub(crate) fn models<'a>(self, values: impl IntoIterator<Item = &'a str>) -> Vec<String> {
        let mut seen = HashSet::new();
        let mut models = Vec::new();
        for id in values {
            let known = match self {
                Self::Claude => {
                    id.starts_with("claude-") || matches!(id, "sonnet" | "haiku" | "opus")
                }
                Self::Codex => {
                    id.starts_with("gpt-")
                        || id.starts_with("codex-")
                        || (id.starts_with('o')
                            && id.as_bytes().get(1).is_some_and(u8::is_ascii_digit))
                }
            };
            if !known
                || id.len() > 128
                || !id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
                || !id.as_bytes().last().is_some_and(u8::is_ascii_alphanumeric)
                || !seen.insert(id)
            {
                continue;
            }
            if models.len() == 256 {
                return Vec::new();
            }
            models.push(id.to_owned());
        }
        models
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_normal_owning_host_may_inspect_provider_paths() {
        let profile = Path::new(r"E:\Synthetic\Owner");
        let home = profile.join(".dcc-buddy/cuemesh");
        let workspace = home.join("workspace");
        let allowed = |key: &str| host_allowed(true, false, |name| name == key);
        assert!(allowed(""));
        for key in [
            "DCC_MCP_DESKTOP_ISOLATED",
            "DCC_BUDDY_HOME",
            "DCC_BUDDY_DATA_DIR",
            "CUEMESH_HOME",
            "CUEMESH_DATABASE_URL",
            "CUEMESH_DIR",
            "CUEMESH_WEB_DIR",
            "CODEX_HOME",
            "CLAUDE_CONFIG_DIR",
            "DCC_BUDDY_CUEMESH_PORT",
            "DCC_BUDDY_PORTABLE_RESERVATION",
            "DCC_BUDDY_PORTABLE_RECOVERY_FILE",
            "CI",
            "OPENAI_BASE_URL",
            "ANTHROPIC_BASE_URL",
            "SSL_CERT_DIR",
            "SSL_CERT_FILE",
        ] {
            assert!(!allowed(key), "{key}");
        }
        assert!(!host_allowed(false, false, |_| false));
        assert!(!host_allowed(true, true, |_| false));
        assert!(profile_matches(profile, profile, &home, &workspace));
        assert!(!profile_matches(
            profile,
            Path::new(r"E:\Synthetic\Other"),
            &home,
            &workspace
        ));
        assert!(!profile_matches(
            profile,
            profile,
            &home,
            Path::new("workspace")
        ));
        assert!(!profile_matches(
            profile,
            profile,
            &home.join("preview"),
            &workspace
        ));
    }

    #[test]
    fn reject_ambiguous_paths_before_accessing_the_filesystem() {
        for path in [
            r"claude.exe",
            r".\codex.exe",
            r"E:codex.exe",
            r"\bin\claude.exe",
            r"\\host\share\codex.exe",
            r"\\?\E:\bin\codex.exe",
            r"\\.\pipe\claude",
            r"E:\bad\..\codex.exe",
            r"E:\bin\.\codex.exe",
            r"E:\bin\codex.exe:other",
            r"E:\root.\codex.exe",
            r"E:\root \codex.exe",
            r"E:\nul\codex.exe",
        ] {
            assert!(!local_path(Path::new(path)), "{path}");
        }
        assert!(local_path(Path::new(
            r"E:\Synthetic\Owner\.local\bin\claude.exe"
        )));
    }

    #[test]
    fn provider_identity_is_more_than_an_executable_basename() {
        assert!(Engine::Claude.signed_by("Anthropic, PBC", "claude.exe"));
        assert!(Engine::Codex.signed_by("OpenAI, L.L.C.", "Codex.exe"));
        for (signer, name) in [
            ("OpenAI, L.L.C.", "other.exe"),
            ("Anthropic, PBC", "codex.exe"),
            ("OpenAI, L.L.C. (Test)", "codex.exe"),
            ("", "codex.exe"),
            ("OpenAI, L.L.C.", "node.exe"),
        ] {
            assert!(!Engine::Codex.signed_by(signer, name));
        }
        for engine in [Engine::Claude, Engine::Codex] {
            let profile = Path::new(r"E:\Synthetic\Owner");
            let files = engine.candidates(profile);
            assert!(!files.is_empty());
            for path in files {
                assert!(local_path(&path) && path.starts_with(profile));
                assert_eq!(path.file_name().unwrap(), engine.program());
                assert!(!path.starts_with(profile.join(".dcc-buddy")));
            }
        }
    }

    #[test]
    fn require_a_single_verified_native_program_and_keep_its_pin() {
        let profile = Path::new(r"E:\Synthetic\Owner");
        let engine = Engine::Codex;
        let expected = profile.join(".local/bin/codex.exe");
        let identity = || ("OpenAI, L.L.C.".to_owned(), "codex.exe".to_owned(), 17);
        assert_eq!(engine.id(), "codex");
        assert_eq!(Engine::Claude.id(), "claude-code");
        assert_eq!(
            engine.select_program(profile, &[], |path| (path == expected).then(identity)),
            Some((expected.clone(), 17))
        );
        assert!(engine
            .select_program(profile, &[], |_| Some(identity()))
            .is_none());
        assert!(engine
            .select_program(profile, &[], |_| None::<(String, String, i32)>)
            .is_none());
        assert!(Engine::Claude
            .select_program(profile, &[], |_| Some(identity()))
            .is_none());
        assert!(engine
            .select_program(
                Path::new("workspace"),
                &[],
                |_| -> Option<(String, String, ())> {
                    panic!("a relative candidate reached identity verification")
                }
            )
            .is_none());
    }

    #[test]
    fn managed_lookup_is_only_a_hint_inside_the_pinned_installation() {
        let profile = Path::new(r"E:\Synthetic\Owner");
        let root = profile.join("AppData/Local/Dcc Buddy/managed/vx/0.9.38/vx-home/store");
        let program = root.join("codex/1.2.3/codex.exe");
        let hints = [
            ("claude-code".to_owned(), root.join("wrong/codex.exe")),
            ("codex".to_owned(), profile.join("preview/codex.exe")),
            ("codex".to_owned(), root.join("bin/codex.cmd")),
            ("codex".to_owned(), root.join("../codex.exe")),
            ("codex".to_owned(), program.clone()),
            ("codex".to_owned(), program.clone()),
        ];
        let check = |path: &Path| {
            if path == program {
                Some(("OpenAI OpCo, LLC".to_owned(), "codex.exe".to_owned(), ()))
            } else {
                assert!(!hints.iter().any(|(_, hint)| hint == path));
                None
            }
        };
        assert!(Engine::Codex
            .select_program(profile, &hints, check)
            .is_some());
        assert!(Engine::Codex
            .select_program(profile, &hints, |_| None::<(String, String, ())>)
            .is_none());
    }

    #[test]
    fn canonical_paths_cannot_cross_a_parent_or_change_the_filename() {
        let expected = Path::new(r"E:\Synthetic\Owner\.local\bin\codex.exe");
        assert!(canonical_match(
            expected,
            Path::new(r"\\?\E:\Synthetic\Owner\.local\bin\codex.exe")
        ));
        for other in [
            r"\\?\E:\Synthetic\Preview\.local\bin\codex.exe",
            r"\\?\E:\Synthetic\Owner\.local\bin\other.exe",
            r"\\?\UNC\share\bin\codex.exe",
        ] {
            assert!(!canonical_match(expected, Path::new(other)));
        }
    }

    #[test]
    fn do_not_authorize_customized_or_duplicate_sources() {
        let shipped = "name: QA\ncommand: [claude]\n";
        assert!(matches_bundled(
            "name: QA\r\ncommand: [claude]\r\n",
            shipped
        ));
        for changed in [
            "name: QA\ncommand: [other]\n",
            "name: QA\ncommand: [claude]\nenv: {}\n",
            "name: QA\ncommand: [claude]\n# customized\n",
            "",
        ] {
            assert!(!matches_bundled(changed, shipped));
        }
        assert!(source_matches(
            "voxy-lead",
            "dcc-desktop-voxy-lead",
            "desktop-voxy-lead.cuemesh.yaml",
            &["voxy-lead"]
        ));
        assert!(source_matches(
            "dcc-main",
            "dcc-desktop-preview",
            "desktop.cuemesh.yaml",
            &["dcc-main"]
        ));
        for (id, path, ids) in [
            ("other", "desktop.cuemesh.yaml", vec!["dcc-main"]),
            (
                "dcc-desktop-preview",
                "other/desktop.cuemesh.yaml",
                vec!["dcc-main"],
            ),
            (
                "dcc-desktop-preview",
                "desktop.cuemesh.yaml",
                vec!["dcc-main", "other"],
            ),
            (
                "dcc-desktop-preview",
                "desktop.cuemesh.yaml",
                vec!["dcc-main", "dcc-main"],
            ),
        ] {
            assert!(!source_matches("dcc-main", id, path, &ids));
        }
        assert!(!source_matches(
            "codex",
            "dcc-desktop-codex",
            "desktop-codex.cuemesh.yaml",
            &["codex"]
        ));
    }

    #[test]
    fn models_must_be_exact_bounded_provider_declarations() {
        assert_eq!(
            Engine::Codex.models(["gpt-qa", "gpt-qa", "o3-qa"]),
            ["gpt-qa", "o3-qa"]
        );
        assert_eq!(
            Engine::Claude.models(["claude-qa-v1", "sonnet"]),
            ["claude-qa-v1", "sonnet"]
        );
        for engine in [Engine::Claude, Engine::Codex] {
            assert!(engine.models([]).is_empty());
            for id in [
                "auto",
                "default",
                "",
                "-test",
                "--help",
                "gpt-qa ",
                "claude-qa\n",
                "sk-fixture",
                "https://invalid",
                "gpt-qa/other",
                "other:claude",
                "../claude",
                "*",
                "null",
            ] {
                assert!(engine.models([id]).is_empty(), "{id}");
            }
        }
        assert!(Engine::Codex.models(["claude-qa-v1"]).is_empty());
        assert!(Engine::Claude.models(["gpt-qa"]).is_empty());
        let many = (0..257).map(|i| format!("gpt-{i}")).collect::<Vec<_>>();
        assert!(Engine::Codex
            .models(many.iter().map(String::as_str))
            .is_empty());
        assert!(Engine::Codex
            .models([format!("gpt-{}", "x".repeat(125)).as_str()])
            .is_empty());
    }
}
