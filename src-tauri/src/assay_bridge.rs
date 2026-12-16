use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const DEFAULT_SUBPROCESS_TIMEOUT: Duration = Duration::from_secs(20);
const PR_PAGINATION_TOTAL_BUDGET: Duration = Duration::from_secs(15);
const PR_PAGINATION_PER_PR_BUDGET: Duration = Duration::from_secs(4);
const PR_PAGINATION_MIN_CALL_BUDGET: Duration = Duration::from_millis(400);

fn run_hidden_with_timeout(
    program: &str,
    args: &[&str],
    timeout: Duration,
) -> Result<String, String> {
    let mut cmd = Command::new(program);
    cmd.args(args).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let mut child = cmd
        .spawn()
        .map_err(|err| format!("failed to spawn {program}: {err}"))?;

    let stdout_handle = child.stdout.take().map(|mut pipe| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = pipe.read_to_end(&mut buf);
            buf
        })
    });
    let stderr_handle = child.stderr.take().map(|mut pipe| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = pipe.read_to_end(&mut buf);
            buf
        })
    });

    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    if let Some(h) = stdout_handle {
                        let _ = h.join();
                    }
                    if let Some(h) = stderr_handle {
                        let _ = h.join();
                    }
                    return Err(format!(
                        "{program} timed out after {}ms",
                        timeout.as_millis()
                    ));
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(err) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("failed waiting on {program}: {err}"));
            }
        }
    };

    let stdout_bytes = stdout_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();
    let stderr_bytes = stderr_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();

    if !status.success() {
        let stderr = String::from_utf8_lossy(&stderr_bytes);
        let stdout = String::from_utf8_lossy(&stdout_bytes);
        return Err(format!(
            "{program} exited with {status}: {} {}",
            stderr.trim(),
            stdout.trim()
        ));
    }
    Ok(String::from_utf8_lossy(&stdout_bytes).into_owned())
}

fn run_hidden(program: &str, args: &[&str]) -> Result<String, String> {
    run_hidden_with_timeout(program, args, DEFAULT_SUBPROCESS_TIMEOUT)
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
}

fn find_assay_bin() -> String {
    if let Ok(explicit) = std::env::var("ASSAY_BIN") {
        if !explicit.trim().is_empty() && Path::new(explicit.trim()).is_file() {
            return explicit.trim().to_string();
        }
    }
    if let Some(home) = home_dir() {
        let cargo_bin =
            home.join(".cargo")
                .join("bin")
                .join(if cfg!(windows) { "assay.exe" } else { "assay" });
        if cargo_bin.is_file() {
            return cargo_bin.to_string_lossy().into_owned();
        }
    }
    "assay".to_string()
}

fn resolve_state_dir() -> Option<PathBuf> {
    if let Ok(dir) = std::env::var("ASSAY_STATE_DIR") {
        let p = PathBuf::from(dir.trim());
        if p.is_dir() {
            return Some(p);
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        for ancestor in cwd.ancestors().take(4) {
            let direct = ancestor.join("state");
            if direct.join("assay-tokens-cache.json").is_file()
                || direct.join("hook-audit.jsonl").is_file()
            {
                return Some(direct);
            }
            let sibling = ancestor.join("dcc-mcp-monica").join("state");
            if sibling.join("assay-tokens-cache.json").is_file()
                || sibling.join("hook-audit.jsonl").is_file()
            {
                return Some(sibling);
            }
        }
    }
    if let Some(home) = home_dir() {
        let cache = home.join(".cache").join("assay");
        if cache.is_dir() {
            return Some(cache);
        }
    }
    None
}

fn resolve_hook_mode_path() -> Option<PathBuf> {
    if let Ok(path) = std::env::var("ASSAY_HOOK_MODE_FILE") {
        let trimmed = path.trim();
        if !trimmed.is_empty() {
            return Some(PathBuf::from(trimmed));
        }
    }
    resolve_state_dir().map(|dir| dir.join("hook-mode.txt"))
}

fn read_hook_mode() -> String {
    if let Some(path) = resolve_hook_mode_path() {
        if let Ok(raw) = std::fs::read_to_string(path) {
            let mode = raw.trim().to_ascii_lowercase();
            if matches!(mode.as_str(), "enforce" | "observe" | "disabled") {
                return mode;
            }
        }
    }
    "observe".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssayHookEvent {
    pub ts: String,
    pub runtime: String,
    pub mode: String,
    pub rule_id: Option<String>,
    pub rule_ids: Vec<String>,
    pub allow: bool,
    pub enforced: bool,
    pub latency_ms: u64,
    pub tool_name: String,
    pub command_head: String,
    pub command_preview: String,
    pub findings_count: usize,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuleCount {
    pub rule_id: String,
    pub count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AssayGuardrailStats {
    pub total_calls: usize,
    pub allowed: usize,
    pub denied: usize,
    pub enforced_denies: usize,
    pub p50_ms: u64,
    pub p95_ms: u64,
    pub self_correction_pct: f64,
    pub est_tokens_saved: u64,
    pub top_rules: Vec<RuleCount>,
    pub recent_events: Vec<AssayHookEvent>,
}

fn load_guardrail_stats(state_dir: Option<&Path>) -> AssayGuardrailStats {
    let audit_path = std::env::var("ASSAY_AUDIT_LOG")
        .ok()
        .map(PathBuf::from)
        .filter(|p| p.is_file())
        .or_else(|| {
            state_dir
                .map(|d| d.join("hook-audit.jsonl"))
                .filter(|p| p.is_file())
        });

    let Some(path) = audit_path else {
        return AssayGuardrailStats {
            total_calls: 0,
            allowed: 0,
            denied: 0,
            enforced_denies: 0,
            p50_ms: 0,
            p95_ms: 0,
            self_correction_pct: 0.0,
            est_tokens_saved: 0,
            top_rules: Vec::new(),
            recent_events: Vec::new(),
        };
    };

    let Ok(raw) = std::fs::read_to_string(&path) else {
        return AssayGuardrailStats {
            total_calls: 0,
            allowed: 0,
            denied: 0,
            enforced_denies: 0,
            p50_ms: 0,
            p95_ms: 0,
            self_correction_pct: 0.0,
            est_tokens_saved: 0,
            top_rules: Vec::new(),
            recent_events: Vec::new(),
        };
    };

    let mut total_calls = 0usize;
    let mut allowed = 0usize;
    let mut denied = 0usize;
    let mut enforced_denies = 0usize;
    let mut latencies: Vec<u64> = Vec::new();
    let mut rule_counts: HashMap<String, usize> = HashMap::new();
    let mut denies_recent: Vec<AssayHookEvent> = Vec::new();
    let mut all_recent: Vec<AssayHookEvent> = Vec::new();
    let mut session_last_denied: HashMap<String, bool> = HashMap::new();
    let mut correction_opportunities = 0usize;
    let mut one_turn_corrections = 0usize;

    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        if !v.is_object() {
            continue;
        }
        total_calls += 1;
        let is_allow = v.get("allow").and_then(Value::as_bool).unwrap_or(true);
        let is_enforced = v.get("enforced").and_then(Value::as_bool).unwrap_or(false);
        let latency = v.get("latency_ms").and_then(Value::as_u64).unwrap_or(0);
        latencies.push(latency);

        let session_key = v
            .get("session_id")
            .and_then(Value::as_str)
            .unwrap_or("default")
            .to_string();

        if is_allow {
            allowed += 1;
            if session_last_denied.remove(&session_key) == Some(true) {
                one_turn_corrections += 1;
            }
        } else {
            denied += 1;
            if is_enforced {
                enforced_denies += 1;
            }
            if !session_last_denied
                .get(&session_key)
                .copied()
                .unwrap_or(false)
            {
                correction_opportunities += 1;
                session_last_denied.insert(session_key, true);
            }
        }

        let mut rule_ids: Vec<String> = v
            .get("rule_ids")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(ToString::to_string)
                    .collect()
            })
            .unwrap_or_default();
        if rule_ids.is_empty() {
            if let Some(single) = v.get("rule_id").and_then(Value::as_str) {
                rule_ids.push(single.to_string());
            } else if let Some(findings) = v.get("findings").and_then(Value::as_array) {
                for f in findings {
                    if let Some(id) = f.get("rule_id").and_then(Value::as_str) {
                        rule_ids.push(id.to_string());
                    }
                }
            }
        }
        if !is_allow {
            for r in &rule_ids {
                *rule_counts.entry(r.clone()).or_insert(0) += 1;
            }
        }

        let event = AssayHookEvent {
            ts: v
                .get("ts")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string(),
            runtime: v
                .get("runtime")
                .and_then(Value::as_str)
                .unwrap_or("agent")
                .to_string(),
            mode: v
                .get("mode")
                .and_then(Value::as_str)
                .unwrap_or("enforce")
                .to_string(),
            rule_id: rule_ids.first().cloned(),
            rule_ids,
            allow: is_allow,
            enforced: is_enforced,
            latency_ms: latency,
            tool_name: v
                .get("tool_name")
                .and_then(Value::as_str)
                .unwrap_or("Bash")
                .to_string(),
            command_head: v
                .get("command_head")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string(),
            command_preview: v
                .get("command_preview")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .chars()
                .take(160)
                .collect(),
            findings_count: v.get("findings_count").and_then(Value::as_u64).unwrap_or(0) as usize,
            message: v
                .get("message")
                .or_else(|| v.get("reason"))
                .and_then(Value::as_str)
                .map(|s| s.chars().take(180).collect()),
        };

        if !is_allow {
            denies_recent.push(event.clone());
            if denies_recent.len() > 24 {
                denies_recent.remove(0);
            }
        }
        all_recent.push(event);
        if all_recent.len() > 18 {
            all_recent.remove(0);
        }
    }

    latencies.sort_unstable();
    let p50_ms = if latencies.is_empty() {
        0
    } else {
        latencies[latencies.len() / 2]
    };
    let p95_ms = if latencies.is_empty() {
        0
    } else {
        latencies[((latencies.len() as f64 * 0.95) as usize).min(latencies.len() - 1)]
    };

    let self_correction_pct = if correction_opportunities > 0 {
        ((one_turn_corrections as f64 / correction_opportunities as f64) * 1000.0).round() / 10.0
    } else {
        100.0
    };

    let mut top_rules: Vec<RuleCount> = rule_counts
        .into_iter()
        .map(|(rule_id, count)| RuleCount { rule_id, count })
        .collect();
    top_rules.sort_by_key(|a| std::cmp::Reverse(a.count));
    top_rules.truncate(8);

    // Combine recent denies (priority) + latest allows, sorted newest first.
    let mut recent_events: Vec<AssayHookEvent> = denies_recent;
    for ev in all_recent.into_iter().rev().take(6) {
        if ev.allow {
            recent_events.push(ev);
        }
    }
    recent_events.sort_by(|a, b| b.ts.cmp(&a.ts));
    recent_events.truncate(20);

    // Conservative rework token estimate (~12,500 tokens saved per enforced mistake caught early).
    let est_tokens_saved = (enforced_denies as u64) * 12_500;

    AssayGuardrailStats {
        total_calls,
        allowed,
        denied,
        enforced_denies,
        p50_ms,
        p95_ms,
        self_correction_pct,
        est_tokens_saved,
        top_rules,
        recent_events,
    }
}

fn is_valid_tokens_summary(v: &Value) -> bool {
    let Some(obj) = v.as_object() else {
        return false;
    };
    let Some(windows) = obj.get("windows").and_then(Value::as_array) else {
        return false;
    };
    if !windows.iter().all(Value::is_object) {
        return false;
    }
    let Some(totals) = obj.get("totals").and_then(Value::as_object) else {
        return false;
    };
    if !totals
        .get("total_tokens")
        .is_some_and(|n| n.as_f64().is_some_and(f64::is_finite))
    {
        return false;
    }
    for key in ["by_plane", "by_runtime", "by_model", "per_task"] {
        if let Some(field) = obj.get(key) {
            if !field.is_null() && !field.is_object() {
                return false;
            }
        }
    }
    true
}

fn load_platform_tokens(assay_bin: &str, state_dir: Option<&Path>) -> Option<Value> {
    if let Some(dir) = state_dir {
        let cache_file = dir.join("assay-tokens-cache.json");
        if cache_file.is_file() {
            if let Ok(out) = run_hidden(
                assay_bin,
                &[
                    "tokens",
                    "summary",
                    "--cache",
                    &cache_file.to_string_lossy(),
                    "--format",
                    "json",
                ],
            ) {
                if let Ok(parsed) = serde_json::from_str::<Value>(&out) {
                    if is_valid_tokens_summary(&parsed) {
                        return Some(parsed);
                    }
                }
            }
        }
        let summary_file = dir.join("tokens-summary.json");
        if summary_file.is_file() {
            if let Ok(raw) = std::fs::read_to_string(&summary_file) {
                if let Ok(parsed) = serde_json::from_str::<Value>(&raw) {
                    if is_valid_tokens_summary(&parsed) {
                        return Some(parsed);
                    }
                }
            }
        }
    }
    None
}

struct CachedValue {
    fetched_at: Instant,
    value: Value,
}

static LOCAL_SCAN_CACHE: OnceLock<Mutex<Option<CachedValue>>> = OnceLock::new();
static PR_STATUS_CACHE: OnceLock<Mutex<Option<CachedValue>>> = OnceLock::new();

fn load_local_scan_tokens(assay_bin: &str, force_refresh: bool) -> Option<Value> {
    let lock = LOCAL_SCAN_CACHE.get_or_init(|| Mutex::new(None));
    if !force_refresh {
        if let Ok(guard) = lock.lock() {
            if let Some(cached) = guard.as_ref() {
                if cached.fetched_at.elapsed() < Duration::from_secs(45) {
                    return Some(cached.value.clone());
                }
            }
        }
    }
    let out = run_hidden(
        assay_bin,
        &["tokens", "scan", "--since", "48h", "--format", "json"],
    )
    .ok()?;
    let parsed = serde_json::from_str::<Value>(&out).ok()?;
    if !is_valid_tokens_summary(&parsed) {
        return None;
    }
    if let Ok(mut guard) = lock.lock() {
        *guard = Some(CachedValue {
            fetched_at: Instant::now(),
            value: parsed.clone(),
        });
    }
    Some(parsed)
}

#[tauri::command]
pub async fn get_assay_telemetry_snapshot(
    include_local_scan: Option<bool>,
    force_refresh: Option<bool>,
) -> Result<Value, String> {
    let include_local = include_local_scan.unwrap_or(true);
    let force = force_refresh.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        let assay_bin = find_assay_bin();
        let assay_version = run_hidden(&assay_bin, &["--version"])
            .ok()
            .map(|s| s.trim().to_string());
        let state_dir = resolve_state_dir();
        let hook_mode = read_hook_mode();
        let platform_tokens = load_platform_tokens(&assay_bin, state_dir.as_deref());
        let local_tokens = if include_local {
            load_local_scan_tokens(&assay_bin, force)
        } else {
            None
        };
        let guardrails = load_guardrail_stats(state_dir.as_deref());
        let watch = state_dir
            .as_deref()
            .map(|d| d.join("latest-watch.json"))
            .filter(|p| p.is_file())
            .and_then(|p| std::fs::read_to_string(p).ok())
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok());

        Ok(json!({
            "generated_at": chrono::Utc::now().to_rfc3339(),
            "assay_cli_available": assay_version.is_some(),
            "assay_version": assay_version,
            "hook_mode": hook_mode,
            "state_dir": state_dir.map(|p| p.to_string_lossy().into_owned()),
            "platform_tokens": platform_tokens,
            "local_tokens": local_tokens,
            "guardrails": guardrails,
            "watch": watch,
        }))
    })
    .await
    .map_err(|err| format!("assay telemetry task failed: {err}"))?
}

#[tauri::command]
pub fn set_assay_hook_mode(mode: String) -> Result<Value, String> {
    let normalized = mode.trim().to_ascii_lowercase();
    if !matches!(normalized.as_str(), "enforce" | "observe" | "disabled") {
        return Err(format!(
            "invalid hook mode '{mode}': expected enforce, observe, or disabled"
        ));
    }
    let path = resolve_hook_mode_path()
        .ok_or_else(|| "unable to locate Assay state directory for hook-mode.txt".to_string())?;
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)
                .map_err(|err| format!("failed to prepare hook mode directory: {err}"))?;
        }
    }
    std::fs::write(&path, format!("{normalized}\n"))
        .map_err(|err| format!("failed to persist hook mode: {err}"))?;
    Ok(json!({
        "ok": true,
        "hook_mode": normalized,
        "path": path.to_string_lossy(),
    }))
}

fn classify_pr_node(node: &Value) -> Value {
    let raw_state = node
        .get("state")
        .and_then(Value::as_str)
        .unwrap_or("OPEN")
        .to_ascii_uppercase();
    let is_draft = node
        .get("isDraft")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let mergeable = node
        .get("mergeable")
        .and_then(Value::as_str)
        .unwrap_or("UNKNOWN")
        .to_string();

    let mut checks_total = 0u64;
    let mut checks_passed = 0u64;
    let mut checks_failed = 0u64;
    let mut checks_pending = 0u64;
    let mut checks_detail: Vec<Value> = Vec::new();

    if let Some(contexts) = node
        .pointer("/commits/nodes/0/commit/statusCheckRollup/contexts/nodes")
        .and_then(Value::as_array)
    {
        for ctx in contexts {
            checks_total += 1;
            let name = ctx
                .get("name")
                .or_else(|| ctx.get("context"))
                .and_then(Value::as_str)
                .unwrap_or("check")
                .to_string();
            let details_url = ctx
                .get("detailsUrl")
                .or_else(|| ctx.get("targetUrl"))
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string();
            let conclusion = ctx
                .get("conclusion")
                .and_then(Value::as_str)
                .or_else(|| ctx.get("state").and_then(Value::as_str))
                .unwrap_or_default()
                .to_ascii_uppercase();
            let status = ctx
                .get("status")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_ascii_uppercase();
            let is_active_status = matches!(
                status.as_str(),
                "IN_PROGRESS" | "QUEUED" | "PENDING" | "WAITING" | "REQUESTED"
            );
            let bucket = if is_active_status {
                checks_pending += 1;
                "pending"
            } else {
                match conclusion.as_str() {
                    "SUCCESS" | "NEUTRAL" | "SKIPPED" => {
                        checks_passed += 1;
                        "passed"
                    }
                    "FAILURE" | "ERROR" | "TIMED_OUT" | "ACTION_REQUIRED" | "STARTUP_FAILURE"
                    | "CANCELLED" => {
                        checks_failed += 1;
                        "failed"
                    }
                    _ => {
                        checks_pending += 1;
                        "pending"
                    }
                }
            };
            checks_detail.push(json!({
                "name": name,
                "bucket": bucket,
                "status": status,
                "conclusion": conclusion,
                "details_url": details_url,
            }));
        }
    }

    let mut reviewers: Vec<Value> = Vec::new();
    let mut seen_reviewers: std::collections::HashSet<String> = std::collections::HashSet::new();
    if let Some(reviews) = node
        .pointer("/latestReviews/nodes")
        .and_then(Value::as_array)
    {
        for rev in reviews {
            if let Some(login) = rev.pointer("/author/login").and_then(Value::as_str) {
                if seen_reviewers.insert(login.to_string()) {
                    reviewers.push(json!({
                        "login": login,
                        "state": rev.get("state").and_then(Value::as_str).unwrap_or("COMMENTED"),
                    }));
                }
            }
        }
    }
    if let Some(reqs) = node
        .pointer("/reviewRequests/nodes")
        .and_then(Value::as_array)
    {
        for req in reqs {
            if let Some(login) = req
                .pointer("/requestedReviewer/login")
                .or_else(|| req.pointer("/requestedReviewer/name"))
                .and_then(Value::as_str)
            {
                if seen_reviewers.insert(login.to_string()) {
                    reviewers.push(json!({
                        "login": login,
                        "state": "PENDING",
                    }));
                }
            }
        }
    }

    let files: Vec<Value> = node
        .pointer("/files/nodes")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|f| {
                    json!({
                        "path": f.get("path").and_then(Value::as_str).unwrap_or_default(),
                        "additions": f.get("additions").and_then(Value::as_u64).unwrap_or(0),
                        "deletions": f.get("deletions").and_then(Value::as_u64).unwrap_or(0),
                        "change_type": f.get("changeType").and_then(Value::as_str).unwrap_or("MODIFIED"),
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    let unresolved_threads = node
        .pointer("/reviewThreads/nodes")
        .and_then(Value::as_array)
        .map(|threads| {
            threads
                .iter()
                .filter(|t| !t.get("isResolved").and_then(Value::as_bool).unwrap_or(true))
                .count()
        })
        .unwrap_or(0);

    let threads_incomplete = node
        .pointer("/reviewThreads/pageInfo/hasNextPage")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let checks_incomplete = node
        .pointer("/commits/nodes/0/commit/statusCheckRollup/contexts/pageInfo/hasNextPage")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let rollup_state = node
        .pointer("/commits/nodes/0/commit/statusCheckRollup/state")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_ascii_uppercase();

    let normalized_state = if raw_state == "MERGED" {
        "merged"
    } else if raw_state == "CLOSED" {
        "closed"
    } else if is_draft {
        "draft"
    } else if mergeable == "CONFLICTING" {
        "conflicting"
    } else if checks_failed > 0
        || (checks_incomplete && matches!(rollup_state.as_str(), "FAILURE" | "ERROR"))
    {
        "ci_failed"
    } else if unresolved_threads > 0 {
        "needs_thread_fix"
    } else if checks_pending > 0 || checks_incomplete {
        "ci_running"
    } else if threads_incomplete {
        "needs_thread_fix"
    } else {
        "open_ready"
    };

    let repo = node
        .pointer("/repository/nameWithOwner")
        .and_then(Value::as_str)
        .unwrap_or("unknown/repo")
        .to_string();
    let org = repo.split('/').next().unwrap_or("org").to_string();
    let number = node.get("number").and_then(Value::as_u64).unwrap_or(0);
    let ci_summary = if raw_state == "MERGED" {
        if checks_total > 0 {
            format!("{checks_passed}/{checks_total} passed · merged")
        } else {
            "Merged to default branch".to_string()
        }
    } else if checks_failed > 0 {
        format!("{checks_failed} failed / {checks_total} checks")
    } else if checks_incomplete {
        format!("{checks_passed}/{checks_total}+ checks (incomplete)")
    } else if checks_pending > 0 {
        format!("{checks_pending} running / {checks_total} checks")
    } else if threads_incomplete {
        format!("{checks_passed}/{checks_total} checks green · review threads incomplete")
    } else if checks_total > 0 {
        format!("{checks_passed}/{checks_total} checks green")
    } else {
        "No CI checks reported".to_string()
    };

    json!({
        "id": format!("{repo}#{number}"),
        "repo": repo,
        "org": org,
        "number": number,
        "title": node.get("title").and_then(Value::as_str).unwrap_or_default(),
        "url": node.get("url").and_then(Value::as_str).unwrap_or_default(),
        "author": node.pointer("/author/login").and_then(Value::as_str).unwrap_or("bot"),
        "head_ref": node.get("headRefName").and_then(Value::as_str).unwrap_or_default(),
        "base_ref": node.get("baseRefName").and_then(Value::as_str).unwrap_or("main"),
        "body": node.get("body").and_then(Value::as_str).unwrap_or_default().chars().take(6000).collect::<String>(),
        "state": normalized_state,
        "raw_state": raw_state,
        "is_draft": is_draft,
        "checks_passed": checks_passed,
        "checks_total": checks_total,
        "checks_failed": checks_failed,
        "checks_pending": checks_pending,
        "checks_incomplete": checks_incomplete,
        "threads_incomplete": threads_incomplete,
        "checks": checks_detail,
        "reviewers": reviewers,
        "files": files,
        "changed_files": node.get("changedFiles").and_then(Value::as_u64).unwrap_or(0),
        "unresolved_threads": unresolved_threads,
        "mergeable": mergeable,
        "updated_at": node.get("updatedAt").and_then(Value::as_str).unwrap_or_default(),
        "merged_at": node.get("mergedAt").and_then(Value::as_str),
        "additions": node.get("additions").and_then(Value::as_u64).unwrap_or(0),
        "deletions": node.get("deletions").and_then(Value::as_u64).unwrap_or(0),
        "ci_summary": ci_summary,
    })
}

fn hydrate_open_pr_pages(node: &mut Value, overall_deadline: Instant) {
    let raw_state = node
        .get("state")
        .and_then(Value::as_str)
        .unwrap_or("OPEN")
        .to_ascii_uppercase();
    if raw_state != "OPEN" {
        return;
    }
    let Some(repo) = node
        .pointer("/repository/nameWithOwner")
        .and_then(Value::as_str)
        .map(ToString::to_string)
    else {
        return;
    };
    let Some((owner, name)) = repo.split_once('/') else {
        return;
    };
    let Some(number) = node.get("number").and_then(Value::as_u64) else {
        return;
    };

    let pr_deadline = overall_deadline.min(Instant::now() + PR_PAGINATION_PER_PR_BUDGET);

    // Paginate remaining reviewThreads pages (up to 5 extra pages within budget)
    let mut thread_cursor = if node
        .pointer("/reviewThreads/pageInfo/hasNextPage")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        node.pointer("/reviewThreads/pageInfo/endCursor")
            .and_then(Value::as_str)
            .map(ToString::to_string)
    } else {
        None
    };

    const THREAD_PAGE_QUERY: &str = r#"
query($owner: String!, $name: String!, $number: Int!, $after: String!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { isResolved }
      }
    }
  }
}
"#;

    for _ in 0..5 {
        let Some(cursor) = thread_cursor.take() else {
            break;
        };
        let remaining = pr_deadline.saturating_duration_since(Instant::now());
        if remaining < PR_PAGINATION_MIN_CALL_BUDGET {
            break;
        }
        let Ok(raw) = run_hidden_with_timeout(
            "gh",
            &[
                "api",
                "graphql",
                "-f",
                &format!("query={THREAD_PAGE_QUERY}"),
                "-f",
                &format!("owner={owner}"),
                "-f",
                &format!("name={name}"),
                "-F",
                &format!("number={number}"),
                "-f",
                &format!("after={cursor}"),
            ],
            remaining,
        ) else {
            break;
        };
        let Ok(parsed) = serde_json::from_str::<Value>(&raw) else {
            break;
        };
        let Some(page) = parsed.pointer("/data/repository/pullRequest/reviewThreads") else {
            break;
        };
        if let (Some(target), Some(extra)) = (
            node.pointer_mut("/reviewThreads/nodes")
                .and_then(Value::as_array_mut),
            page.get("nodes").and_then(Value::as_array),
        ) {
            target.extend(extra.iter().cloned());
        }
        let has_next = page
            .pointer("/pageInfo/hasNextPage")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if let Some(pi) = node.pointer_mut("/reviewThreads/pageInfo") {
            *pi = page
                .get("pageInfo")
                .cloned()
                .unwrap_or_else(|| json!({ "hasNextPage": false }));
        }
        if has_next {
            thread_cursor = page
                .pointer("/pageInfo/endCursor")
                .and_then(Value::as_str)
                .map(ToString::to_string);
        }
    }

    // Paginate remaining statusCheckRollup contexts pages (up to 5 extra pages within budget)
    let mut check_cursor = if node
        .pointer("/commits/nodes/0/commit/statusCheckRollup/contexts/pageInfo/hasNextPage")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        node.pointer("/commits/nodes/0/commit/statusCheckRollup/contexts/pageInfo/endCursor")
            .and_then(Value::as_str)
            .map(ToString::to_string)
    } else {
        None
    };

    const CHECK_PAGE_QUERY: &str = r#"
query($owner: String!, $name: String!, $number: Int!, $after: String!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      commits(last: 1) {
        nodes {
          commit {
            statusCheckRollup {
              contexts(first: 100, after: $after) {
                pageInfo { hasNextPage endCursor }
                nodes {
                  ... on CheckRun { name conclusion status detailsUrl }
                  ... on StatusContext { context state targetUrl }
                }
              }
            }
          }
        }
      }
    }
  }
}
"#;

    for _ in 0..5 {
        let Some(cursor) = check_cursor.take() else {
            break;
        };
        let remaining = pr_deadline.saturating_duration_since(Instant::now());
        if remaining < PR_PAGINATION_MIN_CALL_BUDGET {
            break;
        }
        let Ok(raw) = run_hidden_with_timeout(
            "gh",
            &[
                "api",
                "graphql",
                "-f",
                &format!("query={CHECK_PAGE_QUERY}"),
                "-f",
                &format!("owner={owner}"),
                "-f",
                &format!("name={name}"),
                "-F",
                &format!("number={number}"),
                "-f",
                &format!("after={cursor}"),
            ],
            remaining,
        ) else {
            break;
        };
        let Ok(parsed) = serde_json::from_str::<Value>(&raw) else {
            break;
        };
        let Some(page) = parsed.pointer(
            "/data/repository/pullRequest/commits/nodes/0/commit/statusCheckRollup/contexts",
        ) else {
            break;
        };
        if let (Some(target), Some(extra)) = (
            node.pointer_mut("/commits/nodes/0/commit/statusCheckRollup/contexts/nodes")
                .and_then(Value::as_array_mut),
            page.get("nodes").and_then(Value::as_array),
        ) {
            target.extend(extra.iter().cloned());
        }
        let has_next = page
            .pointer("/pageInfo/hasNextPage")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if let Some(pi) =
            node.pointer_mut("/commits/nodes/0/commit/statusCheckRollup/contexts/pageInfo")
        {
            *pi = page
                .get("pageInfo")
                .cloned()
                .unwrap_or_else(|| json!({ "hasNextPage": false }));
        }
        if has_next {
            check_cursor = page
                .pointer("/pageInfo/endCursor")
                .and_then(Value::as_str)
                .map(ToString::to_string);
        }
    }
}

fn fetch_live_prs_via_gh(orgs: &[String]) -> Result<Value, String> {
    let org_query = orgs
        .iter()
        .map(|o| format!("org:{o}"))
        .collect::<Vec<_>>()
        .join(" ");
    let open_q = format!("is:pr is:open archived:false {org_query} sort:updated-desc");
    let merged_q = format!("is:pr is:merged archived:false {org_query} sort:updated-desc");

    let graphql = r#"
query($openQ: String!, $mergedQ: String!) {
  openPrs: search(query: $openQ, type: ISSUE, first: 14) {
    nodes {
      ... on PullRequest {
        number
        title
        body
        url
        state
        isDraft
        mergeable
        headRefName
        baseRefName
        updatedAt
        mergedAt
        additions
        deletions
        changedFiles
        author { login }
        repository { nameWithOwner }
        latestReviews(first: 8) { nodes { state author { login } } }
        reviewRequests(first: 6) { nodes { requestedReviewer { ... on User { login } ... on Team { name } } } }
        files(first: 25) { nodes { path additions deletions changeType } }
        reviewThreads(first: 100) {
          pageInfo { hasNextPage endCursor }
          nodes { isResolved }
        }
        commits(last: 1) {
          nodes {
            commit {
              statusCheckRollup {
                state
                contexts(first: 100) {
                  pageInfo { hasNextPage endCursor }
                  nodes {
                    ... on CheckRun { name conclusion status detailsUrl }
                    ... on StatusContext { context state targetUrl }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
  mergedPrs: search(query: $mergedQ, type: ISSUE, first: 10) {
    nodes {
      ... on PullRequest {
        number
        title
        body
        url
        state
        isDraft
        mergeable
        headRefName
        baseRefName
        updatedAt
        mergedAt
        additions
        deletions
        changedFiles
        author { login }
        repository { nameWithOwner }
        latestReviews(first: 8) { nodes { state author { login } } }
        reviewRequests(first: 6) { nodes { requestedReviewer { ... on User { login } ... on Team { name } } } }
        files(first: 25) { nodes { path additions deletions changeType } }
        reviewThreads(first: 10) { nodes { isResolved } }
        commits(last: 1) {
          nodes {
            commit {
              statusCheckRollup {
                contexts(first: 20) {
                  nodes {
                    ... on CheckRun { name conclusion status detailsUrl }
                    ... on StatusContext { context state targetUrl }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}
"#;

    let raw = run_hidden(
        "gh",
        &[
            "api",
            "graphql",
            "-f",
            &format!("query={graphql}"),
            "-f",
            &format!("openQ={open_q}"),
            "-f",
            &format!("mergedQ={merged_q}"),
        ],
    )?;
    let parsed: Value =
        serde_json::from_str(&raw).map_err(|err| format!("invalid gh graphql json: {err}"))?;

    let mut items: Vec<Value> = Vec::new();
    let pagination_deadline = Instant::now() + PR_PAGINATION_TOTAL_BUDGET;
    for path in ["/data/openPrs/nodes", "/data/mergedPrs/nodes"] {
        if let Some(nodes) = parsed.pointer(path).and_then(Value::as_array) {
            for node in nodes {
                if node.get("number").is_some() {
                    let mut hydrated = node.clone();
                    if path == "/data/openPrs/nodes"
                        && pagination_deadline.saturating_duration_since(Instant::now())
                            >= PR_PAGINATION_MIN_CALL_BUDGET
                    {
                        hydrate_open_pr_pages(&mut hydrated, pagination_deadline);
                    }
                    items.push(classify_pr_node(&hydrated));
                }
            }
        }
    }
    items.sort_by(|a, b| {
        let ta = a.get("updated_at").and_then(Value::as_str).unwrap_or("");
        let tb = b.get("updated_at").and_then(Value::as_str).unwrap_or("");
        tb.cmp(ta)
    });

    Ok(json!({
        "generated_at": chrono::Utc::now().to_rfc3339(),
        "source": "github-live",
        "orgs": orgs,
        "items": items,
    }))
}

#[tauri::command]
pub async fn get_live_pr_statuses(
    orgs: Option<Vec<String>>,
    force_refresh: Option<bool>,
) -> Result<Value, String> {
    let force = force_refresh.unwrap_or(false);
    let target_orgs = orgs.filter(|v| !v.is_empty()).unwrap_or_else(|| {
        std::env::var("ASSAY_PR_ORGS")
            .ok()
            .map(|raw| {
                raw.split(',')
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect()
            })
            .filter(|v: &Vec<String>| !v.is_empty())
            .unwrap_or_else(|| {
                vec![
                    "dcc-mcp".to_string(),
                    "try-auroraview".to_string(),
                    "vx-org".to_string(),
                ]
            })
    });

    tauri::async_runtime::spawn_blocking(move || {
        let lock = PR_STATUS_CACHE.get_or_init(|| Mutex::new(None));
        if !force {
            if let Ok(guard) = lock.lock() {
                if let Some(cached) = guard.as_ref() {
                    if cached.fetched_at.elapsed() < Duration::from_secs(45) {
                        return Ok(cached.value.clone());
                    }
                }
            }
        }
        let payload = fetch_live_prs_via_gh(&target_orgs)?;
        if let Ok(mut guard) = lock.lock() {
            *guard = Some(CachedValue {
                fetched_at: Instant::now(),
                value: payload.clone(),
            });
        }
        Ok(payload)
    })
    .await
    .map_err(|err| format!("live pr status task failed: {err}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_tokens_summary_contract() {
        assert!(!is_valid_tokens_summary(&json!({ "windows": {} })));
        assert!(!is_valid_tokens_summary(&json!({
            "windows": [],
            "totals": {}
        })));
        assert!(!is_valid_tokens_summary(&json!({
            "windows": ["bad"],
            "totals": { "total_tokens": 100 }
        })));
        assert!(is_valid_tokens_summary(&json!({
            "windows": [{ "bucket": "T-1", "total_tokens": 100 }],
            "totals": { "total_tokens": 100 },
            "by_runtime": {}
        })));
    }

    #[test]
    fn classify_pr_never_counts_cancelled_or_stale_as_passed() {
        let pr = json!({
            "number": 42,
            "state": "OPEN",
            "isDraft": false,
            "mergeable": "MERGEABLE",
            "repository": { "nameWithOwner": "dcc-mcp/dcc-mcp-desktop" },
            "reviewThreads": { "pageInfo": { "hasNextPage": false }, "nodes": [] },
            "commits": {
                "nodes": [{
                    "commit": {
                        "statusCheckRollup": {
                            "state": "FAILURE",
                            "contexts": {
                                "pageInfo": { "hasNextPage": false },
                                "nodes": [
                                    { "name": "ci", "status": "COMPLETED", "conclusion": "CANCELLED" },
                                    { "name": "lint", "status": "COMPLETED", "conclusion": "STALE" },
                                    { "name": "unit", "status": "COMPLETED", "conclusion": "SUCCESS" }
                                ]
                            }
                        }
                    }
                }]
            }
        });
        let out = classify_pr_node(&pr);
        assert_eq!(out["checks_passed"], 1);
        assert_eq!(out["checks_failed"], 1);
        assert_eq!(out["checks_pending"], 1);
        assert_eq!(out["state"], "ci_failed");
    }

    #[test]
    fn classify_pr_refuses_open_ready_when_pages_are_incomplete() {
        let incomplete_threads = json!({
            "number": 82,
            "state": "OPEN",
            "isDraft": false,
            "mergeable": "MERGEABLE",
            "repository": { "nameWithOwner": "dcc-mcp/dcc-mcp-desktop" },
            "reviewThreads": {
                "pageInfo": { "hasNextPage": true },
                "nodes": [{ "isResolved": true }]
            },
            "commits": {
                "nodes": [{
                    "commit": {
                        "statusCheckRollup": {
                            "state": "SUCCESS",
                            "contexts": {
                                "pageInfo": { "hasNextPage": false },
                                "nodes": [
                                    { "name": "ci", "status": "COMPLETED", "conclusion": "SUCCESS" }
                                ]
                            }
                        }
                    }
                }]
            }
        });
        assert_ne!(classify_pr_node(&incomplete_threads)["state"], "open_ready");

        let incomplete_checks = json!({
            "number": 83,
            "state": "OPEN",
            "isDraft": false,
            "mergeable": "MERGEABLE",
            "repository": { "nameWithOwner": "dcc-mcp/dcc-mcp-desktop" },
            "reviewThreads": { "pageInfo": { "hasNextPage": false }, "nodes": [] },
            "commits": {
                "nodes": [{
                    "commit": {
                        "statusCheckRollup": {
                            "state": "PENDING",
                            "contexts": {
                                "pageInfo": { "hasNextPage": true },
                                "nodes": [
                                    { "name": "ci", "status": "COMPLETED", "conclusion": "SUCCESS" }
                                ]
                            }
                        }
                    }
                }]
            }
        });
        assert_ne!(classify_pr_node(&incomplete_checks)["state"], "open_ready");

        let complete_green = json!({
            "number": 84,
            "state": "OPEN",
            "isDraft": false,
            "mergeable": "MERGEABLE",
            "repository": { "nameWithOwner": "dcc-mcp/dcc-mcp-desktop" },
            "reviewThreads": {
                "pageInfo": { "hasNextPage": false },
                "nodes": [{ "isResolved": true }]
            },
            "commits": {
                "nodes": [{
                    "commit": {
                        "statusCheckRollup": {
                            "state": "SUCCESS",
                            "contexts": {
                                "pageInfo": { "hasNextPage": false },
                                "nodes": [
                                    { "name": "ci", "status": "COMPLETED", "conclusion": "SUCCESS" },
                                    { "name": "opt", "status": "COMPLETED", "conclusion": "SKIPPED" }
                                ]
                            }
                        }
                    }
                }]
            }
        });
        assert_eq!(classify_pr_node(&complete_green)["state"], "open_ready");
    }
}
