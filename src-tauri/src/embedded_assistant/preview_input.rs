//! Constrain the portable web request to the attempt just shown in this preview.
use super::{presentation::attempt, run_input, Failure};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct WebInput {
    session_id: String,
    run_key: String,
    attempt: u64,
    method: String,
    path: String,
    body: run_input::Body,
}

pub(super) struct InputScope {
    session: String,
    key: String,
    attempt: u64,
}

impl InputScope {
    pub(super) fn from_snapshot(
        selected: Option<&str>,
        snapshot: &Value,
        view: &Value,
    ) -> Option<Self> {
        let session = selected?;
        let run = &snapshot["runs"][0];
        let key = run["runKey"].as_str()?;
        let number = attempt(&run["attempt"])?;
        if session.trim().is_empty()
            || session.len() > 256
            || !(1..=100).contains(&key.len())
            || !key
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
            || snapshot["sessionId"] != session
            || run["sessionId"] != session
            || run["canSubmitInput"] != true
            || !matches!(
                run["status"].as_str(),
                Some("queued" | "running" | "retry_wait")
            )
            || !snapshot["notice"].is_null()
            || !snapshot["outcome"].is_null()
            || view["pending"]["key"] != key
            || view["pending"]["attempt"] != number
            || view["pending"]["phase"] == "waiting"
        {
            return None;
        }
        Some(Self {
            session: session.into(),
            key: key.into(),
            attempt: number,
        })
    }

    pub(super) fn payload(self, selected: Option<&str>, input: WebInput) -> Result<Value, Failure> {
        if selected != Some(self.session.as_str())
            || input.session_id != self.session
            || input.run_key != self.key
            || input.attempt != self.attempt
        {
            return Err(Failure::Conflict);
        }
        if input.method != "POST" || input.path != format!("/api/v1/runs/{}/inputs", self.key) {
            return Err(Failure::InvalidRequest);
        }
        // The broker owns the endpoint, reauthorizes and checks the live attempt.
        Ok(json!({"sessionId": self.session, "runKey": self.key,
            "attempt": self.attempt, "body": input.body}))
    }
}

#[cfg(test)]
#[path = "preview_input_tests.rs"]
mod tests;
