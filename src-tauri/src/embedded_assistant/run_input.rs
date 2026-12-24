//! Narrow contract for supplementing a grant-owned prompt. Never accepts a URL.

use super::{presentation::attempt, Failure, AGENT_ID};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Request {
    pub session_id: String,
    pub run_key: String,
    attempt: u64,
    body: Body,
}

#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Body {
    content: String,
    idempotency_key: String,
}

pub(super) fn permitted(run: &Value, session: &str, key: &str) -> bool {
    run["session_id"] == session
        && run["id"] == key
        && run["agent_id"] == AGENT_ID
        && run["kind"] == "prompt"
        && run["needs_reconciliation"] == false
        && attempt(&run["attempts"]).is_some()
        && matches!(run["status"].as_str(), Some("queued" | "running" | "retry_wait"))
        // Older servers omit steer. "none" still supports the durable next-turn queue.
        && matches!(run["steer"].as_str(), Some("native" | "next_step" | "none"))
}

impl Request {
    pub(super) fn checked_body(&self, run: &Value) -> Result<Value, Failure> {
        if !permitted(run, &self.session_id, &self.run_key)
            || attempt(&run["attempts"]) != Some(self.attempt)
        {
            return Err(Failure::Conflict);
        }
        let key = &self.body.idempotency_key;
        let text = &self.body.content;
        if text.trim().is_empty()
            || text.contains('\0')
            || text.encode_utf16().count() > 65536
            || !(1..=200).contains(&key.len())
            || !key
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
        {
            return Err(Failure::InvalidRequest);
        }
        Ok(json!({"content":text,"idempotency_key":key}))
    }
}

pub(super) fn receipt(reply: &Value, key: &str) -> Result<Value, Failure> {
    let reason = reply["reason"]
        .as_str()
        .ok_or(Failure::RuntimeIncompatible)?;
    if reply["run_id"] != key
        || !matches!(
            reply["outcome"].as_str(),
            Some("queued" | "steered" | "refused")
        )
        || !(1..=64).contains(&reason.len())
        || !reason.bytes().all(|c| c.is_ascii_lowercase() || c == b'_')
    {
        return Err(Failure::RuntimeIncompatible);
    }
    Ok(json!({"run_id":key,"outcome":reply["outcome"],"reason":reason}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn input_requires_the_current_authorized_attempt() {
        let run = json!({"id":"r","session_id":"s","agent_id":AGENT_ID,"kind":"prompt",
            "status":"running","needs_reconciliation":false,"attempts":2,"steer":"native"});
        let body = json!({"content":"  more\n","idempotency_key":"key-1"});
        let mut payload = json!({"runKey":"r","sessionId":"s","attempt":2,"body":body});
        let request: Request = serde_json::from_value(payload.clone()).unwrap();
        assert_eq!(request.checked_body(&run).unwrap(), body);
        for (field, value) in [
            ("id", json!("old")),
            ("session_id", json!("another")),
            ("agent_id", json!("other")),
            ("attempts", json!(3)),
            ("kind", json!("job")),
            ("needs_reconciliation", json!(true)),
            ("steer", Value::Null),
            ("status", json!("cancel_requested")),
            ("status", json!("completed")),
        ] {
            let mut current = run.clone();
            current[field] = value;
            assert_eq!(request.checked_body(&current), Err(Failure::Conflict));
        }
        payload["body"]["approve"] = json!(true);
        assert!(serde_json::from_value::<Request>(payload).is_err());
    }

    #[test]
    fn receipts_are_bound_and_projected() {
        let mut reply =
            json!({"run_id":"r","outcome":"queued","reason":"pending_approval","extra":1});
        assert_eq!(
            receipt(&reply, "r").unwrap(),
            json!({"run_id":"r","outcome":"queued","reason":"pending_approval"})
        );
        assert!(receipt(&reply, "other").is_err());
        reply["outcome"] = json!("sent");
        assert!(receipt(&reply, "r").is_err());

        for reason in ["", "UPPER", "has-dash", &"x".repeat(65)] {
            reply["outcome"] = json!("queued");
            reply["reason"] = json!(reason);
            assert_eq!(receipt(&reply, "r"), Err(Failure::RuntimeIncompatible));
        }
    }

    #[test]
    fn checked_body_rejects_invalid_content_and_idempotency_keys() {
        let run = json!({"id":"r","session_id":"s","agent_id":AGENT_ID,"kind":"prompt",
            "status":"running","needs_reconciliation":false,"attempts":2,"steer":"native"});
        let request = |content: &str, key: &str| {
            serde_json::from_value::<Request>(json!({
                "runKey":"r", "sessionId":"s", "attempt":2,
                "body":{"content":content,"idempotency_key":key}
            }))
            .unwrap()
        };
        for (content, key) in [
            ("   ", "ok"),
            ("hello\0world", "ok"),
            ("hello", "bad key"),
            ("hello", ""),
            ("hello", &"x".repeat(201)),
        ] {
            assert_eq!(
                request(content, key).checked_body(&run),
                Err(Failure::InvalidRequest)
            );
        }
    }

    #[test]
    fn permitted_rejects_legacy_or_non_prompt_runs() {
        let base = json!({"id":"r","session_id":"s","agent_id":AGENT_ID,"kind":"prompt",
            "status":"running","needs_reconciliation":false,"attempts":2,"steer":"native"});
        assert!(permitted(&base, "s", "r"));
        for field in ["steer", "attempts"] {
            let mut legacy = base.clone();
            legacy.as_object_mut().unwrap().remove(field);
            assert!(!permitted(&legacy, "s", "r"));
        }
    }
}
