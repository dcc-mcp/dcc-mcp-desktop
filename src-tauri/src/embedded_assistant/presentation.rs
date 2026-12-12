//! Public presentation of one conversation. This projection cannot authorize work.

use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;

pub(super) struct EventProjection {
    // Per-conversation salt. Neither a provider ID nor a grant crosses the bridge.
    namespace: Uuid,
}

impl Default for EventProjection {
    fn default() -> Self {
        Self {
            namespace: Uuid::new_v4(),
        }
    }
}

pub(super) fn attempt(number: &Value) -> Option<u64> {
    number.as_u64().filter(|n| *n < (1 << 53))
}

impl EventProjection {
    pub(super) fn project(
        &self,
        session: &str,
        latest: Option<&str>,
        row: &Value,
        public_text: impl FnOnce(&str) -> String,
    ) -> Option<Value> {
        let data = &row["data"];
        if row["session_id"] != session || data.get("session_id").is_some_and(|id| id != session) {
            return None;
        }
        let seq = row["seq"].as_u64().filter(|n| *n < (1 << 53))?;
        let event = row["event_type"].as_str()?;
        let mut projected = match event {
            "message.created" => json!({
                "messageId": data["message_id"], "role": data["role"], "runKey": data["run_id"]
            }),
            "prompt.delta" => json!({
                "runKey": data["run_id"], "delta": public_text(data["delta"].as_str()?)
            }),
            "session.created"
            | "prompt.queued"
            | "prompt.started"
            | "prompt.completed"
            | "prompt.failed"
            | "prompt.cancelled"
            | "prompt.cancel_requested"
            | "prompt.retry_wait" => json!({
                "runKey": data["run_id"], "status": data["status"],
            }),
            "dcc.mcp.tool" => json!({
                "runKey": data["run_id"], "tool": data["tool"], "success": data["success"],
            }),
            "prompt.tool.started"
            | "prompt.tool.updated"
            | "prompt.tool.completed"
            | "prompt.tool.failed"
            | "prompt.tool.cancelled"
            | "prompt.approval.requested"
            | "prompt.approval.resolved" => self.activity(latest?, event, data)?,
            _ => return None,
        };
        if let Some(number) = attempt(&data["attempt"]) {
            projected["attempt"] = json!(number);
        }
        Some(json!({"seq": seq, "type": event, "data": projected}))
    }

    fn activity(&self, run: &str, event: &str, data: &Value) -> Option<Value> {
        if run.is_empty() || data["run_id"] != run {
            return None;
        }
        let number = attempt(&data["attempt"])?;
        let approval = event.starts_with("prompt.approval.");
        let field = if approval { "approval_id" } else { "tool_id" };
        let key = data[field]
            .as_str()
            .filter(|id| !id.trim().is_empty() && id.len() <= 1024)?;
        let digest = Sha256::new()
            .chain_update(self.namespace.as_bytes())
            .chain_update(run.as_bytes())
            .chain_update([0])
            .chain_update(number.to_le_bytes())
            .chain_update(field.as_bytes())
            .chain_update(key.as_bytes())
            .finalize();
        let opaque = format!("{digest:x}");
        if approval {
            return Some(json!({"runKey": run, "approvalId": opaque}));
        }

        let status = match (event, data["status"].as_str()) {
            ("prompt.tool.failed", _) | (_, Some("failed")) => "failed",
            ("prompt.tool.cancelled", _) | (_, Some("cancelled")) => "cancelled",
            ("prompt.tool.started" | "prompt.tool.updated", Some("running"))
                if data["ended_at"].is_null() && data["endedAt"].is_null() =>
            {
                "running"
            }
            _ => "done",
        };
        let mut view = json!({"runKey": run, "toolId": opaque, "status": status});
        // Only the typed CueMesh envelope carries transport. Never infer it from
        // names, labels, tool arguments, stdout or an arbitrary provider string.
        match (data["tool_transport"].as_str(), data["kind"].as_str()) {
            (Some("mcp"), Some("mcp" | "cua"))
            | (Some("native"), Some("webSearch" | "commandExecution" | "fileChange")) => {
                view["toolTransport"] = data["tool_transport"].clone();
                view["kind"] = data["kind"].clone();
            }
            // Sparse progress events keep the known type. A contradiction demotes
            // a running call to ordinary execution instead of reviving its pet.
            _ if data.get("tool_transport").is_some() || data.get("kind").is_some() => {
                view["kind"] = json!("unknown");
            }
            _ => {}
        }
        Some(view)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(event: &str, id: &str) -> Value {
        json!({"seq": 34, "session_id": "s", "event_type": event,
            "data": {"run_id": "r", "attempt": 2, "tool_id": id, "status": "running",
                "tool_transport": "mcp", "kind": "cua", "tool_name": "private-name",
                "title": "private-title", "arguments": {"grant": "private-argument"},
                "context": "private-context", "result": "private-result"}})
    }

    fn get(projection: &EventProjection, event: &Value) -> Value {
        projection
            .project("s", Some("r"), event, |_| panic!("not public text"))
            .unwrap()
    }

    #[test]
    fn identifiers_are_scoped_and_never_reveal_tool_content() {
        let view = EventProjection::default();
        let mut a = row("prompt.tool.started", "private-id");
        let frame = get(&view, &a);
        let key = frame["data"]["toolId"].as_str().unwrap();
        assert_eq!(key.len(), 64);
        assert_eq!(
            frame,
            json!({"seq":34,"type":"prompt.tool.started","data":{
            "runKey":"r","toolId":key,"toolTransport":"mcp","kind":"cua","attempt":2,"status":"running"}})
        );
        assert_ne!(get(&EventProjection::default(), &a)["data"]["toolId"], key);
        assert_ne!(
            get(&view, &row("prompt.tool.started", "another"))["data"]["toolId"],
            key
        );
        a["event_type"] = json!("prompt.tool.completed");
        assert_eq!(get(&view, &a)["data"]["toolId"], key);
        assert_eq!(get(&view, &a)["data"]["status"], "done");
        a["data"]["status"] = json!("failed");
        assert_eq!(get(&view, &a)["data"]["status"], "failed");
        a["data"]["attempt"] = json!(3);
        assert_ne!(get(&view, &a)["data"]["toolId"], key);
    }

    #[test]
    fn invalid_or_unrelated_tool_events_cannot_start_an_animation() {
        let view = EventProjection::default();
        let event = row("prompt.tool.started", "internal");
        for (session, current) in [("other", Some("r")), ("s", None), ("s", Some("other"))] {
            assert!(view
                .project(session, current, &event, |s| s.to_owned())
                .is_none());
        }
        for (field, value) in [
            ("session_id", json!("foreign")),
            ("attempt", json!(false)),
            ("attempt", json!(1_u64 << 53)),
            ("attempt", json!(-1)),
            ("tool_id", json!(" ")),
            ("tool_id", json!("x".repeat(1025))),
        ] {
            let mut broken = event.clone();
            broken["data"][field] = value;
            assert!(view
                .project("s", Some("r"), &broken, |s| s.to_owned())
                .is_none());
        }
        for hidden in ["prompt.thought.delta", "prompt.tool.arguments", "unrelated"] {
            assert!(view
                .project("s", Some("r"), &row(hidden, "x"), |s| s.to_owned())
                .is_none());
        }
    }

    #[test]
    fn only_consistent_typed_metadata_can_classify_a_tool() {
        let view = EventProjection::default();
        let mut event = row("prompt.tool.updated", "x");
        for (transport, kind) in [
            ("mcp", "mcp"),
            ("mcp", "cua"),
            ("native", "webSearch"),
            ("native", "fileChange"),
            ("native", "commandExecution"),
        ] {
            event["data"]["tool_transport"] = json!(transport);
            event["data"]["kind"] = json!(kind);
            let public = get(&view, &event);
            assert_eq!(public["data"]["kind"], kind);
            assert_eq!(public["data"]["toolTransport"], transport);
        }
        event["data"]["kind"] = json!("mcp");
        let invalid = get(&view, &event);
        assert_eq!(invalid["data"]["kind"], "unknown");
        assert!(invalid["data"].get("toolTransport").is_none());
        let data = event["data"].as_object_mut().unwrap();
        data.remove("tool_transport");
        data.remove("kind");
        data.insert("tool_name".into(), json!("mcp__dcc_cua__task_call"));
        assert!(get(&view, &event)["data"].get("kind").is_none());
        event["data"]["ended_at"] = json!("end");
        assert_ne!(get(&view, &event)["data"]["status"], "running");
    }

    #[test]
    fn approvals_and_text_only_expose_their_public_payload() {
        let view = EventProjection::default();
        let mut request = row("prompt.approval.requested", "private-id");
        request["data"]["approval_id"] = json!("private-id");
        request["data"]["options"] = json!(["private"]);
        let first = get(&view, &request);
        assert!(!first.to_string().contains("private"));
        assert_eq!(first["data"].as_object().unwrap().len(), 3);
        request["event_type"] = json!("prompt.approval.resolved");
        assert_eq!(first["data"], get(&view, &request)["data"]);
        assert_ne!(
            first["data"]["approvalId"],
            get(&view, &row("prompt.tool.started", "private-id"))["data"]["toolId"]
        );
        let mut words = row("prompt.delta", "private-id");
        words["data"]["delta"] = json!("private");
        let text = view
            .project("s", Some("r"), &words, |_| "[redacted]".into())
            .unwrap();
        assert_eq!(
            text["data"],
            json!({"runKey":"r","delta":"[redacted]","attempt":2})
        );
    }
}
