//! Read-only state for one pending turn in the opt-in Desktop preview.

use super::{presentation::attempt, Failure};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

const LIMIT: usize = 32;

pub(super) struct PendingTurn {
    pub(super) key: String,
    pub(super) after: i64,
    pub(super) input_ready: bool,
    input: String,
    text: String,
    attempt: Option<u64>,
    stopped: bool,
    cancelled: bool,
    approvals: BTreeSet<String>,
    calls: BTreeMap<String, &'static str>,
}

impl PendingTurn {
    pub(super) fn new(key: &str, input: String) -> Self {
        Self {
            key: key.into(),
            input,
            after: -1,
            input_ready: false,
            text: String::new(),
            attempt: None,
            cancelled: false,
            stopped: false,
            approvals: BTreeSet::new(),
            calls: BTreeMap::new(),
        }
    }

    pub(super) fn cancel(&mut self) {
        self.cancelled = true;
        self.stop();
    }

    fn stop(&mut self) {
        self.input_ready = false;
        self.stopped = true;
        self.calls.clear();
        self.approvals.clear();
    }

    pub(super) fn just_finished(&self, run: &Value) -> bool {
        !self.cancelled && run["runKey"] == self.key && run["status"] == "completed"
    }

    fn advance(&mut self, number: u64) -> bool {
        if self.attempt.is_some_and(|current| number < current) {
            return false;
        }
        if self.attempt != Some(number) {
            self.attempt = Some(number);
            self.text.clear();
            self.calls.clear();
            self.approvals.clear();
            self.stopped = false;
        }
        true
    }

    fn tool(&mut self, event: &str, data: &Value) {
        let Some(id) = data["toolId"].as_str().filter(|id| !id.is_empty()) else {
            self.stop();
            return;
        };
        if !matches!(event, "prompt.tool.started" | "prompt.tool.updated")
            || data["status"] != "running"
        {
            self.calls.remove(id);
            return;
        }
        if !self.approvals.is_empty() {
            return;
        }
        if event == "prompt.tool.updated"
            && (!self.calls.contains_key(id)
                || (data.get("toolTransport").is_none() && data.get("kind").is_none()))
        {
            return;
        }
        if !self.calls.contains_key(id) && self.calls.len() >= LIMIT {
            self.stop();
            return;
        }
        let activity = match (data["toolTransport"].as_str(), data["kind"].as_str()) {
            (Some("mcp"), Some("cua")) => "cua",
            (Some("mcp"), Some("mcp")) => "mcp",
            (Some("native"), Some("webSearch")) => "searching",
            _ => "executing",
        };
        self.calls.insert(id.to_owned(), activity);
    }

    fn consume(&mut self, event: &str, data: &Value) {
        match event {
            "prompt.cancel_requested" | "prompt.cancelled" => self.cancel(),
            "prompt.completed" | "prompt.failed" | "prompt.retry_wait" => self.stop(),
            _ if self.stopped || self.cancelled => {}
            "prompt.approval.requested" => {
                self.calls.clear();
                if let Some(id) = data["approvalId"].as_str().filter(|id| !id.is_empty()) {
                    if self.approvals.len() < LIMIT {
                        self.approvals.insert(id.into());
                        return;
                    }
                }
                self.stop();
            }
            "prompt.approval.resolved" => {
                if let Some(id) = data["approvalId"].as_str() {
                    self.approvals.remove(id);
                }
            }
            "prompt.delta" => {
                if let Some(delta) = data["delta"].as_str() {
                    self.text.push_str(delta);
                }
            }
            e if e.starts_with("prompt.tool.") => self.tool(e, data),
            _ => {}
        }
    }

    /// Incremental frames can only advance the selected turn. A transition or
    /// an unverified attempt leaves the cursor with the full snapshot reader.
    pub(super) fn progress(
        &mut self,
        instance: uuid::Uuid,
        session: &str,
        generation: Option<u64>,
        page: &Value,
    ) -> Result<Value, Failure> {
        let next = page["after"].as_i64().ok_or(Failure::RuntimeIncompatible)?;
        let rows = page["events"]
            .as_array()
            .ok_or(Failure::RuntimeIncompatible)?;
        if page["sessionId"] != session || next < self.after {
            return Err(Failure::RuntimeIncompatible);
        }
        if self.attempt != generation || self.stopped || self.cancelled {
            return Ok(Value::Null);
        }
        let mut previous = self.after;
        let mut text = String::new();
        let mut refresh = false;
        for row in rows {
            let seq = row["seq"].as_i64().ok_or(Failure::RuntimeIncompatible)?;
            if seq <= previous || seq > next {
                return Err(Failure::RuntimeIncompatible);
            }
            previous = seq;
            let data = &row["data"];
            if data["runKey"] != self.key {
                continue;
            }
            if data.get("attempt").is_some_and(|n| attempt(n).is_none())
                || attempt(&data["attempt"]) != generation
            {
                return Ok(Value::Null);
            }
            match row["type"].as_str() {
                Some("prompt.delta") => {
                    text.push_str(data["delta"].as_str().ok_or(Failure::RuntimeIncompatible)?)
                }
                Some("prompt.completed" | "prompt.cancelled" | "prompt.failed") => refresh = true,
                // Wait for an authoritative snapshot to handle tool and approval changes.
                Some(kind) if kind.starts_with("prompt.") => {
                    return Ok(json!({
                        "instanceId":instance,"sessionId":session,"runKey":self.key,"refresh":true
                    }))
                }
                _ => {}
            }
        }
        self.after = next;
        let mut view =
            json!({"instanceId":instance,"sessionId":session,"runKey":self.key,"refresh":refresh});
        if let Some(attempt) = generation {
            view["attempt"] = json!(attempt);
        }
        if !text.is_empty() {
            self.text.push_str(&text);
            self.trim_text();
            view["text"] = json!(self.text);
        }
        Ok(view)
    }

    fn trim_text(&mut self) {
        let overflow = self.text.len().saturating_sub(32 * 1024);
        self.text.drain(..self.text.ceil_char_boundary(overflow));
    }

    pub(super) fn read(
        &mut self,
        run: &Value,
        page: &Value,
        watermark: i64,
        user: Option<&Value>,
    ) -> Result<Value, Failure> {
        let next = page["after"]
            .as_i64()
            .filter(|v| *v >= self.after)
            .ok_or(Failure::RuntimeIncompatible)?;
        let session = run["sessionId"]
            .as_str()
            .ok_or(Failure::RuntimeIncompatible)?;
        if page["sessionId"] != session || run["runKey"] != self.key {
            return Err(Failure::ConversationUnavailable);
        }
        let current = attempt(&run["attempt"]);
        if current.is_some_and(|n| !self.advance(n)) {
            return Err(Failure::RuntimeIncompatible);
        }
        let mut stable = true;
        for event in page["events"]
            .as_array()
            .ok_or(Failure::RuntimeIncompatible)?
        {
            let data = &event["data"];
            if data["runKey"] != self.key {
                continue;
            }
            let seq = event["seq"]
                .as_i64()
                .filter(|v| *v >= 0 && *v <= next)
                .ok_or(Failure::RuntimeIncompatible)?;
            if seq <= self.after {
                continue;
            }
            if let Some(n) = attempt(&data["attempt"]) {
                // A retry may start during the snapshot-to-page round trip. Wait for
                // its own receipt and replay from the last observed event next time.
                if current.is_some_and(|value| n > value) {
                    stable = false;
                    break;
                }
                if !self.advance(n) {
                    continue;
                }
            } else if event["type"] != "prompt.delta" || current.is_some() {
                continue;
            }
            self.after = seq;
            self.consume(event["type"].as_str().unwrap_or(""), data);
        }
        if stable {
            self.after = next;
        }
        self.trim_text();
        let user = user.filter(|message| message["content"].as_str() == Some(self.input.as_str()));
        let mut view = json!({"key":self.key,"input":self.input,"text":self.text,
            "userMessageId":user.map(|message| &message["id"])});
        if let Some(n) = self.attempt {
            view["attempt"] = json!(n);
        }
        if run["status"] == "cancel_requested" {
            self.cancel();
        }
        let caught_up = stable && self.after >= watermark;
        self.input_ready = caught_up
            && !self.stopped
            && !self.cancelled
            && self.approvals.is_empty()
            && current.is_some()
            && self.attempt == current;
        if !caught_up || run["status"] != "running" || self.stopped || self.cancelled {
            return Ok(view);
        }
        if !self.approvals.is_empty() {
            view["phase"] = json!("waiting");
        } else if !self.calls.is_empty() {
            view["phase"] = if self.calls.values().any(|v| *v == "searching") {
                json!("searching")
            } else {
                json!("executing")
            };
            view["publicDetails"]=Value::Array(self.calls.iter().filter(|(_,kind)| matches!(**kind,"mcp"|"cua"))
                .map(|(id,kind)| json!({"kind":"tool","status":"running",
                    "name":kind.to_ascii_uppercase(),"protocol":kind,"callId":id,"attempt":self.attempt})).collect());
        }
        Ok(view)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::embedded_assistant::presentation::EventProjection;

    fn run() -> Value {
        json!({"runKey":"r","sessionId":"s","status":"running","attempt":1})
    }

    fn event(seq: i64, name: &str, id: &str, kind: &str) -> Value {
        json!({"seq":seq,"type":name,"data":{"runKey":"r","attempt":1,"toolId":id,
            "toolTransport":"mcp","kind":kind,"status":"running","approvalId":id}})
    }

    fn page(after: i64, events: Value) -> Value {
        json!({"sessionId":"s","after":after,"events":events})
    }

    #[test]
    fn actual_projection_keeps_two_calls_distinct_and_hides_catch_up() {
        let mut pending = PendingTurn::new("r", "ask".into());
        let source = EventProjection::default();
        let project = |seq: i64, name: &str, id: &str, kind: &str| {
            source
                .project(
                    "s",
                    Some("r"),
                    &json!({"session_id":"s","seq":seq,"event_type":name,
                "data":{"tool_id":id, "tool_name":"private","title":"private","run_id":"r",
                    "attempt":1,"status":"running","tool_transport":"mcp","kind":kind}}),
                    |_| unreachable!(),
                )
                .unwrap()
        };
        let a = project(1, "prompt.tool.started", "private-a", "cua");
        let b = project(2, "prompt.tool.started", "private-b", "mcp");
        let old = pending
            .read(&run(), &page(2, json!([a, b])), 3, None)
            .unwrap();
        assert!(old.get("publicDetails").is_none());
        // Cursor advances even when an entire page consists of filtered events.
        let view = pending.read(&run(), &page(4, json!([])), 4, None).unwrap();
        assert_eq!(view["publicDetails"].as_array().unwrap().len(), 2);
        assert!(!view.to_string().contains("private"));
        let done = project(5, "prompt.tool.completed", "private-a", "cua");
        let view = pending
            .read(&run(), &page(5, json!([done])), 5, None)
            .unwrap();
        assert_eq!(view["publicDetails"][0]["protocol"], "mcp");
        assert_eq!(view["publicDetails"].as_array().unwrap().len(), 1);
        let last = project(6, "prompt.tool.failed", "private-b", "mcp");
        assert!(pending
            .read(&run(), &page(6, json!([last])), 6, None)
            .unwrap()
            .get("publicDetails")
            .is_none());
    }

    #[test]
    fn ignores_stale_retries_and_replays_a_future_attempt_with_its_own_snapshot() {
        let mut pending = PendingTurn::new("r", String::new());
        let mut current = run();
        let mut future = event(3, "prompt.tool.started", "b", "mcp");
        future["data"]["attempt"] = json!(2);
        let input = page(
            3,
            json!([
                {"seq":1,"type":"prompt.delta","data":{"runKey":"r","attempt":1,"delta":"stale"}},
                event(2,"prompt.tool.started","a","cua"),future
            ]),
        );
        assert!(pending
            .read(&current, &input, 3, None)
            .unwrap()
            .get("publicDetails")
            .is_none());
        assert_eq!(pending.after, 2);
        current["attempt"] = json!(2);
        let view = pending.read(&current, &input, 3, None).unwrap();
        assert_eq!(view["text"], "");
        assert_eq!(view["publicDetails"][0]["protocol"], "mcp");
        assert_eq!(view["publicDetails"].as_array().unwrap().len(), 1);
        let mut foreign = page(4, json!([]));
        foreign["sessionId"] = json!("other");
        assert!(pending.read(&current, &foreign, 4, None).is_err());
    }

    #[test]
    fn approval_and_cancellation_do_not_continue_dispatch_or_celebrate() {
        let mut pending = PendingTurn::new("r", String::new());
        let input = page(
            2,
            json!([
                event(1, "prompt.tool.started", "a", "cua"),
                event(2, "prompt.approval.requested", "b", "")
            ]),
        );
        let view = pending.read(&run(), &input, 2, None).unwrap();
        assert_eq!(view["phase"], "waiting");
        assert!(view.get("publicDetails").is_none());
        let resume = page(
            4,
            json!([
                event(3, "prompt.approval.resolved", "b", ""),
                event(4, "prompt.tool.updated", "a", "cua")
            ]),
        );
        assert!(pending
            .read(&run(), &resume, 4, None)
            .unwrap()
            .get("publicDetails")
            .is_none());
        let done = json!({"runKey":"r","status":"completed"});
        assert!(pending.just_finished(&done));
        assert!(!pending.just_finished(&json!({"runKey":"other","status":"completed"})));
        pending.cancel();
        assert!(!pending.just_finished(&done));
        let event = page(5, json!([event(5, "prompt.tool.started", "d", "cua")]));
        assert!(pending
            .read(&run(), &event, 5, None)
            .unwrap()
            .get("publicDetails")
            .is_none());
    }

    #[test]
    fn native_search_no_pet_and_replayed_text_does_not_duplicate() {
        let mut pending = PendingTurn::new("r", "draft".into());
        let mut search = event(1, "prompt.tool.started", "a", "webSearch");
        search["data"]["toolTransport"] = json!("native");
        let input = page(
            2,
            json!([search,{"seq":2,"type":"prompt.delta",
            "data":{"runKey":"r","attempt":1,"delta":"mcp__studio__inspect"}}]),
        );
        for _ in 0..2 {
            let view = pending.read(&run(), &input, 2, None).unwrap();
            assert_eq!(view["text"], "mcp__studio__inspect");
            assert_eq!(view["phase"], "searching");
            assert_eq!(view["publicDetails"], json!([]));
        }
    }
}
