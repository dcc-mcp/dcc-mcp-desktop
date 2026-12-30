//! Constrain portable web requests to the conversation and attempt shown in this preview.
use super::{
    gateway::Scope, model_options, presentation::attempt, run_input, Failure, Instance, AGENT_ID,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::{atomic::AtomicBool, Arc};
use std::time::{Duration, Instant};

/// The preview can only relay the closed wire object for its own verified ZIP.
/// Keep frame IDs out of all session-selection and run-input code.
#[derive(Deserialize)]
#[serde(try_from = "Value")]
pub(super) struct WorkbenchInput(Value);

impl TryFrom<Value> for WorkbenchInput {
    type Error = &'static str;

    fn try_from(wire: Value) -> Result<Self, Self::Error> {
        super::workbench_input::Request::parse(&wire).map_err(|_| "Invalid workbench input")?;
        Ok(Self(wire))
    }
}

impl WorkbenchInput {
    pub(super) fn payload(
        self,
        selected: Option<&str>,
        pending: bool,
        preview_sha256: &str,
    ) -> Result<Value, Failure> {
        if selected.is_some() || pending || self.0["webSha256"] != preview_sha256 {
            return Err(Failure::Conflict);
        }
        Ok(self.0)
    }
}

/// A non-null selected ID is insufficient if the grant no longer lists this
/// conversation, or if two rows disagree on its owner.
pub(super) fn current_session<'a>(selected: Option<&'a str>, snapshot: &Value) -> Option<&'a str> {
    let id = selected?;
    if id.trim().is_empty()
        || id.len() > 256
        || snapshot["sessionId"] != id
        || snapshot["agent"]["id"] != AGENT_ID
    {
        return None;
    }
    let mut matches = snapshot["sessions"]
        .as_array()?
        .iter()
        .filter(|row| row["id"] == id);
    let row = matches.next()?;
    (matches.next().is_none() && row["agent_id"] == AGENT_ID).then_some(id)
}

/// One write per idle, verified snapshot. Never export the grant or provider configuration.
pub(super) struct ModelScope {
    instance: Instance,
    grant: Arc<AtomicBool>,
    session: String,
    current: Option<String>,
    options: model_options::Options,
    observed: Instant,
}

impl ModelScope {
    pub(super) fn project(
        scope: &Scope,
        selected: Option<&str>,
        snapshot: &Value,
        view: &mut Value,
    ) -> Option<Self> {
        scope.authorize().ok()?;
        let session = current_session(selected, snapshot)?;
        let raw = &snapshot["modelSelection"];
        let current = raw["current"].as_str()?;
        let current = (current != "@default").then_some(current);
        let options = model_options::Options::parse(raw);
        let menu = options.menu(current)?;
        // Native discovery filters malformed entries. A menu that needed
        // filtering here is not the same menu the broker verified.
        if menu["models"] != raw["models"] {
            return None;
        }
        view["modelSelection"] = menu;
        let idle = match snapshot["runs"].as_array()?.as_slice() {
            [] => true,
            [run] => {
                run["sessionId"] == session
                    && matches!(
                        run["status"].as_str(),
                        Some("completed" | "failed" | "cancelled")
                    )
            }
            _ => false,
        };
        if !idle || view["canSend"] != true {
            return None;
        }
        Some(Self {
            instance: scope.instance.clone(),
            grant: Arc::clone(&scope.revoked),
            session: session.into(),
            current: current.map(str::to_owned),
            options,
            observed: Instant::now(),
        })
    }

    pub(super) fn payload(
        mut self,
        scope: &Scope,
        selected: Option<&str>,
        selection: model_options::Selection,
    ) -> Result<Value, Failure> {
        scope.authorize()?;
        if self.instance != scope.instance
            || !Arc::ptr_eq(&self.grant, &scope.revoked)
            || selected != Some(self.session.as_str())
            || selection.session_id != self.session
            // Match Runtime::model_menu's discovery lifetime. The broker
            // checks live options and idle state again at dispatch.
            || self.observed.elapsed() >= Duration::from_secs(60)
            || !self.options.apply(&mut self.current, &selection)
        {
            return Err(Failure::Conflict);
        }
        Ok(json!({
            "sessionId": self.session,
            "modelId": selection.model_id,
            "expectedModelId": selection.expected_model_id,
        }))
    }
}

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
