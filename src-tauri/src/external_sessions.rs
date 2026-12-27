use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Wry};

const EXTERNAL_SESSION_SYNC_EVENT: &str = "external-session://sync-progress";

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
    #[serde(default)]
    pub can_native_resume: bool,
    #[serde(default = "default_fork_only_mode")]
    pub native_resume_mode: String,
    pub resume_command: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_nickname: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_role: Option<String>,
    #[serde(default)]
    pub is_subagent: bool,
}

fn default_fork_only_mode() -> String {
    "fork_only".to_string()
}

fn provider_supports_native_resume(canon: &str) -> bool {
    matches!(canon, "codex" | "claude-code")
}

fn provider_native_resume_mode(canon: &str) -> &'static str {
    match canon {
        "codex" => "acp_thread_resume",
        "claude-code" => "cli_resume",
        "antigravity" => "child_conversation",
        _ => "fork_only",
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LiveExternalImage {
    pub src: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alt: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LiveExternalMessage {
    pub id: String,
    pub role: String,
    pub text: String,
    pub timestamp: Option<String>,
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub images: Vec<LiveExternalImage>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tools: Vec<String>,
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

fn strip_xml_blocks(cur: &mut String, open_prefix: &str, close_tag: &str) {
    loop {
        let lower = cur.to_ascii_lowercase();
        let Some(start) = lower.find(open_prefix) else {
            break;
        };
        if let Some(end_rel) = lower[start..].find(close_tag) {
            let end = start + end_rel + close_tag.len();
            cur.replace_range(start..end, "");
        } else {
            cur.truncate(start);
            break;
        }
    }
}

fn strip_wrapper_tags(raw: &str) -> String {
    let mut cur = raw.to_string();
    strip_xml_blocks(&mut cur, "<system-reminder", "</system-reminder>");
    strip_xml_blocks(&mut cur, "<attached_files", "</attached_files>");
    strip_xml_blocks(&mut cur, "<system_instruction", "</system_instruction>");
    strip_xml_blocks(&mut cur, "<ide_opened_file", "</ide_opened_file>");
    for tag in [
        "<user_query>",
        "</user_query>",
        "<USER_QUERY>",
        "</USER_QUERY>",
        "<USER_REQUEST>",
        "</USER_REQUEST>",
        "<user_request>",
        "</user_request>",
    ] {
        if cur.contains(tag) {
            cur = cur.replace(tag, "");
        }
    }
    cur.trim().to_string()
}

fn clean_title(raw: &str, max_chars: usize) -> String {
    let stripped = strip_wrapper_tags(raw);
    let single: String = stripped
        .replace(['\r', '\n'], " ")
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
    strip_wrapper_tags(raw)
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

fn is_valid_image_data_url(trimmed: &str) -> bool {
    let Some(comma) = trimmed.find(',') else {
        return false;
    };
    let meta = trimmed[..comma].to_ascii_lowercase();
    let payload = trimmed[comma + 1..].trim();
    if !meta.ends_with(";base64") || payload.is_empty() || !payload.len().is_multiple_of(4) {
        return false;
    }
    if !payload
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='))
    {
        return false;
    }
    if meta.starts_with("data:image/png;") {
        payload.starts_with("iVBORw0KGgo")
    } else if meta.starts_with("data:image/jpeg;") || meta.starts_with("data:image/jpg;") {
        payload.starts_with("/9j/")
    } else if meta.starts_with("data:image/webp;") {
        if payload.len() < 16 {
            return false;
        }
        use base64::Engine as _;
        let Ok(header) = base64::engine::general_purpose::STANDARD.decode(&payload[..16]) else {
            return false;
        };
        header.len() >= 12 && &header[..4] == b"RIFF" && &header[8..12] == b"WEBP"
    } else if meta.starts_with("data:image/gif;") {
        payload.starts_with("R0lGOD")
    } else {
        false
    }
}

fn is_safe_image_src(src: &str) -> bool {
    let trimmed = src.trim();
    if trimmed.is_empty() || trimmed.len() > 2_000_000 {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("data:image/") {
        return is_valid_image_data_url(trimmed);
    }
    lower.starts_with("https://") || lower.starts_with("http://") || lower.starts_with("file://")
}

fn extract_images_from_content_val(val: &Value) -> Vec<LiveExternalImage> {
    let mut out: Vec<LiveExternalImage> = Vec::new();
    let Some(arr) = val.as_array() else {
        return out;
    };
    for item in arr {
        if out.len() >= 8 {
            break;
        }
        let kind = item.get("type").and_then(Value::as_str).unwrap_or("");
        if matches!(kind, "input_image" | "image" | "image_url") {
            let direct_url = item
                .get("image_url")
                .and_then(|u| u.as_str().or_else(|| u.get("url").and_then(Value::as_str)))
                .or_else(|| item.get("url").and_then(Value::as_str))
                .or_else(|| item.pointer("/source/url").and_then(Value::as_str));
            if let Some(url) = direct_url {
                if is_safe_image_src(url) {
                    out.push(LiveExternalImage {
                        src: url.trim().to_string(),
                        alt: item
                            .get("alt")
                            .and_then(Value::as_str)
                            .map(ToString::to_string),
                    });
                    continue;
                }
            }
            if let (Some(media_type), Some(data)) = (
                item.pointer("/source/media_type").and_then(Value::as_str),
                item.pointer("/source/data").and_then(Value::as_str),
            ) {
                if media_type.starts_with("image/") && data.len() <= 1_800_000 {
                    let candidate = format!("data:{media_type};base64,{data}");
                    if is_valid_image_data_url(&candidate) {
                        out.push(LiveExternalImage {
                            src: candidate,
                            alt: None,
                        });
                    }
                }
            }
        }
    }
    out
}

fn extract_tools_from_content_val(val: &Value) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let Some(arr) = val.as_array() else {
        return out;
    };
    for item in arr {
        let kind = item.get("type").and_then(Value::as_str).unwrap_or("");
        if matches!(kind, "tool_use" | "function_call" | "custom_tool_call") {
            if let Some(name) = item.get("name").and_then(Value::as_str) {
                let clean = name.trim();
                if !clean.is_empty() && out.len() < 24 {
                    out.push(clean.to_string());
                }
            }
        }
    }
    out
}

fn is_safe_path_segment(segment: &str) -> bool {
    !segment.is_empty() && segment != "." && segment != ".." && !segment.contains(['/', '\\', '\0'])
}

fn parse_buddy_jsonl_from_file(
    file: &mut File,
    path: &Path,
    mtime: u64,
    source: &str,
    load_messages: bool,
) -> Option<(LiveExternalSessionSummary, Vec<LiveExternalMessage>)> {
    let raw = read_bounded_jsonl_from_file(file, load_messages)?;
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
        if !v.is_object() {
            continue;
        }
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
            let images = if load_messages {
                extract_images_from_content_val(content_val)
            } else {
                Vec::new()
            };
            if is_boilerplate_message(&text) && images.is_empty() {
                continue;
            }
            msg_count += 1;
            if role == "user" && title.is_empty() && !text.is_empty() {
                title = clean_title(&text, 52);
            }
            if !text.is_empty() {
                preview = clean_title(&text, 96);
            }
            if load_messages {
                messages.push(LiveExternalMessage {
                    id: format!("{source}-{idx}"),
                    role: role.to_string(),
                    text,
                    timestamp: v
                        .get("timestamp")
                        .and_then(|t| t.as_str().map(ToString::to_string)),
                    model: None,
                    images,
                    tools: extract_tools_from_content_val(content_val),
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
            can_native_resume: false,
            native_resume_mode: "fork_only".to_string(),
            resume_command: None,
            parent_session_id: None,
            agent_nickname: None,
            agent_role: None,
            is_subagent: false,
        },
        messages,
    ))
}

fn read_bounded_jsonl_from_file(file: &mut File, load_messages: bool) -> Option<String> {
    let meta = file.metadata().ok()?;
    if !meta.is_file() {
        return None;
    }
    file.seek(SeekFrom::Start(0)).ok()?;
    let size = meta.len();
    let max_whole: u64 = if load_messages {
        3 * 1024 * 1024
    } else {
        256 * 1024
    };
    if size <= max_whole {
        let mut buf = Vec::with_capacity(size as usize);
        (&*file).take(max_whole).read_to_end(&mut buf).ok()?;
        return Some(String::from_utf8_lossy(&buf).into_owned());
    }
    // Keep detail head window at least as large as listing head window (192 KiB)
    // so any listed session can always parse its opening user turn.
    let head_len: usize = 192 * 1024;
    let tail_len: u64 = if load_messages {
        3 * 1024 * 1024
    } else {
        64 * 1024
    };
    let head_cap = head_len.min(size as usize);
    let mut head_buf = Vec::with_capacity(head_cap);
    (&*file)
        .take(head_cap as u64)
        .read_to_end(&mut head_buf)
        .ok()?;
    let mut head_str = String::from_utf8_lossy(&head_buf).into_owned();
    if let Some(last_nl) = head_str.rfind('\n') {
        head_str.truncate(last_nl);
    }

    let tail_offset = size.saturating_sub(tail_len);
    file.seek(SeekFrom::Start(tail_offset)).ok()?;
    let mut tail_buf = Vec::with_capacity((size - tail_offset).min(tail_len) as usize);
    (&*file).take(tail_len).read_to_end(&mut tail_buf).ok()?;
    let mut tail_str = String::from_utf8_lossy(&tail_buf).into_owned();
    if let Some(first_nl) = tail_str.find('\n') {
        tail_str = tail_str[first_nl + 1..].to_string();
    }
    Some(format!("{head_str}\n{tail_str}"))
}

fn parse_claude_from_file(
    file: &mut File,
    path: &Path,
    mtime: u64,
    load_messages: bool,
) -> Option<(LiveExternalSessionSummary, Vec<LiveExternalMessage>)> {
    let raw = read_bounded_jsonl_from_file(file, load_messages)?;
    let mut session_id = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("claude")
        .to_string();
    let mut cwd: Option<String> = None;
    let mut git_branch: Option<String> = None;
    let mut parent_session_id: Option<String> = None;
    let mut is_subagent = false;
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
        if !v.is_object() {
            continue;
        }
        if let Some(sid) = v.get("sessionId").and_then(Value::as_str) {
            if !sid.is_empty() {
                session_id = sid.to_string();
            }
        }
        if parent_session_id.is_none() {
            if let Some(pid) = v.get("parentSessionId").and_then(Value::as_str) {
                if !pid.is_empty() && pid != session_id {
                    parent_session_id = Some(pid.to_string());
                    is_subagent = true;
                }
            }
        }
        if v.get("isSidechain").and_then(Value::as_bool) == Some(true) {
            is_subagent = true;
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
            let images = if load_messages {
                extract_images_from_content_val(content_val)
            } else {
                Vec::new()
            };
            let tools = if load_messages {
                extract_tools_from_content_val(content_val)
            } else {
                Vec::new()
            };
            if is_boilerplate_message(&text) && images.is_empty() {
                continue;
            }
            msg_count += 1;
            if kind == "user" && title.is_empty() && !text.is_empty() {
                title = clean_title(&text, 52);
            }
            if !text.is_empty() {
                preview = clean_title(&text, 96);
            }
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
                    images,
                    tools,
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
        can_native_resume: true,
        native_resume_mode: "cli_resume".to_string(),
        resume_command: Some(format!("claude --resume {session_id}")),
        parent_session_id,
        agent_nickname: None,
        agent_role: None,
        is_subagent,
    };
    Some((summary, messages))
}

fn load_codex_index(codex_root: &Path) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let idx_path = codex_root.join("session_index.jsonl");
    if let Ok(raw) = fs::read_to_string(idx_path) {
        for line in raw.lines() {
            if let Ok(v) = serde_json::from_str::<Value>(line) {
                if !v.is_object() {
                    continue;
                }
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

fn parse_codex_from_file(
    file: &mut File,
    path: &Path,
    mtime: u64,
    index_titles: &HashMap<String, String>,
    load_messages: bool,
) -> Option<(LiveExternalSessionSummary, Vec<LiveExternalMessage>)> {
    let raw = read_bounded_jsonl_from_file(file, load_messages)?;
    let mut session_id = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("codex")
        .to_string();
    let mut cwd: Option<String> = None;
    let mut git_branch: Option<String> = None;
    let mut parent_session_id: Option<String> = None;
    let mut agent_nickname: Option<String> = None;
    let mut agent_role: Option<String> = None;
    let mut is_subagent = false;
    let mut title = String::new();
    let mut preview = String::new();
    let mut messages: Vec<LiveExternalMessage> = Vec::new();
    let mut pending_tools: Vec<String> = Vec::new();
    let mut msg_count = 0usize;

    for (idx, line) in raw.lines().enumerate() {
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
            if parent_session_id.is_none() {
                parent_session_id = v
                    .pointer("/payload/parent_thread_id")
                    .or_else(|| v.pointer("/payload/source/subagent/thread_spawn/parent_thread_id"))
                    .or_else(|| v.pointer("/payload/forked_from_id"))
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty() && *s != session_id)
                    .map(ToString::to_string);
            }
            if agent_nickname.is_none() {
                agent_nickname = v
                    .pointer("/payload/agent_nickname")
                    .or_else(|| v.pointer("/payload/source/subagent/thread_spawn/agent_nickname"))
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                    .map(|s| s.trim().to_string());
            }
            if agent_role.is_none() {
                agent_role = v
                    .pointer("/payload/agent_role")
                    .or_else(|| v.pointer("/payload/source/subagent/thread_spawn/agent_role"))
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                    .map(|s| s.trim().to_string());
            }
            if parent_session_id.is_some() || v.pointer("/payload/source/subagent").is_some() {
                is_subagent = true;
            }
        } else if kind == "response_item" {
            let ptype = v
                .pointer("/payload/type")
                .and_then(Value::as_str)
                .unwrap_or("");
            if matches!(ptype, "function_call" | "custom_tool_call") {
                if load_messages {
                    if let Some(name) = v.pointer("/payload/name").and_then(Value::as_str) {
                        if !name.trim().is_empty() && pending_tools.len() < 24 {
                            pending_tools.push(name.trim().to_string());
                        }
                    }
                }
                continue;
            }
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
            let images = if load_messages {
                extract_images_from_content_val(content_val)
            } else {
                Vec::new()
            };
            if is_boilerplate_message(&text) && images.is_empty() {
                continue;
            }
            msg_count += 1;
            if role == "user" && title.is_empty() && !text.is_empty() {
                title = clean_title(&text, 52);
            }
            if !text.is_empty() {
                preview = clean_title(&text, 96);
            }
            if load_messages {
                let msg_tools = if role == "assistant" {
                    std::mem::take(&mut pending_tools)
                } else {
                    pending_tools.clear();
                    Vec::new()
                };
                messages.push(LiveExternalMessage {
                    id: format!("codex-{idx}"),
                    role: role.to_string(),
                    text,
                    timestamp: v
                        .get("timestamp")
                        .and_then(Value::as_str)
                        .map(ToString::to_string),
                    model: None,
                    images,
                    tools: msg_tools,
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
        can_native_resume: true,
        native_resume_mode: "acp_thread_resume".to_string(),
        resume_command: Some(format!("codex resume {session_id}")),
        parent_session_id,
        agent_nickname,
        agent_role,
        is_subagent,
    };
    Some((summary, messages))
}

fn parse_antigravity_from_file(
    file: &mut File,
    path: &Path,
    mtime: u64,
    conv_id: &str,
    load_messages: bool,
) -> Option<(LiveExternalSessionSummary, Vec<LiveExternalMessage>)> {
    let raw = read_bounded_jsonl_from_file(file, load_messages)?;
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
        if !v.is_object() {
            continue;
        }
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
                let mut imgs = Vec::new();
                if let Some(media) = v.get("media").and_then(Value::as_array) {
                    for m in media {
                        if let Some(uri) = m.get("uri").and_then(Value::as_str) {
                            if is_safe_image_src(uri) {
                                imgs.push(LiveExternalImage {
                                    src: uri.to_string(),
                                    alt: None,
                                });
                            }
                        }
                    }
                }
                messages.push(LiveExternalMessage {
                    id: format!("agy-{idx}"),
                    role: "user".to_string(),
                    text: cleaned,
                    timestamp: v
                        .get("created_at")
                        .and_then(Value::as_str)
                        .map(ToString::to_string),
                    model: None,
                    images: imgs,
                    tools: Vec::new(),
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
                let mut tools = Vec::new();
                if let Some(tcs) = v.get("tool_calls").and_then(Value::as_array) {
                    for tc in tcs {
                        if let Some(name) = tc.get("name").and_then(Value::as_str) {
                            if !name.trim().is_empty() && tools.len() < 24 {
                                tools.push(name.trim().to_string());
                            }
                        }
                    }
                }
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
                    images: Vec::new(),
                    tools,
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
        can_native_resume: false,
        native_resume_mode: "child_conversation".to_string(),
        resume_command: None,
        parent_session_id: None,
        agent_nickname: None,
        agent_role: None,
        is_subagent: false,
    };
    Some((summary, messages))
}

fn canonical_provider_source(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "claude" | "claude-code" => Some("claude-code"),
        "codex" | "openai-codex" => Some("codex"),
        "antigravity" | "agy" => Some("antigravity"),
        "codebuddy" | "codebuddy-code" => Some("codebuddy"),
        "workbuddy" | "workbuddy-code" => Some("workbuddy"),
        "openmausbot" | "mausbot" => Some("openmausbot"),
        _ => None,
    }
}

fn provider_root(home: &Path, canon: &str) -> Option<PathBuf> {
    match canon {
        "claude-code" => Some(home.join(".claude").join("projects")),
        "codex" => Some(home.join(".codex").join("sessions")),
        "antigravity" => Some(home.join(".gemini").join("antigravity").join("brain")),
        "codebuddy" => Some(home.join(".codebuddy").join("projects")),
        "workbuddy" => Some(home.join(".workbuddy").join("projects")),
        "openmausbot" => Some(home.join(".openmausbot")),
        _ => None,
    }
}

fn open_confined_regular_file(candidate: &Path, root: &Path) -> Option<(File, PathBuf, u64)> {
    let root_canon = fs::canonicalize(root).ok()?;
    let file_canon = fs::canonicalize(candidate).ok()?;
    if !file_canon.starts_with(&root_canon) {
        return None;
    }
    if file_canon.extension().and_then(|e| e.to_str()) != Some("jsonl") {
        return None;
    }
    let pre_meta = fs::symlink_metadata(&file_canon).ok()?;
    if !pre_meta.is_file() {
        return None;
    }

    let mut opts = fs::OpenOptions::new();
    opts.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // FILE_FLAG_OPEN_REPARSE_POINT prevents transparently following a swapped final reparse point.
        const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
        opts.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }

    let file = opts.open(&file_canon).ok()?;
    let fd_meta = file.metadata().ok()?;
    if !fd_meta.is_file() {
        return None;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        if (fd_meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
            return None;
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if pre_meta.dev() != fd_meta.dev() || pre_meta.ino() != fd_meta.ino() {
            return None;
        }
    }
    if fs::canonicalize(&file_canon).ok().as_ref() != Some(&file_canon) {
        return None;
    }
    let mtime = fd_meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    Some((file, file_canon, mtime))
}

fn parse_openmausbot_row(
    db_path: &Path,
    mtime: u64,
    thread_id: String,
    owner_kind: Option<String>,
    record_raw: Option<String>,
) -> Option<LiveExternalSessionSummary> {
    let rec: Value = serde_json::from_str(record_raw.as_deref().unwrap_or("{}")).ok()?;
    if !rec.is_object() {
        return None;
    }
    let fallback_title = format!(
        "Bot Thread {}",
        thread_id.chars().take(8).collect::<String>()
    );
    let title = clean_title(
        rec.get("title")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&fallback_title),
        56,
    );
    let raw_ts = rec
        .get("updatedAt")
        .or_else(|| rec.get("createdAt"))
        .and_then(|v| {
            v.as_u64()
                .or_else(|| v.as_f64().map(|f| f.max(0.0) as u64))
                .or_else(|| v.as_str().and_then(|s| s.parse::<u64>().ok()))
        })
        .unwrap_or(0);
    let epoch_sec = if raw_ts > 10_000_000_000 {
        raw_ts / 1000
    } else if raw_ts > 0 {
        raw_ts
    } else {
        mtime
    };
    let owner = owner_kind
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("bot");
    Some(LiveExternalSessionSummary {
        id: format!("ext:openmausbot:{thread_id}"),
        source: "openmausbot".to_string(),
        external_id: thread_id,
        title: title.clone(),
        preview: format!("{owner} · {title}"),
        project_dir: None,
        space_name: None,
        git_branch: None,
        updated_at: epoch_to_iso(epoch_sec),
        updated_epoch: epoch_sec,
        message_count: 1,
        file_path: db_path.to_string_lossy().into_owned(),
        can_native_resume: false,
        native_resume_mode: "fork_only".to_string(),
        resume_command: None,
        parent_session_id: None,
        agent_nickname: None,
        agent_role: None,
        is_subagent: false,
    })
}

fn list_openmausbot_sessions_from_db(
    db_path: &Path,
    limit: usize,
) -> Vec<LiveExternalSessionSummary> {
    if !db_path.is_file() {
        return Vec::new();
    }
    let mtime = file_mtime_epoch(db_path);
    let flags =
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let Ok(conn) = rusqlite::Connection::open_with_flags(db_path, flags) else {
        return Vec::new();
    };
    let Ok(mut stmt) = conn
        .prepare("SELECT thread_id, owner_kind, record FROM threads ORDER BY rowid DESC LIMIT ?1")
    else {
        return Vec::new();
    };
    let Ok(rows) = stmt.query_map([limit as i64], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, Option<String>>(1)?,
            row.get::<_, Option<String>>(2)?,
        ))
    }) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for row in rows.flatten() {
        if let Some(summary) = parse_openmausbot_row(db_path, mtime, row.0, row.1, row.2) {
            out.push(summary);
        }
    }
    out
}

fn read_openmausbot_session_from_db(
    db_path: &Path,
    external_id: &str,
) -> Result<(LiveExternalSessionSummary, Vec<LiveExternalMessage>), String> {
    if !db_path.is_file() {
        return Err("openmausbot registry.db not found".to_string());
    }
    let mtime = file_mtime_epoch(db_path);
    let flags =
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = rusqlite::Connection::open_with_flags(db_path, flags)
        .map_err(|err| format!("failed to open openmausbot registry.db: {err}"))?;
    let mut stmt = conn
        .prepare("SELECT thread_id, owner_kind, record FROM threads WHERE thread_id = ?1 LIMIT 1")
        .map_err(|err| format!("failed to query openmausbot threads: {err}"))?;
    let row: Option<(String, Option<String>, Option<String>)> = stmt
        .query_row([external_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Option<String>>(1)?,
                r.get::<_, Option<String>>(2)?,
            ))
        })
        .ok();
    let Some((tid, owner, rec)) = row else {
        return Err("openmausbot session not found".to_string());
    };
    let Some(summary) = parse_openmausbot_row(db_path, mtime, tid, owner, rec) else {
        return Err("failed to parse openmausbot session record".to_string());
    };
    let msg = LiveExternalMessage {
        id: format!("openmausbot-meta-{external_id}"),
        role: "assistant".to_string(),
        text: format!(
            "OpenMausBot 线程：**{}**\n\n（只读索引自本地 `registry.db`，支持跨端分叉继续或通过 `@` 引用到主对话。）",
            summary.title
        ),
        timestamp: Some(summary.updated_at.clone()),
        model: Some("openmausbot".to_string()),
        images: Vec::new(),
        tools: Vec::new(),
    };
    Ok((summary, vec![msg]))
}

fn collect_recent_jsonl_in_root(
    dir: &Path,
    root_canon: &Path,
    max_depth: usize,
    out: &mut Vec<(u64, PathBuf)>,
) {
    if max_depth == 0 || !dir.is_dir() {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        // Never traverse symlinks during discovery so directories/files outside the root are ignored.
        if ft.is_symlink() {
            continue;
        }
        let p = entry.path();
        if ft.is_dir() {
            if let Ok(canon_dir) = fs::canonicalize(&p) {
                if canon_dir.starts_with(root_canon) {
                    collect_recent_jsonl_in_root(&canon_dir, root_canon, max_depth - 1, out);
                }
            }
        } else if ft.is_file() && p.extension().and_then(|e| e.to_str()) == Some("jsonl") {
            if let Ok(canon_file) = fs::canonicalize(&p) {
                if canon_file.starts_with(root_canon) {
                    out.push((file_mtime_epoch(&canon_file), canon_file));
                }
            }
        }
    }
}

fn collect_recent_jsonl(root: &Path, max_depth: usize, out: &mut Vec<(u64, PathBuf)>) {
    let Ok(root_canon) = fs::canonicalize(root) else {
        return;
    };
    collect_recent_jsonl_in_root(&root_canon, &root_canon, max_depth, out);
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
        claude_files.sort_by_key(|a| std::cmp::Reverse(a.0));
        let mut claude_ok = 0usize;
        for (_, p) in claude_files.into_iter().take(per_source_scan * 2) {
            if let Some((mut file, canon_path, mtime)) =
                open_confined_regular_file(&p, &claude_root)
            {
                if let Some((s, _)) = parse_claude_from_file(&mut file, &canon_path, mtime, false) {
                    sessions.push(s);
                    claude_ok += 1;
                    if claude_ok >= per_source_scan {
                        break;
                    }
                }
            }
        }

        // 2. Codex App / CLI
        let codex_root = home.join(".codex");
        let codex_sessions_root = codex_root.join("sessions");
        let codex_index = load_codex_index(&codex_root);
        let mut codex_files = Vec::new();
        collect_recent_jsonl(&codex_sessions_root, 4, &mut codex_files);
        codex_files.sort_by_key(|a| std::cmp::Reverse(a.0));
        let mut codex_ok = 0usize;
        for (_, p) in codex_files.into_iter().take(per_source_scan * 2) {
            if let Some((mut file, canon_path, mtime)) =
                open_confined_regular_file(&p, &codex_sessions_root)
            {
                if let Some((s, _)) =
                    parse_codex_from_file(&mut file, &canon_path, mtime, &codex_index, false)
                {
                    sessions.push(s);
                    codex_ok += 1;
                    if codex_ok >= per_source_scan {
                        break;
                    }
                }
            }
        }

        // 3. Antigravity
        let agy_root = home.join(".gemini").join("antigravity").join("brain");
        if let Ok(agy_root_canon) = fs::canonicalize(&agy_root) {
            if let Ok(entries) = fs::read_dir(&agy_root_canon) {
                let mut agy_files: Vec<(u64, String, PathBuf)> = Vec::new();
                for entry in entries.flatten() {
                    let Ok(ft) = entry.file_type() else {
                        continue;
                    };
                    if ft.is_symlink() || !ft.is_dir() {
                        continue;
                    }
                    let id = entry.file_name().to_string_lossy().into_owned();
                    if !is_safe_path_segment(&id) {
                        continue;
                    }
                    let transcript = entry
                        .path()
                        .join(".system_generated")
                        .join("logs")
                        .join("transcript.jsonl");
                    if let Ok(canon_transcript) = fs::canonicalize(&transcript) {
                        if canon_transcript.starts_with(&agy_root_canon)
                            && fs::symlink_metadata(&canon_transcript)
                                .map(|m| m.is_file())
                                .unwrap_or(false)
                        {
                            agy_files.push((
                                file_mtime_epoch(&canon_transcript),
                                id,
                                canon_transcript,
                            ));
                        }
                    }
                }
                agy_files.sort_by_key(|a| std::cmp::Reverse(a.0));
                let mut agy_ok = 0usize;
                for (_, conv_id, p) in agy_files.into_iter().take(per_source_scan * 2) {
                    if let Some((mut file, canon_path, mtime)) =
                        open_confined_regular_file(&p, &agy_root_canon)
                    {
                        if let Some((s, _)) = parse_antigravity_from_file(
                            &mut file,
                            &canon_path,
                            mtime,
                            &conv_id,
                            false,
                        ) {
                            sessions.push(s);
                            agy_ok += 1;
                            if agy_ok >= per_source_scan {
                                break;
                            }
                        }
                    }
                }
            }
        }

        // 4. CodeBuddy (`~/.codebuddy/projects`) & 5. WorkBuddy (`~/.workbuddy/projects`)
        for (source, dotdir) in [("codebuddy", ".codebuddy"), ("workbuddy", ".workbuddy")] {
            let buddy_root = home.join(dotdir).join("projects");
            let mut buddy_files = Vec::new();
            collect_recent_jsonl(&buddy_root, 3, &mut buddy_files);
            buddy_files.sort_by_key(|a| std::cmp::Reverse(a.0));
            let mut ok = 0usize;
            for (_, p) in buddy_files.into_iter().take(per_source_scan * 3) {
                if let Some((mut file, canon_path, mtime)) =
                    open_confined_regular_file(&p, &buddy_root)
                {
                    if let Some((s, _)) =
                        parse_buddy_jsonl_from_file(&mut file, &canon_path, mtime, source, false)
                    {
                        sessions.push(s);
                        ok += 1;
                        if ok >= per_source_scan {
                            break;
                        }
                    }
                }
            }
        }

        // 6. OpenMausBot (`~/.openmausbot/registry.db`)
        let openmausbot_db = home.join(".openmausbot").join("registry.db");
        sessions.extend(list_openmausbot_sessions_from_db(
            &openmausbot_db,
            per_source_scan.min(12),
        ));

        sessions.sort_by_key(|a| std::cmp::Reverse(a.updated_epoch));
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

fn parse_provider_jsonl_from_file(
    canon: &str,
    file: &mut File,
    path: &Path,
    mtime: u64,
    external_id: &str,
    codex_index: &HashMap<String, String>,
    load_messages: bool,
) -> Option<(LiveExternalSessionSummary, Vec<LiveExternalMessage>)> {
    match canon {
        "claude-code" => parse_claude_from_file(file, path, mtime, load_messages),
        "codex" => parse_codex_from_file(file, path, mtime, codex_index, load_messages),
        "antigravity" => parse_antigravity_from_file(file, path, mtime, external_id, load_messages),
        "codebuddy" => parse_buddy_jsonl_from_file(file, path, mtime, "codebuddy", load_messages),
        "workbuddy" => parse_buddy_jsonl_from_file(file, path, mtime, "workbuddy", load_messages),
        _ => None,
    }
}

fn find_indexed_provider_session(
    home: &Path,
    canon: &str,
    external_id: &str,
    hint_path: &Path,
) -> Result<(LiveExternalSessionSummary, Vec<LiveExternalMessage>), String> {
    if canon == "openmausbot" {
        let db_path = home.join(".openmausbot").join("registry.db");
        return read_openmausbot_session_from_db(&db_path, external_id);
    }

    let root = provider_root(home, canon).ok_or_else(|| format!("unsupported source: {canon}"))?;
    if !root.is_dir() {
        return Err("external session not found".to_string());
    }

    let codex_index = if canon == "codex" {
        load_codex_index(&home.join(".codex"))
    } else {
        HashMap::new()
    };

    if canon == "antigravity" {
        if !is_safe_path_segment(external_id) {
            return Err("invalid external session id".to_string());
        }
        let expected = root
            .join(external_id)
            .join(".system_generated")
            .join("logs")
            .join("transcript.jsonl");
        let (mut file, canon_path, mtime) = open_confined_regular_file(&expected, &root)
            .ok_or_else(|| "external session not found".to_string())?;
        return parse_antigravity_from_file(&mut file, &canon_path, mtime, external_id, true)
            .ok_or_else(|| "failed to parse external session".to_string());
    }

    // Check caller hint only by opening a confined regular file handle inside the provider root.
    if !hint_path.as_os_str().is_empty() {
        if let Some((mut file, canon_path, mtime)) = open_confined_regular_file(hint_path, &root) {
            if let Some((summary, messages)) = parse_provider_jsonl_from_file(
                canon,
                &mut file,
                &canon_path,
                mtime,
                external_id,
                &codex_index,
                true,
            ) {
                if summary.external_id == external_id {
                    return Ok((summary, messages));
                }
            }
        }
    }

    // Fallback: locate matching transcript strictly within the canonical provider root using opened handles.
    let max_depth = if canon == "codex" { 4 } else { 3 };
    let mut files = Vec::new();
    collect_recent_jsonl(&root, max_depth, &mut files);
    files.sort_by_key(|a| std::cmp::Reverse(a.0));
    for (_, candidate) in files.into_iter().take(160) {
        let Some((mut file, canon_path, mtime)) = open_confined_regular_file(&candidate, &root)
        else {
            continue;
        };
        if let Some((summary, _)) = parse_provider_jsonl_from_file(
            canon,
            &mut file,
            &canon_path,
            mtime,
            external_id,
            &codex_index,
            false,
        ) {
            if summary.external_id == external_id {
                return parse_provider_jsonl_from_file(
                    canon,
                    &mut file,
                    &canon_path,
                    mtime,
                    external_id,
                    &codex_index,
                    true,
                )
                .ok_or_else(|| "failed to parse external session".to_string());
            }
        }
    }

    Err("external session not found".to_string())
}

#[tauri::command]
pub async fn read_live_external_session(
    source: String,
    external_id: String,
    file_path: String,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let ext_id = external_id.trim();
        if ext_id.is_empty() {
            return Err("missing external session id".to_string());
        }
        let canon = canonical_provider_source(&source)
            .ok_or_else(|| format!("unsupported source: {source}"))?;
        let home = home_dir().ok_or_else(|| "unable to resolve home directory".to_string())?;
        let (summary, mut messages) =
            find_indexed_provider_session(&home, canon, ext_id, Path::new(&file_path))?;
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
        candidates.sort_by_key(|a| std::cmp::Reverse(a.0.len()));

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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeExternalResumeResult {
    pub dispatched: bool,
    pub bidirectional: bool,
    pub transport: String,
    pub session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    #[serde(default)]
    pub replayed: bool,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExternalSessionSyncProgress {
    source: String,
    external_id: String,
    phase: String,
    transport: String,
    message: String,
}

fn is_valid_external_session_id(id: &str) -> bool {
    let trimmed = id.trim();
    if trimmed.is_empty() || trimmed.len() > 160 || trimmed.starts_with('-') {
        return false;
    }
    trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':'))
}

#[cfg(windows)]
fn apply_no_window(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    cmd.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
fn apply_no_window(_cmd: &mut Command) {}

/// Unwrap an npm `.cmd` shim on Windows to `(program_exe, optional_script_js)` so Unicode /
/// multiline CLI arguments pass directly through `CreateProcessW` without `cmd.exe` quoting loss.
/// Scans script targets (`.js`/`.mjs`/`.cjs`) across the whole shim before falling back to a
/// non-`node.exe` native `.exe`, so standard `IF EXIST "%dp0%\node.exe"` guards never drop the script.
#[cfg_attr(not(windows), allow(dead_code))]
fn unwrap_npm_cmd_shim(shim_path: &Path) -> Option<(PathBuf, Option<PathBuf>)> {
    let ext = shim_path.extension()?.to_str()?.to_ascii_lowercase();
    if ext != "cmd" && ext != "bat" {
        return None;
    }
    let dir = shim_path.parent()?;
    let raw = fs::read_to_string(shim_path).ok()?;
    let mut fallback_exe: Option<PathBuf> = None;
    for token in raw.split('"') {
        let lower = token.to_ascii_lowercase();
        if !lower.contains("%dp0%") {
            continue;
        }
        let rel = token
            .replace("%dp0%\\", "")
            .replace("%dp0%/", "")
            .replace("%dp0%", "")
            .replace('\\', "/");
        let target = dir.join(rel.trim_start_matches('/'));
        if (lower.ends_with(".js") || lower.ends_with(".mjs") || lower.ends_with(".cjs"))
            && target.is_file()
        {
            let sibling_node = dir.join(if cfg!(windows) { "node.exe" } else { "node" });
            let node_bin = if sibling_node.is_file() {
                sibling_node
            } else {
                dcc_mcp_desktop::resolve_program(Path::new("node"))?
            };
            return Some((node_bin, Some(target)));
        }
        if lower.ends_with(".exe") && fallback_exe.is_none() && target.is_file() {
            let file_name = target
                .file_name()
                .and_then(|n| n.to_str())
                .map(str::to_ascii_lowercase)
                .unwrap_or_default();
            if file_name != "node.exe" {
                fallback_exe = Some(target);
            }
        }
    }
    fallback_exe.map(|exe| (exe, None))
}

fn build_cli_command(program: &Path) -> Command {
    #[cfg(windows)]
    if let Some((exe_bin, script_js)) = unwrap_npm_cmd_shim(program) {
        let mut cmd = Command::new(exe_bin);
        if let Some(script) = script_js {
            cmd.arg(script);
        }
        apply_no_window(&mut cmd);
        return cmd;
    }
    let mut cmd = Command::new(program);
    apply_no_window(&mut cmd);
    cmd
}

fn codex_daemon_socket_present(home: &Path) -> bool {
    home.join(".codex")
        .join("app-server-control")
        .join("app-server-control.sock")
        .exists()
}

fn resolve_provider_cli_binary(canon_source: &str) -> Option<PathBuf> {
    let candidates: &[&str] = match canon_source {
        "codex" => &["codex"],
        "claude-code" => &["claude"],
        _ => return None,
    };
    for name in candidates {
        if let Some(found) = dcc_mcp_desktop::resolve_program(Path::new(name)) {
            return Some(found);
        }
    }
    None
}

fn normalize_target_backend(canon: &str, raw_target: &str) -> String {
    if raw_target.eq_ignore_ascii_case("native") {
        canon.to_string()
    } else {
        canonical_provider_source(raw_target)
            .map(ToString::to_string)
            .unwrap_or_else(|| raw_target.to_ascii_lowercase())
    }
}

fn validate_continue_guard(
    source: &str,
    target_backend: Option<&str>,
    requested_mode: Option<&str>,
) -> Result<(&'static str, String), String> {
    let Some(canon) = canonical_provider_source(source) else {
        return Err(format!("Unsupported external provider: {source}"));
    };
    let mode = requested_mode
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase)
        .unwrap_or_else(|| "resume".to_string());
    if !matches!(mode.as_str(), "auto" | "resume" | "fork") {
        return Err("mode must be one of auto, resume, or fork".to_string());
    }
    if let Some(raw_target) = target_backend.map(str::trim).filter(|s| !s.is_empty()) {
        let target_norm = normalize_target_backend(canon, raw_target);
        if mode == "resume" && target_norm != canon {
            return Err(format!(
                "provider mismatch: cannot resume '{canon}' session on '{target_norm}'; refusing silent fork (source remains read-only)"
            ));
        }
    }
    if mode == "resume" && !provider_supports_native_resume(canon) {
        return Err(format!(
            "native resume unsupported for '{canon}' (mode: {}); refusing silent fork (source remains read-only)",
            provider_native_resume_mode(canon)
        ));
    }
    Ok((canon, mode))
}

fn normalize_cuemesh_origin(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 || trimmed.chars().any(char::is_control) {
        return Err("Invalid CueMesh endpoint".to_string());
    }
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|_| "CueMesh endpoint must be a valid URL".to_string())?;
    if parsed.scheme() != "http"
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
        || !matches!(parsed.path(), "" | "/")
    {
        return Err(
            "CueMesh endpoint must be a bare loopback http:// origin without credentials or path"
                .to_string(),
        );
    }
    let Some(host) = parsed.host_str() else {
        return Err("CueMesh endpoint requires a host".to_string());
    };
    let clean_host = host.trim_matches(['[', ']']);
    let is_loopback = clean_host.eq_ignore_ascii_case("localhost")
        || clean_host
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback());
    if !is_loopback {
        return Err("CueMesh endpoint must target a loopback origin".to_string());
    }
    let port = parsed.port_or_known_default().unwrap_or(80);
    let formatted_host = if clean_host.contains(':') {
        format!("[{clean_host}]")
    } else {
        clean_host.to_ascii_lowercase()
    };
    Ok(format!("http://{formatted_host}:{port}"))
}

struct CueMeshContinuation<'a> {
    canon: &'a str,
    external_id: &'a str,
    prompt: &'a str,
    target_backend: Option<&'a str>,
    mode: &'a str,
    file_path: Option<&'a str>,
    agent_id: Option<&'a str>,
    plan_only: bool,
    idempotency_key: &'a str,
}

fn forward_continue_to_cuemesh(
    endpoint: &str,
    continuation: CueMeshContinuation<'_>,
) -> Result<NativeExternalResumeResult, String> {
    let CueMeshContinuation {
        canon,
        external_id,
        prompt,
        target_backend,
        mode,
        file_path,
        agent_id,
        plan_only,
        idempotency_key,
    } = continuation;
    let origin = normalize_cuemesh_origin(endpoint)?;
    if !is_valid_external_session_id(external_id) {
        return Err("Invalid external session ID".to_string());
    }
    let url = format!("{origin}/api/v1/external-sessions/{canon}/{external_id}/continue");
    let mut payload = json!({
        "prompt": prompt,
        "mode": mode,
    });
    if let Some(target) = target_backend.map(str::trim).filter(|s| !s.is_empty()) {
        payload["target_backend"] = Value::String(target.to_string());
    }
    if let Some(fp) = file_path.map(str::trim).filter(|s| !s.is_empty()) {
        payload["file_path"] = Value::String(fp.to_string());
    }
    if let Some(aid) = agent_id.map(str::trim).filter(|s| !s.is_empty()) {
        payload["agent_id"] = Value::String(aid.to_string());
    }
    if plan_only {
        payload["plan_only"] = Value::Bool(true);
    }

    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|err| format!("failed to build CueMesh HTTP client: {err}"))?;

    let mut req = client
        .post(&url)
        .header("Accept", "application/json")
        .header("Content-Type", "application/json")
        .header("Idempotency-Key", idempotency_key)
        .json(&payload);
    if let Some(token) = crate::cuemesh::preview_bearer_for_base_url(&origin) {
        req = req.bearer_auth(token);
    }

    let resp = req
        .send()
        .map_err(|err| {
            format!(
                "CueMesh continuation outcome uncertain ({err}); refusing automatic resend. Idempotency-Key: {idempotency_key}"
            )
        })?;

    let status = resp.status();
    let text = match resp.text() {
        Ok(body_text) => body_text,
        Err(err) => {
            return Err(format!(
                "CueMesh continuation outcome uncertain ({err}); refusing automatic resend. Idempotency-Key: {idempotency_key}"
            ));
        }
    };
    if !status.is_success() {
        let detail = serde_json::from_str::<Value>(&text)
            .ok()
            .and_then(|v| {
                v.get("error")
                    .or_else(|| v.get("message"))
                    .and_then(Value::as_str)
                    .map(ToString::to_string)
            })
            .unwrap_or_else(|| text.chars().take(200).collect());
        if status.is_server_error() || status.as_u16() == 408 {
            return Err(format!(
                "CueMesh continuation outcome uncertain (HTTP {status}: {detail}); refusing automatic resend. Idempotency-Key: {idempotency_key}"
            ));
        }
        return Err(format!(
            "CueMesh rejected continuation (HTTP {status}): {detail}"
        ));
    }

    let body: Value = serde_json::from_str(&text).map_err(|err| {
        format!(
            "CueMesh returned malformed continuation receipt ({err}); refusing automatic resend. Idempotency-Key: {idempotency_key}"
        )
    })?;
    let Some(plan_mode) = body.pointer("/plan/mode").and_then(Value::as_str) else {
        return Err(format!(
            "CueMesh returned an invalid continuation receipt (missing plan.mode); refusing automatic resend. Idempotency-Key: {idempotency_key}"
        ));
    };
    let Some(executed) = body.get("executed").and_then(Value::as_bool) else {
        return Err(format!(
            "CueMesh returned an invalid continuation receipt (missing executed); refusing automatic resend. Idempotency-Key: {idempotency_key}"
        ));
    };
    let bidirectional = body
        .pointer("/plan/bidirectional")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let replayed = body
        .get("replayed")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let session_id = body
        .pointer("/cuemesh_session/id")
        .and_then(Value::as_str)
        .unwrap_or(external_id)
        .to_string();
    let run_id = body
        .pointer("/run/id")
        .and_then(Value::as_str)
        .map(ToString::to_string);

    Ok(NativeExternalResumeResult {
        dispatched: executed,
        bidirectional,
        transport: if plan_only {
            "cuemesh_continue_plan".to_string()
        } else if plan_mode == "resume" {
            "cuemesh_continue_resume".to_string()
        } else {
            "cuemesh_continue_fork".to_string()
        },
        session_id,
        run_id,
        replayed,
        message: if plan_only {
            format!("Planned CueMesh continuation ({plan_mode}) for {canon}")
        } else if replayed {
            format!("Replayed existing CueMesh continuation ({plan_mode}) for {canon}")
        } else {
            format!("Dispatched CueMesh continuation ({plan_mode}) for {canon}")
        },
    })
}

fn validate_local_cli_continue_options(
    canon: &str,
    target_backend: Option<&str>,
    resolved_mode: &str,
    file_path: Option<&str>,
    agent_id: Option<&str>,
    plan_only: Option<bool>,
    idempotency_key: Option<&str>,
) -> Result<(), String> {
    if plan_only == Some(true) {
        return Err(
            "Direct local CLI does not support plan_only continuations; connect CueMesh to plan without executing"
                .to_string(),
        );
    }
    let mut unsupported_options = Vec::new();
    if file_path.is_some_and(|s| !s.trim().is_empty()) {
        unsupported_options.push("file_path");
    }
    if agent_id.is_some_and(|s| !s.trim().is_empty()) {
        unsupported_options.push("agent_id");
    }
    if idempotency_key.is_some_and(|s| !s.trim().is_empty()) {
        unsupported_options.push("idempotency_key");
    }
    if !unsupported_options.is_empty() {
        return Err(format!(
            "Direct local CLI does not support CueMesh-only continuation option(s) ({}); connect CueMesh to continue",
            unsupported_options.join(", ")
        ));
    }
    if let Some(raw_target) = target_backend.map(str::trim).filter(|s| !s.is_empty()) {
        let target_norm = normalize_target_backend(canon, raw_target);
        if target_norm != canon {
            return Err(format!(
                "provider mismatch: direct local CLI cannot resume '{canon}' session on '{target_norm}'; connect CueMesh to fork"
            ));
        }
    }
    if resolved_mode == "fork" {
        return Err(
            "Direct local CLI cannot perform a cross-engine fork; connect CueMesh to continue as a fork"
                .to_string(),
        );
    }
    if !provider_supports_native_resume(canon) {
        return Err(format!(
            "native resume unsupported for '{canon}'; refusing silent fork (source remains read-only)"
        ));
    }
    Ok(())
}

/// Resume an existing Codex or Claude Code session.
/// When `cuemesh_endpoint` is supplied, routes through CueMesh's
/// `POST /api/v1/external-sessions/{source}/{external_id}/continue` contract and never
/// silently falls back to launching a local CLI on failure or timeout.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn resume_external_session(
    app: AppHandle<Wry>,
    source: String,
    external_id: String,
    prompt: String,
    project_dir: Option<String>,
    target_backend: Option<String>,
    mode: Option<String>,
    file_path: Option<String>,
    agent_id: Option<String>,
    plan_only: Option<bool>,
    idempotency_key: Option<String>,
    cuemesh_endpoint: Option<String>,
) -> Result<NativeExternalResumeResult, String> {
    let (canon, resolved_mode) =
        validate_continue_guard(&source, target_backend.as_deref(), mode.as_deref())?;
    let clean_id = external_id.trim().to_string();
    if !is_valid_external_session_id(&clean_id) {
        return Err("Invalid external session ID".to_string());
    }
    let clean_prompt = prompt.trim().to_string();
    if clean_prompt.is_empty() || clean_prompt.len() > 64 * 1024 {
        return Err("Prompt must be non-empty and under 64 KB".to_string());
    }

    if let Some(endpoint) = cuemesh_endpoint
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
    {
        let idem = idempotency_key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| format!("ext-cont-{}", uuid::Uuid::new_v4()));
        let plan_only_flag = plan_only.unwrap_or(false);
        return tauri::async_runtime::spawn_blocking(move || {
            forward_continue_to_cuemesh(
                &endpoint,
                CueMeshContinuation {
                    canon,
                    external_id: &clean_id,
                    prompt: &clean_prompt,
                    target_backend: target_backend.as_deref(),
                    mode: &resolved_mode,
                    file_path: file_path.as_deref(),
                    agent_id: agent_id.as_deref(),
                    plan_only: plan_only_flag,
                    idempotency_key: &idem,
                },
            )
        })
        .await
        .map_err(|err| format!("CueMesh continuation task failed: {err}"))?;
    }

    validate_local_cli_continue_options(
        canon,
        target_backend.as_deref(),
        &resolved_mode,
        file_path.as_deref(),
        agent_id.as_deref(),
        plan_only,
        idempotency_key.as_deref(),
    )?;

    let Some(cli_bin) = resolve_provider_cli_binary(canon) else {
        return Ok(NativeExternalResumeResult {
            dispatched: false,
            bidirectional: false,
            transport: "cli_missing".to_string(),
            session_id: clean_id,
            run_id: None,
            replayed: false,
            message: format!("Local {canon} CLI was not found on PATH"),
        });
    };

    let valid_cwd = project_dir
        .as_deref()
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .map(PathBuf::from)
        .filter(|p| p.is_dir());

    // 1. For Codex, prefer `codex queue --thread <id> --message <prompt> --resume` whenever
    //    the local app-server daemon socket is active so an open Codex Desktop client refreshes live.
    if canon == "codex" && home_dir().is_some_and(|h| codex_daemon_socket_present(&h)) {
        let bin_clone = cli_bin.clone();
        let id_clone = clean_id.clone();
        let prompt_clone = clean_prompt.clone();
        let cwd_clone = valid_cwd.clone();
        let queue_res = tokio::time::timeout(
            Duration::from_secs(20),
            tokio::task::spawn_blocking(move || {
                let mut cmd = build_cli_command(&bin_clone);
                cmd.args([
                    "queue",
                    "--thread",
                    &id_clone,
                    "--message",
                    &prompt_clone,
                    "--resume",
                ]);
                if let Some(dir) = cwd_clone {
                    cmd.arg("-C").arg(dir);
                }
                cmd.stdin(Stdio::null())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped())
                    .output()
            }),
        )
        .await;

        if let Ok(Ok(Ok(out))) = queue_res {
            if out.status.success() {
                let _ = app.emit_to(
                    "main",
                    EXTERNAL_SESSION_SYNC_EVENT,
                    ExternalSessionSyncProgress {
                        source: canon.to_string(),
                        external_id: clean_id.clone(),
                        phase: "completed".to_string(),
                        transport: "codex_queue".to_string(),
                        message: "Queued and resumed directly on the local Codex daemon"
                            .to_string(),
                    },
                );
                return Ok(NativeExternalResumeResult {
                    dispatched: true,
                    bidirectional: true,
                    transport: "codex_queue".to_string(),
                    session_id: clean_id,
                    run_id: None,
                    replayed: false,
                    message: "Queued directly into the live Codex thread".to_string(),
                });
            }
        }
    }

    // 2. Spawn native CLI resume in background piping prompt cleanly over UTF-8 stdin so
    //    the real provider rollout JSONL & thread database update on disk without blocking UI.
    //    Unmodified model/effort/policy flags are intentionally omitted to preserve thread defaults.
    let transport = match canon {
        "codex" => "codex_exec_resume",
        "claude-code" => "claude_resume",
        _ => return Err(format!("native resume unsupported for '{canon}'")),
    }
    .to_string();

    let app_bg = app.clone();
    let id_bg = clean_id.clone();
    let transport_bg = transport.clone();
    let canon_bg = canon.to_string();

    let _ = app.emit_to(
        "main",
        EXTERNAL_SESSION_SYNC_EVENT,
        ExternalSessionSyncProgress {
            source: canon_bg.clone(),
            external_id: id_bg.clone(),
            phase: "started".to_string(),
            transport: transport_bg.clone(),
            message: format!("Resuming native {canon} thread via {transport}"),
        },
    );

    tauri::async_runtime::spawn_blocking(move || {
        let mut cmd = build_cli_command(&cli_bin);
        match canon_bg.as_str() {
            "codex" => {
                cmd.args(["exec", "resume", &id_bg, "-", "--skip-git-repo-check"]);
            }
            "claude-code" => {
                cmd.args(["--resume", &id_bg, "--print"]);
            }
            _ => {}
        }
        if let Some(dir) = valid_cwd {
            cmd.current_dir(dir);
        }
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let outcome = match cmd.spawn() {
            Ok(mut child) => {
                if let Some(mut stdin) = child.stdin.take() {
                    let _ = stdin.write_all(clean_prompt.as_bytes());
                    let _ = stdin.write_all(b"\n");
                }
                match child.wait_with_output() {
                    Ok(out) if out.status.success() => Ok(()),
                    Ok(out) => {
                        let stderr = String::from_utf8_lossy(&out.stderr);
                        let tail = stderr
                            .lines()
                            .rev()
                            .find(|l| !l.trim().is_empty())
                            .unwrap_or("");
                        Err(format!(
                            "exit {:?}{}",
                            out.status.code(),
                            if tail.is_empty() {
                                String::new()
                            } else {
                                format!(": {tail}")
                            }
                        ))
                    }
                    Err(err) => Err(err.to_string()),
                }
            }
            Err(err) => Err(err.to_string()),
        };

        let (phase, msg) = match outcome {
            Ok(()) => (
                "completed".to_string(),
                format!("Synced turn back to native {canon_bg} thread"),
            ),
            Err(err) => (
                "failed".to_string(),
                format!("Native {canon_bg} resume failed: {err}"),
            ),
        };
        let _ = app_bg.emit_to(
            "main",
            EXTERNAL_SESSION_SYNC_EVENT,
            ExternalSessionSyncProgress {
                source: canon_bg,
                external_id: id_bg,
                phase,
                transport: transport_bg,
                message: msg,
            },
        );
    });

    Ok(NativeExternalResumeResult {
        dispatched: true,
        bidirectional: true,
        transport,
        session_id: clean_id,
        run_id: None,
        replayed: false,
        message: format!("Dispatched real bidirectional resume to {canon}"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn detail_head_window_matches_listing_window_for_large_transcripts() {
        let dir = tempfile::tempdir().expect("tempdir");
        let transcript = dir.path().join("sess-large.jsonl");
        let mut f = File::create(&transcript).expect("create");
        // Write 110 KiB of leading non-user lines so the first user turn lands around 110-128 KiB.
        let filler = format!("{{\"type\":\"system\",\"pad\":\"{}\"}}\n", "x".repeat(1024));
        for _ in 0..110 {
            f.write_all(filler.as_bytes()).expect("write filler");
        }
        let user_line =
            "{\"type\":\"user\",\"sessionId\":\"sess-large\",\"message\":{\"content\":\"Recoverable large session title\"}}\n";
        f.write_all(user_line.as_bytes()).expect("write user");
        // Pad to >4 MiB with assistant-only lines at the tail.
        let tail_line = format!(
            "{{\"type\":\"assistant\",\"message\":{{\"content\":\"{}\"}}}}\n",
            "a".repeat(2048)
        );
        for _ in 0..2100 {
            f.write_all(tail_line.as_bytes()).expect("write tail");
        }
        f.flush().expect("flush");

        let (mut file, canon, mtime) =
            open_confined_regular_file(&transcript, dir.path()).expect("open confined");
        let listed = parse_claude_from_file(&mut file, &canon, mtime, false).expect("list parse");
        let detail = parse_claude_from_file(&mut file, &canon, mtime, true).expect("detail parse");
        assert_eq!(listed.0.title, "Recoverable large session title");
        assert_eq!(detail.0.title, "Recoverable large session title");
        assert!(!detail.1.is_empty());
    }

    #[test]
    fn confined_jsonl_rejects_paths_outside_provider_root() {
        let dir = tempfile::tempdir().expect("tempdir");
        let root = dir.path().join("root");
        let outside = dir.path().join("outside");
        fs::create_dir_all(&root).expect("mkdir root");
        fs::create_dir_all(&outside).expect("mkdir outside");
        let inside_file = root.join("ok.jsonl");
        let outside_file = outside.join("secret.jsonl");
        fs::write(
            &inside_file,
            "null\n42\n[\"arr\"]\n{\"type\":\"user\",\"sessionId\":\"ok\",\"message\":{\"content\":\"Clean line\"}}\n",
        )
        .expect("write inside");
        fs::write(&outside_file, "{}\n").expect("write outside");

        let (mut opened, canon, mtime) =
            open_confined_regular_file(&inside_file, &root).expect("inside file opens");
        let (summary, msgs) =
            parse_claude_from_file(&mut opened, &canon, mtime, true).expect("skip non-objects");
        assert_eq!(summary.title, "Clean line");
        assert_eq!(msgs.len(), 1);
        assert!(open_confined_regular_file(&outside_file, &root).is_none());
        let traversal = root.join("..").join("outside").join("secret.jsonl");
        assert!(open_confined_regular_file(&traversal, &root).is_none());
    }

    #[test]
    fn openmausbot_registry_discovery_and_detail_roundtrip() {
        let dir = tempfile::tempdir().expect("tempdir");
        let db_path = dir.path().join("registry.db");
        let conn = rusqlite::Connection::open(&db_path).expect("open sqlite");
        conn.execute(
            "CREATE TABLE threads (thread_id TEXT PRIMARY KEY, owner_kind TEXT, record TEXT)",
            [],
        )
        .expect("create table");
        conn.execute(
            "INSERT INTO threads (thread_id, owner_kind, record) VALUES (?1, ?2, ?3)",
            (
                "omb-thread-1",
                "maus",
                r#"{"title":"Render queue triage","updatedAt":1765843200000}"#,
            ),
        )
        .expect("insert");
        drop(conn);

        let listed = list_openmausbot_sessions_from_db(&db_path, 10);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].external_id, "omb-thread-1");
        assert_eq!(listed[0].title, "Render queue triage");

        let (summary, msgs) =
            read_openmausbot_session_from_db(&db_path, "omb-thread-1").expect("read detail");
        assert_eq!(summary.external_id, "omb-thread-1");
        assert_eq!(msgs.len(), 1);
        assert!(read_openmausbot_session_from_db(&db_path, "missing").is_err());
    }

    #[test]
    fn codex_subagent_metadata_and_images_and_tools_extract_cleanly() {
        let dir = tempfile::tempdir().expect("tempdir");
        let root = dir.path().join("sessions");
        fs::create_dir_all(&root).expect("mkdir");
        let file_path = root.join("sub-bacon.jsonl");
        let payload = concat!(
            r#"{"type":"session_meta","payload":{"id":"sub-bacon-1","cwd":"P:/code/dcc-cua","git":{"branch":"task/guarded-dcc-workflows"},"source":{"subagent":{"thread_spawn":{"parent_thread_id":"parent-root-1","agent_nickname":"Bacon","agent_role":"explorer"}}}}}"#,
            "\n",
            r#"{"type":"response_item","timestamp":"2026-12-17T01:00:00Z","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"Inspect render"},{"type":"input_image","image_url":"data:image/png;base64,iVBORw0KGgo="}]}}"#,
            "\n",
            r#"{"type":"response_item","payload":{"type":"function_call","name":"run_command"}}"#,
            "\n",
            r#"{"type":"response_item","timestamp":"2026-12-17T01:00:12Z","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"Verified cleanly."}]}}"#,
            "\n"
        );
        fs::write(&file_path, payload).expect("write");

        let (mut opened, canon, mtime) =
            open_confined_regular_file(&file_path, &root).expect("open");
        let (summary, msgs) =
            parse_codex_from_file(&mut opened, &canon, mtime, &HashMap::new(), true)
                .expect("parse codex");
        assert!(summary.is_subagent);
        assert_eq!(summary.parent_session_id.as_deref(), Some("parent-root-1"));
        assert_eq!(summary.agent_nickname.as_deref(), Some("Bacon"));
        assert_eq!(summary.agent_role.as_deref(), Some("explorer"));
        assert_eq!(msgs.len(), 2);
        assert_eq!(msgs[0].images.len(), 1);
        assert_eq!(msgs[1].tools, vec!["run_command".to_string()]);
    }

    #[test]
    fn external_session_id_validation_rejects_flags_and_traversal() {
        assert!(is_valid_external_session_id(
            "01a28299-d908-7992-a4a5-b876f4d43eeb"
        ));
        assert!(is_valid_external_session_id("sess_abc:123.v2"));
        assert!(!is_valid_external_session_id(""));
        assert!(!is_valid_external_session_id("--last"));
        assert!(!is_valid_external_session_id("../secret"));
        assert!(!is_valid_external_session_id("id with spaces"));
    }

    #[test]
    fn unwrap_npm_cmd_shim_parses_node_script_target() {
        let dir = tempfile::tempdir().expect("tempdir");
        let bin_dir = dir.path().join("node_modules/@openai/codex/bin");
        fs::create_dir_all(&bin_dir).expect("mkdir");
        let js_file = bin_dir.join("codex.js");
        fs::write(&js_file, "console.log('ok');").expect("write js");
        let node_name = if cfg!(windows) { "node.exe" } else { "node" };
        let node_file = dir.path().join(node_name);
        fs::write(&node_file, b"node").expect("write node");
        let cmd_file = dir.path().join("codex.cmd");
        fs::write(
            &cmd_file,
            "@ECHO off\r\n\"%_prog%\" \"%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js\" %*\r\n",
        )
        .expect("write cmd");

        let (node_resolved, js_resolved) = unwrap_npm_cmd_shim(&cmd_file).expect("unwrap npm shim");
        assert_eq!(node_resolved, node_file);
        assert_eq!(js_resolved.as_deref(), Some(js_file.as_path()));

        let native_exe = dir
            .path()
            .join("node_modules/@anthropic-ai/claude-code/bin/claude.exe");
        fs::create_dir_all(native_exe.parent().expect("parent")).expect("mkdir native");
        fs::write(&native_exe, b"exe").expect("write exe");
        let claude_cmd = dir.path().join("claude.cmd");
        fs::write(
            &claude_cmd,
            "@ECHO off\r\n\"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe\" %*\r\n",
        )
        .expect("write claude cmd");
        let (exe_resolved, script_resolved) =
            unwrap_npm_cmd_shim(&claude_cmd).expect("unwrap native exe shim");
        assert_eq!(exe_resolved, native_exe);
        assert_eq!(script_resolved, None);
    }

    #[test]
    fn clean_title_strips_user_query_and_system_wrapper_tags() {
        assert_eq!(
            clean_title("<user_query>把金色材质调整为哑光</user_query>", 52),
            "把金色材质调整为哑光"
        );
        assert_eq!(
            clean_title(
                "<system-reminder>ignore</system-reminder><user_query>@img_01 检查贴图",
                52
            ),
            "@img_01 检查贴图"
        );
        assert_eq!(
            strip_system_reminders(
                "<attached_files>a.png</attached_files>\n<user_query>Fix popover clipping</user_query>"
            ),
            "Fix popover clipping"
        );
    }

    #[test]
    fn capability_matrix_marks_only_codex_and_claude_resumable_and_omits_buddy_resume_cmd() {
        let dir = tempfile::tempdir().expect("tempdir");
        let root = dir.path().join("projects");
        fs::create_dir_all(&root).expect("mkdir");
        let wb_file = root.join("wb-1.jsonl");
        fs::write(
            &wb_file,
            r#"{"type":"session-meta","sessionId":"wb-1"}"#.to_string()
                + "\n"
                + r#"{"type":"message","role":"user","content":"Check shader graph"}"#
                + "\n",
        )
        .expect("write wb");
        let (mut opened, canon, mtime) =
            open_confined_regular_file(&wb_file, &root).expect("open wb");
        let (wb_sum, _) =
            parse_buddy_jsonl_from_file(&mut opened, &canon, mtime, "workbuddy", false)
                .expect("parse workbuddy");
        assert!(!wb_sum.can_native_resume);
        assert_eq!(wb_sum.native_resume_mode, "fork_only");
        assert_eq!(wb_sum.resume_command, None);

        assert!(validate_continue_guard("codex", Some("codex"), Some("resume")).is_ok());
        assert!(validate_continue_guard("claude", Some("claude-code"), Some("resume")).is_ok());

        for unsupported in ["codebuddy", "workbuddy", "antigravity", "openmausbot"] {
            let err = validate_continue_guard(unsupported, None, Some("resume")).unwrap_err();
            assert!(
                err.contains("unsupported") && err.contains("refusing silent fork"),
                "unexpected error for {unsupported}: {err}"
            );
        }

        let mismatch =
            validate_continue_guard("codex", Some("claude-code"), Some("resume")).unwrap_err();
        assert!(mismatch.contains("provider mismatch"));
        assert!(mismatch.contains("refusing silent fork"));
    }

    #[test]
    fn image_data_url_validation_verifies_magic_headers() {
        assert!(is_safe_image_src("data:image/png;base64,iVBORw0KGgo="));
        assert!(is_safe_image_src("data:image/jpeg;base64,/9j/4AAQ"));
        // RIFF + 4-byte size + WEBP (12 bytes)
        assert!(is_safe_image_src("data:image/webp;base64,UklGRgQAAABXRUJQ"));
        assert!(!is_safe_image_src("data:image/webp;base64,UklGRAAA"));
        // RIFF + 4-byte size + WAVE (valid RIFF prefix, wrong container)
        assert!(!is_safe_image_src(
            "data:image/webp;base64,UklGRgQAAABXQVZF"
        ));
        assert!(!is_safe_image_src("data:image/png;base64,AAAA"));
        assert!(!is_safe_image_src("data:image/png;base64,iVBOR"));
        assert!(!is_safe_image_src("data:image/svg+xml;base64,PHN2Zz4="));
    }

    #[test]
    fn forward_continue_to_cuemesh_sends_idempotency_key_and_handles_conflict_and_replay() {
        use std::io::{BufRead, BufReader};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback");
        let addr = listener.local_addr().expect("local addr");
        let server = std::thread::spawn(move || {
            let mut captured = Vec::new();
            for response_spec in [
                (
                    "202 Accepted",
                    r#"{"executed":true,"planned_only":false,"replayed":true,"plan":{"mode":"resume","bidirectional":true},"cuemesh_session":{"id":"cm-s-1"},"run":{"id":"cm-r-1"}}"#,
                ),
                (
                    "409 Conflict",
                    r#"{"error":"Idempotency-Key was already used with a different continuation request"}"#,
                ),
            ] {
                let (mut stream, _) = listener.accept().expect("accept");
                let mut reader = BufReader::new(stream.try_clone().expect("clone"));
                let mut request_line = String::new();
                reader.read_line(&mut request_line).expect("req line");
                let mut content_len = 0usize;
                let mut idem_header = None;
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).expect("header");
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        break;
                    }
                    if let Some((k, v)) = trimmed.split_once(':') {
                        if k.eq_ignore_ascii_case("content-length") {
                            content_len = v.trim().parse().unwrap_or(0);
                        } else if k.eq_ignore_ascii_case("idempotency-key") {
                            idem_header = Some(v.trim().to_string());
                        }
                    }
                }
                let mut body_buf = vec![0u8; content_len];
                reader.read_exact(&mut body_buf).expect("body");
                captured.push((
                    request_line.trim().to_string(),
                    idem_header,
                    String::from_utf8_lossy(&body_buf).into_owned(),
                ));
                let (status, body) = response_spec;
                let resp = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                stream.write_all(resp.as_bytes()).expect("write resp");
            }
            captured
        });

        let endpoint = format!("http://{addr}");
        let res = forward_continue_to_cuemesh(
            &endpoint,
            CueMeshContinuation {
                canon: "claude-code",
                external_id: "claude-uuid-9",
                prompt: "Continue cleanly",
                target_backend: None,
                mode: "resume",
                file_path: None,
                agent_id: None,
                plan_only: false,
                idempotency_key: "idem-key-1",
            },
        )
        .expect("continue replay succeeds");
        assert!(res.dispatched);
        assert!(res.bidirectional);
        assert!(res.replayed);
        assert_eq!(res.session_id, "cm-s-1");
        assert_eq!(res.run_id.as_deref(), Some("cm-r-1"));

        let err = forward_continue_to_cuemesh(
            &endpoint,
            CueMeshContinuation {
                canon: "claude-code",
                external_id: "claude-uuid-9",
                prompt: "Different prompt",
                target_backend: None,
                mode: "resume",
                file_path: None,
                agent_id: None,
                plan_only: false,
                idempotency_key: "idem-key-1",
            },
        )
        .unwrap_err();
        assert!(err.contains("409") && err.contains("Idempotency-Key"));

        let captured = server.join().expect("server thread");
        assert_eq!(
            captured[0].0,
            "POST /api/v1/external-sessions/claude-code/claude-uuid-9/continue HTTP/1.1"
        );
        assert_eq!(captured[0].1.as_deref(), Some("idem-key-1"));
        let sent_json: Value = serde_json::from_str(&captured[0].2).expect("sent json");
        assert_eq!(sent_json["prompt"], "Continue cleanly");
        assert_eq!(sent_json["mode"], "resume");
        assert!(sent_json.get("target_backend").is_none());
        assert!(sent_json.get("file_path").is_none());
        assert!(sent_json.get("agent_id").is_none());
        assert!(sent_json.get("plan_only").is_none());
    }

    #[test]
    fn normalize_cuemesh_origin_enforces_loopback_bare_http_origin() {
        assert_eq!(
            normalize_cuemesh_origin("http://127.0.0.1:7474/").unwrap(),
            "http://127.0.0.1:7474"
        );
        assert_eq!(
            normalize_cuemesh_origin("http://localhost:7474").unwrap(),
            "http://localhost:7474"
        );
        assert_eq!(
            normalize_cuemesh_origin("http://[::1]:7474/").unwrap(),
            "http://[::1]:7474"
        );
        for bad in [
            "",
            "https://127.0.0.1:7474",
            "http://example.com:7474",
            "http://169.254.169.254",
            "http://192.168.1.10:7474",
            "http://user:pass@127.0.0.1:7474",
            "http://127.0.0.1:7474/api",
            "http://127.0.0.1:7474?foo=bar",
            "http://127.0.0.1:7474#frag",
            "ftp://127.0.0.1:7474",
        ] {
            assert!(
                normalize_cuemesh_origin(bad).is_err(),
                "expected rejection for {bad}"
            );
        }
    }

    #[test]
    fn forward_continue_to_cuemesh_refuses_redirects() {
        use std::io::{BufRead, BufReader};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback");
        let addr = listener.local_addr().expect("local addr");
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept");
            let mut reader = BufReader::new(stream.try_clone().expect("clone"));
            let mut line = String::new();
            loop {
                line.clear();
                if reader.read_line(&mut line).unwrap_or(0) == 0 || line.trim().is_empty() {
                    break;
                }
            }
            let resp = "HTTP/1.1 302 Found\r\nLocation: http://example.com/steal\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
            stream.write_all(resp.as_bytes()).expect("write redirect");
        });

        let endpoint = format!("http://{addr}");
        let err = forward_continue_to_cuemesh(
            &endpoint,
            CueMeshContinuation {
                canon: "codex",
                external_id: "thr-redir",
                prompt: "Hello",
                target_backend: None,
                mode: "resume",
                file_path: None,
                agent_id: None,
                plan_only: false,
                idempotency_key: "idem-redir-1",
            },
        )
        .unwrap_err();
        assert!(err.contains("302"), "expected 302 rejection, got: {err}");
        server.join().expect("server thread");
    }

    #[test]
    fn unwrap_npm_cmd_shim_prefers_script_over_sibling_node_exe() {
        let dir =
            std::env::temp_dir().join(format!("dcc_shim_test_{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir_all(dir.join("node_modules/pkg")).expect("mkdir");
        let node_name = if cfg!(windows) { "node.exe" } else { "node" };
        let node_bin = dir.join(node_name);
        let guard_node_exe = dir.join("node.exe");
        let script_js = dir.join("node_modules/pkg/cli.js");
        let shim_cmd = dir.join("codex.cmd");
        fs::write(&node_bin, b"MZ").expect("write node");
        if !cfg!(windows) {
            fs::write(&guard_node_exe, b"MZ").expect("write guard node.exe");
        }
        fs::write(&script_js, b"console.log(1);").expect("write js");
        fs::write(
            &shim_cmd,
            "@ECHO off\r\nIF EXIST \"%dp0%\\node.exe\" (\r\n  \"%dp0%\\node.exe\" \"%dp0%\\node_modules\\pkg\\cli.js\" %*\r\n)\r\n",
        )
        .expect("write cmd");

        let unwrapped = unwrap_npm_cmd_shim(&shim_cmd).expect("unwrap script shim");
        assert_eq!(unwrapped.0, node_bin);
        assert_eq!(unwrapped.1, Some(script_js));

        let native_exe = dir.join("claude.exe");
        let native_cmd = dir.join("claude.cmd");
        fs::write(&native_exe, b"MZ").expect("write native exe");
        fs::write(&native_cmd, "@ECHO off\r\n\"%dp0%\\claude.exe\" %*\r\n")
            .expect("write native cmd");
        let unwrapped_native = unwrap_npm_cmd_shim(&native_cmd).expect("unwrap native shim");
        assert_eq!(unwrapped_native.0, native_exe);
        assert_eq!(unwrapped_native.1, None);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn forward_continue_to_cuemesh_rejects_empty_receipt_as_uncertain() {
        use std::io::{BufRead, BufReader};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback");
        let addr = listener.local_addr().expect("local addr");
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept");
            let mut reader = BufReader::new(stream.try_clone().expect("clone"));
            let mut line = String::new();
            loop {
                line.clear();
                if reader.read_line(&mut line).unwrap_or(0) == 0 || line.trim().is_empty() {
                    break;
                }
            }
            let resp = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}";
            stream.write_all(resp.as_bytes()).expect("write empty json");
        });

        let endpoint = format!("http://{addr}");
        let err = forward_continue_to_cuemesh(
            &endpoint,
            CueMeshContinuation {
                canon: "codex",
                external_id: "thr-empty",
                prompt: "Hello",
                target_backend: None,
                mode: "resume",
                file_path: None,
                agent_id: None,
                plan_only: false,
                idempotency_key: "idem-empty-1",
            },
        )
        .unwrap_err();
        assert!(err.contains("invalid continuation receipt"), "got: {err}");
        assert!(err.contains("idem-empty-1"), "got: {err}");
        server.join().expect("server thread");
    }

    #[test]
    fn validate_continue_guard_normalizes_native_alias() {
        assert_eq!(
            validate_continue_guard("codex", Some("native"), Some("resume")).unwrap(),
            ("codex", "resume".to_string())
        );
        assert_eq!(
            normalize_target_backend("codex", "native"),
            "codex".to_string()
        );
        assert_eq!(
            normalize_target_backend("codex", "claude-code"),
            "claude-code".to_string()
        );
    }

    #[test]
    fn validate_local_cli_continue_options_rejects_plan_only_and_cuemesh_options() {
        assert!(validate_local_cli_continue_options(
            "codex",
            None,
            "resume",
            None,
            None,
            Some(false),
            None,
        )
        .is_ok());
        assert!(validate_local_cli_continue_options(
            "claude-code",
            Some("native"),
            "resume",
            Some("  "),
            Some(""),
            None,
            Some(" "),
        )
        .is_ok());

        let plan_err = validate_local_cli_continue_options(
            "codex",
            None,
            "resume",
            None,
            None,
            Some(true),
            None,
        )
        .unwrap_err();
        assert!(plan_err.contains("plan_only"), "got: {plan_err}");

        let opts_err = validate_local_cli_continue_options(
            "codex",
            None,
            "resume",
            Some("/tmp/session.jsonl"),
            Some("agent-1"),
            Some(false),
            Some("idem-1"),
        )
        .unwrap_err();
        for key in ["file_path", "agent_id", "idempotency_key"] {
            assert!(opts_err.contains(key), "missing {key} in: {opts_err}");
        }

        assert!(validate_local_cli_continue_options(
            "codex",
            Some("claude-code"),
            "resume",
            None,
            None,
            None,
            None,
        )
        .is_err());
        assert!(
            validate_local_cli_continue_options("codex", None, "fork", None, None, None, None,)
                .is_err()
        );
        assert!(validate_local_cli_continue_options(
            "codebuddy",
            None,
            "resume",
            None,
            None,
            None,
            None,
        )
        .is_err());
    }
}
