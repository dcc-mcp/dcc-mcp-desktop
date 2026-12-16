use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LiveExternalSessionSummary {
    pub id: String,
    pub source: String,
    pub external_id: String,
    pub title: String,
    pub preview: String,
    pub project_dir: Option<String>,
    pub space_name: Option<String>,
    pub git_branch: Option<String>,
    pub updated_at: String,
    pub updated_epoch: u64,
    pub message_count: usize,
    pub file_path: String,
    pub resume_command: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LiveExternalMessage {
    pub id: String,
    pub role: String,
    pub text: String,
    pub timestamp: Option<String>,
    pub model: Option<String>,
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
}

fn file_mtime_epoch(path: &Path) -> u64 {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn epoch_to_iso(secs: u64) -> String {
    chrono::DateTime::from_timestamp(secs as i64, 0)
        .map(|dt| dt.to_rfc3339())
        .unwrap_or_default()
}

fn folder_basename(p: &str) -> String {
    let trimmed = p.trim().trim_end_matches(['/', '\\']);
    trimmed
        .rsplit(['/', '\\'])
        .next()
        .filter(|s| !s.is_empty())
        .unwrap_or(trimmed)
        .to_string()
}

fn clean_title(raw: &str, max_chars: usize) -> String {
    let single: String = raw
        .replace('\r', " ")
        .replace('\n', " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let trimmed = single.trim();
    if trimmed.chars().count() <= max_chars {
        trimmed.to_string()
    } else {
        let head: String = trimmed.chars().take(max_chars).collect();
        format!("{head}…")
    }
}

fn extract_user_request_block(content: &str) -> String {
    if let Some(start) = content.find("<USER_REQUEST>") {
        let after = &content[start + "<USER_REQUEST>".len()..];
        if let Some(end) = after.find("</USER_REQUEST>") {
            return after[..end].trim().to_string();
        }
        return after.trim().to_string();
    }
    content.trim().to_string()
}

fn is_boilerplate_message(text: &str) -> bool {
    let t = text.trim();
    if t.is_empty() {
        return true;
    }
    t.starts_with("<app-context>")
        || t.starts_with("<developer_instructions>")
        || t.starts_with("<environment_context>")
        || t.starts_with("<INSTRUCTIONS>")
        || t.starts_with("# AGENTS.md")
        || t.starts_with("The following is a <SYSTEM_MESSAGE>")
        || t.starts_with("<CONTEXT_SUMMARY>")
}

fn strip_system_reminders(raw: &str) -> String {
    let mut cur = raw.to_string();
    loop {
        let Some(start) = cur.find("<system-reminder") else {
            break;
        };
        if let Some(end_rel) = cur[start..].find("</system-reminder>") {
            let end = start + end_rel + "</system-reminder>".len();
            cur.replace_range(start..end, "");
        } else {
            cur.truncate(start);
            break;
        }
    }
    cur.trim().to_string()
}

fn extract_text_from_content_val(val: &Value) -> String {
    if let Some(s) = val.as_str() {
        return strip_system_reminders(s);
    }
    if let Some(arr) = val.as_array() {
        let mut parts: Vec<String> = Vec::new();
        for item in arr {
            let kind = item.get("type").and_then(Value::as_str).unwrap_or("");
            if matches!(kind, "text" | "input_text" | "output_text") {
                if let Some(t) = item.get("text").and_then(Value::as_str) {
                    let cleaned = strip_system_reminders(t);
                    if !cleaned.is_empty() {
                        parts.push(cleaned);
                    }
                }
            }
        }
        return parts.join("\n\n");
    }
    String::new()
}

fn parse_buddy_jsonl_file(
    path: &Path,
    source: &str,
    load_messages: bool,
) -> Option<(LiveExternalSessionSummary, Vec<LiveExternalMessage>)> {
    let raw = read_bounded_jsonl(path, load_messages)?;
    let mtime = file_mtime_epoch(path);
    let mut session_id = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(source)
        .to_string();
    let mut cwd: Option<String> = None;
    let mut title = String::new();
    let mut preview = String::new();
    let mut messages: Vec<LiveExternalMessage> = Vec::new();
    let mut msg_count = 0usize;

    for (idx, line) in raw.lines().enumerate() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        let kind = v.get("type").and_then(Value::as_str).unwrap_or("");
        if kind == "session-meta" {
            if let Some(sid) = v.get("sessionId").and_then(Value::as_str) {
                if !sid.is_empty() {
                    session_id = sid.to_string();
                }
            }
        } else if kind == "file-history-snapshot" && cwd.is_none() {
            cwd = v
                .get("cwd")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string);
        } else if kind == "message" {
            let role = v.get("role").and_then(Value::as_str).unwrap_or("");
            if role != "user" && role != "assistant" {
                continue;
            }
            let Some(content_val) = v.get("content") else {
                continue;
            };
            let text = extract_text_from_content_val(content_val);
            if is_boilerplate_message(&text) {
                continue;
            }
            msg_count += 1;
            if role == "user" && title.is_empty() {
                title = clean_title(&text, 52);
            }
            preview = clean_title(&text, 96);
            if load_messages {
                messages.push(LiveExternalMessage {
                    id: format!("{source}-{idx}"),
                    role: role.to_string(),
                    text,
                    timestamp: v
                        .get("timestamp")
                        .and_then(|t| t.as_str().map(ToString::to_string)),
                    model: None,
                });
            }
        }
    }
    if msg_count == 0 || title.is_empty() {
        return None;
    }
    let space_name = cwd.as_deref().map(folder_basename);
    Some((
        LiveExternalSessionSummary {
            id: format!("ext:{source}:{session_id}"),
            source: source.to_string(),
            external_id: session_id.clone(),
            title,
            preview,
            project_dir: cwd,
            space_name,
            git_branch: None,
            updated_at: epoch_to_iso(mtime),
            updated_epoch: mtime,
            message_count: msg_count,
            file_path: path.to_string_lossy().into_owned(),
            resume_command: Some(format!("codebuddy --resume {session_id}")),
        },
        messages,
    ))
}

fn read_bounded_jsonl(path: &Path, load_messages: bool) -> Option<String> {
    let meta = fs::metadata(path).ok()?;
    let size = meta.len();
    let max_whole: u64 = if load_messages {
        3 * 1024 * 1024
    } else {
        256 * 1024
    };
    if size <= max_whole {
        return fs::read_to_string(path).ok();
    }
    let head_len: usize = if load_messages { 96 * 1024 } else { 192 * 1024 };
    let tail_len: u64 = if load_messages {
        3 * 1024 * 1024
    } else {
        64 * 1024
    };
    let mut file = File::open(path).ok()?;
    let mut head_buf = vec![0u8; head_len.min(size as usize)];
    let h_read = file.read(&mut head_buf).ok()?;
    head_buf.truncate(h_read);
    let mut head_str = String::from_utf8_lossy(&head_buf).into_owned();
    if let Some(last_nl) = head_str.rfind('\n') {
        head_str.truncate(last_nl);
    }

    let tail_offset = size.saturating_sub(tail_len);
    file.seek(SeekFrom::Start(tail_offset)).ok()?;
    let mut tail_buf = Vec::with_capacity((size - tail_offset) as usize);
    file.read_to_end(&mut tail_buf).ok()?;
    let mut tail_str = String::from_utf8_lossy(&tail_buf).into_owned();
    if let Some(first_nl) = tail_str.find('\n') {
        tail_str = tail_str[first_nl + 1..].to_string();
    }
    Some(format!("{head_str}\n{tail_str}"))
}

fn parse_claude_file(
    path: &Path,
    load_messages: bool,
) -> Option<(LiveExternalSessionSummary, Vec<LiveExternalMessage>)> {
    let raw = read_bounded_jsonl(path, load_messages)?;
    let mtime = file_mtime_epoch(path);
    let mut session_id = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("claude")
        .to_string();
    let mut cwd: Option<String> = None;
    let mut git_branch: Option<String> = None;
    let mut title = String::new();
    let mut preview = String::new();
    let mut messages: Vec<LiveExternalMessage> = Vec::new();
    let mut msg_count = 0usize;

    for (idx, line) in raw.lines().enumerate() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        if let Some(sid) = v.get("sessionId").and_then(Value::as_str) {
            if !sid.is_empty() {
                session_id = sid.to_string();
            }
        }
        if cwd.is_none() {
            cwd = v
                .get("cwd")
                .or_else(|| v.pointer("/attachment/snapshot/workingDirectory"))
                .and_then(Value::as_str)
                .map(ToString::to_string);
        }
        if git_branch.is_none() {
            git_branch = v
                .get("gitBranch")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string);
        }

        let kind = v.get("type").and_then(Value::as_str).unwrap_or("");
        if kind == "user" || kind == "assistant" {
            let Some(content_val) = v.pointer("/message/content") else {
                continue;
            };
            let text = extract_text_from_content_val(content_val);
            if is_boilerplate_message(&text) {
                continue;
            }
            msg_count += 1;
            if kind == "user" && title.is_empty() {
                title = clean_title(&text, 52);
            }
            preview = clean_title(&text, 96);
            if load_messages {
                messages.push(LiveExternalMessage {
                    id: format!("claude-{idx}"),
                    role: kind.to_string(),
                    text,
                    timestamp: v
                        .get("timestamp")
                        .and_then(Value::as_str)
                        .map(ToString::to_string),
                    model: v
                        .pointer("/message/model")
                        .and_then(Value::as_str)
                        .map(ToString::to_string),
                });
            }
        }
    }

    if msg_count == 0 || title.is_empty() {
        return None;
    }

    let space_name = cwd.as_deref().map(folder_basename);
    let summary = LiveExternalSessionSummary {
        id: format!("ext:claude:{session_id}"),
        source: "claude".to_string(),
        external_id: session_id.clone(),
        title,
        preview,
        project_dir: cwd,
        space_name,
        git_branch,
        updated_at: epoch_to_iso(mtime),
        updated_epoch: mtime,
        message_count: msg_count,
        file_path: path.to_string_lossy().into_owned(),
        resume_command: Some(format!("claude --resume {session_id}")),
    };
    Some((summary, messages))
}

fn load_codex_index(codex_root: &Path) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let idx_path = codex_root.join("session_index.jsonl");
    if let Ok(raw) = fs::read_to_string(idx_path) {
        for line in raw.lines() {
            if let Ok(v) = serde_json::from_str::<Value>(line) {
                if let (Some(id), Some(name)) = (
                    v.get("id").and_then(Value::as_str),
                    v.get("thread_name").and_then(Value::as_str),
                ) {
                    if !name.trim().is_empty() {
                        map.insert(id.to_string(), name.trim().to_string());
                    }
                }
            }
        }
    }
    map
}

fn parse_codex_file(
    path: &Path,
    index_titles: &HashMap<String, String>,
    load_messages: bool,
) -> Option<(LiveExternalSessionSummary, Vec<LiveExternalMessage>)> {
    let raw = read_bounded_jsonl(path, load_messages)?;
    let mtime = file_mtime_epoch(path);
    let mut session_id = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("codex")
        .to_string();
    let mut cwd: Option<String> = None;
    let mut git_branch: Option<String> = None;
    let mut title = String::new();
    let mut preview = String::new();
    let mut messages: Vec<LiveExternalMessage> = Vec::new();
    let mut msg_count = 0usize;

    for (idx, line) in raw.lines().enumerate() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        let kind = v.get("type").and_then(Value::as_str).unwrap_or("");
        if kind == "session_meta" {
            if let Some(sid) = v
                .pointer("/payload/session_id")
                .or_else(|| v.pointer("/payload/id"))
                .and_then(Value::as_str)
            {
                session_id = sid.to_string();
            }
            if cwd.is_none() {
                cwd = v
                    .pointer("/payload/cwd")
                    .and_then(Value::as_str)
                    .map(ToString::to_string);
            }
            if git_branch.is_none() {
                git_branch = v
                    .pointer("/payload/git/branch")
                    .and_then(Value::as_str)
                    .map(ToString::to_string);
            }
        } else if kind == "response_item" {
            let ptype = v
                .pointer("/payload/type")
                .and_then(Value::as_str)
                .unwrap_or("");
            if ptype != "message" {
                continue;
            }
            let role = v
                .pointer("/payload/role")
                .and_then(Value::as_str)
                .unwrap_or("");
            if role != "user" && role != "assistant" {
                continue;
            }
            let Some(content_val) = v.pointer("/payload/content") else {
                continue;
            };
            let text = extract_text_from_content_val(content_val);
            if is_boilerplate_message(&text) {
                continue;
            }
            msg_count += 1;
            if role == "user" && title.is_empty() {
                title = clean_title(&text, 52);
            }
            preview = clean_title(&text, 96);
            if load_messages {
                messages.push(LiveExternalMessage {
                    id: format!("codex-{idx}"),
                    role: role.to_string(),
                    text,
                    timestamp: v
                        .get("timestamp")
                        .and_then(Value::as_str)
                        .map(ToString::to_string),
                    model: None,
                });
            }
        }
    }

    if let Some(indexed) = index_titles.get(&session_id) {
        title = clean_title(indexed, 52);
    }

    if msg_count == 0 || title.is_empty() {
        return None;
    }

    let space_name = cwd.as_deref().map(folder_basename);
    let summary = LiveExternalSessionSummary {
        id: format!("ext:codex:{session_id}"),
        source: "codex".to_string(),
        external_id: session_id.clone(),
        title,
        preview,
        project_dir: cwd,
        space_name,
        git_branch,
        updated_at: epoch_to_iso(mtime),
        updated_epoch: mtime,
        message_count: msg_count,
        file_path: path.to_string_lossy().into_owned(),
        resume_command: Some(format!("codex resume {session_id}")),
    };
    Some((summary, messages))
}

fn parse_antigravity_file(
    path: &Path,
    conv_id: &str,
    load_messages: bool,
) -> Option<(LiveExternalSessionSummary, Vec<LiveExternalMessage>)> {
    let raw = read_bounded_jsonl(path, load_messages)?;
    let mtime = file_mtime_epoch(path);
    let mut title = String::new();
    let mut preview = String::new();
    let mut messages: Vec<LiveExternalMessage> = Vec::new();
    let mut msg_count = 0usize;

    for (idx, line) in raw.lines().enumerate() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        let kind = v.get("type").and_then(Value::as_str).unwrap_or("");
        if kind == "USER_INPUT" {
            let content = v.get("content").and_then(Value::as_str).unwrap_or("");
            let cleaned = extract_user_request_block(content);
            if is_boilerplate_message(&cleaned) {
                continue;
            }
            msg_count += 1;
            if title.is_empty() {
                title = clean_title(&cleaned, 52);
            }
            preview = clean_title(&cleaned, 96);
            if load_messages {
                messages.push(LiveExternalMessage {
                    id: format!("agy-{idx}"),
                    role: "user".to_string(),
                    text: cleaned,
                    timestamp: v
                        .get("created_at")
                        .and_then(Value::as_str)
                        .map(ToString::to_string),
                    model: None,
                });
            }
        } else if kind == "PLANNER_RESPONSE" {
            let Some(content) = v.get("content").and_then(Value::as_str) else {
                continue;
            };
            let trimmed_reply = content.trim();
            if trimmed_reply.is_empty() {
                continue;
            }
            msg_count += 1;
            preview = clean_title(trimmed_reply, 96);
            if load_messages {
                messages.push(LiveExternalMessage {
                    id: format!("agy-{idx}"),
                    role: "assistant".to_string(),
                    text: trimmed_reply.to_string(),
                    timestamp: v
                        .get("created_at")
                        .and_then(Value::as_str)
                        .map(ToString::to_string),
                    model: v
                        .get("model")
                        .and_then(Value::as_str)
                        .map(ToString::to_string),
                });
            }
        }
    }

    if msg_count == 0 || title.is_empty() {
        return None;
    }

    let summary = LiveExternalSessionSummary {
        id: format!("ext:antigravity:{conv_id}"),
        source: "antigravity".to_string(),
        external_id: conv_id.to_string(),
        title,
        preview,
        project_dir: None,
        space_name: None,
        git_branch: None,
        updated_at: epoch_to_iso(mtime),
        updated_epoch: mtime,
        message_count: msg_count,
        file_path: path.to_string_lossy().into_owned(),
        resume_command: None,
    };
    Some((summary, messages))
}

fn collect_recent_jsonl(root: &Path, max_depth: usize, out: &mut Vec<(u64, PathBuf)>) {
    if max_depth == 0 || !root.is_dir() {
        return;
    }
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_dir() {
            collect_recent_jsonl(&p, max_depth - 1, out);
        } else if p.extension().and_then(|e| e.to_str()) == Some("jsonl") {
            out.push((file_mtime_epoch(&p), p));
        }
    }
}

#[tauri::command]
pub async fn list_live_external_sessions(limit: Option<usize>) -> Result<Value, String> {
    let max_items = limit.unwrap_or(24).clamp(6, 60);
    tauri::async_runtime::spawn_blocking(move || {
        let Some(home) = home_dir() else {
            return Ok(json!({ "sessions": [], "counts": {} }));
        };
        let mut sessions: Vec<LiveExternalSessionSummary> = Vec::new();
        let per_source_scan = (max_items / 2).max(12);

        // 1. Claude Code
        let claude_root = home.join(".claude").join("projects");
        let mut claude_files = Vec::new();
        collect_recent_jsonl(&claude_root, 3, &mut claude_files);
        claude_files.sort_by(|a, b| b.0.cmp(&a.0));
        let mut claude_ok = 0usize;
        for (_, p) in claude_files.into_iter().take(per_source_scan * 2) {
            if let Some((s, _)) = parse_claude_file(&p, false) {
                sessions.push(s);
                claude_ok += 1;
                if claude_ok >= per_source_scan {
                    break;
                }
            }
        }

        // 2. Codex App / CLI
        let codex_root = home.join(".codex");
        let codex_index = load_codex_index(&codex_root);
        let mut codex_files = Vec::new();
        collect_recent_jsonl(&codex_root.join("sessions"), 4, &mut codex_files);
        codex_files.sort_by(|a, b| b.0.cmp(&a.0));
        let mut codex_ok = 0usize;
        for (_, p) in codex_files.into_iter().take(per_source_scan * 2) {
            if let Some((s, _)) = parse_codex_file(&p, &codex_index, false) {
                sessions.push(s);
                codex_ok += 1;
                if codex_ok >= per_source_scan {
                    break;
                }
            }
        }

        // 3. Antigravity
        let agy_root = home.join(".gemini").join("antigravity").join("brain");
        if let Ok(entries) = fs::read_dir(&agy_root) {
            let mut agy_files: Vec<(u64, String, PathBuf)> = Vec::new();
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_dir() {
                    let transcript = p
                        .join(".system_generated")
                        .join("logs")
                        .join("transcript.jsonl");
                    if transcript.is_file() {
                        let id = entry.file_name().to_string_lossy().into_owned();
                        agy_files.push((file_mtime_epoch(&transcript), id, transcript));
                    }
                }
            }
            agy_files.sort_by(|a, b| b.0.cmp(&a.0));
            let mut agy_ok = 0usize;
            for (_, conv_id, p) in agy_files.into_iter().take(per_source_scan * 2) {
                if let Some((s, _)) = parse_antigravity_file(&p, &conv_id, false) {
                    sessions.push(s);
                    agy_ok += 1;
                    if agy_ok >= per_source_scan {
                        break;
                    }
                }
            }
        }

        // 4. CodeBuddy (`~/.codebuddy/projects`) & 5. WorkBuddy (`~/.workbuddy/projects`)
        for (source, dotdir) in [("codebuddy", ".codebuddy"), ("workbuddy", ".workbuddy")] {
            let mut buddy_files = Vec::new();
            collect_recent_jsonl(&home.join(dotdir).join("projects"), 3, &mut buddy_files);
            buddy_files.sort_by(|a, b| b.0.cmp(&a.0));
            let mut ok = 0usize;
            for (_, p) in buddy_files.into_iter().take(per_source_scan * 3) {
                if let Some((s, _)) = parse_buddy_jsonl_file(&p, source, false) {
                    sessions.push(s);
                    ok += 1;
                    if ok >= per_source_scan {
                        break;
                    }
                }
            }
        }

        sessions.sort_by(|a, b| b.updated_epoch.cmp(&a.updated_epoch));
        sessions.truncate(max_items);

        let mut counts: HashMap<String, usize> = HashMap::new();
        for s in &sessions {
            *counts.entry(s.source.clone()).or_insert(0) += 1;
        }

        Ok(json!({
            "generated_at": chrono::Utc::now().to_rfc3339(),
            "sessions": sessions,
            "counts": counts,
        }))
    })
    .await
    .map_err(|err| format!("list external sessions failed: {err}"))?
}

#[tauri::command]
pub async fn read_live_external_session(
    source: String,
    external_id: String,
    file_path: String,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = PathBuf::from(&file_path);
        if !path.is_file() {
            return Err("external session file not found".to_string());
        }
        let parsed = match source.as_str() {
            "claude" | "claude-code" => parse_claude_file(&path, true),
            "codex" => {
                let codex_root = home_dir().map(|h| h.join(".codex")).unwrap_or_default();
                let index = load_codex_index(&codex_root);
                parse_codex_file(&path, &index, true)
            }
            "antigravity" => parse_antigravity_file(&path, &external_id, true),
            "codebuddy" => parse_buddy_jsonl_file(&path, "codebuddy", true),
            "workbuddy" => parse_buddy_jsonl_file(&path, "workbuddy", true),
            _ => return Err(format!("unsupported source: {source}")),
        };
        let Some((summary, mut messages)) = parsed else {
            return Err("failed to parse external session".to_string());
        };
        if messages.len() > 80 {
            messages = messages.split_off(messages.len() - 80);
        }
        Ok(json!({
            "session": summary,
            "messages": messages,
        }))
    })
    .await
    .map_err(|err| format!("read external session failed: {err}"))?
}

fn discover_local_repos() -> Vec<(String, PathBuf)> {
    let mut out = Vec::new();
    let mut roots: Vec<PathBuf> = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        if let Some(parent) = cwd.parent() {
            roots.push(parent.to_path_buf());
        }
    }
    if let Ok(extra) = std::env::var("DCC_WORKSPACE_ROOTS") {
        for r in extra.split(';').filter(|s| !s.trim().is_empty()) {
            roots.push(PathBuf::from(r.trim()));
        }
    }
    for candidate in [
        "f:\\github",
        "G:\\PycharmProjects\\github",
        "P:\\monica\\repos",
    ] {
        let p = PathBuf::from(candidate);
        if p.is_dir() {
            roots.push(p);
        }
    }
    let mut seen = std::collections::HashSet::new();
    for root in roots {
        if let Ok(entries) = fs::read_dir(&root) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_dir() && p.join(".git").exists() {
                    let name = entry.file_name().to_string_lossy().into_owned();
                    let low = name.to_ascii_lowercase();
                    if seen.insert(low) {
                        out.push((name, p));
                    }
                }
            }
        }
    }
    out
}

fn read_git_branch(repo: &Path) -> Option<String> {
    let git_entry = repo.join(".git");
    let head_path = if git_entry.is_dir() {
        git_entry.join("HEAD")
    } else if git_entry.is_file() {
        let txt = fs::read_to_string(&git_entry).ok()?;
        let dir = txt.trim().strip_prefix("gitdir:")?.trim();
        let resolved = if Path::new(dir).is_absolute() {
            PathBuf::from(dir)
        } else {
            repo.join(dir)
        };
        resolved.join("HEAD")
    } else {
        return None;
    };
    let head = fs::read_to_string(head_path).ok()?;
    Some(
        head.trim()
            .strip_prefix("ref: refs/heads/")
            .unwrap_or(head.trim())
            .chars()
            .take(40)
            .collect(),
    )
}

#[tauri::command]
pub async fn resolve_workspace_context(
    prompt: String,
    recent_paths: Option<Vec<String>>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let text = prompt.trim();
        if text.len() < 3 {
            return Ok(json!({ "matched": false }));
        }
        let low = text.to_ascii_lowercase();
        let mut candidates: Vec<(String, PathBuf)> = Vec::new();
        if let Some(recent) = recent_paths {
            for r in recent {
                let p = PathBuf::from(&r);
                if p.is_dir() {
                    candidates.push((folder_basename(&r), p));
                }
            }
        }
        candidates.extend(discover_local_repos());

        // Sort longest repo name first so `dcc-mcp-desktop` beats `dcc-mcp`
        candidates.sort_by(|a, b| b.0.len().cmp(&a.0.len()));

        for (name, path) in candidates {
            let nlow = name.to_ascii_lowercase();
            if nlow.len() < 3 {
                continue;
            }
            if low.contains(&nlow) {
                let branch = read_git_branch(&path);
                return Ok(json!({
                    "matched": true,
                    "project_dir": path.to_string_lossy(),
                    "space_name": name,
                    "git_branch": branch,
                    "confidence": 0.92,
                    "reason": format!("自动识别到本机空间 {}", name),
                }));
            }
        }

        Ok(json!({ "matched": false }))
    })
    .await
    .map_err(|err| format!("resolve context failed: {err}"))?
}
