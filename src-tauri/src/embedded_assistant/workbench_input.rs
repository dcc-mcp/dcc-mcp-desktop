//! A frame owns a transient input draft, never a CueMesh conversation or a native grant.
use super::{
    dictation, preview_assets::supports_links, workspace::Workspace, Assistant, Failure, Grant,
    AGENT_ID,
};
use serde_json::{json, Value};
use std::sync::{atomic::Ordering, Arc, Mutex, OnceLock, Weak};
use uuid::Uuid;

mod files;
mod links;
mod maya;
mod shell;

use links::{Link, Offer};

enum Action {
    Capabilities,
    PickFolder,
    Link(Link),
    Dictate {
        action: dictation::Action,
        recording: Uuid,
        language: Option<String>,
    },
}

pub(super) struct Request {
    port: u16,
    web_sha256: String,
    frame: Uuid,
    action: Action,
}

fn uuid(value: &Value) -> Result<Uuid, Failure> {
    let text = value.as_str().ok_or(Failure::InvalidRequest)?;
    let id = Uuid::parse_str(text).map_err(|_| Failure::InvalidRequest)?;
    if id.get_version_num() != 4
        || id.get_variant() != uuid::Variant::RFC4122
        || id.to_string() != text
        || text == "00000000-0000-4000-8000-000000000000"
    {
        return Err(Failure::InvalidRequest);
    }
    Ok(id)
}

impl Request {
    // Count the required fields for each variant. Even a null optional field
    // would widen the wire contract, so do not deserialize it as Option<T>.
    pub(super) fn parse(wire: &Value) -> Result<Self, Failure> {
        let invalid = Failure::InvalidRequest;
        let count = wire.as_object().ok_or(invalid)?.len();
        let port = wire["port"]
            .as_u64()
            .and_then(|v| u16::try_from(v).ok())
            .ok_or(invalid)?;
        let digest = wire["webSha256"].as_str().ok_or(invalid)?;
        if wire["version"].as_u64() != Some(1)
            || port == 0
            || digest.len() != 64
            || !digest
                .bytes()
                .all(|v| v.is_ascii_digit() || (b'a'..=b'f').contains(&v))
        {
            return Err(invalid);
        }
        let frame = uuid(&wire["frameId"])?;
        let action = match (wire["action"].as_str(), count) {
            (Some("capabilities"), 5) => Action::Capabilities,
            (Some("pickFolder"), 5) => Action::PickFolder,
            (Some("revealFile"), 6) => Action::Link(Link::reveal(&wire["path"])?),
            (Some("selectObject"), 7) => {
                Action::Link(Link::select(&wire["scene"], &wire["object"])?)
            }
            (Some("start"), 7) => Action::Dictate {
                action: dictation::Action::Start,
                recording: uuid(&wire["recordingId"])?,
                language: Some(match wire["language"].as_str() {
                    Some(lang @ ("zh-CN" | "en-US")) => lang.to_owned(),
                    _ => return Err(invalid),
                }),
            },
            (Some("read" | "finish" | "cancel"), 6) => Action::Dictate {
                action: super::payload(wire["action"].clone())?,
                recording: uuid(&wire["recordingId"])?,
                language: None,
            },
            _ => return Err(invalid),
        };
        Ok(Self {
            port,
            web_sha256: digest.to_owned(),
            frame,
            action,
        })
    }

    fn matches(&self, binding: &Value) -> bool {
        binding["version"] == 1
            && binding["port"] == self.port
            && binding["webSha256"].as_str() == Some(self.web_sha256.as_str())
    }
}

fn empty_outer(snapshot: &Value) -> bool {
    snapshot["agent"]["id"] == AGENT_ID
        && snapshot.get("sessionId") == Some(&Value::Null)
        && snapshot["pending"].is_null()
        && snapshot["sessions"].as_array().is_some_and(Vec::is_empty)
        && snapshot["runs"].as_array().is_some_and(Vec::is_empty)
}

fn capabilities(installed: &[&str]) -> Value {
    json!({"folder":true, "languages":dictation::public_languages(installed)})
}

#[derive(Default)]
pub(super) struct Channel(Mutex<Option<Publication>>);

struct Publication {
    hint: Value,
    frame: Option<Arc<Frame>>,
}

/// Arc identity prevents an old picker or recognition result from being
/// delivered to a new document, even if the same public UUID is reused.
pub(super) struct Frame {
    id: Uuid,
    hint: Value,
    assistant: Weak<Assistant>,
    grant: Weak<Grant>,
    operation: tokio::sync::Mutex<()>,
    links: OnceLock<Offer>,
    project: Mutex<Option<Arc<files::Project>>>,
}

impl Grant {
    /// Retain only a frame generation while the preview reacquires its session lock.
    pub(super) fn workbench_frame(&self) -> Option<Arc<Frame>> {
        self.workbench_input.0.lock().ok()?.as_ref()?.frame.clone()
    }

    pub(super) fn retire_workbench(&self) {
        let mut state = self
            .workbench_input
            .0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(frame) = state.take().and_then(|old| old.frame) {
            self.dictation.retire_frame(&frame);
        }
    }

    pub(super) fn publish_workbench(&self, snapshot: &mut Value, hint: Option<Value>) {
        let Some(hint) = hint.filter(|_| {
            self.runtime.get().is_none() && self.scope.authorize().is_ok() && empty_outer(snapshot)
        }) else {
            self.retire_workbench();
            return;
        };
        let mut state = self
            .workbench_input
            .0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if state.as_ref().is_none_or(|old| old.hint != hint) {
            if let Some(frame) = state.take().and_then(|old| old.frame) {
                self.dictation.retire_frame(&frame);
            }
            *state = Some(Publication {
                hint: hint.clone(),
                frame: None,
            });
        }
        snapshot["workbench"] = hint;
    }
}

impl Frame {
    fn bind(
        assistant: &Arc<Assistant>,
        grant: &Arc<Grant>,
        req: &Request,
    ) -> Result<Arc<Self>, Failure> {
        grant.scope.authorize()?;
        // Never initialize a portable runtime just to discover whether it exists.
        if grant.runtime.get().is_some() {
            grant.retire_workbench();
            return Err(Failure::Conflict);
        }
        let mut state = grant
            .workbench_input
            .0
            .lock()
            .map_err(|_| Failure::Unavailable)?;
        let published = state.as_mut().ok_or(Failure::Conflict)?;
        if !req.matches(&published.hint) {
            return Err(Failure::Conflict);
        }
        if matches!(&req.action, Action::Link(_)) && !supports_links(&req.web_sha256) {
            return Err(Failure::UpgradeRequired);
        }
        if let Some(active) = &published.frame {
            if active.id == req.frame {
                return Ok(Arc::clone(active));
            }
        }
        // Only a fresh parent/child handshake can change the draft owner.
        if !matches!(req.action, Action::Capabilities) {
            return Err(Failure::Conflict);
        }
        if let Some(old) = published.frame.take() {
            grant.dictation.retire_frame(&old);
        }
        let frame = Arc::new(Self {
            id: req.frame,
            hint: published.hint.clone(),
            assistant: Arc::downgrade(assistant),
            grant: Arc::downgrade(grant),
            operation: Default::default(),
            links: OnceLock::new(),
            project: Mutex::new(None),
        });
        published.frame = Some(Arc::clone(&frame));
        Ok(frame)
    }

    fn check(&self, grant: &Arc<Grant>) -> Result<(), Failure> {
        grant.scope.authorize()?;
        let assistant = self.assistant.upgrade().ok_or(Failure::Unauthorized)?;
        if !self.grant.ptr_eq(&Arc::downgrade(grant))
            || assistant.grants.closed.load(Ordering::Acquire)
            || !assistant
                .grants
                .entries
                .lock()
                .map_err(|_| Failure::Unavailable)?
                .values()
                .any(|entry| Arc::ptr_eq(entry, grant))
        {
            return Err(Failure::Unauthorized);
        }
        // Publisher checks the live in-process, loopback-only Desktop and its
        // compiled web digest. Compare the entire six-field hint, including host identity.
        if grant.runtime.get().is_some()
            || assistant
                .grants
                .workbench
                .binding(&grant.scope.instance)
                .as_ref()
                != Some(&self.hint)
            || !grant
                .workbench_frame()
                .as_deref()
                .is_some_and(|current| std::ptr::eq(current, self))
        {
            return Err(Failure::Conflict);
        }
        Ok(())
    }

    pub(super) fn current(&self) -> bool {
        self.grant
            .upgrade()
            .is_some_and(|grant| self.check(&grant).is_ok())
    }

    async fn resolve(&self) -> Result<(), Failure> {
        let grant = self.grant.upgrade().ok_or(Failure::Unauthorized)?;
        self.check(&grant)?;
        grant.scope.resolve().await?;
        self.check(&grant)
    }

    pub(super) async fn validate(&self) -> Result<(), Failure> {
        self.resolve().await.inspect_err(|_| self.invalidate())
    }

    async fn reply(
        &self,
        grant: &Arc<Grant>,
        refresh: bool,
        result: Value,
    ) -> Result<Value, Failure> {
        if refresh {
            self.validate().await?;
        } else {
            // No native wait for a capability or draft read.
            self.check(grant).inspect_err(|_| self.invalidate())?;
        }
        Ok(result)
    }

    pub(super) fn invalidate(&self) {
        if let Some(grant) = self.grant.upgrade() {
            let mut state = grant
                .workbench_input
                .0
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if state
                .as_ref()
                .and_then(|p| p.frame.as_deref())
                .is_some_and(|f| std::ptr::eq(f, self))
            {
                state.take();
                grant.dictation.retire_frame(self);
            }
        }
    }
}

impl Assistant {
    pub(super) async fn workbench_input(
        self: &Arc<Self>,
        grant: &Arc<Grant>,
        wire: Value,
    ) -> Result<Value, Failure> {
        let req = Request::parse(&wire)?;
        let frame = Frame::bind(self, grant, &req)?;
        // Do not enqueue another start, picker or link. A matching cancel can arrive
        // before the start receipt and must still retire that native recording.
        let _operation = if matches!(
            req.action,
            Action::Dictate {
                action: dictation::Action::Cancel,
                ..
            }
        ) {
            frame.operation.lock().await
        } else {
            frame.operation.try_lock().map_err(|_| Failure::Conflict)?
        };
        // Links include the registration checks in their one interaction deadline.
        if !matches!(req.action, Action::Link(_)) {
            frame.validate().await?;
        }
        let needs_refresh = !matches!(
            req.action,
            Action::Capabilities
                | Action::Dictate {
                    action: dictation::Action::Read,
                    ..
                }
        );
        let result = match req.action {
            Action::Capabilities => {
                let mut value = capabilities(dictation::languages());
                if supports_links(&req.web_sha256) {
                    let offer = frame.offer(grant)?;
                    value["links"] = offer.actions();
                }
                value
            }
            Action::Link(link) => return frame.follow(grant, link, shell::reveal).await,
            Action::PickFolder => {
                if grant.dictation.busy() {
                    return Err(Failure::Conflict);
                }
                let directory = Workspace::choose_for_workbench(&grant.scope).await?;
                if let Some(path) = directory.as_deref().filter(|_| frame.links.get().is_some()) {
                    frame.remember_project(grant, path).await?;
                }
                json!({"directory":directory})
            }
            Action::Dictate {
                action,
                recording,
                language,
            } => {
                grant
                    .dictation
                    .handle_frame(
                        &grant.scope,
                        Arc::clone(&frame),
                        action,
                        recording,
                        language,
                    )
                    .await?
            }
        };
        frame.reply(grant, needs_refresh, result).await
    }
}

#[cfg(test)]
#[path = "tests/workbench_input.rs"]
mod tests;
