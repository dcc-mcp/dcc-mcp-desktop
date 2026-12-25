//! The broker chooses each inspection and its arguments. A catalog entry is not authority.
use serde_json::{json, Value};

use super::{
    catalog::{valid_id, Catalog, State},
    host_profile, Failure, Instance,
};

#[derive(Clone, Copy)]
pub(super) struct Read {
    pub skill: &'static str,
    pub tool: &'static str,
    pub label: &'static str,
    field: &'static str,
    allowed: &'static [&'static str],
}

const BLENDER: &[Read] = &[
    Read {
        skill: "blender-camera",
        tool: "blender_camera__list_cameras",
        label: "相机列表",
        field: "cameras",
        allowed: &[
            "name",
            "type",
            "lens",
            "ortho_scale",
            "clip_start",
            "clip_end",
        ],
    },
    Read {
        skill: "blender-materials",
        tool: "blender_materials__list_materials",
        label: "材质列表",
        field: "materials",
        allowed: &["name", "use_nodes", "users"],
    },
];

fn reads(host: &str) -> &'static [Read] {
    match host {
        "blender" => BLENDER,
        _ => &[],
    }
}

pub(super) fn selected(host: &str, id: &str) -> Option<Read> {
    reads(host).iter().find(|read| read.skill == id).copied()
}

pub(super) fn allowed_tool(host: &str, tool: &str) -> bool {
    reads(host).iter().any(|read| read.tool == tool)
}

impl Read {
    pub fn project(self, context: &Value) -> Result<Value, Failure> {
        let items = context[self.field]
            .as_array()
            .ok_or(Failure::GatewayUnavailable)?;
        let rows: Vec<Value> = items
            .iter()
            .take(32)
            .map(|item| {
                let mut out = json!({});
                for &key in self.allowed {
                    match &item[key] {
                        Value::String(s) => {
                            out[key] = json!(s.chars().take(128).collect::<String>())
                        }
                        v @ (Value::Number(_) | Value::Bool(_)) => out[key] = v.clone(),
                        _ => {}
                    }
                }
                out
            })
            .collect();
        if rows.iter().any(|row| !row["name"].is_string()) {
            return Err(Failure::GatewayUnavailable);
        }
        Ok(json!({"count": items.len(), "truncated": items.len() > rows.len(), (self.field): rows}))
    }
}

/// Cache the menu for this grant only. Execution always goes back to Core.
#[derive(Default)]
pub(super) struct DisplayCache {
    current: tokio::sync::Mutex<Option<(std::time::Instant, Option<Catalog>)>>,
}

impl DisplayCache {
    pub async fn invalidate(&self) {
        *self.current.lock().await = None;
    }

    pub async fn advertise(&self, scope: &super::gateway::Scope, composer: &mut Value) {
        use std::time::{Duration, Instant};
        let mut current = self.current.lock().await;
        if !current
            .as_ref()
            .is_some_and(|(time, _)| time.elapsed() < Duration::from_secs(5))
        {
            let result = tokio::time::timeout(Duration::from_millis(1200), scope.skill_catalog())
                .await
                .ok()
                .and_then(Result::ok);
            *current = Some((Instant::now(), result));
        }
        if let Some((_, Some(catalog))) = &*current {
            advertise(catalog, &scope.instance, composer);
        }
    }
}

/// Match only explicit leading directives. A skill mentioned in ordinary text is data.
pub(super) fn directive<'a>(text: &'a str, host: &str) -> Result<Option<&'a str>, Failure> {
    let text = text.trim_start();
    let prefixes = ["blender-", "maya-", "houdini-", "3dsmax-", "unreal-"];
    let rest = if let Some(rest) = text.strip_prefix("$dcc:") {
        rest
    } else {
        let Some(rest) = [
            "$",
            "请使用技能",
            "使用技能",
            "指定技能",
            "请使用",
            "请用",
            "使用",
            "用技能",
            "用",
            "Use skill ",
            "use skill ",
            "Use ",
            "use ",
        ]
        .iter()
        .find_map(|prefix| text.strip_prefix(prefix)) else {
            return Ok(None);
        };
        let rest = rest.trim_start_matches([' ', ':', '：']);
        if host == "blender" {
            if rest.starts_with("相机技能") {
                return Ok(Some("blender-camera"));
            }
            if rest.starts_with("材质技能") {
                return Ok(Some("blender-materials"));
            }
        }
        if !prefixes.iter().any(|prefix| rest.starts_with(prefix)) {
            return Ok(None);
        }
        rest
    };
    let raw_id = rest
        .split(|c: char| c.is_whitespace() || matches!(c, '，' | ',' | '：' | ':' | '。' | '、'))
        .next()
        .unwrap_or_default();
    let id = raw_id.strip_suffix('.').unwrap_or(raw_id);
    let inspection = host == "maya" && matches!(id, "maya-scene-context" | "maya-model-views");
    if !valid_id(id)
        || (selected(host, id).is_none()
            && !host_profile::for_host(host).is_some_and(|p| p.skill == id)
            && !inspection)
    {
        return Err(Failure::SkillUnavailable);
    }
    Ok(Some(id))
}

pub(super) fn is_inspection(host: &str, id: Option<&str>) -> bool {
    host == "maya" && matches!(id, Some("maya-scene-context" | "maya-model-views"))
}

pub(super) fn advertise(catalog: &Catalog, instance: &Instance, composer: &mut Value) {
    let host = &instance.dcc_type;
    let Some(profile) = host_profile::for_host(host) else {
        return;
    };
    let mut inventory = Vec::new();
    let mut choices = Vec::new();
    for (id, state) in catalog.entries() {
        let label = if id == profile.skill {
            Some(profile.label)
        } else {
            selected(host, id).map(|read| read.label)
        };
        let enabled = label.is_some() && state != State::Unavailable;
        inventory.push(json!({"id": id, "status": state.key(), "selectable": enabled}));
        if let Some(label) = label.filter(|_| enabled) {
            let choice =
                json!({"id":id, "label":label, "detail":format!("{} · {}", id, state.label())});
            if id == profile.skill {
                choices.insert(0, choice);
            } else {
                choices.push(choice);
            }
        }
    }
    composer["skills"] = Value::Array(choices);
    composer["dccSkills"] = Value::Array(inventory);
}

#[cfg(test)]
mod tests {
    use super::directive;
    use crate::embedded_assistant::Failure;

    #[test]
    fn directive_accepts_inspection_skills_and_sentence_punctuation() {
        assert_eq!(
            directive("Use maya-scene-context. Read the selection", "maya"),
            Ok(Some("maya-scene-context"))
        );
        assert_eq!(
            directive("请使用 maya-model-views，查看模型", "maya"),
            Ok(Some("maya-model-views"))
        );
        assert_eq!(
            directive("Use blender-camera. List the cameras.", "blender"),
            Ok(Some("blender-camera"))
        );
        assert_eq!(
            directive("$dcc:blender-materials. List materials", "blender"),
            Ok(Some("blender-materials"))
        );
        assert_eq!(
            directive("Use blender-camera", "maya"),
            Err(Failure::SkillUnavailable)
        );
        assert_eq!(
            directive("Use blender-unknown. List", "blender"),
            Err(Failure::SkillUnavailable)
        );
        assert_eq!(
            directive("Use blender-camera.v2. List", "blender"),
            Err(Failure::SkillUnavailable)
        );
        assert_eq!(
            directive("Use blender-camera.. List", "blender"),
            Err(Failure::SkillUnavailable)
        );
        assert_eq!(directive("Talk about blender-camera.", "blender"), Ok(None));
    }
}
