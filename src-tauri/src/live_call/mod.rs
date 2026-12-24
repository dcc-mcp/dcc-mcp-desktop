//! Live voice calls for the desktop client.
//!
//! A call is a WebRTC media path negotiated through `codex app-server`. The
//! realtime model only listens and speaks; the agent's work stays in the normal
//! text session and is read back into the call through `appendSpeech`.

pub mod agent;
pub mod codex;
pub mod preflight;
pub mod rpc;

#[cfg(test)]
#[path = "codex_tests.rs"]
mod codex_tests;

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

pub use agent::Delegate;
pub use codex::{CodexSession, LiveCallError};

/// Notification kinds forwarded to the renderer.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveCallEvent {
    pub session_id: String,
    pub kind: String,
    pub role: Option<String>,
    pub text: Option<String>,
    pub reason: Option<String>,
}

pub struct LiveCallSession {
    pub id: String,
    inner: Arc<CodexSession>,
}

impl LiveCallSession {
    pub fn new(id: String, inner: Arc<CodexSession>) -> Self {
        Self { id, inner }
    }
    pub fn speak(&self, text: &str) -> Result<(), LiveCallError> {
        self.inner.speak(text)
    }

    pub fn stop(&self) -> Result<(), LiveCallError> {
        self.inner.stop()
    }

    pub fn force_stop(&self) {
        self.inner.force_stop();
    }

    pub fn thread_id(&self) -> &str {
        self.inner.thread_id()
    }

    pub fn client(&self) -> &Arc<rpc::RpcClient> {
        self.inner.client()
    }
}

#[derive(Default)]
pub struct LiveCallState {
    sessions: Mutex<HashMap<String, Arc<LiveCallSession>>>,
    counter: AtomicU64,
    shutting_down: AtomicBool,
}

impl LiveCallState {
    pub fn new_session_id(&self) -> String {
        let sequence = self.counter.fetch_add(1, Ordering::SeqCst);
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|value| value.as_millis())
            .unwrap_or_default();
        format!("voice-{stamp}-{sequence}")
    }

    pub fn insert(&self, session: Arc<LiveCallSession>) {
        let mut guard = self.sessions.lock().expect("voice sessions poisoned");
        if self.shutting_down.load(Ordering::SeqCst) {
            drop(guard);
            session.force_stop();
            return;
        }
        guard.insert(session.id.clone(), session);
    }

    pub fn get(&self, session_id: &str) -> Option<Arc<LiveCallSession>> {
        self.sessions
            .lock()
            .expect("voice sessions poisoned")
            .get(session_id)
            .cloned()
    }

    pub fn remove(&self, session_id: &str) -> Option<Arc<LiveCallSession>> {
        self.sessions
            .lock()
            .expect("voice sessions poisoned")
            .remove(session_id)
    }

    pub fn active_count(&self) -> usize {
        self.sessions.lock().expect("voice sessions poisoned").len()
    }

    /// Gracefully stop and terminate every active desktop-side live voice session on app exit,
    /// and reject late registrations after shutdown begins.
    pub fn stop_all(&self) {
        let drained: Vec<Arc<LiveCallSession>> = match self.sessions.lock() {
            Ok(mut guard) => {
                self.shutting_down.store(true, Ordering::SeqCst);
                guard.drain().map(|(_, session)| session).collect()
            }
            Err(poisoned) => {
                self.shutting_down.store(true, Ordering::SeqCst);
                poisoned
                    .into_inner()
                    .drain()
                    .map(|(_, session)| session)
                    .collect()
            }
        };
        for session in drained {
            session.force_stop();
        }
    }
}

/// Map a `thread/realtime/*` notification into a renderer-facing event.
pub fn event_from_notification(
    session_id: &str,
    thread_id: &str,
    method: &str,
    params: &serde_json::Value,
) -> Option<LiveCallEvent> {
    if let Some(value) = params.get("threadId").and_then(|value| value.as_str()) {
        if value != thread_id {
            return None;
        }
    }
    let text = params
        .get("delta")
        .or_else(|| params.get("text"))
        .and_then(|value| value.as_str())
        .map(str::to_string);
    let role = params
        .get("role")
        .and_then(|value| value.as_str())
        .map(str::to_string);
    let kind = match method {
        "thread/realtime/transcript/delta" | "thread/realtime/item/transcript/delta" => {
            "transcriptDelta"
        }
        "thread/realtime/transcript/done" => "transcriptDone",
        "thread/realtime/closed" => "closed",
        "thread/realtime/error" => "error",
        "thread/realtime/started" => "started",
        _ => return None,
    };
    Some(LiveCallEvent {
        session_id: session_id.to_string(),
        kind: kind.to_string(),
        role,
        text,
        reason: params
            .get("message")
            .or_else(|| params.get("reason"))
            .and_then(|value| value.as_str())
            .map(str::to_string),
    })
}

/// Split accumulated agent text into speakable sentences. Returns the sentences
/// to speak now plus whatever is still incomplete.
pub fn take_sentences(buffer: &mut String) -> Vec<String> {
    const SOFT_LIMIT: usize = 140;

    let mut sentences = Vec::new();
    let mut start = 0usize;
    let mut last_break: Option<usize> = None;

    for (index, ch) in buffer.char_indices() {
        let boundary = matches!(ch, '.' | '!' | '?' | '\n' | '。' | '！' | '？' | '；' | ';');
        if boundary {
            let end = index + ch.len_utf8();
            let candidate = buffer[start..end].trim();
            if !candidate.is_empty() {
                sentences.push(candidate.to_string());
            }
            start = end;
            last_break = None;
            continue;
        }
        if matches!(ch, ',' | '，' | '、') {
            last_break = Some(index + ch.len_utf8());
        }
        if index + ch.len_utf8() - start >= SOFT_LIMIT {
            let end = last_break.unwrap_or(index + ch.len_utf8());
            let candidate = buffer[start..end].trim();
            if !candidate.is_empty() {
                sentences.push(candidate.to_string());
            }
            start = end;
            last_break = None;
        }
    }

    *buffer = buffer[start..].to_string();
    sentences
}

/// Pump notifications from a live session into a sink until it closes.
///
/// When a delegate is attached, spoken requests are forwarded to the agent
/// thread and its reply is read back into the call one sentence at a time.
pub fn pump_session<F>(session: Arc<LiveCallSession>, delegate: Option<Delegate>, sink: F)
where
    F: Fn(LiveCallEvent) + Send + 'static,
{
    let thread_id = session.thread_id().to_string();
    let session_id = session.id.clone();
    let client = Arc::clone(session.client());
    let mut speaking_buffer = String::new();

    std::thread::spawn(move || loop {
        let notification = match client.next_notification(Duration::from_millis(500)) {
            Ok(notification) => notification,
            Err(rpc::RpcError::Timeout { .. }) => {
                if client.is_closed() {
                    break;
                }
                continue;
            }
            Err(_) => break,
        };

        let method = notification
            .get("method")
            .and_then(|value| value.as_str())
            .unwrap_or_default();
        let params = notification
            .get("params")
            .cloned()
            .unwrap_or(serde_json::Value::Null);
        let params_thread = params.get("threadId").and_then(|value| value.as_str());

        // The agent thread answers with text; speak it as it arrives.
        if let Some(delegate) = delegate.as_ref() {
            if params_thread == Some(delegate.thread_id.as_str()) {
                match method {
                    "turn/started" => sink(LiveCallEvent {
                        session_id: session_id.clone(),
                        kind: "agentThinking".to_string(),
                        role: None,
                        text: None,
                        reason: None,
                    }),
                    "item/agentMessage/delta" => {
                        if let Some(delta) = params.get("delta").and_then(|value| value.as_str()) {
                            speaking_buffer.push_str(delta);
                            for sentence in take_sentences(&mut speaking_buffer) {
                                let _ = session.speak(&sentence);
                                sink(LiveCallEvent {
                                    session_id: session_id.clone(),
                                    kind: "agentReply".to_string(),
                                    role: Some("assistant".to_string()),
                                    text: Some(sentence),
                                    reason: None,
                                });
                            }
                        }
                    }
                    "turn/completed" => {
                        let tail = speaking_buffer.trim().to_string();
                        speaking_buffer.clear();
                        if !tail.is_empty() {
                            let _ = session.speak(&tail);
                            sink(LiveCallEvent {
                                session_id: session_id.clone(),
                                kind: "agentReply".to_string(),
                                role: Some("assistant".to_string()),
                                text: Some(tail),
                                reason: None,
                            });
                        }
                    }
                    _ => {}
                }
                continue;
            }
        }

        let Some(event) = event_from_notification(&session_id, &thread_id, method, &params) else {
            continue;
        };

        // A finished user utterance is a request for the agent, not for the
        // realtime model, which is instructed to leave the work alone.
        if event.kind == "transcriptDone" && event.role.as_deref() == Some("user") {
            if let (Some(delegate), Some(text)) = (delegate.as_ref(), event.text.as_deref()) {
                if let Err(error) = delegate.ask(&client, text, Duration::from_secs(20)) {
                    sink(LiveCallEvent {
                        session_id: session_id.clone(),
                        kind: "delegationFailed".to_string(),
                        role: None,
                        text: None,
                        reason: Some(error.message),
                    });
                }
            }
        }

        let terminal = event.kind == "closed" || event.kind == "error";
        sink(event);
        if terminal {
            break;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn maps_transcript_delta_for_matching_thread() {
        let event = event_from_notification(
            "s1",
            "t1",
            "thread/realtime/transcript/delta",
            &json!({ "threadId": "t1", "role": "user", "delta": "hi" }),
        )
        .expect("event");
        assert_eq!(event.kind, "transcriptDelta");
        assert_eq!(event.role.as_deref(), Some("user"));
        assert_eq!(event.text.as_deref(), Some("hi"));
    }

    #[test]
    fn ignores_other_threads_and_unknown_methods() {
        assert!(event_from_notification(
            "s1",
            "t1",
            "thread/realtime/transcript/delta",
            &json!({ "threadId": "t2", "delta": "hi" })
        )
        .is_none());
        assert!(event_from_notification("s1", "t1", "thread/started", &json!({})).is_none());
    }

    #[test]
    fn maps_error_message_into_reason() {
        let event = event_from_notification(
            "s1",
            "t1",
            "thread/realtime/error",
            &json!({ "threadId": "t1", "message": "boom" }),
        )
        .expect("event");
        assert_eq!(event.kind, "error");
        assert_eq!(event.reason.as_deref(), Some("boom"));
    }

    #[test]
    fn splits_agent_text_into_speakable_sentences() {
        let mut buffer = String::from("The scene is open. Three objects");
        let sentences = take_sentences(&mut buffer);
        assert_eq!(sentences, vec!["The scene is open.".to_string()]);
        assert_eq!(buffer, " Three objects");

        let mut chinese = String::from("场景已经打开了。选中了三个物体");
        assert_eq!(
            take_sentences(&mut chinese),
            vec!["场景已经打开了。".to_string()]
        );
        assert_eq!(chinese, "选中了三个物体");
    }

    #[test]
    fn breaks_long_runs_without_punctuation() {
        let mut buffer = "a".repeat(200);
        let sentences = take_sentences(&mut buffer);
        assert_eq!(sentences.len(), 1);
        assert!(sentences[0].len() >= 140);
        assert!(buffer.len() < 200);
    }

    #[test]
    fn keeps_an_unfinished_sentence_in_the_buffer() {
        let mut buffer = String::from("no terminator yet");
        assert!(take_sentences(&mut buffer).is_empty());
        assert_eq!(buffer, "no terminator yet");
    }

    #[test]
    fn session_ids_are_unique() {
        let state = LiveCallState::default();
        let a = state.new_session_id();
        let b = state.new_session_id();
        assert_ne!(a, b);
    }
}
