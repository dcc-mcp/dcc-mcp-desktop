//! Explicit cross-editor references. Only the source partition stores the payload.
//! No receiver runtime is entered while a sender's conversation is locked.

use super::{Failure, Grant, Grants, Instance, Runtime, SendMessage};
use crate::handoff_ledger::{CrossHostDeliveryInput, HandoffStatus};
use cuemesh_persist::context_index::ContextRecord;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::VecDeque;
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};
use uuid::Uuid;

const TTL: Duration = Duration::from_secs(600);
const ACTIVE: Duration = Duration::from_secs(30);
const MAX_INBOX: usize = 16;
const MAX_SENT: usize = 128;
const MAX_NOTE: usize = 2048;

#[cfg(test)]
mod tests;

pub(super) struct Peer {
    id: Uuid,
    advertised: Mutex<Option<Instant>>,
    inbox: Mutex<VecDeque<Packet>>,
    sent: Mutex<Vec<Receipt>>,
}

impl Default for Peer {
    fn default() -> Self {
        Self {
            id: Uuid::new_v4(),
            advertised: Mutex::new(None),
            inbox: Mutex::new(VecDeque::new()),
            sent: Mutex::new(Vec::new()),
        }
    }
}

#[derive(Clone)]
struct Packet {
    source: Weak<Grant>,
    recipient: Uuid,
    id: Uuid,
    expires: Instant,
    locator: Value,
    digest: String,
}

struct Receipt {
    request_id: Uuid,
    recipient: Uuid,
    session_id: String,
    note_hash: String,
    summary: Value,
}

fn fingerprint(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}

fn identity(owner: &Instance) -> Value {
    json!({"dccType": owner.dcc_type, "instanceId": owner.instance_id, "pid": owner.pid})
}

impl Peer {
    fn visible(&self) -> bool {
        self.advertised
            .lock()
            .is_ok_and(|stamp| stamp.is_some_and(|when| when.elapsed() < ACTIVE))
    }

    fn references(&self) -> Result<Vec<Packet>, Failure> {
        let mut items = self.inbox.lock().map_err(|_| Failure::Unavailable)?;
        items.retain(|p| p.current_source().is_some());
        Ok(items.iter().rev().cloned().collect())
    }

    fn receipt(&self, session: &str) -> Result<Option<Value>, Failure> {
        let sent = self.sent.lock().map_err(|_| Failure::Unavailable)?;
        Ok(sent
            .iter()
            .rev()
            .find(|r| r.session_id == session)
            .map(|r| r.summary.clone()))
    }

    /// A delivery UUID cannot also admit a local run, even after the inbox expires.
    fn check_request(
        &self,
        request: Uuid,
        recipient: Option<Uuid>,
        session: &str,
        text: &str,
    ) -> Result<Option<Value>, Failure> {
        let sent = self.sent.lock().map_err(|_| Failure::Unavailable)?;
        if let Some(old) = sent.iter().find(|r| r.request_id == request) {
            if Some(old.recipient) != recipient
                || old.session_id != session
                || old.note_hash != fingerprint(text.as_bytes())
            {
                return Err(Failure::Conflict);
            }
            return Ok(Some(delivery_response(&old.summary)));
        }
        if recipient.is_some() && sent.len() >= MAX_SENT {
            return Err(Failure::Capacity);
        }
        Ok(None)
    }
}

fn delivery_response(receipt: &Value) -> Value {
    json!({"status":"delivered", "handoffId":receipt["id"],"sha256":receipt["sha256"]})
}

// Polls expose only the locator and safe display fields. The broker resolves
// the note and snapshot on an explicit read or reference.
impl Packet {
    fn current_source(&self) -> Option<Arc<Grant>> {
        if Instant::now() >= self.expires {
            return None;
        }
        self.source
            .upgrade()
            .filter(|owner| owner.scope.authorize().is_ok())
    }

    fn picker(self) -> Value {
        self.locator
    }
}

impl Grants {
    fn candidates(&self, current: &Grant) -> Result<Vec<Arc<Grant>>, Failure> {
        let all = self.entries.lock().map_err(|_| Failure::Unavailable)?;
        let mut candidates: Vec<_> = all
            .values()
            .filter(|peer| {
                let owner = &peer.scope.instance;
                let here = &current.scope.instance;
                owner.instance_id != here.instance_id
                    && owner.pid != here.pid
                    && peer.peer.visible()
                    && peer.scope.authorize().is_ok()
            })
            .cloned()
            .collect();
        drop(all);
        // Two independent grants for one process must not silently receive
        // one another's mail. Omit ambiguous destinations until disambiguated.
        let mut seen = std::collections::HashSet::new();
        let mut ambiguous = std::collections::HashSet::new();
        for grant in &candidates {
            let identity = grant.scope.instance.instance_id;
            if !seen.insert(identity) {
                ambiguous.insert(identity);
            }
        }
        candidates.retain(|grant| !ambiguous.contains(&grant.scope.instance.instance_id));
        candidates.sort_by_key(|grant| grant.peer.id);
        Ok(candidates)
    }

    pub(super) fn decorate(
        &self,
        grant: &Grant,
        selected: Option<&str>,
        composer: &mut Value,
    ) -> Result<(), Failure> {
        grant.scope.authorize()?;
        *grant
            .peer
            .advertised
            .lock()
            .map_err(|_| Failure::Unavailable)? = Some(Instant::now());
        let targets = self
            .candidates(grant)?
            .iter()
            .map(|recipient| {
                let (label, detail) = recipient.scope.handoff_label();
                let mut data = identity(&recipient.scope.instance);
                data["id"] = json!(recipient.peer.id);
                data["label"] = json!(label);
                data["detail"] = json!(detail);
                data
            })
            .collect::<Vec<_>>();
        composer["targets"] = json!(targets);
        composer["handoffs"] = json!(grant
            .peer
            .references()?
            .into_iter()
            .map(Packet::picker)
            .collect::<Vec<_>>());
        if let Some(session) = selected {
            if let Some(receipt) = grant.peer.receipt(session)? {
                composer["lastHandoff"] = receipt;
            }
        }
        Ok(())
    }

    fn destination(&self, owner: &Grant, id: Uuid) -> Result<Arc<Grant>, Failure> {
        self.candidates(owner)?
            .into_iter()
            .find(|g| g.peer.id == id)
            .ok_or(Failure::InstanceUnavailable)
    }

    async fn deliver(
        &self,
        owner: &Arc<Grant>,
        runtime: &Runtime,
        message: &SendMessage,
        target: Uuid,
        request: Uuid,
    ) -> Result<Value, Failure> {
        let note = message.text.trim();
        if note.is_empty() || note.len() > MAX_NOTE || note.contains('\0') || request.is_nil() {
            return Err(Failure::InvalidRequest);
        }
        let session = message.session_id.as_str();
        let recipient = self.destination(owner, target)?;
        runtime.require_idle_session(session, request).await?;
        recipient.scope.resolve().await?;
        // Snapshot is taken at delivery, not when the picker was populated.
        // The only data source is this sender's already bound read-only route.
        let scene = owner.scope.handoff_snapshot().await?;
        let id = Uuid::new_v4();
        let (source_label, _) = owner.scope.handoff_label();
        let (target_label, _) = recipient.scope.handoff_label();
        let name = scene["name"].as_str().ok_or(Failure::InstanceUnavailable)?;
        let detail = match scene["count"].as_u64() {
            Some(n) => format!(
                "{name} · {n} {}",
                scene["entities"].as_str().unwrap_or_default()
            ),
            None => name.to_owned(),
        };
        let packet = json!({
            "schema":1, "id":id, "kind":"handoff",
            "clientId":owner.scope.instance.instance_id, "contextId":session, "recordId":id,
            "source":identity(&owner.scope.instance), "target":identity(&recipient.scope.instance),
            "sourceLabel":source_label, "targetLabel":target_label, "detail":detail,
            "scene":scene, "note":note, "capturedAt":chrono::Utc::now().to_rfc3339()
        });
        let digest = fingerprint(packet.to_string().as_bytes());
        let summary = json!({
            "id":id, "label":target_label, "detail":detail, "sha256":digest,
            "kind":"handoff","clientId":owner.scope.instance.instance_id, "contextId":session, "recordId":id
        });
        // The recipient mailbox carries a locator only. The full payload is
        // immutable, indexed once, and never sent in a poll or in a target list.
        let mut locator = summary.clone();
        locator["source"] = packet["source"].clone();
        locator["target"] = packet["target"].clone();
        locator["label"] = json!(source_label);
        locator["note"] = json!("");
        let row = ContextRecord {
            client_id: owner.scope.instance.instance_id.to_string(),
            context_id: session.to_owned(),
            record_id: id.to_string(),
            kind: "handoff".to_owned(),
            summary: super::history::clip(
                &format!("{source_label} → {target_label} · {detail} · {note}"),
                4096,
            ),
            created_at: packet["capturedAt"]
                .as_str()
                .ok_or(Failure::Unavailable)?
                .to_owned(),
            payload: packet,
        };
        let partition = owner.scope.owner_partition();
        self.archive
            .put(&partition, &row)
            .await
            .map_err(|_| Failure::Unavailable)?;
        let expires_instant = (Instant::now() + TTL)
            .min(owner.scope.expiry)
            .min(recipient.scope.expiry);
        let remaining_secs = expires_instant
            .saturating_duration_since(Instant::now())
            .as_secs() as i64;
        let expires_at_rfc3339 =
            (chrono::Utc::now() + chrono::Duration::seconds(remaining_secs.max(1))).to_rfc3339();
        let incoming = Packet {
            id,
            source: Arc::downgrade(owner),
            recipient: target,
            expires: expires_instant,
            locator,
            digest: digest.clone(),
        };
        let receipt = Receipt {
            request_id: request,
            recipient: target,
            session_id: session.to_owned(),
            note_hash: fingerprint(note.as_bytes()),
            summary: summary.clone(),
        };
        if let Err(error) = self
            .publish_handoff(owner, &recipient, incoming, receipt)
            .await
        {
            // A rejected delivery has no receipt or inbox entry. Do not
            // leave it searchable as a successful handoff in the source.
            self.archive
                .remove(&partition, &row.client_id, &row.context_id, &row.record_id)
                .await
                .map_err(|_| Failure::Unavailable)?;
            return Err(error);
        }
        // Persist durable cross-host state as `delivered_to_inbox` (strictly read-only,
        // never shown as executed by the target).
        let _ = self
            .ledger
            .record_cross_host_delivery(CrossHostDeliveryInput {
                handoff_id: id.to_string(),
                source_session_id: session.to_owned(),
                source_instance_id: owner.scope.instance.instance_id.to_string(),
                source_label: source_label.clone(),
                target_instance_id: recipient.scope.instance.instance_id.to_string(),
                target_label: target_label.clone(),
                target_instance: identity(&recipient.scope.instance),
                summary: row.summary.clone(),
                detail: detail.clone(),
                sha256: digest.clone(),
                result_ref: json!({
                    "kind": "handoff_snapshot",
                    "handoffId": id,
                    "contextId": session,
                    "sha256": digest,
                    "readOnly": true,
                }),
                expires_at: expires_at_rfc3339,
                idempotency_key: request.to_string(),
            });
        crate::startup_diagnostic(&format!(
            "assistant handoff delivered: id={id} source={} instance={} target={} instance={} sha256={digest}",
            owner.scope.instance.pid,owner.scope.instance.instance_id,
            recipient.scope.instance.pid,recipient.scope.instance.instance_id,
        ));
        Ok(delivery_response(&summary))
    }

    async fn publish_handoff(
        &self,
        owner: &Grant,
        recipient: &Arc<Grant>,
        incoming: Packet,
        receipt: Receipt,
    ) -> Result<(), Failure> {
        // Revalidate both launch generations after the read. A disappeared
        // destination cannot be replaced by a new grant, even with the same PID.
        let (a, b) = tokio::join!(owner.scope.resolve(), recipient.scope.resolve());
        a?;
        b?;
        if !owner.peer.visible()
            || !Arc::ptr_eq(recipient, &self.destination(owner, incoming.recipient)?)
        {
            return Err(Failure::InstanceUnavailable);
        }
        let mut received = recipient
            .peer
            .inbox
            .lock()
            .map_err(|_| Failure::Unavailable)?;
        let mut sent = owner.peer.sent.lock().map_err(|_| Failure::Unavailable)?;
        received.retain(|p| p.current_source().is_some());
        if received.len() >= MAX_INBOX || sent.len() >= MAX_SENT {
            return Err(Failure::Capacity);
        }
        owner.scope.authorize()?;
        recipient.scope.authorize()?;
        received.push_back(incoming);
        sent.push(receipt);
        Ok(())
    }

    pub(super) async fn resolve_reference(
        &self,
        recipient: &Grant,
        id: Uuid,
    ) -> Result<Value, Failure> {
        let reference = {
            let inbox = recipient
                .peer
                .inbox
                .lock()
                .map_err(|_| Failure::Unavailable)?;
            let entry = inbox
                .iter()
                .find(|p| p.id == id && p.recipient == recipient.peer.id)
                .ok_or(Failure::ConversationUnavailable)?;
            entry.clone()
        };
        let sender = reference
            .source
            .upgrade()
            .ok_or(Failure::InstanceUnavailable)?;
        sender.scope.authorize()?;
        recipient.scope.authorize()?;
        if reference.expires <= Instant::now() {
            return Err(Failure::ConversationUnavailable);
        }
        let source_id = sender.scope.instance.instance_id.to_string();
        let context = reference.locator["contextId"]
            .as_str()
            .ok_or(Failure::Conflict)?;
        let stored = self
            .archive
            .get(
                &sender.scope.owner_partition(),
                &source_id,
                context,
                &id.to_string(),
            )
            .await
            .map_err(|_| Failure::Unavailable)?
            .ok_or(Failure::ConversationUnavailable)?;
        let data = stored.payload;
        if stored.kind != "handoff"
            || data["kind"] != "handoff"
            || data["id"] != json!(id)
            || data["clientId"] != source_id
            || data["contextId"] != context
            || data["recordId"] != json!(id)
            || data["source"] != identity(&sender.scope.instance)
            || data["target"] != identity(&recipient.scope.instance)
            || fingerprint(data.to_string().as_bytes()) != reference.digest
        {
            return Err(Failure::Conflict);
        }
        // Recheck both registrations after the index read, not just before
        // awaiting SQLite. Neither a restarted host nor an expired packet
        // can supply a reference for a different grant.
        let (a, b) = tokio::join!(sender.scope.resolve(), recipient.scope.resolve());
        a?;
        b?;
        if reference.expires <= Instant::now() {
            return Err(Failure::ConversationUnavailable);
        }
        sender.scope.authorize()?;
        recipient.scope.authorize()?;
        Ok(json!({"snapshot":data,"sha256":reference.digest}))
    }

    pub(super) async fn send(
        &self,
        current: &Arc<Grant>,
        runtime: &mut Runtime,
        mut message: SendMessage,
    ) -> Result<Value, Failure> {
        let request = message
            .request_id
            .parse()
            .map_err(|_| Failure::InvalidRequest)?;
        let selection = message
            .context
            .as_ref()
            .filter(|turn| turn.handoff_target_id.is_some() || turn.handoff_id.is_some());
        if let Some(turn) = selection {
            turn.validate(&current.scope.instance)?;
            if !current.peer.visible() {
                return Err(Failure::Unauthorized);
            }
        }
        let target = selection.and_then(|turn| turn.handoff_target_id);
        if let Some(receipt) =
            current
                .peer
                .check_request(request, target, &message.session_id, message.text.trim())?
        {
            return Ok(receipt);
        }
        if let Some(target) = target {
            return self
                .deliver(current, runtime, &message, target, request)
                .await;
        }
        let mut referenced_handoff = None;
        if let Some(turn) = &mut message.context {
            if let Some(id) = turn.handoff_id {
                turn.reference = Some(self.resolve_reference(current, id).await?);
                referenced_handoff = Some(id);
            }
        }
        let outcome = runtime
            .send_with_context(
                &current.scope,
                &message.session_id,
                &message.text,
                &message.request_id,
                message.context.as_ref(),
            )
            .await;
        if let Some(id) = referenced_handoff {
            let should_mark_running = match &outcome {
                Ok(_) => true,
                Err(failure) => {
                    Runtime::ambiguous_post_failure(*failure)
                        && runtime.has_pending_request(&message.session_id, &message.request_id)
                }
            };
            if should_mark_running {
                // Transition the durable ledger from `delivered_to_inbox` to `running`
                // after the turn is accepted, or when admission is ambiguous
                // (`Unavailable` / `RuntimeIncompatible`). Deterministic rejections
                // stay in `delivered_to_inbox`. Never mark it completed here.
                let reason = if outcome.is_ok() {
                    "recipient_referenced_snapshot"
                } else {
                    "recipient_referenced_snapshot_ambiguous"
                };
                let _ =
                    self.ledger
                        .transition(&id.to_string(), HandoffStatus::Running, reason, None);
            }
        }
        outcome
    }
}
