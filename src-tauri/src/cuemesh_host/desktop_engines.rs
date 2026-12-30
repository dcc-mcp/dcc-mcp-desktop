//! Host-only engine enrollment. The server still owns authentication, policy,
//! consent, per-session revisions and the isolated launch at confirmed send.
mod local;
mod policy_program;
mod signature;
mod trust;

use super::{
    apply_managed_command, build_voxy_lead_manifest_with_lookup, DesktopSeed, ManifestSet,
    TEMPLATE_ANTIGRAVITY, TEMPLATE_CODEBUDDY, TEMPLATE_CODEX, TEMPLATE_MAIN,
};
use cuemesh_server::DesktopEngine;
use local::Pinned;
use serde::Deserialize;
use std::env;
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, Runtime};
use trust::{matches_bundled, Engine};

pub(super) struct Sources {
    profile: PathBuf,
    managed: Vec<(String, PathBuf)>,
    manifests: Vec<(&'static str, Pinned)>,
}

pub(super) struct Scope {
    profile: PathBuf,
    managed: Vec<(String, PathBuf)>,
    agents: Vec<String>,
    policy_agents: Vec<(String, Engine)>,
    acp_agents: Vec<&'static str>,
}

pub(super) type PolicyProgram = (String, &'static str, PathBuf, Option<PathBuf>);

pub(super) struct Registration {
    pub agents: Vec<String>,
    pub engines: Vec<DesktopEngine>,
    pub pins: Vec<Pinned>,
    pub policy_programs: Vec<PolicyProgram>,
}

impl Sources {
    pub(super) fn capture<R: Runtime>(
        app: &AppHandle<R>,
        home: &Path,
        loopback: bool,
        seed: DesktopSeed,
        gateway: &str,
    ) -> Option<Self> {
        if seed.lead.is_empty()
            || !trust::host_allowed(loopback, cfg!(test) || tauri::is_dev(), |key| {
                env::var_os(key).is_some()
            })
        {
            return None;
        }
        let selected = PathBuf::from(env::var_os("USERPROFILE")?);
        let profile = app.path().home_dir().ok()?;
        let workspace = env::var_os("CUEMESH_WORKSPACE")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join("workspace"));
        if !trust::profile_matches(&profile, &selected, home, &workspace)
            || env::var_os("HOME").is_some_and(|path| Path::new(&path) != profile)
        {
            return None;
        }

        let dir = home.join("manifests");
        let mut manifests = Vec::new();
        let main = TEMPLATE_MAIN.replace("__DCC_MCP_GATEWAY_URL__", &format!("{gateway}/mcp"));
        let codex = TEMPLATE_CODEX.replace("__DCC_MCP_GATEWAY_URL__", &format!("{gateway}/mcp"));
        let managed_codex = seed
            .managed
            .iter()
            .find(|(id, _)| id == "codex")
            .and_then(|(_, program)| program.to_str());
        let managed = apply_managed_command(
            &codex,
            "[codex, app-server]",
            managed_codex,
            &["app-server"],
        );
        let native = |program: &str| {
            build_voxy_lead_manifest_with_lookup(gateway, |name| name == program, |_| None)
        };
        for (id, name, templates) in [
            ("dcc-main", "desktop.cuemesh.yaml", vec![main]),
            ("codex", "desktop-codex.cuemesh.yaml", vec![codex, managed]),
            (
                "antigravity",
                "desktop-antigravity.cuemesh.yaml",
                vec![TEMPLATE_ANTIGRAVITY
                    .replace("__DCC_MCP_GATEWAY_URL__", &format!("{gateway}/mcp"))],
            ),
            (
                "codebuddy",
                "desktop-codebuddy.cuemesh.yaml",
                vec![TEMPLATE_CODEBUDDY
                    .replace("__DCC_MCP_GATEWAY_URL__", &format!("{gateway}/mcp"))],
            ),
            (
                "voxy-lead",
                "desktop-voxy-lead.cuemesh.yaml",
                vec![seed.lead, native("claude"), native("codex")],
            ),
        ] {
            let Some(file) = Pinned::open(&dir.join(name)) else {
                continue;
            };
            let Some(text) = file.contents(64 * 1024) else {
                continue;
            };
            if templates
                .iter()
                .any(|template| matches_bundled(&text, template))
            {
                manifests.push((id, file));
            }
        }
        (!manifests.is_empty()).then_some(Self {
            profile,
            manifests,
            managed: seed.managed,
        })
    }

    pub(super) fn bind(self, set: &ManifestSet, primary: bool) -> Option<Scope> {
        if !primary {
            return None;
        }
        let mut agents = Vec::new();
        let mut policy_agents = Vec::new();
        let mut acp_agents = Vec::new();
        for (id, _pin) in self.manifests {
            let owners = set.manifests_for(id);
            let [owner] = owners.as_slice() else { continue };
            let mut matching = set.team.agents.iter().filter(|agent| agent.id == id);
            let Some(agent) = matching.next() else {
                continue;
            };
            if matching.next().is_some() || agent.enabled == Some(false) {
                continue;
            }
            if trust::source_matches(id, &owner.id, &owner.path, &owner.agent_ids) {
                agents.push(id.to_owned());
            } else if !matches!(id, "codex" | "antigravity" | "codebuddy")
                || owner.id != format!("dcc-desktop-{id}")
                || owner.path != format!("desktop-{id}.cuemesh.yaml")
                || owner.agent_ids.as_slice() != [id]
            {
                continue;
            }
            if let Some(entry) = agent
                .entrypoints
                .get("acp")
                .filter(|e| e.endpoint.is_none())
            {
                if matches!(id, "antigravity" | "codebuddy") {
                    acp_agents.push(id);
                    continue;
                }
                let engine = match entry.extra.get("protocol").and_then(|value| value.as_str()) {
                    Some("codex-app-server") => Engine::Codex,
                    Some("claude-cli") => Engine::Claude,
                    _ => continue,
                };
                policy_agents.push((id.to_owned(), engine));
            }
        }
        (!agents.is_empty() || !policy_agents.is_empty() || !acp_agents.is_empty()).then_some(
            Scope {
                profile: self.profile,
                managed: self.managed,
                agents,
                policy_agents,
                acp_agents,
            },
        )
    }
}

impl Scope {
    pub(super) fn discover(self) -> Option<Registration> {
        let mut engines = Vec::new();
        let mut pins = Vec::new();
        let mut policy_programs = Vec::new();
        for id in self.acp_agents {
            match id {
                "antigravity" => {
                    if let Some((program, pin)) = policy_program::antigravity(&self.profile) {
                        policy_programs.push((id.to_owned(), "antigravity-acp", program, None));
                        pins.push(pin);
                    }
                }
                "codebuddy" => {
                    if let Some((node, script, files)) = policy_program::workbuddy() {
                        policy_programs.push((id.to_owned(), "workbuddy-code", node, Some(script)));
                        pins.extend(files);
                    }
                }
                _ => {}
            }
        }
        for engine in [Engine::Claude, Engine::Codex] {
            if self
                .policy_agents
                .iter()
                .any(|(_, family)| *family == engine)
            {
                if let Some((program, pin)) =
                    policy_program::resolve(engine, &self.profile, &self.managed)
                {
                    let provider = match engine {
                        Engine::Claude => "claude-cli",
                        Engine::Codex => "codex-app-server",
                    };
                    for (id, family) in &self.policy_agents {
                        if *family == engine {
                            policy_programs.push((id.clone(), provider, program.clone(), None));
                        }
                    }
                    pins.push(pin);
                }
            }
            let Some((binding, executable)) = trusted_engine(engine, &self.profile, &self.managed)
            else {
                crate::startup_milestone(match engine {
                    Engine::Claude => {
                        "CueMesh Claude Code switching unavailable (unverified binding)"
                    }
                    Engine::Codex => "CueMesh Codex switching unavailable (unverified binding)",
                });
                continue;
            };
            engines.push(binding);
            pins.push(executable);
        }
        (!engines.is_empty() || !policy_programs.is_empty()).then_some(Registration {
            agents: self.agents,
            engines,
            pins,
            policy_programs,
        })
    }
}

fn trusted_engine(
    engine: Engine,
    profile: &Path,
    managed: &[(String, PathBuf)],
) -> Option<(DesktopEngine, Pinned)> {
    let (program, mut executable) = engine.select_program(profile, managed, |path| {
        let pinned = Pinned::open(path)?;
        let (publisher, name) = signature::identity(path, &pinned.file)?;
        Some((publisher, name, pinned))
    })?;

    let (directory, catalog) = match engine {
        Engine::Claude => (".claude", "settings.json"),
        Engine::Codex => (".codex", "models_cache.json"),
    };
    let login_home = profile.join(directory);
    let input = Pinned::open(&login_home.join(catalog))?;
    let size = input.file.metadata().ok()?.len();
    if !(1..=4 * 1024 * 1024).contains(&size) {
        return None;
    }
    let models = declared_models(engine, BufReader::new((&input.file).take(size)))?;
    executable.keep_directories(input);
    let binding = DesktopEngine {
        engine_id: engine.id().to_owned(),
        command: vec![program],
        models,
        login_home,
    };
    Some((binding, executable))
}

// The workbench picker also has configurable gateways, probes and fallback examples.
// None of those prove a native choice. Only project the provider's explicit local rows.
fn declared_models(engine: Engine, source: impl Read) -> Option<Vec<String>> {
    let models = match engine {
        Engine::Claude => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Catalog {
                #[serde(rename = "modelPicker")]
                picker: Picker,
                #[serde(rename = "model")]
                _selection: Option<serde::de::IgnoredAny>,
            }
            #[derive(Deserialize)]
            struct Picker {
                options: Vec<Row>,
            }
            #[derive(Deserialize)]
            struct Row {
                model: String,
            }

            let catalog: Catalog = serde_json::from_reader(source).ok()?;
            engine.models(
                catalog
                    .picker
                    .options
                    .iter()
                    .map(|item| item.model.as_str()),
            )
        }
        Engine::Codex => {
            #[derive(Deserialize)]
            struct Cache {
                models: Vec<Row>,
            }
            #[derive(Deserialize)]
            struct Row {
                slug: String,
                visibility: Option<String>,
            }

            let cache: Cache = serde_json::from_reader(source).ok()?;
            engine.models(
                cache
                    .models
                    .iter()
                    .filter(|row| matches!(row.visibility.as_deref(), None | Some("list")))
                    .map(|row| row.slug.as_str()),
            )
        }
    };
    (!models.is_empty()).then_some(models)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_projection_never_invents_models_or_imports_ambient_settings() {
        let claude = |raw: &str| declared_models(Engine::Claude, raw.as_bytes());
        let codex = |raw: &str| declared_models(Engine::Codex, raw.as_bytes());
        assert_eq!(claude(r#"{"model":"ignored","modelPicker":{"options":[{"model":"claude-qa","label":"Example"}]}}"#)
            .unwrap(), ["claude-qa"]);
        assert_eq!(
            codex(r#"{"models":[{"slug":"gpt-qa"},{"slug":"gpt-hidden","visibility":"hide"}]}"#)
                .unwrap(),
            ["gpt-qa"]
        );
        for invalid in [
            r#"{"model":"claude-qa"}"#,
            r#"{"modelPicker":{"options":[{"model":"claude-qa"}]},"hooks":{}}"#,
            r#"{"env":{},"modelPicker":{"options":[{"model":"claude-qa"}]}}"#,
            r#"{"modelPicker":{"options":[{"model":"gpt-qa"}]}}"#,
            r#"{"models":[{"slug":"gpt-qa","visibility":"hide"}]}"#,
            r#"{"data":[{"id":"gpt-qa"}]}"#,
            r#"{"models":[{"slug":"--invalid"}]}"#,
            "{}",
        ] {
            assert!(claude(invalid).is_none());
            assert!(codex(invalid).is_none());
        }
    }
}
