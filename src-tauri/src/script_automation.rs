//! Zero-token script automations: deterministic scripts run on a local interval or
//! cron schedule, emit structured JSON events, and only wake an Agent (or a webhook)
//! when something actually changed. No LLM call is made by the polling loop.
//!
//! Config, run logs and recent events persist under the shared DCC-Buddy data dir.
//! Child processes are created without a console window on Windows so polling never
//! flashes a terminal at the user.

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io::{Read, Write};
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use chrono::{Datelike, Timelike, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Wry};

const STORE_FILE: &str = "script-automations.json";
const MAX_LOGS_PER_TASK: usize = 50;
const MAX_EVENTS: usize = 200;
const MAX_OUTPUT_CHARS: usize = 2_000;
/// Hard cap on raw stdout/stderr retained per stream. Drain threads keep reading
/// past this point (so a chatty child never blocks on a full pipe) but discard the
/// excess, bounding memory even for verbose or runaway scripts.
const MAX_CAPTURE_BYTES: usize = 512 * 1024;
const MAX_EVENTS_PER_RUN: usize = 50;
const MAX_EVENT_PAYLOAD_CHARS: usize = 2_000;
const CAPTURE_DRAIN_TIMEOUT: Duration = Duration::from_secs(2);
const TICK_MS: u64 = 1_000;
pub const TOKEN_COST_PER_POLL: u64 = 0;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "kind"
)]
pub enum Schedule {
    Interval { interval_secs: u64 },
    Cron { expr: String },
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "kind"
)]
pub enum OnEventAction {
    #[default]
    Log,
    /// Local desktop notification by default. External channels are used only
    /// when the user explicitly selects their binding ids; never broadcast.
    Notify {
        #[serde(default)]
        channel_ids: Vec<String>,
    },
    Webhook {
        url: String,
    },
    Agent {
        prompt_prefix: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ScriptTaskConfig {
    pub id: String,
    pub name: String,
    /// Tokenized program and arguments; no shell is involved.
    pub command: String,
    pub schedule: Schedule,
    #[serde(default = "default_timeout_secs")]
    pub timeout_secs: u64,
    #[serde(default = "default_true")]
    pub single_flight: bool,
    #[serde(default)]
    pub on_event: OnEventAction,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub working_dir: Option<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
}

fn default_true() -> bool {
    true
}

fn default_timeout_secs() -> u64 {
    120
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TaskRuntimeState {
    #[serde(default = "default_idle_state")]
    pub state: String,
    #[serde(default)]
    pub last_run_at: Option<String>,
    #[serde(default)]
    pub last_due_key: Option<String>,
    #[serde(default)]
    pub last_duration_ms: u64,
    #[serde(default)]
    pub last_output_summary: String,
    #[serde(default)]
    pub last_error: Option<String>,
    #[serde(default)]
    pub total_runs: u64,
    #[serde(default)]
    pub total_events: u64,
}

fn default_idle_state() -> String {
    "idle".to_string()
}

impl Default for TaskRuntimeState {
    fn default() -> Self {
        Self {
            state: default_idle_state(),
            last_run_at: None,
            last_due_key: None,
            last_duration_ms: 0,
            last_output_summary: String::new(),
            last_error: None,
            total_runs: 0,
            total_events: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StoredTask {
    #[serde(flatten)]
    pub config: ScriptTaskConfig,
    #[serde(default)]
    pub runtime: TaskRuntimeState,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RunLog {
    pub task_id: String,
    pub task_name: String,
    pub started_at: String,
    pub duration_ms: u64,
    pub status: String,
    pub summary: String,
    #[serde(default)]
    pub events: Vec<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EventRecord {
    pub task_id: String,
    pub task_name: String,
    pub received_at: String,
    pub event: Value,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Store {
    #[serde(default)]
    tasks: Vec<StoredTask>,
    #[serde(default)]
    logs: HashMap<String, Vec<RunLog>>,
    #[serde(default)]
    events: Vec<EventRecord>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomationSnapshot {
    pub tasks: Vec<StoredTask>,
    pub events: Vec<EventRecord>,
    pub scheduler_running: bool,
    pub token_cost_per_poll: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskLogs {
    pub task_id: String,
    pub logs: Vec<RunLog>,
}

/// Tracks *running child processes* separately from the persisted runtime state.
/// The UI state string ("idle"/"running"/"paused"/"error") is a display concern and
/// gets rewritten by `set_enabled`; single-flight and shutdown must key off this
/// live registry instead, and reserve atomically under one lock.
#[derive(Default)]
struct ActiveRuns {
    /// Number of live runs per task id (honours `single_flight = false`).
    counts: HashMap<String, usize>,
    /// Shared child handles so `shutdown` can reap every active process.
    children: HashMap<u64, Arc<Mutex<Option<Child>>>>,
    next_id: u64,
}

impl ActiveRuns {
    /// Atomically check-and-reserve a run slot. Returns a unique run id on success.
    fn reserve(&mut self, task_id: &str, single_flight: bool) -> Option<u64> {
        let count = self.counts.get(task_id).copied().unwrap_or(0);
        if single_flight && count > 0 {
            return None;
        }
        self.counts.insert(task_id.to_string(), count + 1);
        self.next_id = self.next_id.wrapping_add(1);
        Some(self.next_id)
    }

    fn register_child(&mut self, run_id: u64, handle: Arc<Mutex<Option<Child>>>) {
        self.children.insert(run_id, handle);
    }

    fn release(&mut self, task_id: &str, run_id: u64) {
        self.children.remove(&run_id);
        let count = self.counts.get(task_id).copied().unwrap_or(1);
        if count <= 1 {
            self.counts.remove(task_id);
        } else {
            self.counts.insert(task_id.to_string(), count - 1);
        }
    }

    #[cfg(test)]
    fn count(&self, task_id: &str) -> usize {
        self.counts.get(task_id).copied().unwrap_or(0)
    }
}

pub struct ScriptAutomationRuntime {
    state: Arc<Mutex<Store>>,
    active: Arc<Mutex<ActiveRuns>>,
    app: AppHandle<Wry>,
    stop: Arc<AtomicBool>,
}

/// Releases a reserved run slot and its child handle on every exit path.
struct ActiveRunGuard {
    runtime: Arc<ScriptAutomationRuntime>,
    task_id: String,
    run_id: u64,
}

impl Drop for ActiveRunGuard {
    fn drop(&mut self) {
        if let Ok(mut active) = self.runtime.active.lock() {
            active.release(&self.task_id, self.run_id);
        }
    }
}

fn data_dir() -> PathBuf {
    if let Some(explicit) = std::env::var_os("DCC_BUDDY_DATA_DIR") {
        let dir = PathBuf::from(explicit);
        let _ = fs::create_dir_all(&dir);
        return dir;
    }
    let dir = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join(".dcc-buddy");
    let _ = fs::create_dir_all(&dir);
    dir
}

fn store_path() -> PathBuf {
    data_dir().join(STORE_FILE)
}

fn load_store() -> Store {
    let mut store = fs::read_to_string(store_path())
        .ok()
        .and_then(|text| serde_json::from_str::<Store>(&text).ok())
        .unwrap_or_default();
    // A crash while a child was running leaves a stale "running" flag. Reset it so
    // single-flight protection never deadlocks the schedule after a restart.
    for task in &mut store.tasks {
        if task.runtime.state == "running" {
            task.runtime.state = if task.config.enabled {
                "idle".to_string()
            } else {
                "paused".to_string()
            };
        }
    }
    store
}

fn persist(store: &Store) -> Result<(), String> {
    let path = store_path();
    let text = serde_json::to_string_pretty(store).map_err(|error| error.to_string())?;
    let temp = path.with_extension("json.tmp");
    let mut file = fs::File::create(&temp)
        .map_err(|error| format!("cannot write automation store: {error}"))?;
    file.write_all(text.as_bytes())
        .map_err(|error| format!("cannot write automation store: {error}"))?;
    fs::rename(&temp, &path).map_err(|error| format!("cannot commit automation store: {error}"))
}

fn valid_identifier(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Rejects control characters and NUL while allowing ordinary Unicode text.
fn clean_text(value: &str, max_len: usize) -> Result<String, String> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.len() > max_len {
        return Err(format!("text must be 1..{max_len} characters"));
    }
    if trimmed.chars().any(char::is_control) {
        return Err("text must not contain control characters".to_string());
    }
    Ok(trimmed.to_string())
}

/// Splits a command line into a program and arguments, honoring double quotes.
/// No shell is invoked, so metacharacters stay inert data.
pub fn split_command(command: &str) -> Vec<String> {
    let mut parts = Vec::new();
    let mut current = String::new();
    let mut quoted = false;
    let mut has_token = false;
    for ch in command.chars() {
        match ch {
            '"' => {
                quoted = !quoted;
                has_token = true;
            }
            c if c.is_whitespace() && !quoted => {
                if has_token {
                    parts.push(std::mem::take(&mut current));
                    has_token = false;
                }
            }
            c => {
                current.push(c);
                has_token = true;
            }
        }
    }
    if has_token {
        parts.push(current);
    }
    parts
}

fn resolve_program(config: &ScriptTaskConfig) -> Result<(String, Vec<String>), String> {
    let parts = split_command(&config.command);
    let (program, args) = parts
        .split_first()
        .ok_or_else(|| "command must not be empty".to_string())?;
    let lower = program.to_ascii_lowercase();
    if lower.ends_with(".ps1") && cfg!(windows) {
        let mut full = vec![
            "powershell.exe".to_string(),
            "-NoLogo".to_string(),
            "-NoProfile".to_string(),
            "-ExecutionPolicy".to_string(),
            "Bypass".to_string(),
            "-File".to_string(),
            program.clone(),
        ];
        full.extend(args.iter().cloned());
        return Ok((full.remove(0), full));
    }
    if lower.ends_with(".sh") && cfg!(unix) {
        let mut full = vec!["sh".to_string(), program.clone()];
        full.extend(args.iter().cloned());
        return Ok((full.remove(0), full));
    }
    Ok((program.clone(), args.to_vec()))
}

#[derive(Debug, Clone)]
struct CronExpr {
    minutes: Vec<bool>,
    hours: Vec<bool>,
    days: Vec<bool>,
    months: Vec<bool>,
    weekdays: Vec<bool>,
    days_restricted: bool,
    weekdays_restricted: bool,
}

fn parse_field(field: &str, min: usize, max: usize) -> Result<(Vec<bool>, bool), String> {
    let mut values = vec![false; max + 1];
    let restricted = field != "*";
    for chunk in field.split(',') {
        let (range, step_text) = chunk
            .split_once('/')
            .map(|(a, b)| (a, Some(b)))
            .unwrap_or((chunk, None));
        let step: usize = match step_text {
            Some(step) => step
                .parse()
                .map_err(|_| format!("invalid cron step: {field}"))?,
            None => 1,
        };
        if step == 0 {
            return Err(format!("cron step must be positive: {field}"));
        }
        let (start, end) = if range == "*" {
            (min, max)
        } else if let Some((a, b)) = range.split_once('-') {
            (
                a.parse::<usize>()
                    .map_err(|_| format!("invalid cron range: {field}"))?,
                b.parse::<usize>()
                    .map_err(|_| format!("invalid cron range: {field}"))?,
            )
        } else {
            let value = range
                .parse::<usize>()
                .map_err(|_| format!("invalid cron value: {field}"))?;
            (value, value)
        };
        if start < min || end > max || start > end {
            return Err(format!("cron field out of range: {field}"));
        }
        for value in (start..=end).step_by(step) {
            values[value] = true;
        }
    }
    Ok((values, restricted))
}

impl CronExpr {
    pub fn parse(expr: &str) -> Result<Self, String> {
        let fields: Vec<&str> = expr.split_whitespace().collect();
        if fields.len() != 5 {
            return Err("cron expression must have 5 fields".to_string());
        }
        let (minutes, _) = parse_field(fields[0], 0, 59)?;
        let (hours, _) = parse_field(fields[1], 0, 23)?;
        let (days, days_restricted) = parse_field(fields[2], 1, 31)?;
        let (months, _) = parse_field(fields[3], 1, 12)?;
        let mut weekdays = vec![false; 8];
        // Parse the raw 0..=7 field first. Replacing every '7' with '0' before
        // parsing corrupts valid expressions such as `5-7` (becomes `5-0`) and
        // `*/7` (becomes `*/0`). Cron accepts both 0 and 7 for Sunday, so merge
        // a parsed 7 onto Sunday only after the field has been parsed.
        let (parsed, weekdays_restricted) = parse_field(fields[4], 0, 7)?;
        for (idx, enabled) in parsed.iter().enumerate() {
            if *enabled {
                weekdays[idx] = true;
                if idx == 7 {
                    weekdays[0] = true;
                }
            }
        }
        Ok(Self {
            minutes,
            hours,
            days,
            months,
            weekdays,
            days_restricted,
            weekdays_restricted,
        })
    }

    pub fn matches(&self, at: &chrono::DateTime<Utc>) -> bool {
        let minute = at.minute() as usize;
        let hour = at.hour() as usize;
        let day = at.day() as usize;
        let month = at.month() as usize;
        let weekday = at.weekday().num_days_from_sunday() as usize;
        let day_match = self.days.get(day).copied().unwrap_or(false);
        let weekday_match = self.weekdays.get(weekday).copied().unwrap_or(false);
        let day_ok = if self.days_restricted && self.weekdays_restricted {
            day_match || weekday_match
        } else if self.days_restricted {
            day_match
        } else if self.weekdays_restricted {
            weekday_match
        } else {
            true
        };
        self.minutes[minute] && self.hours[hour] && self.months[month] && day_ok
    }
}

pub fn validate_task(config: &ScriptTaskConfig) -> Result<(), String> {
    if !valid_identifier(&config.id) {
        return Err("id must use 1..64 letters, digits, '-' or '_'".to_string());
    }
    clean_text(&config.name, 120)?;
    clean_text(&config.command, 2_048)?;
    let parts = split_command(&config.command);
    if parts.is_empty() || parts[0].is_empty() {
        return Err("command must name a program".to_string());
    }
    match &config.schedule {
        Schedule::Interval { interval_secs } => {
            if !(10..=86_400).contains(interval_secs) {
                return Err("interval must be between 10 and 86400 seconds".to_string());
            }
        }
        Schedule::Cron { expr } => {
            CronExpr::parse(expr)?;
        }
    }
    if !(1..=3_600).contains(&config.timeout_secs) {
        return Err("timeout must be between 1 and 3600 seconds".to_string());
    }
    if let Some(dir) = config.working_dir.as_deref() {
        if !dir.trim().is_empty() {
            let path = Path::new(dir);
            if !path.is_dir() {
                return Err("working directory does not exist".to_string());
            }
        }
    }
    for (key, value) in &config.env {
        if key.is_empty()
            || key.contains('=')
            || key.chars().any(char::is_control)
            || key.contains('\0')
        {
            return Err(format!("invalid environment variable name: {key}"));
        }
        if value.contains('\0') {
            return Err("environment values must not contain NUL".to_string());
        }
    }
    match &config.on_event {
        OnEventAction::Webhook { url } => {
            let lower = url.to_ascii_lowercase();
            if !lower.starts_with("https://") && !lower.starts_with("http://") {
                return Err("webhook URL must use http or https".to_string());
            }
        }
        OnEventAction::Agent { prompt_prefix } if prompt_prefix.len() > 500 => {
            return Err("agent prompt prefix is too long".to_string());
        }
        _ => {}
    }
    Ok(())
}

/// Cap both the number and serialized size of parsed events. The drain threads
/// already bound raw capture bytes; this second bound keeps structured events from
/// inflating run logs, the recent-event ring and the persisted state.
fn bound_events(events: Vec<Value>) -> Vec<Value> {
    events
        .into_iter()
        .take(MAX_EVENTS_PER_RUN)
        .map(|event| {
            let size = event.to_string().chars().count();
            if size > MAX_EVENT_PAYLOAD_CHARS {
                json!({
                    "type": "script.output.truncated",
                    "originalChars": size,
                })
            } else {
                event
            }
        })
        .collect()
}

/// Parse stdout as one structured JSON document. A pretty-printed object is
/// handled by parsing the whole trimmed string first; the line-by-line reverse
/// fallback supports a stream whose last JSON line is the result document.
/// Both event extraction and error classification use this same parse so they
/// can never disagree about the reported status (e.g. a multi-line `status:error`).
fn parse_output_document(stdout: &str) -> Option<Value> {
    let trimmed = stdout.trim();
    if trimmed.is_empty() {
        return None;
    }
    serde_json::from_str::<Value>(trimmed).ok().or_else(|| {
        trimmed
            .lines()
            .rev()
            .find_map(|line| serde_json::from_str::<Value>(line.trim()).ok())
    })
}

/// Test-only convenience wrapper around [`parse_script_output_inner`] that parses
/// stdout first. Production code parses the document once in `classify_run` and
/// reuses it for both event extraction and error classification, so this wrapper
/// is only needed by the unit tests.
///
/// Empty output and `no_change` mean silence. A JSON object with `events` carries
/// the events; a bare JSON array is accepted too. Every recognized non-`events`
/// status (`no_change`, `ok`, `needs_verification`, `error`) wins over a stray
/// `events` array so a no-op, incomplete or failed run can never wake a
/// downstream consumer.
#[cfg(test)]
fn parse_script_output(stdout: &str, stderr: &str) -> (Vec<Value>, String) {
    let parsed = parse_output_document(stdout);
    parse_script_output_inner(stdout, stderr, parsed.as_ref())
}

/// True when a parsed stdout document reports `status: "error"`. Reading the
/// status from the already-parsed document keeps error classification in sync
/// with event extraction, including pretty-printed multi-line JSON.
fn document_reports_error(document: Option<&Value>) -> bool {
    document
        .and_then(|value| value.get("status"))
        .and_then(Value::as_str)
        .is_some_and(|status| status.eq_ignore_ascii_case("error"))
}

/// An error anywhere in stdout blocks routing. The shared document check covers
/// a pretty-printed multi-line object; scanning individual lines additionally
/// preserves the original behavior for streams of several JSON documents where
/// an earlier error line must not be masked by a later benign one.
fn stdout_reports_error(stdout: &str, document: Option<&Value>) -> bool {
    document_reports_error(document)
        || stdout
            .lines()
            .rev()
            .filter_map(|line| serde_json::from_str::<Value>(line.trim()).ok())
            .any(|value| document_reports_error(Some(&value)))
}

fn parse_script_output_inner(
    stdout: &str,
    stderr: &str,
    parsed: Option<&Value>,
) -> (Vec<Value>, String) {
    let trimmed = stdout.trim();
    let mut events = Vec::new();
    let mut summary = trimmed.to_string();
    if !trimmed.is_empty() {
        if let Some(value) = parsed {
            match &value {
                Value::Array(items) => events.extend(items.iter().cloned()),
                Value::Object(map) => {
                    let status = map
                        .get("status")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_ascii_lowercase();
                    // Silent statuses take precedence over any `events` array. A
                    // custom script must not wake a downstream consumer just because
                    // it left a stale events field on a no-op or incomplete run.
                    match status.as_str() {
                        "needs_verification" => {
                            // The watcher could not fully verify merges this poll. Keep
                            // it silent: no downstream notification/Agent wakeup on an
                            // incomplete result, but surface why in the run summary.
                            summary = format!("verification incomplete: {value}");
                        }
                        "error" => {
                            summary = format!("script error: {value}");
                        }
                        "no_change" | "ok" => {}
                        "events" => {
                            if let Some(items) = map.get("events").and_then(Value::as_array) {
                                events.extend(items.iter().cloned());
                            }
                        }
                        _ => {
                            // Unknown status with no explicit events field: surface the
                            // whole payload as a single diagnostic event.
                            if !map.contains_key("events") {
                                events.push(json!({ "type": "script.output", "payload": value }));
                            }
                        }
                    }
                }
                Value::Null => {}
                other => events.push(json!({ "type": "script.output", "payload": other })),
            }
        } else {
            events.push(json!({ "type": "script.output", "message": trimmed }));
        }
    }
    let err = stderr.trim();
    if !err.is_empty() {
        summary = if summary.is_empty() {
            err.to_string()
        } else {
            format!("{summary}\n{err}")
        };
    }
    if summary.chars().count() > MAX_OUTPUT_CHARS {
        summary = summary.chars().take(MAX_OUTPUT_CHARS).collect();
        summary.push_str("\n... truncated");
    }
    (bound_events(events), summary)
}

/// Captured result of running a script child process to completion (or timeout).
#[derive(Clone)]
struct RunOutcome {
    exit_code: Option<i32>,
    stdout: String,
    stderr: String,
    timed_out: bool,
    wait_error: Option<String>,
    /// True when a drain thread did not deliver its buffer before the deadline —
    /// e.g. the child exited but a grandchild still holds the pipe open. The bytes
    /// read so far are preserved, but the run must be treated as a failure rather
    /// than a clean, complete capture.
    capture_incomplete: bool,
    /// True when more bytes were produced than `MAX_CAPTURE_BYTES` and the excess
    /// was intentionally discarded.
    output_truncated: bool,
}

/// Drain one child pipe into a bounded buffer. Reading continues past the cap (so
/// the child never blocks on a full pipe); only retention stops at the cap.
fn drain_bounded<R: Read>(mut reader: R, tx: mpsc::Sender<(Vec<u8>, bool)>) {
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 8 * 1024];
    let mut truncated = false;
    loop {
        match reader.read(&mut chunk) {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                if buffer.len() + n <= MAX_CAPTURE_BYTES {
                    buffer.extend_from_slice(&chunk[..n]);
                } else {
                    let room = MAX_CAPTURE_BYTES.saturating_sub(buffer.len());
                    if room > 0 {
                        buffer.extend_from_slice(&chunk[..room]);
                    }
                    truncated = true;
                }
            }
        }
    }
    let _ = tx.send((buffer, truncated));
}

/// Run a child to completion while draining both pipes on separate threads.
///
/// Reading stdout/stderr only after `try_wait()` reports exit is a deadlock trap:
/// a chatty script fills the OS pipe buffer, blocks on its next write, and never
/// exits, so the timeout fires and a healthy run is misreported as an error.
fn run_child_with_output(child: Arc<Mutex<Option<Child>>>, timeout: Duration) -> RunOutcome {
    // Take the pipes while the child handle is locked briefly; the handle stays
    // registered so `shutdown()` can kill/wait on the process concurrently.
    let (stdout_handle, stderr_handle) = {
        let mut guard = match child.lock() {
            Ok(guard) => guard,
            Err(_) => {
                return RunOutcome {
                    exit_code: None,
                    stdout: String::new(),
                    stderr: String::new(),
                    timed_out: false,
                    wait_error: Some("child handle lock poisoned".to_string()),
                    capture_incomplete: true,
                    output_truncated: false,
                }
            }
        };
        let process = match guard.as_mut() {
            Some(process) => process,
            None => {
                return RunOutcome {
                    exit_code: None,
                    stdout: String::new(),
                    stderr: String::new(),
                    timed_out: false,
                    wait_error: Some("child was reaped before run".to_string()),
                    capture_incomplete: true,
                    output_truncated: false,
                }
            }
        };
        (process.stdout.take(), process.stderr.take())
    };
    let (tx_out, rx_out) = mpsc::channel();
    let (tx_err, rx_err) = mpsc::channel();

    thread::spawn(move || {
        if let Some(out) = stdout_handle {
            drain_bounded(out, tx_out);
        } else {
            let _ = tx_out.send((Vec::new(), false));
        }
    });
    thread::spawn(move || {
        if let Some(err) = stderr_handle {
            drain_bounded(err, tx_err);
        } else {
            let _ = tx_err.send((Vec::new(), false));
        }
    });

    let started = Instant::now();
    let mut timed_out = false;
    let mut wait_error = None;
    let mut exit_code = None;
    // A shutdown (or timeout) may have reaped the child already; treat that as a
    // failed run rather than a clean one.
    let mut reaped_externally = false;
    loop {
        let poll = child
            .lock()
            .map_err(|_| "child handle lock poisoned".to_string())
            .and_then(|mut guard| match guard.as_mut() {
                Some(process) => process.try_wait().map_err(|error| error.to_string()),
                None => {
                    reaped_externally = true;
                    Ok(None)
                }
            });
        match poll {
            Ok(Some(status)) => {
                exit_code = status.code();
                break;
            }
            Ok(None) if reaped_externally => {
                wait_error = Some("child was reaped during shutdown".to_string());
                break;
            }
            Ok(None) => {
                if started.elapsed() >= timeout {
                    timed_out = true;
                    if let Ok(mut guard) = child.lock() {
                        if let Some(process) = guard.as_mut() {
                            let _ = process.kill();
                            let _ = process.wait();
                            *guard = None;
                        }
                    }
                    break;
                }
                thread::sleep(Duration::from_millis(20));
            }
            Err(error) => {
                wait_error = Some(error);
                if let Ok(mut guard) = child.lock() {
                    if let Some(process) = guard.as_mut() {
                        let _ = process.kill();
                        let _ = process.wait();
                        *guard = None;
                    }
                }
                break;
            }
        }
    }

    // Killing the child closes its pipe writers, so the drain threads normally
    // finish promptly. A stray grandchild can keep a pipe open past the deadline;
    // in that case we keep whatever bytes arrived but mark the capture incomplete
    // rather than silently treating missing output as an empty, successful run.
    let out = rx_out.recv_timeout(CAPTURE_DRAIN_TIMEOUT);
    let err = rx_err.recv_timeout(CAPTURE_DRAIN_TIMEOUT);
    let capture_incomplete = out.is_err() || err.is_err();
    let (stdout_bytes, stdout_truncated) = out.unwrap_or_default();
    let (stderr_bytes, stderr_truncated) = err.unwrap_or_default();
    RunOutcome {
        exit_code,
        stdout: String::from_utf8_lossy(&stdout_bytes).into_owned(),
        stderr: String::from_utf8_lossy(&stderr_bytes).into_owned(),
        timed_out,
        wait_error,
        capture_incomplete,
        output_truncated: stdout_truncated || stderr_truncated,
    }
}

/// Classify a run from *all* failure signals: timeout, wait error, a script that
/// reported `status: error`, and a non-zero process exit code. Returns the events,
/// the human-readable summary, and the run status string.
fn classify_run(run: &RunOutcome, timeout_secs: u64) -> (Vec<Value>, String, &'static str) {
    // Parse stdout once and reuse the document for both event extraction and the
    // error check. A pretty-printed `status: "error"` object is now recognized,
    // so it cannot slip through as `ok` and route its residual events.
    let document = parse_output_document(&run.stdout);
    let (events, mut summary) =
        parse_script_output_inner(&run.stdout, &run.stderr, document.as_ref());

    let reason = if run.timed_out {
        Some(format!("timed out after {timeout_secs}s"))
    } else if let Some(error) = &run.wait_error {
        Some(format!("failed to wait for script: {error}"))
    } else if run.capture_incomplete {
        // Missing output means we cannot trust the run's events. Do not route them.
        Some("child output capture was incomplete".to_string())
    } else if stdout_reports_error(&run.stdout, document.as_ref()) {
        Some("script returned an error status".to_string())
    } else if run.exit_code.is_some_and(|code| code != 0) {
        Some(format!(
            "script exited with code {}",
            run.exit_code.unwrap_or_default()
        ))
    } else {
        None
    };
    if reason.is_none() && run.output_truncated {
        summary.push_str("\noutput exceeded capture limit; excess discarded");
    }

    if let Some(reason) = reason {
        summary = format!("{summary}\n{reason}");
        (events, summary, "error")
    } else {
        (events, summary, "ok")
    }
}

/// Default CueMesh session used when a script automation wakes the Personal Agent.
const PERSONAL_AGENT_SESSION: &str = "personal_voxy-lead";

/// Outcome of a real CueMesh dispatch, surfaced back to the UI as an event so
/// routing is observable (no more fire-and-forget local events with no consumer).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DispatchResult {
    pub action: String,
    pub delivered: bool,
    pub transport: String,
    pub detail: String,
}

/// Resolve the loopback base URL of the active CueMesh service (embedded host,
/// discovered endpoint file, or the conventional port). The callback path uses
/// only loopback URLs; remote/LAN endpoints require explicit user configuration.
fn cuemesh_base_url() -> String {
    // Canonical discovery covers the embedded host, a discovered endpoint file
    // (which may use a custom port), and the conventional port. Called from a
    // dedicated OS thread before dispatch, so a bounded block_on is safe.
    if let Some(endpoint) = tauri::async_runtime::block_on(crate::cuemesh::cuemesh_discover()) {
        return endpoint.base_url;
    }
    crate::cuemesh_host::hosted_loopback_endpoint()
        .map(|(url, _, _)| url)
        .unwrap_or_else(|| "http://127.0.0.1:7474".to_string())
}

fn event_summary(events: &[Value]) -> String {
    events
        .iter()
        .map(|event| {
            event
                .get("type")
                .and_then(Value::as_str)
                .unwrap_or("event")
                .to_string()
        })
        .collect::<Vec<_>>()
        .join(", ")
}

/// A `Notify` action is local-only by default. External delivery (IM bot / webhook
/// bindings) happens only when the user explicitly selects binding ids, so a
/// polling event can never leak to an external channel the user did not choose.
///
/// The local desktop notification is always emitted to the UI as an in-app event;
/// `channel_ids` is the explicit allow-list of bot bindings for external delivery.
fn dispatch_notification(events: &[Value], channel_ids: &[String]) -> DispatchResult {
    let summary = event_summary(events);
    if channel_ids.is_empty() {
        // Local-only: the caller always emits the `script_automation_notification`
        // event to the desktop UI. No CueMesh calls and no external delivery.
        return DispatchResult {
            action: "notify".to_string(),
            delivered: true,
            transport: "desktop-local".to_string(),
            detail: format!("local notification only: {summary}"),
        };
    }

    // External delivery is opt-in per selected binding. Bindings that no longer
    // exist or are disabled are skipped rather than silently fanning out to all.
    let selected: Vec<_> = crate::feed_engine::load_bot_bindings_local()
        .into_iter()
        .filter(|binding| binding.enabled && channel_ids.contains(&binding.id))
        .collect();
    if selected.is_empty() {
        return DispatchResult {
            action: "notify".to_string(),
            delivered: false,
            transport: "cuemesh-channel".to_string(),
            detail: "no selected CueMesh notification channel is available or enabled".to_string(),
        };
    }
    let base = cuemesh_base_url();
    let title = "Script automation event";
    let mut delivered = 0usize;
    let mut last_error = String::new();
    for binding in &selected {
        let result = tauri::async_runtime::block_on(
            crate::feed_engine::deliver_message_to_binding(binding, title, &summary, Some(&base)),
        );
        if result.delivered {
            delivered += 1;
        } else if let Some(error) = result.error {
            last_error = error;
        }
    }
    DispatchResult {
        action: "notify".to_string(),
        delivered: delivered > 0,
        transport: "cuemesh-channel".to_string(),
        detail: if delivered > 0 {
            format!("{delivered} selected channel(s) notified")
        } else {
            format!("notification failed: {last_error}")
        },
    }
}

/// Wake the Personal Agent by creating a real CueMesh run that submits the event
/// payload as a prompt to the canonical personal session. This consumes AI tokens
/// *only on a real event* — the polling loop itself stays at zero tokens.
fn dispatch_agent_wakeup(prompt_prefix: &str, events: &[Value]) -> DispatchResult {
    let prefix = if prompt_prefix.trim().is_empty() {
        "A script automation raised events that may need your decision:"
    } else {
        prompt_prefix
    };
    let content = format!(
        "{prefix}\n{}",
        serde_json::to_string(events).unwrap_or_default()
    );
    let request = crate::cuemesh::Request::CreateRun {
        session_id: PERSONAL_AGENT_SESSION.to_string(),
        content,
        key: format!("script-automation-{}", uuid::Uuid::new_v4()),
        options: None,
        context: None,
    };
    match tauri::async_runtime::block_on(crate::cuemesh::cuemesh_request(
        cuemesh_base_url(),
        None,
        request,
    )) {
        Ok(reply) => {
            let data = reply.into_data();
            let run_id = data
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or("unknown")
                .to_string();
            DispatchResult {
                action: "agent".to_string(),
                delivered: true,
                transport: "cuemesh-run".to_string(),
                detail: format!("personal agent run created: {run_id}"),
            }
        }
        Err(error) => DispatchResult {
            action: "agent".to_string(),
            delivered: false,
            transport: "cuemesh-run".to_string(),
            detail: format!("agent wakeup failed: {error}"),
        },
    }
}

fn snapshot(state: &Store, running: bool) -> AutomationSnapshot {
    AutomationSnapshot {
        tasks: state.tasks.clone(),
        events: state.events.clone(),
        scheduler_running: running,
        token_cost_per_poll: TOKEN_COST_PER_POLL,
    }
}

impl ScriptAutomationRuntime {
    pub fn new(app: AppHandle<Wry>) -> Arc<Self> {
        Arc::new(Self {
            state: Arc::new(Mutex::new(load_store())),
            active: Arc::new(Mutex::new(ActiveRuns::default())),
            app,
            stop: Arc::new(AtomicBool::new(false)),
        })
    }

    pub fn start_scheduler(self: &Arc<Self>) -> JoinHandle<()> {
        let runtime = Arc::clone(self);
        thread::spawn(move || {
            while !runtime.stop.load(Ordering::Relaxed) {
                thread::sleep(Duration::from_millis(TICK_MS));
                if runtime.stop.load(Ordering::Relaxed) {
                    break;
                }
                let mut due = Vec::new();
                {
                    let mut state = match runtime.state.lock() {
                        Ok(state) => state,
                        Err(_) => continue,
                    };
                    let now = Utc::now();
                    let minute_key = now.format("%Y-%m-%dT%H:%M").to_string();
                    let mut active = match runtime.active.lock() {
                        Ok(active) => active,
                        Err(_) => continue,
                    };
                    for task in state.tasks.iter_mut().filter(|task| task.config.enabled) {
                        // Reserve inside the same critical section that reads the
                        // schedule, and reuse the already-held `state` guard for the
                        // display state. Re-locking `state` mid-tick used to deadlock
                        // this whole thread.
                        let run_id =
                            match active.reserve(&task.config.id, task.config.single_flight) {
                                Some(id) => id,
                                None => continue,
                            };
                        let ready = match &task.config.schedule {
                            Schedule::Interval { interval_secs } => task
                                .runtime
                                .last_run_at
                                .as_deref()
                                .and_then(parse_timestamp)
                                .map(|last| {
                                    now.signed_duration_since(last).num_milliseconds()
                                        >= *interval_secs as i64 * 1_000
                                })
                                .unwrap_or(true),
                            Schedule::Cron { expr } => CronExpr::parse(expr)
                                .map(|cron| {
                                    cron.matches(&now)
                                        && task.runtime.last_due_key.as_deref() != Some(&minute_key)
                                })
                                .unwrap_or(false),
                        };
                        if !ready {
                            active.release(&task.config.id, run_id);
                            continue;
                        }
                        task.runtime.state = "running".to_string();
                        task.runtime.last_due_key = Some(minute_key.clone());
                        due.push((task.clone(), run_id));
                    }
                    let _ = persist(&state);
                }
                for (task, run_id) in due {
                    let runtime = Arc::clone(&runtime);
                    thread::spawn(move || runtime.execute(task, run_id));
                }
            }
        })
    }

    /// Stop accepting new work and terminate/reap every active child process.
    /// `main.rs` calls this on exit alongside the other subsystem shutdowns.
    pub fn shutdown(&self) {
        self.stop.store(true, Ordering::Relaxed);
        let handles = self
            .active
            .lock()
            .map(|active| active.children.values().cloned().collect::<Vec<_>>())
            .unwrap_or_default();
        for handle in handles {
            if let Ok(mut child) = handle.lock() {
                if let Some(process) = child.as_mut() {
                    let _ = process.kill();
                    // Reap here so no zombie survives the exit path.
                    let _ = process.wait();
                    *child = None;
                }
            }
        }
    }

    pub fn list(&self) -> AutomationSnapshot {
        let state = self
            .state
            .lock()
            .map(|state| state.clone())
            .unwrap_or_default();
        snapshot(&state, !self.stop.load(Ordering::Relaxed))
    }

    pub fn upsert(&self, config: ScriptTaskConfig) -> Result<AutomationSnapshot, String> {
        validate_task(&config)?;
        // Build the candidate off to the side and persist it BEFORE publishing to
        // the live store, so a disk failure leaves in-memory state unchanged. The
        // guard stays held across the whole read-modify-persist-publish sequence so
        // concurrent scheduler updates cannot be overwritten by the swap.
        let mut guard = self.state.lock().map_err(|error| error.to_string())?;
        let mut state = guard.clone();
        if let Some(existing) = state
            .tasks
            .iter_mut()
            .find(|task| task.config.id == config.id)
        {
            let previous = existing.clone();
            existing.config = config;
            existing.runtime.total_runs = previous.runtime.total_runs;
            existing.runtime.total_events = previous.runtime.total_events;
            if !existing.config.enabled {
                existing.runtime.state = "paused".to_string();
            }
        } else {
            state.tasks.push(StoredTask {
                config,
                runtime: TaskRuntimeState::default(),
            });
        }
        persist(&state)?;
        *guard = state.clone();
        drop(guard);
        Ok(snapshot(&state, !self.stop.load(Ordering::Relaxed)))
    }

    pub fn remove(&self, id: &str) -> Result<AutomationSnapshot, String> {
        let mut guard = self.state.lock().map_err(|error| error.to_string())?;
        let mut state = guard.clone();
        state.tasks.retain(|task| task.config.id != id);
        state.logs.remove(id);
        state.events.retain(|event| event.task_id != id);
        persist(&state)?;
        *guard = state.clone();
        drop(guard);
        Ok(snapshot(&state, !self.stop.load(Ordering::Relaxed)))
    }

    pub fn set_enabled(&self, id: &str, enabled: bool) -> Result<AutomationSnapshot, String> {
        let mut guard = self.state.lock().map_err(|error| error.to_string())?;
        let mut state = guard.clone();
        let task = state
            .tasks
            .iter_mut()
            .find(|task| task.config.id == id)
            .ok_or_else(|| format!("unknown automation: {id}"))?;
        task.config.enabled = enabled;
        if !enabled {
            task.runtime.state = "paused".to_string();
        } else if task.runtime.state == "paused" {
            task.runtime.state = "idle".to_string();
            task.runtime.last_run_at = None;
        }
        persist(&state)?;
        *guard = state.clone();
        drop(guard);
        Ok(snapshot(&state, !self.stop.load(Ordering::Relaxed)))
    }

    pub fn logs(&self, id: &str, limit: usize) -> TaskLogs {
        let state = self
            .state
            .lock()
            .map(|state| state.clone())
            .unwrap_or_default();
        let mut logs = state.logs.get(id).cloned().unwrap_or_default();
        let keep = limit.clamp(1, MAX_LOGS_PER_TASK);
        logs.reverse();
        logs.truncate(keep);
        TaskLogs {
            task_id: id.to_string(),
            logs,
        }
    }

    pub fn run_now(self: &Arc<Self>, id: String) -> Result<RunLog, String> {
        // Check the real active-process registry, not the display state (which a
        // pause can flip to "paused" while a child is still running). Reserve the
        // slot atomically so two concurrent Run Now calls cannot both start.
        let task = {
            let state = self.state.lock().map_err(|error| error.to_string())?;
            state
                .tasks
                .iter()
                .find(|item| item.config.id == id)
                .cloned()
                .ok_or_else(|| format!("unknown automation: {id}"))?
        };
        let run_id = {
            let mut active = self.active.lock().map_err(|error| error.to_string())?;
            active
                .reserve(&id, task.config.single_flight)
                .ok_or_else(|| "automation is already running".to_string())?
        };
        {
            let mut state = self.state.lock().map_err(|error| error.to_string())?;
            if let Some(stored) = state.tasks.iter_mut().find(|item| item.config.id == id) {
                stored.runtime.state = "running".to_string();
            }
        }
        Ok(self.execute(task, run_id))
    }

    fn execute(self: &Arc<Self>, task: StoredTask, run_id: u64) -> RunLog {
        let started = Instant::now();
        let started_at = Utc::now().to_rfc3339();
        let id = task.config.id.clone();
        let name = task.config.name.clone();
        // Bind the event route at admission. A config edit (e.g. switching Log only
        // to Webhook, or revoking a channel) during the child run must not change
        // where this run's output is delivered.
        let on_event = task.config.on_event.clone();
        // Ensure the reservation is released on every exit path (including ?-free
        // early returns) exactly once.
        let release = ActiveRunGuard {
            runtime: Arc::clone(self),
            task_id: id.clone(),
            run_id,
        };
        let (program, args) = match resolve_program(&task.config) {
            Ok(parts) => parts,
            Err(error) => return self.finish(task, &started_at, 0, "error", &error, Vec::new()),
        };
        let mut command = Command::new(&program);
        command
            .args(&args)
            .envs(&task.config.env)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(dir) = task.config.working_dir.as_deref() {
            if !dir.trim().is_empty() {
                command.current_dir(dir);
            }
        }
        #[cfg(windows)]
        {
            // CREATE_NO_WINDOW: polling must never flash a console on the desktop.
            command.creation_flags(0x0800_0000);
        }
        let child = match command.spawn() {
            Ok(child) => child,
            Err(error) => {
                return self.finish(
                    task,
                    &started_at,
                    0,
                    "error",
                    &format!("cannot start {program}: {error}"),
                    Vec::new(),
                )
            }
        };
        // Publish a shared handle so `shutdown()` can kill and reap this process
        // even while the drain loop polls it on this thread.
        let child_handle: Arc<Mutex<Option<Child>>> = Arc::new(Mutex::new(Some(child)));
        if let Ok(mut active) = self.active.lock() {
            active.register_child(run_id, Arc::clone(&child_handle));
        }
        let timeout = Duration::from_secs(task.config.timeout_secs.max(1));
        // Drain stdout/stderr on dedicated threads *while* the child runs. The
        // previous implementation only called `wait_with_output()` after
        // `try_wait()` reported exit, so a chatty script could fill the OS pipe
        // buffer, block on write, and never exit -> a spurious timeout.
        let run = run_child_with_output(Arc::clone(&child_handle), timeout);
        let duration_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
        let (events, summary, status) = classify_run(&run, task.config.timeout_secs);
        // Only successful runs route events. A failed/incomplete run keeps its
        // parsed events in the diagnostic log but must never wake an Agent or
        // send a webhook — a broken script is not a detected change.
        let should_route = status == "ok" && !events.is_empty();
        let log = self.finish(
            task,
            &started_at,
            duration_ms,
            status,
            &summary,
            events.clone(),
        );
        if should_route {
            self.route_events(&id, &name, &events, &on_event);
        }
        drop(release);
        log
    }

    fn finish(
        self: &Arc<Self>,
        task: StoredTask,
        started_at: &str,
        duration_ms: u64,
        status: &str,
        summary: &str,
        events: Vec<Value>,
    ) -> RunLog {
        let log = RunLog {
            task_id: task.config.id.clone(),
            task_name: task.config.name.clone(),
            started_at: started_at.to_string(),
            duration_ms,
            status: status.to_string(),
            summary: summary.to_string(),
            events,
        };
        if let Ok(mut state) = self.state.lock() {
            if let Some(stored) = state
                .tasks
                .iter_mut()
                .find(|item| item.config.id == task.config.id)
            {
                stored.runtime.state = if stored.config.enabled {
                    if status == "ok" {
                        "idle"
                    } else {
                        "error"
                    }
                } else {
                    "paused"
                }
                .to_string();
                stored.runtime.last_run_at = Some(started_at.to_string());
                stored.runtime.last_duration_ms = duration_ms;
                stored.runtime.last_output_summary = summary.chars().take(400).collect();
                stored.runtime.last_error = if status == "ok" {
                    None
                } else {
                    Some(summary.chars().take(400).collect())
                };
                stored.runtime.total_runs += 1;
                stored.runtime.total_events += log.events.len() as u64;
            }
            let logs = state.logs.entry(task.config.id.clone()).or_default();
            logs.push(log.clone());
            if logs.len() > MAX_LOGS_PER_TASK {
                logs.drain(..logs.len() - MAX_LOGS_PER_TASK);
            }
            let _ = persist(&state);
        }
        log
    }

    fn route_events(
        &self,
        task_id: &str,
        task_name: &str,
        events: &[Value],
        action: &OnEventAction,
    ) {
        let received_at = Utc::now().to_rfc3339();
        let records: Vec<EventRecord> = events
            .iter()
            .map(|event| EventRecord {
                task_id: task_id.to_string(),
                task_name: task_name.to_string(),
                received_at: received_at.clone(),
                event: event.clone(),
            })
            .collect();
        self.app
            .emit(
                "buddy-event",
                json!({
                    "type": "script_automation_event",
                    "taskId": task_id,
                    "taskName": task_name,
                    "events": events,
                }),
            )
            .ok();
        {
            if let Ok(mut state) = self.state.lock() {
                state.events.extend(records);
                let overflow = state.events.len().saturating_sub(MAX_EVENTS);
                if overflow > 0 {
                    state.events.drain(..overflow);
                }
                let _ = persist(&state);
            }
        }
        // Use the route captured at admission, never the live config: a channel
        // revoked or a URL changed mid-run cannot redirect/suppress this delivery.
        let dispatch = match action {
            OnEventAction::Notify { channel_ids } => {
                // Local desktop notification by default; external channels only
                // for explicitly selected bindings. Emit a result the UI consumes.
                let result = dispatch_notification(events, channel_ids);
                self.app
                    .emit(
                        "buddy-event",
                        json!({
                            "type": "script_automation_notification",
                            "taskId": task_id,
                            "taskName": task_name,
                            "events": events,
                            "dispatch": result,
                        }),
                    )
                    .ok();
                Some(result)
            }
            OnEventAction::Agent { prompt_prefix } => {
                let result = dispatch_agent_wakeup(prompt_prefix, events);
                self.app
                    .emit(
                        "buddy-event",
                        json!({
                            "type": "script_automation_agent_wakeup",
                            "taskId": task_id,
                            "taskName": task_name,
                            "events": events,
                            "dispatch": result,
                        }),
                    )
                    .ok();
                Some(result)
            }
            OnEventAction::Webhook { url } => {
                let client = reqwest::blocking::Client::builder()
                    .timeout(Duration::from_secs(10))
                    .build();
                let delivered = client
                    .ok()
                    .and_then(|client| {
                        client
                            .post(url)
                            .json(&json!({
                                "taskId": task_id,
                                "taskName": task_name,
                                "events": events,
                            }))
                            .send()
                            .ok()
                    })
                    .is_some_and(|response| response.status().is_success());
                Some(DispatchResult {
                    action: "webhook".to_string(),
                    delivered,
                    transport: "webhook".to_string(),
                    detail: format!("webhook delivered={delivered}"),
                })
            }
            OnEventAction::Log => None,
        };
        if let Some(result) = dispatch {
            self.app
                .emit(
                    "buddy-event",
                    json!({
                        "type": "script_automation_dispatch_result",
                        "taskId": task_id,
                        "taskName": task_name,
                        "dispatch": result,
                    }),
                )
                .ok();
        }
    }
}

/// A notification channel the Rust runtime can actually resolve for delivery.
/// Only these should be offered in the selector: a synthetic CueMesh channel that
/// has no record in `load_bot_bindings_local()` can never be delivered to.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DeliverableChannel {
    pub id: String,
    pub label: String,
}

fn deliverable_channels() -> Vec<DeliverableChannel> {
    crate::feed_engine::load_bot_bindings_local()
        .into_iter()
        .filter(|binding| binding.enabled)
        .map(|binding| DeliverableChannel {
            id: binding.id.clone(),
            label: if binding.bot_name.trim().is_empty() {
                binding.platform.clone()
            } else {
                binding.bot_name.clone()
            },
        })
        .collect()
}

fn parse_timestamp(value: &str) -> Option<chrono::DateTime<Utc>> {
    chrono::DateTime::parse_from_rfc3339(value)
        .ok()
        .map(|date| date.with_timezone(&Utc))
}

/// Tauri commands -----------------------------------------------------------

#[tauri::command]
pub fn script_automation_list(
    runtime: tauri::State<'_, Arc<ScriptAutomationRuntime>>,
) -> AutomationSnapshot {
    runtime.list()
}

#[tauri::command]
pub fn script_automation_upsert(
    task: ScriptTaskConfig,
    runtime: tauri::State<'_, Arc<ScriptAutomationRuntime>>,
) -> Result<AutomationSnapshot, String> {
    runtime.upsert(task)
}

#[tauri::command]
pub fn script_automation_delete(
    id: String,
    runtime: tauri::State<'_, Arc<ScriptAutomationRuntime>>,
) -> Result<AutomationSnapshot, String> {
    runtime.remove(&id)
}

#[tauri::command]
pub fn script_automation_set_enabled(
    id: String,
    enabled: bool,
    runtime: tauri::State<'_, Arc<ScriptAutomationRuntime>>,
) -> Result<AutomationSnapshot, String> {
    runtime.set_enabled(&id, enabled)
}

#[tauri::command]
pub async fn script_automation_run_now(
    id: String,
    runtime: tauri::State<'_, Arc<ScriptAutomationRuntime>>,
) -> Result<RunLog, String> {
    let runtime = Arc::clone(runtime.inner());
    tauri::async_runtime::spawn_blocking(move || runtime.run_now(id))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn script_automation_logs(
    id: String,
    limit: Option<usize>,
    runtime: tauri::State<'_, Arc<ScriptAutomationRuntime>>,
) -> TaskLogs {
    runtime.logs(&id, limit.unwrap_or(20))
}

/// Channels that external notification delivery can actually resolve at runtime.
#[tauri::command]
pub fn script_automation_channels() -> Vec<DeliverableChannel> {
    deliverable_channels()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn task(command: &str, schedule: Schedule) -> ScriptTaskConfig {
        ScriptTaskConfig {
            id: "watch".to_string(),
            name: "Watcher".to_string(),
            command: command.to_string(),
            schedule,
            timeout_secs: 30,
            single_flight: true,
            on_event: OnEventAction::Log,
            enabled: true,
            working_dir: None,
            env: BTreeMap::new(),
        }
    }

    #[test]
    fn splits_quoted_commands_without_a_shell() {
        assert_eq!(
            split_command(r#"vx python "some path/watch.py" --org dcc-mcp"#),
            vec!["vx", "python", "some path/watch.py", "--org", "dcc-mcp"]
        );
        assert!(split_command("   ").is_empty());
    }

    #[test]
    fn parses_the_structured_output_protocol() {
        let (events, _) = parse_script_output("", "");
        assert!(events.is_empty());
        let (events, _) = parse_script_output(r#"{"status":"no_change"}"#, "");
        assert!(events.is_empty());
        let (events, _) = parse_script_output(
            r#"{"status":"events","events":[{"type":"ci.failed"},{"type":"pr.merged"}]}"#,
            "",
        );
        assert_eq!(events.len(), 2);
        assert_eq!(events[0]["type"], "ci.failed");
        let (events, _) = parse_script_output("plain output line", "");
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["type"], "script.output");
    }

    #[test]
    fn needs_verification_output_never_routes_downstream_events() {
        // An incomplete merged-PR lookup must not fan out to notifications or an
        // Agent wakeup; it is a verification hold, not a detected change.
        let (events, summary) =
            parse_script_output(r#"{"status":"needs_verification","reason":"error"}"#, "");
        assert!(events.is_empty());
        assert!(summary.contains("verification incomplete"));
    }

    #[test]
    fn classifies_every_failure_signal_not_just_timeout() {
        let base = RunOutcome {
            exit_code: Some(0),
            stdout: String::new(),
            stderr: String::new(),
            timed_out: false,
            wait_error: None,
            capture_incomplete: false,
            output_truncated: false,
        };

        // Healthy exit stays ok.
        let (_, _, status) = classify_run(&base, 30);
        assert_eq!(status, "ok");

        // Non-zero exit is an error even with no stdout.
        let failed_exit = RunOutcome {
            exit_code: Some(2),
            ..base.clone()
        };
        let (_, summary, status) = classify_run(&failed_exit, 30);
        assert_eq!(status, "error");
        assert!(summary.contains("exited with code 2"));

        // A script-reported error status is an error even on exit code 0.
        let script_error = RunOutcome {
            stdout: r#"{"status":"error","message":"boom"}"#.to_string(),
            ..base.clone()
        };
        let (_, summary, status) = classify_run(&script_error, 30);
        assert_eq!(status, "error");
        assert!(summary.contains("script error"));
        assert!(summary.contains("error status"));

        // Timeout and wait errors remain errors.
        let timeout = RunOutcome {
            timed_out: true,
            ..base.clone()
        };
        let (_, summary, status) = classify_run(&timeout, 30);
        assert_eq!(status, "error");
        assert!(summary.contains("timed out after 30s"));

        let wait = RunOutcome {
            wait_error: Some("wait failed".into()),
            ..base.clone()
        };
        let (_, summary, status) = classify_run(&wait, 30);
        assert_eq!(status, "error");
        assert!(summary.contains("failed to wait for script"));

        // Incomplete capture (e.g. a grandchild still holds the pipe) must be a
        // failure, even with a zero exit and staged events in stdout.
        let incomplete = RunOutcome {
            stdout: r#"{"status":"events","events":[{"type":"ci.failed"}]}"#.to_string(),
            capture_incomplete: true,
            ..base.clone()
        };
        let (_, _, status) = classify_run(&incomplete, 30);
        assert_eq!(status, "error");
    }

    #[test]
    fn a_chatty_script_drains_both_pipes_without_deadlocking() {
        // Write well beyond the 64 KiB OS pipe buffer to both streams while the
        // child is still running. If pipes were only read after exit, the child
        // would block on write and the bounded run would time out.
        let script = "import sys\nfor _ in range(2000):\n    sys.stdout.write('o'*64+'\\n'); sys.stdout.flush(); sys.stderr.write('e'*64+'\\n'); sys.stderr.flush()\n";
        let spawned = Command::new("python")
            .arg("-c")
            .arg(script)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn();
        // Python may not be on PATH on every CI image; the deadlock-free logic
        // is still covered by the pure `classify_run` tests above.
        let Ok(child) = spawned else { return };
        let handle: Arc<Mutex<Option<Child>>> = Arc::new(Mutex::new(Some(child)));
        let outcome = run_child_with_output(handle, Duration::from_secs(20));
        assert!(!outcome.timed_out, "chatty script must not time out");
        assert_eq!(outcome.exit_code, Some(0));
        assert!(!outcome.capture_incomplete);
        // The drain keeps reading past the OS pipe buffer so the child never
        // blocks; this run is well below the retention cap and stays complete.
        assert!(outcome.stdout.len() > 64 * 1024);
        assert!(outcome.stderr.len() > 64 * 1024);
        assert!(!outcome.output_truncated);
    }

    #[test]
    fn cron_matches_intervals_lists_and_ranges() {
        let every_five = CronExpr::parse("*/5 * * * *").unwrap();
        let at = Utc::now();
        if at.minute().is_multiple_of(5) {
            assert!(every_five.matches(&at));
        }
        assert!(CronExpr::parse("0 9 * * 1-5").is_ok());
        assert!(CronExpr::parse("15,45 8-10 * * 0,7").is_ok());
        assert!(CronExpr::parse("bad expr").is_err());
        assert!(CronExpr::parse("* * * *").is_err());
    }

    #[test]
    fn cron_accepts_sunday_seven_in_ranges_steps_and_lists() {
        // A pre-parse `replace('7', "0")` corrupts these into `5-0` / `*/0` /
        // `0`; they must all parse, and a literal 7 must also enable Sunday.
        for expr in ["0 9 * * 5-7", "0 9 * * */7", "0 9 * * 7"] {
            let cron = CronExpr::parse(expr).expect(expr);
            assert!(cron.weekdays[7], "{expr} must enable weekday 7");
            assert!(cron.weekdays[0], "{expr} must merge weekday 7 onto Sunday");
        }
        // `5-7` keeps its ordinary members and does not corrupt the range.
        let range = CronExpr::parse("0 9 * * 5-7").unwrap();
        assert!(range.weekdays[5] && range.weekdays[6]);
        assert!(!range.weekdays[1], "Monday must stay disabled in 5-7");
    }

    #[test]
    fn validates_command_schedule_env_and_webhook() {
        let ok = task("node watch.mjs", Schedule::Interval { interval_secs: 60 });
        assert!(validate_task(&ok).is_ok());
        let mut bad = ok.clone();
        bad.command = "   ".to_string();
        assert!(validate_task(&bad).is_err());
        bad = ok.clone();
        bad.schedule = Schedule::Interval { interval_secs: 1 };
        assert!(validate_task(&bad).is_err());
        bad = ok.clone();
        bad.schedule = Schedule::Cron {
            expr: "nope".to_string(),
        };
        assert!(validate_task(&bad).is_err());
        bad = ok.clone();
        bad.env.insert("BAD=KEY".to_string(), "1".to_string());
        assert!(validate_task(&bad).is_err());
        bad = ok.clone();
        bad.on_event = OnEventAction::Webhook {
            url: "file:///etc/passwd".to_string(),
        };
        assert!(validate_task(&bad).is_err());
    }

    #[test]
    fn notify_is_local_only_without_explicit_channels() {
        // No CueMesh call and no external delivery when no binding is selected:
        // the desktop UI event is the only recipient.
        let result = dispatch_notification(&[json!({ "type": "ci.failed" })], &[]);
        assert!(result.delivered);
        assert_eq!(result.transport, "desktop-local");
        assert!(result.detail.contains("local notification only"));
        assert!(result.detail.contains("ci.failed"));
    }

    #[test]
    fn notify_external_delivery_is_an_explicit_allow_list() {
        // The allow-list is honoured verbatim: an unknown/disabled id must never
        // fan out to the other enabled bindings.
        let action: OnEventAction = serde_json::from_value(json!({
            "kind": "notify",
            "channelIds": ["chosen-binding"]
        }))
        .expect("notify with channelIds must deserialize");
        match action {
            OnEventAction::Notify { channel_ids } => {
                assert_eq!(channel_ids, vec!["chosen-binding".to_string()]);
            }
            other => panic!("expected notify action, got {other:?}"),
        }
        // A bare notify action defaults to local-only (no external channels).
        let bare: OnEventAction =
            serde_json::from_value(json!({ "kind": "notify" })).expect("bare notify must parse");
        assert!(
            matches!(bare, OnEventAction::Notify { ref channel_ids } if channel_ids.is_empty())
        );
        // Variant fields use camelCase end-to-end (frontend sends promptPrefix).
        let agent: OnEventAction = serde_json::from_value(json!({
            "kind": "agent",
            "promptPrefix": "inspect this"
        }))
        .expect("agent with promptPrefix must deserialize");
        assert!(matches!(
            agent,
            OnEventAction::Agent { ref prompt_prefix } if prompt_prefix == "inspect this"
        ));
    }

    #[test]
    fn runtime_state_defaults_to_idle() {
        let state = TaskRuntimeState::default();
        assert_eq!(state.state, "idle");
        assert_eq!(state.total_events, 0);
    }

    #[test]
    fn resolve_program_routes_ps1_through_powershell_without_a_shell() {
        let mut config = task(
            "scripts/watch.ps1 --org dcc-mcp",
            Schedule::Interval { interval_secs: 60 },
        );
        config.command = "scripts/watch.ps1 --org dcc-mcp".to_string();
        let (program, args) = resolve_program(&config).expect("powershell form must resolve");
        if cfg!(windows) {
            assert_eq!(program, "powershell.exe");
            assert!(args.iter().any(|arg| arg == "-File"));
            assert!(args.iter().any(|arg| arg == "scripts/watch.ps1"));
        } else {
            assert_eq!(program, "scripts/watch.ps1");
        }
    }

    #[test]
    fn schedule_round_trips_camel_case_fields_from_the_frontend() {
        // The frontend draft sends `{ kind: 'interval', intervalSecs: 60 }`.
        // Without rename_all_fields the default task fails to deserialize on upsert.
        let interval: Schedule =
            serde_json::from_value(json!({ "kind": "interval", "intervalSecs": 60 }))
                .expect("intervalSecs must deserialize");
        assert_eq!(interval, Schedule::Interval { interval_secs: 60 });
        assert_eq!(
            serde_json::to_value(&interval).unwrap(),
            json!({ "kind": "interval", "intervalSecs": 60 })
        );
        let cron: Schedule = serde_json::from_value(json!({ "kind": "cron", "expr": "* * * * *" }))
            .expect("cron expr must deserialize");
        assert_eq!(
            cron,
            Schedule::Cron {
                expr: "* * * * *".into()
            }
        );
        // A full task config with the default draft schedule must validate.
        let config = serde_json::from_value::<ScriptTaskConfig>(json!({
            "id": "watcher", "name": "Watcher", "command": "node watch.mjs",
            "schedule": { "kind": "interval", "intervalSecs": 60 },
            "timeoutSecs": 120, "singleFlight": true,
            "onEvent": { "kind": "log" }, "enabled": true, "env": {}
        }))
        .expect("default draft task must deserialize");
        assert!(validate_task(&config).is_ok());
    }

    #[test]
    fn silent_status_wins_over_a_stray_events_array() {
        // Every recognized non-events status suppresses residual events; an error
        // is classified as a failure, never routed as a detected change.
        for status in ["no_change", "ok", "needs_verification", "error"] {
            let (events, _) = parse_script_output(
                &format!("{{\"status\":\"{status}\",\"events\":[{{\"type\":\"ci.failed\"}}]}}"),
                "",
            );
            assert!(events.is_empty(), "status {status} must stay silent");
        }
    }

    #[test]
    fn pretty_printed_error_status_is_not_routed_as_ok() {
        // The error check must read the same parsed document as event extraction.
        // A multi-line `status: "error"` object used to evade the line-by-line
        // detector, leaving status `ok` and dispatching its residual events.
        let pretty = "{\n  \"status\": \"error\",\n  \"message\": \"boom\",\n  \"events\": [{ \"type\": \"ci.failed\" }]\n}";
        let base = RunOutcome {
            exit_code: Some(0),
            stdout: pretty.to_string(),
            stderr: String::new(),
            timed_out: false,
            wait_error: None,
            capture_incomplete: false,
            output_truncated: false,
        };
        let (events, summary, status) = classify_run(&base, 30);
        assert_eq!(status, "error");
        assert!(summary.contains("error status"));
        assert!(
            events.is_empty(),
            "a failed run must not carry routable events"
        );
    }

    #[test]
    fn an_error_earlier_in_a_json_stream_still_blocks_routing() {
        // Error detection must not regress for a stream of several documents:
        // an error line followed by a benign one stays a failure so residual
        // events from either line can never be dispatched.
        let streamed = "{\"status\":\"error\",\"message\":\"boom\"}\n{\"status\":\"no_change\"}";
        let base = RunOutcome {
            exit_code: Some(0),
            stdout: streamed.to_string(),
            stderr: String::new(),
            timed_out: false,
            wait_error: None,
            capture_incomplete: false,
            output_truncated: false,
        };
        let (_, _, status) = classify_run(&base, 30);
        assert_eq!(status, "error");
    }

    #[test]
    fn structured_events_are_bounded() {
        let many = (0..MAX_EVENTS_PER_RUN + 20)
            .map(|i| json!({ "type": "evt", "n": i }))
            .collect::<Vec<_>>();
        let payload = json!({ "status": "events", "events": many }).to_string();
        let (events, _) = parse_script_output(&payload, "");
        assert_eq!(events.len(), MAX_EVENTS_PER_RUN);
        let huge = json!({
            "status": "events",
            "events": [{ "type": "evt", "blob": "x".repeat(MAX_EVENT_PAYLOAD_CHARS + 10) }]
        })
        .to_string();
        let (events, _) = parse_script_output(&huge, "");
        assert_eq!(events.len(), 1);
        assert_eq!(events[0]["type"], "script.output.truncated");
    }

    #[test]
    fn output_beyond_the_capture_cap_is_bounded() {
        // Feed more than the cap through a pipe and confirm retention stops at
        // the cap while draining continues (so the writer is never blocked).
        let script = format!(
            "import sys\nsys.stdout.write('x'*{})\nsys.stdout.flush()\n",
            MAX_CAPTURE_BYTES * 2
        );
        let spawned = Command::new("python")
            .arg("-c")
            .arg(script)
            .stdout(Stdio::piped())
            .spawn();
        let Ok(child) = spawned else { return };
        let handle: Arc<Mutex<Option<Child>>> = Arc::new(Mutex::new(Some(child)));
        let outcome = run_child_with_output(handle, Duration::from_secs(20));
        assert_eq!(outcome.exit_code, Some(0));
        assert!(!outcome.capture_incomplete);
        assert_eq!(outcome.stdout.len(), MAX_CAPTURE_BYTES);
        assert!(outcome.output_truncated);
    }

    #[test]
    fn active_runs_reserve_atomically_and_track_children() {
        let mut active = ActiveRuns::default();
        let first = active.reserve("watch", true).expect("first slot");
        assert!(
            active.reserve("watch", true).is_none(),
            "single-flight blocks second"
        );
        assert_eq!(active.count("watch"), 1);
        // A task with single_flight disabled may overlap.
        assert!(active.reserve("parallel", false).is_some());
        assert!(active.reserve("parallel", false).is_some());
        assert_eq!(active.count("parallel"), 2);
        active.release("watch", first);
        assert_eq!(active.count("watch"), 0);
        assert!(
            active.reserve("watch", true).is_some(),
            "slot is reusable after release"
        );
    }
}
