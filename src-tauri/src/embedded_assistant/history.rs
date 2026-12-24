//! Typed query boundary over the shared CueMesh context index.
//! The server selects the private owner partition from the registered process.

use super::{gateway::Scope, Failure, Grant, Grants};
use cuemesh_persist::context_index::{ContextQuery, ContextRecord};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Reference {
    pub client_id: String,
    pub context_id: String,
    pub record_id: String,
    pub kind: String,
}

impl Scope {
    pub(super) fn owner_partition(&self) -> String {
        let mut digest = Sha256::new();
        for item in [
            json!(self.instance.dcc_type),
            json!(self.instance.instance_id),
            json!(self.instance.pid),
            self.registration["launch_id"].clone(),
            self.registration["started_at"].clone(),
            self.registration["pid"].clone(),
            self.registration["mcp_url"].clone(),
        ] {
            digest.update(item.to_string().as_bytes());
            digest.update([0]);
        }
        format!("dcc-{:x}", digest.finalize())
    }

    pub(super) async fn read_local(&self, key: &Reference) -> Result<Value, Failure> {
        self.authorize()?;
        if key.client_id != self.instance.instance_id.to_string() {
            return Err(Failure::Unauthorized);
        }
        let record = self
            .archive
            .get(
                &self.owner_partition(),
                &key.client_id,
                &key.context_id,
                &key.record_id,
            )
            .await
            .map_err(|_| Failure::InvalidRequest)?
            .filter(|record| record.kind == key.kind)
            .ok_or(Failure::ConversationUnavailable)?;
        self.authorize()?;
        serde_json::to_value(record).map_err(|_| Failure::Unavailable)
    }
}

fn timestamp() -> String {
    chrono::Utc::now().to_rfc3339()
}

fn receipt_identifier(value: &Value) -> Option<&str> {
    value.as_str().filter(|id| {
        (1..=128).contains(&id.len())
            && id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
    })
}

// Some adapters return the backend request ID in a logical tool event. Only
// matching digests provide a correlation hint. Never infer a session from it.
pub(super) fn add_response_correlation(data: &mut Value, request: &Value) {
    if let Some(id) = receipt_identifier(request) {
        data["responseRequestIdSha256"] = json!(format!("{:x}", Sha256::digest(id.as_bytes())));
    }
}

pub(super) fn logical_tool(data: &Value) -> Value {
    let mut projected = json!({
        "runKey": data["run_id"], "tool": data["tool"], "success": data["success"],
    });
    add_response_correlation(&mut projected, &data["request_id"]);
    projected
}

pub(super) fn clip(text: &str, max: usize) -> String {
    let mut end = text.len().min(max);
    while !text.is_char_boundary(end) {
        end -= 1
    }
    text[..end].replace('\0', " ")
}

#[derive(Default)]
pub(super) struct Progress {
    // Only re-index a changed suffix. Polling an unchanged conversation performs
    // no SQLite operations. Each grant has a bounded number of sessions.
    messages: Mutex<HashMap<String, (usize, String)>>,
    terminal: Mutex<HashMap<String, String>>,
    // Only cache the last page. An earlier page may still arrive after a later one.
    events: Mutex<HashMap<String, HashSet<i64>>>,
}

fn safe_label(value: &Value) -> Result<&str, Failure> {
    value
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 220 && !s.chars().any(char::is_control))
        .ok_or(Failure::RuntimeIncompatible)
}

impl Progress {
    pub(super) async fn archive_messages(
        &self,
        scope: &Scope,
        session: &str,
        view: &Value,
    ) -> Result<(), Failure> {
        scope.authorize()?;
        let index = &scope.archive;
        let messages = view["messages"]
            .as_array()
            .ok_or(Failure::RuntimeIncompatible)?;
        let prior = self
            .messages
            .lock()
            .map_err(|_| Failure::Unavailable)?
            .get(session)
            .cloned();
        let start = prior
            .filter(|(len, id)| {
                *len > 0 && messages.get(len - 1).is_some_and(|row| row["id"] == *id)
            })
            .map_or(0, |(len, _)| len);
        if start < messages.len() {
            let owner = scope.owner_partition();
            for row in &messages[start..] {
                let message_id = safe_label(&row["id"])?;
                let text = row["content"].as_str().unwrap_or_default();
                if text.trim().is_empty() {
                    continue;
                }
                let created = row["created_at"]
                    .as_str()
                    .filter(|time| chrono::DateTime::parse_from_rfc3339(time).is_ok())
                    .unwrap_or("1970-01-01T00:00:00Z");
                let parts = split_utf8(text, 4000);
                for (part, content) in parts.iter().enumerate() {
                    let id = if part == 0 {
                        message_id.to_owned()
                    } else {
                        format!("{message_id}--part-{part}")
                    };
                    // The index rejects NUL in textual fields. Sanitize the
                    // searchable summary while keeping the payload byte-for-byte
                    // so a single embedded NUL cannot block indexing of this
                    // message, the ones after it, or the terminal run.
                    let summary = content.trim().replace('\0', " ");
                    if summary.is_empty() {
                        continue;
                    }
                    let record = ContextRecord {
                        client_id: scope.instance.instance_id.to_string(),
                        context_id: session.to_owned(),
                        record_id: id,
                        kind: "message".into(),
                        summary,
                        created_at: created.to_owned(),
                        payload: json!({"messageId":message_id,"role":row["role"],"content":content,
                            "part":part,"parts":parts.len(),"app":scope.instance.dcc_type}),
                    };
                    scope.authorize()?;
                    index
                        .put(&owner, &record)
                        .await
                        .map_err(|_| Failure::Unavailable)?;
                }
            }
            if let Some(last) = messages.last() {
                self.messages
                    .lock()
                    .map_err(|_| Failure::Unavailable)?
                    .insert(
                        session.to_owned(),
                        (messages.len(), safe_label(&last["id"])?.to_owned()),
                    );
            }
        }
        if let Some(run) = view["runs"].as_array().and_then(|rows| rows.last()) {
            let key = safe_label(&run["runKey"])?;
            let status = safe_label(&run["status"])?;
            if matches!(
                status,
                "completed" | "failed" | "cancelled" | "canceled" | "succeeded"
            ) && !self
                .terminal
                .lock()
                .map_err(|_| Failure::Unavailable)?
                .get(session)
                .is_some_and(|k| k == key)
            {
                let owner = scope.owner_partition();
                let client = scope.instance.instance_id.to_string();
                let id = format!("run-{key}");
                // Terminal runs are immutable. Reading this id once lets a
                // reconnect reuse the original observation timestamp.
                if index
                    .get(&owner, &client, session, &id)
                    .await
                    .map_err(|_| Failure::Unavailable)?
                    .is_none()
                {
                    let entry = ContextRecord {
                        client_id: client,
                        context_id: session.to_owned(),
                        record_id: id,
                        kind: "run".into(),
                        summary: format!("{} · {status} · {key}", scope.instance.dcc_type),
                        payload: json!({"runKey":key,"status":status}),
                        created_at: timestamp(),
                    };
                    scope.authorize()?;
                    index
                        .put(&owner, &entry)
                        .await
                        .map_err(|_| Failure::Unavailable)?;
                }
                self.terminal
                    .lock()
                    .map_err(|_| Failure::Unavailable)?
                    .insert(session.to_owned(), key.to_owned());
            }
        }
        Ok(())
    }

    pub(super) async fn archive_events(
        &self,
        scope: &Scope,
        session: &str,
        page: &Value,
    ) -> Result<(), Failure> {
        scope.authorize()?;
        let index = &scope.archive;
        let Some(events) = page["events"].as_array() else {
            return Ok(());
        };
        let owner = scope.owner_partition();
        let client = scope.instance.instance_id.to_string();
        let previous = self
            .events
            .lock()
            .map_err(|_| Failure::Unavailable)?
            .get(session)
            .cloned()
            .unwrap_or_default();
        let mut seen = HashSet::new();
        for row in events {
            let Some(seq) = row["seq"].as_i64().filter(|seq| *seq >= 0) else {
                continue;
            };
            if row["type"] != "dcc.mcp.tool" {
                continue;
            }
            let data = &row["data"];
            let (Some(tool), Some(run), Some(success)) = (
                receipt_identifier(&data["tool"]),
                receipt_identifier(&data["runKey"]),
                data["success"].as_bool(),
            ) else {
                // Never archive arbitrary strings, paths or structured results
                // supplied in place of the logical tool and run identifiers.
                continue;
            };
            if !seen.insert(seq) || previous.contains(&seq) {
                continue;
            }
            let id = format!("tool-{seq}");
            if index
                .get(&owner, &client, session, &id)
                .await
                .map_err(|_| Failure::Unavailable)?
                .is_some()
            {
                continue;
            }
            let mut payload = json!({
                "tool": tool, "success": success, "runKey": run,
                "seq": seq, "pid": scope.instance.pid
            });
            if let Some(digest) = data["responseRequestIdSha256"]
                .as_str()
                .filter(|s| s.len() == 64 && s.bytes().all(|c| c.is_ascii_hexdigit()))
            {
                payload["responseRequestIdSha256"] = json!(digest);
            }
            let receipt = ContextRecord {
                client_id: client.clone(),
                context_id: session.to_owned(),
                record_id: id,
                kind: "receipt".into(),
                summary: format!("{} · {tool}", scope.instance.dcc_type),
                payload,
                created_at: timestamp(),
            };
            scope.authorize()?;
            index
                .put(&owner, &receipt)
                .await
                .map_err(|_| Failure::Unavailable)?;
        }
        if !seen.is_empty() && seen != previous {
            self.events
                .lock()
                .map_err(|_| Failure::Unavailable)?
                .insert(session.to_owned(), seen);
        }
        Ok(())
    }
}

fn split_utf8(mut text: &str, max: usize) -> Vec<&str> {
    let mut parts = Vec::new();
    while !text.is_empty() {
        let mut length = text.len().min(max);
        while !text.is_char_boundary(length) {
            length -= 1;
        }
        let (start, end) = text.split_at(length);
        parts.push(start);
        text = end;
    }
    parts
}

impl Grants {
    pub(super) async fn search_history(
        &self,
        scope: &Scope,
        mut query: ContextQuery,
    ) -> Result<Value, Failure> {
        let client = scope.instance.instance_id.to_string();
        if query
            .client_id
            .as_ref()
            .is_some_and(|requested| requested != &client)
        {
            return Err(Failure::Unauthorized);
        }
        query.client_id = Some(client);
        query.limit = Some(query.limit.unwrap_or(10).clamp(1, 30));
        scope.authorize()?;
        let mut result = self
            .archive
            .search(&scope.owner_partition(), &query)
            .await
            .map_err(|_| Failure::InvalidRequest)?;
        for item in result["items"].as_array_mut().into_iter().flatten() {
            if let Some(summary) = item["summary"].as_str() {
                item["summary"] = json!(clip(summary, 320));
            }
        }
        scope.authorize()?;
        Ok(result)
    }

    pub(super) async fn read_history(
        &self,
        grant: &Grant,
        key: Reference,
    ) -> Result<Value, Failure> {
        if key.kind != "handoff" || key.client_id == grant.scope.instance.instance_id.to_string() {
            return grant.scope.read_local(&key).await;
        }
        grant.scope.authorize()?;
        let id = key
            .record_id
            .parse::<Uuid>()
            .map_err(|_| Failure::InvalidRequest)?;
        if id.is_nil() || id.to_string() != key.record_id {
            return Err(Failure::InvalidRequest);
        }
        let value = self.resolve_reference(grant, id).await?;
        let snapshot = &value["snapshot"];
        if snapshot["clientId"] != key.client_id || snapshot["contextId"] != key.context_id {
            return Err(Failure::ConversationUnavailable);
        }
        Ok(value)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::embedded_assistant::{gateway::Gateway, Instance};
    use cuemesh_persist::context_index::ContextIndex;
    use reqwest::Client;
    use std::sync::atomic::AtomicBool;
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    const INSTANCE: &str = "142aeb98-1111-4111-8111-111111111111";
    const SESSION: &str = "session-1";

    fn test_scope() -> Scope {
        Scope {
            archive: ContextIndex::open_memory().unwrap(),
            gateway: Gateway {
                client: Client::new(),
                base: String::new(),
            },
            instance: Instance {
                dcc_type: "maya".into(),
                instance_id: INSTANCE.parse().unwrap(),
                pid: 123,
            },
            registration: json!({
                "launch_id": "launch",
                "started_at": "2026-01-01T00:00:00Z",
                "pid": 123,
                "mcp_url": "http://127.0.0.1:1"
            }),
            expiry: Instant::now() + Duration::from_secs(60),
            revoked: Arc::new(AtomicBool::new(false)),
        }
    }

    #[test]
    fn nul_in_message_summary_does_not_block_later_messages_or_terminal_run() {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let scope = test_scope();
                let progress = Progress::default();
                let view = json!({
                    "messages": [
                        {"id":"m1","role":"user","content":"hello\0world",
                         "created_at":"2026-01-01T00:00:00Z"},
                        {"id":"m2","role":"assistant","content":"second reply",
                         "created_at":"2026-01-01T00:00:01Z"}
                    ],
                    "runs": [{"runKey":"run-1","status":"completed"}]
                });

                // An embedded NUL must not abort archiving at the first message.
                progress
                    .archive_messages(&scope, SESSION, &view)
                    .await
                    .unwrap();

                let owner = scope.owner_partition();
                let client = scope.instance.instance_id.to_string();

                let first = scope
                    .archive
                    .get(&owner, &client, SESSION, "m1")
                    .await
                    .unwrap()
                    .expect("NUL-bearing message must still be indexed");
                assert!(!first.summary.contains('\0'));
                assert_eq!(first.summary, "hello world");
                // The raw payload is preserved byte-for-byte; only the
                // searchable summary is sanitized.
                assert_eq!(first.payload["content"], json!("hello\0world"));

                assert!(
                    scope
                        .archive
                        .get(&owner, &client, SESSION, "m2")
                        .await
                        .unwrap()
                        .is_some(),
                    "messages after the NUL-bearing one must be indexed"
                );
                assert!(
                    scope
                        .archive
                        .get(&owner, &client, SESSION, "run-run-1")
                        .await
                        .unwrap()
                        .is_some(),
                    "the terminal run must still be archived"
                );

                // The cursor advanced past both messages, so a later poll with
                // an appended message archives only the suffix.
                let mut extended = view.clone();
                extended["messages"].as_array_mut().unwrap().push(json!({
                    "id":"m3","role":"user","content":"third reply",
                    "created_at":"2026-01-01T00:00:02Z"
                }));
                progress
                    .archive_messages(&scope, SESSION, &extended)
                    .await
                    .unwrap();
                assert!(
                    scope
                        .archive
                        .get(&owner, &client, SESSION, "m3")
                        .await
                        .unwrap()
                        .is_some(),
                    "incremental indexing must continue after a NUL-bearing message"
                );

                let found = scope
                    .archive
                    .search(
                        &owner,
                        &ContextQuery {
                            client_id: Some(client),
                            context_id: Some(SESSION.into()),
                            q: Some("hello".into()),
                            limit: Some(10),
                            ..ContextQuery::default()
                        },
                    )
                    .await
                    .unwrap();
                assert!(
                    found["items"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .any(|item| item["recordId"] == "m1"),
                    "the sanitized summary must be searchable"
                );
            });
    }
}
