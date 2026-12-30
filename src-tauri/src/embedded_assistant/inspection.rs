//! Optional scene evidence, collected only when the user selects its Skill.
//! The application owns the tool names, arguments, and per-instance request IDs.
mod views;

use super::{
    composer::{Attachment, Encoding, TurnContext},
    gateway::Scope,
    Failure, Instance,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use cuemesh_persist::context_index::ContextRecord;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;

const STRUCTURE: &str = "maya_scene__get_scene_context";
const MODEL: &str = "maya_scene__get_model_views";
const FIELD_SKILL: &str = "maya-scene-context";
const MODEL_SKILL: &str = "maya-model-views";
const MAX_PUBLIC: usize = 36 * 1024;

pub(super) fn allowed_tool(host: &Instance, name: &str) -> bool {
    host.dcc_type == "maya" && matches!(name, STRUCTURE | MODEL)
}

#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Selection {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    node_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    attribute: Option<String>,
}

fn identifier(value: &str) -> bool {
    let mut chars = value.chars();
    chars.next().is_some_and(|c| c == '_' || c.is_alphabetic())
        && chars.all(|c| c == '_' || c.is_alphanumeric())
}

fn node_name(value: &str) -> bool {
    value.chars().count() <= 512
        && value
            .strip_prefix('|')
            .unwrap_or(value)
            .split(['|', ':'])
            .all(identifier)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Kind {
    Structure,
    ModelViews,
}

impl Kind {
    pub(super) fn requested(
        instance: &Instance,
        turn: &TurnContext,
    ) -> Result<Option<Self>, Failure> {
        let kind = match turn.skill_ids.first().map(String::as_str) {
            Some(FIELD_SKILL) if instance.dcc_type == "maya" => Self::Structure,
            Some(MODEL_SKILL) if instance.dcc_type == "maya" => Self::ModelViews,
            _ if turn.inspection.is_some() => return Err(Failure::InvalidRequest),
            _ => return Ok(None),
        };
        if kind == Self::ModelViews && turn.images().next().is_some() {
            return Err(Failure::InvalidRequest);
        }
        if let Some(ref selection) = turn.inspection {
            if selection
                .node_name
                .as_deref()
                .is_some_and(|name| !node_name(name))
                || selection.attribute.as_deref().is_some_and(|name| {
                    kind != Self::Structure || name.chars().count() > 512 || !identifier(name)
                })
            {
                return Err(Failure::InvalidRequest);
            }
        }
        Ok(Some(kind))
    }
}

#[derive(Clone, Copy, Default)]
pub(super) struct Available {
    structure: bool,
    views: bool,
}

pub(super) struct Evidence {
    pub(super) reference: Value,
    pub(super) public: Value,
    pub(super) image: Option<Attachment>,
}

impl Available {
    pub(super) fn discover(instance: &Instance, supports: impl Fn(&str) -> bool) -> Self {
        let structure = allowed_tool(instance, STRUCTURE) && supports(STRUCTURE);
        Self {
            structure,
            views: structure && supports(MODEL),
        }
    }

    pub(super) fn advertise(&self, composer: &mut Value) {
        // Older callers may not publish all four limits. An explicit denial
        // must also hide the image-producing inspection, not the text outline.
        let accepts_evidence = [
            "maxImages",
            "imageBytes",
            "maxAttachments",
            "totalAttachmentBytes",
        ]
        .iter()
        .all(|key| {
            composer
                .get(*key)
                .is_none_or(|value| value.as_u64().is_some_and(|n| n > 0))
        });
        let Some(entries) = composer["skills"].as_array_mut() else {
            return;
        };
        if self.structure {
            entries.push(json!({"id":FIELD_SKILL,"inspection":"structure","label":"场景大纲与字段","detail":"读取当前选择、层级、尺寸、属性定义及指定字段的连接"}));
        }
        if self.views && accepts_evidence {
            entries.push(json!({"id":MODEL_SKILL,"inspection":"modelViews","label":"模型多视角检查","detail":"发送所选网格的七个几何视图及可用的当前视口截图，截图可能含其他对象"}));
        }
    }

    pub(super) async fn collect(
        self,
        scope: &Scope,
        session: &str,
        kind: Kind,
        selection: Option<&Selection>,
        evidence_budget: usize,
    ) -> Result<Evidence, Failure> {
        if kind == Kind::ModelViews && evidence_budget == 0 {
            return Err(Failure::InvalidRequest);
        }
        if !self.structure || (kind == Kind::ModelViews && !self.views) {
            return Err(Failure::UnsupportedHost);
        }
        let mut args = json!({"max_nodes":40});
        let requested = selection.and_then(|s| s.node_name.as_deref());
        let attribute = selection.and_then(|s| s.attribute.as_deref());
        if let Some(name) = requested {
            args["node_name"] = json!(name);
        }
        if let Some(field) = attribute {
            args["attribute"] = json!(field);
        }
        let (first, context) = scope.collect_evidence(STRUCTURE, args).await?;
        let mut report = project_structure(&context, requested, attribute)?;
        let mut requests = vec![first];
        let mut image = None;
        if kind == Kind::ModelViews {
            let node = report["target"]["node"]
                .as_str()
                .ok_or(Failure::InvalidRequest)?;
            let (id, raw) = scope
                .collect_evidence(MODEL, json!({"node_name":node,"include_viewport":true}))
                .await?;
            match_views(&report, &raw)?;
            requests.push(id);
            if raw["mesh"].is_null() && raw["viewport"].is_null() {
                report["visual"] = json!({"views":[],"unavailable":["no_visual_evidence"]});
            } else {
                let (png, meta) = tokio::task::spawn_blocking(move || views::render(&raw))
                    .await
                    .map_err(|_| Failure::Unavailable)?
                    .map_err(|_| Failure::RuntimeIncompatible)?;
                scope.authorize()?;
                // Enforce the remaining decoded budget before indexing evidence
                // or publishing an upload, including any ordinary text files.
                if png.len() > evidence_budget {
                    return Err(Failure::InvalidRequest);
                }
                let file = Attachment {
                    name: "model-evidence.png".into(),
                    mime_type: "image/png".into(),
                    encoding: Encoding::Base64,
                    data: STANDARD.encode(&png),
                };
                file.validate()?;
                report["visual"] = meta;
                report["imageSha256"] = json!(format!("{:x}", Sha256::digest(&png)));
                image = Some(file);
            }
        }
        scope.resolve().await?;
        let client = scope.instance.instance_id.to_string();
        let stamp = chrono::Utc::now().to_rfc3339();
        let record_id = Uuid::new_v4().to_string();
        report["source"] = json!({"pid":scope.instance.pid,"instanceId":client,
            "dccType":scope.instance.dcc_type,"requestIds":requests,"capturedAt":stamp});
        if report.to_string().len() > MAX_PUBLIC {
            return Err(Failure::Capacity);
        }
        let target = report["target"]["node"].as_str().unwrap_or("outline");
        let entry = ContextRecord {
            client_id: client.clone(),
            context_id: session.to_string(),
            record_id: record_id.clone(),
            kind: "sceneEvidence".into(),
            summary: format!(
                "{} · {} · {}",
                scope.instance.dcc_type,
                report["scene"]["file_basename"]
                    .as_str()
                    .unwrap_or("Untitled"),
                super::history::clip(target, 128)
            ),
            created_at: stamp,
            payload: report.clone(),
        };
        scope
            .archive
            .put(&scope.owner_partition(), &entry)
            .await
            .map_err(|_| Failure::Unavailable)?;
        scope.authorize()?;
        Ok(Evidence {
            reference: json!({"clientId":client,"contextId":session,"recordId":record_id,"kind":"sceneEvidence"}),
            public: report,
            image,
        })
    }
}

fn match_views(facts: &Value, pixels: &Value) -> Result<(), Failure> {
    let id = |v: &Value| {
        v["node_uuid"]
            .as_str()
            .and_then(|s| Uuid::parse_str(s).ok())
            .filter(|u| !u.is_nil())
    };
    if id(&facts["target"]).is_none()
        || id(&facts["target"]) != id(pixels)
        || pixels["node"] != facts["target"]["node"]
        || pixels["schema"] != "dcc-mesh-evidence-v1"
        || scene(&pixels["scene"])? != facts["scene"]
    {
        return Err(Failure::Conflict);
    }
    Ok(())
}

fn scene(raw: &Value) -> Result<Value, Failure> {
    let name = raw["file_basename"]
        .as_str()
        .filter(|s| {
            !s.is_empty()
                && s.len() <= 512
                && !s.contains(['/', '\\'])
                && !s.chars().any(char::is_control)
        })
        .ok_or(Failure::RuntimeIncompatible)?;
    if !matches!(raw["up_axis"].as_str(), Some("y" | "z"))
        || !raw["modified"].is_boolean()
        || !raw["frame"].is_number()
        || !raw["linear_unit"]
            .as_str()
            .is_some_and(|s| s.len() <= 24 && identifier(s))
    {
        return Err(Failure::RuntimeIncompatible);
    }
    Ok(
        json!({"file_basename":name,"frame":raw["frame"],"modified":raw["modified"],"up_axis":raw["up_axis"],"linear_unit":raw["linear_unit"]}),
    )
}

// This is a bounded, data-only projection. No traces, arbitrary metadata,
// image data, string attribute contents, paths or application commands.
fn safe_fields(value: &Value, depth: usize) -> Result<Value, Failure> {
    if depth > 7 {
        return Err(Failure::Capacity);
    }
    match value {
        Value::Null | Value::Bool(_) | Value::Number(_) => Ok(value.clone()),
        Value::String(s)
            if s.len() <= 1024 && !s.contains(['/', '\\']) && !s.chars().any(char::is_control) =>
        {
            Ok(json!(s))
        }
        Value::Array(list) if list.len() <= 80 => list
            .iter()
            .map(|v| safe_fields(v, depth + 1))
            .collect::<Result<Vec<_>, _>>()
            .map(Value::Array),
        Value::Object(map) if map.len() <= 32 => {
            let mut out = json!({});
            for (key, data) in map {
                if matches!(
                    key.as_str(),
                    "node"
                        | "node_uuid"
                        | "nodes"
                        | "type"
                        | "name"
                        | "visibility"
                        | "parent"
                        | "count"
                        | "omitted"
                        | "truncated"
                        | "omitted_is_lower_bound"
                        | "count_is_lower_bound"
                        | "bounds"
                        | "min"
                        | "max"
                        | "size"
                        | "user_defined_attributes"
                        | "user_defined_attributes_omitted"
                        | "locked"
                        | "keyable"
                        | "minimum"
                        | "maximum"
                        | "attribute_name"
                        | "attribute"
                        | "label"
                        | "attribute_connections"
                        | "upstream"
                        | "downstream"
                        | "plugs"
                        | "plug"
                        | "connected_plug"
                ) {
                    out[key] = safe_fields(data, depth + 1)?;
                } else if key == "value"
                    && (data.is_number()
                        || data.is_boolean()
                        || data
                            .as_array()
                            .is_some_and(|v| v.len() <= 3 && v.iter().all(Value::is_number)))
                {
                    out[key] = data.clone();
                }
            }
            Ok(out)
        }
        _ => Err(Failure::RuntimeIncompatible),
    }
}

fn project_structure(
    data: &Value,
    requested: Option<&str>,
    field: Option<&str>,
) -> Result<Value, Failure> {
    let scene = scene(&data["scene"])?;
    if !data["selection"]["nodes"].is_array() || !data["outline"]["nodes"].is_array() {
        return Err(Failure::RuntimeIncompatible);
    }
    let target = safe_fields(&data["target"], 0)?;
    if !target.is_null() || requested.is_some() || field.is_some() {
        let node = target["node"]
            .as_str()
            .filter(|node| node_name(node))
            .ok_or(Failure::InvalidRequest)?;
        if requested
            .is_some_and(|r| r != node && (r.starts_with('|') || !node.ends_with(&format!("|{r}"))))
            || target["attribute_name"].as_str() != field
        {
            return Err(Failure::Conflict);
        }
    }
    let count = data["mesh_count"].as_u64();
    Ok(
        json!({"scene":scene,"selection":safe_fields(&data["selection"],0)?,
       "outline":safe_fields(&data["outline"],0)?,"target":target,"mesh_count":count,
       "unavailable":safe_fields(&data["unavailable"],0)?}),
    )
}

#[cfg(test)]
mod tests;
