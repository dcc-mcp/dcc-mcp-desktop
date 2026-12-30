//! Validate portable composer input before a scoped conversation run.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::{host_profile, Failure, Instance};

// The native envelope includes Base64, prompt text and bounded context metadata.
pub(super) const MAX_COMPOSER_REQUEST: usize = 18 * 1024 * 1024;
pub(super) const MAX_IMAGE_BYTES: usize = cuemesh_server::DCC_MAX_REFERENCE_IMAGE_BYTES;
const MAX_ATTACHMENTS: usize = 12;
const MAX_IMAGES: usize = cuemesh_server::DCC_MAX_REFERENCE_IMAGES;
const MAX_TOTAL_BYTES: usize = 12 * 1024 * 1024;
pub(super) const MAX_TEXT_BYTES: usize = 4096;
const MAX_REFERENCES: usize = 8;

/// A missing catalog is not a legacy runner. No attachment is advertised
/// until the private runtime has identified its own available agent.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) struct AttachmentLimits {
    files: usize,
    images: usize,
    image_bytes: usize,
    total_bytes: usize,
}

/// Retain only the measurements needed to recheck an ambiguous request.
/// This includes a rendered evidence image without retaining its pixels.
#[derive(Clone, Copy, Debug, Default)]
pub(super) struct AttachmentUsage {
    files: usize,
    images: usize,
    largest_image: usize,
    total_bytes: usize,
}

impl AttachmentUsage {
    pub(super) fn is_empty(self) -> bool {
        self.files == 0
    }

    /// The caller has already validated the canonical encoding.
    pub(super) fn include(&mut self, item: &Attachment) -> Result<(), Failure> {
        let bytes = item.content_bytes();
        self.files += 1;
        if item.encoding == Encoding::Base64 {
            self.images += 1;
            self.largest_image = self.largest_image.max(bytes);
        }
        self.total_bytes = self
            .total_bytes
            .checked_add(bytes)
            .ok_or(Failure::InvalidRequest)?;
        Ok(())
    }
}

impl AttachmentLimits {
    const NATIVE: Self = Self {
        files: MAX_ATTACHMENTS,
        images: MAX_IMAGES,
        image_bytes: MAX_IMAGE_BYTES,
        total_bytes: MAX_TOTAL_BYTES,
    };

    /// Only call for the exact, verified command runner. Missing fields
    /// preserve legacy behavior. Explicit zero and malformed fields never do.
    pub(super) fn for_agent(agent: &Value) -> Self {
        let caps = agent.get("capabilities");
        if caps.is_some_and(|value| !value.is_object()) {
            return Self::default();
        }
        let field = |key: &str| caps.and_then(|value| value.get(key));
        let bound = |key: &str, default: usize, ceiling: usize| {
            field(key).map_or(default, |value| {
                // Use the same safe integer range as the shared composer.
                value
                    .as_u64()
                    .filter(|&n| n < (1_u64 << 53))
                    .unwrap_or(0)
                    .min(ceiling as u64) as usize
            })
        };
        let files = bound("max_attachments", MAX_ATTACHMENTS, MAX_ATTACHMENTS);
        let total_bytes =
            bound("total_attachment_bytes", MAX_TOTAL_BYTES, MAX_TOTAL_BYTES).min(bound(
                "max_total_attachment_bytes",
                MAX_TOTAL_BYTES,
                MAX_TOTAL_BYTES,
            ));
        if files == 0 || total_bytes == 0 {
            return Self::default();
        }
        let support = field("reference_images");
        let input = agent.pointer("/entrypoints/acp/image_input");
        // A provider may further restrict a legacy adapter. Never infer
        // support from the provider name or another runtime's configuration.
        let provider = agent
            .get("runtime_contract")
            .filter(|v| !v.is_null())
            .or_else(|| agent.get("runtime_provider").filter(|v| !v.is_null()));
        let disabled = support.is_some_and(|v| v.as_bool() != Some(true))
            || input.is_some_and(|v| v.as_str() != Some("supported"))
            || provider.is_some_and(|v| {
                v["registered"] != true
                    || v["availability"]["can_submit"] == false
                    || v["capabilities"]["prompt"] != true
                    || v["capabilities"]["reference_images"] != true
            });
        let image_bytes = bound(
            "max_reference_image_bytes",
            MAX_IMAGE_BYTES,
            MAX_IMAGE_BYTES,
        )
        .min(total_bytes);
        let mut images = bound("max_reference_images", 1, MAX_IMAGES).min(files);
        if disabled || image_bytes == 0 {
            images = 0;
        }
        Self {
            files,
            images,
            image_bytes: if images == 0 { 0 } else { image_bytes },
            total_bytes,
        }
    }

    pub(super) fn project(self, composer: &mut Value) {
        composer["maxAttachments"] = json!(self.files);
        composer["maxImages"] = json!(self.images.min(self.files));
        composer["attachmentBytes"] = json!(MAX_TEXT_BYTES.min(self.total_bytes));
        composer["imageBytes"] = json!(self.image_bytes);
        composer["totalAttachmentBytes"] = json!(self.total_bytes);
    }

    pub(super) fn check(self, used: AttachmentUsage) -> Result<(), Failure> {
        if used.files > self.files
            || used.images > self.images
            || used.largest_image > self.image_bytes
            || used.total_bytes > self.total_bytes
        {
            return Err(Failure::InvalidRequest);
        }
        Ok(())
    }

    pub(super) fn evidence_budget(self, used: AttachmentUsage) -> Result<usize, Failure> {
        self.check(used)?;
        let bytes = self.image_bytes.min(self.total_bytes - used.total_bytes);
        if used.files >= self.files || used.images >= self.images || bytes == 0 {
            return Err(Failure::InvalidRequest);
        }
        Ok(bytes)
    }
}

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
    let mut value = json!({"skills": skills});
    AttachmentLimits::NATIVE.project(&mut value);
    value
}

impl TurnContext {
    pub fn validate(&self, instance: &Instance) -> Result<(), Failure> {
        self.validate_and_measure(instance).map(|_| ())
    }

    pub(super) fn validate_for_send(
        &self,
        instance: &Instance,
    ) -> Result<AttachmentUsage, Failure> {
        let used = self.validate_and_measure(instance)?;
        // Check the whole batch before the first upload. The portable handoff
        // validator only needs the wire encoding and the decoded byte count.
        for image in self.images() {
            image.check_upload_header()?;
        }
        Ok(used)
    }

    fn validate_and_measure(&self, instance: &Instance) -> Result<AttachmentUsage, Failure> {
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
            || (receives && self.images().next().is_some())
            || self.reference_session_ids.len() > MAX_REFERENCES
            || self.attachments.len() > MAX_ATTACHMENTS
            || self.skill_ids.len() > 1
            || (inspection.is_none()
                && self.skill_ids.iter().any(|id| {
                    id != skill && super::skill_reads::selected(&instance.dcc_type, id).is_none()
                }))
            || self.images().count() > MAX_IMAGES
        {
            return Err(Failure::InvalidRequest);
        }
        let mut seen = std::collections::HashSet::new();
        let mut used = AttachmentUsage::default();
        for item in &self.attachments {
            item.validate()?;
            if item.encoding == Encoding::Base64 && !seen.insert(&item.data) {
                return Err(Failure::InvalidRequest);
            }
            used.include(item)?;
        }
        AttachmentLimits::NATIVE.check(used)?;
        Ok(used)
    }

    pub fn images(&self) -> impl Iterator<Item = &Attachment> {
        self.attachments
            .iter()
            .filter(|file| file.encoding == Encoding::Base64)
    }
}

impl Attachment {
    /// Only use after validating the canonical Base64 and UTF-8 encodings.
    pub(super) fn content_bytes(&self) -> usize {
        match self.encoding {
            Encoding::Text => self.data.len(),
            Encoding::Base64 => (self.data.len() / 4 * 3)
                .saturating_sub(self.data.len() - self.data.trim_end_matches('=').len()),
        }
    }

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

    /// Match the CueMesh reference-image endpoint without decoding the
    /// complete file again. The first 16 Base64 characters cover all headers.
    fn check_upload_header(&self) -> Result<(), Failure> {
        use base64::{engine::general_purpose::STANDARD, Engine};
        let prefix = &self.data.as_bytes()[..self.data.len().min(16)];
        let bytes = STANDARD
            .decode(prefix)
            .map_err(|_| Failure::InvalidRequest)?;
        let matches = match self.mime_type.as_str() {
            "image/png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
            "image/jpeg" => bytes.starts_with(b"\xff\xd8\xff"),
            "image/webp" => bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
            _ => false,
        };
        if !matches {
            return Err(Failure::InvalidRequest);
        }
        Ok(())
    }

    pub fn upload(&self) -> Value {
        json!({"name": self.name, "mime_type": self.mime_type, "data": self.data})
    }
}
