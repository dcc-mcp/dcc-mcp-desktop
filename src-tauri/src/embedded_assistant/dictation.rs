//! Native dictation is a draft input, scoped to one grant and conversation.
//! Audio never enters the loopback protocol or the conversation index.

use super::{workbench_input::Frame, Failure, Scope};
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
pub(super) fn languages() -> &'static [&'static str] {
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
    // This route starts Windows Speech via start_session. The separate local
    // transcription bridge cannot authorize a language here. Its blocking
    // health probe also does not belong on the async snapshot path.
    public_capability(languages())
}

pub(super) fn public_languages(installed: &[&str]) -> Vec<&'static str> {
    ["zh-CN", "en-US"]
        .into_iter()
        .filter(|lang| installed.contains(lang))
        .collect()
}

fn public_capability(installed: &[&str]) -> Option<Value> {
    // The portable client rejects additional keys, including provider details.
    let available = public_languages(installed);
    (!available.is_empty()).then(|| json!({"supported":true, "languages":available}))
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

// A frame UUID is not a conversation ID. Both owners compete for one grant-local
// slot and the existing process-wide VoiceManager, but cannot read one another.
enum Owner {
    Conversation(String),
    Workbench(Arc<Frame>),
}

impl Owner {
    fn same(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Conversation(a), Self::Conversation(b)) => a == b,
            (Self::Workbench(a), Self::Workbench(b)) => Arc::ptr_eq(a, b),
            _ => false,
        }
    }

    fn current(&self) -> bool {
        match self {
            Self::Conversation(_) => true,
            Self::Workbench(frame) => frame.current(),
        }
    }
}

struct Recording {
    owner: Owner,
    public: String,
    // No caller can choose or guess another grant's native process key.
    native: String,
    retired: Arc<tokio::sync::Notify>,
    created: Instant,
    draft: Mutex<Draft>,
}

impl Recording {
    fn new(owner: Owner, public: String) -> Arc<Self> {
        Arc::new(Self {
            owner,
            public,
            native: Uuid::new_v4().to_string(),
            retired: Arc::new(tokio::sync::Notify::new()),
            created: Instant::now(),
            draft: Mutex::new(Draft::new()),
        })
    }
    fn state(&self) -> MutexGuard<'_, Draft> {
        self.draft
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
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
        let retired = Arc::clone(&self.retired);
        tokio::spawn(async move {
            loop {
                if tokio::time::timeout(Duration::from_millis(600), retired.notified())
                    .await
                    .is_ok()
                {
                    break;
                }
                let Some(current) = weak.upgrade() else { break };
                if let Owner::Workbench(frame) = &current.owner {
                    // Reads already resolve the registration. Check it during a quiet
                    // recording too, without waking the portable conversation runtime.
                    let quiet = {
                        let draft = current.state();
                        draft.active() && draft.touched.elapsed() >= Duration::from_secs(2)
                    };
                    if !frame.current()
                        || (quiet
                            && !matches!(
                                tokio::time::timeout(Duration::from_secs(2), frame.validate())
                                    .await,
                                Ok(Ok(()))
                            ))
                    {
                        current.cancel();
                        frame.invalidate();
                        break;
                    }
                }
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

    #[cfg(test)]
    pub(super) fn simulate_frame(
        &self,
        frame: Arc<Frame>,
        recording: Uuid,
    ) -> Result<DictationSink, Failure> {
        self.select_owner(
            Owner::Workbench(frame),
            &Action::Start,
            recording.to_string(),
        )
        .map(|record| record.sink())
    }

    pub(super) fn busy(&self) -> bool {
        self.0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .as_ref()
            .is_some_and(|record| record.state().active())
    }
    pub(super) fn retire_frame(&self, frame: &Frame) {
        let mut slot = self
            .0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(record) = slot.as_ref() {
            if matches!(&record.owner, Owner::Workbench(owner) if std::ptr::eq(owner.as_ref(), frame))
            {
                record.cancel();
                // The existing watcher retires only this recording's private native key.
                record.retired.notify_one();
                *slot = None;
            }
        }
    }

    #[cfg(test)]
    fn select(&self, req: &Request) -> Result<Arc<Recording>, Failure> {
        self.select_owner(
            Owner::Conversation(req.session_id.clone()),
            &req.action,
            req.recording_id.clone(),
        )
    }

    fn select_owner(
        &self,
        owner: Owner,
        action: &Action,
        public: String,
    ) -> Result<Arc<Recording>, Failure> {
        let mut slot = self.0.lock().map_err(|_| Failure::Unavailable)?;
        if let Some(current) = slot.as_ref() {
            if current.owner.same(&owner) && current.public == public {
                if *action == Action::Start {
                    return Err(Failure::Conflict);
                }
                return Ok(Arc::clone(current));
            }
            if current.state().active() {
                return Err(Failure::Conflict);
            }
        }
        if *action != Action::Start {
            return Err(Failure::Conflict);
        }
        let record = Recording::new(owner, public);
        *slot = Some(Arc::clone(&record));
        Ok(record)
    }
    pub(super) async fn handle(&self, scope: &Scope, req: Request) -> Result<Value, Failure> {
        req.validate(if req.action == Action::Start {
            languages()
        } else {
            &[]
        })?;
        self.run(
            scope,
            Owner::Conversation(req.session_id),
            req.action,
            req.recording_id,
            req.language,
        )
        .await
    }

    pub(super) async fn handle_frame(
        &self,
        scope: &Scope,
        frame: Arc<Frame>,
        action: Action,
        recording: Uuid,
        language: Option<String>,
    ) -> Result<Value, Failure> {
        if action == Action::Start
            && !language
                .as_deref()
                .is_some_and(|lang| languages().contains(&lang))
        {
            return Err(Failure::InvalidRequest);
        }
        self.run(
            scope,
            Owner::Workbench(frame),
            action,
            recording.to_string(),
            language,
        )
        .await
    }

    async fn run(
        &self,
        scope: &Scope,
        owner: Owner,
        action: Action,
        public: String,
        language: Option<String>,
    ) -> Result<Value, Failure> {
        scope.authorize()?;
        let record = self.select_owner(owner, &action, public)?;
        if !record.owner.current() {
            record.cancel();
            return Err(Failure::Conflict);
        }
        let id = record.native.clone();
        match action {
            Action::Read => {}
            Action::Start => {
                record.watch(scope);
                let language = language.ok_or(Failure::InvalidRequest)?;
                let sink = record.sink();
                let active = record.clone();
                let result = tokio::task::spawn_blocking(move || {
                    if !active.owner.current() || !active.state().active() {
                        return Err("cancelled".to_string());
                    }
                    let manager = crate::voice_manager();
                    let result = start_session(manager.clone(), id.clone(), language, sink);
                    if result.is_ok() && (!active.owner.current() || !active.state().active()) {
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

    #[test]
    fn only_dispatchable_recognizers_reach_the_strict_portable_contract() {
        assert!(public_capability(&[]).is_none());
        assert!(public_capability(&["ja-JP"]).is_none());
        for language in ["zh-CN", "en-US"] {
            assert_eq!(
                public_capability(&[language]),
                Some(json!({"supported":true,"languages":[language]}))
            );
        }
        assert_eq!(
            public_capability(&["en-US", "ja-JP", "zh-CN", "en-US"]),
            Some(json!({"supported":true,"languages":["zh-CN","en-US"]}))
        );
    }

    #[test]
    fn installed_dictation_capability_matches_native_validation_without_recording() {
        let installed = languages();
        let advertised = capability();
        eprintln!("Embedded Windows recognizer languages (read only): {installed:?}");
        assert_eq!(advertised.is_some(), !installed.is_empty());
        if let Some(value) = advertised {
            assert_eq!(value.as_object().unwrap().len(), 2);
            assert_eq!(value["supported"], true);
            for language in ["zh-CN", "en-US", "ja-JP"] {
                let mut request = start();
                request.language = Some(language.into());
                assert_eq!(
                    request.validate(installed).is_ok(),
                    value["languages"]
                        .as_array()
                        .unwrap()
                        .contains(&json!(language))
                );
            }
        }
    }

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
