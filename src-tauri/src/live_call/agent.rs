//! The agent side of a live call.
//!
//! A call has two brains: the realtime model that listens and speaks, and a
//! normal Codex thread that actually does the work. This module owns the second
//! one. Replies stream back as `item/agentMessage/delta` notifications, which
//! the session pump reads into the call.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};

use super::codex::LiveCallError;
use super::rpc::RpcClient;

pub struct Delegate {
    pub thread_id: String,
}

/// Start the worker thread for a call. It is ephemeral and read-only: a voice
/// request must never mutate the workspace without a human reading the diff.
pub fn start_delegate(
    client: &Arc<RpcClient>,
    cwd: Option<&Path>,
    timeout: Duration,
) -> Result<Delegate, LiveCallError> {
    let response = client
        .request(
            "thread/start",
            json!({
                "cwd": cwd,
                "ephemeral": true,
                "environments": [],
                "sandbox": "read-only",
                "approvalPolicy": "never",
            }),
            timeout,
        )
        .map_err(LiveCallError::from_rpc)?;

    let thread_id = response
        .get("thread")
        .and_then(|value| value.get("id"))
        .and_then(Value::as_str)
        .ok_or_else(|| {
            LiveCallError::new("thread_failed", "Codex did not return a worker thread.")
        })?
        .to_string();

    Ok(Delegate { thread_id })
}

impl Delegate {
    /// Hand a spoken request to the agent. The reply arrives as notifications.
    pub fn ask(
        &self,
        client: &Arc<RpcClient>,
        text: &str,
        timeout: Duration,
    ) -> Result<(), LiveCallError> {
        let trimmed = text.trim();
        if trimmed.is_empty() {
            return Ok(());
        }
        client
            .request(
                "turn/start",
                json!({
                    "threadId": self.thread_id,
                    "input": [{
                        "type": "text",
                        "text": trimmed,
                        "text_elements": [],
                    }],
                }),
                timeout,
            )
            .map(|_| ())
            .map_err(LiveCallError::from_rpc)
    }
}
