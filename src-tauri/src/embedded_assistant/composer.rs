//! Validate portable composer input before a scoped conversation run.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::{host_profile, Failure, Instance};

pub(super) const MAX_COMPOSER_REQUEST: usize = 2 * 1024 * 1024;
pub(super) const MAX_IMAGE_BYTES: usize = 1024 * 1024;
pub(super) const MAX_TEXT_BYTES: usize = 4096;
const MAX_ITEMS: usize = 8;

fn selected_uuid<'de, D>(deserializer: D) -> Result<Option<uuid::Uuid>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let input = String::deserialize(deserializer)?;
    let parsed = input
        .parse::<uuid::Uuid>()
        .map_err(serde::de::Error::custom)?;
    if parsed.is_nil() || input != parsed.to_string() {
        return Err(serde::de::Error::custom(
            "expected a complete selection UUID",
        ));
    }
    Ok(Some(parsed))
}

#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct TurnContext {
    pub reference_session_ids: Vec<String>,
    pub skill_ids: Vec<String>,
    pub attachments: Vec<Attachment>,
    #[serde(
        default,
        deserialize_with = "selected_uuid",
        skip_serializing_if = "Option::is_none"
    )]
    pub workspace_id: Option<uuid::Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inspection: Option<super::inspection::Selection>,
    #[serde(
        default,
        deserialize_with = "selected_uuid",
        skip_serializing_if = "Option::is_none"
    )]
    pub handoff_target_id: Option<uuid::Uuid>,
    #[serde(
        default,
        deserialize_with = "selected_uuid",
        skip_serializing_if = "Option::is_none"
    )]
    pub handoff_id: Option<uuid::Uuid>,
    // Only the broker can supply the verified snapshot. Fingerprint the wire selection.
    #[serde(skip)]
    pub reference: Option<Value>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Attachment {
    pub name: String,
    pub mime_type: String,
    pub data: String,
    pub encoding: Encoding,
}

#[derive(Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(super) enum Encoding {
    Text,
    Base64,
}

pub(super) fn capabilities(instance: &Instance) -> Value {
    let skills: Vec<_> = host_profile::for_host(&instance.dcc_type)
        .into_iter()
        .map(|profile| {
            json!({
                "id": profile.skill,
                "label": profile.label,
                "detail": "Inspect the bound scene or level"
            })
        })
        .collect();
    json!({"attachmentBytes": MAX_TEXT_BYTES, "imageBytes": MAX_IMAGE_BYTES, "skills": skills})
}

impl TurnContext {
    pub fn validate(&self, instance: &Instance) -> Result<(), Failure> {
        let skill = host_profile::for_host(&instance.dcc_type)
            .ok_or(Failure::UnsupportedHost)?
            .skill;
        let shares = self.handoff_target_id.is_some();
        let receives = self.handoff_id.is_some();
        let inspection = super::inspection::Kind::requested(instance, self)?;
        if inspection.is_some() && (shares || receives) {
            return Err(Failure::InvalidRequest);
        }
        if (shares && (receives || !self.skill_ids.is_empty() || !self.attachments.is_empty()))
            || ((shares || receives) && self.workspace_id.is_some())
            || ((shares || receives) && !self.reference_session_ids.is_empty())
            || (receives && self.image().is_some())
            || self.reference_session_ids.len() > MAX_ITEMS
            || self.attachments.len() > MAX_ITEMS
            || self.skill_ids.len() > 1
            || (inspection.is_none()
                && self.skill_ids.iter().any(|id| {
                    id != skill && super::skill_reads::selected(&instance.dcc_type, id).is_none()
                }))
            || self
                .attachments
                .iter()
                .filter(|file| file.encoding == Encoding::Base64)
                .count()
                > 1
        {
            return Err(Failure::InvalidRequest);
        }
        self.attachments.iter().try_for_each(Attachment::validate)
    }

    pub fn image(&self) -> Option<&Attachment> {
        self.attachments
            .iter()
            .find(|file| file.encoding == Encoding::Base64)
    }
}

impl Attachment {
    pub(super) fn validate(&self) -> Result<(), Failure> {
        if self.name.is_empty()
            || self.name.len() > 255
            || self.name.chars().any(char::is_control)
            || self.name.contains(['/', '\\'])
            || self.data.is_empty()
        {
            return Err(Failure::InvalidRequest);
        }
        match self.encoding {
            Encoding::Text
                if self.mime_type == "text/plain"
                    && self.data.len() <= MAX_TEXT_BYTES
                    && !self.data.contains('\0') =>
            {
                Ok(())
            }
            Encoding::Base64
                if matches!(
                    self.mime_type.as_str(),
                    "image/png" | "image/jpeg" | "image/webp"
                ) && self.data.len() <= MAX_IMAGE_BYTES.div_ceil(3) * 4 =>
            {
                // The encoded-length guard bounds work before decoding; decode
                // to reject invalid data and oversized images before the broker
                // reads the scene or uploads to CueMesh.
                use base64::Engine;
                match base64::engine::general_purpose::STANDARD.decode(&self.data) {
                    Ok(bytes) if bytes.len() <= MAX_IMAGE_BYTES => Ok(()),
                    _ => Err(Failure::InvalidRequest),
                }
            }
            _ => Err(Failure::InvalidRequest),
        }
    }

    pub fn upload(&self) -> Value {
        json!({"name": self.name, "mime_type": self.mime_type, "data": self.data})
    }
}
