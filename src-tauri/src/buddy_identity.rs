//! Global `DCC Buddy` identity state, cascading config/manifest/memory synchronization,
//! and verification across Desktop windows, embedded CueMesh, Feed, Tray, and Personal Memory.
//!
//! Design invariants:
//! - Unified default companion name is `DCC Buddy` (replacing fragmented legacy defaults such as
//!   `Voxy`, `Voxy Lead`, and `光仔` while keeping internal storage IDs like `voxy-lead` and
//!   `personal_voxy-lead` stable so existing chat timelines and memory files are never orphaned).
//! - Any user rename updates ONE canonical global state (`~/.dcc-buddy/buddy-identity.json` +
//!   in-process `RwLock`), cascades into:
//!   1. Desktop manifest YAML (`desktop-voxy-lead.cuemesh.yaml`, backup-first `.bak`)
//!   2. Live CueMesh agent profile (`PATCH /api/v1/agents/voxy-lead`) & personal identity endpoint
//!   3. Personal Memory workspace (`IDENTITY.md`, `SOUL.md`, `HEARTBEAT.md`, `MEMORY.md`, curated
//!      `memory/*.md` topic notes) with post-write verification
//!   4. Native shell surfaces (main window title, system tray menu, Feed author/digest headers)
//!   5. All frontend windows via `buddy-identity://changed` and `buddy://event` (`agent_renamed`)

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{OnceLock, RwLock};
use std::time::Duration;

use chrono::Utc;
use reqwest::header::{AUTHORIZATION, ETAG, IF_MATCH};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, Emitter, Manager, Runtime, Wry};
use uuid::Uuid;

pub const DEFAULT_BUDDY_NAME: &str = "DCC Buddy";
pub const DEFAULT_LEAD_AGENT_ID: &str = "voxy-lead";
pub const LEGACY_DEFAULT_NAMES: &[&str] = &["Voxy Lead", "Voxy", "光仔"];

pub const DEFAULT_ROLE: &str = "跨桌面端与 DCC 创作环境的个人 AI 伙伴 (Personal Agent)";
pub const DEFAULT_CHARACTER: &str = "沉稳、敏锐、懂制作管线与工程细节，先求证真实状态再给结论";
pub const DEFAULT_VIBE: &str = "简洁直接、无 AI 套话、结构化表达";

const IDENTITY_POLICY_BEGIN: &str = "<!-- BEGIN_GLOBAL_BUDDY_IDENTITY -->";
const IDENTITY_POLICY_END: &str = "<!-- END_GLOBAL_BUDDY_IDENTITY -->";
const ROUTING_APPENDIX_MARKER: &str = "[DCC-MCP Desktop Runtime Routing]";

pub const EVENT_BUDDY_IDENTITY_CHANGED: &str = "buddy-identity://changed";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BuddyIdentityConfig {
    pub name: String,
    #[serde(default)]
    pub previous_names: Vec<String>,
    #[serde(default)]
    pub customized: bool,
    pub description: String,
    pub role: String,
    pub character: String,
    pub vibe: String,
    pub updated_at: String,
}

impl Default for BuddyIdentityConfig {
    fn default() -> Self {
        Self::for_name(DEFAULT_BUDDY_NAME, false)
    }
}

impl BuddyIdentityConfig {
    pub fn for_name(name: &str, customized: bool) -> Self {
        let clean = sanitize_buddy_name(name).unwrap_or_else(|| DEFAULT_BUDDY_NAME.to_string());
        Self {
            description: build_default_description(&clean),
            name: clean,
            previous_names: Vec::new(),
            customized,
            role: DEFAULT_ROLE.to_string(),
            character: DEFAULT_CHARACTER.to_string(),
            vibe: DEFAULT_VIBE.to_string(),
            updated_at: Utc::now().to_rfc3339(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MemoryIdentityVerification {
    pub verified: bool,
    pub workspace_path: String,
    pub identity_md_name: String,
    pub soul_md_synced: bool,
    pub memory_md_synced: bool,
    pub heartbeat_md_synced: bool,
    pub manifest_synced: bool,
    pub stale_references_remaining: usize,
    pub checked_files: Vec<String>,
    pub issues: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuddyIdentitySnapshot {
    pub config: BuddyIdentityConfig,
    pub verification: MemoryIdentityVerification,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuddyIdentitySyncReport {
    pub config: BuddyIdentityConfig,
    pub previous_name: String,
    pub manifest_updated: bool,
    pub cuemesh_profile_synced: bool,
    pub cuemesh_identity_synced: bool,
    pub memory_files_updated: Vec<String>,
    pub verification: MemoryIdentityVerification,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UpdateBuddyIdentityRequest {
    pub name: Option<String>,
    pub description: Option<String>,
    pub role: Option<String>,
    pub character: Option<String>,
    pub vibe: Option<String>,
    #[serde(default)]
    pub reset_to_default: bool,
}

static GLOBAL_IDENTITY: OnceLock<RwLock<BuddyIdentityConfig>> = OnceLock::new();

fn identity_lock() -> &'static RwLock<BuddyIdentityConfig> {
    GLOBAL_IDENTITY.get_or_init(|| {
        let loaded =
            load_persisted_identity_at(&resolve_identity_config_path()).unwrap_or_default();
        RwLock::new(loaded)
    })
}

pub fn current_buddy_identity() -> BuddyIdentityConfig {
    identity_lock()
        .read()
        .map(|guard| guard.clone())
        .unwrap_or_default()
}

pub fn current_buddy_name() -> String {
    let name = current_buddy_identity().name;
    sanitize_buddy_name(&name).unwrap_or_else(|| DEFAULT_BUDDY_NAME.to_string())
}

fn set_in_memory_identity(config: BuddyIdentityConfig) {
    if let Ok(mut guard) = identity_lock().write() {
        *guard = config;
    }
}

pub fn sanitize_buddy_name(raw: &str) -> Option<String> {
    let compact: String = raw
        .chars()
        .filter(|c| !c.is_control() && *c != '<' && *c != '>' && *c != '"' && *c != '`')
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let trimmed = compact.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(trimmed.chars().take(48).collect())
}

pub fn is_legacy_default_name(name: &str) -> bool {
    let trimmed = name.trim();
    LEGACY_DEFAULT_NAMES
        .iter()
        .any(|legacy| legacy.eq_ignore_ascii_case(trimmed))
}

pub fn build_default_description(name: &str) -> String {
    let clean = sanitize_buddy_name(name).unwrap_or_else(|| DEFAULT_BUDDY_NAME.to_string());
    format!(
        "{clean} 个人工作室主智能体（支持无限时间线、长期记忆、内置侧边栏浏览器与 DCC/CUA 协同）"
    )
}

pub fn build_lead_instructions(name: &str) -> String {
    let clean = sanitize_buddy_name(name).unwrap_or_else(|| DEFAULT_BUDDY_NAME.to_string());
    format!(
        "You are {clean}, the unified Personal Studio Lead Agent inside {clean} Desktop.\n\
         Always refer to yourself as {clean} in replies, status updates, plans, proposals, and memory summaries.\n\
         Discover live DCC instances through the local DCC-MCP Gateway (`dccmcp`) and prefer typed host tools first.\n\
         {}",
        build_desktop_routing_appendix(&clean)
    )
}

pub fn build_desktop_routing_appendix(name: &str) -> String {
    let clean = sanitize_buddy_name(name).unwrap_or_else(|| DEFAULT_BUDDY_NAME.to_string());
    format!(
        "{ROUTING_APPENDIX_MARKER}\n\
         Active Desktop Companion Name: {clean}\n\
         Environment-aware automation priority when running inside {clean} Desktop (`DCC_MCP_RUNTIME_SURFACE=desktop_sidebar`, `DCC_MCP_SIDEBAR_BROWSER=1`):\n\
         1. Live DCC scene/asset operations: query live DCC instances via `dccmcp` and prefer typed DCC-MCP host tools first.\n\
         2. Web browsing, web research, dashboards, forms, and web auth sessions: ALWAYS prefer the built-in sidebar browser (`sidebar_browser_*` MCP tools) by default — reuse an open sidebar tab (`sidebar_browser_get_tab_context` for fast reads, `sidebar_browser_snapshot` + `sidebar_browser_click`/`sidebar_browser_type` for interactions) or open a new sidebar tab with `sidebar_browser_open` instead of launching external Chrome/Edge or `dcc-cua`.\n\
         3. Protected boundaries (login/SSO/MFA/CAPTCHA/payment): NEVER automate credentials or bypass challenges — call `sidebar_browser_request_handoff` so the user completes the step in the sidebar browser.\n\
         4. External Chrome/Edge windows, native desktop applications, DCC UI without typed tool coverage, or explicit user `dcc-cua` requests: use scoped `dcc-cua` / `ui-control` with exact PID/HWND binding and P0 YieldOverlay handoff."
    )
}

pub fn append_routing_instructions_if_missing(existing: Option<&str>, name: &str) -> String {
    let appendix = build_desktop_routing_appendix(name);
    let Some(raw) = existing.map(str::trim).filter(|s| !s.is_empty()) else {
        return build_lead_instructions(name);
    };
    if let Some(marker_pos) = raw.find(ROUTING_APPENDIX_MARKER) {
        let prefix = raw[..marker_pos].trim_end();
        if prefix.is_empty() {
            return appendix;
        }
        return format!("{prefix}\n\n{appendix}");
    }
    format!("{raw}\n\n{appendix}")
}

fn resolve_dcc_buddy_root() -> PathBuf {
    if let Some(explicit) = std::env::var_os("DCC_BUDDY_DATA_DIR").filter(|v| !v.is_empty()) {
        return PathBuf::from(explicit);
    }
    let home = if cfg!(windows) {
        std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))
    } else {
        std::env::var_os("HOME")
    };
    home.map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join(".dcc-buddy")
}

pub fn resolve_identity_config_path() -> PathBuf {
    resolve_dcc_buddy_root().join("buddy-identity.json")
}

fn atomic_write_with_optional_backup(
    path: &Path,
    content: &str,
    backup_if_exists: bool,
) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|err| format!("Failed creating directory {}: {err}", parent.display()))?;
    }
    if backup_if_exists && path.is_file() {
        let backup = path.with_extension(format!(
            "{}.bak",
            path.extension().and_then(|e| e.to_str()).unwrap_or("file")
        ));
        let _ = fs::copy(path, backup);
    }
    let tmp = path.with_extension(format!("tmp.{}", Uuid::new_v4().simple()));
    fs::write(&tmp, content.as_bytes())
        .map_err(|err| format!("Failed writing temp file {}: {err}", tmp.display()))?;
    fs::rename(&tmp, path).map_err(|err| {
        let _ = fs::remove_file(&tmp);
        format!("Failed committing {}: {err}", path.display())
    })?;
    Ok(())
}

fn load_persisted_identity_at(path: &Path) -> Option<BuddyIdentityConfig> {
    let raw = fs::read_to_string(path).ok()?;
    let mut cfg = serde_json::from_str::<BuddyIdentityConfig>(&raw).ok()?;
    let clean = sanitize_buddy_name(&cfg.name)?;
    if !cfg.customized && is_legacy_default_name(&clean) {
        cfg.name = DEFAULT_BUDDY_NAME.to_string();
        cfg.description = build_default_description(DEFAULT_BUDDY_NAME);
    } else {
        cfg.name = clean;
    }
    if cfg.description.trim().is_empty() {
        cfg.description = build_default_description(&cfg.name);
    }
    if cfg.role.trim().is_empty() {
        cfg.role = DEFAULT_ROLE.to_string();
    }
    if cfg.character.trim().is_empty() {
        cfg.character = DEFAULT_CHARACTER.to_string();
    }
    if cfg.vibe.trim().is_empty() {
        cfg.vibe = DEFAULT_VIBE.to_string();
    }
    Some(cfg)
}

fn save_persisted_identity_at(path: &Path, config: &BuddyIdentityConfig) -> Result<(), String> {
    let body = serde_json::to_string_pretty(config)
        .map_err(|err| format!("Failed serializing buddy identity: {err}"))?;
    atomic_write_with_optional_backup(path, &format!("{body}\n"), true)
}

pub fn parse_identity_md_name(identity_md: &str) -> String {
    for line in identity_md.lines() {
        let trimmed = line.trim();
        for prefix in ["- **Name**:", "- Name:", "**Name**:", "Name:"] {
            if let Some(rest) = trimmed.strip_prefix(prefix) {
                let clean = rest.trim();
                if !clean.is_empty() {
                    return clean.to_string();
                }
            }
        }
    }
    DEFAULT_BUDDY_NAME.to_string()
}

fn build_default_identity_md(config: &BuddyIdentityConfig) -> String {
    format!(
        "# IDENTITY.md\n\n\
         - **Name**: {}\n\
         - **Role**: {}\n\
         - **Character**: {}\n\
         - **Vibe**: {}\n",
        config.name, config.role, config.character, config.vibe
    )
}

fn build_default_soul_md(name: &str) -> String {
    format!(
        "# SOUL.md\n\n\
         ## Core Operating Principles\n\n\
         - **真实优先**：始终以当前回合实时探测到的 DCC-MCP Gateway 与工具输出为准，绝不把旧消息里的端口或缓存状态当成当前事实。\n\
         - **主动分担**：在定时巡检与主动心跳（Proactive Pulse）中，提前发现场景异常、命名偏移或待跟进事项，并用简短可操作卡片汇报。\n\
         - **克制排版**：使用清晰的 GFM 表格、列表、引用与代码块，不堆砌装饰性 Emoji。\n\
         - **跨端一致**：无论用户在桌面端、DCC 面板还是企微/微信/飞书/钉钉里对话，始终以 **{name}** 的同一份人格与长期记忆服务。\n\n\
         {}\n",
        build_soul_identity_policy_block(name)
    )
}

fn build_soul_identity_policy_block(name: &str) -> String {
    format!(
        "{IDENTITY_POLICY_BEGIN}\n\
         ## Global Companion Identity ({name})\n\
         - GLOBAL IDENTITY POLICY: Your unified display name across Desktop, DCC host panels, IM channels, Feed proposals, and long-term memory is **{name}**. Always refer to yourself as **{name}** and keep descriptions, summaries, and configuration references aligned with **{name}**.\n\
         {IDENTITY_POLICY_END}"
    )
}

fn build_default_heartbeat_md() -> String {
    "# HEARTBEAT.md\n\n\
     <!-- 主动心跳检查清单：当主动轮询触发时，按此清单快速检查并以精简摘要汇报 -->\n\n\
     1. 调用 `inspect_live_scenes` 检查当前在线 DCC 实例是否有异常节点、零灯光或待保存场景。\n\
     2. 回顾 `MEMORY.md` 中最近的待办约定或导出规范，给出 1-2 条简短可执行的下一步建议。\n"
        .to_string()
}

fn build_default_memory_md() -> String {
    "# MEMORY.md\n\n\
     <!-- Curated long-term memory loaded into every turn (max 200 lines / 24 KB). Shared across Desktop and DCC hosts. -->\n\n\
     ## Facts\n"
        .to_string()
}

fn build_canonical_memory_identity_fact(name: &str) -> String {
    let today = Utc::now().format("%Y-%m-%d").to_string();
    format!(
        "- {today} · [identity] 全局智能体名称统一为「{name}」；跨桌面端、DCC 面板、IM 渠道、Feed 订阅与长期记忆文档均以「{name}」自称并同步配置。"
    )
}

fn is_ascii_ident_boundary_char(ch: char) -> bool {
    ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-' | '/' | '.' | ':')
}

fn is_url_start(s: &str) -> bool {
    s.starts_with("http://")
        || s.starts_with("https://")
        || s.starts_with("s3://")
        || s.starts_with("dcc://")
        || s.starts_with("dcc-sidebar-tab://")
        || s.starts_with("cuemesh://")
}

/// Replaces stale self-name references inside prose while preserving fenced code blocks,
/// inline backtick spans, URLs, and hyphenated/underscored technical identifiers (`voxy-lead`,
/// `dcc-buddy`, etc.).
pub fn replace_self_name_in_prose(text: &str, old_names: &[String], new_name: &str) -> String {
    let new_clean = new_name.trim();
    if new_clean.is_empty() || old_names.is_empty() {
        return text.to_string();
    }

    let mut targets: Vec<String> = old_names
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| {
            !s.is_empty()
                && !s.eq_ignore_ascii_case(new_clean)
                && !new_clean
                    .to_ascii_lowercase()
                    .contains(&s.to_ascii_lowercase())
        })
        .collect();
    targets.sort_by_key(|a| std::cmp::Reverse(a.len()));
    targets.dedup_by(|a, b| a.eq_ignore_ascii_case(b));

    if targets.is_empty() {
        return text.to_string();
    }

    let mut out_lines = Vec::new();
    let mut in_fence = false;
    for line in text.split('\n') {
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") {
            in_fence = !in_fence;
            out_lines.push(line.to_string());
            continue;
        }
        if in_fence {
            out_lines.push(line.to_string());
            continue;
        }
        out_lines.push(replace_line_outside_code_and_urls(
            line, &targets, new_clean,
        ));
    }
    out_lines.join("\n")
}

fn replace_line_outside_code_and_urls(line: &str, targets: &[String], new_name: &str) -> String {
    let mut out = String::with_capacity(line.len() + 16);
    let mut i = 0usize;
    let bytes = line.as_bytes();
    let mut in_backticks = false;

    while i < bytes.len() {
        if bytes[i] == b'`' {
            in_backticks = !in_backticks;
            out.push('`');
            i += 1;
            continue;
        }
        if in_backticks {
            let ch = line[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
            continue;
        }

        let rest = &line[i..];
        if is_url_start(rest) {
            let mut end = i;
            while end < bytes.len() {
                let ch = line[end..].chars().next().unwrap();
                if ch.is_whitespace() || matches!(ch, ')' | ']' | '>' | '"' | '\'') {
                    break;
                }
                end += ch.len_utf8();
            }
            out.push_str(&line[i..end]);
            i = end;
            continue;
        }

        // Preserve already-matching new_name so overlapping prefixes do not double-replace.
        if starts_with_ignore_ascii_case(rest, new_name) {
            let end = i + new_name.len();
            if boundary_ok(line, i, end, new_name) {
                out.push_str(&line[i..end]);
                i = end;
                continue;
            }
        }

        let mut matched: Option<usize> = None;
        for target in targets {
            if starts_with_ignore_ascii_case(rest, target) {
                let end = i + target.len();
                if boundary_ok(line, i, end, target) {
                    matched = Some(end);
                    break;
                }
            }
        }

        if let Some(end) = matched {
            out.push_str(new_name);
            i = end;
        } else {
            let ch = rest.chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    out
}

fn starts_with_ignore_ascii_case(haystack: &str, needle: &str) -> bool {
    if haystack.len() < needle.len() || !haystack.is_char_boundary(needle.len()) {
        return false;
    }
    haystack[..needle.len()].eq_ignore_ascii_case(needle)
}

fn boundary_ok(line: &str, start: usize, end: usize, token: &str) -> bool {
    if !token.is_ascii() {
        return true;
    }
    let prev_ok = line[..start]
        .chars()
        .next_back()
        .is_none_or(|ch| !is_ascii_ident_boundary_char(ch));
    let next_ok = line[end..]
        .chars()
        .next()
        .is_none_or(|ch| !is_ascii_ident_boundary_char(ch));
    prev_ok && next_ok
}

fn count_stale_self_references_in_prose(text: &str, old_names: &[String], new_name: &str) -> usize {
    let new_clean = new_name.trim();
    let targets: Vec<String> = old_names
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| {
            !s.is_empty()
                && !s.eq_ignore_ascii_case(new_clean)
                && !new_clean
                    .to_ascii_lowercase()
                    .contains(&s.to_ascii_lowercase())
        })
        .collect();
    if targets.is_empty() {
        return 0;
    }
    let sentinel = "__DCC_BUDDY_STALE_MATCH__";
    let replaced = replace_self_name_in_prose(text, &targets, sentinel);
    replaced.matches(sentinel).count()
}

fn upsert_soul_identity_policy(content: &str, name: &str) -> String {
    let block = build_soul_identity_policy_block(name);
    if let (Some(start), Some(end)) = (
        content.find(IDENTITY_POLICY_BEGIN),
        content.find(IDENTITY_POLICY_END),
    ) {
        if end >= start {
            let end_idx = end + IDENTITY_POLICY_END.len();
            let before = content[..start].trim_end();
            let after = content[end_idx..].trim_start();
            let mut joined = String::new();
            if !before.is_empty() {
                joined.push_str(before);
                joined.push_str("\n\n");
            }
            joined.push_str(&block);
            if !after.is_empty() {
                joined.push_str("\n\n");
                joined.push_str(after);
            }
            joined.push('\n');
            return joined;
        }
    }
    let trimmed = content.trim_end();
    if trimmed.is_empty() {
        format!("{block}\n")
    } else {
        format!("{trimmed}\n\n{block}\n")
    }
}

fn upsert_memory_identity_fact(content: &str, name: &str) -> String {
    let fact_line = build_canonical_memory_identity_fact(name);
    let mut lines: Vec<String> = content.lines().map(str::to_string).collect();
    lines.retain(|line| {
        let trimmed = line.trim();
        !(trimmed.starts_with('-')
            && trimmed.contains("[identity]")
            && (trimmed.contains("全局智能体名称")
                || trimmed
                    .to_ascii_lowercase()
                    .contains("global companion name")
                || trimmed.to_ascii_lowercase().contains("identity name")))
    });

    if let Some(facts_idx) = lines
        .iter()
        .position(|line| line.trim().eq_ignore_ascii_case("## Facts"))
    {
        lines.insert(facts_idx + 1, fact_line);
    } else {
        if !lines.is_empty() && !lines.last().is_some_and(|l| l.trim().is_empty()) {
            lines.push(String::new());
        }
        lines.push("## Facts".to_string());
        lines.push(fact_line);
    }
    format!("{}\n", lines.join("\n").trim_end())
}

fn upsert_identity_md(
    existing: Option<&str>,
    config: &BuddyIdentityConfig,
    replace_names: &[String],
) -> String {
    let base = match existing.map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => replace_self_name_in_prose(raw, replace_names, &config.name),
        None => return build_default_identity_md(config),
    };
    let mut lines: Vec<String> = base.lines().map(str::to_string).collect();
    let fields = [
        ("Name", config.name.as_str()),
        ("Role", config.role.as_str()),
        ("Character", config.character.as_str()),
        ("Vibe", config.vibe.as_str()),
    ];
    for (label, value) in fields {
        let prefix = format!("- **{label}**:");
        if let Some(existing_line) = lines
            .iter_mut()
            .find(|line| line.trim_start().starts_with(&prefix))
        {
            *existing_line = format!("{prefix} {value}");
        } else if label == "Name" {
            let insert_at = usize::from(
                lines
                    .first()
                    .is_some_and(|first| first.trim_start().starts_with('#')),
            );
            lines.insert(insert_at, format!("{prefix} {value}"));
        } else {
            lines.push(format!("{prefix} {value}"));
        }
    }
    format!("{}\n", lines.join("\n").trim_end())
}

fn collect_replacement_candidates(
    config: &BuddyIdentityConfig,
    extra_previous: &[String],
) -> Vec<String> {
    let mut set = BTreeSet::new();
    for legacy in LEGACY_DEFAULT_NAMES {
        set.insert((*legacy).to_string());
    }
    for prev in &config.previous_names {
        if !prev.trim().is_empty() {
            set.insert(prev.trim().to_string());
        }
    }
    for prev in extra_previous {
        if !prev.trim().is_empty() {
            set.insert(prev.trim().to_string());
        }
    }
    set.into_iter()
        .filter(|candidate| !candidate.eq_ignore_ascii_case(&config.name))
        .collect()
}

/// Updates the desktop-owned lead manifest YAML (`desktop-voxy-lead.cuemesh.yaml`) with the
/// active companion name, description, and environment-aware instructions (backup-first `.bak`).
pub fn sync_lead_manifest_file(
    manifests_dir: &Path,
    config: &BuddyIdentityConfig,
    replace_names: &[String],
) -> Result<bool, String> {
    let manifest_path = manifests_dir.join("desktop-voxy-lead.cuemesh.yaml");
    if !manifest_path.is_file() {
        return Ok(false);
    }
    let raw = fs::read_to_string(&manifest_path)
        .map_err(|err| format!("Failed reading {}: {err}", manifest_path.display()))?;
    let mut lines: Vec<String> = Vec::new();
    let mut in_instructions = false;
    let mut saw_name = false;
    let mut saw_desc = false;
    let mut saw_instructions = false;
    let desired_instructions = build_lead_instructions(&config.name);

    for line in raw.lines() {
        if in_instructions {
            if line.starts_with("      ") || line.trim().is_empty() {
                continue;
            }
            in_instructions = false;
        }

        if line.trim_start().starts_with("name:") && line.starts_with("    ") && !saw_name {
            saw_name = true;
            lines.push(format!("    name: {}", yaml_quote_if_needed(&config.name)));
            continue;
        }
        if line.trim_start().starts_with("description:") && line.starts_with("    ") && !saw_desc {
            saw_desc = true;
            lines.push(format!(
                "    description: {}",
                yaml_quote_if_needed(&config.description)
            ));
            continue;
        }
        if line.trim_start().starts_with("instructions:")
            && line.starts_with("    ")
            && !saw_instructions
        {
            saw_instructions = true;
            in_instructions = true;
            lines.push("    instructions: |".to_string());
            for inst_line in desired_instructions.lines() {
                lines.push(format!("      {inst_line}"));
            }
            continue;
        }
        lines.push(replace_self_name_in_prose(
            line,
            replace_names,
            &config.name,
        ));
    }

    let updated = format!("{}\n", lines.join("\n").trim_end());
    if updated == raw {
        return Ok(false);
    }
    atomic_write_with_optional_backup(&manifest_path, &updated, true)?;
    Ok(true)
}

fn yaml_quote_if_needed(value: &str) -> String {
    let needs_quotes = value.contains(':')
        || value.contains('#')
        || value.contains('"')
        || value.contains('\'')
        || value.starts_with(' ')
        || value.ends_with(' ');
    if !needs_quotes {
        return value.to_string();
    }
    let escaped = value.replace('\\', "\\\\").replace('"', "\\\"");
    format!("\"{escaped}\"")
}

/// Synchronizes personal memory documents (`IDENTITY.md`, `SOUL.md`, `HEARTBEAT.md`, `MEMORY.md`,
/// and curated `memory/*.md` topic notes) under `<cuemesh_home>/personal/`.
pub fn sync_personal_memory_workspaces(
    cuemesh_home: &Path,
    config: &BuddyIdentityConfig,
    replace_names: &[String],
) -> Result<Vec<String>, String> {
    let personal_base = cuemesh_home.join("personal");
    let lead_root = personal_base.join(DEFAULT_LEAD_AGENT_ID);
    fs::create_dir_all(lead_root.join("memory").join("log"))
        .map_err(|err| format!("Failed creating personal memory workspace: {err}"))?;

    let mut updated_files = Vec::new();
    sync_single_memory_workspace(&lead_root, config, replace_names, true, &mut updated_files)?;

    // Also migrate any sibling personal workspaces whose IDENTITY.md still holds untouched legacy
    // default names (e.g. `Voxy` or `光仔`) or matches one of the previous global names.
    if let Ok(entries) = fs::read_dir(&personal_base) {
        for entry in entries.flatten() {
            let dir = entry.path();
            if !dir.is_dir() || dir == lead_root {
                continue;
            }
            let identity_path = dir.join("IDENTITY.md");
            let Ok(identity_raw) = fs::read_to_string(&identity_path) else {
                continue;
            };
            let current_name = parse_identity_md_name(&identity_raw);
            let should_sync = is_legacy_default_name(&current_name)
                || replace_names
                    .iter()
                    .any(|old| old.eq_ignore_ascii_case(&current_name));
            if should_sync {
                let _ = sync_single_memory_workspace(
                    &dir,
                    config,
                    replace_names,
                    false,
                    &mut updated_files,
                );
            }
        }
    }

    Ok(updated_files)
}

fn sync_single_memory_workspace(
    root: &Path,
    config: &BuddyIdentityConfig,
    replace_names: &[String],
    is_lead: bool,
    updated_files: &mut Vec<String>,
) -> Result<(), String> {
    let workspace_label = root
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(DEFAULT_LEAD_AGENT_ID);

    // 1. IDENTITY.md
    let identity_path = root.join("IDENTITY.md");
    let old_identity = fs::read_to_string(&identity_path).ok();
    let new_identity = upsert_identity_md(old_identity.as_deref(), config, replace_names);
    if old_identity.as_deref() != Some(new_identity.as_str()) {
        atomic_write_with_optional_backup(&identity_path, &new_identity, false)?;
        updated_files.push(format!("{workspace_label}/IDENTITY.md"));
    }

    // 2. SOUL.md
    let soul_path = root.join("SOUL.md");
    let old_soul = fs::read_to_string(&soul_path).ok();
    let new_soul = match old_soul.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => {
            let cleaned = replace_self_name_in_prose(raw, replace_names, &config.name);
            upsert_soul_identity_policy(&cleaned, &config.name)
        }
        None => build_default_soul_md(&config.name),
    };
    if old_soul.as_deref() != Some(new_soul.as_str()) {
        atomic_write_with_optional_backup(&soul_path, &new_soul, false)?;
        updated_files.push(format!("{workspace_label}/SOUL.md"));
    }

    // 3. HEARTBEAT.md
    let heartbeat_path = root.join("HEARTBEAT.md");
    let old_hb = fs::read_to_string(&heartbeat_path).ok();
    let new_hb = match old_hb.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => format!(
            "{}\n",
            replace_self_name_in_prose(raw, replace_names, &config.name).trim_end()
        ),
        None => build_default_heartbeat_md(),
    };
    if old_hb.as_deref() != Some(new_hb.as_str()) {
        atomic_write_with_optional_backup(&heartbeat_path, &new_hb, false)?;
        updated_files.push(format!("{workspace_label}/HEARTBEAT.md"));
    }

    // 4. MEMORY.md
    let mem_path = root.join("MEMORY.md");
    let old_mem = fs::read_to_string(&mem_path).ok();
    let base_mem = match old_mem.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => replace_self_name_in_prose(raw, replace_names, &config.name),
        None => build_default_memory_md(),
    };
    let new_mem = if is_lead {
        upsert_memory_identity_fact(&base_mem, &config.name)
    } else {
        format!("{}\n", base_mem.trim_end())
    };
    if old_mem.as_deref() != Some(new_mem.as_str()) {
        atomic_write_with_optional_backup(&mem_path, &new_mem, false)?;
        updated_files.push(format!("{workspace_label}/MEMORY.md"));
    }

    // 5. Curated topic notes (`memory/*.md`, excluding `archive.md` and `memory/log/*.md`)
    let topics_dir = root.join("memory");
    if let Ok(entries) = fs::read_dir(&topics_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let Some(fname) = path.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            if !fname.ends_with(".md") || fname.eq_ignore_ascii_case("archive.md") {
                continue;
            }
            if let Ok(raw) = fs::read_to_string(&path) {
                let updated = replace_self_name_in_prose(&raw, replace_names, &config.name);
                if updated != raw {
                    atomic_write_with_optional_backup(&path, &updated, false)?;
                    updated_files.push(format!("{workspace_label}/memory/{fname}"));
                }
            }
        }
    }

    Ok(())
}

/// Reads back the personal memory workspace and manifest on disk and verifies every core document
/// matches the expected global Buddy identity with zero stale self-references.
pub fn verify_memory_and_manifest(
    cuemesh_home: &Path,
    config: &BuddyIdentityConfig,
) -> MemoryIdentityVerification {
    let lead_root = cuemesh_home.join("personal").join(DEFAULT_LEAD_AGENT_ID);
    let replace_names = collect_replacement_candidates(config, &[]);
    let mut checked_files = Vec::new();
    let mut issues = Vec::new();
    let mut stale_total = 0usize;

    let identity_path = lead_root.join("IDENTITY.md");
    let identity_raw = fs::read_to_string(&identity_path).unwrap_or_default();
    let identity_md_name = parse_identity_md_name(&identity_raw);
    checked_files.push("IDENTITY.md".to_string());
    if identity_md_name != config.name {
        issues.push(format!(
            "IDENTITY.md name mismatch: expected '{}', found '{}'",
            config.name, identity_md_name
        ));
    }
    stale_total +=
        count_stale_self_references_in_prose(&identity_raw, &replace_names, &config.name);

    let soul_path = lead_root.join("SOUL.md");
    let soul_raw = fs::read_to_string(&soul_path).unwrap_or_default();
    checked_files.push("SOUL.md".to_string());
    let soul_md_synced = soul_raw.contains(IDENTITY_POLICY_BEGIN)
        && soul_raw.contains(&format!("**{}**", config.name));
    if !soul_md_synced {
        issues.push("SOUL.md is missing synchronized global identity policy block".to_string());
    }
    stale_total += count_stale_self_references_in_prose(&soul_raw, &replace_names, &config.name);

    let mem_path = lead_root.join("MEMORY.md");
    let mem_raw = fs::read_to_string(&mem_path).unwrap_or_default();
    checked_files.push("MEMORY.md".to_string());
    let memory_md_synced = mem_raw.contains("[identity]") && mem_raw.contains(&config.name);
    if !memory_md_synced {
        issues.push("MEMORY.md is missing canonical [identity] fact for active name".to_string());
    }
    stale_total += count_stale_self_references_in_prose(&mem_raw, &replace_names, &config.name);

    let hb_path = lead_root.join("HEARTBEAT.md");
    let hb_raw = fs::read_to_string(&hb_path).unwrap_or_default();
    checked_files.push("HEARTBEAT.md".to_string());
    let hb_stale = count_stale_self_references_in_prose(&hb_raw, &replace_names, &config.name);
    stale_total += hb_stale;
    let heartbeat_md_synced = !hb_raw.trim().is_empty() && hb_stale == 0;
    if !heartbeat_md_synced {
        issues.push("HEARTBEAT.md is empty or retains stale self-name references".to_string());
    }

    let manifest_path = cuemesh_home
        .join("manifests")
        .join("desktop-voxy-lead.cuemesh.yaml");
    let manifest_synced = if manifest_path.is_file() {
        checked_files.push("manifests/desktop-voxy-lead.cuemesh.yaml".to_string());
        let m_raw = fs::read_to_string(&manifest_path).unwrap_or_default();
        let has_name = m_raw.contains(&format!("name: {}", yaml_quote_if_needed(&config.name)));
        let m_stale = count_stale_self_references_in_prose(&m_raw, &replace_names, &config.name);
        stale_total += m_stale;
        if !has_name || m_stale > 0 {
            issues.push(
                "desktop-voxy-lead.cuemesh.yaml is out of sync with active identity".to_string(),
            );
        }
        has_name && m_stale == 0
    } else {
        true
    };

    if stale_total > 0 {
        issues.push(format!(
            "{stale_total} stale self-name reference(s) remain across checked files"
        ));
    }

    MemoryIdentityVerification {
        verified: issues.is_empty(),
        workspace_path: lead_root.display().to_string(),
        identity_md_name,
        soul_md_synced,
        memory_md_synced,
        heartbeat_md_synced,
        manifest_synced,
        stale_references_remaining: stale_total,
        checked_files,
        issues,
    }
}

/// Ensures global Buddy identity is initialized, migrates untouched legacy `Voxy` defaults to
/// `DCC Buddy` on boot, and aligns manifest + memory files with the canonical global state.
pub fn ensure_boot_identity_synced(cuemesh_home: &Path) -> Result<BuddyIdentityConfig, String> {
    let cfg_path = resolve_identity_config_path();
    let lead_identity_path = cuemesh_home
        .join("personal")
        .join(DEFAULT_LEAD_AGENT_ID)
        .join("IDENTITY.md");

    let mut config = match load_persisted_identity_at(&cfg_path) {
        Some(existing) => existing,
        None => {
            // Check if the user previously customized IDENTITY.md to a non-legacy name.
            let discovered_custom = fs::read_to_string(&lead_identity_path)
                .ok()
                .map(|raw| parse_identity_md_name(&raw))
                .and_then(|n| sanitize_buddy_name(&n))
                .filter(|n| {
                    !is_legacy_default_name(n) && !n.eq_ignore_ascii_case(DEFAULT_BUDDY_NAME)
                });

            match discovered_custom {
                Some(custom_name) => BuddyIdentityConfig::for_name(&custom_name, true),
                None => BuddyIdentityConfig::default(),
            }
        }
    };

    if !config.customized && is_legacy_default_name(&config.name) {
        config.name = DEFAULT_BUDDY_NAME.to_string();
        config.description = build_default_description(DEFAULT_BUDDY_NAME);
    }

    save_persisted_identity_at(&cfg_path, &config)?;
    set_in_memory_identity(config.clone());

    let replace_names = collect_replacement_candidates(&config, &[]);
    let _ = sync_lead_manifest_file(&cuemesh_home.join("manifests"), &config, &replace_names);
    let _ = sync_personal_memory_workspaces(cuemesh_home, &config, &replace_names);
    Ok(config)
}

pub fn apply_identity_update_locally(
    cfg_path: &Path,
    cuemesh_home: &Path,
    request: UpdateBuddyIdentityRequest,
) -> Result<BuddyIdentitySyncReport, String> {
    let mut current = load_persisted_identity_at(cfg_path).unwrap_or_else(current_buddy_identity);
    let previous_name = current.name.clone();

    let next_name = if request.reset_to_default {
        DEFAULT_BUDDY_NAME.to_string()
    } else if let Some(raw_name) = request.name.as_deref() {
        sanitize_buddy_name(raw_name).ok_or_else(|| "Buddy name must not be empty".to_string())?
    } else {
        current.name.clone()
    };

    let name_changed = next_name != previous_name;
    let customized = if request.reset_to_default {
        false
    } else {
        current.customized || !next_name.eq_ignore_ascii_case(DEFAULT_BUDDY_NAME)
    };

    if name_changed
        && !previous_name.trim().is_empty()
        && !current
            .previous_names
            .iter()
            .any(|p| p.eq_ignore_ascii_case(&previous_name))
    {
        current.previous_names.push(previous_name.clone());
        if current.previous_names.len() > 12 {
            current.previous_names.remove(0);
        }
    }
    // Remove the newly chosen name from previous_names if the user reverted back to it.
    current
        .previous_names
        .retain(|p| !p.eq_ignore_ascii_case(&next_name));

    let old_default_desc = build_default_description(&previous_name);
    let next_description = if request.reset_to_default {
        build_default_description(&next_name)
    } else if let Some(explicit_desc) = request
        .description
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        explicit_desc.to_string()
    } else if current.description.trim().is_empty() || current.description == old_default_desc {
        build_default_description(&next_name)
    } else {
        replace_self_name_in_prose(
            &current.description,
            std::slice::from_ref(&previous_name),
            &next_name,
        )
    };

    let next_role = if request.reset_to_default {
        DEFAULT_ROLE.to_string()
    } else {
        request
            .role
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| {
                replace_self_name_in_prose(
                    &current.role,
                    std::slice::from_ref(&previous_name),
                    &next_name,
                )
            })
    };

    let next_character = if request.reset_to_default {
        DEFAULT_CHARACTER.to_string()
    } else {
        request
            .character
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| {
                replace_self_name_in_prose(
                    &current.character,
                    std::slice::from_ref(&previous_name),
                    &next_name,
                )
            })
    };

    let next_vibe = if request.reset_to_default {
        DEFAULT_VIBE.to_string()
    } else {
        request
            .vibe
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| {
                replace_self_name_in_prose(
                    &current.vibe,
                    std::slice::from_ref(&previous_name),
                    &next_name,
                )
            })
    };

    let updated = BuddyIdentityConfig {
        name: next_name,
        previous_names: current.previous_names,
        customized,
        description: next_description,
        role: next_role,
        character: next_character,
        vibe: next_vibe,
        updated_at: Utc::now().to_rfc3339(),
    };

    save_persisted_identity_at(cfg_path, &updated)?;
    set_in_memory_identity(updated.clone());

    let replace_names =
        collect_replacement_candidates(&updated, std::slice::from_ref(&previous_name));
    let manifest_updated =
        sync_lead_manifest_file(&cuemesh_home.join("manifests"), &updated, &replace_names)?;
    let memory_files_updated =
        sync_personal_memory_workspaces(cuemesh_home, &updated, &replace_names)?;
    let verification = verify_memory_and_manifest(cuemesh_home, &updated);

    Ok(BuddyIdentitySyncReport {
        config: updated,
        previous_name,
        manifest_updated,
        cuemesh_profile_synced: false,
        cuemesh_identity_synced: false,
        memory_files_updated,
        verification,
    })
}

async fn sync_live_cuemesh_identity(config: &BuddyIdentityConfig) -> (bool, bool) {
    let base_url = match crate::cuemesh_host::hosted_loopback_endpoint() {
        Some((url, _, _)) => url,
        None => "http://127.0.0.1:7474".to_string(),
    };
    let token = crate::cuemesh_host::hosted_bearer_for_loopback_url(&base_url);

    let Ok(client) = reqwest::Client::builder()
        .timeout(Duration::from_secs(3))
        .build()
    else {
        return (false, false);
    };

    let mut profile_synced = false;
    let agent_url = format!("{base_url}/api/v1/agents/{DEFAULT_LEAD_AGENT_ID}");
    let mut get_req = client.get(&agent_url);
    if let Some(tok) = token.as_deref() {
        get_req = get_req.header(AUTHORIZATION, format!("Bearer {tok}"));
    }
    if let Ok(resp) = get_req.send().await {
        if resp.status().is_success() {
            let etag = resp
                .headers()
                .get(ETAG)
                .and_then(|v| v.to_str().ok())
                .map(str::to_string);
            let mut patch_req = client.patch(&agent_url).json(&json!({
                "name": config.name,
                "description": config.description,
                "instructions": build_lead_instructions(&config.name),
            }));
            if let Some(tok) = token.as_deref() {
                patch_req = patch_req.header(AUTHORIZATION, format!("Bearer {tok}"));
            }
            if let Some(tag) = etag {
                patch_req = patch_req.header(IF_MATCH, tag);
            }
            if let Ok(patch_resp) = patch_req.send().await {
                profile_synced = patch_resp.status().is_success();
            }
        }
    }

    let mut identity_synced = false;
    let identity_url = format!("{base_url}/api/v1/personal/{DEFAULT_LEAD_AGENT_ID}/identity");
    let mut put_req = client.put(&identity_url).json(&json!({
        "name": config.name,
        "role": config.role,
        "character": config.character,
        "vibe": config.vibe,
    }));
    if let Some(tok) = token.as_deref() {
        put_req = put_req.header(AUTHORIZATION, format!("Bearer {tok}"));
    }
    if let Ok(put_resp) = put_req.send().await {
        identity_synced = put_resp.status().is_success();
    }

    (profile_synced, identity_synced)
}

pub fn apply_shell_window_and_tray_title<R: Runtime>(app: &AppHandle<R>, name: &str) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_title(name);
    }
    crate::tray::update_menu_labels(app, name);
}

#[tauri::command]
pub async fn get_buddy_identity() -> Result<BuddyIdentitySnapshot, String> {
    let cuemesh_home = crate::cuemesh_host::resolve_cuemesh_home();
    let cfg_path = resolve_identity_config_path();
    let config = load_persisted_identity_at(&cfg_path).unwrap_or_else(|| {
        ensure_boot_identity_synced(&cuemesh_home).unwrap_or_else(|_| current_buddy_identity())
    });
    set_in_memory_identity(config.clone());
    let verification = verify_memory_and_manifest(&cuemesh_home, &config);
    Ok(BuddyIdentitySnapshot {
        config,
        verification,
    })
}

#[tauri::command]
pub async fn update_buddy_identity(
    app: AppHandle<Wry>,
    request: UpdateBuddyIdentityRequest,
) -> Result<BuddyIdentitySyncReport, String> {
    let cfg_path = resolve_identity_config_path();
    let cuemesh_home = crate::cuemesh_host::resolve_cuemesh_home();
    let mut report = apply_identity_update_locally(&cfg_path, &cuemesh_home, request)?;

    let (profile_synced, identity_synced) = sync_live_cuemesh_identity(&report.config).await;
    report.cuemesh_profile_synced = profile_synced;
    report.cuemesh_identity_synced = identity_synced;

    // Re-verify after live CueMesh sync so the returned report reflects final on-disk truth.
    let replace_names =
        collect_replacement_candidates(&report.config, std::slice::from_ref(&report.previous_name));
    let _ = sync_personal_memory_workspaces(&cuemesh_home, &report.config, &replace_names);
    report.verification = verify_memory_and_manifest(&cuemesh_home, &report.config);

    apply_shell_window_and_tray_title(&app, &report.config.name);
    let _ = app.emit(EVENT_BUDDY_IDENTITY_CHANGED, &report);
    let _ = app.emit(
        "buddy-event",
        json!({
            "type": "agent_renamed",
            "message": report.config.name,
        }),
    );

    Ok(report)
}

#[tauri::command]
pub async fn verify_buddy_identity_memory() -> Result<MemoryIdentityVerification, String> {
    let cuemesh_home = crate::cuemesh_host::resolve_cuemesh_home();
    let config = current_buddy_identity();
    Ok(verify_memory_and_manifest(&cuemesh_home, &config))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_workspace(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "dcc-buddy-identity-test-{label}-{}",
            Uuid::new_v4().simple()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn default_name_is_unified_dcc_buddy() {
        let cfg = BuddyIdentityConfig::default();
        assert_eq!(cfg.name, "DCC Buddy");
        assert!(cfg.description.contains("DCC Buddy"));
        assert!(!cfg.description.contains("Voxy"));
        let inst = build_lead_instructions(&cfg.name);
        assert!(inst.contains("You are DCC Buddy"));
        assert!(inst.contains("sidebar_browser_open"));
        assert!(inst.contains("sidebar_browser_request_handoff"));
    }

    #[test]
    fn prose_replacement_preserves_technical_ids_code_and_urls() {
        let input = "\
# Notes\n\
Voxy helps manage Maya scenes and 光仔 summarizes renders.\n\
Keep `voxy-lead` and `personal_voxy-lead` intact.\n\
See https://github.com/dcc-mcp/dcc-buddy and s3://voxy-bucket/data.\n\
```\n\
const agentId = 'voxy-lead'; // Voxy code comment stays verbatim\n\
```\n";
        let old = vec!["Voxy".to_string(), "光仔".to_string()];
        let out = replace_self_name_in_prose(input, &old, "Studio Buddy");
        assert!(out.contains(
            "Studio Buddy helps manage Maya scenes and Studio Buddy summarizes renders."
        ));
        assert!(out.contains("`voxy-lead`"));
        assert!(out.contains("`personal_voxy-lead`"));
        assert!(out.contains("https://github.com/dcc-mcp/dcc-buddy"));
        assert!(out.contains("s3://voxy-bucket/data"));
        assert!(out.contains("// Voxy code comment stays verbatim"));
    }

    #[test]
    fn rename_cascades_across_config_manifest_and_all_memory_docs_and_verifies_clean() {
        let root = temp_workspace("cascade");
        let cfg_path = root.join("buddy-identity.json");
        let cuemesh_home = root.join("cuemesh");
        let manifests_dir = cuemesh_home.join("manifests");
        let lead_mem = cuemesh_home.join("personal").join("voxy-lead");
        let codex_mem = cuemesh_home.join("personal").join("codex");
        fs::create_dir_all(&manifests_dir).unwrap();
        fs::create_dir_all(lead_mem.join("memory")).unwrap();
        fs::create_dir_all(&codex_mem).unwrap();

        // Seed legacy files with old Voxy references
        fs::write(
            manifests_dir.join("desktop-voxy-lead.cuemesh.yaml"),
            "apiVersion: cuemesh.dev/v1\nkind: Team\nagents:\n  - id: voxy-lead\n    name: Voxy\n    description: Legacy Voxy description\n    instructions: |\n      You are Voxy.\n    capabilities:\n      acp: supported\n",
        )
        .unwrap();
        fs::write(
            lead_mem.join("IDENTITY.md"),
            "# IDENTITY.md\n\n- **Name**: Voxy\n- **Role**: 个人 AI 伙伴\n",
        )
        .unwrap();
        fs::write(
            lead_mem.join("SOUL.md"),
            "# SOUL.md\n\nVoxy always verifies live DCC state first.\n",
        )
        .unwrap();
        fs::write(
            lead_mem.join("HEARTBEAT.md"),
            "# HEARTBEAT.md\n\n1. Voxy checks live scenes.\n",
        )
        .unwrap();
        fs::write(
            lead_mem.join("MEMORY.md"),
            "# MEMORY.md\n\n## Facts\n- 2026-12-08 · [maya] Voxy exports FBX in centimeters for `voxy-lead`.\n",
        )
        .unwrap();
        fs::write(
            lead_mem.join("memory").join("pipeline.md"),
            "# Pipeline\n\n光仔 与 Voxy 协同处理 Blender 材质。\n",
        )
        .unwrap();
        fs::write(
            codex_mem.join("IDENTITY.md"),
            "# IDENTITY.md\n\n- **Name**: Voxy\n",
        )
        .unwrap();

        // 1. Rename to a custom user name "Nebula Buddy"
        let report = apply_identity_update_locally(
            &cfg_path,
            &cuemesh_home,
            UpdateBuddyIdentityRequest {
                name: Some("Nebula Buddy".to_string()),
                ..Default::default()
            },
        )
        .expect("rename to Nebula Buddy should succeed");

        assert_eq!(report.config.name, "Nebula Buddy");
        assert!(report.config.customized);
        assert!(report.manifest_updated);
        assert!(
            report.verification.verified,
            "issues: {:?}",
            report.verification.issues
        );
        assert_eq!(report.verification.identity_md_name, "Nebula Buddy");
        assert!(report.verification.soul_md_synced);
        assert!(report.verification.memory_md_synced);
        assert!(report.verification.heartbeat_md_synced);
        assert!(report.verification.manifest_synced);
        assert_eq!(report.verification.stale_references_remaining, 0);

        let mem_text = fs::read_to_string(lead_mem.join("MEMORY.md")).unwrap();
        assert!(mem_text.contains("Nebula Buddy exports FBX in centimeters for `voxy-lead`."));
        assert!(mem_text.contains("[identity]"));
        assert!(mem_text.contains("全局智能体名称统一为「Nebula Buddy」"));

        let topic_text = fs::read_to_string(lead_mem.join("memory").join("pipeline.md")).unwrap();
        assert!(topic_text.contains("Nebula Buddy 与 Nebula Buddy 协同处理 Blender 材质。"));

        let codex_identity = fs::read_to_string(codex_mem.join("IDENTITY.md")).unwrap();
        assert_eq!(parse_identity_md_name(&codex_identity), "Nebula Buddy");

        // 2. Rename a second time -> "星辰伙伴" and verify old custom name "Nebula Buddy" is also replaced cleanly
        let report2 = apply_identity_update_locally(
            &cfg_path,
            &cuemesh_home,
            UpdateBuddyIdentityRequest {
                name: Some("星辰伙伴".to_string()),
                ..Default::default()
            },
        )
        .expect("second rename should succeed");

        assert_eq!(report2.config.name, "星辰伙伴");
        assert!(
            report2.verification.verified,
            "issues: {:?}",
            report2.verification.issues
        );
        assert_eq!(report2.verification.stale_references_remaining, 0);
        let mem_text2 = fs::read_to_string(lead_mem.join("MEMORY.md")).unwrap();
        assert!(!mem_text2.contains("Nebula Buddy"));
        assert!(mem_text2.contains("全局智能体名称统一为「星辰伙伴」"));
        // Ensure the managed [identity] line was replaced, not duplicated!
        assert_eq!(mem_text2.matches("[identity]").count(), 1);

        // 3. Reset back to default "DCC Buddy"
        let report3 = apply_identity_update_locally(
            &cfg_path,
            &cuemesh_home,
            UpdateBuddyIdentityRequest {
                reset_to_default: true,
                ..Default::default()
            },
        )
        .expect("reset to default should succeed");

        assert_eq!(report3.config.name, "DCC Buddy");
        assert!(!report3.config.customized);
        assert!(
            report3.verification.verified,
            "issues: {:?}",
            report3.verification.issues
        );
        assert_eq!(report3.verification.identity_md_name, "DCC Buddy");

        let _ = fs::remove_dir_all(&root);
    }
}
