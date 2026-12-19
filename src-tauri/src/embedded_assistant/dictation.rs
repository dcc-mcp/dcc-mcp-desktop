//! Native dictation is a draft input, scoped to one grant and conversation.
//! Audio never enters the loopback protocol or the conversation index.

use super::{Failure, Scope};
use crate::voice::{cancel_session, finish_session, start_session, DictationSink};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::{atomic::Ordering, Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};
use uuid::Uuid;

const LIMIT: usize = 8192;
const MAX_SILENCE: Duration = Duration::from_secs(8);
const MAX_DURATION: Duration = Duration::from_secs(120);
const RETENTION: Duration = Duration::from_secs(15);

/// Query installed language tokens only. Discovery never opens an audio device.
fn languages() -> &'static [&'static str] {
    static INSTALLED: OnceLock<Vec<&'static str>> = OnceLock::new();
    INSTALLED.get_or_init(|| {
        use winreg::{enums::HKEY_LOCAL_MACHINE, RegKey};
        let Ok(tokens) = RegKey::predef(HKEY_LOCAL_MACHINE)
            .open_subkey(r"SOFTWARE\Microsoft\Speech\Recognizers\Tokens")
        else {
            return Vec::new();
        };
        let mut found = Vec::new();
        for name in tokens.enum_keys().take(128).flatten() {
            let Ok(attributes) = tokens.open_subkey(format!(r"{name}\Attributes")) else {
                continue;
            };
            if let Ok(codes) = attributes.get_value::<String, _>("Language") {
                for code in codes.split(';') {
                    let lang = match u32::from_str_radix(code.trim(), 16) {
                        Ok(0x804) => "zh-CN",
                        Ok(0x409) => "en-US",
                        _ => continue,
                    };
                    if !found.contains(&lang) {
                        found.push(lang);
                    }
                }
            }
        }
        found
    })
}

pub(super) fn capability() -> Option<Value> {
    let mut available: Vec<&str> = languages().to_vec();
    let local_ready = crate::voice_bridge::VoiceBridgeSupervisor::shared()
        .status()
        .ready;
    if local_ready {
        for lang in ["zh-CN", "en-US", "ja-JP"] {
            if !available.contains(&lang) {
                available.push(lang);
            }
        }
    }
    (!available.is_empty()).then(|| {
        json!({
            "supported": true,
            "languages": available,
            "localVoice": local_ready,
            "provider": if local_ready { "local-whisper" } else { "windows-native" }
        })
    })
}

#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) enum Action {
    Start,
    Read,
    Finish,
    Cancel,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Request {
    pub(super) action: Action,
    pub(super) session_id: String,
    recording_id: String,
    language: Option<String>,
}

impl Request {
    fn validate(&self, available: &[&str]) -> Result<(), Failure> {
        let parsed = Uuid::parse_str(&self.recording_id).map_err(|_| Failure::InvalidRequest)?;
        if parsed.to_string() != self.recording_id
            || parsed.get_version_num() != 4
            || parsed.get_variant() != uuid::Variant::RFC4122
            || self.session_id.is_empty()
            || self.session_id.len() > 256
            || match self.action {
                Action::Start => !self
                    .language
                    .as_deref()
                    .is_some_and(|language| available.contains(&language)),
                _ => self.language.is_some(),
            }
        {
            return Err(Failure::InvalidRequest);
        }
        Ok(())
    }
}

struct Draft {
    phase: &'static str,
    partial: String,
    text: String,
    error: Option<&'static str>,
    touched: Instant,
}

impl Draft {
    fn new() -> Self {
        Self {
            phase: "starting",
            partial: String::new(),
            text: String::new(),
            error: None,
            touched: Instant::now(),
        }
    }

    fn active(&self) -> bool {
        matches!(self.phase, "starting" | "listening" | "finishing")
    }

    fn fail(&mut self, code: &'static str) {
        self.phase = "error";
        self.error = Some(code);
        self.partial.clear();
        self.text.clear();
    }

    fn event(&mut self, kind: &str, text: &str) {
        if !self.active() {
            return;
        }
        match kind {
            "ready" if self.phase == "starting" => self.phase = "listening",
            "interim" if self.phase == "listening" => {
                if text.encode_utf16().count() <= LIMIT {
                    self.partial = text.to_string();
                }
            }
            "final" => {
                let text = text.trim();
                let space = self.text.ends_with(|c: char| c.is_ascii_alphanumeric())
                    && text.starts_with(|c: char| c.is_ascii_alphanumeric());
                if self.text.encode_utf16().count()
                    + text.encode_utf16().count()
                    + usize::from(space)
                    > LIMIT
                {
                    self.fail("limit");
                    return;
                }
                if space {
                    self.text.push(' ');
                }
                self.text.push_str(text);
                self.partial.clear();
            }
            "ended" => {
                self.phase = "ended";
                self.partial.clear();
            }
            "error" => self.fail(match text {
                "permission_denied" => "permission_denied",
                "no_audio_device" => "no_audio_device",
                "no_recognizer" => "no_recognizer",
                "finish_timeout" => "finish_timeout",
                _ => "unavailable",
            }),
            _ => {}
        }
    }

    fn response(&self, id: &str) -> Value {
        let mut out =
            json!({"recordingId":id,"state":self.phase,"text":self.text,"partial":self.partial});
        if let Some(code) = self.error {
            out["error"] = json!(code);
        }
        out
    }
}

struct Recording {
    session: String,
    public: String,
    // No caller can choose or guess another grant's native process key.
    native: String,
    created: Instant,
    draft: Mutex<Draft>,
}

impl Recording {
    fn new(req: &Request) -> Arc<Self> {
        Arc::new(Self {
            session: req.session_id.clone(),
            public: req.recording_id.clone(),
            native: Uuid::new_v4().to_string(),
            created: Instant::now(),
            draft: Mutex::new(Draft::new()),
        })
    }
    fn state(&self) -> MutexGuard<'_, Draft> {
        self.draft
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
    fn matches(&self, req: &Request) -> bool {
        self.session == req.session_id && self.public == req.recording_id
    }
    fn sink(self: &Arc<Self>) -> DictationSink {
        let weak = Arc::downgrade(self);
        Arc::new(move |kind, text| {
            if let Some(record) = weak.upgrade() {
                record.state().event(kind, text);
            }
        })
    }
    fn read(&self) -> Value {
        let mut state = self.state();
        if state.active() {
            state.touched = Instant::now();
        }
        state.response(&self.public)
    }
    fn cancel(&self) {
        let mut state = self.state();
        state.phase = "cancelled";
        state.text.clear();
        state.partial.clear();
        state.error = None;
    }
    fn watch(self: &Arc<Self>, scope: &Scope) {
        let weak = Arc::downgrade(self);
        let revoked = Arc::clone(&scope.revoked);
        let expiry = scope.expiry;
        let id = self.native.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_millis(600)).await;
                let Some(current) = weak.upgrade() else { break };
                let now = Instant::now();
                let mut draft = current.state();
                if revoked.load(Ordering::Acquire) || now >= expiry {
                    draft.fail("expired");
                    break;
                }
                if !draft.active() {
                    if now.duration_since(draft.touched) > RETENTION {
                        draft.fail("expired");
                        break;
                    }
                    if draft.phase != "ended" {
                        break;
                    }
                } else if now.duration_since(draft.touched) > MAX_SILENCE
                    || now.duration_since(current.created) > MAX_DURATION
                {
                    draft.fail("timeout");
                    break;
                }
            }
            let _ =
                tokio::task::spawn_blocking(move || cancel_session(&crate::voice_manager(), &id))
                    .await;
        });
    }
}

#[derive(Default)]
pub(super) struct Dictation(Mutex<Option<Arc<Recording>>>);

impl Dictation {
    #[cfg(test)]
    pub(super) fn simulate_recording(&self) {
        self.select(&Request {
            action: Action::Start,
            session_id: "draft-session".into(),
            recording_id: Uuid::new_v4().to_string(),
            language: Some("en-US".into()),
        })
        .unwrap();
    }

    pub(super) fn busy(&self) -> bool {
        self.0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .as_ref()
            .is_some_and(|record| record.state().active())
    }
    fn select(&self, req: &Request) -> Result<Arc<Recording>, Failure> {
        let mut slot = self.0.lock().map_err(|_| Failure::Unavailable)?;
        if let Some(current) = slot.as_ref() {
            if current.matches(req) {
                if req.action == Action::Start {
                    return Err(Failure::Conflict);
                }
                return Ok(Arc::clone(current));
            }
            if current.state().active() {
                return Err(Failure::Conflict);
            }
        }
        if req.action != Action::Start {
            return Err(Failure::Conflict);
        }
        let record = Recording::new(req);
        *slot = Some(Arc::clone(&record));
        Ok(record)
    }
    pub(super) async fn handle(&self, scope: &Scope, req: Request) -> Result<Value, Failure> {
        req.validate(languages())?;
        scope.authorize()?;
        let record = self.select(&req)?;
        let id = record.native.clone();
        match req.action {
            Action::Read => {}
            Action::Start => {
                record.watch(scope);
                let language = req.language.ok_or(Failure::InvalidRequest)?;
                let sink = record.sink();
                let active = record.clone();
                let result = tokio::task::spawn_blocking(move || {
                    if !active.state().active() {
                        return Err("cancelled".to_string());
                    }
                    let manager = crate::voice_manager();
                    let result = start_session(manager.clone(), id.clone(), language, sink);
                    if result.is_ok() && !active.state().active() {
                        let _ = cancel_session(&manager, &id);
                    }
                    result
                })
                .await
                .map_err(|_| Failure::Unavailable)?;
                if result.is_err() {
                    record.state().fail("unavailable");
                }
            }
            Action::Finish => {
                let finish = {
                    let mut current = record.state();
                    let finish = matches!(current.phase, "listening" | "starting");
                    if finish {
                        current.phase = "finishing";
                    }
                    finish
                };
                if finish {
                    let sink = record.sink();
                    let result = tokio::task::spawn_blocking(move || {
                        finish_session(crate::voice_manager(), id, sink)
                    })
                    .await
                    .map_err(|_| Failure::Unavailable)?;
                    let mut current = record.state();
                    if result.is_err() && current.active() {
                        current.fail("unavailable");
                    }
                }
            }
            Action::Cancel => {
                record.cancel();
                tokio::task::spawn_blocking(move || cancel_session(&crate::voice_manager(), &id))
                    .await
                    .map_err(|_| Failure::Unavailable)?
                    .map_err(|_| Failure::Unavailable)?;
            }
        }
        scope.authorize()?;
        Ok(record.read())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn start() -> Request {
        Request {
            action: Action::Start,
            session_id: "one".into(),
            recording_id: Uuid::new_v4().to_string(),
            language: Some("zh-CN".into()),
        }
    }
    #[test]
    fn dictation_receipts_do_not_cross_sessions_or_microphone_owners() {
        let group = Dictation::default();
        let mut request = start();
        let a = group.select(&request).unwrap();
        assert!(group.select(&request).is_err());
        assert!(group.select(&start()).is_err());
        let b = Dictation::default().select(&request).unwrap();
        assert_ne!(a.native, b.native);
        request.action = Action::Read;
        request.session_id = "other".into();
        assert!(group.select(&request).is_err());
        let submit = a.sink();
        submit("ready", "");
        submit("interim", "尺寸");
        assert_eq!(a.read()["partial"], "尺寸");
        submit("final", "检查");
        submit("final", "模型");
        submit("final", "Maya");
        submit("final", "2022");
        assert_eq!(a.read()["text"], "检查模型Maya 2022");
        assert_eq!(a.read()["partial"], "");
        assert_eq!(b.read()["text"], "");
        a.cancel();
        submit("final", "late");
        assert_eq!(a.read()["text"], "");
        assert!(!group.busy());
    }
    #[test]
    fn finishing_accepts_final_text_once_and_ignores_late_events() {
        let mut state = Draft::new();
        state.phase = "finishing";
        state.event("interim", "discard");
        state.event("final", "保留");
        state.event("ended", "");
        state.event("final", "late");
        assert_eq!(state.phase, "ended");
        assert_eq!(state.text, "保留");
        assert!(!state.active());
    }
    #[test]
    fn reject_unsupported_language_and_hide_native_errors() {
        let req = start();
        assert!(req.validate(&["zh-CN"]).is_ok());
        assert!(req.validate(&["en-US"]).is_err());
        let mut state = Draft::new();
        state.event("error", "internal path in diagnostics");
        assert_eq!(state.response("r")["error"], "unavailable");
        assert!(!state.response("r").to_string().contains("internal"));
        let mut long = Draft::new();
        long.event("final", &"🧊".repeat(4100));
        assert_eq!(long.response("r")["error"], "limit");
    }
}
