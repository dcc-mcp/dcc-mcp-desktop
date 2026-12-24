//! A conversation-local override. No provider keys or model metadata cross this boundary.
use serde::Deserialize;
use serde_json::{json, Value};

const DEFAULT: &str = "@default";
const MAX_MODELS: usize = 128;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Selection {
    pub session_id: String,
    pub expected_model_id: String,
    pub model_id: String,
}

#[derive(Default)]
pub(super) struct Options(Vec<String>);

impl Options {
    pub(super) fn parse(value: &Value) -> Self {
        let mut ids = Vec::new();
        for row in value["models"].as_array().into_iter().flatten() {
            let Some(id) = row.as_str() else { continue };
            if id.is_empty()
                || id.len() > 160
                || id.contains("://")
                || !id
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"-._/:+[]".contains(&c))
                || ids.iter().any(|other| other == id)
            {
                continue;
            }
            ids.push(id.to_owned());
            if ids.len() == MAX_MODELS {
                break;
            }
        }
        Self(ids)
    }

    pub(super) fn menu(&self, current: Option<&str>) -> Option<Value> {
        if self.0.is_empty() || current.is_some_and(|id| !self.0.iter().any(|v| v == id)) {
            return None;
        }
        Some(json!({"current":current.unwrap_or(DEFAULT),"models":self.0}))
    }

    /// Compare against the selection the user actually saw. Unknown IDs never mean auto.
    pub(super) fn apply(&self, selected: &mut Option<String>, request: &Selection) -> bool {
        if request.session_id.is_empty()
            || self.menu(selected.as_deref()).is_none()
            || request.expected_model_id != selected.as_deref().unwrap_or(DEFAULT)
        {
            return false;
        }
        if request.model_id == DEFAULT {
            *selected = None;
        } else if self.0.contains(&request.model_id) {
            *selected = Some(request.model_id.clone());
        } else {
            return false;
        }
        true
    }
}
