//! Keep desktop registrations authoritative while using CueMesh's own isolated
//! WorkBuddy Code driver. The HTTP integration is a different agent and protocol.

use cuemesh_core::Directory;
use cuemesh_manifest::ManifestSet;
use cuemesh_server::AppState;
use std::path::PathBuf;
use std::sync::Arc;

fn bundled_workbuddy(set: &ManifestSet) -> bool {
    const HTTP: &str = "workbuddy-acp";
    let sources = set.manifests_for(HTTP);
    let [source] = sources.as_slice() else {
        return false;
    };
    if source.id != "dcc-desktop-workbuddy-acp"
        || source.path != "desktop-workbuddy-acp.cuemesh.yaml"
        || source.agent_ids.len() != 1
        || source.agent_ids[0] != HTTP
        || set.team.agents.iter().any(|agent| {
            matches!(agent.id.as_str(), "workbuddy" | "workbuddy-code")
                || (agent.id == "codebuddy" && agent.enabled == Some(false))
        })
    {
        return false;
    }
    let mut rows = set.team.agents.iter().filter(|agent| agent.id == HTTP);
    let Some(agent) = rows.next() else {
        return false;
    };
    agent.enabled != Some(false)
        && rows.next().is_none()
        && agent.entrypoints.get("acp").is_some_and(|entry| {
            entry.command.is_none()
                && entry.endpoint.is_none()
                && entry.extra.get("protocol").and_then(|v| v.as_str())
                    == Some("workbuddy-http-acp")
                && entry.extra.get("managed").and_then(|v| v.as_bool()) == Some(true)
        })
}

pub(super) fn configure(state: AppState, workspace: PathBuf, primary_loopback: bool) -> AppState {
    let configured = Arc::clone(&state.directory);
    let base = configured.set();
    let include_workbuddy = primary_loopback && bundled_workbuddy(base);
    #[cfg(windows)]
    if include_workbuddy {
        super::workbuddy_command::prepare();
    }
    let mut state = state.with_local_runtime_defaults(workspace);
    if base.files.is_empty() {
        return state;
    }
    // Only accept the definition added by this CueMesh build. Do not accept a
    // manifest claiming to be automatic, copy grants, or write back to disk.
    state.directory = if include_workbuddy {
        with_workbuddy(&configured, &state.directory)
    } else {
        configured
    };
    state
}

fn with_workbuddy(configured: &Arc<Directory>, discovered: &Directory) -> Arc<Directory> {
    let base = configured.set();
    let mut added = discovered
        .team()
        .agents
        .iter()
        .skip(base.team.agents.len())
        .filter(|agent| agent.id == "workbuddy");
    let (Some(agent), None) = (added.next(), added.next()) else {
        return Arc::clone(configured);
    };
    if !agent.entrypoints.get("acp").is_some_and(|entry| {
        entry
            .extra
            .get("local_runtime_default")
            .and_then(|v| v.as_bool())
            == Some(true)
    }) {
        return Arc::clone(configured);
    }
    let mut set = base.clone();
    set.team.agents.push(agent.clone());
    Arc::new(Directory::new(set))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seeded() -> ManifestSet {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("desktop-workbuddy-acp.cuemesh.yaml"),
            super::super::TEMPLATE_WORKBUDDY_ACP
                .replace("__DCC_MCP_GATEWAY_URL__", "http://127.0.0.1:1/mcp"),
        )
        .unwrap();
        ManifestSet::load(dir.path()).unwrap()
    }

    #[test]
    fn preserves_operator_choices_and_disabled_profiles() {
        let base = seeded();
        assert!(bundled_workbuddy(&base));
        for id in ["workbuddy", "workbuddy-code", "codebuddy"] {
            let mut set = base.clone();
            let mut declared = set.team.agents[0].clone();
            declared.id = id.into();
            declared.enabled = Some(false);
            set.team.agents.push(declared);
            assert!(!bundled_workbuddy(&set));
        }
        let mut set = base.clone();
        set.team.agents[0].enabled = Some(false);
        assert!(!bundled_workbuddy(&set));
        let mut set = base;
        set.team.agents[0]
            .entrypoints
            .get_mut("acp")
            .unwrap()
            .extra
            .remove("managed");
        assert!(!bundled_workbuddy(&set));
    }

    #[test]
    fn ignores_unmarked_or_ambiguous_drivers() {
        let mut set = seeded();
        let base = Arc::new(Directory::new(set.clone()));
        let mut driver = set.team.agents[0].clone();
        driver.id = "workbuddy".into();
        set.team.agents.push(driver.clone());
        assert!(Arc::ptr_eq(
            &base,
            &with_workbuddy(&base, &Directory::new(set.clone()))
        ));
        driver
            .entrypoints
            .get_mut("acp")
            .unwrap()
            .extra
            .insert("local_runtime_default".into(), true.into());
        set.team.agents.push(driver);
        assert!(Arc::ptr_eq(
            &base,
            &with_workbuddy(&base, &Directory::new(set))
        ));
    }
}
