//! Durable ledger for delegated subagent work and read-only cross-host assistant handoffs.
//!
//! Tracks explicit handoff lifecycle states across Desktop restarts so the UI can always show:
//! - who work was handed to (target agent or DCC instance),
//! - whether an item was only delivered to an inbox (`delivered_to_inbox`) vs actively running,
//!   waiting for input, completed, failed, cancelled, expired, or revoked,
//! - the immutable result reference (subagent session/message ref or read-only snapshot digest),
//! - and an append-only audit trail of status transitions.
//!
//! Cross-host records are strictly read-only (`read_only = true`) and never represent cross-host
//! writes. Expired or revoked grants always transition pending handoffs to `expired` / `revoked`,
//! never `completed`.

use chrono::{DateTime, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use uuid::Uuid;

/// Explicit lifecycle state of a durable handoff record.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum HandoffStatus {
    Queued,
    /// Packet reached the recipient inbox; does NOT mean the target executed the task.
    DeliveredToInbox,
    Running,
    WaitingForInput,
    Completed,
    Failed,
    Expired,
    Revoked,
    Cancelled,
}

impl HandoffStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::DeliveredToInbox => "delivered_to_inbox",
            Self::Running => "running",
            Self::WaitingForInput => "waiting_for_input",
            Self::Completed => "completed",
            Self::Failed => "failed",
            Self::Expired => "expired",
            Self::Revoked => "revoked",
            Self::Cancelled => "cancelled",
        }
    }

    pub fn parse(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "queued" => Self::Queued,
            "delivered_to_inbox" | "delivered" => Self::DeliveredToInbox,
            "running" => Self::Running,
            "waiting_for_input" | "waiting" | "needs_input" => Self::WaitingForInput,
            "completed" => Self::Completed,
            "failed" => Self::Failed,
            "expired" => Self::Expired,
            "revoked" => Self::Revoked,
            "cancelled" | "canceled" => Self::Cancelled,
            _ => Self::Failed,
        }
    }

    /// True only when the target explicitly finished executing the task.
    /// Inbox delivery, expiration, and revocation are never terminal successes.
    pub fn is_successful(self) -> bool {
        matches!(self, Self::Completed)
    }

    pub fn is_terminal(self) -> bool {
        matches!(
            self,
            Self::Completed | Self::Failed | Self::Expired | Self::Revoked | Self::Cancelled
        )
    }
}

/// Origin category of a handoff record.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum HandoffKind {
    Delegated,
    CrossHost,
}

impl HandoffKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Delegated => "delegated",
            Self::CrossHost => "cross_host",
        }
    }

    pub fn parse(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "cross_host" => Self::CrossHost,
            _ => Self::Delegated,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HandoffAuditEntry {
    pub from_status: Option<HandoffStatus>,
    pub to_status: HandoffStatus,
    pub reason: String,
    pub at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DurableHandoffRecord {
    pub handoff_id: String,
    pub root_id: String,
    pub parent_handoff_id: Option<String>,
    pub depth: u32,
    pub kind: HandoffKind,
    pub read_only: bool,
    pub source_session_id: String,
    pub source_run_id: Option<String>,
    pub source_instance_id: Option<String>,
    pub source_label: String,
    pub target_agent_id: Option<String>,
    pub target_instance_id: Option<String>,
    pub target_label: String,
    pub target_instance: Option<Value>,
    pub status: HandoffStatus,
    pub summary: String,
    pub detail: Option<String>,
    pub sha256: Option<String>,
    pub result_ref: Option<Value>,
    pub expires_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub idempotency_key: Option<String>,
    pub audit_trail: Vec<HandoffAuditEntry>,
}

impl DurableHandoffRecord {
    pub fn is_successful(&self) -> bool {
        self.status.is_successful()
    }
}

/// Parameters for recording a read-only cross-host inbox delivery.
#[derive(Debug, Clone)]
pub struct CrossHostDeliveryInput {
    pub handoff_id: String,
    pub source_session_id: String,
    pub source_instance_id: String,
    pub source_label: String,
    pub target_instance_id: String,
    pub target_label: String,
    pub target_instance: Value,
    pub summary: String,
    pub detail: String,
    pub sha256: String,
    pub result_ref: Value,
    pub expires_at: String,
    pub idempotency_key: String,
}

/// Parameters for persisting or updating a delegated subagent handoff record.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertDelegatedHandoffInput {
    pub handoff_id: String,
    pub root_id: Option<String>,
    pub parent_handoff_id: Option<String>,
    #[serde(default)]
    pub depth: u32,
    pub source_session_id: String,
    pub source_run_id: Option<String>,
    pub source_label: Option<String>,
    pub target_agent_id: String,
    pub target_label: String,
    pub target_instance: Option<Value>,
    pub status: HandoffStatus,
    pub summary: String,
    pub detail: Option<String>,
    pub result_ref: Option<Value>,
    pub idempotency_key: Option<String>,
    pub reason: Option<String>,
}

const SCHEMA_SQL: &str = r#"
CREATE TABLE IF NOT EXISTS handoff_records (
    handoff_id TEXT PRIMARY KEY,
    root_id TEXT NOT NULL,
    parent_handoff_id TEXT,
    depth INTEGER NOT NULL DEFAULT 0,
    kind TEXT NOT NULL,
    read_only INTEGER NOT NULL DEFAULT 1,
    source_session_id TEXT NOT NULL,
    source_run_id TEXT,
    source_instance_id TEXT,
    source_label TEXT NOT NULL,
    target_agent_id TEXT,
    target_instance_id TEXT,
    target_label TEXT NOT NULL,
    target_instance_json TEXT,
    status TEXT NOT NULL,
    summary TEXT NOT NULL,
    detail TEXT,
    sha256 TEXT,
    result_ref_json TEXT,
    grant_epoch TEXT NOT NULL,
    expires_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    idempotency_key TEXT UNIQUE
);

CREATE INDEX IF NOT EXISTS idx_handoff_source_session
    ON handoff_records(source_session_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_handoff_instances
    ON handoff_records(source_instance_id, target_instance_id);

CREATE TABLE IF NOT EXISTS handoff_audit_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    handoff_id TEXT NOT NULL,
    from_status TEXT,
    to_status TEXT NOT NULL,
    reason TEXT NOT NULL,
    at TEXT NOT NULL,
    FOREIGN KEY(handoff_id) REFERENCES handoff_records(handoff_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_handoff_audit_handoff
    ON handoff_audit_events(handoff_id, id ASC);
"#;

/// Process-local epoch identifier used to detect cross-host grants that could not survive
/// a Desktop restart (ephemeral in-memory grants expire when the broker restarts).
fn process_grant_epoch() -> &'static str {
    static EPOCH: OnceLock<String> = OnceLock::new();
    EPOCH.get_or_init(|| Uuid::new_v4().to_string())
}

pub struct HandoffLedger {
    conn: Mutex<Connection>,
    grant_epoch: String,
}

impl HandoffLedger {
    /// Open or create a persistent SQLite handoff ledger at `path`.
    pub fn open(path: &Path) -> Result<Self, String> {
        Self::open_with_epoch(path, process_grant_epoch().to_owned())
    }

    pub fn open_with_epoch(path: &Path, grant_epoch: String) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("failed to create handoff ledger directory: {e}"))?;
        }
        let conn = Connection::open(path)
            .map_err(|e| format!("failed to open handoff ledger database: {e}"))?;
        Self::init(conn, grant_epoch)
    }

    /// Open an isolated in-memory handoff ledger (used in tests).
    pub fn open_memory() -> Result<Self, String> {
        Self::open_memory_with_epoch(Uuid::new_v4().to_string())
    }

    pub fn open_memory_with_epoch(grant_epoch: String) -> Result<Self, String> {
        let conn = Connection::open_in_memory()
            .map_err(|e| format!("failed to open in-memory handoff ledger: {e}"))?;
        Self::init(conn, grant_epoch)
    }

    fn init(conn: Connection, grant_epoch: String) -> Result<Self, String> {
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(|e| format!("failed to enable foreign_keys: {e}"))?;
        conn.pragma_update(None, "journal_mode", "WAL").ok();
        conn.execute_batch(SCHEMA_SQL)
            .map_err(|e| format!("failed to initialize handoff ledger schema: {e}"))?;
        let ledger = Self {
            conn: Mutex::new(conn),
            grant_epoch,
        };
        ledger.reconcile_expired(Utc::now())?;
        Ok(ledger)
    }

    fn lock_conn(&self) -> Result<std::sync::MutexGuard<'_, Connection>, String> {
        self.conn
            .lock()
            .map_err(|_| "handoff ledger mutex poisoned".to_owned())
    }

    /// Record a read-only cross-host inbox delivery.
    ///
    /// Always enforces `read_only = true` and starts in `delivered_to_inbox` (never `completed`).
    /// Repeating the same `idempotency_key` returns the existing record without creating duplicates.
    pub fn record_cross_host_delivery(
        &self,
        input: CrossHostDeliveryInput,
    ) -> Result<DurableHandoffRecord, String> {
        let now = Utc::now().to_rfc3339();
        let conn = self.lock_conn()?;
        if let Some(existing_id) = conn
            .query_row(
                "SELECT handoff_id FROM handoff_records WHERE idempotency_key = ?1",
                params![input.idempotency_key],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| format!("failed to query handoff idempotency key: {e}"))?
        {
            return load_record(&conn, &existing_id)?
                .ok_or_else(|| "existing handoff record vanished".to_owned());
        }

        let target_instance_json = serde_json::to_string(&input.target_instance)
            .map_err(|e| format!("failed to serialize target instance: {e}"))?;
        let result_ref_json = serde_json::to_string(&input.result_ref)
            .map_err(|e| format!("failed to serialize result reference: {e}"))?;

        conn.execute(
            r#"
            INSERT INTO handoff_records (
                handoff_id, root_id, parent_handoff_id, depth, kind, read_only,
                source_session_id, source_run_id, source_instance_id, source_label,
                target_agent_id, target_instance_id, target_label, target_instance_json,
                status, summary, detail, sha256, result_ref_json,
                grant_epoch, expires_at, created_at, updated_at, idempotency_key
            ) VALUES (
                ?1, ?1, NULL, 0, ?2, 1,
                ?3, NULL, ?4, ?5,
                NULL, ?6, ?7, ?8,
                ?9, ?10, ?11, ?12, ?13,
                ?14, ?15, ?16, ?16, ?17
            )
            "#,
            params![
                input.handoff_id,
                HandoffKind::CrossHost.as_str(),
                input.source_session_id,
                input.source_instance_id,
                input.source_label,
                input.target_instance_id,
                input.target_label,
                target_instance_json,
                HandoffStatus::DeliveredToInbox.as_str(),
                input.summary,
                input.detail,
                input.sha256,
                result_ref_json,
                self.grant_epoch,
                input.expires_at,
                now,
                input.idempotency_key,
            ],
        )
        .map_err(|e| format!("failed to insert cross-host handoff record: {e}"))?;

        append_audit(
            &conn,
            &input.handoff_id,
            None,
            HandoffStatus::DeliveredToInbox,
            "delivered_to_recipient_inbox_read_only",
            &now,
        )?;

        load_record(&conn, &input.handoff_id)?
            .ok_or_else(|| "inserted cross-host handoff missing".to_owned())
    }

    /// Persist or update a delegated subagent handoff record.
    pub fn upsert_delegated(
        &self,
        input: UpsertDelegatedHandoffInput,
    ) -> Result<DurableHandoffRecord, String> {
        let now = Utc::now().to_rfc3339();
        let conn = self.lock_conn()?;

        if let Some(ref key) = input.idempotency_key {
            if let Some((existing_id, prev_status_raw)) = conn
                .query_row(
                    "SELECT handoff_id, status FROM handoff_records WHERE idempotency_key = ?1",
                    params![key],
                    |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
                )
                .optional()
                .map_err(|e| format!("failed to check delegated idempotency key: {e}"))?
            {
                let prev_status = HandoffStatus::parse(&prev_status_raw);
                return update_existing_record(
                    &conn,
                    &existing_id,
                    prev_status,
                    input.status,
                    input.detail.as_deref(),
                    input.result_ref.as_ref(),
                    input.reason.as_deref().unwrap_or("delegated_state_updated"),
                    &now,
                );
            }
        }

        if let Some(prev_status_raw) = conn
            .query_row(
                "SELECT status FROM handoff_records WHERE handoff_id = ?1",
                params![input.handoff_id],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| format!("failed to look up delegated handoff: {e}"))?
        {
            let prev_status = HandoffStatus::parse(&prev_status_raw);
            return update_existing_record(
                &conn,
                &input.handoff_id,
                prev_status,
                input.status,
                input.detail.as_deref(),
                input.result_ref.as_ref(),
                input.reason.as_deref().unwrap_or("delegated_state_updated"),
                &now,
            );
        }

        let root_id = input
            .root_id
            .clone()
            .unwrap_or_else(|| input.handoff_id.clone());
        let source_label = input
            .source_label
            .clone()
            .unwrap_or_else(|| "Main Conversation".to_owned());
        let target_instance_json = input
            .target_instance
            .as_ref()
            .map(serde_json::to_string)
            .transpose()
            .map_err(|e| format!("failed to serialize target instance: {e}"))?;
        let result_ref_json = input
            .result_ref
            .as_ref()
            .map(serde_json::to_string)
            .transpose()
            .map_err(|e| format!("failed to serialize result reference: {e}"))?;

        conn.execute(
            r#"
            INSERT INTO handoff_records (
                handoff_id, root_id, parent_handoff_id, depth, kind, read_only,
                source_session_id, source_run_id, source_instance_id, source_label,
                target_agent_id, target_instance_id, target_label, target_instance_json,
                status, summary, detail, sha256, result_ref_json,
                grant_epoch, expires_at, created_at, updated_at, idempotency_key
            ) VALUES (
                ?1, ?2, ?3, ?4, ?5, 0,
                ?6, ?7, NULL, ?8,
                ?9, NULL, ?10, ?11,
                ?12, ?13, ?14, NULL, ?15,
                ?16, NULL, ?17, ?17, ?18
            )
            "#,
            params![
                input.handoff_id,
                root_id,
                input.parent_handoff_id,
                i64::from(input.depth),
                HandoffKind::Delegated.as_str(),
                input.source_session_id,
                input.source_run_id,
                source_label,
                input.target_agent_id,
                input.target_label,
                target_instance_json,
                input.status.as_str(),
                input.summary,
                input.detail,
                result_ref_json,
                self.grant_epoch,
                now,
                input.idempotency_key,
            ],
        )
        .map_err(|e| format!("failed to insert delegated handoff record: {e}"))?;

        append_audit(
            &conn,
            &input.handoff_id,
            None,
            input.status,
            input
                .reason
                .as_deref()
                .unwrap_or("delegated_handoff_created"),
            &now,
        )?;

        load_record(&conn, &input.handoff_id)?
            .ok_or_else(|| "inserted delegated handoff missing".to_owned())
    }

    /// Transition an existing handoff record to a new status with an append-only audit entry.
    pub fn transition(
        &self,
        handoff_id: &str,
        next_status: HandoffStatus,
        reason: &str,
        result_ref: Option<&Value>,
    ) -> Result<Option<DurableHandoffRecord>, String> {
        let now = Utc::now().to_rfc3339();
        let conn = self.lock_conn()?;
        let Some(prev_raw) = conn
            .query_row(
                "SELECT status FROM handoff_records WHERE handoff_id = ?1",
                params![handoff_id],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| format!("failed to query handoff status: {e}"))?
        else {
            return Ok(None);
        };
        let prev = HandoffStatus::parse(&prev_raw);
        let updated = update_existing_record(
            &conn,
            handoff_id,
            prev,
            next_status,
            None,
            result_ref,
            reason,
            &now,
        )?;
        Ok(Some(updated))
    }

    /// Mark every non-terminal cross-host handoff involving a revoked instance grant as `revoked`.
    /// Revoked grants can never appear as successful handoffs.
    pub fn revoke_instance_handoffs(
        &self,
        instance_id: &str,
        reason: &str,
    ) -> Result<usize, String> {
        let now = Utc::now().to_rfc3339();
        let conn = self.lock_conn()?;
        let mut stmt = conn
            .prepare(
                r#"
                SELECT handoff_id, status
                FROM handoff_records
                WHERE kind = 'cross_host'
                  AND (source_instance_id = ?1 OR target_instance_id = ?1)
                  AND status IN ('queued', 'delivered_to_inbox', 'running', 'waiting_for_input')
                "#,
            )
            .map_err(|e| format!("failed to prepare revoke query: {e}"))?;

        let rows: Vec<(String, String)> = stmt
            .query_map(params![instance_id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|e| format!("failed to query revocable handoffs: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("failed to read revocable handoff rows: {e}"))?;
        drop(stmt);

        for (handoff_id, prev_raw) in &rows {
            let prev = HandoffStatus::parse(prev_raw);
            conn.execute(
                "UPDATE handoff_records SET status = ?1, updated_at = ?2 WHERE handoff_id = ?3",
                params![HandoffStatus::Revoked.as_str(), now, handoff_id],
            )
            .map_err(|e| format!("failed to mark handoff revoked: {e}"))?;
            append_audit(
                &conn,
                handoff_id,
                Some(prev),
                HandoffStatus::Revoked,
                reason,
                &now,
            )?;
        }
        Ok(rows.len())
    }

    /// Expire any non-terminal cross-host handoffs whose TTL elapsed or whose ephemeral grant
    /// belonged to a previous Desktop process epoch.
    pub fn reconcile_expired(&self, now: DateTime<Utc>) -> Result<usize, String> {
        let now_rfc3339 = now.to_rfc3339();
        let conn = self.lock_conn()?;
        let mut stmt = conn
            .prepare(
                r#"
                SELECT handoff_id, status, grant_epoch, expires_at
                FROM handoff_records
                WHERE kind = 'cross_host'
                  AND status IN ('queued', 'delivered_to_inbox', 'running', 'waiting_for_input')
                "#,
            )
            .map_err(|e| format!("failed to prepare expiry check: {e}"))?;

        let candidates: Vec<(String, String, String, Option<String>)> = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, Option<String>>(3)?,
                ))
            })
            .map_err(|e| format!("failed to scan handoffs for expiry: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("failed to read expiry candidates: {e}"))?;
        drop(stmt);

        let mut expired_count = 0usize;
        for (handoff_id, prev_raw, row_epoch, expires_at) in candidates {
            let ttl_elapsed = expires_at
                .as_deref()
                .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
                .is_some_and(|dt| dt.with_timezone(&Utc) <= now);
            let prior_epoch = row_epoch != self.grant_epoch;
            if !ttl_elapsed && !prior_epoch {
                continue;
            }
            let reason = if ttl_elapsed {
                "grant_or_inbox_ttl_expired"
            } else {
                "grant_expired_on_restart"
            };
            let prev = HandoffStatus::parse(&prev_raw);
            conn.execute(
                "UPDATE handoff_records SET status = ?1, updated_at = ?2 WHERE handoff_id = ?3",
                params![HandoffStatus::Expired.as_str(), now_rfc3339, handoff_id],
            )
            .map_err(|e| format!("failed to expire handoff: {e}"))?;
            append_audit(
                &conn,
                &handoff_id,
                Some(prev),
                HandoffStatus::Expired,
                reason,
                &now_rfc3339,
            )?;
            expired_count += 1;
        }
        Ok(expired_count)
    }

    /// List durable handoffs (optionally scoped to a `source_session_id`, always including
    /// cross-host handoffs when `include_cross_host` is true so the main conversation can show
    /// cross-editor work alongside delegated subagents).
    pub fn list(
        &self,
        source_session_id: Option<&str>,
        include_cross_host: bool,
        limit: usize,
    ) -> Result<Vec<DurableHandoffRecord>, String> {
        self.reconcile_expired(Utc::now())?;
        let conn = self.lock_conn()?;
        let clamped_limit = limit.clamp(1, 200) as i64;
        let ids: Vec<String> = match source_session_id.map(str::trim).filter(|s| !s.is_empty()) {
            Some(sid) if include_cross_host => {
                let mut stmt = conn
                    .prepare(
                        r#"
                        SELECT handoff_id FROM handoff_records
                        WHERE source_session_id = ?1 OR kind = 'cross_host'
                        ORDER BY updated_at DESC
                        LIMIT ?2
                        "#,
                    )
                    .map_err(|e| format!("failed to prepare handoff query: {e}"))?;
                let rows = stmt
                    .query_map(params![sid, clamped_limit], |r| r.get::<_, String>(0))
                    .map_err(|e| format!("failed to list handoffs: {e}"))?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(|e| format!("failed to read handoff ids: {e}"))?;
                rows
            }
            Some(sid) => {
                let mut stmt = conn
                    .prepare(
                        r#"
                        SELECT handoff_id FROM handoff_records
                        WHERE source_session_id = ?1
                        ORDER BY updated_at DESC
                        LIMIT ?2
                        "#,
                    )
                    .map_err(|e| format!("failed to prepare session handoff query: {e}"))?;
                let rows = stmt
                    .query_map(params![sid, clamped_limit], |r| r.get::<_, String>(0))
                    .map_err(|e| format!("failed to list session handoffs: {e}"))?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(|e| format!("failed to read session handoff ids: {e}"))?;
                rows
            }
            None => {
                let mut stmt = conn
                    .prepare(
                        r#"
                        SELECT handoff_id FROM handoff_records
                        ORDER BY updated_at DESC
                        LIMIT ?1
                        "#,
                    )
                    .map_err(|e| format!("failed to prepare all handoffs query: {e}"))?;
                let rows = stmt
                    .query_map(params![clamped_limit], |r| r.get::<_, String>(0))
                    .map_err(|e| format!("failed to list all handoffs: {e}"))?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(|e| format!("failed to read all handoff ids: {e}"))?;
                rows
            }
        };

        let mut records = Vec::with_capacity(ids.len());
        for id in ids {
            if let Some(rec) = load_record(&conn, &id)? {
                records.push(rec);
            }
        }
        Ok(records)
    }

    pub fn get(&self, handoff_id: &str) -> Result<Option<DurableHandoffRecord>, String> {
        self.reconcile_expired(Utc::now())?;
        let conn = self.lock_conn()?;
        load_record(&conn, handoff_id)
    }
}

fn append_audit(
    conn: &Connection,
    handoff_id: &str,
    from_status: Option<HandoffStatus>,
    to_status: HandoffStatus,
    reason: &str,
    at: &str,
) -> Result<(), String> {
    conn.execute(
        r#"
        INSERT INTO handoff_audit_events (handoff_id, from_status, to_status, reason, at)
        VALUES (?1, ?2, ?3, ?4, ?5)
        "#,
        params![
            handoff_id,
            from_status.map(HandoffStatus::as_str),
            to_status.as_str(),
            reason,
            at,
        ],
    )
    .map_err(|e| format!("failed to append handoff audit event: {e}"))?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn update_existing_record(
    conn: &Connection,
    handoff_id: &str,
    prev_status: HandoffStatus,
    next_status: HandoffStatus,
    detail: Option<&str>,
    result_ref: Option<&Value>,
    reason: &str,
    now: &str,
) -> Result<DurableHandoffRecord, String> {
    // Once expired or revoked, never silently promote to running or completed.
    let effective_status =
        if (matches!(prev_status, HandoffStatus::Expired | HandoffStatus::Revoked)
            && (next_status.is_successful() || next_status == HandoffStatus::Running))
            || (next_status == HandoffStatus::Running
                && matches!(
                    reason,
                    "recipient_referenced_snapshot" | "recipient_referenced_snapshot_ambiguous"
                )
                && prev_status != HandoffStatus::DeliveredToInbox)
        {
            prev_status
        } else {
            next_status
        };

    let result_ref_json = result_ref
        .map(serde_json::to_string)
        .transpose()
        .map_err(|e| format!("failed to serialize updated result ref: {e}"))?;

    conn.execute(
        r#"
        UPDATE handoff_records
        SET status = ?1,
            detail = COALESCE(?2, detail),
            result_ref_json = COALESCE(?3, result_ref_json),
            updated_at = ?4
        WHERE handoff_id = ?5
        "#,
        params![
            effective_status.as_str(),
            detail,
            result_ref_json,
            now,
            handoff_id,
        ],
    )
    .map_err(|e| format!("failed to update handoff record: {e}"))?;

    if effective_status != prev_status {
        append_audit(
            conn,
            handoff_id,
            Some(prev_status),
            effective_status,
            reason,
            now,
        )?;
    }

    load_record(conn, handoff_id)?.ok_or_else(|| "updated handoff record missing".to_owned())
}

fn load_record(
    conn: &Connection,
    handoff_id: &str,
) -> Result<Option<DurableHandoffRecord>, String> {
    let mut record = conn
        .query_row(
            r#"
            SELECT
                handoff_id, root_id, parent_handoff_id, depth, kind, read_only,
                source_session_id, source_run_id, source_instance_id, source_label,
                target_agent_id, target_instance_id, target_label, target_instance_json,
                status, summary, detail, sha256, result_ref_json,
                expires_at, created_at, updated_at, idempotency_key
            FROM handoff_records
            WHERE handoff_id = ?1
            "#,
            params![handoff_id],
            |row| {
                let kind_raw: String = row.get(4)?;
                let read_only_int: i64 = row.get(5)?;
                let target_inst_raw: Option<String> = row.get(13)?;
                let status_raw: String = row.get(14)?;
                let result_ref_raw: Option<String> = row.get(18)?;
                Ok(DurableHandoffRecord {
                    handoff_id: row.get(0)?,
                    root_id: row.get(1)?,
                    parent_handoff_id: row.get(2)?,
                    depth: row.get::<_, i64>(3)?.max(0) as u32,
                    kind: HandoffKind::parse(&kind_raw),
                    read_only: read_only_int != 0,
                    source_session_id: row.get(6)?,
                    source_run_id: row.get(7)?,
                    source_instance_id: row.get(8)?,
                    source_label: row.get(9)?,
                    target_agent_id: row.get(10)?,
                    target_instance_id: row.get(11)?,
                    target_label: row.get(12)?,
                    target_instance: target_inst_raw
                        .and_then(|s| serde_json::from_str::<Value>(&s).ok()),
                    status: HandoffStatus::parse(&status_raw),
                    summary: row.get(15)?,
                    detail: row.get(16)?,
                    sha256: row.get(17)?,
                    result_ref: result_ref_raw.and_then(|s| serde_json::from_str::<Value>(&s).ok()),
                    expires_at: row.get(19)?,
                    created_at: row.get(20)?,
                    updated_at: row.get(21)?,
                    idempotency_key: row.get(22)?,
                    audit_trail: Vec::new(),
                })
            },
        )
        .optional()
        .map_err(|e| format!("failed to load handoff record: {e}"))?;

    if let Some(ref mut rec) = record {
        let mut stmt = conn
            .prepare(
                r#"
                SELECT from_status, to_status, reason, at
                FROM handoff_audit_events
                WHERE handoff_id = ?1
                ORDER BY id ASC
                "#,
            )
            .map_err(|e| format!("failed to prepare audit trail query: {e}"))?;
        let audit = stmt
            .query_map(params![handoff_id], |r| {
                let from_raw: Option<String> = r.get(0)?;
                let to_raw: String = r.get(1)?;
                Ok(HandoffAuditEntry {
                    from_status: from_raw.as_deref().map(HandoffStatus::parse),
                    to_status: HandoffStatus::parse(&to_raw),
                    reason: r.get(2)?,
                    at: r.get(3)?,
                })
            })
            .map_err(|e| format!("failed to read audit trail: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("failed to parse audit trail rows: {e}"))?;
        rec.audit_trail = audit;
    }

    Ok(record)
}

/// Canonical on-disk ledger path inside `<DCC_BUDDY_HOME>/context/handoffs-v1.sqlite3`.
pub fn default_ledger_path() -> PathBuf {
    crate::resolve_dcc_buddy_home()
        .join("context")
        .join("handoffs-v1.sqlite3")
}

/// Shared process-wide ledger opened lazily on demand.
pub fn shared_ledger() -> Result<Arc<HandoffLedger>, String> {
    static SHARED: OnceLock<Result<Arc<HandoffLedger>, String>> = OnceLock::new();
    SHARED
        .get_or_init(|| HandoffLedger::open(&default_ledger_path()).map(Arc::new))
        .clone()
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Duration as ChronoDuration;
    use serde_json::json;

    fn sample_cross_host(id: &str, expires_at: String, idem: &str) -> CrossHostDeliveryInput {
        CrossHostDeliveryInput {
            handoff_id: id.to_owned(),
            source_session_id: "ses_maya_1".to_owned(),
            source_instance_id: "inst-maya-1".to_owned(),
            source_label: "Maya 2025 · PID 101".to_owned(),
            target_instance_id: "inst-blender-2".to_owned(),
            target_label: "Blender 4.3 · PID 202".to_owned(),
            target_instance: json!({
                "dccType": "blender",
                "instanceId": "inst-blender-2",
                "pid": 202
            }),
            summary: "Maya 2025 -> Blender 4.3 · check UV mirrors".to_owned(),
            detail: "hero_rig.ma · 42 meshes".to_owned(),
            sha256: "abc123def456".to_owned(),
            result_ref: json!({
                "kind": "handoff_snapshot",
                "handoffId": id,
                "sha256": "abc123def456",
                "readOnly": true
            }),
            expires_at,
            idempotency_key: idem.to_owned(),
        }
    }

    #[test]
    fn inbox_delivery_is_read_only_and_never_marked_completed() {
        let ledger = HandoffLedger::open_memory().unwrap();
        let future = (Utc::now() + ChronoDuration::minutes(10)).to_rfc3339();
        let rec = ledger
            .record_cross_host_delivery(sample_cross_host("hf-1", future, "req-1"))
            .unwrap();

        assert_eq!(rec.kind, HandoffKind::CrossHost);
        assert!(rec.read_only, "cross-host handoffs must remain read-only");
        assert_eq!(rec.status, HandoffStatus::DeliveredToInbox);
        assert!(
            !rec.is_successful(),
            "inbox delivery must not be treated as target execution"
        );
        assert_eq!(rec.audit_trail.len(), 1);
        assert_eq!(
            rec.audit_trail[0].to_status,
            HandoffStatus::DeliveredToInbox
        );
    }

    #[test]
    fn idempotency_key_prevents_duplicate_records() {
        let ledger = HandoffLedger::open_memory().unwrap();
        let future = (Utc::now() + ChronoDuration::minutes(10)).to_rfc3339();
        let first = ledger
            .record_cross_host_delivery(sample_cross_host("hf-1", future.clone(), "same-req"))
            .unwrap();
        let second = ledger
            .record_cross_host_delivery(sample_cross_host("hf-2", future, "same-req"))
            .unwrap();

        assert_eq!(first.handoff_id, second.handoff_id);
        assert_eq!(ledger.list(None, true, 50).unwrap().len(), 1);
    }

    #[test]
    fn survives_restart_and_marks_uncompleted_cross_host_grants_expired() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("handoffs-v1.sqlite3");
        let future = (Utc::now() + ChronoDuration::minutes(10)).to_rfc3339();

        {
            let first_boot = HandoffLedger::open_with_epoch(&db_path, "epoch-1".into()).unwrap();
            first_boot
                .record_cross_host_delivery(sample_cross_host("hf-restart", future, "req-restart"))
                .unwrap();
            first_boot
                .upsert_delegated(UpsertDelegatedHandoffInput {
                    handoff_id: "del-1".into(),
                    root_id: None,
                    parent_handoff_id: None,
                    depth: 0,
                    source_session_id: "personal_voxy-lead".into(),
                    source_run_id: Some("run-1".into()),
                    source_label: Some("Main Conversation".into()),
                    target_agent_id: "maya-td-bot".into(),
                    target_label: "Maya Lighting TD".into(),
                    target_instance: None,
                    status: HandoffStatus::Completed,
                    summary: "Inspect lookdev shaders".into(),
                    detail: Some("3 materials verified".into()),
                    result_ref: Some(json!({
                        "kind": "subagent_session",
                        "sessionId": "ses_child_1",
                        "messageId": "msg_9"
                    })),
                    idempotency_key: Some("idem-del-1".into()),
                    reason: Some("subagent_completed".into()),
                })
                .unwrap();
        }

        // Simulate Desktop restart with a fresh grant epoch.
        let second_boot = HandoffLedger::open_with_epoch(&db_path, "epoch-2".into()).unwrap();
        let list = second_boot
            .list(Some("personal_voxy-lead"), true, 50)
            .unwrap();
        assert_eq!(list.len(), 2);

        let cross = list.iter().find(|r| r.handoff_id == "hf-restart").unwrap();
        assert_eq!(cross.status, HandoffStatus::Expired);
        assert!(!cross.is_successful());
        assert_eq!(cross.target_label, "Blender 4.3 · PID 202");
        assert_eq!(cross.sha256.as_deref(), Some("abc123def456"));
        assert!(cross.audit_trail.iter().any(
            |e| e.to_status == HandoffStatus::Expired && e.reason == "grant_expired_on_restart"
        ));

        let delegated = list.iter().find(|r| r.handoff_id == "del-1").unwrap();
        assert_eq!(delegated.status, HandoffStatus::Completed);
        assert!(delegated.is_successful());
        assert_eq!(
            delegated
                .result_ref
                .as_ref()
                .and_then(|v| v["sessionId"].as_str()),
            Some("ses_child_1")
        );
    }

    #[test]
    fn revoked_grant_transitions_to_revoked_and_cannot_become_completed() {
        let ledger = HandoffLedger::open_memory().unwrap();
        let future = (Utc::now() + ChronoDuration::minutes(10)).to_rfc3339();
        ledger
            .record_cross_host_delivery(sample_cross_host("hf-rev", future, "req-rev"))
            .unwrap();

        let count = ledger
            .revoke_instance_handoffs("inst-blender-2", "grant_revoked")
            .unwrap();
        assert_eq!(count, 1);

        // Attempting to mark a revoked grant handoff completed must fail-closed to revoked.
        let after = ledger
            .transition("hf-rev", HandoffStatus::Completed, "late_claim", None)
            .unwrap()
            .unwrap();
        assert_eq!(after.status, HandoffStatus::Revoked);
        assert!(!after.is_successful());
    }

    #[test]
    fn ttl_expiration_transitions_delivered_to_expired() {
        let ledger = HandoffLedger::open_memory().unwrap();
        let past = (Utc::now() - ChronoDuration::seconds(5)).to_rfc3339();
        ledger
            .record_cross_host_delivery(sample_cross_host("hf-exp", past, "req-exp"))
            .unwrap();

        let rec = ledger.get("hf-exp").unwrap().unwrap();
        assert_eq!(rec.status, HandoffStatus::Expired);
        assert!(!rec.is_successful());
    }

    #[test]
    fn referenced_snapshot_reasons_do_not_overwrite_non_delivered_status() {
        for reason in [
            "recipient_referenced_snapshot",
            "recipient_referenced_snapshot_ambiguous",
        ] {
            for prev_status in [
                HandoffStatus::Completed,
                HandoffStatus::Failed,
                HandoffStatus::Cancelled,
                HandoffStatus::WaitingForInput,
                HandoffStatus::Queued,
            ] {
                let ledger = HandoffLedger::open_memory().unwrap();
                let future = (Utc::now() + ChronoDuration::minutes(10)).to_rfc3339();
                let id = format!("hf-{reason}-{}", prev_status.as_str());
                ledger
                    .record_cross_host_delivery(sample_cross_host(&id, future, "req-guard"))
                    .unwrap();
                ledger
                    .transition(&id, prev_status, "test_setup", None)
                    .unwrap();

                let after = ledger
                    .transition(&id, HandoffStatus::Running, reason, None)
                    .unwrap()
                    .unwrap();
                assert_eq!(
                    after.status, prev_status,
                    "reason {reason} must not overwrite {prev_status:?} with Running"
                );
            }
        }
    }
}
